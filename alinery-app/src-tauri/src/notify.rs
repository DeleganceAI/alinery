//! notify: extracted from lib.rs. See AGENTS.md for the module map.
use crate::*;

// Bundled notification sound: a custom tron_notification.wav compiled into the binary via
// include_bytes! (same pattern as config.default.toml's include_str!). Both players take a real
// file path, so the bytes are written once to a temp file on first use (LazyLock — the
// initializer is fixed at declaration time) and that path is reused for every play.
pub(crate) const NOTIFICATION_SOUND: &[u8] = include_bytes!("../tron_notification.wav");
pub(crate) static NOTIFICATION_SOUND_PATH: LazyLock<PathBuf> = LazyLock::new(|| {
    let path = std::env::temp_dir().join("alinery-notification.wav");
    let _ = fs::write(&path, NOTIFICATION_SOUND);
    path
});

// ---- M5 notifications --------------------------------------------------------
// The Running->Idle surface. Called OFF the reader's out lock (on its own thread) so a
// config read, a banner, an afplay spawn, or a dock bounce can never stall passthrough.
// Everything gates on global app settings, RE-READ each fire — so repository
// overrides never affect notification delivery.
// Sound is a decoupled afplay shell-out and bounce a window attention request, so
// sound/banner/bounce each toggle independently.
pub(crate) fn fire_idle_notification(app: &AppHandle, label: &str) {
    fire_app_notification(app, &format!("{label} — idle, needs you"));
}

// The gated banner/sound/bounce path itself, body supplied by the caller. Backup failures
// reuse it so a broken destination surfaces without a second notification subsystem.
pub(crate) fn fire_app_notification(app: &AppHandle, body: &str) {
    let Ok(app_config) = app_config_path(app) else {
        return;
    };
    let cfg = alinery_core::load_global_settings(&app_config).notifications;
    if !cfg.enabled {
        return;
    }
    if cfg.banner {
        let _ = app.notification().builder().title("Alinery").body(body).show();
    }
    if cfg.sound {
        // No dep, no coupling to the banner: play the bundled tron sound directly.
        play_notification_sound();
    }
    if cfg.bounce {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.request_user_attention(Some(UserAttentionType::Critical));
        }
    }
}

/// The bundled sound, played without blocking the caller: `afplay` on macOS, and Windows' own
/// `PlaySoundW` where there is no such tool. A machine with neither keeps the silence it had.
fn play_notification_sound() {
    #[cfg(not(windows))]
    let _ = Command::new("afplay").arg(&*NOTIFICATION_SOUND_PATH).spawn();
    #[cfg(windows)]
    windows_sound::play(&NOTIFICATION_SOUND_PATH);
}

#[cfg(windows)]
mod windows_sound {
    use std::ffi::c_void;
    use std::iter;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr;

    const SND_ASYNC: u32 = 0x0000_0001;
    const SND_FILENAME: u32 = 0x0002_0000;

    #[link(name = "winmm")]
    unsafe extern "system" {
        fn PlaySoundW(psz_sound: *const u16, hmod: *mut c_void, fdw_sound: u32) -> i32;
    }

    /// `SND_ASYNC` returns at once, so the notification thread is never held for the length of the sound.
    pub(super) fn play(path: &Path) {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(iter::once(0)).collect();
        // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call, and `hmod` is unused with SND_FILENAME.
        unsafe { PlaySoundW(wide.as_ptr(), ptr::null_mut(), SND_FILENAME | SND_ASYNC) };
    }
}

// Spike-as-feature: fire one notification on demand (the settings "Send test notification"
// button). This is the ONLY reliable way to confirm banners show from a REAL bundle with the
// app unfocused / Focus-DND checked, without waiting on a ds4 idle cycle. Respects config, so
// it tests the exact gated path the idle edge uses.
#[tauri::command]
pub(crate) fn notify_test(app: AppHandle) -> Result<(), String> {
    fire_idle_notification(&app, "test");
    Ok(())
}

pub(crate) fn dock_badge_value(count: i64) -> Option<i64> {
    (count > 0).then_some(count)
}

#[tauri::command]
pub(crate) fn set_dock_badge_count(app: AppHandle, count: i64) -> Result<(), String> {
    let badge = dock_badge_value(count);
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        window.set_badge_count(badge).map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, badge);
    Ok(())
}

// Semantic attention bridge. The frontend calls this on normalized transitions into idle/waiting states with the text
// it composed from the session's own entity (its task's name, the reason); only the three allowed semantic transitions
// reach it. Unsupported/unknown sessions must never reach this path (plan Step 3, TDD 3C).
#[tauri::command]
pub(crate) fn notify_session_attention(app: AppHandle, body: String) -> Result<(), String> {
    // A focused window means the person is in the app, where the status dot, the Notifications tab and
    // the dock badge already show this; a sound per reply while they chat is noise. A missing window or
    // an unreadable focus state notifies. `notify_test` skips this gate on purpose.
    let focused = app.get_webview_window("main").and_then(|win| win.is_focused().ok()).unwrap_or(false);
    if focused {
        return Ok(());
    }
    fire_app_notification(&app, &body);
    Ok(())
}
