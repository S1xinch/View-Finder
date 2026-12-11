// Hide the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::webview::NewWindowResponse;
use tauri::WebviewWindowBuilder;

// The whole app is the website build (dist-site/) running in the system
// webview. It needs no native commands: core/ runs in a Web Worker and
// caches to IndexedDB, exactly as it does in a browser.
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // The window is built here rather than from tauri.conf.json
            // ("create": false there) so target="_blank" links (GitHub,
            // privacy, "open in maps") open in the OS browser, same as the
            // Electron build's setWindowOpenHandler. Web links only:
            // opening other schemes can launch local programs.
            let config = app.config().app.windows[0].clone();
            WebviewWindowBuilder::from_config(app, &config)?
                .on_new_window(|url, _| {
                    if matches!(url.scheme(), "http" | "https") {
                        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running View Finder");
}
