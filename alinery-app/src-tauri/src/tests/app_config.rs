//! Tests for app_config.rs.
use super::*;
use crate::{forget_older_harness, host_entries, read_existing_app_config, set_onboarded_in, RemoteHostView, LOCAL_HOST_ID};
use std::path::PathBuf;

fn temp_app(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
    let dir = unique_attachment_temp(name);
    let path = dir.join("app.toml");
    (dir, path)
}

fn log_text(app_config: &Path) -> String {
    fs::read_to_string(alinery_core::log_path(app_config)).unwrap_or_default()
}

#[test]
fn unparseable_prior_is_not_overwritten() {
    let (dir, path) = temp_app("mcp-garbage");
    let original = "this is not toml";
    fs::write(&path, original).unwrap();
    let result = crate::write_app_config_at(&path, &AppConfig::default());
    let retained = fs::read_to_string(&path).unwrap();
    let text = log_text(&path);
    let _ = fs::remove_dir_all(dir);
    assert!(result.is_err());
    assert_eq!(retained, original);
    assert!(!text.contains("settings.app"));
}

#[test]
fn remote_hosts_round_trip_and_are_absent_for_local_only_configs() {
    let local_only: AppConfig = toml::from_str("known_repos=['/a']\n").unwrap();
    assert!(local_only.remote_hosts.is_empty());
    assert!(!toml::to_string(&local_only).unwrap().contains("remote_hosts"));

    let source = "known_repos=['alinery+ssh://devbox-a1b2c3/home/me/repo']\n[remote_hosts.devbox-a1b2c3]\nlabel='devbox'\nssh_args=['-p','2222','me@box']\nhome='/home/me'\n";
    let cfg: AppConfig = toml::from_str(source).unwrap();
    let host = &cfg.remote_hosts["devbox-a1b2c3"];
    assert_eq!(host.ssh_args, ["-p", "2222", "me@box"]);
    assert_eq!(host.home.as_deref(), Some("/home/me"));
    assert_eq!(host.platform, None);
    let reloaded: AppConfig = toml::from_str(&toml::to_string(&cfg).unwrap()).unwrap();
    assert_eq!(reloaded.remote_hosts, cfg.remote_hosts);
}

#[test]
fn legacy_playbook_default_keeps_repositories_and_appearance_on_save() {
    let (dir, path) = temp_app("legacy-default-integrity");
    let original = "active_repo='/keep'\nknown_repos=['/keep','/another']\n[appearance]\nui_scale=1.25\n[global.defaults]\nplaybook='superdevelop'\n";
    fs::write(&path, original).unwrap();
    let mut cfg: AppConfig = toml::from_str(original).unwrap();
    assert_eq!(cfg.active_repo, "/keep");
    assert_eq!(cfg.known_repos, ["/keep", "/another"]);
    assert_eq!(
        cfg.global.defaults.playbook,
        alinery_core::playbook::PlaybookRef {
            scope: alinery_core::playbook::PlaybookScope::Bundled,
            key: "superdevelop".into(),
        }
    );
    cfg.appearance.chat_show_block_copy_buttons = false;
    crate::write_app_config_at(&path, &cfg).unwrap();
    let saved = fs::read_to_string(&path).unwrap();
    let reloaded: AppConfig = toml::from_str(&saved).unwrap();
    assert_eq!(reloaded.known_repos, cfg.known_repos);
    assert_eq!(reloaded.active_repo, cfg.active_repo);
    assert_eq!(reloaded.appearance.ui_scale, 1.25);
    assert!(!reloaded.appearance.chat_show_block_copy_buttons);
    let value: toml::Value = toml::from_str(&saved).unwrap();
    assert_eq!(value["global"]["defaults"]["playbook"]["scope"].as_str(), Some("bundled"));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn set_active_repo_rejects_a_deleted_git_dir_without_creating_alinery() {
    use tauri::Manager;
    let repo = init_git_test_repo("deleted-git");
    fs::remove_dir_all(repo.join(".git")).unwrap();
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier = format!("test.alinery.open-git.{}", uuid::Uuid::new_v4());
    let app = tauri::test::mock_builder().manage(AppState::default()).build(context).unwrap();
    let err = match crate::set_active_repo_sync(app.handle().clone(), app.state(), repo.display().to_string()) {
        Ok(_) => panic!("deleted .git must not open"),
        Err(err) => err,
    };
    assert!(err.contains("Couldn't open"), "{err}");
    assert!(err.contains("not a git repository"), "{err}");
    assert!(!repo.join(".alinery").exists());
    drop(app);
    let _ = fs::remove_dir_all(repo);
}

struct ActiveRepoReset;
impl Drop for ActiveRepoReset {
    fn drop(&mut self) {
        let _ = set_active_repo_global(None);
    }
}

fn canonical_repo(name: &str) -> PathBuf {
    // init_git_test_repo lives under temp_dir(), and that path plus the namespaced
    // socket exceeds macOS SUN_LEN. Same git init, under a short /tmp name.
    let n = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() % 1_000_000)
        .unwrap_or(0);
    let repo = PathBuf::from(format!("/tmp/al-{name}-{n}"));
    let _ = fs::remove_dir_all(&repo);
    fs::create_dir_all(&repo).unwrap();
    let run = |args: &[&str]| {
        let out = git_cmd(&repo).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
    };
    run(&["init", "-q"]);
    run(&["config", "user.email", "test@alinery.local"]);
    run(&["config", "user.name", "alinery Test"]);
    run(&["commit", "--allow-empty", "-q", "-m", "init"]);
    alinery_core::require_working_tree(&repo).expect("git toplevel")
}

