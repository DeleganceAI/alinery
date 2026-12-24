//! Remote (SSH) repos: parsing the destination, probing the host, choosing and installing the
//! bundled runtime, and keeping one OpenSSH master per host.
//!
//! This is the only module that spawns `ssh` (enforced by `scripts/tests/check-ssh-spawn.sh`).
//! It shells out to the system OpenSSH on purpose: ControlMaster, unix-socket forwarding,
//! agents, ProxyJump and the user's `~/.ssh/config` all come for free.
//!
//! The first half is pure (parsing, quoting, paths, probe, selection) so it is unit tested
//! without a network; the second half drives ssh.

use crate::*;
use std::collections::{BTreeMap, BTreeSet};

// ── destination ────────────────────────────────────────────────────────────────────────

/// Split a command line into words, honouring single quotes, double quotes and backslashes.
fn split_words(input: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut started = false;
    let mut chars = input.chars();
    while let Some(ch) = chars.next() {
        match ch {
            '\'' => {
                started = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(inner) => current.push(inner),
                        None => return Err("unterminated single quote".into()),
                    }
                }
            }
            '"' => {
                started = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\') => match chars.next() {
                            Some(escaped) => current.push(escaped),
                            None => return Err("unterminated double quote".into()),
                        },
                        Some(inner) => current.push(inner),
                        None => return Err("unterminated double quote".into()),
                    }
                }
            }
            '\\' => {
                started = true;
                current.push(chars.next().ok_or("trailing backslash")?);
            }
            c if c.is_whitespace() => {
                if started {
                    words.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            c => {
                started = true;
                current.push(c);
            }
        }
    }
    if started {
        words.push(current);
    }
    Ok(words)
}

/// `-o` keys a destination may carry. Anything that can run a command or open a forward
/// (ProxyCommand, LocalCommand, LocalForward, PermitLocalCommand…) is refused: the destination
/// is stored and replayed on every connect.
const ALLOWED_O_KEYS: [&str; 7] = ["port", "user", "identityfile", "identitiesonly", "proxyjump", "hostkeyalias", "connecttimeout"];

fn plain_value(value: &str, what: &str, extra: &str) -> Result<(), String> {
    let ok = !value.is_empty() && !value.starts_with('-') && value.chars().all(|c| c.is_ascii_alphanumeric() || "._@%:[]-_".contains(c) || extra.contains(c));
    ok.then_some(()).ok_or_else(|| format!("invalid {what}: {value}"))
}

fn path_value(value: &str, what: &str) -> Result<(), String> {
    let ok = !value.is_empty() && !value.starts_with('-') && !value.chars().any(|c| c.is_control());
    ok.then_some(()).ok_or_else(|| format!("invalid {what}: {value}"))
}

fn port_value(value: &str) -> Result<(), String> {
    value
        .parse::<u16>()
        .ok()
        .filter(|port| *port > 0)
        .map(|_| ())
        .ok_or_else(|| format!("invalid port: {value}"))
}

fn validate_o(option: &str) -> Result<(), String> {
    let (key, value) = option.split_once('=').ok_or_else(|| format!("expected -o Key=Value, got {option}"))?;
    if !ALLOWED_O_KEYS.contains(&key.to_ascii_lowercase().as_str()) {
        return Err(format!("ssh option {key} is not allowed"));
    }
    match key.to_ascii_lowercase().as_str() {
        "port" => port_value(value),
        "identityfile" => path_value(value, "identity file"),
        "identitiesonly" => matches!(value, "yes" | "no").then_some(()).ok_or_else(|| format!("invalid IdentitiesOnly: {value}")),
        "connecttimeout" => value.parse::<u32>().map(|_| ()).map_err(|_| format!("invalid ConnectTimeout: {value}")),
        _ => plain_value(value, key, ",:"),
    }
}

/// Turn what the user typed (`ssh -p 2222 me@box`, `devbox`, `-i ~/.ssh/k me@box`) into the
/// stored ssh arguments: allowlisted flags, then the host as the final element.
pub(crate) fn parse_destination(input: &str) -> Result<Vec<String>, String> {
    let mut words = split_words(input.trim())?.into_iter().peekable();
    if words.peek().map(String::as_str) == Some("ssh") {
        words.next();
    }
    let mut args = Vec::new();
    let mut host: Option<String> = None;
    while let Some(word) = words.next() {
        if !word.starts_with('-') {
            if host.replace(word).is_some() {
                return Err("expected a single host; a remote command is not allowed".into());
            }
            continue;
        }
        if host.is_some() {
            return Err("options must come before the host".into());
        }
        if matches!(word.as_str(), "-4" | "-6") {
            args.push(word);
            continue;
        }
        let (flag, attached) = word.split_at(2.min(word.len()));
        if !matches!(flag, "-p" | "-l" | "-i" | "-J" | "-F" | "-o") {
            return Err(format!("ssh option {word} is not allowed"));
        }
        let value = if attached.is_empty() {
            words.next().ok_or_else(|| format!("{flag} needs a value"))?
        } else {
            attached.to_string()
        };
        match flag {
            "-p" => port_value(&value)?,
            "-l" => plain_value(&value, "user", "")?,
            "-i" => path_value(&value, "identity file")?,
            "-F" => path_value(&value, "config file")?,
            "-J" => plain_value(&value, "jump host", ",")?,
            _ => {
                let normalized = value.replacen(' ', "=", 1);
                validate_o(&normalized)?;
                args.push(flag.to_string());
                args.push(normalized);
                continue;
            }
        }
        args.push(flag.to_string());
        args.push(value);
    }
    let host = host.ok_or("enter an ssh destination, for example me@host or an alias from ~/.ssh/config")?;
    plain_value(&host, "host", "")?;
    // `me@-oFoo` would reach ssh as a host that starts with a dash.
    if host.rsplit('@').next().is_some_and(|name| name.starts_with('-') || name.is_empty()) {
        return Err(format!("invalid host: {host}"));
    }
    args.push(host);
    Ok(args)
}

/// Stable id for a destination: a readable slug of the host plus a hash of the full argument
/// list, so the same host reached with a different port or key is a different remote.
pub(crate) fn host_id(ssh_args: &[String]) -> String {
    let host = ssh_args.last().map(String::as_str).unwrap_or_default();
    let name = host.rsplit('@').next().unwrap_or(host);
    let slug: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "host" } else { &slug[..slug.len().min(24)] };
    format!("{slug}-{}", &crate::daemon::fnv1a64_hex(&ssh_args.join("\0"))[..6])
}

// ── ssh config aliases ─────────────────────────────────────────────────────────────────

const MAX_ALIASES: usize = 500;
const MAX_CONFIG_BYTES: u64 = 1 << 20;
const MAX_INCLUDE_DEPTH: u8 = 4;

/// `*` and `?` against one file name.
fn wildcard_match(pattern: &[u8], name: &[u8]) -> bool {
    match (pattern.first(), name.first()) {
        (None, None) => true,
        (Some(b'*'), _) => wildcard_match(&pattern[1..], name) || (!name.is_empty() && wildcard_match(pattern, &name[1..])),
        (Some(b'?'), Some(_)) => wildcard_match(&pattern[1..], &name[1..]),
        (Some(p), Some(n)) if p == n => wildcard_match(&pattern[1..], &name[1..]),
        _ => false,
    }
}

/// Add the host names an ssh config declares with `Host`, following `Include` through
/// `includes` (pattern in, file contents out). Patterns (`*`, `?`, `!`) are not hosts a user can
/// pick, and a name this app would refuse as a destination is skipped.
pub(crate) fn collect_aliases(text: &str, includes: &dyn Fn(&str) -> Vec<String>, depth: u8, found: &mut BTreeSet<String>) {
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(split) = line.find(|c: char| c.is_whitespace() || c == '=') else { continue };
        let rest = line[split..].trim_start_matches(|c: char| c.is_whitespace() || c == '=');
        let Ok(words) = split_words(rest) else { continue };
        let words = words.into_iter().take_while(|word| !word.starts_with('#'));
        match line[..split].to_ascii_lowercase().as_str() {
            "host" => found.extend(words.filter(|word| !word.contains(['*', '?', '!']) && plain_value(word, "host", "").is_ok())),
            "include" if depth < MAX_INCLUDE_DEPTH => {
                for pattern in words {
                    for body in includes(&pattern) {
                        collect_aliases(&body, includes, depth + 1, found);
                    }
                }
            }
            _ => {}
        }
    }
}

fn read_small_file(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    (meta.is_file() && meta.len() <= MAX_CONFIG_BYTES).then(|| std::fs::read_to_string(path).ok()).flatten()
}

/// The files an `Include` pattern names: relative to `~/.ssh`, `~/` expanded, and a wildcard only
/// in the last path component (the common `conf.d/*` shape), in name order.
pub(crate) fn include_bodies(pattern: &str, ssh_dir: &Path, home: &Path) -> Vec<String> {
    let path = match pattern.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None if pattern.starts_with('/') => PathBuf::from(pattern),
        None => ssh_dir.join(pattern),
    };
    let (Some(dir), Some(name)) = (path.parent(), path.file_name().and_then(|name| name.to_str())) else {
        return Vec::new();
    };
    if !name.contains(['*', '?']) {
        return read_small_file(&path).into_iter().collect();
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut matched: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_str().is_some_and(|file| wildcard_match(name.as_bytes(), file.as_bytes())))
        .map(|entry| entry.path())
        .collect();
    matched.sort();
    matched.iter().filter_map(|file| read_small_file(file)).collect()
}

/// The host aliases in `~/.ssh/config`, sorted. Names only: nothing else in the file is read out.
fn load_ssh_aliases() -> Vec<String> {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else { return Vec::new() };
    let ssh_dir = home.join(".ssh");
    let Some(text) = read_small_file(&ssh_dir.join("config")) else { return Vec::new() };
    let mut found = BTreeSet::new();
    collect_aliases(&text, &|pattern| include_bodies(pattern, &ssh_dir, &home), 0, &mut found);
    found.into_iter().take(MAX_ALIASES).collect()
}

/// Where a destination resolves to, as `ssh -G` reports it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct SshTarget {
    pub(crate) hostname: String,
    pub(crate) user: Option<String>,
    pub(crate) port: u16,
    pub(crate) jump: Option<String>,
}

pub(crate) fn parse_ssh_g(output: &str) -> Option<SshTarget> {
    let value = |key: &str| {
        output
            .lines()
            .find_map(|line| line.strip_prefix(key).and_then(|rest| rest.strip_prefix(' ')))
            .map(|rest| rest.trim().to_string())
            .filter(|rest| !rest.is_empty())
    };
    Some(SshTarget {
        hostname: value("hostname")?,
        user: value("user"),
        port: value("port").and_then(|port| port.parse().ok()).unwrap_or(22),
        jump: value("proxyjump").filter(|jump| jump != "none"),
    })
}

// ── local socket paths ─────────────────────────────────────────────────────────────────

/// ssh appends `.` and 16 random characters to the control path while the master binds, and
/// macOS `sun_path` holds 104 bytes, so the finished control path must stay well under that.
const MAX_CONTROL_PATH_BYTES: usize = 80;

/// A short, per-user, mode-0700 directory. `/tmp` rather than `$TMPDIR`: macOS `$TMPDIR` is
/// already ~49 bytes and gets swept after days of disuse.
#[cfg(unix)]
pub(crate) fn control_dir(uid: u32) -> PathBuf {
    PathBuf::from(format!("/tmp/alinery-{uid}"))
}

/// Windows has no `/tmp`: the per-user scratch directory is the login's own temp directory.
#[cfg(windows)]
pub(crate) fn control_dir(uid: u32) -> PathBuf {
    std::env::temp_dir().join(format!("alinery-{uid}"))
}

pub(crate) fn control_socket(dir: &Path, host_id: &str) -> Result<PathBuf, String> {
    let path = dir.join(format!("h-{}.ctl", &crate::daemon::fnv1a64_hex(host_id)[..12]));
    short_enough(path)
}

pub(crate) fn forward_socket(dir: &Path, host_id: &str, remote_socket: &str) -> Result<PathBuf, String> {
    let path = dir.join(format!("f-{}.sock", &crate::daemon::fnv1a64_hex(&format!("{host_id}\0{remote_socket}"))[..16]));
    short_enough(path)
}

fn short_enough(path: PathBuf) -> Result<PathBuf, String> {
    (path.as_os_str().len() <= MAX_CONTROL_PATH_BYTES)
        .then_some(path.clone())
        .ok_or_else(|| format!("socket path is too long for a unix socket: {}", path.display()))
}

// ── probe ──────────────────────────────────────────────────────────────────────────────

pub(crate) const PROBE_SENTINEL: &str = "__ALINERY_PROBE__";

/// Run on the remote with `sh -s`. Everything after the sentinel is `key=value`; anything
/// before it is shell rc noise.
///
/// On macOS a non-interactive ssh command gets launchd's bare PATH, so Homebrew's git would look
/// missing; the probe takes the login shell's PATH first, as `loginShellPath` does for the daemon.
/// `clt` and `git` let `select_target` tell the `/usr/bin/git` stub from a working git.
///
/// Elsewhere the bare PATH is tried first, and only a tool it lacks is looked up again on the
/// login shell's PATH (read once, lazily), so a per-user install such as `~/.local/bin` counts.
pub(crate) const PROBE_SCRIPT: &str = r#"
login_path=
login_probed=
read_login_path() {
  "${SHELL:-/bin/sh}" -ilc 'echo "__ALINERY_PATH__=$PATH"' </dev/null 2>/dev/null | sed -n 's/^__ALINERY_PATH__=//p' | tail -n 1
}
if [ "$(uname -s)" = Darwin ]; then
  login_path="$(read_login_path)"
  login_probed=1
  [ -n "$login_path" ] && PATH="$login_path:$PATH"
