use std::{fs, io};

use tauri::{AppHandle, Manager};

use crate::StartupPaths;

pub(crate) fn resolve(app: &AppHandle) -> Result<StartupPaths, Box<dyn std::error::Error>> {
    let executable = dunce::canonicalize(std::env::current_exe()?)?;
    let install_dir = executable
        .parent()
        .ok_or_else(|| io::Error::other("invalid installation root"))?;
    let binary = install_dir.join("vetra-sidecar.exe");
    // Go owns storage-location.json and recognizes the existing per-user root.
    let config_root = app.path().config_dir()?.join("vetra");
    let profile = app.path().app_local_data_dir()?.join("webview");
    fs::create_dir_all(&config_root)?;
    fs::create_dir_all(&profile)?;
    Ok(StartupPaths {
        binary,
        config_root,
        profile,
        storage_targets: None,
        portable: install_dir.join(".vetra-portable").is_file(),
    })
}
