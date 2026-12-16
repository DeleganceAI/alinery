//! Launching the daemon: where its binary is, the build stamp the app compares, and the one recipe for starting it detached.
//! Moved here from the JSON-lines client when that wire was retired.

use crate::login_shell_path;
use std::fs;
use std::io::Read;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

fn daemon_in(directory: &Path) -> Option<PathBuf> {
    if let Ok(entries) = fs::read_dir(directory) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            // Windows' daemon is `alinery-vinculum-daemon.exe`, and the sidecar beside the app keeps
            // the target triple (`alinery-vinculum-daemon-<triple>.exe`), hence the prefix too.
            let stem = name.strip_suffix(crate::EXECUTABLE_SUFFIX).unwrap_or(&name);
            if stem == "alinery-vinculum-daemon" || stem.starts_with("alinery-vinculum-daemon-") {
                return Some(entry.path());
            }
        }
    }
    let development = directory.join(format!("alinery-vinculum-daemon{}", crate::EXECUTABLE_SUFFIX));
    development.exists().then_some(development)
}

pub fn resolve_alineryd_path() -> Option<PathBuf> {
    daemon_beside(&std::env::current_exe().ok()?)
}

fn daemon_beside(executable: &Path) -> Option<PathBuf> {
    let directory = executable.parent()?;
    if let Some(found) = daemon_in(directory) {
        return Some(found);
    }
    // `cargo test` runs from target/<profile>/deps, or, with cargo's build-dir layout (Rust 1.100),
    // from target/<profile>/build/<package>/<hash>/out. The built daemon sits in target/<profile>.
    let named = |d: Option<&Path>, n: &str| d.and_then(Path::file_name).is_some_and(|f| f == n);
    if named(Some(directory), "deps") {
        return directory.parent().and_then(daemon_in);
    }
    if named(Some(directory), "out") && named(directory.ancestors().nth(3), "build") {
        return directory.ancestors().nth(4).and_then(daemon_in);
    }
    None
}

pub fn file_content_id(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut hash = 0xcbf29ce484222325u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).ok()?;
        if count == 0 {
            break;
        }
        for byte in &buffer[..count] {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    Some(format!("{hash:016x}"))
}

pub fn daemon_binary_build_id() -> String {
    // Vinculum is a large bun bundle. Attach, the poller, activity, and
    // observation all ask for this id; hashing the file on every call keeps
    // the blocking pool busy for the whole session. The bytes do not change
    // until this process is replaced.
    static CACHED: OnceLock<String> = OnceLock::new();
    CACHED
        .get_or_init(|| resolve_alineryd_path().and_then(|path| file_content_id(&path)).unwrap_or_default())
        .clone()
}

/// Detach the child from this process so it outlives the app: a new session on unix, and on
/// Windows a detached process in its own process group (there is no `setsid`, and the daemon
/// must not die with the app or receive the console's Ctrl-C).
pub fn configure_detached_process(command: &mut Command) {
    #[cfg(unix)]
    unsafe {
        command.pre_exec(|| if libc::setsid() == -1 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
}

pub fn configure_host_guard_environment(command: &mut Command, host_executable: Option<&Path>) {
    command.env_remove("ALINERY_HOST_EXECUTABLE");
    if let Some(host_executable) = host_executable {
        command.env("ALINERY_HOST_EXECUTABLE", host_executable);
    }
}

/// How this app describes its person and machine to whoever else sees a daemon it starts (`--started-by`), e.g. "nyx on MacBook".
/// Coworkers on a shared box read it there, so it says no more than a login name and a short host name.
pub fn started_by_label() -> String {
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .ok()
        .filter(|user| !user.is_empty())
        .unwrap_or_else(|| "someone".into());
    if host_name().is_empty() {
        user
    } else {
        format!("{user} on {}", host_name())
    }
}

/// This machine's short host name, without a domain. Windows has no `gethostname`, so it reads
/// the `COMPUTERNAME` the environment already carries.
#[cfg(unix)]
fn host_name() -> String {
    let mut buf = [0u8; 256];
    // SAFETY: gethostname writes at most `len` bytes into the buffer it is given.
    if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } != 0 {
        return String::new();
    }
    let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).split('.').next().unwrap_or_default().to_string()
}

