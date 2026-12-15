#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

use serde::Serialize;
use tauri::{
    AppHandle, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use vetra_desktop::{Build, Launch, StartupStage, Status, Supervisor, Timing};

#[cfg(all(windows, feature = "workspace"))]
mod canvas_window;
#[cfg(all(windows, feature = "workspace", not(feature = "workspace-dev")))]
mod canvas_html_preview;
#[cfg(feature = "workspace")]
mod close_gate;
#[cfg(feature = "windows-release")]
mod install_backups;
#[cfg(feature = "windows-release")]
mod runtime_prerequisite;
#[cfg(feature = "windows-release")]
mod installed_paths;
#[cfg(all(windows, feature = "workspace"))]
mod media_requests;
#[cfg(all(windows, feature = "workspace"))]
mod native_save_dialog;
#[cfg(feature = "workspace")]
mod owned_media_save;
#[cfg(feature = "workspace")]
mod update_bridge;
#[cfg(feature = "windows-release")]
mod update_transport;
#[cfg(feature = "workspace")]
mod workspace_bridge;

struct Desktop {
    backend: Supervisor,
    closing: AtomicBool,
    #[cfg(feature = "workspace")]
    theme_file: PathBuf,
    #[cfg(all(windows, feature = "workspace"))]
    webview_profile: PathBuf,
    #[cfg(feature = "workspace")]
    windows: std::sync::Mutex<close_gate::WorkspaceWindows>,
    #[cfg(feature = "workspace")]
    owned_media_save: tokio::sync::Mutex<()>,
    #[cfg(feature = "workspace")]
    storage_operation: std::sync::Arc<tokio::sync::Mutex<()>>,
    #[cfg(feature = "workspace")]
    restore_workspace_transfer: bool,
    #[cfg(feature = "windows-release")]
    updates: update_bridge::Updates,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusView {
    state: &'static str,
    epoch: Option<u32>,
    stage: Option<&'static str>,
    reason: Option<&'static str>,
    exit_confirmed: Option<bool>,
    #[cfg(feature = "workspace")]
    close: Option<close_gate::CloseView>,
}

#[tauri::command]
fn runtime_status(desktop: State<'_, Desktop>, window: WebviewWindow) -> StatusView {
    #[cfg(not(feature = "workspace"))]
    let _ = window;
    let current = desktop.backend.status();
    let mut view = StatusView {
        state: current.label(),
        epoch: None,
        stage: None,
        reason: None,
        exit_confirmed: None,
        #[cfg(feature = "workspace")]
        close: desktop
            .windows
            .lock()
            .ok()
            .and_then(|mut windows| windows.view(window.label(), std::time::Instant::now())),
    };
    match current {
        Status::Ready(ready) => view.epoch = Some(ready.epoch),
        Status::Starting(Some(stage)) => {
            view.stage = Some(match stage {
                StartupStage::Workspace => "workspace",
                StartupStage::Runtime => "runtime",
                StartupStage::Recovery => "recovery",
            })
        }
        Status::Failed {
            reason,
            exit_confirmed,
        } => {
            view.reason = Some(reason.code());
            view.exit_confirmed = Some(exit_confirmed);
        }
        _ => {}
    }
    view
}

#[cfg(feature = "workspace")]
fn request_window_close(window: &WebviewWindow) {
    let desktop = window.state::<Desktop>();
    let Ok(_storage) = desktop.storage_operation.try_lock() else {
        return;
    };
    let action = desktop
        .windows
        .lock()
        .map(|mut windows| windows.request(window.label(), std::time::Instant::now()));
    if let Ok(action) = action {
        let _ = apply_close_action(window, action);
    }
}

#[cfg(feature = "workspace")]
fn apply_close_action(
    window: &WebviewWindow,
    action: close_gate::CloseAction,
) -> Result<(), &'static str> {
    match action {
        close_gate::CloseAction::Wait => Ok(()),
        close_gate::CloseAction::DestroyWindow => {
            window.destroy().map_err(|_| "window_control_failed")
        }
        close_gate::CloseAction::DrainWorkspace => {
            start_drain(window.app_handle());
            Ok(())
        }
    }
}

fn start_drain(app: &AppHandle) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    if desktop.closing.swap(true, Ordering::AcqRel) {
        return;
    }
    let backend = desktop.backend.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let code = match backend.shutdown().await {
            Status::Stopped => 0,
            Status::Failed {
                reason,
                exit_confirmed,
            } => {
                eprintln!(
                    "desktop_close outcome={} exit_confirmed={exit_confirmed}",
                    reason.code()
                );
                1
            }
            _ => 1,
        };
        app.exit(code);
    });
}

struct StartupPaths {
    binary: PathBuf,
    config_root: PathBuf,
    profile: PathBuf,
    storage_targets: Option<PathBuf>,
    #[cfg(feature = "windows-release")]
    portable: bool,
}

