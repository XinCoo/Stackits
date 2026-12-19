//! Real-dispatcher proof for the S0-6.2 parse command (AC4).
//!
//! The TS test uses a fake transport, so it can prove only what the frontend *sends*. This test
//! pushes the same command name and argument object through Tauri's own `InvokeRequest` path,
//! asserting the host's answer, the security report and the stable error code for a bad path.
//! The last test is the usual reverse control: an unregistered name must fail, otherwise the
//! harness would be answering everything.

// Every `expect` here converts a broken harness into a loud failure rather than a silent skip.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use tauri::http::HeaderMap;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{mock_builder, mock_context, noop_assets, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{WebviewUrl, WebviewWindowBuilder};

use stackits_desktop_lib::commands;

/// Build a mock app with the production command handler and one webview to invoke it from.
fn parse_webview() -> tauri::WebviewWindow<tauri::test::MockRuntime> {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![commands::parse_svg_file])
        .build(mock_context(noop_assets()))
        .expect("the mock app should build");
    WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .expect("the mock webview should build")
}

/// Dispatch one request exactly as the webview does.
fn invoke(
    webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, serde_json::Value> {
    let request = InvokeRequest {
        cmd: cmd.to_owned(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "http://tauri.localhost"
            .parse()
            .expect("the mock origin should be a valid URL"),
        body: InvokeBody::Json(args),
        headers: HeaderMap::default(),
        invoke_key: INVOKE_KEY.to_owned(),
    };
    tauri::test::get_ipc_response(webview, request).map_or_else(Err, |response| {
        response
            .deserialize::<serde_json::Value>()
            .map_err(|error| serde_json::json!({ "deserialize": error.to_string() }))
    })
}

/// A small SVG with one forbidden element and one drawable node.
fn write_fixture(name: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("stackits-s0-6-2-{name}.svg"));
    let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"200\" height=\"100\">\
        <script>alert(1)</script><rect width=\"10\" height=\"5\" fill=\"#fff\"/></svg>";
    std::fs::write(&path, svg.as_bytes()).expect("the SVG fixture should be written");
    path
}

/// AC4: the command parses on the host and returns AST + stats with camelCase wire names.
#[test]
fn parse_svg_file_returns_ast_and_stats_over_ipc() {
    let webview = parse_webview();
    let path = write_fixture("ok");
    let answer = invoke(
        &webview,
        "parse_svg_file",
        serde_json::json!({
            "path": path.to_string_lossy(),
            "options": { "stripScripts": true, "stripExternal": true }
        }),
    )
    .expect("parse_svg_file should answer");

    let kinds = answer["ast"]["nodes"]
        .as_array()
        .expect("nodes should be an array")
        .iter()
        .map(|node| node["kind"].as_str().unwrap_or_default())
        .collect::<Vec<_>>();
    assert_eq!(kinds, vec!["svg", "rect"]);
    assert_eq!(answer["ast"]["rootIds"][0], serde_json::json!(1));
    assert_eq!(answer["stats"]["nodeCount"], serde_json::json!(2));
    assert!(answer["stats"]["maxDepth"].as_u64().unwrap_or(0) >= 1);
    assert!(answer["stats"]["durationMs"].as_f64().unwrap_or(-1.0) >= 0.0);
    assert_eq!(
        answer["ast"]["security"]["stripped"][0]["what"],
        serde_json::json!("script")
    );

    let _ = std::fs::remove_file(path);
}

/// A `.stackits` path must be rejected with a stable code, not parsed as XML.
#[test]
fn parse_svg_file_rejects_a_non_svg_path_with_a_stable_code() {
    let webview = parse_webview();
    let path =
        std::env::temp_dir().join(format!("stackits-s0-6-2-{}.stackits", std::process::id()));
    std::fs::write(&path, b"not an svg").expect("the non-svg fixture should be written");
    let error = invoke(
        &webview,
        "parse_svg_file",
        serde_json::json!({ "path": path.to_string_lossy() }),
    )
    .expect_err("a non-svg path must fail");
    assert_eq!(
        error.get("code").and_then(|code| code.as_str()),
        Some("IPC_INVALID_ARG")
    );
    let _ = std::fs::remove_file(path);
}

/// Reverse control: a command that was never registered must not be answered.
#[test]
fn unregistered_command_still_fails() {
    let webview = parse_webview();
    assert!(invoke(&webview, "parse_svg_file_typo", serde_json::json!({})).is_err());
}