fi
found() {
  command -v "$1" 2>/dev/null && return 0
  if [ -z "$login_probed" ]; then login_probed=1; login_path="$(read_login_path)"; fi
  [ -n "$login_path" ] && ( PATH="$login_path"; command -v "$1" 2>/dev/null )
}
echo __ALINERY_PROBE__
echo "uname=$(uname -sm)"
echo "home=$HOME"
echo "user=$(id -un 2>/dev/null)"
echo "glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null)"
echo "pagesize=$(getconf PAGESIZE 2>/dev/null)"
echo "macos=$(sw_vers -productVersion 2>/dev/null)"
echo "git=$(found git)"
if xcode-select -p >/dev/null 2>&1; then echo "clt=1"; else echo "clt=0"; fi
for tool in tar gzip sha256sum shasum git zip unzip setsid systemd-run; do
  if found "$tool" >/dev/null; then echo "has_$tool=1"; else echo "has_$tool=0"; fi
done
echo "linger=$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)"
echo "killuser=$(busctl get-property org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager KillUserProcesses 2>/dev/null)"
"#;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Probe {
    pub(crate) os: String,
    pub(crate) arch: String,
    pub(crate) home: String,
    pub(crate) user: Option<String>,
    pub(crate) glibc: Option<String>,
    pub(crate) pagesize: Option<u64>,
    pub(crate) macos: Option<String>,
    pub(crate) git_path: Option<String>,
    pub(crate) clt: Option<bool>,
    pub(crate) tools: BTreeMap<String, bool>,
    pub(crate) linger: Option<bool>,
    pub(crate) kill_user_processes: Option<bool>,
}

pub(crate) fn parse_probe(output: &str) -> Result<Probe, String> {
    let body = output
        .split_once(PROBE_SENTINEL)
        .map(|(_, rest)| rest)
        .ok_or("the host did not answer the probe (is a login shell printing instead of running sh?)")?;
    let mut probe = Probe::default();
    for line in body.lines() {
        let Some((key, value)) = line.split_once('=') else { continue };
        let value = value.trim();
        match key {
            "uname" => {
                let (os, arch) = value.split_once(' ').unwrap_or((value, ""));
                probe.os = os.to_string();
                probe.arch = arch.to_string();
            }
            "home" => probe.home = value.to_string(),
            "user" => probe.user = Some(value.to_string()).filter(|user| !user.is_empty()),
            "glibc" => probe.glibc = value.strip_prefix("glibc ").map(str::to_string),
            "pagesize" => probe.pagesize = value.parse().ok(),
            "macos" => probe.macos = Some(value.to_string()).filter(|version| !version.is_empty()),
            "git" => probe.git_path = Some(value.to_string()).filter(|path| !path.is_empty()),
            "clt" => probe.clt = Some(value == "1"),
            "linger" => {
                probe.linger = match value {
                    "yes" => Some(true),
                    "no" => Some(false),
                    _ => None,
                }
            }
            // busctl prints `b true` / `b false`.
            "killuser" => {
                probe.kill_user_processes = match value {
                    "b true" => Some(true),
                    "b false" => Some(false),
                    _ => None,
                }
            }
            _ => {
                if let Some(tool) = key.strip_prefix("has_") {
                    probe.tools.insert(tool.to_string(), value == "1");
                }
            }
        }
    }
    if probe.os.is_empty() || !probe.home.starts_with('/') {
        return Err("the host's probe reply was incomplete".into());
    }
    Ok(probe)
}

// ── runtime selection ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub(crate) struct ManifestTarget {
    pub(crate) archive: String,
    pub(crate) sha256: String,
    pub(crate) runtime_hash: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub(crate) struct RuntimeManifest {
    #[serde(default)]
    pub(crate) glibc_floor: String,
    #[serde(default)]
    pub(crate) macos_floor: String,
    #[serde(default)]
    pub(crate) targets: BTreeMap<String, ManifestTarget>,
}

fn version_parts(version: &str) -> Vec<u64> {
    version.split('.').map(|part| part.parse().unwrap_or(0)).collect()
}

/// Prefix of a refused host's message: what follows is a `Refusal` as JSON, so the setup screen can show the fix for its kind.
pub(crate) const HOST_REFUSED: &str = "host-refused";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RefusalKind {
    UnsupportedOs,
    UnsupportedCpu,
    NoGlibc,
    OldGlibc,
    OldMacos,
    LargePages,
    MissingTools,
    NoRuntime,
    StopsProcesses,
}

/// Why a host cannot run a daemon, found by the probe before anything is installed on it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Refusal {
    pub(crate) kind: RefusalKind,
    pub(crate) message: String,
    /// The programs the host lacks (`MissingTools` only).
    pub(crate) missing_tools: Vec<String>,
    /// A command that fixes it, to run on the host (`StopsProcesses`, and `MissingTools` when a Mac lacks git).
    pub(crate) fix: Option<String>,
}

impl Refusal {
    fn new(kind: RefusalKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            missing_tools: Vec::new(),
            fix: None,
        }
    }
}

impl From<Refusal> for String {
    fn from(refusal: Refusal) -> String {
        format!("{HOST_REFUSED}: {}", serde_json::to_string(&refusal).unwrap_or_else(|_| refusal.message.clone()))
    }
}

/// Pick the bundled runtime for a probed host, or say plainly why none fits.
pub(crate) fn select_target<'a>(probe: &Probe, manifest: &'a RuntimeManifest) -> Result<(&'a str, &'a ManifestTarget), Refusal> {
    let darwin = probe.os == "Darwin";
    let triple = match (probe.os.as_str(), probe.arch.as_str()) {
        ("Linux", "x86_64") => "x86_64-unknown-linux-gnu",
        ("Linux", "aarch64" | "arm64") => "aarch64-unknown-linux-gnu",
        ("Darwin", "x86_64") => "x86_64-apple-darwin",
        ("Darwin", "arm64") => "aarch64-apple-darwin",
        ("Linux" | "Darwin", other) => return Err(Refusal::new(RefusalKind::UnsupportedCpu, format!("unsupported CPU architecture: {other}"))),
        (os, _) => {
            return Err(Refusal::new(
                RefusalKind::UnsupportedOs,
                format!("{os} hosts are not supported; remote repositories need Linux or macOS"),
            ))
        }
    };
    if darwin {
        // Bun's darwin builds set LC_BUILD_VERSION minos; the build script checks the binary against this floor.
        let floor = &manifest.macos_floor;
        let too_old = match probe.macos.as_deref() {
            Some(version) if version_parts(version) >= version_parts(floor) => None,
            Some(version) => Some(format!("the host's macOS {version} is older than the required {floor}")),
            None => Some(format!("the host did not report its macOS version; {floor} or later is required")),
        };
        if let Some(message) = too_old {
            return Err(Refusal::new(RefusalKind::OldMacos, message));
        }
    } else {
        let glibc = probe
            .glibc
            .as_deref()
            .ok_or_else(|| Refusal::new(RefusalKind::NoGlibc, "the host has no glibc (musl and Alpine are not supported)"))?;
        if version_parts(glibc) < version_parts(&manifest.glibc_floor) {
            return Err(Refusal::new(
                RefusalKind::OldGlibc,
                format!("the host's glibc {glibc} is older than the required {}", manifest.glibc_floor),
            ));
        }
        if triple.starts_with("aarch64") && probe.pagesize == Some(65536) {
            return Err(Refusal::new(RefusalKind::LargePages, "arm64 hosts with 64 KiB pages are not supported"));
        }
    }
    let has = |tool: &str| probe.tools.get(tool).copied().unwrap_or(false);
    // Without the Command Line Tools, macOS's /usr/bin/git is a stub that only offers to install them.
    let git_stub = darwin && probe.git_path.as_deref() == Some("/usr/bin/git") && probe.clt != Some(true);
    // The install verifies MANIFEST with sha256sum, or shasum -a 256 where macOS has no sha256sum.
    let checksum = if darwin { "shasum" } else { "sha256sum" };
    let missing: Vec<String> = [
        ("tar", has("tar")),
        ("gzip", has("gzip")),
        (checksum, has("sha256sum") || has("shasum")),
        ("git", has("git") && !git_stub),
        ("zip", has("zip")),
        ("unzip", has("unzip")),
    ]
    .into_iter()
    .filter(|(_, present)| !present)
    .map(|(tool, _)| tool.to_string())
    .collect();
    if !missing.is_empty() {
        let mac_git = darwin && missing.iter().any(|tool| tool == "git");
        // Nothing is installed on the host yet when this is shown: the user installs the tools there, then sets the host up again.
        return Err(Refusal {
            missing_tools: missing.clone(),
            fix: mac_git.then(|| "xcode-select --install".to_string()),
            ..Refusal::new(
                RefusalKind::MissingTools,
                format!(
                    "the host is missing {}; install {} on that host{}, then run setup again",
                    missing.join(", "),
                    if missing.len() == 1 { "it" } else { "them" },
                    if mac_git {
                        " (the Command Line Tools bring git: `xcode-select --install`)"
                    } else {
                        " with its package manager"
                    }
                ),
            )
        });
    }
    manifest
        .targets
        .get_key_value(triple)
        .map(|(triple, target)| (triple.as_str(), target))
        .ok_or_else(|| Refusal::new(RefusalKind::NoRuntime, format!("this build of Alinery does not bundle a runtime for {triple}")))
}

/// How a host is shown: `Linux x86_64`, or `macOS 15.1 arm64` (uname's `Darwin` names no release a person knows).
pub(crate) fn platform_label(probe: &Probe) -> String {
    match (probe.os.as_str(), probe.macos.as_deref()) {
        ("Darwin", Some(version)) => format!("macOS {version} {}", probe.arch),
        ("Darwin", None) => format!("macOS {}", probe.arch),
        (os, _) => format!("{os} {}", probe.arch),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Launcher {
    /// A transient user unit, which survives logout when lingering is on.
    SystemdRun,
    Setsid,
    Nohup,
}

/// How to start the daemon so it outlives the ssh session. A user systemd manager stops at
/// the last logout unless lingering is on, so `systemd-run --user` is only chosen then; a
/// plain setsid process survives unless logind kills the session's processes. macOS has neither,
/// and sshd's logout does not reach a process in its own session, so a Mac always gets `Nohup`
/// (`Launch::Direct`, which `spawnDetached` starts in a new session).
pub(crate) fn choose_launcher(probe: &Probe) -> Result<Launcher, Refusal> {
    let has = |tool: &str| probe.tools.get(tool).copied().unwrap_or(false);
    if has("systemd-run") && probe.linger == Some(true) {
        return Ok(Launcher::SystemdRun);
    }
    if probe.kill_user_processes == Some(true) {
        return Err(Refusal {
            fix: Some(format!("loginctl enable-linger {}", probe.user.as_deref().unwrap_or("$(id -un)"))),
            ..Refusal::new(
                RefusalKind::StopsProcesses,
                "this host stops your processes when you log out; run `loginctl enable-linger` on it so sessions can keep running",
            )
        });
    }
    Ok(if has("setsid") { Launcher::Setsid } else { Launcher::Nohup })
}

// ── remote layout and config ───────────────────────────────────────────────────────────

pub(crate) fn remote_root(home: &str) -> String {
    format!("{}/.local/share/alinery-remote", home.trim_end_matches('/'))
}

/// A directory named by content hash is never overwritten, so a running daemon's binary is
/// never replaced and several app versions can coexist on one host.
pub(crate) fn runtime_dir(root: &str, runtime_hash: &str) -> String {
    format!("{root}/runtime/{runtime_hash}")
}

pub(crate) fn remote_config_dir(root: &str, local_identity: &str) -> String {
    format!("{root}/config/{local_identity}")
}

/// The `app.toml` the host's daemon and repo service read: an allowlist, not a copy of this Mac's.
///
/// What a host-side process actually consults is small. The default model and thinking level for a
/// new session come from `defaults`, and the Grok key is handed to the daemon as `XAI_API_KEY` when
/// it starts (a provider credential, so only when the user chose to share it). The custom system
/// prompt is user-authored, host-consumed text, so it crosses this allowlist verbatim. Everything else in
/// the Mac's settings is either a UI preference or something that must not leave it: the GitHub
/// token (imports and PR discovery run here, and the host pushes with its own git credentials),
/// harness rows that name Mac paths and may carry keys in `env`, and the backup destination. Those
/// stay at their defaults.
///
/// The telemetry preferences are copied whole (enabled, prompted, install id, endpoint): the host's
/// daemon sends the events for what it does there, under this install and this
/// consent, so a user who declined, or never answered, sends nothing from the host either.
pub(crate) fn render_remote_app_toml(local: &AppConfig, remote_repo_paths: &[String], share_grok: bool) -> Result<String, String> {
    let mut config = AppConfig {
        settings_version: local.settings_version,
        known_repos: remote_repo_paths.to_vec(),
        ..AppConfig::default()
    };
    config.global.defaults = local.global.defaults.clone();
    config.global.custom_system_prompt = local.global.custom_system_prompt.clone();
    if share_grok {
        config.global.experiments.grok_api_key = local.global.experiments.grok_api_key.clone();
    }
    config.global.telemetry = local.global.telemetry.clone();
    toml::to_string(&config).map_err(|error| format!("render remote app.toml: {error}"))
}

// ── ssh driving ────────────────────────────────────────────────────────────────────────

use crate::host_wire::{self, host_reply, HostReply, HELLO_ID};
pub(crate) use crate::host_wire::{HostOp, Launch};
use prost::Message as _;
use std::io::{BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, ExitStatus, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SshFailure {
    /// First contact with this host. Only a user's explicit trust may retry past it.
    UnknownHostKey,
    Other(String),
}

pub(crate) const HOST_KEY_UNKNOWN: &str = "host-key-unknown";

impl std::fmt::Display for SshFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            // The frontend matches this prefix to offer the trust prompt.
            Self::UnknownHostKey => write!(f, "{HOST_KEY_UNKNOWN}: this host's key is not in known_hosts yet"),
            Self::Other(message) => f.write_str(message),
        }
    }
}

