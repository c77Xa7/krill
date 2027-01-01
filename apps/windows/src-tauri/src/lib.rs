//! Krill for Windows (M12): the web app in WebView2, plus what a browser tab cannot do: the
//! device token in Credential Manager, a Cloudflare Access login through the browser, casting, one instance, start with Windows and minimise to tray.
//! Media keys and the Windows media overlay come from WebView2's Media Session support
//! (`additionalBrowserArgs` in tauri.conf.json); playback is the web player's, or with exclusive output that
//! of `audio` (Windows only).

mod access;
#[cfg(windows)]
mod audio;
mod cast;
mod outside;
mod session;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_window_state::StateFlags;

/// Added to the command line by "Start with Windows", so the app starts in the background.
const AUTOSTART_ARG: &str = "--minimised";
const TRAY: &str = "tray";
const MAIN: &str = "main";

/// "Minimise to tray" (Settings → Windows app). The web app sends it at start and on change.
#[derive(Default)]
struct MinimiseToTray(AtomicBool);

#[tauri::command]
fn get_session() -> Result<session::Session, String> {
    session::load(&session::entry()?)
}

#[tauri::command]
fn set_session(app: AppHandle, session: session::Session) -> Result<(), String> {
    if let (Some(server), Some(_)) = (&session.server_url, &session.token) {
        access::keep_only(&app, server);
    }
    session::save(&session::entry()?, &session)
}

#[tauri::command]
fn set_minimise_to_tray(app: AppHandle, state: State<'_, MinimiseToTray>, enabled: bool) {
    state.0.store(enabled, Ordering::Relaxed);
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_visible(enabled);
    }
    if let Some(w) = app.get_webview_window(MAIN) {
        let minimised = w.is_minimized().unwrap_or(false);
        let visible = w.is_visible().unwrap_or(true);
        if enabled && minimised {
            let _ = w.hide();
        } else if !enabled && !visible {
            show(&app); // no tray icon left to bring it back
        }
    }
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn started_by_autostart(args: &[String]) -> bool {
    args.iter().any(|a| a == AUTOSTART_ARG)
}

/// Hidden until "Minimise to tray" is on. Left click or "Show Krill" brings the window back.
fn tray(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Show Krill", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Krill", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit])?;
    let mut builder = TrayIconBuilder::with_id(TRAY)
        .tooltip("krill")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().0.as_str() {
            "show" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?.set_visible(false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First, so a second start only brings the running window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .plugin(tauri_plugin_opener::init())
        // Opens again where and as large as it was. Not whether it was visible: hidden in the
        // notification area, it would start with no window.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .manage(MinimiseToTray::default())
        .manage(access::Access::default())
        .manage(cast::Casting::default())
        .invoke_handler(tauri::generate_handler![
            get_session,
            set_session,
            set_minimise_to_tray,
            access::access_needed,
            access::access_login,
            access::access_cancel,
            #[cfg(windows)]
            audio::audio_devices,
            #[cfg(windows)]
            audio::audio_load,
            #[cfg(windows)]
            audio::audio_next,
            #[cfg(windows)]
            audio::audio_control,
            #[cfg(windows)]
            audio::audio_song,
            cast::cast_start,
            cast::cast_search,
            cast::cast_connect,
            cast::cast_load,
            cast::cast_control,
            cast::cast_end,
            outside::fetch_outside
        ])
        .setup(|app| {
            #[cfg(windows)]
            app.manage(audio::Audio::default());
            tray(app.handle())?;
            access::start(app.handle())?;
            let args: Vec<String> = std::env::args().collect();
            if started_by_autostart(&args) {
                if let Some(w) = app.get_webview_window(MAIN) {
                    w.minimize()?;
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Resized(_) = event {
                let to_tray = window.state::<MinimiseToTray>().0.load(Ordering::Relaxed);
                if to_tray && window.is_minimized().unwrap_or(false) {
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Krill could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_when_windows_started_it() {
        let args = ["krill.exe".to_string(), AUTOSTART_ARG.to_string()];
        assert!(started_by_autostart(&args));
        assert!(!started_by_autostart(&args[..1]));
    }
}
