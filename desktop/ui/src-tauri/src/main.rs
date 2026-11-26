#![windows_subsystem = "windows"]

#[path = "../../../src/billing_key.rs"]
mod billing_key;
mod board_assist;
mod board_models;
mod board_runs;
mod board_speech;
mod bridge;
#[path = "../../../src/health.rs"]
mod health;
#[path = "../../../src/host.rs"]
mod host;
#[path = "../../../../src/languages.rs"]
mod languages;
mod model;
mod openai_key;
#[path = "../../../src/recording.rs"]
mod recording;
mod session;
#[path = "../../../../src/voice_id.rs"]
mod voice_id;
#[path = "../../../src/voices.rs"]
mod voices;
#[path = "../../../src/zoom_setup.rs"]
mod zoom_setup;

fn main() {
    tauri::Builder::default()
        .manage(bridge::Bridge::new(host::Project::locate()))
        .invoke_handler(tauri::generate_handler![
            bridge::voice_bridge,
            bridge::preview_voice_sample
        ])
        .run(tauri::generate_context!())
        .expect("could not open Voice Bridge");
}
