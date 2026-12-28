// The desktop shell: one window that shows the game (dist/, built into this program) in the system's web view,
// and the updater (update.rs). Everything else is the page's.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod update;

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use update::{Status, Updater};

/// Replaces wry's own arguments, so its --disable-features are repeated. The war goes on when the window is behind
/// another one, and the music does not wait for a click.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion \
    --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling \
    --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-pinch";

#[tauri::command]
fn update_status(updater: State<Updater>) -> Status {
    updater.status()
}

#[tauri::command]
fn update_check(updater: State<Updater>) {
    updater.check();
}

#[tauri::command]
fn update_auto(updater: State<Updater>, on: bool) -> Status {
    updater.set_auto(on)
}

/// Starts the checked installer and makes way for it; it starts the game again when it is done.
#[tauri::command]
fn update_install(app: AppHandle, updater: State<Updater>) {
    if updater.install() {
        app.exit(0);
    }
}

#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) -> tauri::Result<()> {
    window.set_fullscreen(!window.is_fullscreen()?)
}

/// For bug reports.
#[tauri::command]
fn toggle_devtools(window: WebviewWindow) {
    if window.is_devtools_open() {
        window.close_devtools();
    } else {
        window.open_devtools();
    }
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

/// https://github.com/... only (no credentials, no other port).
fn safe_external(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("github.com") && url.port().is_none() && url.username().is_empty() && url.password().is_none()
}

/// The game never leaves its own pages: http://tauri.localhost on Windows, tauri://localhost elsewhere.
fn own_page(url: &Url) -> bool {
    matches!((url.scheme(), url.host_str(), url.port()), ("http", Some("tauri.localhost"), None) | ("tauri", Some("localhost"), None))
}

fn main() {
    tauri::Builder::default()
        // One game at a time: a second start shows the window of the first.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _dir| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .invoke_handler(tauri::generate_handler![update_status, update_check, update_auto, update_install, toggle_fullscreen, toggle_devtools, quit])
        .setup(|app| {
            let handle = app.handle().clone();
            let updater = Updater::new(app.path().app_local_data_dir()?, app.package_info().version.to_string(), move |s: &Status| {
                if let (Some(w), Ok(json)) = (handle.get_webview_window("main"), serde_json::to_string(s)) {
                    let _ = w.eval(format!("window.dispatchEvent(new CustomEvent('littlewar:update',{{detail:{json}}}))"));
                }
            });
            app.manage(updater);
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Little War")
                .inner_size(1600.0, 900.0)
                .min_inner_size(1100.0, 640.0)
                .maximized(true)
                .background_color(tauri::window::Color(0x1b, 0x1a, 0x17, 0xff))
                .additional_browser_args(BROWSER_ARGS)
                .browser_accelerator_keys(false) // (F5 would end the war)
                .disable_drag_drop_handler()
                .initialization_script(include_str!("shell.js"))
                .on_navigation(own_page)
                // Links (the page of a release) open in the browser, never in the game.
                .on_new_window(|url, _| {
                    if safe_external(&url) {
                        let _ = opener::open_browser(url.as_str());
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the window could not be opened");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_github_pages_open_outside_and_only_the_game_inside() {
        let u = |s: &str| Url::parse(s).unwrap();
        assert!(safe_external(&u("https://github.com/Zwl20085/LittleWarGame/releases/tag/v7.0.0")));
        for bad in ["http://github.com/", "https://github.com:444/", "https://a@github.com/", "https://github.com.evil.example/", "file:///c:/x.exe"] {
            assert!(!safe_external(&u(bad)), "{bad}");
        }
        assert!(own_page(&u("http://tauri.localhost/index.html")) && own_page(&u("tauri://localhost/index.html")));
        assert!(!own_page(&u("https://github.com/")) && !own_page(&u("http://tauri.localhost:81/")));
    }
}