/// Turn ssh's stderr (or the master's `-E` log) into something a person can act on.
pub(crate) fn classify_ssh_failure(text: &str) -> SshFailure {
    let text = text.trim();
    if text.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") || text.contains("Offending") {
        return SshFailure::Other("the host's key changed since you last connected; check ~/.ssh/known_hosts before continuing".into());
    }
    if text.contains("Host key verification failed") {
        return SshFailure::UnknownHostKey;
    }
    // The host offered our key and this computer's agent would not sign: it is locked or waiting for approval, as an agent
    // that locks on sleep (1Password, a hardware key) is right after waking. That passes once it is unlocked, so the
    // supervisor keeps retrying it, where a host that refuses the key is given up on.
    if text.contains("agent refused operation") || text.contains("communication with agent failed") {
        return SshFailure::Other("this computer's ssh agent did not sign the login; it may be locked or waiting for approval".into());
    }
    if text.contains("Permission denied") {
        return SshFailure::Other("ssh authentication failed. Alinery connects without prompts, so load your key into ssh-agent or add -i <key> to the destination".into());
    }
    if text.contains("Could not resolve hostname") {
        return SshFailure::Other("could not resolve the host name".into());
    }
    let last = text.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("ssh failed");
    SshFailure::Other(last.trim().to_string())
}

pub(crate) enum RemoteStdin {
    None,
    File(std::fs::File),
}

fn wait_with_timeout(child: &mut Child, timeout: Duration) -> Result<ExitStatus, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("ssh timed out".to_string());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(error) => return Err(format!("wait for ssh: {error}")),
        }
    }
}

fn run_command(mut command: Command, stdin: RemoteStdin, timeout: Duration) -> Result<Output, String> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    command.stdin(match &stdin {
        RemoteStdin::None => Stdio::null(),
        RemoteStdin::File(file) => Stdio::from(file.try_clone().map_err(|error| error.to_string())?),
    });
    let mut child = command.spawn().map_err(|error| format!("start ssh: {error}"))?;
    let drain = |mut pipe: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = pipe.read_to_end(&mut buffer);
            buffer
        })
    };
    let stdout = drain(Box::new(child.stdout.take().ok_or("ssh stdout")?));
    let stderr = drain(Box::new(child.stderr.take().ok_or("ssh stderr")?));
    let status = wait_with_timeout(&mut child, timeout)?;
    Ok(Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

/// One OpenSSH master per host, reused by every exec, forward and the service channel.
#[derive(Debug, Clone)]
pub(crate) struct HostConn {
    pub(crate) host_id: String,
    flags: Vec<String>,
    host: String,
    control: PathBuf,
    log: PathBuf,
}

/// Create the per-user control directory and refuse one that someone else could have made.
/// Windows has neither the mode nor the uid to check (a directory under the login's temp
/// directory already carries owner-only ACLs), and Windows OpenSSH has no connection
/// multiplexing, so this only has to exist for the ControlMaster path to be attempted at all.
#[cfg(windows)]
fn ensure_control_dir() -> Result<PathBuf, String> {
    let dir = control_dir(alinery_core::effective_uid());
    std::fs::create_dir_all(&dir).map_err(|error| format!("create {}: {error}", dir.display()))?;
    Ok(dir)
}

#[cfg(unix)]
fn ensure_control_dir() -> Result<PathBuf, String> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    let uid = alinery_core::effective_uid();
    let dir = control_dir(uid);
    match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(format!("create {}: {error}", dir.display())),
    }
    let meta = std::fs::symlink_metadata(&dir).map_err(|error| format!("inspect {}: {error}", dir.display()))?;
    if !meta.is_dir() || meta.uid() != uid || meta.permissions().mode() & 0o077 != 0 {
        return Err(format!("{} is not a private directory owned by you", dir.display()));
    }
    Ok(dir)
}

impl HostConn {
    pub(crate) fn new(host_id: &str, ssh_args: &[String]) -> Result<Self, String> {
        let (host, flags) = ssh_args.split_last().ok_or("empty ssh destination")?;
        let control = control_socket(&ensure_control_dir()?, host_id)?;
        Ok(Self {
            host_id: host_id.to_string(),
            flags: flags.to_vec(),
            host: host.clone(),
            log: control.with_extension("log"),
            control,
        })
    }

    /// `ssh <your flags> -S <control> -o BatchMode=yes`, ready for a destination and command.
    fn base(&self) -> Command {
        let mut command = Command::new("ssh");
        command.args(&self.flags).arg("-S").arg(&self.control).args(["-o", "BatchMode=yes"]);
        command
    }

    fn master_alive(&self) -> bool {
        self.base()
            .args(["-O", "check"])
            .arg(&self.host)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    /// Start the master unless one (possibly left by a previous app run) already answers.
    /// `trust` accepts a first-seen host key; a changed key is never accepted.
    pub(crate) fn ensure_master(&self, trust: bool) -> Result<(), SshFailure> {
        if self.master_alive() {
            return Ok(());
        }
        let _ = std::fs::remove_file(&self.control);
        let _ = std::fs::write(&self.log, "");
        let mut command = Command::new("ssh");
        command
            .args(&self.flags)
            .args(["-M", "-f", "-N", "-S"])
            .arg(&self.control)
            .arg("-E")
            .arg(&self.log)
            .args(["-o", "ControlPersist=yes", "-o", "BatchMode=yes", "-o", "StreamLocalBindUnlink=yes"])
            .args([
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-o",
                "Compression=yes",
                "-o",
                "ConnectTimeout=15",
            ]);
        if trust {
            command.args(["-o", "StrictHostKeyChecking=accept-new"]);
        }
        // Not piped: `-f` leaves the master holding any pipe we gave it, so a reader would hang.
        command.arg(&self.host).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let mut child = command.spawn().map_err(|error| SshFailure::Other(format!("start ssh: {error}")))?;
        let status = wait_with_timeout(&mut child, Duration::from_secs(45)).map_err(SshFailure::Other)?;
        if status.success() {
            return Ok(());
        }
        Err(classify_ssh_failure(&std::fs::read_to_string(&self.log).unwrap_or_default()))
    }

    /// Run a POSIX sh script on the host over the master.
    pub(crate) fn exec(&self, script: &str, stdin: RemoteStdin, timeout: Duration) -> Result<Output, String> {
        let mut command = self.base();
        command.arg("-T").arg(&self.host).arg(format!("sh -c {}", shell_quote(script)));
        run_command(command, stdin, timeout)
    }

    pub(crate) fn exec_ok(&self, script: &str, stdin: RemoteStdin, timeout: Duration) -> Result<String, String> {
        let output = self.exec(script, stdin, timeout)?;
        if output.status.success() {
            return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
        }
        Err(classify_ssh_failure(&String::from_utf8_lossy(&output.stderr)).to_string())
    }

    fn control_op(&self, op: &str, forward: Option<String>) -> Result<(), String> {
        let mut command = self.base();
        command.args(["-O", op]);
        if let Some(spec) = forward {
            command.arg("-L").arg(spec);
        }
        command.arg(&self.host);
        let output = run_command(command, RemoteStdin::None, Duration::from_secs(15))?;
        output
            .status
            .success()
            .then_some(())
            .ok_or_else(|| classify_ssh_failure(&String::from_utf8_lossy(&output.stderr)).to_string())
    }

    fn forward_spec(local: &Path, remote: &str) -> Result<String, String> {
        // ssh splits `-L local:remote` on colons, so neither side can contain one.
        if local.to_string_lossy().contains(':') || remote.contains(':') {
            return Err("paths containing ':' cannot be forwarded".into());
        }
        Ok(format!("{}:{remote}", local.display()))
    }

    pub(crate) fn forward(&self, local: &Path, remote: &str) -> Result<(), String> {
        self.control_op("forward", Some(Self::forward_spec(local, remote)?))
    }

    /// Drop the master. This never stops anything running on the host.
    pub(crate) fn exit_master(&self) {
        let _ = self.control_op("exit", None);
    }

    pub(crate) fn probe(&self) -> Result<Probe, String> {
        parse_probe(&self.exec_ok(PROBE_SCRIPT, RemoteStdin::None, Duration::from_secs(30))?)
    }

    pub(crate) fn runtime_installed(&self, runtime: &str) -> Result<bool, String> {
        Ok(self
            .exec(&format!("test -f {}/.complete", shell_quote(runtime)), RemoteStdin::None, Duration::from_secs(20))?
            .status
            .success())
    }

    /// Stream a bundled `.tar.gz` into `<runtime>.tmp`, verify its MANIFEST, then move it into
    /// place. A directory named by hash is never overwritten.
    pub(crate) fn install_runtime(&self, runtime: &str, archive: std::fs::File) -> Result<(), String> {
        let dir = shell_quote(runtime);
        let script = format!(
            "set -e; rm -rf {dir}.tmp; mkdir -p {dir}.tmp; tar -xzf - -C {dir}.tmp; (cd {dir}.tmp && if command -v sha256sum >/dev/null 2>&1; then sha256sum -c MANIFEST; else shasum -a 256 -c MANIFEST; fi >/dev/null); touch {dir}.tmp/.complete; mv {dir}.tmp {dir}"
        );
        self.exec_ok(&script, RemoteStdin::File(archive), Duration::from_secs(600)).map(|_| ())
    }
}

pub(crate) const DISCONNECTED: &str = "remote host disconnected";

type Pending = std::sync::Arc<Mutex<HashMap<u64, mpsc::Sender<HostReply>>>>;

/// The long-lived `alinery-vinculum-daemon --host-service` process on the host, spoken to over one ssh channel in
/// the frames of `host_wire`. Closing it releases the repo locks it holds and stops nothing else.
pub(crate) struct HostChannel {
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    pending: Pending,
    next_id: AtomicU64,
    alive: std::sync::Arc<AtomicBool>,
}

impl HostChannel {
    pub(crate) fn open(conn: &HostConn, service_binary: &str) -> Result<Self, String> {
        let mut command = conn.base();
        command
            .arg("-T")
            .arg(&conn.host)
            .arg(format!("{} --host-service --app-version {}", shell_quote(service_binary), env!("CARGO_PKG_VERSION")))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        Self::attach(command.spawn().map_err(|error| format!("start the repo service: {error}"))?)
    }

    /// Speak to a host service that is already running as `child` (piped stdin and stdout). `open` is this over ssh; a test
    /// runs the service directly.
    pub(crate) fn attach(mut child: Child) -> Result<Self, String> {
        let stdin = child.stdin.take().ok_or("repo service stdin")?;
        let stdout = child.stdout.take().ok_or("repo service stdout")?;

        let pending: Pending = Default::default();
        let alive = std::sync::Arc::new(AtomicBool::new(true));
        let (hello_tx, hello_rx) = mpsc::channel();
        pending.lock().unwrap_or_else(|e| e.into_inner()).insert(HELLO_ID, hello_tx);
        {
            let (pending, alive) = (std::sync::Arc::clone(&pending), std::sync::Arc::clone(&alive));
            std::thread::spawn(move || {
                let mut stdout = BufReader::new(stdout);
                // Whatever a login shell printed ahead of the service's marker line is skipped.
                if host_wire::skip_to_marker(&mut stdout) {
                    while let Some(bytes) = host_wire::read_frame(&mut stdout) {
                        // A frame that is not a reply is skipped.
                        let Ok(reply) = HostReply::decode(bytes.as_slice()) else { continue };
                        let sender = pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&reply.id);
                        if let Some(sender) = sender {
                            let _ = sender.send(reply);
                        }
                    }
                }
                alive.store(false, Ordering::SeqCst);
                // Dropping every sender wakes each waiter with a disconnect.
                pending.lock().unwrap_or_else(|e| e.into_inner()).clear();
            });
        }
        // The hello proves this stdout is the repo service and not a shell printing something else.
        match hello_rx.recv_timeout(Duration::from_secs(20)) {
            Ok(HostReply {
                body: Some(host_reply::Body::Hello(_)),
                ..
            }) => {}
            Ok(HostReply {
                body: Some(host_reply::Body::Error(message)),
                ..
            }) => return Err(message),
            _ => return Err("the repo service did not start on the host".to_string()),
        }
        Ok(Self {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            pending,
            next_id: AtomicU64::new(1),
            alive,
        })
    }

    #[cfg(test)]
    pub(crate) fn kill_for_test(&self) {
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        let _ = child.kill();
        let _ = child.wait();
    }

    pub(crate) fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    pub(crate) fn call(&self, op: HostOp, timeout: Duration) -> Result<Value, String> {
        if !self.is_alive() {
            return Err(DISCONNECTED.to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = mpsc::channel();
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).insert(id, sender);
        let bytes = host_wire::encode_request(id, op);
        let written = {
            let mut stdin = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
            stdin.write_all(&bytes).and_then(|()| stdin.flush())
        };
        if written.is_err() {
            self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            return Err(DISCONNECTED.to_string());
        }
        match receiver.recv_timeout(timeout) {
            Ok(reply) => host_wire::reply_value(reply),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                Err("the remote host did not answer in time".to_string())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(DISCONNECTED.to_string()),
        }
    }
}

impl Drop for HostChannel {
    fn drop(&mut self) {
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        let _ = child.kill();
        let _ = child.wait();
    }
}

// ── connect ────────────────────────────────────────────────────────────────────────────

/// Where the bundled runtimes live: the release resource dir, then beside the executable, then
/// the source tree for `tauri dev`. `ALINERY_REMOTE_RUNTIME_DIR` overrides it for tests.
pub(crate) fn bundled_runtime_dir<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(dir) = std::env::var_os("ALINERY_REMOTE_RUNTIME_DIR") {
        candidates.push(PathBuf::from(dir));
    }
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(resources.join("remote"));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|parent| parent.join("remote"))) {
        candidates.push(dir);
    }
    candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/remote"));
    candidates
        .into_iter()
        .find(|dir| dir.join("manifest.json").is_file())
        .ok_or_else(|| "this build of Alinery has no bundled remote runtimes".to_string())
}

