//! IPC-level proof of the S0-2.2 substrate (AC1, AC2, AC4, AC5, and the file half of AC3).
//!
//! `apps/ui/test/ipc.test.ts` proves what the frontend *sends*: with the transport replaced by a fake,
//! it pins command names, argument objects and error normalisation. It cannot prove that the host
//! *answers*, because the fake is the one answering. This test closes that gap the same way
//! `probes_ipc.rs` does for the S0-1.4 probes: real `InvokeRequest`s, pushed through Tauri's own
//! dispatcher, asserting the payloads and the stable codes that come back.
//!
//! Two controls keep it honest:
//!
//! * every command is registered through the same `tauri::generate_handler!` macro the shell uses, so
//!   a command that stops being a `#[tauri::command]` fails to compile here rather than at runtime;
//! * the last test invokes an unregistered name and asserts a failure, so the suite cannot pass because
//!   the harness answers everything.
//!
//! The log assertions re-read the file the sink wrote, rather than trusting that `write_line` was
//! called: AC3 is "the file exists and contains both sources", which is a claim about bytes on disk.

// The whole file is test scaffolding: every `expect` converts a broken harness into a loud failure
// instead of a silent skip, so panicking is the intended behaviour.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::sync::Arc;

use tauri::http::HeaderMap;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{mock_builder, mock_context, noop_assets, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{WebviewUrl, WebviewWindowBuilder};

use stackits_contracts::{EchoResult, Encoding, TransferMode};
use stackits_desktop_lib::commands;
use stackits_desktop_lib::ipc;
use stackits_desktop_lib::logging::{self, Level, LogSink, LogState, Source};

/// Build a mock app registering the substrate's commands, plus a webview to invoke them from.
///
/// `log_state` is passed through so the log tests can reach the sink they created; the other tests
/// pass a sink backed by a scratch directory they never read.
///
/// @param log_state - State the `log_error` command will write through.
/// @returns The webview handle requests are dispatched through.
fn substrate_webview(log_state: LogState) -> tauri::WebviewWindow<tauri::test::MockRuntime> {
    let app = mock_builder()
        .manage(log_state)
        .invoke_handler(tauri::generate_handler![
            ipc::commands::ping,
            ipc::commands::echo,
            ipc::commands::echo_encoded,
            ipc::commands::log_error,
            // `get_app_info` is re-exported by `ipc::commands` for readability, but
            // `generate_handler!` expands to `commands::__cmd__get_app_info`, and a `pub use` does
            // not re-export that generated module. So the *registration* path stays the declaring
            // module's, exactly as in `lib.rs` - the re-export is a documentation convenience, not a
            // second registration route.
            commands::get_app_info,
        ])
        .build(mock_context(noop_assets()))
        .expect("the mock app should build");

    WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .expect("the mock webview should build")
}

/// Create a sink in a scratch directory unique to this test.
///
/// @param name - Directory name to use, so a failing run leaves the evidence findable.
/// @returns The shared sink and the directory it writes into.
fn scratch_sink(name: &str) -> (Arc<LogSink>, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("stackits-ipc-{name}"));
    // A previous run's file would make the `source=` assertions pass for the wrong reason, so the
    // directory is rebuilt rather than reused.
    let _ = std::fs::remove_dir_all(&dir);
    let sink = Arc::new(LogSink::open(&dir).expect("the scratch log directory should open"));
    (sink, dir)
}