#[cfg(not(feature = "windows-release"))]
fn fixture_paths() -> Option<StartupPaths> {
    let mut args = std::env::args_os().skip(1);
    if args.next()?.to_str()? != "--fixture-root" {
        return None;
    }
    let root = PathBuf::from(args.next()?);

    let profile_name = match args.next() {
        None => "webview",
        Some(arg) if cfg!(feature = "workspace-fixture") && arg == "--fresh-webview" => {
            "webview-fresh"
        }
        Some(_) => return None,
    };
    if args.next().is_some() || !root.is_absolute() {
        return None;
    }
    let root = dunce::canonicalize(root).ok()?;
    if safe_child(&root, ".vetra-p2-fixture")?.is_file() {
        let sidecar = safe_child(&root, "vetra-sidecar.exe")?;
        let workspace = safe_child(&root, "workspace")?;
        let profile = safe_child(&root, profile_name)?;
        let storage_targets = if cfg!(feature = "workspace-fixture") {
            let targets = safe_child(&root, "storage-targets")?;
            if !targets.is_dir() {
                return None;
            }
            Some(targets)
        } else {
            None
        };
        if sidecar.is_file()
            && workspace.is_dir()
            && profile.is_dir()
            && (storage_targets.is_some()
                || std::fs::symlink_metadata(workspace.join("storage-location.json"))
                    .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound))
        {
            return Some(StartupPaths {
                binary: sidecar,
                config_root: workspace,
                profile,
                storage_targets,
            });
        }
    }
    None
}

#[cfg(not(feature = "windows-release"))]
fn safe_child(root: &std::path::Path, name: &str) -> Option<PathBuf> {
    let candidate = root.join(name);
    let resolved = dunce::canonicalize(&candidate).ok()?;
    (candidate == resolved).then_some(resolved)
}