/// Whether the runtime this app bundles for the host differs from the one the host's session runs: the app was rebuilt, or its
/// bundle replaced, since the host connected. A restart from the session's runtime would then start the same old code.
/// Decided from the triple chosen at connect, so it costs no ssh round trip.
pub(crate) fn runtime_is_stale(manifest: &RuntimeManifest, triple: &str, running_hash: &str) -> Result<bool, String> {
    manifest
        .targets
        .get(triple)
        .map(|target| target.runtime_hash != running_hash)
        .ok_or_else(|| format!("this build has no runtime for {triple}"))
}

pub(crate) fn load_manifest(dir: &Path) -> Result<RuntimeManifest, String> {
    let text = std::fs::read_to_string(dir.join("manifest.json")).map_err(|error| format!("read the runtime manifest: {error}"))?;
    serde_json::from_str(&text).map_err(|error| format!("the runtime manifest is invalid: {error}"))
}

const SERVICE_TIMEOUT: Duration = Duration::from_secs(30);

fn write_remote_file(channel: &HostChannel, path: String, contents: String) -> Result<(), String> {
    channel.call(HostOp::WriteFile { path: path.into(), contents }, SERVICE_TIMEOUT).map(|_| ())
}

const SHARE_HOSTED: &str = "hosted-models";
const SHARE_CUSTOM: &str = "custom-providers";
const SHARE_GROK: &str = "grok";
const SHARE_KEY: &str = "key:";

fn key_providers(items: &[String]) -> Vec<String> {
    items.iter().filter_map(|item| item.strip_prefix(SHARE_KEY)).map(str::to_string).collect()
}

/// A host from before sharing was a choice keeps what it was given (hosted models, custom
/// providers, the Grok key, the API keys this Mac held), and nothing new is added silently later.
pub(crate) fn inherited_sharing(credentials: &Path) -> Result<RemoteSharing, String> {
    let mut shared: Vec<String> = [SHARE_HOSTED, SHARE_CUSTOM, SHARE_GROK].map(str::to_string).into();
    for (provider, kind) in alinery_core::credential_sync::kinds(credentials)? {
        if kind == "api_key" {
            shared.push(format!("{SHARE_KEY}{provider}"));
        }
    }
    Ok(RemoteSharing {
        reviewed: true,
        placed: shared.clone(),
        shared,
        erased_sign_ins: Vec::new(),
    })
}

/// Whether this host may receive the Grok credential, without opening any credential file.
pub(crate) fn remote_share_grok(local: &AppConfig, host_id: &str) -> Result<bool, String> {
    match local.remote_hosts.get(host_id).ok_or("unknown remote host")?.sharing.as_ref() {
        None => Ok(true),
        Some(sharing) => Ok(sharing.reviewed && sharing.shared.iter().any(|shared| shared == SHARE_GROK)),
    }
}

/// Write only the host's allowlisted app config; credential, provider and inference sync stay in `sync_config`.
pub(crate) fn sync_remote_app_config(channel: &HostChannel, local: &AppConfig, host_id: &str, config_dir: &str, share_grok: bool) -> Result<(), String> {
    let repos: Vec<String> = local
        .known_repos
        .iter()
        .filter_map(|key| match RepoRef::parse(key) {
            Ok(RepoRef::Remote { host_id: id, path }) if id == host_id => Some(path),
            _ => None,
        })
        .collect();
    write_remote_file(channel, format!("{config_dir}/app.toml"), render_remote_app_toml(local, &repos, share_grok)?)
}

/// Push this Mac's settings to the host's private config directory, and the credentials the user
/// chose for it. Browser sign-ins are never copied. Returns the host's sharing record to keep.
pub(crate) fn sync_config(channel: &HostChannel, local: &AppConfig, host_id: &str, config_dir: &str, app_config: &Path) -> Result<RemoteSharing, String> {
    let host = local.remote_hosts.get(host_id).ok_or("unknown remote host")?;
    let local_dir = app_config.parent().ok_or("app config has no parent directory")?;
    let credentials = local_dir.join("provider-credentials.json");
    let legacy = host.sharing.is_none();
    let mut sharing = match &host.sharing {
        Some(sharing) => sharing.clone(),
        None => inherited_sharing(&credentials)?,
    };
    let wants = |item: &str| sharing.reviewed && sharing.shared.iter().any(|shared| shared == item);
    sync_remote_app_config(channel, local, host_id, config_dir, wants(SHARE_GROK))?;
    if !sharing.reviewed {
        return Ok(sharing);
    }

    let set = alinery_core::credential_sync::api_keys(&credentials, &key_providers(&sharing.shared))?;
    let remove: Vec<String> = key_providers(&sharing.placed).into_iter().filter(|provider| !set.contains_key(provider)).collect();
    let mut placed: Vec<String> = set.keys().map(|provider| format!("{SHARE_KEY}{provider}")).collect();
    let erased = channel.call(
        HostOp::SyncCredentials {
            path: format!("{config_dir}/provider-credentials.json").into(),
            set,
            remove,
            erase_oauth: legacy,
        },
        SERVICE_TIMEOUT,
    )?;
    if legacy {
        sharing.erased_sign_ins = serde_json::from_value(erased).map_err(|error| format!("read the erased sign-ins: {error}"))?;
    }
    // inference.json is refreshed by the app, so a shared copy is re-pushed on every connect.
    for (item, source, name) in [
        (SHARE_CUSTOM, local_dir.join("custom-providers.json"), "custom-providers.json"),
        (SHARE_HOSTED, alinery_core::inference_path(&alinery_core::pairing_config_dir(app_config)), "inference.json"),
    ] {
        let path = format!("{config_dir}/{name}");
        match std::fs::read_to_string(&source) {
            Ok(contents) if wants(item) => {
                write_remote_file(channel, path, contents)?;
                placed.push(item.to_string());
            }
            _ if sharing.placed.iter().any(|placed| placed == item) => {
                channel.call(HostOp::RemoveFile { path: path.into() }, SERVICE_TIMEOUT)?;
            }
            _ => {}
        }
    }
    sharing.placed = placed;
    Ok(sharing)
}

/// Keep the sharing record a sync produced, if it changed.
fn record_sharing<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str, sharing: RemoteSharing) -> Result<(), String> {
    let mut config = load_app_config(app);
    match config.remote_hosts.get_mut(host_id) {
        Some(host) if host.sharing.as_ref() != Some(&sharing) => {
            host.sharing = Some(sharing);
            write_app_config(app, &config)
        }
        _ => Ok(()),
    }
}

/// Connect to a configured host: ssh master, probe, runtime install, repo service, settings.
/// Runs blocking; callers put it on a worker thread and poll `RemoteManager::status`.
pub(crate) fn connect_host<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, host_id: &str, trust: bool) -> Result<(), String> {
    let result = connect_inner(app, state, host_id, trust);
    match &result {
        Ok(()) => state.remotes.set(host_id, "connected", "", None),
        Err(error) => state.remotes.set(host_id, "failed", "", Some(error.clone())),
    }
    result
}

fn connect_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, host_id: &str, trust: bool) -> Result<(), String> {
    let config = load_app_config(app);
    let host = config.remote_hosts.get(host_id).cloned().ok_or("unknown remote host")?;
    let phase = |label: &str| state.remotes.set(host_id, "connecting", label, None);

    // A reconnect replaces the old channel; dropping it only ends its ssh process.
    drop(state.remotes.remove_session(host_id));
    phase("Connecting");
    let conn = HostConn::new(host_id, &host.ssh_args)?;
    conn.ensure_master(trust).map_err(|failure| failure.to_string())?;

    phase("Checking the host");
    let probe = conn.probe()?;
    let bundle = bundled_runtime_dir(app)?;
    let manifest = load_manifest(&bundle)?;
    let (triple, target) = select_target(&probe, &manifest)?;
    let launcher = choose_launcher(&probe)?;
    let root = remote_root(&probe.home);
    let runtime = runtime_dir(&root, &target.runtime_hash);
    if !conn.runtime_installed(&runtime)? {
        phase("Installing the runtime");
        let archive = std::fs::File::open(bundle.join(&target.archive)).map_err(|error| format!("open the bundled runtime: {error}"))?;
        conn.install_runtime(&runtime, archive)?;
    }

    phase("Starting the repo service");
    let app_config = app_config_path(app)?;
    let config_dir = remote_config_dir(&root, &alinery_core::app_config_identity(&app_config));
    let channel = HostChannel::open(&conn, &format!("{runtime}/alinery-vinculum-daemon"))?;
    phase("Syncing settings");
    record_sharing(app, host_id, sync_config(&channel, &config, host_id, &config_dir, &app_config)?)?;

    // Remember what the host looked like, so the list can show it while offline.
    let mut latest = load_app_config(app);
    if let Some(entry) = latest.remote_hosts.get_mut(host_id) {
        entry.home = Some(probe.home.clone());
        entry.platform = Some(platform_label(&probe));
        entry.glibc = probe.glibc.clone();
        write_app_config(app, &latest)?;
    }
    state.remotes.install_session(
        host_id,
        RemoteSession {
            conn,
            channel,
            launcher,
            root,
            triple: triple.to_string(),
            runtime_hash: target.runtime_hash.clone(),
            config_dir,
            secrets_dir: remote_secrets_dir(&app_config, host_id)?,
        },
    );
    Ok(())
}

// A remote daemon cannot tell that a UI-only request (approving a step's completion) comes from this
// app: over the ssh forward its peer is `sshd`. So the app that starts a daemon gives it a secret,
// through a file the daemon deletes at startup, and keeps its own copy here, owner-only, per repo.
// The host never holds the secret on disk once the daemon is up.

pub(crate) fn remote_secrets_dir(app_config: &Path, host_id: &str) -> Result<PathBuf, String> {
    Ok(app_config_dir_of(app_config).ok_or("app config root unavailable")?.join("remote").join(host_id))
}

/// The local forwarded socket and the host's RPC socket it reaches, for one repo (a unix-socket forward on the host's master).
pub(crate) fn rpc_forward(host_id: &str, repo_path: &str) -> Result<(PathBuf, String), String> {
    let remote_socket = alinery_core::rpc_socket_path(Path::new(repo_path), None).to_string_lossy().into_owned();
    let local = forward_socket(&control_dir(alinery_core::effective_uid()), host_id, &remote_socket)?;
    Ok((local, remote_socket))
}

