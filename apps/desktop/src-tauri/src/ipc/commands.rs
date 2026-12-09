//! The IPC substrate's own commands (S0-2.2).
//!
//! These four exist to prove the substrate works before any business command depends on it. They
//! are deliberately useless: `ping` answers a fixed string, `echo` hands a payload back, and
//! `log_error` writes one line to the shared log file. If any of them misbehaves, the plumbing is
//! wrong — which is a much cheaper place to find that out than inside a document save.
//!
//! ## Why `get_app_info` is re-exported rather than redeclared
//!
//! The story lists `get_app_info` as one of the substrate's commands, and S0-2.1 already shipped it
//! as `crate::commands::get_app_info` returning `crate::commands::AppInfo`. Declaring a second
//! function with the same name here would create two truths for one command name (architecture
//! rule 11), and registering both would make `generate_handler!` ambiguous. So this module
//! **re-exports** both the command and its result type:
//!
//! * `AppInfo` now comes from `stackits_contracts` — it crosses the IPC boundary, so the contract
//!   crate is its declaring home, exactly like `AppError`.
//! * `get_app_info` stays a single `#[tauri::command]` in `crate::commands`.
//!
//! The re-export exists so the "one row per command" view of the IPC surface can be read from this
//! module alone.

use serde_json::Value;
use stackits_contracts::{error_codes, EchoArgs, EchoResult, Encoding, TransferMode};
use tauri::State;

use super::encoding::{decode, encode};
use super::error::{app_error, AppResult};
use super::transfer::plan_transfer;
use crate::logging::{Level, LogState, Source};

/// Re-exported so the substrate's command list is complete without a second declaration.
pub use crate::commands::get_app_info;

/// Answer `"pong"`.
///
/// The smallest possible round trip: if this fails, the frontend's transport is broken.
#[tauri::command]
#[must_use]
pub fn ping() -> String {
    "pong".to_owned()
}

/// Return `payload` unchanged.
///
/// The payload is an opaque [`Value`], which is the point: the transport must not lose a shape it
/// did not understand. 防错自检 C is why this accepts `Value` rather than a struct — `null`, `{}`
/// and a deeply nested object are all legal and all have to survive the trip unchanged.
///
/// A deeply nested payload *text* is rejected by the runtime's own JSON parser before this is
/// called (serde_json's 128-level recursion limit), which is the behaviour we want: a hostile
/// payload fails at the boundary rather than overflowing the stack in a command.
///
/// # Errors
///
/// Never today. The signature returns `AppResult` so adding a validation rule later is not a
/// breaking change for the frontend.
#[tauri::command]
pub fn echo(payload: Value) -> AppResult<EchoResult> {
    Ok(EchoResult { payload })
}

/// Encode and decode `payload` with the requested encoding, after checking the transfer mode.
///
/// This is the command that makes AC4 and AC5 reachable from the frontend instead of only from
/// Rust unit tests:
///
/// * `encoding: msgpack|bincode` → `IPC_ENCODING_NOT_IMPLEMENTED` (AC4).
/// * `transferMode: chunked` → `IPC_TRANSFER_NOT_IMPLEMENTED` (AC5).
///
/// Order matters: the transfer mode is checked first because a chunked msgpack payload is a
/// transfer problem, not a codec problem, and reporting the codec first would send a reader looking
/// in the wrong module. The round trip goes through bytes rather than handing `payload` straight
/// back, so the command proves the codec rather than merely proving the argument was received.
///
/// # Errors
///
/// * [`error_codes::IPC_TRANSFER_NOT_IMPLEMENTED`] for `chunked`.
/// * [`error_codes::IPC_ENCODING_NOT_IMPLEMENTED`] for `msgpack` / `bincode`.
/// * [`error_codes::IPC_INVALID_ARG`] when the JSON round trip fails.
// Tauri maps *command arguments* by their Rust parameter names, so the camelCase spelling is the
// wire contract the TypeScript side sends (`transferMode`, not `transfer_mode`). Renaming it to
// satisfy `non_snake_case` would silently change the contract, so the lint is allowed here with the
// reason attached rather than the parameter renamed (防错自检 A).
#[allow(non_snake_case)]
#[tauri::command]
pub fn echo_encoded(
    encoding: Encoding,
    transferMode: Option<TransferMode>,
    payload: Value,
) -> AppResult<EchoResult> {
    let mode = transferMode.unwrap_or(TransferMode::Inline);
    // A rough size is enough here: the plan only needs to know which mode was asked for, and the
    // inline arm records the size for the log. `serde_json::to_vec` would be a wasted allocation.
    let approx_bytes = payload.to_string().len();
    plan_transfer(mode, approx_bytes)?;

    let args = EchoArgs { payload };
    let bytes = encode(encoding, &args)?;
    let decoded: EchoArgs = decode(encoding, &bytes)?;
    Ok(EchoResult {
        payload: decoded.payload,
    })
}

