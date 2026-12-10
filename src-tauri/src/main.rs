// Hide the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// The whole app is the website build (dist-site/) running in the system
// webview. It needs no native commands: core/ runs in a Web Worker and
// caches to IndexedDB, exactly as it does in a browser.
fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running View Finder");
}