/// Open the RPC forward and ask the daemon `Hello` through it. Re-requesting a forward that exists is harmless.
fn rpc_hello(session: &RemoteSession, repo_path: &str, wait: Duration) -> Result<crate::daemon_rpc::HelloResponse, String> {
    let (local, remote_socket) = rpc_forward(&session.conn.host_id, repo_path)?;
    let secret_path = crate::daemon::rpc_secret_path(&session.secrets_dir, repo_path, "");
    let deadline = Instant::now() + wait;
    loop {
        let _ = session.conn.forward(&local, &remote_socket);
        let hello = crate::daemon_rpc::hello_at(&local, &secret_path, REMOTE_OBSERVE_TIMEOUT);
        match hello {
            Ok(hello) => return Ok(hello),
            Err(error) if Instant::now() >= deadline => return Err(error),
            Err(_) => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

/// Bring up (or reconnect to) a remote repo's daemon: forward its RPC socket, start the daemon if nothing answers `Hello`
/// there, and return what it answered. Never stops anything.
pub(crate) fn ensure_remote_daemon(session: &RemoteSession, repo_path: &str, app_config_identity: &str) -> Result<(crate::daemon_rpc::HelloResponse, DaemonCompat), String> {
    // A reachable socket is not a live daemon: over a forward `connect` succeeds whenever the master is up, so
    // liveness is a `Hello` round trip. A daemon started elsewhere, with a token this Mac does not have, looks dead here.
    let hello = match rpc_hello(session, repo_path, Duration::ZERO) {
        Ok(hello) => hello,
        Err(_) => {
            let repo_hash = crate::daemon::fnv1a64_hex(repo_path);
            let runtime = runtime_dir(&session.root, &session.runtime_hash);
            // The token goes to the host in a file only the daemon reads, and its copy is kept here per repo and lane (the
            // remote lane is "") before the daemon exists, so a successful start can never lack its copy.
            let rpc_secret = crate::daemon::new_rpc_secret()?;
            let rpc_secret_file = format!("{}/rpc-secrets/{}.rpc", session.config_dir, &repo_hash[..12]);
            crate::daemon::store_pending_rpc_secret(&session.secrets_dir, repo_path, "", &rpc_secret)?;
            session.channel.call(
                HostOp::WriteFile {
                    path: rpc_secret_file.clone().into(),
                    contents: rpc_secret,
                },
                SERVICE_TIMEOUT,
            )?;
            let (launch, unit) = match session.launcher {
                Launcher::SystemdRun => (Launch::SystemdRun, Some(format!("alinery-daemon-{}", &repo_hash[..12]))),
                Launcher::Setsid | Launcher::Nohup => (Launch::Direct, None),
            };
            session.channel.call(
                HostOp::SpawnDaemon {
                    repo: repo_path.into(),
                    app_config: format!("{}/app.toml", session.config_dir).into(),
                    binary: format!("{runtime}/alinery-vinculum-daemon").into(),
                    build_id: session.runtime_hash.clone(),
                    namespace: None,
                    log: format!("{}/logs/daemon-{}.log", session.config_dir, &repo_hash[..12]).into(),
                    launch,
                    unit,
                    rpc_secret_file: Some(rpc_secret_file.into()),
                },
                SERVICE_TIMEOUT,
            )?;
            rpc_hello(session, repo_path, Duration::from_secs(30)).map_err(|error| {
                format!("the daemon did not answer Hello on the host (it did not start, or another Alinery started it; see its log under the remote config directory): {error}")
            })?
        }
    };
    // An unusable daemon is returned, not refused: the caller records it as a conflict and the
    // user decides whether to replace it (`stop_remote_daemon`).
    let compat = crate::daemon::classify_hello(&hello, &session.runtime_hash, app_config_identity);
    Ok((hello, compat))
}

/// What the banner shows for a daemon this app cannot use: one owner that cannot be taken over
/// (a remote daemon is replaced by restarting it) and the sessions that restart would end.
fn remote_conflict(session: &RemoteSession, key: &str, path: &str, hello: &crate::daemon_rpc::HelloResponse, compat: DaemonCompat, app_config_identity: &str) -> DaemonConflict {
    let impact = match rpc_forward(&session.conn.host_id, path)
        .and_then(|(local, _)| crate::daemon_rpc::live_sessions_at(&local, &crate::daemon::rpc_secret_path(&session.secrets_dir, path, "")))
    {
        Ok(ids) => TakeoverImpact::Known {
            sessions: ids.into_iter().map(|id| TakeoverSession { id, name: None }).collect(),
        },
        Err(detail) => TakeoverImpact::Unknown { detail },
    };
    let issue = match compat {
        DaemonCompat::AppConfigMismatch => "The daemon on the host was started with other settings than this app's.".to_string(),
        _ => format!("The daemon on the host speaks protocol {}; this app speaks {PROTOCOL_VERSION}.", hello.protocol),
    };
    DaemonConflict {
        starter: Some(crate::daemon::DaemonStarter::new(&hello.started_by, &hello.os_user)),
        joinable: false,
        repo: key.to_string(),
        app_protocol: PROTOCOL_VERSION,
        app_config_identity: app_config_identity.to_string(),
        owners: vec![DaemonOwnerConflict {
            lane: String::new(),
            pid: None,
            protocol: Some(hello.protocol),
            build_id: Some(hello.build_id.clone()),
            app_config_identity: Some(hello.app_config_identity.clone()),
            impact,
            takeover_unavailable: Some("Restart the daemon on the host to replace it.".to_string()),
        }],
        issues: vec![issue],
        repairable_tasks: Vec::new(),
        outdated: false,
    }
}

/// A forwarded socket costs a channel open plus the request.
pub(crate) const REMOTE_OBSERVE_TIMEOUT: Duration = Duration::from_secs(3);

pub(crate) fn connected_session(state: &AppState, host_id: &str) -> Result<std::sync::Arc<RemoteSession>, String> {
    state
        .remotes
        .session(host_id)
        .filter(|session| session.channel.is_alive())
        .ok_or_else(|| format!("not connected to {host_id}; connect first"))
}

/// Run a typed repo operation on a connected host and decode its answer. The remote half of
/// an in-process core call: both run the same function in alinery-core.
pub(crate) fn remote_call<T: serde::de::DeserializeOwned>(state: &AppState, host_id: &str, op: HostOp) -> Result<T, String> {
    remote_call_within(state, host_id, op, SERVICE_TIMEOUT)
}

/// Zipping or unzipping a large `.alinery` outlasts an ordinary call.
pub(crate) const BACKUP_TIMEOUT: Duration = Duration::from_secs(30 * 60);

pub(crate) fn remote_call_within<T: serde::de::DeserializeOwned>(state: &AppState, host_id: &str, op: HostOp, timeout: Duration) -> Result<T, String> {
    let value = connected_session(state, host_id)?.channel.call(op, timeout)?;
    serde_json::from_value(value).map_err(|error| format!("unexpected reply from the host: {error}"))
}

/// Claim a remote repo on its host, bring its daemon up through the forward, and record the
/// client where the rest of the app looks for it. `key` is the `alinery+ssh://` entry. A daemon this
/// app cannot use is recorded as a conflict and is not an error: the repo opens, shows only its
/// banner (no board is read through the repo service), and the banner offers to restart the daemon.
fn attach_remote_repo(state: &AppState, session: &RemoteSession, app_config: &Path, key: &str, path: &str) -> Result<(), String> {
    let claim = session.channel.call(HostOp::ClaimRepo { repo: path.into() }, SERVICE_TIMEOUT)?;
    let claimed = claim["claimed"] == true;
    let daemons = refresh_box_daemons(state, session);
    let identity = alinery_core::app_config_identity(Path::new(&format!("{}/app.toml", session.config_dir)));
    let ours = rpc_hello(session, path, Duration::ZERO);
    if ours.is_err() {
        // A daemon that answers but refuses this app's token is someone else's (a coworker on a shared box, or another Alinery
        // build). Never start a second one beside it: its owner lock would refuse it anyway, after a long wait.
        let (local, _) = rpc_forward(&session.conn.host_id, path)?;
        if crate::daemon_rpc::refuses_our_token(&local) {
            let record = daemons.iter().find(|daemon| daemon.repo == path && daemon.lane.is_empty());
            if let Some(record) = record {
                let origin = DaemonOrigin {
                    version: record.version.clone(),
                    protocol: Some(record.protocol),
                    started_by: record.started_by.clone(),
                    os_user: record.os_user.clone(),
                };
                state.set_daemon_origin(Path::new(key), origin);
            }
            state.set_daemon_conflict(Path::new(key), foreign_conflict(key, record, &identity));
            return Ok(());
        }
        if !claimed {
            return Err("repo-busy: another Alinery window holds this repository on the host".to_string());
        }
    }
    let (hello, compat) = match ours {
        Ok(hello) => {
            let compat = crate::daemon::classify_hello(&hello, &session.runtime_hash, &identity);
            (hello, compat)
        }
        Err(_) => ensure_remote_daemon(session, path, &identity)?,
    };
    state.set_daemon_hello(Path::new(key), &hello);
    // Other settings than this app's, yet it takes this app's token: someone else started it and let this app in. It runs on its
    // starter's settings and sign-ins; the footer says whose.
    if compat.usable() || compat == DaemonCompat::AppConfigMismatch {
        state.set_daemon(Path::new(key), compat);
        // The repository half of readying a repo, which a remote one never had. A failure leaves the repo as it was.
        if let Err(error) = ensure_remote_repo_ready(session, path) {
            crate::daemon::log_ensure_ready_failed(app_config, key, &error);
        }
    } else {
        state.set_daemon_conflict(Path::new(key), remote_conflict(session, key, path, &hello, compat, &identity));
    }
    Ok(())
}

/// The host's daemons, whoever started them, kept for the footer. A runtime too old to list them reads as none.
fn refresh_box_daemons(state: &AppState, session: &RemoteSession) -> Vec<crate::host_wire::HostDaemon> {
    let daemons: Vec<crate::host_wire::HostDaemon> = session
        .channel
        .call(HostOp::ListDaemons, SERVICE_TIMEOUT)
        .ok()
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default();
    state
        .box_daemons
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(session.conn.host_id.clone(), daemons.clone());
    daemons
}

/// A daemon on the host that refuses this app's token. This app cannot stop it (it holds no token to ask with), so the banner
/// names who started it and, when the protocols match, offers to ask its members to let this app in.
pub(crate) fn foreign_conflict(key: &str, record: Option<&crate::host_wire::HostDaemon>, app_config_identity: &str) -> DaemonConflict {
    let starter = record.map(|record| crate::daemon::DaemonStarter::new(&record.started_by, &record.os_user));
    let who = match &starter {
        Some(starter) if starter.mine => "Another Alinery on this computer".to_string(),
        Some(starter) if !starter.started_by.is_empty() => starter.started_by.clone(),
        _ => "Someone else".to_string(),
    };
    // No record (a daemon from before records, or a host where they cannot be written): let the members decide.
    let joinable = record.is_none_or(|record| record.protocol == PROTOCOL_VERSION);
    let issue = match record {
        Some(record) if !joinable => format!(
            "{who} started this daemon with another Alinery version (protocol {}; this app speaks {PROTOCOL_VERSION}). Ask them to update or restart it.",
            record.protocol
        ),
        _ => format!("{who} started this daemon. Anyone already using it can let you in."),
    };
    DaemonConflict {
        repo: key.to_string(),
        app_protocol: PROTOCOL_VERSION,
        app_config_identity: app_config_identity.to_string(),
        owners: Vec::new(),
        issues: vec![issue],
        repairable_tasks: Vec::new(),
        outdated: false,
        starter,
        joinable,
    }
}

/// How long a join request waits for a member's answer; the daemon forgets it after the same ten minutes.
const JOIN_BUDGET: Duration = Duration::from_secs(10 * 60);

/// Ask the people using a remote repo's daemon, which someone else started, to let this app in, then attach once one does. The
/// daemon keeps running as it is: nothing is restarted, and it stays on its starter's settings and sign-ins.
#[tauri::command]
pub(crate) async fn remote_join_daemon(app: AppHandle, repo: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let RepoRef::Remote { host_id, path } = RepoRef::parse(&repo)? else {
            return Err("only a remote repository's daemon can be joined".to_string());
        };
        if !load_app_config(&app).known_repos.contains(&repo) {
            return Err(format!("unknown repository: {repo}"));
        }
        let session = connected_session(&state, &host_id)?;
        let (local, remote_socket) = rpc_forward(&host_id, &path)?;
        let _ = session.conn.forward(&local, &remote_socket);
        let token = crate::daemon_rpc::join_daemon(&local, &alinery_core::started_by_label(), JOIN_BUDGET)?;
        // Kept as the pending token, as for a daemon this app starts: the first Hello it passes commits it (`rpc_token`).
        crate::daemon::store_pending_rpc_secret(&session.secrets_dir, &path, "", &token)?;
        let lifecycle = state.repo_lifecycle(Path::new(&repo));
        let _guard = lifecycle.lock().unwrap_or_else(|error| error.into_inner());
        attach_remote_repo(&state, &session, &app_config_path(&app)?, &repo, &path)
    })
    .await
    .map_err(|error| format!("join task: {error}"))?
}

fn ensure_remote_repo_ready(session: &RemoteSession, repo_path: &str) -> Result<(), String> {
    let (local, remote_socket) = rpc_forward(&session.conn.host_id, repo_path)?;
    let _ = session.conn.forward(&local, &remote_socket);
    crate::daemon_rpc::ensure_repo_ready_at(&local, &crate::daemon::rpc_secret_path(&session.secrets_dir, repo_path, ""))
}

/// Longest the host may take to let go of a stopped daemon's socket and lock.
const STOP_TIMEOUT: Duration = Duration::from_secs(60);

// DELIBERATE TEARDOWN ORIGIN (fifth, the remote counterpart of `stop_daemon`). Ends EVERY live
// session of one remote repo, waits until the host's daemon has let go of its socket and lock, runs
// `while_down` (a restore's extraction; a plain stop passes nothing), then starts the daemon from
// the runtime this app bundles now, even when `while_down` failed: a session still on an older
// bundle is reconnected first, which installs the new runtime and brings the host's repos back. Reached only from the
// confirmed Settings stop, the conflict banner's Restart daemon, and a confirmed `restore_backup`;
// nothing here runs on its own.
pub(crate) fn stop_remote_daemon<R: tauri::Runtime, T>(
    app: &AppHandle<R>,
    host_id: &str,
    path: &str,
    while_down: impl FnOnce(&AppState, &RemoteSession) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<AppState>();
    let key = RepoRef::Remote {
        host_id: host_id.to_string(),
        path: path.to_string(),
    }
    .uri();
    if !load_app_config(app).known_repos.contains(&key) {
        return Err(format!("unknown repository: {key}"));
    }
    let session = connected_session(&state, host_id)?;
    let lifecycle = state.repo_lifecycle(Path::new(&key));
    let _guard = lifecycle.lock().unwrap_or_else(|error| error.into_inner());
    // A conflicted daemon is not attached, so talk to the forward directly.
    let (rpc_local, rpc_remote) = rpc_forward(host_id, path)?;
    let _ = session.conn.forward(&rpc_local, &rpc_remote);
    // A daemon that does not answer has nothing to end; the attach below starts a new one.
    if rpc_hello(&session, path, Duration::ZERO).is_ok() {
        // The host's daemons are started by this app's runtime, which serves `alinery.v1`, so there is no older wire to fall back to.
        crate::daemon_rpc::shutdown_daemon(&key, &app_config_path(app)?, None, crate::daemon_rpc::ShutdownOrigin::StopRemote, "", None, || {
            Err("the daemon on the host did not accept the shutdown on its RPC socket".to_string())
        })?;
        session.channel.call(HostOp::WaitDaemonGone { repo: path.into() }, STOP_TIMEOUT)?;
        state.clear_daemon(Path::new(&key));
    }
    let done = while_down(&state, &session);
    // A failed look is not a reason to refuse the restart: it falls back to the runtime the session already has.
    let stale = bundled_runtime_dir(app)
        .and_then(|bundle| load_manifest(&bundle))
        .and_then(|manifest| runtime_is_stale(&manifest, &session.triple, &session.runtime_hash))
        .unwrap_or_else(|error| {
            alinery_core::append_exception(
                &app_config_path(app).unwrap_or_default(),
                &format!("app.remote-runtime-check-failed host={host_id} err={}", alinery_core::quote_log_value(&error)),
            );
            false
        });
    if stale {
        // The reconnect installs the new runtime, opens a repo service from it and attaches every repo on the host (daemons
        // that are still running are reused, never stopped). It takes the host's connect lock and replaces this session, so both are released first.
        drop(_guard);
        drop(session);
        return done.and_then(|value| connect_and_attach(app, host_id, false).map(|()| value));
    }
    let attached = attach_remote_repo(&state, &session, &app_config_path(app)?, &key, path);
    // The caller's own failure is the one worth reading; a failed attach still shows on the banner.
    done.and_then(|value| attached.map(|()| value))
}

/// The hosts that `known_repos` lists remote repositories on.
pub(crate) fn remote_host_ids(known: &[String]) -> BTreeSet<String> {
    known
        .iter()
        .filter_map(|key| match RepoRef::parse(key) {
            Ok(RepoRef::Remote { host_id, .. }) => Some(host_id),
            _ => None,
        })
        .collect()
}

/// After (re)connecting, bring back every known repo on the host. Failures are per repo: one
/// busy repository must not hide the others.
fn attach_host_repos<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, session: &RemoteSession, host_id: &str) {
    for key in load_app_config(app).known_repos {
        if let Ok(RepoRef::Remote { host_id: id, path }) = RepoRef::parse(&key) {
            if id == host_id {
                let Ok(app_config) = app_config_path(app) else { continue };
                if let Err(error) = attach_remote_repo(state, session, &app_config, &key, &path) {
                    alinery_core::append_exception(
                        &app_config,
                        &format!(
                            "app.remote-attach-failed repo={} err={}",
                            alinery_core::quote_log_value(&key),
                            alinery_core::quote_log_value(&error)
                        ),
                    );
                }
            }
        }
    }
    push_hosted_inference(app, host_id);
}

