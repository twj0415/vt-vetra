use tauri::http::{Method, Request, Response, StatusCode, header};

const PREVIEW_DOCUMENT: &str = r#"<!doctype html><meta charset="utf-8"><script>
addEventListener('message', function loadPreview(event) {
    if (event.source !== parent || event.origin !== 'http://tauri.localhost' || typeof event.data !== 'string') return;
    removeEventListener('message', loadPreview);
    document.open();
    document.write(event.data);
    document.close();
});
</script>"#;

pub(crate) fn respond(request: Request<Vec<u8>>) -> Response<&'static [u8]> {
    if request.method() != Method::GET
        || request.uri().path_and_query().map(|path| path.as_str()) != Some("/canvas.html")
    {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(&[][..])
            .unwrap();
    }
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY,
            "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; frame-ancestors http://tauri.localhost; base-uri 'none'; form-action 'none'")
        .body(PREVIEW_DOCUMENT.as_bytes())
        .unwrap()
}
