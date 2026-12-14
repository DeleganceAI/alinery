//! Global and repository settings load, persist, field-diff, and log redaction.
//!
//! `log.rs` owns record encoding, locking, rotation, and append. Privacy policy for
//! settings lives here so the typed writer and the raw-preserving MCP writer share one event path.

use std::collections::BTreeSet;
use std::fmt::Write;
use std::fs;
use std::path::Path;

use serde::Deserialize;

use crate::log::{append_exception, append_info, quote_log_value};
use crate::types::{
    default_grid_views, default_telemetry_endpoint, GlobalSettings, GridViewDefinition, HarnessFile, TelemetryPrefs, DEFAULT_GRID_VIEW_ID, DEFAULT_GRID_VIEW_NAME,
    DEFAULT_HARNESSES_TOML, LEGACY_DEFAULT_GRID_VIEW_NAME, MAX_GRID_VIEWS,
};

#[derive(Deserialize, Default)]
struct AppSettingsFile {
    #[serde(default)]
    global: GlobalSettings,
}

/// Prior on-disk value for a settings write. Parse failures carry no source text.
#[derive(Debug)]
pub enum LoadPrior<T> {
    Missing,
    Parsed(T),
    Unreadable(SettingsLogReason),
}

/// Stable log reason. `parse` never includes parser display text (that copies source lines).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SettingsLogReason {
    pub kind: &'static str,
    pub line: Option<usize>,
    pub column: Option<usize>,
}

pub(crate) fn bundled_harness_file() -> HarnessFile {
    toml::from_str(DEFAULT_HARNESSES_TOML).unwrap_or_default()
}

pub fn default_global_settings() -> GlobalSettings {
    GlobalSettings {
        harnesses: bundled_harness_file(),
        ..Default::default()
    }
}
fn sort_grid_views_by_slot(mut views: Vec<GridViewDefinition>) -> Vec<GridViewDefinition> {
    let slots: BTreeSet<u8> = views.iter().map(|view| view.slot).collect();
    let complete_slots = slots.len() == views.len() && views.iter().all(|view| view.slot > 0 && usize::from(view.slot) <= views.len());
    if complete_slots {
        views.sort_by_key(|view| view.slot);
    }
    views
}

fn normalize_loaded_grid_views(views: Vec<GridViewDefinition>) -> Vec<GridViewDefinition> {
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    let mut normalized = Vec::new();
    // Saved settings keep the old default name "Kanban+"; show it as Canvas unless another view already uses that name.
    let canvas_taken = views.iter().any(|view| view.name.trim().eq_ignore_ascii_case(DEFAULT_GRID_VIEW_NAME));
    for view in sort_grid_views_by_slot(views) {
        let id = view.id.trim();
        let name = match view.name.trim() {
            LEGACY_DEFAULT_GRID_VIEW_NAME if id == DEFAULT_GRID_VIEW_ID && !canvas_taken => DEFAULT_GRID_VIEW_NAME,
            name => name,
        };
        let name_key = name.to_lowercase();
        if id.is_empty() || name.is_empty() || !ids.insert(id.to_string()) || !names.insert(name_key) {
            continue;
        }
        normalized.push(GridViewDefinition {
            id: id.to_string(),
            name: name.to_string(),
            slot: normalized.len() as u8 + 1,
        });
        if normalized.len() == MAX_GRID_VIEWS {
            break;
        }
    }
    if normalized.is_empty() {
        default_grid_views()
    } else {
        normalized
    }
}

pub fn prepare_grid_views(views: Vec<GridViewDefinition>) -> Result<Vec<GridViewDefinition>, String> {
    if views.is_empty() {
        return Err("at least one Grid-based view is required".into());
    }
    if views.len() > MAX_GRID_VIEWS {
        return Err(format!("at most {MAX_GRID_VIEWS} Grid-based views are allowed"));
    }
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    let views = sort_grid_views_by_slot(views);
    let mut prepared = Vec::with_capacity(views.len());
    for view in views {
        let id = view.id.trim();
        let name = view.name.trim();
        if id.is_empty() || id != view.id {
            return Err("Grid-based view IDs must be non-blank and contain no surrounding whitespace".into());
        }
        if name.is_empty() {
            return Err("Grid-based view names must not be blank".into());
        }
        if !ids.insert(id.to_string()) {
            return Err(format!("duplicate Grid-based view ID: {id}"));
        }
        if !names.insert(name.to_lowercase()) {
            return Err(format!("duplicate Grid-based view name: {name}"));
        }
        prepared.push(GridViewDefinition {
            id: id.to_string(),
            name: name.to_string(),
            slot: prepared.len() as u8 + 1,
        });
    }
    Ok(prepared)
}