/// The hosted token reaches a host's daemon as a settings write, not only as the
/// `inference.json` that `sync_config` pushes at connect (a file that goes stale between connects). One call
/// per host is enough: every daemon on a host shares its app-config directory. A host that was not
/// offered the hosted models, or a local file that is not there, is left alone; a daemon this app cannot
/// call (a conflict, or none yet) is logged and the connect-time file stays what it has.
pub(crate) fn push_hosted_inference<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str) {
    let config = load_app_config(app);
    let wanted = config
        .remote_hosts
        .get(host_id)
        .and_then(|host| host.sharing.as_ref())
        .is_some_and(|sharing| sharing.reviewed && sharing.shared.iter().any(|item| item == SHARE_HOSTED));
    let Ok(app_config) = app_config_path(app) else { return };
    let Some(session) = app.state::<AppState>().remotes.session(host_id).filter(|session| session.channel.is_alive()) else {
        return;
    };
    let Ok(body) = std::fs::read_to_string(alinery_core::inference_path(&alinery_core::pairing_config_dir(&app_config))) else {
        return;
    };
    if !wanted {
        return;
    }
    let mut last = None;
    for key in &config.known_repos {
        let Ok(RepoRef::Remote { host_id: id, path }) = RepoRef::parse(key) else { continue };
        if id != host_id {
            continue;
        }
        let sent = rpc_forward(host_id, &path).and_then(|(local, remote_socket)| {
            let _ = session.conn.forward(&local, &remote_socket);
            crate::daemon_rpc::write_hosted_inference_at(&local, &crate::daemon::rpc_secret_path(&session.secrets_dir, &path, ""), &body)
        });
        match sent {
            Ok(()) => return,
            Err(error) => last = Some(error),
        }
    }
    if let Some(error) = last {
        alinery_core::append_exception(
            &app_config,
            &format!(
                "app.remote-hosted-inference-failed host={} err={}",
                alinery_core::quote_log_value(host_id),
                alinery_core::quote_log_value(&error)
            ),
        );
    }
}

/// `push_hosted_inference` to every host with a remote repository, after the background refresh.
pub(crate) fn push_hosted_inference_to_hosts<R: tauri::Runtime>(app: &AppHandle<R>) {
    for host_id in remote_host_ids(&load_app_config(app).known_repos) {
        push_hosted_inference(app, &host_id);
    }
}

/// `set_active_repo` for a remote key: it must be known and its host connected.
pub(crate) fn activate_remote_repo<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, key: &str) -> Result<AppConfig, String> {
    let RepoRef::Remote { host_id, path } = RepoRef::parse(key)? else {
        return Err("not a remote repository".into());
    };
    let mut config = load_app_config(app);
    if !config.known_repos.iter().any(|known| known == key) {
        return Err(format!("unknown repository: {key}"));
    }
    let session = connected_session(state, &host_id)?;
    attach_remote_repo(state, &session, &app_config_path(app)?, key, &path)?;
    config.active_repo = key.to_string();
    write_app_config(app, &config)?;
    set_active_repo_global(Some(PathBuf::from(key)))?;
    Ok(sanitize_app_config(config))
}

// ── commands ───────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub(crate) struct RemoteHostView {
    pub(crate) host_id: String,
    pub(crate) label: String,
    /// What the user typed, as stored (flags then host), for display.
    pub(crate) destination: String,
    pub(crate) state: String,
    /// True only for a `failed` host nothing will retry: not wanted, or an error retrying cannot fix.
    /// `failed` alone also shows for the moment before the supervisor marks a dropped link `reconnecting`.
    pub(crate) gave_up: bool,
    pub(crate) phase: String,
    pub(crate) error: Option<String>,
    pub(crate) home: Option<String>,
    pub(crate) platform: Option<String>,
    /// False for a host that has not been told what it may receive yet.
    pub(crate) sharing_reviewed: bool,
    /// Sign-ins removed from this host that the user has not acknowledged.
    pub(crate) erased_sign_ins: Vec<String>,
}

fn host_view(state: &AppState, host_id: &str, host: &RemoteHost, auto_reconnect: bool) -> RemoteHostView {
    let status = state.remotes.status(host_id);
    RemoteHostView {
        host_id: host_id.to_string(),
        label: host.label.clone(),
        destination: host.ssh_args.join(" "),
        gave_up: state.remotes.gave_up(host_id, &status, auto_reconnect),
        state: status.state,
        phase: status.phase,
        error: status.error,
        home: host.home.clone(),
        platform: host.platform.clone(),
        sharing_reviewed: host.sharing.as_ref().is_none_or(|sharing| sharing.reviewed),
        erased_sign_ins: host.sharing.as_ref().map(|sharing| sharing.erased_sign_ins.clone()).unwrap_or_default(),
    }
}

pub(crate) fn host_views<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState) -> Vec<RemoteHostView> {
    let config = load_app_config(app);
    config
        .remote_hosts
        .iter()
        .map(|(id, host)| host_view(state, id, host, config.global.remote.auto_reconnect))
        .collect()
}

#[tauri::command]
pub(crate) fn remote_hosts(app: AppHandle, state: State<'_, AppState>) -> Vec<RemoteHostView> {
    host_views(&app, &state)
}

/// The Runtime panel's rows: each ssh host's runtime against the bundle, and each known repo's daemon as the app last saw it.
/// Read from memory and the bundle's manifest only, never ssh or `Hello`, so opening the panel never waits on a host.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct RuntimeStatus {
    pub(crate) hosts: Vec<HostRuntime>,
    pub(crate) repos: Vec<RepoRuntime>,
    /// The wire protocol this app speaks, which each row's `protocol` is read against.
    pub(crate) protocol: u32,
    /// What the bridge has carried to and from this computer's daemons.
    pub(crate) local_link: crate::daemon_rpc::LinkTraffic,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct HostRuntime {
    pub(crate) host_id: String,
    pub(crate) label: String,
    pub(crate) state: String,
    /// The runtime the host's session runs; `None` while not connected.
    pub(crate) running: Option<String>,
    /// What this app's bundle carries for that host; `None` while not connected or when the bundle lacks it.
    pub(crate) bundled: Option<String>,
    /// What the bridge has carried to and from this host's daemons.
    pub(crate) link: crate::daemon_rpc::LinkTraffic,
    /// Every daemon running on the host, whoever started it, as of the last connect or attach.
    pub(crate) daemons: Vec<crate::host_wire::HostDaemon>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct RepoRuntime {
    pub(crate) repo: String,
    /// `current`, `build_drift` (usable, informational), `joined` (usable: someone else started it and let this app in),
    /// `conflict` (resolve from the banner), or `not_attached`.
    pub(crate) state: &'static str,
    pub(crate) issues: Vec<String>,
    /// A conflict's owners by lane, every one a takeover must stop before this build's daemon starts; empty otherwise.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) owner_lanes: Vec<String>,
    /// The conflict is sessions from an older Alinery: only Back up and reset opens the project.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) outdated: bool,
    /// `local`, or the ssh host id the repo lives on.
    pub(crate) host: String,
    /// The wire protocol its daemon speaks: from `Hello`, or for a conflict from its owners; `None` when nothing said.
    pub(crate) protocol: Option<u32>,
    /// The app release its daemon reported in `Hello`; empty from a daemon too old to say, `None` before any answer.
    pub(crate) version: Option<String>,
    /// How the app that started it described its person and machine; empty when the daemon does not say.
    pub(crate) started_by: String,
    /// The login it runs as.
    pub(crate) os_user: String,
    /// Whether this app (this person on this machine) started it.
    pub(crate) mine: bool,
}

pub(crate) fn repo_runtime(repo: &str, daemon: Option<RepoDaemon>, origin: Option<DaemonOrigin>) -> RepoRuntime {
    let mut protocol = origin.as_ref().and_then(|origin| origin.protocol);
    let mut outdated = false;
    let (state, issues, owner_lanes) = match daemon {
        Some(RepoDaemon::Connected { compat: DaemonCompat::Current }) => ("current", vec![], vec![]),
        Some(RepoDaemon::Connected {
            compat: DaemonCompat::AppConfigMismatch,
        }) => ("joined", vec![], vec![]),
        Some(RepoDaemon::Connected { .. }) => ("build_drift", vec![], vec![]),
        Some(RepoDaemon::Conflicted(conflict)) => {
            protocol = conflict.owners.iter().find_map(|owner| owner.protocol).or(protocol);
            outdated = conflict.outdated;
            ("conflict", conflict.issues, conflict.owners.into_iter().map(|owner| owner.lane).collect())
        }
        None => ("not_attached", vec![], vec![]),
    };
    RepoRuntime {
        repo: repo.to_string(),
        state,
        issues,
        owner_lanes,
        outdated,
        protocol,
        host: crate::daemon_rpc::link_host(repo),
        mine: origin.as_ref().is_some_and(|origin| origin.started_by == alinery_core::started_by_label()),
        started_by: origin.as_ref().map(|origin| origin.started_by.clone()).unwrap_or_default(),
        os_user: origin.as_ref().map(|origin| origin.os_user.clone()).unwrap_or_default(),
        version: origin.map(|origin| origin.version),
    }
}

#[tauri::command]
pub(crate) fn runtime_status(app: AppHandle, state: State<'_, AppState>) -> RuntimeStatus {
    let config = load_app_config(&app);
    let manifest = bundled_runtime_dir(&app).and_then(|bundle| load_manifest(&bundle)).ok();
    let hosts = config
        .remote_hosts
        .iter()
        .map(|(id, host)| {
            let session = state.remotes.session(id);
            HostRuntime {
                host_id: id.clone(),
                label: host.label.clone(),
                state: state.remotes.status(id).state,
                running: session.as_ref().map(|session| session.runtime_hash.clone()),
                bundled: session.and_then(|session| Some(manifest.as_ref()?.targets.get(&session.triple)?.runtime_hash.clone())),
                link: crate::daemon_rpc::link_traffic(id),
                daemons: state.box_daemons.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned().unwrap_or_default(),
            }
        })
        .collect();
    let repos = config
        .known_repos
        .iter()
        .map(|repo| repo_runtime(repo, state.repo_daemon(Path::new(repo)), state.daemon_origin(Path::new(repo))))
        .collect();
    RuntimeStatus {
        hosts,
        repos,
        protocol: alinery_core::PROTOCOL_VERSION,
        local_link: crate::daemon_rpc::link_traffic("local"),
    }
}

/// Validate and remember a destination. Nothing connects yet. `label` names a new host; an
/// existing one keeps its name.
#[tauri::command]
pub(crate) fn remote_add_host(app: AppHandle, state: State<'_, AppState>, destination: String, label: Option<String>) -> Result<RemoteHostView, String> {
    let ssh_args = parse_destination(&destination)?;
    let host_id = host_id(&ssh_args);
    let mut config = load_app_config(&app);
    let auto_reconnect = config.global.remote.auto_reconnect;
    let host = config.remote_hosts.entry(host_id.clone()).or_insert_with(|| RemoteHost {
        label: label
            .map(|label| label.trim().to_string())
            .filter(|label| !label.is_empty() && !label.chars().any(char::is_control))
            .unwrap_or_else(|| ssh_args.last().cloned().unwrap_or_default()),
        ssh_args: ssh_args.clone(),
        // A new host receives no credentials until the user has chosen which.
        sharing: Some(RemoteSharing::default()),
        ..Default::default()
    });
    let view = host_view(&state, &host_id, host, auto_reconnect);
    write_app_config(&app, &config)?;
    Ok(view)
}

/// What the setup step and the host's credentials dialog show: what this Mac could give a host,
/// and what the host is set to receive.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct SharingView {
    pub(crate) reviewed: bool,
    /// Ticked items: the host's choice, or the proposed one for a host that has not been reviewed.
    pub(crate) shared: Vec<String>,
    /// Providers this Mac holds an API key for.
    pub(crate) keys: Vec<String>,
    /// Providers this Mac is signed in to with a browser. These are never copied.
    pub(crate) sign_ins: Vec<String>,
    pub(crate) custom_providers: bool,
    pub(crate) grok: bool,
    /// Whether this Mac has a hosted-model token to give, and when it stops working.
    pub(crate) hosted: bool,
    pub(crate) hosted_expires_at: Option<u64>,
    pub(crate) erased_sign_ins: Vec<String>,
}