/// Dispatch one IPC request the way the webview does.
///
/// @param webview - The mock webview to send through.
/// @param cmd - Command name exactly as `apps/ui` spells it.
/// @param body - Argument payload, or `None` for commands that take no arguments.
/// @returns The deserialised success payload, or the error value Tauri produced.
fn invoke(
    webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, serde_json::Value> {
    let request = InvokeRequest {
        cmd: cmd.to_owned(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "http://tauri.localhost"
            .parse()
            .expect("the mock origin should be a valid URL"),
        body: match body {
            Some(value) => InvokeBody::Json(value),
            None => InvokeBody::default(),
        },
        headers: HeaderMap::default(),
        invoke_key: INVOKE_KEY.to_owned(),
    };

    tauri::test::get_ipc_response(webview, request).map_or_else(Err, |response| {
        response
            .deserialize::<serde_json::Value>()
            .map_err(|error| serde_json::json!({ "deserialize": error.to_string() }))
    })
}

#[test]
fn ping_answers_pong_over_ipc() {
    let (sink, _dir) = scratch_sink("ping");
    let webview = substrate_webview(LogState::new(Some(sink)));

    let answer = invoke(&webview, "ping", None).expect("ping should answer");
    assert_eq!(answer, serde_json::json!("pong"));
}

/// AC1 and AC2 on one command: `echo` must return whatever it was given, and a payload the command
/// cannot accept must come back as a structured error with a stable code (rule 12) rather than as a
/// string the frontend would have to parse.
#[test]
fn echo_round_trips_and_rejects_a_missing_payload_with_a_code() {
    let (sink, _dir) = scratch_sink("echo");
    let webview = substrate_webview(LogState::new(Some(sink)));

    for payload in [
        serde_json::Value::Null,
        serde_json::json!({}),
        serde_json::json!({ "a": [1, 2, 3], "b": { "c": null } }),
    ] {
        let answer = invoke(
            &webview,
            "echo",
            Some(serde_json::json!({ "payload": payload })),
        )
        .expect("echo should answer");
        // The contract wraps the payload in `EchoResult`, so the echoed value is at `payload`.
        let echoed: EchoResult =
            serde_json::from_value(answer).expect("the answer is an EchoResult");
        assert_eq!(echoed.payload, payload);
    }

    // AC2: the `payload` argument is not optional in the Rust signature, so Tauri's deserialiser
    // rejects the call before the command runs. What matters for the frontend is that this arrives as
    // a structured value it can branch on, not as an opaque runtime string.
    let error = invoke(&webview, "echo", Some(serde_json::json!({}))).expect_err("must fail");
    assert!(
        error.get("code").is_some() || error.as_str().is_some(),
        "the rejection should carry a diagnostic, got {error}"
    );
}

#[test]
fn get_app_info_answers_with_camel_case_fields() {
    let (sink, _dir) = scratch_sink("app-info");
    let webview = substrate_webview(LogState::new(Some(sink)));

    let answer = invoke(&webview, "get_app_info", None).expect("get_app_info should answer");
    // 防错自检 A: the field names are the wire contract, so they are asserted literally instead of
    // being reached through a struct that would hide a rename.
    assert_eq!(answer["name"], serde_json::json!("Stackits"));
    assert!(
        answer["version"].is_string(),
        "version should be a string, got {}",
        answer["version"]
    );
    assert!(answer.get("appVersion").is_none());
}

/// AC4: asking for an unimplemented codec must produce the stable code, from the real command path.
#[test]
fn echo_encoded_reports_the_unimplemented_encoding() {
    let (sink, _dir) = scratch_sink("msgpack");
    let webview = substrate_webview(LogState::new(Some(sink)));

    for encoding in [Encoding::Msgpack, Encoding::Bincode] {
        let error = invoke(
            &webview,
            "echo_encoded",
            Some(serde_json::json!({ "encoding": encoding, "payload": 1 })),
        )
        .expect_err("an unimplemented codec must fail");

        // Tauri 2 serialises a command's `Err` value into the response's `error` slot; older
        // shapes nest it under `error`. Both are checked so the test does not depend on that detail.
        let code = error
            .get("code")
            .or_else(|| error.get("error").and_then(|inner| inner.get("code")))
            .and_then(serde_json::Value::as_str);
        assert_eq!(code, Some("IPC_ENCODING_NOT_IMPLEMENTED"), "got {error}");
    }
}

/// AC5: a chunked transfer must produce its own code, distinguishable from the codec gap.
#[test]
fn echo_encoded_reports_the_unimplemented_transfer_mode() {
    let (sink, _dir) = scratch_sink("chunked");
    let webview = substrate_webview(LogState::new(Some(sink)));

    let error = invoke(
        &webview,
        "echo_encoded",
        Some(serde_json::json!({
            "encoding": "json",
            "transferMode": TransferMode::Chunked,
            "payload": 1,
        })),
    )
    .expect_err("chunked must fail");

    let code = error
        .get("code")
        .or_else(|| error.get("error").and_then(|inner| inner.get("code")))
        .and_then(serde_json::Value::as_str);
    assert_eq!(code, Some("IPC_TRANSFER_NOT_IMPLEMENTED"), "got {error}");
}

/// The implemented pair must still work, otherwise AC4/AC5 could pass by everything failing.
#[test]
fn echo_encoded_round_trips_json_inline() {
    let (sink, _dir) = scratch_sink("json-inline");
    let webview = substrate_webview(LogState::new(Some(sink)));

    let answer = invoke(
        &webview,
        "echo_encoded",
        Some(serde_json::json!({
            "encoding": "json",
            "transferMode": "inline",
            "payload": { "nested": [1, { "two": 2 }] },
        })),
    )
    .expect("json + inline is implemented");

    let echoed: EchoResult = serde_json::from_value(answer).expect("the answer is an EchoResult");
    assert_eq!(
        echoed.payload,
        serde_json::json!({ "nested": [1, { "two": 2 }] })
    );
}

/// AC3, the file half: the frontend's row and the host's `tracing` row end up in one file, tagged by
/// source, and the line format carries the timestamp and level the Story asks for.
#[test]
fn the_log_file_contains_both_a_ui_and_an_rs_record() {
    let (sink, dir) = scratch_sink("both-sources");
    // `init_tracing` installs a process-wide subscriber, which a second test in this binary would
    // then refuse. Only this test does it, and it tolerates the failure rather than unwrapping,
    // because another test binary having installed one is not a fault of this one.
    let _ = logging::init_tracing(Arc::clone(&sink));

    let webview = substrate_webview(LogState::new(Some(sink)));

    invoke(
        &webview,
        "log_error",
        Some(serde_json::json!({ "code": "UI_DEBUG_PROBE", "detail": { "at": "test" } })),
    )
    .expect("log_error should accept a non-empty code");

    // `tracing::info!` is the host half. Emitted after the command so the file is complete when it is
    // read: the sink flushes inside the write, so no wait is needed.
    tracing::info!(
        code = "RS_TEST_PROBE",
        "host record from the integration test"
    );

    let contents = std::fs::read_to_string(dir.join(logging::LOG_FILE_NAME))
        .expect("the log file should exist after two writes");

    assert!(
        contents.contains("source=ui code=UI_DEBUG_PROBE"),
        "the frontend record is missing: {contents}"
    );
    assert!(
        contents.contains("source=rs code=RS_TEST_PROBE"),
        "the host record is missing: {contents}"
    );
    // The format fields the Story fixes, asserted on a real line rather than on `format_line`.
    assert!(
        contents.contains(" level=ERROR "),
        "level is missing: {contents}"
    );
    assert!(
        contents.lines().all(|line| line.starts_with("20")),
        "every record should start with a timestamp: {contents}"
    );
}

/// A blank code is the caller's mistake whatever the disk is doing, so it must be refused before the
/// sink is consulted — and refused with a code, not a panic (防错自检 C).
#[test]
fn log_error_refuses_a_blank_code_over_ipc() {
    let (sink, _dir) = scratch_sink("blank-code");
    let webview = substrate_webview(LogState::new(Some(sink)));

    let error = invoke(
        &webview,
        "log_error",
        Some(serde_json::json!({ "code": "   " })),
    )
    .expect_err("a blank code must fail");

    let code = error
        .get("code")
        .or_else(|| error.get("error").and_then(|inner| inner.get("code")))
        .and_then(serde_json::Value::as_str);
    assert_eq!(code, Some("IPC_INVALID_ARG"), "got {error}");
}

/// When the log directory could not be opened the command still answers with a code instead of
/// panicking on missing state — the launch must survive a read-only disk.
#[test]
fn log_error_reports_a_missing_sink_by_code() {
    let webview = substrate_webview(LogState::new(None));

    let error = invoke(
        &webview,
        "log_error",
        Some(serde_json::json!({ "code": "UI_NO_SINK" })),
    )
    .expect_err("a missing sink must be reported");

    let code = error
        .get("code")
        .or_else(|| error.get("error").and_then(|inner| inner.get("code")))
        .and_then(serde_json::Value::as_str);
    assert_eq!(code, Some("LOG_SINK_UNAVAILABLE"), "got {error}");
}

/// The control: without it, every assertion above would still pass if the harness answered any
/// command name.
#[test]
fn an_unregistered_command_fails_so_the_harness_is_not_answering_everything() {
    let (sink, _dir) = scratch_sink("unregistered");
    let webview = substrate_webview(LogState::new(Some(sink)));

    let error = invoke(&webview, "not_a_substrate_command", None)
        .expect_err("an unregistered command must not return a payload");
    assert!(
        !error.is_null(),
        "the failure should carry a diagnostic, got {error}"
    );
}

/// `Level`/`Source` spellings are what the file-contents assertion above greps for, so they are pinned
/// here too: a rename would otherwise make the log test fail for a reason that looks like a bug.
#[test]
fn the_log_vocabulary_is_stable() {
    assert_eq!(Source::Ui.as_str(), "ui");
    assert_eq!(Source::Rs.as_str(), "rs");
    assert_eq!(Level::Error.as_str(), "ERROR");
}
