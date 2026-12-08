//! IPC-level proof that the S0-1.4 probes are reachable from a webview (AC3).
//!
//! The unit tests in `commands.rs` call `geom_ping()` / `font_ping()` as plain Rust functions, and
//! `apps/ui/test/tauri-bridge.test.ts` checks that the frontend invokes names the host registers.
//! Neither of those proves the two halves *meet*: a command can be registered under one name and
//! invoked under another, and both suites stay green. This test closes that gap by sending the same
//! `InvokeRequest` the webview sends, through Tauri's own dispatcher (`tauri::test::mock_builder` +
//! `get_ipc_response`), and asserting the string that comes back.
//!
//! Two details keep the test honest:
//!
//! * It registers the commands through the same `tauri::generate_handler!` macro the shell uses, so
//!   a command that stops being a `#[tauri::command]` fails to compile here rather than at runtime.
//! * It also invokes a name that is *not* registered and asserts the failure. Without that control
//!   the test would still pass if the harness returned a canned response for any command name,
//!   which is exactly the "both sides empty, so it matches" failure the project's 防错自检 D warns
//!   about.

// The whole file is test scaffolding: every `expect` here converts a broken harness into a loud
// failure instead of a silent skip, so panicking is the intended behaviour.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use tauri::http::HeaderMap;
use tauri::ipc::CallbackFn;
use tauri::test::{mock_builder, mock_context, noop_assets, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{WebviewUrl, WebviewWindowBuilder};

use stackits_desktop_lib::commands;

/// Build a mock app whose IPC handler registers the two probes, plus a webview to invoke them from.
///
/// @returns The webview handle the requests are dispatched through.
fn probe_webview() -> tauri::WebviewWindow<tauri::test::MockRuntime> {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            commands::geom_ping,
            commands::font_ping
        ])
        .build(mock_context(noop_assets()))
        .expect("the mock app should build");

    WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .expect("the mock webview should build")
}

/// Dispatch one IPC request the way the frontend does.
///
/// @param webview - The mock webview to send the request through.
/// @param cmd - Command name exactly as `apps/ui/src/tauri-bridge.ts` spells it.
/// @returns The deserialized success payload, or the error value Tauri produced.
fn invoke(
    webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
) -> Result<String, serde_json::Value> {
    tauri::test::get_ipc_response(
        webview,
        InvokeRequest {
            cmd: cmd.to_owned(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "http://tauri.localhost"
                .parse()
                .expect("the mock origin should be a valid URL"),
            body: tauri::ipc::InvokeBody::default(),
            headers: HeaderMap::default(),
            invoke_key: INVOKE_KEY.to_owned(),
        },
    )
    .map(|body| {
        body.deserialize::<String>()
            .expect("geom_ping and font_ping both return String")
    })
}

#[test]
fn geom_ping_is_reachable_over_ipc_with_the_bridge_command_name() {
    let webview = probe_webview();
    let text = invoke(&webview, "geom_ping").expect("geom_ping should answer");

    // The command name above is the literal from tauri-bridge.ts, so a rename on either side of the
    // boundary fails here. The payload is checked loosely on purpose: the numbers are already
    // pinned by the unit test, and this test is about reachability.
    assert!(text.starts_with("stackits-geom ok:"), "got {text}");
    assert!(text.contains("identity=[1 0 0 1 0 0]"), "got {text}");
}

#[test]
fn font_ping_is_reachable_over_ipc_with_the_bridge_command_name() {
    let webview = probe_webview();
    let text = invoke(&webview, "font_ping").expect("font_ping should answer");

    assert!(text.starts_with("stackits-font ok:"), "got {text}");
    assert!(text.contains("has_glyph(empty, 'A')=false"), "got {text}");
    // Rule 12: the failure is reported by stable code, never by message text.
    assert!(text.contains("err(IPC_INVALID_ARG)"), "got {text}");
}

#[test]
fn an_unregistered_command_fails_so_the_harness_is_not_answering_everything() {
    let webview = probe_webview();
    let error = invoke(&webview, "not_a_registered_command")
        .expect_err("an unregistered command must not return a payload");

    // Tauri answers `Command not found`; the exact text is the runtime's, so only its presence is
    // asserted — the point is that the dispatcher really looked the command up.
    assert!(
        !error.is_null(),
        "the failure should carry a diagnostic, got {error}"
    );
}
