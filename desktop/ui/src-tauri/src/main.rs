#![windows_subsystem = "windows"]

mod board_assist;
mod board_models;
mod board_runs;
mod board_speech;
mod bridge;
mod credential;

fn main() {
    tauri::Builder::default()
        .manage(board_runs::BoardRuns::default())
        .invoke_handler(tauri::generate_handler![bridge::voice_bridge])
        .run(tauri::generate_context!())
        .expect("could not open Voice Bridge Whiteboard");
}