pub fn normalize_global_settings(mut global: GlobalSettings) -> GlobalSettings {
    if global.harnesses.harness.is_empty() {
        global.harnesses = bundled_harness_file();
    }
    global.grid_views = normalize_loaded_grid_views(global.grid_views);
    global
}

fn parse_global_settings(text: &str) -> Result<GlobalSettings, toml::de::Error> {
    let file: AppSettingsFile = toml::from_str(text)?;
    Ok(file.global)
}

pub fn load_global_settings(app_config: &Path) -> GlobalSettings {
    let Some(text) = fs::read_to_string(app_config).ok() else {
        return default_global_settings();
    };
    let Ok(global) = parse_global_settings(&text) else {
        return default_global_settings();
    };
    normalize_global_settings(global)
}

/// Missing settings inherit product defaults; present invalid values fail closed.
pub fn load_global_settings_strict(app_config: &Path) -> Result<GlobalSettings, String> {
    match fs::read_to_string(app_config) {
        Ok(text) => parse_global_settings(&text).map(normalize_global_settings).map_err(|error| {
            format!(
                "invalid global settings {} (playbook defaults require a scope-qualified v2 reference): {error}",
                app_config.display()
            )
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(default_global_settings()),
        Err(error) => Err(format!("read settings {}: {error}", app_config.display())),
    }
}

pub fn prepare_telemetry_prefs(mut t: TelemetryPrefs) -> TelemetryPrefs {
    if t.prompted && t.enabled && t.install_id.is_empty() {
        t.install_id = uuid::Uuid::new_v4().to_string();
    }
    if t.endpoint.trim().is_empty() {
        t.endpoint = default_telemetry_endpoint();
    }
    t
}

fn line_column(source: &str, offset: usize) -> (usize, usize) {
    let mut line = 1usize;
    let mut column = 1usize;
    for (i, c) in source.char_indices() {
        if i >= offset {
            break;
        }
        if c == '\n' {
            line += 1;
            column = 1;
        } else {
            column += 1;
        }
    }
    (line, column)
}

fn parse_reason(err: &toml::de::Error, source: &str) -> SettingsLogReason {
    match err.span() {
        Some(span) => {
            let (line, column) = line_column(source, span.start);
            SettingsLogReason {
                kind: "parse",
                line: Some(line),
                column: Some(column),
            }
        }
        None => SettingsLogReason {
            kind: "parse",
            line: None,
            column: None,
        },
    }
}

fn io_reason() -> SettingsLogReason {
    SettingsLogReason {
        kind: "io",
        line: None,
        column: None,
    }
}

fn push_reason(out: &mut String, reason: SettingsLogReason) {
    out.push_str("reason=");
    out.push_str(reason.kind);
    if let Some(line) = reason.line {
        let _ = write!(out, " line={line}");
    }
    if let Some(column) = reason.column {
        let _ = write!(out, " column={column}");
    }
}

fn try_load_global_settings(app_config: &Path) -> LoadPrior<GlobalSettings> {
    match fs::read_to_string(app_config) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => LoadPrior::Missing,
        Err(_) => LoadPrior::Unreadable(io_reason()),
        Ok(text) => match parse_global_settings(&text) {
            Ok(global) => LoadPrior::Parsed(global),
            Err(e) => LoadPrior::Unreadable(parse_reason(&e, &text)),
        },
    }
}

/// Takes the default playbook out of a serialized `[global]` table when it is the one the app ships. Every writer of
/// that table calls this, so an install that never chose a playbook names none on disk and a later build can change
/// what ships. The cost is deliberate: choosing the shipped default in Settings is stored the same way as not
/// choosing, so that install follows the next default too.
pub fn omit_built_in_playbook_default(global: &mut toml::Value) {
    let Some(defaults) = global.get_mut("defaults").and_then(toml::Value::as_table_mut) else {
        return;
    };
    let shipped = defaults
        .get("playbook")
        .and_then(|playbook| playbook.clone().try_into::<crate::playbook::PlaybookRef>().ok())
        .is_some_and(|playbook| playbook == crate::types::default_playbook_ref());
    if shipped {
        defaults.remove("playbook");
    }
}

pub fn write_global_settings(app_config: &Path, global: &GlobalSettings) -> Result<(), String> {
    let prior = try_load_global_settings(app_config);
    let mut global = global.clone();
    global.grid_views = prepare_grid_views(global.grid_views)?;
    global.telemetry = prepare_telemetry_prefs(global.telemetry);
    let next = normalize_global_settings(global);
    let mut root = fs::read_to_string(app_config)
        .ok()
        .and_then(|text| toml::from_str::<toml::Value>(&text).ok())
        .unwrap_or_else(|| toml::Value::Table(toml::map::Map::new()));
    let table = root.as_table_mut().ok_or_else(|| "app config must be a TOML table".to_string())?;
    table.insert("settings_version".into(), toml::Value::Integer(1));
    let global_toml = toml::to_string(&next).map_err(|e| e.to_string())?;
    let mut global_value: toml::Value = toml::from_str(&global_toml).map_err(|e| e.to_string())?;
    omit_built_in_playbook_default(&mut global_value);
    table.insert("global".into(), global_value);
    if let Some(parent) = app_config.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    match fs::write(app_config, toml::to_string(&root).map_err(|e| e.to_string())?) {
        Err(e) => {
            let mut message = format!("settings.global write-failed path={}", quote_log_value(&app_config.display().to_string()));
            message.push_str(" reason=io err=");
            message.push_str(&quote_log_value(&e.to_string()));
            append_exception(app_config, &message);
            Err(format!("write {}: {e}", app_config.display()))
        }
        Ok(()) => {
            match prior {
                LoadPrior::Unreadable(reason) => log_global_unreadable(app_config, reason),
                LoadPrior::Missing => log_global_diff(app_config, &default_global_settings(), &next),
                LoadPrior::Parsed(prev) => log_global_diff(app_config, &normalize_global_settings(prev), &next),
            }
            Ok(())
        }
    }
}

fn push_changed_bool(fields: &mut Vec<String>, key: &str, prev: bool, next: bool) {
    if prev != next {
        fields.push(format!("{key}={next}"));
    }
}

fn push_changed_quoted(fields: &mut Vec<String>, key: &str, prev: &str, next: &str) {
    if prev != next {
        fields.push(format!("{key}={}", quote_log_value(next)));
    }
}

fn push_changed_u8(fields: &mut Vec<String>, key: &str, prev: u8, next: u8) {
    if prev != next {
        fields.push(format!("{key}={next}"));
    }
}

fn secret_if_set(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn push_opt_secret(fields: &mut Vec<String>, key: &str, prev: &Option<String>, next: &Option<String>) {
    if prev == next {
        return;
    }
    if prev.is_some() && next.is_none() {
        fields.push(format!("{key}=cleared"));
    } else {
        fields.push(format!("{key}=changed"));
    }
}

fn log_global_unreadable(app_config: &Path, reason: SettingsLogReason) {
    let mut message = format!("settings.global unreadable path={}", quote_log_value(&app_config.display().to_string()));
    message.push(' ');
    push_reason(&mut message, reason);
    append_exception(app_config, &message);
}

fn log_global_diff(app_config: &Path, prev: &GlobalSettings, next: &GlobalSettings) {
    let mut fields = Vec::new();
    if prev.custom_system_prompt != next.custom_system_prompt {
        fields.push(if next.custom_system_prompt.is_empty() {
            "custom_system_prompt=cleared".into()
        } else {
            "custom_system_prompt=changed".into()
        });
    }
    push_changed_bool(&mut fields, "notifications.enabled", prev.notifications.enabled, next.notifications.enabled);
    push_changed_bool(&mut fields, "notifications.sound", prev.notifications.sound, next.notifications.sound);
    push_changed_bool(&mut fields, "notifications.bounce", prev.notifications.bounce, next.notifications.bounce);
    push_changed_bool(&mut fields, "notifications.banner", prev.notifications.banner, next.notifications.banner);
    if prev.github.token != next.github.token {
        fields.push("github.token=changed".into());
    }
    push_changed_quoted(&mut fields, "defaults.harness", &prev.defaults.harness, &next.defaults.harness);
    push_changed_quoted(&mut fields, "defaults.model", &prev.defaults.model, &next.defaults.model);
    push_changed_quoted(&mut fields, "defaults.thinking", &prev.defaults.thinking, &next.defaults.thinking);
    if prev.defaults.playbook != next.defaults.playbook {
        fields.push("defaults.playbook=changed".into());
    }
    push_changed_bool(&mut fields, "defaults.draft_autosave", prev.defaults.draft_autosave, next.defaults.draft_autosave);
    push_changed_quoted(&mut fields, "backup.destination", &prev.backup.destination, &next.backup.destination);
    push_changed_bool(&mut fields, "backup.enabled", prev.backup.enabled, next.backup.enabled);
    push_changed_u8(&mut fields, "backup.retention", prev.backup.retention, next.backup.retention);
    push_changed_bool(&mut fields, "backup.trigger_pre_archive", prev.backup.trigger_pre_archive, next.backup.trigger_pre_archive);
    push_changed_bool(
        &mut fields,
        "backup.trigger_post_artifact_change",
        prev.backup.trigger_post_artifact_change,
        next.backup.trigger_post_artifact_change,
    );
    push_changed_bool(
        &mut fields,
        "backup.trigger_post_push_commit",
        prev.backup.trigger_post_push_commit,
        next.backup.trigger_post_push_commit,
    );
    if prev.harnesses != next.harnesses {
        fields.push("harnesses=changed".into());
    }
    if prev.model_favorites != next.model_favorites {
        fields.push("model_favorites=changed".into());
    }
    push_changed_bool(&mut fields, "telemetry.enabled", prev.telemetry.enabled, next.telemetry.enabled);
    push_changed_bool(&mut fields, "telemetry.prompted", prev.telemetry.prompted, next.telemetry.prompted);
    if prev.telemetry.install_id != next.telemetry.install_id {
        fields.push("telemetry.install_id=changed".into());
    }
    push_changed_quoted(&mut fields, "telemetry.endpoint", &prev.telemetry.endpoint, &next.telemetry.endpoint);
    push_changed_bool(&mut fields, "updates.check_enabled", prev.updates.check_enabled, next.updates.check_enabled);
    push_changed_bool(&mut fields, "power.keep_awake", prev.power.keep_awake, next.power.keep_awake);
    push_changed_bool(&mut fields, "remote.auto_reconnect", prev.remote.auto_reconnect, next.remote.auto_reconnect);
    push_changed_bool(
        &mut fields,
        "experiments.show_original_kanban",
        prev.experiments.show_original_kanban,
        next.experiments.show_original_kanban,
    );
    push_changed_bool(&mut fields, "experiments.show_chat", prev.experiments.show_chat, next.experiments.show_chat);
    push_changed_bool(&mut fields, "experiments.show_canvas", prev.experiments.show_canvas, next.experiments.show_canvas);
    push_changed_bool(&mut fields, "experiments.chat_canvas", prev.experiments.chat_canvas, next.experiments.chat_canvas);
    push_changed_bool(&mut fields, "experiments.vinculum", prev.experiments.vinculum, next.experiments.vinculum);
    push_opt_secret(
        &mut fields,
        "experiments.grok_api_key",
        &secret_if_set(&prev.experiments.grok_api_key),
        &secret_if_set(&next.experiments.grok_api_key),
    );
    if prev.grid_views != next.grid_views {
        fields.push("grid_views=changed".into());
    }
    if fields.is_empty() {
        return;
    }
    append_info(app_config, &format!("settings.global {}", fields.join(" ")));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::log_path;

    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn unique_temp(name: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let seq = TEST_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("{name}_{}_{}_{}", std::process::id(), nanos, seq))
    }

    fn temp_app(name: &str) -> (PathBuf, PathBuf) {
        let dir = unique_temp(name);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        (dir.clone(), dir.join("app.toml"))
    }

    #[test]
    fn a_retired_bundled_default_reads_as_its_replacement_and_the_built_in_default_is_not_saved() {
        use crate::playbook::PlaybookScope;

        let shipped = crate::types::default_playbook_ref();
        for text in [
            "[global.defaults.playbook]\nscope='bundled'\nkey='superdevelop'\n",
            "[global.defaults]\nplaybook='superdevelop'\n",
        ] {
            assert_eq!(parse_global_settings(text).unwrap().defaults.playbook, shipped, "{text}");
        }
        // Only the bundled scope is retired: a user's own copy under the same key is theirs.
        let own = parse_global_settings("[global.defaults.playbook]\nscope='global'\nkey='superdevelop'\n").unwrap();
        assert_eq!((own.defaults.playbook.scope, own.defaults.playbook.key.as_str()), (PlaybookScope::Global, "superdevelop"));

        let (dir, app) = temp_app("alinery_default_playbook_not_saved");
        fs::write(&app, "[global.defaults.playbook]\nscope='bundled'\nkey='superdevelop'\n").unwrap();
        write_global_settings(&app, &load_global_settings(&app)).unwrap();
        assert!(!fs::read_to_string(&app).unwrap().contains("playbook"), "the built-in default stays out of the file");
        assert_eq!(load_global_settings(&app).defaults.playbook, shipped);

        let mut chosen = load_global_settings(&app);
        chosen.defaults.playbook.key = "one-shot".into();
        write_global_settings(&app, &chosen).unwrap();
        assert_eq!(load_global_settings(&app).defaults.playbook.key, "one-shot");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn custom_system_prompt_round_trips_exactly_and_preserves_unrelated_fields() {
        let (dir, app_config) = temp_app("alinery_custom_system_prompt_round_trip");
        assert_eq!(load_global_settings_strict(&app_config).unwrap().custom_system_prompt, "");
        fs::write(
            &app_config,
            "settings_version = 1\n[global]\ncustom_system_prompt = '''  first line\nsecond  \n  third line  '''\n[global.updates]\ncheck_enabled = false\n[unrelated]\nkeep = 'yes'\n",
        )
        .unwrap();
        let prompt = "  first line\nsecond  \n  third line  ";
        let loaded = load_global_settings_strict(&app_config).unwrap();
        assert_eq!(loaded.custom_system_prompt, prompt);
        assert!(!loaded.updates.check_enabled);
        write_global_settings(&app_config, &loaded).unwrap();
        assert_eq!(load_global_settings_strict(&app_config).unwrap().custom_system_prompt, prompt);
        let root: toml::Value = toml::from_str(&fs::read_to_string(&app_config).unwrap()).unwrap();
        assert_eq!(root["unrelated"]["keep"].as_str(), Some("yes"));
        assert_eq!(root["settings_version"].as_integer(), Some(1));

        fs::write(&app_config, "[global]\ncustom_system_prompt = 12\n").unwrap();
        assert!(load_global_settings_strict(&app_config).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn custom_system_prompt_multiline_conformance_fixture_loads_exactly() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../conformance/settings/custom_system_prompt_multiline/input/app.toml");
        let loaded = load_global_settings_strict(&fixture).unwrap();
        assert_eq!(loaded.custom_system_prompt, "  First line\nsecond  \n  third line  ");
    }

    #[test]
    fn custom_system_prompt_logs_only_changed_and_cleared_markers() {
        let (dir, app_config) = temp_app("alinery_custom_system_prompt_log");
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let mut next = default_global_settings();
        next.custom_system_prompt = "private prompt fixture\nwith another private line".into();
        write_global_settings(&app_config, &next).unwrap();
        next.custom_system_prompt.clear();
        write_global_settings(&app_config, &next).unwrap();
        let text = all_log_generations(&app_config);
        assert_eq!(text.matches("custom_system_prompt=changed").count(), 1, "{text}");
        assert_eq!(text.matches("custom_system_prompt=cleared").count(), 1, "{text}");
        assert!(!text.contains("private prompt fixture"), "{text}");
        assert!(!text.contains("with another private line"), "{text}");
        assert!(!text.contains("custom_system_prompt=23"), "{text}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn defaults_migration_preserves_explicit_scopes_and_rejects_invalid_references() {
        use crate::playbook::{PlaybookRef, PlaybookScope};

        let global = parse_global_settings("[global.defaults.playbook]\nscope='global'\nkey='superdevelop'\n").unwrap();
        assert_eq!(
            global.defaults.playbook,
            PlaybookRef {
                scope: PlaybookScope::Global,
                key: "superdevelop".into()
            }
        );
        let custom = parse_global_settings("[global.defaults]\nplaybook='custom'\n").unwrap();
        assert_eq!(
            custom.defaults.playbook,
            PlaybookRef {
                scope: PlaybookScope::Repo,
                key: "custom".into()
            }
        );
        assert!(parse_global_settings("[global.defaults]\nplaybook='../escape'\n").is_err());
        assert!(parse_global_settings("[global.defaults.playbook]\nscope='unknown'\nkey='superdevelop'\n").is_err());
        assert!(parse_global_settings("[global.defaults.playbook]\nkey='superdevelop'\n").is_err());
        assert!(toml::from_str::<crate::RepoOverrides>("[defaults]\nplaybook=12\n").is_err());
        assert!(serde_json::from_str::<PlaybookRef>("\"superdevelop\"").is_err(), "wire references remain scope-qualified");
        assert!(toml::from_str::<crate::RepoOverrides>("").unwrap().defaults.playbook.is_none());
    }

    fn log_text(app_config: &Path) -> String {
        fs::read_to_string(log_path(app_config)).unwrap_or_default()
    }

    fn all_log_generations(app_config: &Path) -> String {
        let dir = crate::logs_dir(app_config);
        let mut out = String::new();
        for name in ["alinery.log", "alinery.log.1", "alinery.log.2", "alinery.log.3", "alinery.log.4"] {
            if let Ok(text) = fs::read_to_string(dir.join(name)) {
                out.push_str(&text);
            }
        }
        out
    }

    #[test]
    fn original_kanban_defaults_on_without_overriding_saved_opt_out() {
        let (dir, app_config) = temp_app("alinery_original_kanban");
        assert!(load_global_settings(&app_config).experiments.show_original_kanban);
        assert!(parse_global_settings("[global]").unwrap().experiments.show_original_kanban);
        assert!(parse_global_settings("[global.experiments]").unwrap().experiments.show_original_kanban);

        fs::write(&app_config, "[global.experiments]\nshow_original_kanban = false\n").unwrap();
        let saved = load_global_settings(&app_config);
        assert!(!saved.experiments.show_original_kanban);
        write_global_settings(&app_config, &saved).unwrap();
        assert!(!load_global_settings(&app_config).experiments.show_original_kanban);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn chat_tab_defaults_off_and_round_trips() {
        let (dir, app_config) = temp_app("alinery_chat_tab");
        assert!(!load_global_settings(&app_config).experiments.show_chat);
        assert!(!parse_global_settings("[global]").unwrap().experiments.show_chat);
        // An older file that only knows the Kanban flag must not switch Chat on.
        fs::write(&app_config, "[global.experiments]\nshow_original_kanban = false\n").unwrap();
        assert!(!load_global_settings(&app_config).experiments.show_chat);

        let mut next = load_global_settings(&app_config);
        next.experiments.show_chat = true;
        write_global_settings(&app_config, &next).unwrap();
        let saved = load_global_settings(&app_config);
        assert!(saved.experiments.show_chat);
        assert!(!saved.experiments.show_original_kanban, "saving Chat keeps the Kanban opt-out");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn vinculum_opt_in_still_loads_the_old_key() {
        let (dir, app_config) = temp_app("alinery_vinculum_alias");
        assert!(!load_global_settings(&app_config).experiments.vinculum);
        fs::write(&app_config, "[global.experiments]\npi_durable = true\n").unwrap();
        assert!(load_global_settings(&app_config).experiments.vinculum);
        let _ = fs::remove_dir_all(dir);
    }

    // The daemon holds an idle-sleep inhibit off this pref, so every load that is not a clean
    // `keep_awake = true` must read as off: a corrupt file must not keep the machine awake.
    #[test]
    fn power_keep_awake_defaults_off_and_round_trips() {
        let (dir, app_config) = temp_app("alinery_power_keep_awake");
        assert!(!load_global_settings(&app_config).power.keep_awake, "missing file");
        fs::write(&app_config, "").unwrap();
        assert!(!load_global_settings(&app_config).power.keep_awake, "empty file");
        fs::write(&app_config, "[global]\n[global.updates]\ncheck_enabled = false\n").unwrap();
        assert!(!load_global_settings(&app_config).power.keep_awake, "[global] without [global.power]");
        fs::write(&app_config, "[global.power]\nkeep_awake = true\n[global.updates\n").unwrap();
        assert!(!load_global_settings(&app_config).power.keep_awake, "unparseable file");
        fs::create_dir_all(dir.join("as-dir.toml")).unwrap();
        assert!(!load_global_settings(&dir.join("as-dir.toml")).power.keep_awake, "unreadable path");

        fs::write(&app_config, "[global.updates]\ncheck_enabled = false\n").unwrap();
        let mut next = load_global_settings(&app_config);
        next.power.keep_awake = true;
        write_global_settings(&app_config, &next).unwrap();
        let reloaded = load_global_settings(&app_config);
        assert!(reloaded.power.keep_awake);
        assert!(!reloaded.updates.check_enabled, "other global fields survive the write");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn power_keep_awake_diff_logs_the_bool_only() {
        let (dir, app_config) = temp_app("alinery_power_keep_awake_log");
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let mut next = default_global_settings();
        next.power.keep_awake = true;
        write_global_settings(&app_config, &next).unwrap();
        let text = log_text(&app_config);
        let lines: Vec<&str> = text.lines().filter(|l| l.contains("power.keep_awake")).collect();
        assert_eq!(lines.len(), 1, "{text}");
        assert!(lines[0].contains("settings.global power.keep_awake=true"), "{text}");
        assert!(!lines[0].contains(&*dir.to_string_lossy()), "{text}");
        assert!(!lines[0].contains("session"), "{text}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn grid_views_trim_names_follow_explicit_slots_and_keep_stable_ids() {
        let prepared = prepare_grid_views(vec![
            GridViewDefinition {
                id: "planning".into(),
                name: " Planning ".into(),
                slot: 2,
            },
            GridViewDefinition {
                id: "canvas".into(),
                name: "Canvas".into(),
                slot: 1,
            },
        ])
        .unwrap();
        assert_eq!(
            prepared,
            vec![
                GridViewDefinition {
                    id: "canvas".into(),
                    name: "Canvas".into(),
                    slot: 1,
                },
                GridViewDefinition {
                    id: "planning".into(),
                    name: "Planning".into(),
                    slot: 2,
                },
            ]
        );
    }

    #[test]
    fn loaded_grid_views_rename_legacy_kanban_plus_to_canvas() {
        let view = |id: &str, name: &str, slot: u8| GridViewDefinition {
            id: id.into(),
            name: name.into(),
            slot,
        };
        let mut global = default_global_settings();
        global.grid_views = vec![view("default-kanban-plus", "Kanban+", 1), view("planning", "Planning", 2)];
        assert_eq!(
            normalize_global_settings(global.clone()).grid_views,
            vec![view("default-kanban-plus", "Canvas", 1), view("planning", "Planning", 2)]
        );
        global.grid_views = vec![view("custom", "Kanban+", 1)];
        assert_eq!(normalize_global_settings(global.clone()).grid_views, vec![view("custom", "Kanban+", 1)]);
        global.grid_views = vec![view("default-kanban-plus", "Kanban+", 1), view("mine", "canvas", 2)];
        assert_eq!(
            normalize_global_settings(global).grid_views,
            vec![view("default-kanban-plus", "Kanban+", 1), view("mine", "canvas", 2)]
        );
    }

    #[test]
    fn grid_view_validation_rejects_empty_duplicate_and_excess_collections() {
        assert!(prepare_grid_views(Vec::new()).unwrap_err().contains("at least one"));
        assert!(prepare_grid_views(vec![
            GridViewDefinition {
                id: "one".into(),
                name: "Same".into(),
                slot: 1,
            },
            GridViewDefinition {
                id: "two".into(),
                name: "same".into(),
                slot: 2,
            },
        ])
        .unwrap_err()
        .contains("duplicate Grid-based view name"));
        let too_many = (0..=MAX_GRID_VIEWS)
            .map(|index| GridViewDefinition {
                id: format!("view-{index}"),
                name: format!("View {index}"),
                slot: index as u8 + 1,
            })
            .collect();
        assert!(prepare_grid_views(too_many).unwrap_err().contains("at most"));
    }
    #[test]
    fn global_diff_one_line_declaration_order() {
        let (dir, app_config) = temp_app("alinery_log_global_diff");
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let mut next = default_global_settings();
        next.notifications.enabled = false;
        next.backup.retention = 20;
        write_global_settings(&app_config, &next).unwrap();
        let text = log_text(&app_config);
        let lines: Vec<&str> = text.lines().filter(|l| l.contains("settings.global")).collect();
        assert_eq!(lines.len(), 1, "{text}");
        let n = lines[0].find("notifications.enabled=false").expect(lines[0]);
        let b = lines[0].find("backup.retention=20").expect(lines[0]);
        assert!(n < b, "{text}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn global_secret_and_harnesses_log_changed() {
        let (dir, app_config) = temp_app("alinery_log_global_secret");
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let mut next = default_global_settings();
        next.github.token = "sk-secret-material".into();
        next.harnesses.harness[0].binary = "/changed/vinculum".into();
        write_global_settings(&app_config, &next).unwrap();
        let text = log_text(&app_config);
        assert!(text.contains("github.token=changed"), "{text}");
        assert!(text.contains("harnesses=changed"), "{text}");
        assert!(!text.contains("sk-secret-material"), "{text}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn grok_key_logs_redacted_change_and_never_the_material() {
        let (dir, app_config) = temp_app("alinery_log_grok_key");
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let mut next = default_global_settings();
        next.experiments.grok_api_key = "xai-secret-material".into();
        next.experiments.show_chat = true;
        write_global_settings(&app_config, &next).unwrap();
        let text = log_text(&app_config);
        assert!(text.contains("experiments.grok_api_key=changed"), "{text}");
        assert!(text.contains("experiments.show_chat=true"), "{text}");
        assert!(!text.contains("xai-secret-material"), "{text}");
        let mut cleared = next.clone();
        cleared.experiments.grok_api_key.clear();
        write_global_settings(&app_config, &cleared).unwrap();
        let cleared_text = log_text(&app_config);
        assert!(cleared_text.contains("experiments.grok_api_key=cleared"), "{cleared_text}");
        assert!(!cleared_text.contains("xai-secret-material"), "{cleared_text}");
        let _ = fs::remove_dir_all(dir);
    }
    #[test]
    fn grid_settings_log_non_sensitive_changes() {
        let (dir, app_config) = temp_app("alinery_log_grid_settings");
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let mut next = default_global_settings();
        next.experiments.show_original_kanban = false;
        next.grid_views[0].name = "Private planning name".into();
        write_global_settings(&app_config, &next).unwrap();
        let text = log_text(&app_config);
        assert!(text.contains("experiments.show_original_kanban=false"), "{text}");
        assert!(text.contains("grid_views=changed"), "{text}");
        assert!(!text.contains("Private planning name"), "{text}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn telemetry_install_id_logs_changed_not_plaintext() {
        let (dir, app_config) = temp_app("alinery_log_tel_id");
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let mut next = default_global_settings();
        next.telemetry.prompted = true;
        next.telemetry.enabled = true;
        write_global_settings(&app_config, &next).unwrap();
        let text = log_text(&app_config);
        assert!(text.contains("telemetry.install_id=changed"), "{text}");
        assert!(text.contains("telemetry.prompted=true"), "{text}");
        let loaded = load_global_settings(&app_config);
        assert!(!loaded.telemetry.install_id.is_empty());
        assert!(!text.contains(&loaded.telemetry.install_id), "install_id leaked: {text}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unreadable_prior_emits_exception_not_fake_diff() {
        let (dir, app_config) = temp_app("alinery_log_global_corrupt");
        fs::write(&app_config, "this is not toml").unwrap();
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let text = log_text(&app_config);
        assert!(text.contains("settings.global unreadable"), "{text}");
        assert!(text.contains("reason=parse"), "{text}");
        assert!(!text.contains("harnesses=changed"), "{text}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn equal_normalized_globals_emit_no_line() {
        let (dir, app_config) = temp_app("alinery_log_global_equal");
        let mut empty_harnesses = default_global_settings();
        empty_harnesses.harnesses = Default::default();
        write_global_settings(&app_config, &empty_harnesses).unwrap();
        let before = log_text(&app_config);
        write_global_settings(&app_config, &empty_harnesses).unwrap();
        assert_eq!(before, log_text(&app_config));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn malformed_global_secret_is_not_copied_into_any_log_generation() {
        let (dir, app_config) = temp_app("alinery_log_global_secret_parse");
        fs::write(&app_config, "[global.linear]\napi_key = \"sk-live-secret\n").unwrap();
        write_global_settings(&app_config, &default_global_settings()).unwrap();
        let text = all_log_generations(&app_config);
        assert!(text.contains("settings.global unreadable"), "{text}");
        assert!(text.contains("reason=parse"), "{text}");
        assert!(text.contains("line="), "{text}");
        assert!(!text.contains("sk-live-secret"), "{text}");
        assert!(!text.contains("api_key = "), "{text}");
        assert!(!text.contains("TOML parse error"), "{text}");
        let _ = fs::remove_dir_all(dir);
    }
}