/// Write one frontend-originated record into the shared log file.
///
/// The frontend cannot open the log file itself (a webview has no business touching the filesystem,
/// architecture rules 6 and 8); it sends the record here and the host appends it with `source=ui`
/// so the two writers interleave in one place. `tracing` writes the `source=rs` half.
///
/// # Errors
///
/// * [`error_codes::IPC_INVALID_ARG`] when `code` is blank — a record with no code cannot be
///   filtered later, so it is rejected rather than written.
/// * [`error_codes::LOG_SINK_UNAVAILABLE`] when the log file could not be opened at start-up. The
///   caller's arguments were fine; the host's disk is not.
#[tauri::command]
// `code`, `detail` and `state` are taken by value because that is the shape Tauri's generated
// deserialiser needs to build a command argument list from the webview payload; taking `&str`
// would mean the frontend had to send a borrowed value it cannot send. The lint is allowed at the
// one function where the signature *is* the contract rather than an artefact.
#[allow(clippy::needless_pass_by_value)]
pub fn log_error(code: String, detail: Option<Value>, state: State<'_, LogState>) -> AppResult<()> {
    // Validated before the sink is looked at: a blank code is the caller's mistake whatever the
    // state of the log file is.
    validate_log_record(&code)?;

    let Some(sink) = state.sink() else {
        return Err(app_error(
            error_codes::LOG_SINK_UNAVAILABLE,
            "The log file could not be opened at start-up, so there is nowhere to write this record",
        ));
    };

    let message = match detail.as_ref() {
        Some(value) => format!("frontend error: {value}"),
        None => "frontend error (no detail provided)".to_owned(),
    };
    sink.write_line(Level::Error, Source::Ui, &code, &message);
    Ok(())
}

/// Validate the parts of a log record the host owns, independent of any Tauri state.
///
/// Split out so the rule is testable without an app handle.
///
/// # Errors
///
/// [`error_codes::IPC_INVALID_ARG`] when `code` is empty or whitespace.
pub fn validate_log_record(code: &str) -> AppResult<()> {
    if code.trim().is_empty() {
        return Err(app_error(
            error_codes::IPC_INVALID_ARG,
            "The log record needs a non-empty code",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn ping_answers_pong() {
        assert_eq!(ping(), "pong");
    }

    /// 防错自检 C: `null` is a legal payload and must survive unchanged, not become "an error
    /// because there was no payload".
    #[test]
    fn echo_returns_null_unchanged() {
        let result = echo(Value::Null).unwrap();
        assert_eq!(result.payload, Value::Null);
    }

    #[test]
    fn echo_returns_an_empty_object_unchanged() {
        let result = echo(serde_json::json!({})).unwrap();
        assert_eq!(result.payload, serde_json::json!({}));
    }

    /// A 64-level nested value is well inside serde_json's 128-level parse limit, so it is a legal
    /// payload. The assertion is structural, not just "it did not panic": echo must not flatten or
    /// reshape what it was given.
    #[test]
    fn echo_returns_a_deeply_nested_payload_unchanged() {
        let mut value = serde_json::json!(1);
        for _ in 0..64 {
            value = serde_json::json!({ "child": value });
        }
        let result = echo(value.clone()).unwrap();
        assert_eq!(result.payload, value);
    }

    #[test]
    fn echo_encoded_round_trips_json() {
        let result =
            echo_encoded(Encoding::Json, None, serde_json::json!({ "a": [1, 2, 3] })).unwrap();
        assert_eq!(result.payload, serde_json::json!({ "a": [1, 2, 3] }));
    }

    /// AC4 through the command layer, not just the codec: the frontend's call must produce this
    /// code. Both unimplemented encodings are covered because the TS side can ask for either.
    #[test]
    fn echo_encoded_reports_unimplemented_encodings() {
        for encoding in [Encoding::Msgpack, Encoding::Bincode] {
            let error = echo_encoded(encoding, None, Value::Null).expect_err("must fail");
            assert_eq!(error.code, "IPC_ENCODING_NOT_IMPLEMENTED");
        }
    }

    /// AC5 through the command layer.
    #[test]
    fn echo_encoded_reports_the_unimplemented_transfer_mode() {
        let error = echo_encoded(Encoding::Json, Some(TransferMode::Chunked), Value::Null)
            .expect_err("must fail");
        assert_eq!(error.code, "IPC_TRANSFER_NOT_IMPLEMENTED");
    }

    /// The transfer mode is checked before the codec, so a chunked msgpack request reports the
    /// transfer gap. Pinned because the order is a judgement call a later refactor could flip.
    #[test]
    fn transfer_mode_is_reported_before_the_codec() {
        let error = echo_encoded(Encoding::Msgpack, Some(TransferMode::Chunked), Value::Null)
            .expect_err("must fail");
        assert_eq!(error.code, "IPC_TRANSFER_NOT_IMPLEMENTED");
    }

    #[test]
    fn an_empty_log_code_is_rejected() {
        for code in ["", "   ", "\t"] {
            let error = validate_log_record(code).expect_err("blank codes must fail");
            assert_eq!(error.code, "IPC_INVALID_ARG");
        }
    }

    #[test]
    fn a_non_empty_log_code_is_accepted() {
        validate_log_record("PARSE_INVALID_XML").unwrap();
    }
}