pub(crate) fn sharing_view(config: &AppConfig, host_id: &str, app_config: &Path) -> Result<SharingView, String> {
    let host = config.remote_hosts.get(host_id).ok_or("unknown remote host")?;
    let local_dir = app_config.parent().ok_or("app config has no parent directory")?;
    let credentials = local_dir.join("provider-credentials.json");
    let kinds = alinery_core::credential_sync::kinds(&credentials)?;
    let holding = |wanted: &str| kinds.iter().filter(|(_, kind)| *kind == wanted).map(|(provider, _)| provider.clone()).collect::<Vec<_>>();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs());
    let hosted_expires_at = alinery_core::inference_expires_at(&alinery_core::pairing_config_dir(app_config)).filter(|expires| *expires > now);
    let sharing = match &host.sharing {
        Some(sharing) => sharing.clone(),
        None => inherited_sharing(&credentials)?,
    };
    let shared = if sharing.reviewed {
        sharing.shared
    } else if hosted_expires_at.is_some() {
        vec![SHARE_HOSTED.to_string()]
    } else {
        Vec::new()
    };
    Ok(SharingView {
        reviewed: sharing.reviewed,
        shared,
        keys: holding("api_key"),
        sign_ins: holding("oauth"),
        custom_providers: local_dir.join("custom-providers.json").is_file(),
        grok: !config.global.experiments.grok_api_key.trim().is_empty(),
        hosted: hosted_expires_at.is_some(),
        hosted_expires_at,
        erased_sign_ins: sharing.erased_sign_ins,
    })
}

pub(crate) fn valid_share_item(item: &str) -> bool {
    matches!(item, SHARE_HOSTED | SHARE_CUSTOM | SHARE_GROK)
        || item
            .strip_prefix(SHARE_KEY)
            .is_some_and(|provider| !provider.is_empty() && !provider.chars().any(char::is_control))
}

/// Record what a connected host may receive and apply it now: copy what was added, remove what
/// this app copied before and was taken off. Saving also acknowledges any removed sign-ins.
pub(crate) fn set_sharing<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str, mut shared: Vec<String>) -> Result<SharingView, String> {
    if let Some(unknown) = shared.iter().find(|item| !valid_share_item(item)) {
        return Err(format!("unknown item to share: {unknown}"));
    }
    shared.sort();
    shared.dedup();
    let state = app.state::<AppState>();
    let host_lock = state.remotes.lock(host_id);
    let _guard = host_lock.lock().unwrap_or_else(|e| e.into_inner());
    let session = connected_session(&state, host_id)?;
    let app_config = app_config_path(app)?;
    let mut config = load_app_config(app);
    let host = config.remote_hosts.get_mut(host_id).ok_or("unknown remote host")?;
    let sharing = host.sharing.get_or_insert_with(RemoteSharing::default);
    sharing.reviewed = true;
    sharing.shared = shared;
    sharing.erased_sign_ins.clear();
    write_app_config(app, &config)?;
    record_sharing(app, host_id, sync_config(&session.channel, &config, host_id, &session.config_dir, &app_config)?)?;
    sharing_view(&load_app_config(app), host_id, &app_config)
}

#[tauri::command]
pub(crate) async fn remote_sharing(app: AppHandle, host_id: String) -> Result<SharingView, String> {
    tauri::async_runtime::spawn_blocking(move || sharing_view(&load_app_config(&app), &host_id, &app_config_path(&app)?))
        .await
        .map_err(|error| format!("remote sharing task: {error}"))?
}

#[tauri::command]
pub(crate) async fn remote_set_sharing(app: AppHandle, host_id: String, shared: Vec<String>) -> Result<SharingView, String> {
    tauri::async_runtime::spawn_blocking(move || set_sharing(&app, &host_id, shared))
        .await
        .map_err(|error| format!("remote sharing task: {error}"))?
}

/// The names in `~/.ssh/config`, for the "set up a remote" picker.
#[tauri::command]
pub(crate) async fn remote_ssh_aliases() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(load_ssh_aliases)
        .await
        .map_err(|error| format!("ssh aliases task: {error}"))
}

/// Where a destination resolves to. `ssh -G` makes no connection, but it does evaluate the user's
/// own `Match exec` lines, exactly as connecting would.
pub(crate) fn describe_destination(destination: &str) -> Result<SshTarget, String> {
    let args = parse_destination(destination)?;
    let (host, flags) = args.split_last().ok_or("empty ssh destination")?;
    let mut command = Command::new("ssh");
    command.args(flags).arg("-G").arg(host);
    let output = run_command(command, RemoteStdin::None, Duration::from_secs(5))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    parse_ssh_g(&String::from_utf8_lossy(&output.stdout)).ok_or_else(|| "ssh did not report a host".to_string())
}

#[tauri::command]
pub(crate) async fn remote_describe_destination(destination: String) -> Result<SshTarget, String> {
    tauri::async_runtime::spawn_blocking(move || describe_destination(&destination))
        .await
        .map_err(|error| format!("describe task: {error}"))?
}

/// What "Test connection" learned about a host that would be accepted.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct HostTestReport {
    pub(crate) platform: String,
    pub(crate) glibc: Option<String>,
}

/// Reach a destination that is not saved, probe it and apply the same refusals as a real connect, installing nothing.
/// A master this call started is closed again, so a host that is never saved leaves no ssh process; one already open
/// (the host is saved and connected) is left alone.
pub(crate) fn test_destination(destination: &str, manifest: &RuntimeManifest, trust: bool) -> Result<HostTestReport, String> {
    test_ssh_args(&parse_destination(destination)?, manifest, trust)
}

/// `test_destination` for arguments already parsed (the live tests pass options the destination parser refuses).
pub(crate) fn test_ssh_args(ssh_args: &[String], manifest: &RuntimeManifest, trust: bool) -> Result<HostTestReport, String> {
    let conn = HostConn::new(&host_id(ssh_args), ssh_args)?;
    let reused = conn.master_alive();
    let outcome = (|| {
        conn.ensure_master(trust).map_err(|failure| failure.to_string())?;
        let probe = conn.probe()?;
        select_target(&probe, manifest)?;
        choose_launcher(&probe)?;
        Ok(HostTestReport {
            platform: platform_label(&probe),
            glibc: probe.glibc,
        })
    })();
    if !reused {
        conn.exit_master();
    }
    outcome
}

#[tauri::command]
pub(crate) async fn remote_test_host(app: AppHandle, destination: String, trust: bool) -> Result<HostTestReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let manifest = load_manifest(&bundled_runtime_dir(&app)?)?;
        test_destination(&destination, &manifest, trust)
    })
    .await
    .map_err(|error| format!("remote test task: {error}"))?
}

/// Forget a host that never finished its first connect, so a failed setup leaves nothing behind.
/// A host that has connected, or that has repos, is not touched.
pub(crate) fn discard_unconnected_host<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str) -> Result<(), String> {
    let mut config = load_app_config(app);
    let has_repos = config
        .known_repos
        .iter()
        .any(|key| matches!(RepoRef::parse(key), Ok(RepoRef::Remote { host_id: id, .. }) if id == host_id));
    if has_repos || config.remote_hosts.get(host_id).is_none_or(|host| host.home.is_some()) {
        return Ok(());
    }
    disconnect_host(app, host_id);
    config.remote_hosts.remove(host_id);
    write_app_config(app, &config)
}

#[tauri::command]
pub(crate) async fn remote_discard_host(app: AppHandle, host_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || discard_unconnected_host(&app, &host_id))
        .await
        .map_err(|error| format!("discard host task: {error}"))?
}

/// Connect (or reconnect) a host, then bring back every known repo on it.
pub(crate) fn connect_and_attach<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str, trust: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    let was_connected = state.remotes.status(host_id).state == "connected";
    let lock = state.remotes.lock(host_id);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    // The automatic reconnect finished while this call waited for it.
    if !was_connected && state.remotes.status(host_id).state == "connected" {
        return Ok(());
    }
    connect_host(app, &state, host_id, trust)?;
    if let Some(session) = state.remotes.session(host_id) {
        attach_host_repos(app, &state, &session, host_id);
    }
    state.remotes.want(host_id);
    // Open terminals that lost their stream rejoin their sessions.
    let _ = app.emit("remote_host_connected", json!({ "host_id": host_id }));
    Ok(())
}

/// How often the supervisor looks for hosts that dropped.
const SUPERVISOR_TICK: Duration = Duration::from_secs(1);

/// Whether Settings lets the supervisor reconnect on its own (`remote.auto_reconnect`, on unless turned off).
pub(crate) fn auto_reconnect_enabled<R: tauri::Runtime>(app: &AppHandle<R>) -> bool {
    load_app_config(app).global.remote.auto_reconnect
}

/// True when the wall clock moved well past the monotonic one since the last tick: the computer slept. The monotonic
/// clock (`Instant`) stops during sleep on macOS and Linux, so a backoff that was waiting would otherwise wait out its
/// whole delay again after waking.
pub(crate) fn slept_between(mono: Duration, wall: Duration) -> bool {
    wall.saturating_sub(mono) > Duration::from_secs(10)
}

/// Bring back a host that was connected and dropped (network change, sleep, ssh killed). It only
/// ever connects: it never stops a daemon or a session on the host, and it leaves a host the user
/// disconnected alone. Backoff is `RECONNECT_DELAYS_SECS`, started over when the computer wakes.
pub(crate) fn spawn_remote_supervisor<R: tauri::Runtime>(app: AppHandle<R>) {
    std::thread::spawn(move || {
        let mut last = (Instant::now(), std::time::SystemTime::now());
        loop {
            std::thread::sleep(SUPERVISOR_TICK);
            let now = (Instant::now(), std::time::SystemTime::now());
            let woke = slept_between(now.0 - last.0, now.1.duration_since(last.1).unwrap_or_default());
            last = now;
            let Some(state) = app.try_state::<AppState>() else { continue };
            // "Close all repos" ran: the app is on its way out and reconnecting would undo it.
            if state.is_quitting() {
                continue;
            }
            if woke {
                state.remotes.retry_now(now.0);
            }
            for host_id in state.remotes.due_reconnects(now.0, auto_reconnect_enabled(&app)) {
                let app = app.clone();
                std::thread::spawn(move || {
                    let result = connect_and_attach(&app, &host_id, false);
                    if let (Err(error), Ok(app_config)) = (&result, app_config_path(&app)) {
                        alinery_core::append_exception(
                            &app_config,
                            &format!(
                                "app.remote-reconnect-failed host={} err={}",
                                alinery_core::quote_log_value(&host_id),
                                alinery_core::quote_log_value(error)
                            ),
                        );
                    }
                    app.state::<AppState>().remotes.reconnect_finished(&host_id, &result, Instant::now());
                });
            }
        }
    });
}

/// `trust` accepts a first-seen host key after the user said so.
#[tauri::command]
pub(crate) async fn remote_connect(app: AppHandle, host_id: String, trust: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || connect_and_attach(&app, &host_id, trust))
        .await
        .map_err(|error| format!("remote connect task: {error}"))?
}

/// Drop the connection. Sessions keep running on the host; this ends only ssh processes and
/// forgets the local daemon handles, so the board shows the host as offline.
pub(crate) fn disconnect_host<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str) {
    let state = app.state::<AppState>();
    // A connect in flight finishes first (and marks the host wanted), so the user's disconnect wins.
    let lock = state.remotes.lock(host_id);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    state.remotes.unwant(host_id);
    let mut forwards = Vec::new();
    for key in load_app_config(app).known_repos {
        if let Ok(RepoRef::Remote { host_id: id, path }) = RepoRef::parse(&key) {
            if id == host_id {
                state.clear_daemon(Path::new(&key));
                forwards.extend(rpc_forward(host_id, &path).ok().map(|(local, _)| local));
            }
        }
    }
    if let Some(session) = state.remotes.remove_session(host_id) {
        session.conn.exit_master();
    }
    // The master is gone, so these sockets lead nowhere; the next connect binds them afresh.
    for socket in forwards {
        let _ = std::fs::remove_file(socket);
    }
    state.remotes.set(host_id, "idle", "", None);
}

#[tauri::command]
pub(crate) async fn remote_disconnect(app: AppHandle, host_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || disconnect_host(&app, &host_id))
        .await
        .map_err(|error| format!("remote disconnect task: {error}"))
}

fn session_call<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str, op: HostOp) -> Result<Value, String> {
    let state = app.state::<AppState>();
    connected_session(&state, host_id)?.channel.call(op, SERVICE_TIMEOUT)
}

#[tauri::command]
// Generic over the runtime only so a test can poll the command on a mock app.
pub(crate) async fn remote_list_dir<R: tauri::Runtime>(app: AppHandle<R>, host_id: String, path: String, show_hidden: bool) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || session_call(&app, &host_id, HostOp::ListDir { path: path.into(), show_hidden }))
        .await
        .map_err(|error| format!("remote list task: {error}"))?
}

#[tauri::command]
pub(crate) async fn remote_classify(app: AppHandle, host_id: String, path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || session_call(&app, &host_id, HostOp::Classify { path: path.into() }))
        .await
        .map_err(|error| format!("remote classify task: {error}"))?
}