/// A destination another window holds is refused before anything changes.
#[test]
fn set_active_repo_rejects_a_destination_another_window_holds() {
    use std::io::{BufRead, BufReader};
    use tauri::Manager;
    let _guard = ACTIVE_REPO_TEST_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let _reset = ActiveRepoReset;
    let previous = canonical_repo("held-prev");
    let destination = canonical_repo("held-dest");
    set_active_repo_global(Some(previous.clone())).unwrap();
    let state = AppState::default();
    assert!(state.claim_repo(&previous));
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier = format!("test.alinery.held.{}", uuid::Uuid::new_v4());
    let app = tauri::test::mock_builder().manage(state).build(context).unwrap();
    // flock does not exclude a second descriptor in this process (lockfile.rs). Hold the
    // destination GUI lock from another process so reserve_repo fails the way a second window does.
    let lock_path = alinery_app_lock_path(&destination);
    fs::create_dir_all(lock_path.parent().unwrap()).unwrap();
    let mut holder = std::process::Command::new("python3")
        .arg("-c")
        .arg("import fcntl,sys,time; f=open(sys.argv[1],'a+'); fcntl.flock(f.fileno(), fcntl.LOCK_EX|fcntl.LOCK_NB); sys.stdout.write('ready\\n'); sys.stdout.flush(); time.sleep(30)")
        .arg(&lock_path)
        .stdout(std::process::Stdio::piped())
        .spawn()
        .expect("python3 flock holder");
    let mut ready = String::new();
    BufReader::new(holder.stdout.take().unwrap()).read_line(&mut ready).unwrap();
    assert_eq!(ready.trim(), "ready");
    let err = match crate::set_active_repo_sync(app.handle().clone(), app.state(), destination.display().to_string()) {
        Ok(_) => panic!("a held destination lock must reject the switch"),
        Err(err) => err,
    };
    assert!(err.contains("open in another Alinery window"), "{err}");
    assert_eq!(
        crate::active_repo().ok().as_deref(),
        Some(previous.as_path()),
        "a refused switch leaves the active repo alone"
    );
    let _ = holder.kill();
    let _ = holder.wait();
    drop(app);
    let _ = fs::remove_dir_all(&previous);
    let _ = fs::remove_dir_all(&destination);
}

const BOTH_KINDS: &str = "known_repos=['/a','alinery+ssh://devbox-a1b2c3/home/me/repo']\n[remote_hosts.devbox-a1b2c3]\nlabel='devbox'\nssh_args=['me@box']\n[remote_hosts.idle-d4e5f6]\nlabel='idle'\nssh_args=['me@idle']\n";

fn read_source(name: &str, source: &str) -> (PathBuf, AppConfig) {
    let (dir, path) = temp_app(name);
    fs::create_dir_all(&dir).unwrap();
    fs::write(&path, source).unwrap();
    let cfg = read_existing_app_config(&path).unwrap().unwrap();
    (dir, cfg)
}

#[test]
fn an_old_config_with_local_and_remote_repos_reads_with_both_marks_set() {
    let (dir, cfg) = read_source("onboarded-both", BOTH_KINDS);
    let _ = fs::remove_dir_all(dir);
    assert!(cfg.local_onboarded);
    assert!(cfg.remote_hosts["devbox-a1b2c3"].onboarded);
    // A host with no repo on it has not onboarded.
    assert!(!cfg.remote_hosts["idle-d4e5f6"].onboarded);
}

