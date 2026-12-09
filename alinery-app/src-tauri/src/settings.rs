//! settings: extracted from lib.rs. See AGENTS.md for the module map.
use crate::*;

// Bundled Vinculum launch config + compiled Terminal. Not a multi-harness picker registry.

// A path or value that lands in command position inside a shell pipeline (the remote install
// script) can hold spaces or shell syntax. Single-quote it so the shell sees exactly one word:
// inside '...' every character is literal, so only the closing quote itself needs the '\'' dance.
pub(crate) fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// True when Settings has a Grok key. The key itself stays out of this reply.
#[tauri::command]
pub(crate) fn grok_key_ready(app: AppHandle) -> bool {
    app_config_path(&app)
        .ok()
        .is_some_and(|path| !alinery_core::load_global_settings(&path).experiments.grok_api_key.trim().is_empty())
}

// ---- Scoped settings ----------------------------------------------------------
// Global settings live in app.toml. Repository config.toml is now a partial override
// layer: absent fields inherit, present blank strings are intentional values.
#[tauri::command]
pub(crate) fn read_global_settings(app: AppHandle) -> Result<alinery_core::GlobalSettings, String> {
    alinery_core::load_global_settings_strict(&app_config_path(&app)?)
}

pub(crate) fn read_model_favorites_in(app_config: &Path, harness: &str) -> Vec<String> {
    alinery_core::load_global_settings(app_config).model_favorites.get(harness).cloned().unwrap_or_default()
}

pub(crate) fn set_model_favorite_in(app_config: &Path, harness: &str, model: &str, favorite: bool) -> Result<Vec<String>, String> {
    if harness.trim().is_empty() {
        return Err("harness must not be empty".into());
    }
    if model.trim().is_empty() {
        return Err("model must not be empty".into());
    }

    let mut global = alinery_core::load_global_settings(app_config);
    let models = global.model_favorites.entry(harness.to_string()).or_default();
    if favorite {
        if !models.iter().any(|saved| saved == model) {
            models.push(model.to_string());
        }
    } else {
        models.retain(|saved| saved != model);
    }
    alinery_core::write_global_settings(app_config, &global)?;
    Ok(read_model_favorites_in(app_config, harness))
}

pub(crate) fn write_global_settings_in(
    app_config: &Path,
    mut requested: alinery_core::GlobalSettings,
) -> Result<(alinery_core::GlobalSettings, alinery_core::GlobalSettings), String> {
    let previous = alinery_core::load_global_settings(app_config);
    requested.model_favorites = previous.model_favorites.clone();
    alinery_core::write_global_settings(app_config, &requested)?;
    let next = alinery_core::load_global_settings(app_config);
    Ok((previous, next))
}

#[tauri::command]
pub(crate) fn read_model_favorites(app: AppHandle, harness: String) -> Result<Vec<String>, String> {
    Ok(read_model_favorites_in(&app_config_path(&app)?, &harness))
}

#[tauri::command]
pub(crate) fn set_model_favorite(app: AppHandle, harness: String, model: String, favorite: bool) -> Result<Vec<String>, String> {
    set_model_favorite_in(&app_config_path(&app)?, &harness, &model, favorite)
}

pub(crate) fn write_global_settings_locally<R: tauri::Runtime>(
    app: &AppHandle<R>,
    global: alinery_core::GlobalSettings,
) -> Result<(alinery_core::GlobalSettings, alinery_core::GlobalSettings), String> {
    let path = app_config_path(app)?;
    write_global_settings_in(&path, global)
}

pub(crate) fn emit_global_settings_remote_sync<R: tauri::Runtime>(app: &AppHandle<R>, failures: &[RemoteSettingsSyncFailure]) {
    let _ = app.emit("global_settings_remote_sync", serde_json::json!({ "failures": failures }));
}

/// Queue one host refresh in successful-save order. The caller awaits the receiver within a
/// bounded budget before returning Save success; file and SSH work remains off the UI thread.
/// Each worker reloads only after its predecessor finishes so an older projection cannot
/// overwrite a newer save.
pub(crate) fn queue_global_settings_remote_sync<R: tauri::Runtime>(app: AppHandle<R>) -> tokio::sync::oneshot::Receiver<()> {
    let state = app.state::<AppState>();
    let mut tail = state.global_settings_remote_sync_tail.lock().unwrap_or_else(|e| e.into_inner());
    let previous = tail.take();
    let background = app.clone();
    let events = app.clone();
    let (done, completed) = tokio::sync::oneshot::channel();
    let next = tauri::async_runtime::spawn(async move {
        if let Some(previous) = previous {
            let _ = previous.await;
        }
        let worker = background.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let latest = load_app_config(&worker);
            refresh_connected_host_configs(&worker.state::<AppState>().remotes, &latest)
        })
        .await;
        match result {
            Ok(failures) => emit_global_settings_remote_sync(&events, &failures),
            Err(error) => {
                eprintln!("global settings host sync task failed: {error}");
                emit_global_settings_remote_sync(&events, &[]);
            }
        }
        let _ = done.send(());
    });
    *tail = Some(next);
    completed
}

/// Total wait budget for one Save's queued host refresh: the queue wait plus the refresh itself.
/// Local persistence is already durable when it expires, so Save returns its success at once while
/// the queued worker keeps running and still emits its terminal `global_settings_remote_sync`
/// event with whatever failures occurred — a locked or unreachable host can never hold the Save
/// result (and its success toast) indefinitely. This bounds every global Settings control's save.
pub(crate) const GLOBAL_SETTINGS_HOST_SYNC_WAIT: Duration = Duration::from_secs(10);

pub(crate) async fn write_global_settings_with<R: tauri::Runtime>(app: AppHandle<R>, global: alinery_core::GlobalSettings) -> Result<alinery_core::GlobalSettings, String> {
    let worker = app.clone();
    let (previous, next) = tauri::async_runtime::spawn_blocking(move || write_global_settings_locally(&worker, global))
        .await
        .map_err(|error| format!("write global settings task: {error}"))??;
    let host_sync = queue_global_settings_remote_sync(app.clone());
    match tokio::time::timeout(GLOBAL_SETTINGS_HOST_SYNC_WAIT, host_sync).await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => {
            // Local persistence is already successful; retain that result if its worker failed.
            eprintln!("global settings host sync worker ended without completion");
        }
        // The budget is spent: return Save success now. The queued refresh still completes and
        // still reports its failures through the same terminal event.
        Err(_) => eprintln!("global settings host sync still running after its bounded wait"),
    }
    if next.telemetry.enabled != previous.telemetry.enabled || (!previous.telemetry.prompted && next.telemetry.prompted) {
        let source = if previous.telemetry.prompted {
            alinery_core::TelemetryToggleSource::Settings
        } else {
            alinery_core::TelemetryToggleSource::FirstRun
        };
        emit(
            &app,
            alinery_core::TelemetryEvent::SettingsTelemetry {
                enabled: next.telemetry.enabled,
                source,
            },
        );
        if source == alinery_core::TelemetryToggleSource::FirstRun && next.telemetry.enabled {
            emit(&app, alinery_core::TelemetryEvent::AppOpen { cold_start: true });
        }
    } else {
        emit(
            &app,
            alinery_core::TelemetryEvent::SettingsChange {
                source: alinery_core::TelemetrySource::App,
                scope: alinery_core::SettingsChangeScope::Global,
            },
        );
    }
    Ok(next)
}

#[tauri::command]
pub(crate) async fn write_global_settings(app: AppHandle, global: alinery_core::GlobalSettings) -> Result<alinery_core::GlobalSettings, String> {
    write_global_settings_with(app, global).await
}