#[tauri::command]
pub(crate) async fn remote_init(app: AppHandle, host_id: String, path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || session_call(&app, &host_id, HostOp::Init { path: path.into() }))
        .await
        .map_err(|error| format!("remote init task: {error}"))?
}

/// List a git checkout on the host as a repository. `path` must be the checkout root that
/// `remote_classify` reported. Returns the key to pass to `set_active_repo`.
pub(crate) fn add_remote_repo<R: tauri::Runtime>(app: &AppHandle<R>, host_id: &str, path: &str) -> Result<String, String> {
    let state = app.state::<AppState>();
    let host_lock = state.remotes.lock(host_id);
    let _guard = host_lock.lock().unwrap_or_else(|e| e.into_inner());
    let session = connected_session(&state, host_id)?;
    let class = session.channel.call(HostOp::Classify { path: path.into() }, SERVICE_TIMEOUT)?;
    if class["kind"] != "checkout" || class["root"] != path {
        return Err(format!("{path} is not the root of a git checkout"));
    }
    let key = RepoRef::Remote {
        host_id: host_id.to_string(),
        path: path.to_string(),
    }
    .uri();
    let mut config = load_app_config(app);
    if !config.known_repos.contains(&key) {
        config.known_repos.push(key.clone());
    }
    write_app_config(app, &config)?;
    // The host's copy of app.toml lists the repos that are on that host, for the daemon and the MCP server that read it there.
    record_sharing(app, host_id, sync_config(&session.channel, &config, host_id, &session.config_dir, &app_config_path(app)?)?)?;
    Ok(key)
}

#[tauri::command]
pub(crate) async fn remote_add_repo(app: AppHandle, host_id: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || add_remote_repo(&app, &host_id, &path))
        .await
        .map_err(|error| format!("remote add repo task: {error}"))?
}

/// Delist a remote repo and let go of it locally, leaving its daemon and every session running
/// on the host. Stopping them is a separate, deliberate action.
pub(crate) fn remove_remote_repo<R: tauri::Runtime>(app: &AppHandle<R>, path: &str) -> Result<AppConfig, String> {
    let state = app.state::<AppState>();
    let RepoRef::Remote { host_id, path: remote_path } = RepoRef::parse(path.trim())? else {
        return Err("not a remote repository".into());
    };
    let (config, was_active) = remove_repo_from_config(load_app_config(app), path)?;
    write_app_config(app, &config)?;
    if was_active {
        set_active_repo_global(None)?;
    }
    state.clear_daemon(Path::new(path.trim()));
    if let Some(session) = state.remotes.session(&host_id) {
        let _ = session.channel.call(HostOp::ReleaseRepo { repo: remote_path.into() }, SERVICE_TIMEOUT);
    }
    Ok(config)
}

#[tauri::command]
pub(crate) async fn remove_remote_repo_keep_running(app: AppHandle, path: String) -> Result<AppConfig, String> {
    tauri::async_runtime::spawn_blocking(move || remove_remote_repo(&app, &path))
        .await
        .map_err(|error| format!("remove remote repo task: {error}"))?
}

// ── connection manager ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub(crate) struct RemoteStatus {
    pub(crate) host_id: String,
    /// idle | connecting | connected | failed
    pub(crate) state: String,
    /// What the dialog shows while `connecting`.
    pub(crate) phase: String,
    pub(crate) error: Option<String>,
}

/// A connected host: its ssh master, its repo-service channel and what was learned installing.
pub(crate) struct RemoteSession {
    pub(crate) conn: HostConn,
    pub(crate) channel: HostChannel,
    pub(crate) launcher: Launcher,
    pub(crate) root: String,
    /// The bundle target chosen at connect, so staleness needs no new probe.
    pub(crate) triple: String,
    pub(crate) runtime_hash: String,
    pub(crate) config_dir: String,
    /// Where this Mac keeps the approval secrets of the daemons it started on this host.
    pub(crate) secrets_dir: PathBuf,
}

/// Waits before each automatic reconnect attempt; the last repeats.
const RECONNECT_DELAYS_SECS: [u64; 4] = [5, 10, 30, 60];

pub(crate) fn reconnect_delay(attempt: u32) -> Duration {
    Duration::from_secs(
        RECONNECT_DELAYS_SECS
            .get(attempt as usize)
            .copied()
            .unwrap_or(RECONNECT_DELAYS_SECS[RECONNECT_DELAYS_SECS.len() - 1]),
    )
}

/// A lost connection is retried, but not when retrying cannot help and would only hammer the host:
/// its key is unknown or changed, or it refused our key.
pub(crate) fn worth_retrying(error: &str) -> bool {
    !(error.starts_with(HOST_KEY_UNKNOWN) || error.contains("key changed") || error.contains("authentication failed"))
}

/// An agent that will not sign may be locked for a moment after waking, or may never sign (a denied prompt, a dead
/// agent socket), and the two look the same. So it is retried for about a quarter of an hour (5, 10, 30, then 60 s
/// waits) and then given up, where a timeout or a dropped link is retried for as long as the host is wanted: each
/// attempt is a login the host's sshd sees, and a filter that counts those can ban this address.
const AGENT_UNSIGNED_LIMIT: u32 = 18;

fn agent_unsigned(error: &str) -> bool {
    error.contains("agent did not sign")
}

#[derive(Debug, Clone, Copy)]
struct Retry {
    attempt: u32,
    /// Attempts in a row the agent would not sign (`AGENT_UNSIGNED_LIMIT`).
    unsigned: u32,
    next_at: Instant,
    running: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub(crate) struct RemoteSettingsSyncFailure {
    pub(crate) host_id: String,
    pub(crate) error: String,
}

#[derive(Default)]
pub(crate) struct RemoteManager {
    statuses: Mutex<HashMap<String, RemoteStatus>>,
    sessions: Mutex<HashMap<String, std::sync::Arc<RemoteSession>>>,
    /// Hosts the user connected and has not disconnected: the ones to bring back when they drop.
    wanted: Mutex<HashSet<String>>,
    retries: Mutex<HashMap<String, Retry>>,
    /// One connect, disconnect, or remote app-config write at a time per host.
    locks: Mutex<HashMap<String, std::sync::Arc<Mutex<()>>>>,
}

impl RemoteManager {
    pub(crate) fn want(&self, host_id: &str) {
        self.wanted.lock().unwrap_or_else(|e| e.into_inner()).insert(host_id.to_string());
    }

    pub(crate) fn unwant(&self, host_id: &str) {
        self.wanted.lock().unwrap_or_else(|e| e.into_inner()).remove(host_id);
        self.retries.lock().unwrap_or_else(|e| e.into_inner()).remove(host_id);
    }

    pub(crate) fn lock(&self, host_id: &str) -> std::sync::Arc<Mutex<()>> {
        std::sync::Arc::clone(self.locks.lock().unwrap_or_else(|e| e.into_inner()).entry(host_id.to_string()).or_default())
    }

    /// Wanted hosts that are down and whose next attempt is due. A host seen down for the first
    /// time is marked `reconnecting` now and tried after the first delay. Marks each returned
    /// host as running, so a slow attempt is not started twice. With `auto` off (Settings) nothing
    /// is retried and a waiting host goes back to `failed`, which the UI shows as not connected.
    pub(crate) fn due_reconnects(&self, now: Instant, auto: bool) -> Vec<String> {
        let wanted: Vec<String> = self.wanted.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect();
        let mut retries = self.retries.lock().unwrap_or_else(|e| e.into_inner());
        let mut due = Vec::new();
        if !auto {
            for host_id in wanted {
                // An attempt in flight finishes and lands here on a later tick.
                if retries.get(&host_id).is_some_and(|retry| retry.running) {
                    continue;
                }
                retries.remove(&host_id);
                let status = self.status(&host_id);
                if status.state == "reconnecting" {
                    self.set(&host_id, "failed", "", status.error.or_else(|| Some(DISCONNECTED.into())));
                }
            }
            return due;
        }
        for host_id in wanted {
            let status = self.status(&host_id);
            match status.state.as_str() {
                "connected" => {
                    retries.remove(&host_id);
                    continue;
                }
                "connecting" => continue,
                _ => {}
            }
            let retry = retries.entry(host_id.clone()).or_insert(Retry {
                attempt: 0,
                unsigned: 0,
                next_at: now + reconnect_delay(0),
                running: false,
            });
            // Just lost, or a manual attempt failed in between: either way it is being retried.
            if !retry.running && status.state != "reconnecting" {
                self.set(&host_id, "reconnecting", "Retrying automatically", status.error.clone());
            }
            if !retry.running && now >= retry.next_at {
                retry.running = true;
                due.push(host_id);
            }
        }
        due
    }

    /// The computer woke: every waiting host is tried on the next tick, with the backoff started over.
    pub(crate) fn retry_now(&self, now: Instant) {
        for retry in self.retries.lock().unwrap_or_else(|e| e.into_inner()).values_mut() {
            retry.attempt = 0;
            retry.unsigned = 0;
            retry.next_at = now;
        }
    }

    /// Record how an automatic attempt went: success clears the backoff, a failure schedules the
    /// next attempt, and one that retrying cannot fix (or an agent that still will not sign after
    /// `AGENT_UNSIGNED_LIMIT` attempts) stops the retries.
    pub(crate) fn reconnect_finished(&self, host_id: &str, result: &Result<(), String>, now: Instant) {
        let Err(error) = result else {
            self.retries.lock().unwrap_or_else(|e| e.into_inner()).remove(host_id);
            return;
        };
        let mut give_up = !worth_retrying(error);
        if let Some(retry) = self.retries.lock().unwrap_or_else(|e| e.into_inner()).get_mut(host_id) {
            retry.attempt += 1;
            retry.unsigned = if agent_unsigned(error) { retry.unsigned + 1 } else { 0 };
            give_up |= retry.unsigned >= AGENT_UNSIGNED_LIMIT;
            retry.next_at = now + reconnect_delay(retry.attempt);
            retry.running = false;
        }
        if give_up {
            self.unwant(host_id);
            self.set(host_id, "failed", "", Some(error.clone()));
            return;
        }
        self.set(host_id, "reconnecting", "Retrying automatically", Some(error.clone()));
    }

    pub(crate) fn status(&self, host_id: &str) -> RemoteStatus {
        let statuses = self.statuses.lock().unwrap_or_else(|e| e.into_inner());
        let mut status = statuses.get(host_id).cloned().unwrap_or(RemoteStatus {
            host_id: host_id.to_string(),
            state: "idle".into(),
            ..Default::default()
        });
        // A dead channel is a lost connection even if nobody noticed yet.
        if status.state == "connected" && !self.session(host_id).is_some_and(|session| session.channel.is_alive()) {
            status.state = "failed".into();
            status.error = Some(DISCONNECTED.into());
        }
        status
    }

    /// A `failed` status the supervisor will not retry: `auto` is off, or the host is not wanted, or its error
    /// is one retrying cannot fix. A wanted host with a retryable error is only between the drop and the next
    /// tick (or the end of an attempt and `reconnect_finished`).
    pub(crate) fn gave_up(&self, host_id: &str, status: &RemoteStatus, auto: bool) -> bool {
        status.state == "failed" && (!auto || !self.wanted.lock().unwrap_or_else(|e| e.into_inner()).contains(host_id) || !status.error.as_deref().is_none_or(worth_retrying))
    }

    pub(crate) fn session(&self, host_id: &str) -> Option<std::sync::Arc<RemoteSession>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner()).get(host_id).cloned()
    }

    pub(crate) fn connected_sessions(&self) -> Vec<(String, std::sync::Arc<RemoteSession>)> {
        let mut sessions: Vec<_> = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(_, session)| session.channel.is_alive())
            .map(|(host_id, session)| (host_id.clone(), std::sync::Arc::clone(session)))
            .collect();
        sessions.sort_by(|a, b| a.0.cmp(&b.0));
        sessions
    }

    pub(crate) fn set(&self, host_id: &str, state: &str, phase: &str, error: Option<String>) {
        self.statuses.lock().unwrap_or_else(|e| e.into_inner()).insert(
            host_id.to_string(),
            RemoteStatus {
                host_id: host_id.to_string(),
                state: state.into(),
                phase: phase.into(),
                error,
            },
        );
    }

    pub(crate) fn install_session(&self, host_id: &str, session: RemoteSession) -> std::sync::Arc<RemoteSession> {
        let session = std::sync::Arc::new(session);
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(host_id.to_string(), std::sync::Arc::clone(&session));
        session
    }

    pub(crate) fn remove_session(&self, host_id: &str) -> Option<std::sync::Arc<RemoteSession>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner()).remove(host_id)
    }
}

/// Refresh each still-live host serially under its existing connection lock. A stale or failed
/// host never rolls back the local save and does not prevent the remaining hosts from updating.
pub(crate) fn refresh_connected_host_configs<R: tauri::Runtime>(app: &AppHandle<R>) -> Vec<RemoteSettingsSyncFailure> {
    let state = app.state::<AppState>();
    let remotes = &state.remotes;
    let mut failures = Vec::new();
    for (host_id, _) in remotes.connected_sessions() {
        let lock = remotes.lock(&host_id);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let Some(session) = remotes.session(&host_id).filter(|session| session.channel.is_alive()) else {
            continue;
        };
        // Sharing may have changed while an earlier host held this worker. Read the permission
        // only after taking this host's lock, which is the same boundary used by `set_sharing`.
        let local = load_app_config(app);
        let result = remote_share_grok(&local, &host_id).and_then(|share_grok| sync_remote_app_config(&session.channel, &local, &host_id, &session.config_dir, share_grok));
        if let Err(error) = result {
            failures.push(RemoteSettingsSyncFailure { host_id, error });
        }
    }
    failures
}