fn main() {
    #[cfg(feature = "windows-release")]
    if std::env::args_os().skip(1).eq(["--check-webview-runtime"]) {
        std::process::exit(if runtime_prerequisite::available() { 0 } else { 3 });
    }
    #[cfg(not(feature = "windows-release"))]
    let Some(paths) = fixture_paths() else {
        eprintln!("desktop_start outcome=isolated_fixture_required");
        std::process::exit(2);
    };
    let builder = tauri::Builder::default();
    #[cfg(all(windows, feature = "workspace", not(feature = "workspace-dev")))]
    let builder = builder.register_uri_scheme_protocol("vetra-preview", |_, request| {
        canvas_html_preview::respond(request)
    });
    #[cfg(feature = "workspace")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        runtime_status,
        workspace_bridge::runtime_bootstrap,
        workspace_bridge::runtime_resolve_close,
        workspace_bridge::set_workspace_theme,
        workspace_bridge::workspace_window_control,
        workspace_bridge::workspace_storage,
        owned_media_save::save_owned_media,
        owned_media_save::save_staged_artifact,
        owned_media_save::select_workspace_directory,
        owned_media_save::save_owned_media_batch,
        owned_media_save::reveal_owned_media,
        update_bridge::desktop_update
    ]);
    #[cfg(not(feature = "workspace"))]
    let builder = builder.invoke_handler(tauri::generate_handler![runtime_status]);
    let app = builder
        .setup(move |app| {
            eprintln!("desktop_start stage=setup");
            #[cfg(feature = "windows-release")]
            let paths = installed_paths::resolve(app.handle())?;
            let StartupPaths {
                binary,
                config_root,
                profile,
                storage_targets,
                #[cfg(feature = "windows-release")]
                portable,
            } = paths;
            let origin = workspace_document_url();
            let runtime = tauri::async_runtime::handle();
            let backend = {
                let _entered = runtime.inner().enter();
                let launch = Launch {
                    resource_root: Some(
                        binary
                            .parent()
                            .ok_or_else(|| {
                                std::io::Error::other("desktop resource directory unavailable")
                            })?
                            .to_path_buf(),
                    ),
                    binary,
                    config_root,
                    fixture_targets: storage_targets,
                    build: desktop_build(),
                    epoch: 1,
                    timing: Timing::default(),
                };
                if cfg!(feature = "workspace") {
                    Supervisor::start_recovering(launch)
                } else {
                    Supervisor::start_isolated(launch)
                }
            };
            #[cfg(feature = "workspace-dev")]
            {
                let mut updates = backend.subscribe();
                tauri::async_runtime::spawn(async move {
                    while updates.changed().await.is_ok() {
                        let status = updates.borrow_and_update();
                        match &*status {
                            Status::Ready(ready) => {
                                eprintln!("desktop_dev backend_ready");
                                if matches!(ready.assistant, vetra_desktop::Assistant::Ready) {
                                    eprintln!("desktop_dev assistant_ready");
                                }
                            }
                            Status::Failed { reason, .. } => {
                                eprintln!("desktop_dev backend_failed={}", reason.code());
                            }
                            _ => {}
                        }
                    }
                });
            }
            #[cfg(all(windows, feature = "workspace"))]
            let media_backend = backend.clone();
            #[cfg(feature = "workspace")]
            let theme_file = profile.join("vetra-window-theme");
            #[cfg(feature = "windows-release")]
            let updates = update_bridge::Updates::new(
                profile
                    .parent()
                    .expect("profile has parent")
                    .join("updates"),
                portable,
            )?;
            #[cfg(feature = "workspace")]
            let startup_theme = workspace_bridge::read_startup_theme(&theme_file);
            #[cfg(not(feature = "workspace"))]
            let startup_theme = None;
            app.manage(Desktop {
                backend,
                closing: AtomicBool::new(false),
                #[cfg(feature = "workspace")]
                windows: Default::default(),
                #[cfg(feature = "workspace")]
                owned_media_save: Default::default(),
                #[cfg(feature = "workspace")]
                storage_operation: Default::default(),
                #[cfg(feature = "workspace")]
                restore_workspace_transfer: std::env::args_os()
                    .skip(1)
                    .eq(["--restore-workspace-transfer"]),
                #[cfg(feature = "windows-release")]
                updates,
                #[cfg(feature = "workspace")]
                theme_file,
                #[cfg(all(windows, feature = "workspace"))]
                webview_profile: profile.clone(),
            });
            let (title, width, height) = if cfg!(feature = "workspace") {
                ("Vetra", 1440.0, 960.0)
            } else {
                ("Vetra P2", 420.0, 240.0)
            };
            #[cfg(feature = "workspace-dev")]
            let start_url = WebviewUrl::External(origin.clone());
            #[cfg(not(feature = "workspace-dev"))]
            let start_url = WebviewUrl::App("index.html".into());
            let builder =
                WebviewWindowBuilder::new(app, "main", start_url)
                    .title(title)
                    .inner_size(width, height)
                    .decorations(!cfg!(all(windows, feature = "workspace")))
                    .data_directory(profile)
                    .drag_and_drop(false)
                    // Let WebView2 deliver HTML5 file drops to the workspace.
                    .disable_drag_drop_handler()
                    .on_navigation(move |url| is_workspace_document(url, &origin));
            #[cfg(all(windows, feature = "workspace"))]
            let builder = {
                let app = app.handle().clone();
                builder.on_new_window(move |url, _| canvas_window::open(&app, "main", url))
            };
            #[cfg(not(all(windows, feature = "workspace")))]
            let builder = builder.on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
            #[cfg(feature = "workspace")]
            let builder = builder
                .background_color(workspace_bridge::startup_background(startup_theme.as_ref()));
            let _window = builder.theme(startup_theme).build()?;
            #[cfg(all(windows, feature = "workspace"))]
            {
                let handle = app.handle().clone();
                _window.with_webview(move |view| {
                    if media_requests::register(view, media_backend).is_err() {
                        eprintln!("desktop_start outcome=media_filter_unavailable");
                        handle.exit(1);
                    }
                })?;
            }
            eprintln!("desktop_start stage=window_created");
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(feature = "workspace")]
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if let Some(webview) = window.get_webview_window(window.label()) {
                        api.prevent_close();
                        request_window_close(&webview);
                    }
                }
                WindowEvent::Destroyed => {
                    if let Ok(mut windows) = window.state::<Desktop>().windows.lock() {
                        windows.remove(window.label());
                    }
                }
                _ => {}
            }
            #[cfg(not(feature = "workspace"))]
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                start_drain(window.app_handle());
            }
        })
        .build(tauri::generate_context!());
    let Ok(app) = app else {
        eprintln!("desktop_start outcome=window_creation_failed");
        std::process::exit(1);
    };
    app.run(|app, event| {
        if let RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
            #[cfg(feature = "workspace")]
            {
                let windows = app.webview_windows();
                if windows.is_empty() {
                    start_drain(app);
                } else {
                    for window in windows.values() {
                        request_window_close(window);
                    }
                }
            }
            #[cfg(not(feature = "workspace"))]
            start_drain(app);
        }
    });
}

fn desktop_build() -> Build {
    #[cfg(feature = "windows-release")]
    let (version, build) = (
        env!("VETRA_DESKTOP_VERSION"),
        env!("VETRA_DESKTOP_BUILD_ID"),
    );
    #[cfg(not(feature = "windows-release"))]
    let (version, build) = ("dev", "dev");
    Build {
        app_version: version.into(),
        build_id: build.into(),
    }
}

fn workspace_document_url() -> Url {
    let url = if cfg!(feature = "workspace-dev") {
        "http://127.0.0.1:1420/"
    } else {
        "http://tauri.localhost/index.html"
    };
    Url::parse(url).expect("valid workspace URL")
}

fn is_workspace_document(url: &Url, origin: &Url) -> bool {
    url.origin() == origin.origin()
        && matches!(url.path(), "/" | "/index.html")
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && (url.fragment().is_none() || cfg!(feature = "workspace"))
}
