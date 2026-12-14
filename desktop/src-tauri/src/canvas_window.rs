use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse,
};
use vetra_desktop::Status;

use crate::{
    Desktop, is_workspace_document, media_requests, workspace_bridge, workspace_document_url,
};

pub(crate) fn open(app: &AppHandle, opener: &str, url: Url) -> NewWindowResponse<tauri::Wry> {
    let origin = workspace_document_url();
    if !is_canvas_destination(&url, &origin) {
        return NewWindowResponse::Deny;
    }
    // The canvas action always uses noopener. Keep the native popup denied and
    // navigate our own window only after its media filter is installed.
    let handle = app.clone();
    let opener = opener.to_owned();
    if app
        .run_on_main_thread(move || create(&handle, &opener, url, origin))
        .is_err()
    {
        eprintln!("desktop_canvas_window outcome=dispatch_failed");
    }
    NewWindowResponse::Deny
}

fn create(app: &AppHandle, opener: &str, url: Url, origin: Url) {
    let desktop = app.state::<Desktop>();
    let Ok(_storage) = desktop.storage_operation.try_lock() else {
        return;
    };
    if !matches!(desktop.backend.status(), Status::Ready(_)) {
        return;
    }
    let Some(label) = desktop
        .windows
        .lock()
        .ok()
        .and_then(|mut windows| windows.admit_canvas(opener))
    else {
        return;
    };
    let next_opener = label.clone();
    let handle = app.clone();
    let theme = workspace_bridge::read_startup_theme(&desktop.theme_file);
    let child = WebviewWindowBuilder::new(
        app,
        label.clone(),
        WebviewUrl::External(Url::parse("about:blank").expect("valid empty URL")),
    )
    .data_directory(desktop.webview_profile.clone())
    .title("Vetra")
    .inner_size(1440.0, 960.0)
    .decorations(false)
    .drag_and_drop(false)
    .disable_drag_drop_handler()
    .background_color(workspace_bridge::startup_background(theme.as_ref()))
    .theme(theme)
    .on_navigation(move |next| is_workspace_document(next, &origin))
    .on_new_window(move |url, _| open(&handle, &next_opener, url))
    .build();
    let Ok(window) = child else {
        if let Ok(mut windows) = desktop.windows.lock() {
            windows.remove(&label);
        }
        eprintln!("desktop_canvas_window outcome=creation_failed");
        return;
    };
    let registered = Arc::new(AtomicBool::new(false));
    let installed = registered.clone();
    let backend = desktop.backend.clone();
    if window
        .with_webview(move |view| {
            installed.store(
                media_requests::register(view, backend).is_ok(),
                Ordering::Release,
            );
        })
        .is_err()
        || !registered.load(Ordering::Acquire)
    {
        let _ = window.destroy();
        eprintln!("desktop_canvas_window outcome=media_filter_unavailable");
        return;
    }
    if window.navigate(url).is_err() {
        let _ = window.destroy();
        eprintln!("desktop_canvas_window outcome=navigation_failed");
    }
}

fn is_canvas_destination(url: &Url, origin: &Url) -> bool {
    is_workspace_document(url, origin)
        && url
            .fragment()
            .and_then(|fragment| fragment.strip_prefix("/canvas/"))
            .is_some_and(|id| {
                !id.is_empty()
                    && id.len() <= 128
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_local_canvas_routes_may_open_windows() {
        let origin = Url::parse("http://tauri.localhost/index.html").unwrap();
        for valid in [
            "http://tauri.localhost/#/canvas/a_1-b",
            "http://tauri.localhost/index.html#/canvas/123",
        ] {
            assert!(is_canvas_destination(&Url::parse(valid).unwrap(), &origin));
        }
        for invalid in [
            "about:blank",
            "https://tauri.localhost/#/canvas/a",
            "http://evil.localhost/#/canvas/a",
            "http://tauri.localhost:90/#/canvas/a",
            "http://user@tauri.localhost/#/canvas/a",
            "http://tauri.localhost/?x=1#/canvas/a",
            "http://tauri.localhost/foo#/canvas/a",
            "http://tauri.localhost/#/canvas/",
            "http://tauri.localhost/#/canvas/a%2Fb",
            "http://tauri.localhost/#/canvas/a?x=1",
            "http://tauri.localhost/#/settings",
        ] {
            assert!(
                !is_canvas_destination(&Url::parse(invalid).unwrap(), &origin),
                "{invalid}"
            );
        }
    }
}