#[test]
fn an_old_config_with_no_repos_reads_with_neither_mark() {
    let (dir, cfg) = read_source("onboarded-none", "[remote_hosts.idle-d4e5f6]\nlabel='idle'\nssh_args=['me@idle']\n");
    let _ = fs::remove_dir_all(dir);
    assert!(!cfg.local_onboarded);
    assert!(!cfg.remote_hosts["idle-d4e5f6"].onboarded);
    let (dir, cfg) = read_source(
        "onboarded-remote-only",
        "known_repos=['alinery+ssh://idle-d4e5f6/r']\n[remote_hosts.idle-d4e5f6]\nssh_args=['me@idle']\n",
    );
    let _ = fs::remove_dir_all(dir);
    assert!(!cfg.local_onboarded, "a remote repo does not onboard this computer");
    assert!(cfg.remote_hosts["idle-d4e5f6"].onboarded);
}

#[test]
fn an_old_files_tasks_startup_moves_to_chat_once_and_a_later_choice_stays() {
    let (dir, path) = temp_app("startup-view");
    fs::write(&path, "[appearance]\nstartup_view = 'list'\n").unwrap();
    let mut cfg = read_existing_app_config(&path).unwrap().unwrap();
    assert_eq!(cfg.appearance.startup_view, "chat");
    fs::write(&path, "[appearance]\nstartup_view = 'sessions'\n").unwrap();
    assert_eq!(read_existing_app_config(&path).unwrap().unwrap().appearance.startup_view, "sessions");
    cfg.appearance.startup_view = "list".into();
    crate::write_app_config_at(&path, &cfg).unwrap();
    assert_eq!(read_existing_app_config(&path).unwrap().unwrap().appearance.startup_view, "list");
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn only_a_computer_with_no_file_starts_on_home() {
    let (dir, path) = temp_app("startup-home");
    assert!(read_existing_app_config(&path).unwrap().is_none());
    let mut first = crate::new_install_config();
    assert_eq!(first.appearance.startup_view, "home");
    // The first save keeps it, and a later choice wins.
    crate::write_app_config_at(&path, &first).unwrap();
    assert_eq!(read_existing_app_config(&path).unwrap().unwrap().appearance.startup_view, "home");
    first.appearance.startup_view = "chat".into();
    crate::write_app_config_at(&path, &first).unwrap();
    assert_eq!(read_existing_app_config(&path).unwrap().unwrap().appearance.startup_view, "chat");
    // A file that never saved one is an existing user's.
    for source in ["known_repos = ['/a']\n", "[appearance]\nmode = 'dark'\n", "[appearance]\nstartup_view = 'chat'\n"] {
        fs::write(&path, source).unwrap();
        assert_eq!(read_existing_app_config(&path).unwrap().unwrap().appearance.startup_view, "chat", "{source}");
    }
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn a_mark_survives_a_write_and_a_read_and_is_not_migrated_again() {
    let (dir, path) = temp_app("onboarded-roundtrip");
    let mut cfg = AppConfig {
        known_repos: vec!["/a".into()],
        ..AppConfig::default()
    };
    // The user has a repo here but has not onboarded: once the key is written, the repo no
    // longer decides it.
    cfg.local_onboarded = false;
    crate::write_app_config_at(&path, &cfg).unwrap();
    assert!(!read_existing_app_config(&path).unwrap().unwrap().local_onboarded);
    set_onboarded_in(&mut cfg, LOCAL_HOST_ID, true).unwrap();
    crate::write_app_config_at(&path, &cfg).unwrap();
    assert!(read_existing_app_config(&path).unwrap().unwrap().local_onboarded);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn set_onboarded_in_marks_remote_hosts_and_refuses_unknown_ones() {
    let (dir, mut cfg) = read_source("onboarded-set", BOTH_KINDS);
    let _ = fs::remove_dir_all(dir);
    set_onboarded_in(&mut cfg, "idle-d4e5f6", true).unwrap();
    assert!(cfg.remote_hosts["idle-d4e5f6"].onboarded);
    assert!(set_onboarded_in(&mut cfg, "nope-000000", true).is_err());
}

#[test]
fn the_host_list_puts_this_computer_first_and_carries_each_mark() {
    let (dir, cfg) = read_source("onboarded-list", BOTH_KINDS);
    let _ = fs::remove_dir_all(dir);
    let view = |id: &str| RemoteHostView {
        host_id: id.into(),
        label: id.into(),
        destination: String::new(),
        state: "idle".into(),
        gave_up: false,
        phase: String::new(),
        error: None,
        home: None,
        platform: None,
        sharing_reviewed: true,
        erased_sign_ins: vec![],
    };
    let hosts = host_entries(&cfg, vec![view("devbox-a1b2c3"), view("idle-d4e5f6")]);
    let seen: Vec<(&str, bool, bool)> = hosts.iter().map(|h| (h.host_id.as_str(), h.local, h.onboarded)).collect();
    assert_eq!(seen, [("local", true, true), ("devbox-a1b2c3", false, true), ("idle-d4e5f6", false, false)]);
    assert_eq!(hosts[0].label, "This computer");
}

#[test]
fn removing_a_host_removes_its_mark() {
    let (dir, mut cfg) = read_source("onboarded-remove", BOTH_KINDS);
    let _ = fs::remove_dir_all(dir);
    cfg.known_repos.retain(|key| !key.starts_with("alinery+ssh://devbox"));
    cfg.remote_hosts.remove("devbox-a1b2c3");
    let source = toml::to_string(&cfg).unwrap();
    assert!(!source.contains("devbox-a1b2c3"), "{source}");
}

#[test]
fn a_saved_row_from_a_removed_harness_does_not_make_the_config_unreadable() {
    let (_dir, path) = temp_app("removed-harness-row");
    fs::write(
        &path,
        "[[global.harnesses.harness]]\nkey = \"omp\"\nname = \"OMP CLI\"\nbinary = \"omp\"\nadapter = \"omp\"\nmessage_adapter = \"omp_bracketed_paste\"\n",
    )
    .unwrap();
    let cfg = read_existing_app_config(&path).unwrap().unwrap();
    let row = &cfg.global.harnesses.harness[0];
    assert_eq!(row.adapter, alinery_core::HarnessAdapter::Unsupported);
    assert_eq!(row.message_adapter, alinery_core::MessageAdapter::Unsupported);
}

#[test]
fn the_reset_moves_an_older_harness_over_to_vinculum_and_drops_its_row() {
    let (dir, path) = temp_app("forget-older-harness");
    let repo = dir.join("repo");
    fs::create_dir_all(repo.join(".alinery/playbooks/mine")).unwrap();
    fs::create_dir_all(dir.join("playbooks/global")).unwrap();
    fs::write(repo.join(".alinery/config.toml"), "[defaults]\nharness = \"omp\"\nmodel = \"m\"\n").unwrap();
    fs::write(repo.join(".alinery/playbooks/mine/playbook.md"), "+++\ndefault_harness = \"omp\"\n+++\n").unwrap();
    fs::write(dir.join("playbooks/global/playbook.md"), "+++\ndefault_harness = \"omp\"\n+++\n").unwrap();
    fs::write(
        &path,
        "[global.defaults]\nharness = \"omp\"\n\n[[global.harnesses.harness]]\nkey = \"omp\"\nname = \"OMP CLI\"\nbinary = \"omp\"\nadapter = \"omp\"\n\n[global.model_favorites]\nomp = [\"a\", \"b\"]\nvinculum = [\"b\", \"c\"]\n",
    )
    .unwrap();
    assert_eq!(forget_older_harness(&repo, &path).unwrap(), 4);
    let cfg = read_existing_app_config(&path).unwrap().unwrap();
    assert_eq!(cfg.global.defaults.harness, "vinculum");
    assert!(cfg.global.harnesses.harness.iter().all(|row| row.key != "omp"));
    assert_eq!(cfg.global.model_favorites.keys().collect::<Vec<_>>(), ["vinculum"]);
    assert_eq!(cfg.global.model_favorites["vinculum"], ["b", "c", "a"]);
    assert!(fs::read_to_string(repo.join(".alinery/config.toml")).unwrap().contains("harness = \"vinculum\""));
    assert!(fs::read_to_string(repo.join(".alinery/playbooks/mine/playbook.md"))
        .unwrap()
        .contains("default_harness = \"vinculum\""));
    assert!(fs::read_to_string(dir.join("playbooks/global/playbook.md"))
        .unwrap()
        .contains("default_harness = \"vinculum\""));
    assert_eq!(forget_older_harness(&repo, &path).unwrap(), 0);
}

#[test]
fn only_the_app_itself_loads_in_the_window() {
    let stays = |url: &str| crate::stays_in_window(&tauri::Url::parse(url).unwrap());
    assert!(stays("tauri://localhost/index.html"));
    assert!(stays("http://tauri.localhost/"));
    assert!(stays("http://localhost:1420/"));
    assert!(stays("about:srcdoc"));
    assert!(!stays("https://example.com/"));
    assert!(!stays("https://localhost.example.com/"));
    assert!(!stays("mailto:someone@example.com"));
    assert!(!stays("file:///etc/passwd"));
}