#[cfg(windows)]
fn host_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

/// The one recipe for launching the daemon, locally or (through the repo service) on a remote
/// host: arguments, login-shell PATH, the Grok key, detachment and null stdio. Callers add
/// anything host-specific (such as the ownership library) and spawn it.
///
/// `rpc_secret_file` is a file holding the bearer token for the daemon's RPC socket; the daemon
/// reads it and deletes it before it listens (`--rpc-secret-file`).
pub fn daemon_command(
    binary: &Path,
    repo: &Path,
    app_config: &Path,
    build_id: &std::ffi::OsStr,
    namespace: Option<&str>,
    host_executable: Option<&Path>,
    rpc_secret_file: Option<&Path>,
) -> Command {
    let mut command = Command::new(binary);
    command
        .arg("--repo")
        .arg(repo)
        .arg("--app-config")
        .arg(app_config)
        .arg("--build-id")
        .arg(build_id)
        // The version a telemetry event carries. All three crates move together, so this is the app's.
        .arg("--app-version")
        .arg(env!("CARGO_PKG_VERSION"))
        .arg("--started-by")
        .arg(started_by_label())
        .env("PATH", login_shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    configure_host_guard_environment(&mut command, host_executable);
    if let Some(namespace) = namespace.filter(|value| !value.is_empty()) {
        command.arg("--socket-namespace").arg(namespace);
    }
    if let Some(file) = rpc_secret_file {
        command.arg("--rpc-secret-file").arg(file);
    }
    let grok_key = crate::load_global_settings(app_config).experiments.grok_api_key;
    if !grok_key.trim().is_empty() {
        command.env("XAI_API_KEY", grok_key.trim());
    }
    configure_detached_process(&mut command);
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_test_binary_finds_the_daemon_in_its_profile_directory_under_either_cargo_layout() {
        let root = std::env::temp_dir().join(format!("alinery-daemon-beside-{}", uuid::Uuid::new_v4().simple()));
        let profile = root.join("target/debug");
        let old = profile.join("deps");
        let new = profile.join("build/alinery-app/61802af6c42406ca/out");
        let elsewhere = root.join("x/y/z/w/out");
        for dir in [&old, &new, &elsewhere] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(profile.join("alinery-vinculum-daemon"), b"").unwrap();
        fs::write(root.join("alinery-vinculum-daemon"), b"").unwrap();
        let daemon = Some(profile.join("alinery-vinculum-daemon"));
        assert_eq!(daemon_beside(&old.join("alinery_app_lib-1")), daemon);
        assert_eq!(daemon_beside(&new.join("alinery_app_lib-1")), daemon);
        // An `out` that is not under build/<package>/<hash> is not a cargo test binary.
        assert_eq!(daemon_beside(&elsewhere.join("Alinery")), None);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn daemon_command_passes_the_rpc_secret_file_after_the_lane_and_only_when_given() {
        let args = |secret: Option<&Path>| -> Vec<String> {
            daemon_command(Path::new("/d"), Path::new("/r"), Path::new("/c/app.toml"), "b".as_ref(), Some("ns"), None, secret)
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect()
        };
        assert_eq!(
            args(Some(Path::new("/t/rpc.secret"))),
            [
                "--repo",
                "/r",
                "--app-config",
                "/c/app.toml",
                "--build-id",
                "b",
                "--app-version",
                env!("CARGO_PKG_VERSION"),
                "--started-by",
                started_by_label().as_str(),
                "--socket-namespace",
                "ns",
                "--rpc-secret-file",
                "/t/rpc.secret"
            ]
        );
        assert!(!args(None).iter().any(|arg| arg == "--rpc-secret-file"));
    }
}
