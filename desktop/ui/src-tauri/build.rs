fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&["voice_bridge"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("could not build Voice Bridge IPC permissions");
}
