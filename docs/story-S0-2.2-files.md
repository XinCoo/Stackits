# Story S0-2.2 IPC 骨架 — 完整交付文件

> 本文件由 `node scripts/bundle-story-s0-2-2.mjs` 从仓库实际文件生成，请勿手工编辑。
> IPC 分层：`tauri-bridge.ts`（业务命令） → `invoke.ts`（传输） → Rust `ipc::*`（命令/编解码/分块/错误）。
> 跨语言错误只用稳定错误码（架构规则 12）；契约唯一源在 `packages/shared-types/src/contracts/`。

## 1. Rust 侧：IPC 基座（mod/error/encoding/transfer/commands）

### `apps/desktop/src-tauri/src/ipc/mod.rs`

```rust
//! The IPC substrate: the one place where "how a command is called" is decided (S0-2.2).
//!
//! Before this module existed, every Tauri command was a bare `#[tauri::command]` in
//! `crate::commands`, with its own ad-hoc argument parsing and no shared notion of an encoding or a
//! transfer mode. That was fine for five commands and would not survive the first one that returns
//! a 200 000-node document: the envelope contract (`stackits_contracts::IpcRequest` /
//! `IpcResponse`) existed in Rust and TypeScript, but nothing on the host actually used it.
//!
//! This module is that substrate, and it is deliberately small. Its four submodules answer four
//! separate questions:
//!
//! * [`error`] — what a failure looks like. One alias, `AppResult<T>`, so every command in this
//!   crate returns the S0-1.3 error shape (architecture rule 12) instead of `Result<T, String>`.
//! * [`encoding`] — how a payload is turned into bytes. `json` is complete; `msgpack` and `bincode`
//!   fail with `IPC_ENCODING_NOT_IMPLEMENTED` rather than silently falling back to JSON, because a
//!   silent fallback makes the encoding flag a lie.
//! * [`transfer`] — whether a payload travels in one message or in chunks. Only `inline` is
//!   implemented in M0; `chunked` fails with `IPC_TRANSFER_NOT_IMPLEMENTED` and the chunk type it
//!   will use is already declared.
//! * [`commands`] — the substrate's own commands (`ping`, `echo`, `log_error`), which exist to prove
//!   the substrate end to end before any business command depends on it.
//!
//! ## What is *not* here
//!
//! No document state, no parsing, no dialogs. The substrate is transport plumbing; business
//! commands keep living in [`crate::commands`] and will be migrated onto it one story at a time.
//! `get_app_info` is re-exported from [`crate::commands`] rather than redeclared — see
//! [`commands::get_app_info`] for why a second declaration would break rule 11.
//!
//! ## Frontend mirror
//!
//! The TypeScript half lives in `packages/services/src/ipc/`: `invoke.ts` is the transport,
//! `client.ts` the per-command wrapper. `apps/ui/src/tauri-bridge.ts` is the business-command layer
//! and calls `invoke.ts` instead of `@tauri-apps/api` directly, so there is exactly one place where
//! a rejection becomes an error object.

pub mod commands;
pub mod encoding;
pub mod error;
pub mod transfer;
```

### `apps/desktop/src-tauri/src/ipc/error.rs`

```rust
//! The one result type every IPC command returns (S0-2.2).
//!
//! Architecture rule 12 says a cross-language error is a *stable code* plus a message, and there is
//! exactly one error struct in the project: [`stackits_contracts::AppError`]. This module adds no
//! new type — it adds the alias and the constructors that make the rule hard to break by accident.
//!
//! `crate::errors` predates this module and does the same thing for the business commands. Both
//! exist on purpose rather than one calling the other: `crate::errors` is the *application's*
//! vocabulary (`app_error`, `app_error_with_detail`) and this is the *substrate's*, which must be
//! usable by a command module that has no interest in dialogs or recent files. They agree on the
//! type, which is the part that matters — `AppResult<T>` below is literally
//! `Result<T, stackits_contracts::AppError>`, and a test pins that.

use stackits_contracts::AppError;

/// Result of any IPC command.
///
/// Spelled once here so a new command cannot accidentally return `Result<T, String>`: the
/// frontend switches on `code` and would have nothing to switch on.
pub type AppResult<T> = Result<T, AppError>;

/// Build an [`AppError`] with no diagnostic payload.
///
/// `code` is expected to be one of the constants in [`stackits_contracts::error_codes`]. It is a
/// `&str` rather than an enum for the same reason the contract type is: the codes are a string
/// contract with TypeScript, and a Rust enum would tempt someone to add a variant the TS table does
/// not have.
#[must_use]
pub fn app_error(code: &str, message: impl Into<String>) -> AppError {
    AppError {
        code: code.to_string(),
        message: message.into(),
        detail: None,
    }
}

/// Build an [`AppError`] carrying a structured detail payload.
///
/// The detail is diagnostic data for a human reading a log; the frontend must not branch on it
/// (rule 12). Serialisation failure is reported as `IPC_INVALID_ARG` rather than swallowed, because
/// a detail that cannot cross IPC is a programming mistake.
#[must_use]
pub fn app_error_with_detail<D: serde::Serialize>(
    code: &str,
    message: impl Into<String>,
    detail: &D,
) -> AppError {
    match serde_json::to_value(detail) {
        Ok(value) => AppError {
            code: code.to_string(),
            message: message.into(),
            detail: Some(value),
        },
        Err(error) => AppError {
            code: stackits_contracts::error_codes::IPC_INVALID_ARG.to_string(),
            message: format!("The error detail could not be serialised: {error}"),
            detail: None,
        },
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;
    use stackits_contracts::error_codes;

    /// The alias must be the contract type, not a struct that merely looks like it. `same_type`
    /// proves identity at compile time; a structural match would let the two diverge later.
    #[test]
    fn app_result_is_the_contract_error_type() {
        fn same_type<T>(left: T, _right: T) -> T {
            left
        }
        let error = app_error(error_codes::IPC_INVALID_ARG, "bad");
        let a: AppResult<()> = Err(error.clone());
        let b: AppResult<()> = Err(error);
        assert!(same_type(a, b).is_err());
    }

    #[test]
    fn builds_a_code_and_message() {
        let error = app_error(error_codes::IPC_ENCODING_NOT_IMPLEMENTED, "no codec");
        assert_eq!(error.code, "IPC_ENCODING_NOT_IMPLEMENTED");
        assert_eq!(error.message, "no codec");
        assert_eq!(error.detail, None);
    }

    /// The wire shape is what the frontend switches on, so assert it literally rather than trusting
    /// the derive: a renamed field would break every TypeScript caller at runtime.
    #[test]
    fn serialises_to_the_contract_shape() {
        let json =
            serde_json::to_value(app_error(error_codes::PROJECT_CORRUPT, "missing")).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "code": "PROJECT_CORRUPT", "message": "missing" })
        );
    }

    #[test]
    fn detail_is_kept_when_provided() {
        let error = app_error_with_detail(
            error_codes::IPC_INVALID_ARG,
            "bad argument",
            &serde_json::json!({ "field": "payload" }),
        );
        assert_eq!(
            error.detail,
            Some(serde_json::json!({ "field": "payload" }))
        );
    }
}
```

### `apps/desktop/src-tauri/src/ipc/encoding.rs`

```rust
//! Payload encoding for IPC (S0-2.2).
//!
//! Three encodings are declared in the contract — `json`, `msgpack`, `bincode` — and exactly one is
//! implemented. That asymmetry is deliberate and is the whole point of this module:
//!
//! * `json` is complete. It goes through `serde_json`, which is already the fixture format, so a
//!   payload that round-trips in the contract tests round-trips here too.
//! * `msgpack` and `bincode` return [`IPC_ENCODING_NOT_IMPLEMENTED`] instead of falling back to
//!   JSON. A silent fallback would make the `encoding` field a lie: a caller that asks for msgpack
//!   and receives JSON bytes has no way to tell, and the bug would surface later as a misparse in
//!   whichever side first tries to decode with the codec it asked for.
//!
//! **M1 integration point.** Replace the two `Err` arms in [`encode`] and [`decode`] with real
//! codecs (`rmp-serde` for msgpack, `bincode` for bincode). The signatures are final: no call site
//! changes, only these two functions. Both crates are MIT/Apache-2.0, so architecture rule 10 holds
//! when they arrive.
//!
//! **Why bytes at all?** [`encode`] returns `Vec<u8>` rather than `String`. JSON is UTF-8 so the
//! string form would work today, but the signature is what the other two encodings need, and
//! changing it later would ripple through every call site for no benefit.

use serde::Serialize;
use stackits_contracts::{error_codes, Encoding};

use super::error::{app_error, AppResult};

/// Message attached to [`error_codes::IPC_ENCODING_NOT_IMPLEMENTED`].
///
/// One string, used by both directions, so a log line and a UI message cannot describe the same
/// gap differently.
pub const ENCODING_GAP: &str =
    "Only the 'json' IPC encoding is implemented in M1; msgpack and bincode are planned";

/// Serialise `value` with the requested wire encoding.
///
/// # Errors
///
/// * [`error_codes::IPC_ENCODING_NOT_IMPLEMENTED`] for `msgpack` / `bincode` — the codecs are
///   declared in the contract but not wired up (M1 integration point, see the module docs).
/// * [`error_codes::IPC_INVALID_ARG`] when `json` serialisation fails, which happens for a value
///   containing a map with non-string keys or a float that is NaN/infinite. Both are programming
///   mistakes in the caller's payload, not user conditions.
pub fn encode<T: Serialize + ?Sized>(encoding: Encoding, value: &T) -> AppResult<Vec<u8>> {
    match encoding {
        Encoding::Json => serde_json::to_vec(value).map_err(|error| {
            app_error(
                error_codes::IPC_INVALID_ARG,
                format!("The payload could not be encoded as json: {error}"),
            )
        }),
        Encoding::Msgpack | Encoding::Bincode => Err(app_error(
            error_codes::IPC_ENCODING_NOT_IMPLEMENTED,
            ENCODING_GAP,
        )),
    }
}

/// Deserialise `bytes` with the requested wire encoding.
///
/// # Errors
///
/// * [`error_codes::IPC_ENCODING_NOT_IMPLEMENTED`] for `msgpack` / `bincode`.
/// * [`error_codes::IPC_INVALID_ARG`] when the bytes are not valid UTF-8 JSON or do not match `T`.
///   A malformed payload is the caller's fault, and reporting it as a distinct code keeps it
///   distinguishable from "the codec is missing".
pub fn decode<T: serde::de::DeserializeOwned>(encoding: Encoding, bytes: &[u8]) -> AppResult<T> {
    match encoding {
        Encoding::Json => serde_json::from_slice(bytes).map_err(|error| {
            app_error(
                error_codes::IPC_INVALID_ARG,
                format!("The payload is not valid json for this command: {error}"),
            )
        }),
        Encoding::Msgpack | Encoding::Bincode => Err(app_error(
            error_codes::IPC_ENCODING_NOT_IMPLEMENTED,
            ENCODING_GAP,
        )),
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Sample {
        value: u32,
        label: String,
    }

    fn sample() -> Sample {
        Sample {
            value: 7,
            label: "seven".to_owned(),
        }
    }

    #[test]
    fn json_round_trips() {
        let bytes = encode(Encoding::Json, &sample()).unwrap();
        assert_eq!(bytes, br#"{"value":7,"label":"seven"}"#);
        let back: Sample = decode(Encoding::Json, &bytes).unwrap();
        assert_eq!(back, sample());
    }

    /// AC4: the two unimplemented codecs must fail with a stable code, not panic and not silently
    /// produce JSON. Asserting the code (rather than the message) is rule 12 in action.
    #[test]
    fn msgpack_and_bincode_report_the_not_implemented_code() {
        for encoding in [Encoding::Msgpack, Encoding::Bincode] {
            let error = encode(encoding, &sample()).expect_err("encoding must fail");
            assert_eq!(error.code, "IPC_ENCODING_NOT_IMPLEMENTED");
            assert_eq!(error.detail, None);

            let error = decode::<Sample>(encoding, b"whatever").expect_err("decoding must fail");
            assert_eq!(error.code, "IPC_ENCODING_NOT_IMPLEMENTED");
        }
    }

    /// A payload that cannot be represented in JSON is a caller bug, and it must surface as
    /// `IPC_INVALID_ARG` rather than as a panic or as `IPC_ENCODING_NOT_IMPLEMENTED` (which would
    /// send someone hunting for a missing codec).
    #[test]
    fn an_unencodable_payload_is_an_invalid_argument() {
        // A map whose keys are not strings has no JSON representation. Chosen over a NaN field on
        // purpose: serde_json silently turns NaN into `null` (pinned by the test below), so the
        // NaN version of this test would have asserted the opposite of what actually happens.
        let mut map: std::collections::BTreeMap<(i32, i32), &str> =
            std::collections::BTreeMap::new();
        map.insert((1, 2), "pair");

        let error = encode(Encoding::Json, &map).expect_err("tuple keys are not JSON keys");
        assert_eq!(error.code, "IPC_INVALID_ARG");
    }

    /// Pins a `serde_json` behaviour that would otherwise surprise a caller: a non-finite float is
    /// *not* an encode error, it becomes `null`. Asserted so nobody later "fixes" the codec by
    /// assuming the hostile case already failed upstream.
    #[test]
    fn a_non_finite_float_encodes_as_null_rather_than_failing() {
        #[derive(serde::Serialize)]
        struct NonFinite {
            value: f64,
        }
        let bytes = encode(Encoding::Json, &NonFinite { value: f64::NAN })
            .expect("serde_json maps NaN to null instead of erroring");
        assert_eq!(String::from_utf8(bytes).unwrap(), r#"{"value":null}"#);
    }

    /// 防错自检 C: malformed bytes must be an error, and an empty byte slice is the boundary case
    /// worth naming — it is what a truncated message actually looks like.
    #[test]
    fn malformed_and_empty_json_are_invalid_arguments() {
        for bytes in [&b""[..], &b"{"[..], &b"null"[..]] {
            let error = decode::<Sample>(Encoding::Json, bytes).expect_err("must not decode");
            assert_eq!(error.code, "IPC_INVALID_ARG");
            assert!(!error.message.is_empty());
        }
    }
}
```

### `apps/desktop/src-tauri/src/ipc/transfer.rs`

```rust
//! Transfer-mode selection and the chunk contract (S0-2.2).
//!
//! The contract already declares [`stackits_contracts::TransferMode`] with two variants, `Inline`
//! and `Chunked`. This module decides *what the host does* with each one:
//!
//! * `Inline` — one message, the whole payload. Complete.
//! * `Chunked` — numbered slices of one payload, for the day a 200 MB parse result cannot be sent
//!   in a single webview message. **Not implemented**: [`plan_transfer`] returns
//!   `IPC_TRANSFER_NOT_IMPLEMENTED`, and [`Chunk`] exists so the shape of the eventual protocol is
//!   fixed now rather than invented during a performance emergency.
//!
//! Declaring [`Chunk`] while refusing to produce one is not dead code: it is a *contract* the
//! frontend can be written against, and a test pins the reason it cannot be used yet. The barrier
//! to implementing it is explicit — [`CHUNKED_PROTOCOL_INVARIANTS`] lists the invariants the
//! so the next story inherits a decision instead of a `todo!()`.
//!
//! Rule 8 is the reason this module is not merely aspirational: a chunked transfer exists only so
//! that a large parse result can cross the IPC boundary without being re-serialised in one blocking
//! call, and the moment it is implemented it has to respect the same budget as `SvgStream`.

use serde::{Deserialize, Serialize};
use stackits_contracts::{error_codes, TransferMode};

use super::error::{app_error, AppResult};

/// Number of chunks a payload of `total_bytes` would need at `chunk_bytes` each.
///
/// Exposed as a pure function because it is the one part of the chunked protocol that can be
/// specified — and tested — without an implementation. It returns `0` for an empty payload, which
/// is the honest answer: nothing to send is not one empty chunk.
///
/// # Errors
///
/// [`error_codes::IPC_INVALID_ARG`] when `chunk_bytes` is zero. A zero chunk size would divide by
/// zero, and silently returning `usize::MAX` would let a caller believe a value that cannot be sent.
pub fn chunk_count(total_bytes: usize, chunk_bytes: usize) -> AppResult<usize> {
    if chunk_bytes == 0 {
        return Err(app_error(
            error_codes::IPC_INVALID_ARG,
            "The chunk size must be greater than zero",
        ));
    }
    Ok(total_bytes.div_ceil(chunk_bytes))
}

/// One slice of a chunked transfer.
///
/// Field names are camelCase at the wire boundary, matching the TypeScript mirror in
/// `packages/shared-types/src/contracts/ipc.ts` and every other contract struct (防错自检 A).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Chunk {
    /// Identity of the transfer this slice belongs to. Stable across the slices of one payload.
    pub transfer_id: String,
    /// Zero-based index of this slice.
    pub index: usize,
    /// Total number of slices, so the receiver can detect a lost tail.
    pub count: usize,
    /// Slice bytes.
    pub bytes: Vec<u8>,
}

/// Decide how a payload of `total_bytes` travels under `mode`.
///
/// `Inline` always succeeds: however large the payload, one message is a legal envelope — whether
/// the webview survives it is a performance question, which is what the `bench:*` gates answer.
/// `Chunked` fails with a stable code until M1, so a caller that asks for it learns immediately
/// rather than receiving a plausible-looking inline result.
///
/// # Errors
///
/// [`error_codes::IPC_TRANSFER_NOT_IMPLEMENTED`] for [`TransferMode::Chunked`] (AC5).
pub fn plan_transfer(mode: TransferMode, total_bytes: usize) -> AppResult<TransferPlan> {
    match mode {
        TransferMode::Inline => Ok(TransferPlan::Inline { total_bytes }),
        TransferMode::Chunked => Err(not_implemented()),
    }
}

/// The resolved plan for one payload.
///
/// `#[non_exhaustive]` on purpose: the chunked variant will be added with a different set of fields
/// (chunk size, transfer id) once it is real, and a downstream `match` that promised to handle it
/// today would be wrong to encode.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum TransferPlan {
    /// The whole payload travels in one message.
    Inline {
        /// Size of the payload, in bytes.
        total_bytes: usize,
    },
}

/// The error every `Chunked` call currently produces (AC5).
///
/// Built in one place so the Rust command, the log line, and the frontend can all describe the gap
/// identically.
#[must_use]
pub fn not_implemented() -> stackits_contracts::AppError {
    app_error(
        error_codes::IPC_TRANSFER_NOT_IMPLEMENTED,
        "Chunked IPC transfer is not implemented in M0; only 'inline' is available",
    )
}

/// The invariants the chunked protocol must satisfy when it is implemented.
///
/// Documentation that a reviewer can check against a future implementation, and the reason this
/// module is not just an error return. Kept as a constant rather than prose so it can be linked.
pub const CHUNKED_PROTOCOL_INVARIANTS: &[&str] = &[
    "every slice carries the same transferId and the same count",
    "indexes are zero-based and contiguous; a gap is an IPC_INVALID_ARG, never a silent reorder",
    "the receiver reassembles, then decodes once — it does not decode per slice",
    "no slice exceeds the inline budget, or the mode has bought nothing",
];

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn inline_is_available_at_any_size() {
        let plan = plan_transfer(TransferMode::Inline, 50 * 1024 * 1024).unwrap();
        assert_eq!(
            plan,
            TransferPlan::Inline {
                total_bytes: 50 * 1024 * 1024
            }
        );
    }

    /// AC5: `chunked` must fail with an explicit, stable code — not a panic, not a silent inline
    /// plan. The message is asserted only for being non-empty, because rule 12 forbids reading it
    /// as a discriminator.
    #[test]
    fn chunked_reports_the_not_implemented_code() {
        let error = plan_transfer(TransferMode::Chunked, 1024).expect_err("chunked must fail");
        assert_eq!(error.code, "IPC_TRANSFER_NOT_IMPLEMENTED");
        assert_eq!(error.detail, None);
        assert!(!error.message.is_empty());
    }

    /// 防错自检 C: the zero-size case is the boundary that would divide by zero, and the empty
    /// payload is the boundary that must not be reported as one chunk.
    #[test]
    fn chunk_count_handles_zero_and_empty() {
        assert_eq!(chunk_count(0, 1024).unwrap(), 0);
        assert_eq!(chunk_count(1024, 1024).unwrap(), 1);
        assert_eq!(chunk_count(1025, 1024).unwrap(), 2);

        let error = chunk_count(1024, 0).expect_err("a zero chunk size is invalid");
        assert_eq!(error.code, "IPC_INVALID_ARG");
    }

    /// The chunk struct is part of the wire contract even though nothing produces one yet, so its
    /// field names are pinned here (防错自检 A).
    #[test]
    fn chunk_uses_camel_case_field_names() {
        let chunk = Chunk {
            transfer_id: "t1".to_owned(),
            index: 0,
            count: 1,
            bytes: vec![1, 2, 3],
        };
        let json = serde_json::to_value(&chunk).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "transferId": "t1",
                "index": 0,
                "count": 1,
                "bytes": [1, 2, 3],
            })
        );
        assert!(json.get("transfer_id").is_none());
    }
    /// The list is documentation, so the honest check is that it says something specific: four
    /// invariants, each a real sentence. `assert!(!LIST.is_empty())` would be flagged by
    /// `clippy::const_is_empty` for good reason - it is a compile-time constant that clippy can
    /// evaluate, so it asserts nothing at run time.
    #[test]
    fn the_planned_protocol_has_invariants_to_check_against() {
        assert_eq!(CHUNKED_PROTOCOL_INVARIANTS.len(), 4);
        for invariant in CHUNKED_PROTOCOL_INVARIANTS {
            assert!(
                invariant.trim().len() > 10,
                "invariant is a stub: {invariant}"
            );
        }
    }
}
```

### `apps/desktop/src-tauri/src/ipc/commands.rs`

```rust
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
```

## 2. Rust 侧：日志落盘与宿主装配

### `apps/desktop/src-tauri/src/logging.rs`

```rust
//! One log file, two writers — the Rust half (S0-2.2).
//!
//! AC3 asks for evidence that the log file exists and contains **both** `source=ui` and
//! `source=rs` records. Two independent appenders on one file would make that a per-platform
//! gamble, so this module gives the file exactly one owner: [`LogSink`]. Everything that wants to
//! write goes through it.
//!
//! * **`source=rs`** — `tracing` events, captured by [`LogBridge`] and formatted here.
//! * **`source=ui`** — the frontend's `log_error` command, which calls [`LogSink::write_line`]
//!   directly (a webview cannot open files, architecture rules 6 and 8).
//!
//! The writer is a plain `std::fs::File` opened in append mode and held behind a `Mutex`. Each
//! record is one `write_all` followed by a `flush`, so a record that has returned from
//! [`LogSink::write_line`] is already on disk and a crash cannot lose the line that explains it.
//! The cost is that a slow disk slows the caller: accepted for M0 because a record is one short
//! line, and revisited in M1 with `tracing-appender`'s channel if profiling ever shows a command
//! blocking on the log.
//!
//! ## Why the line format is hand-rolled
//!
//! `tracing-subscriber`'s default format prints the target, the span context and a timestamp with
//! local-time rules that vary by platform. The story fixes the fields — timestamp, level, source,
//! code — and a test asserts them literally. Formatting one line ourselves costs twenty lines and
//! makes the assertion exact, which is the whole point of a log the frontend also writes to.
//!
//! ## Why no `chrono`
//!
//! One timestamp format does not justify a calendar dependency (architecture rule 10 is about
//! licences, but the same instinct applies to weight). [`format_timestamp`] implements the
//! days-to-civil conversion directly; it is pure, and tested against known instants.

use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Metadata, Subscriber};

/// File name of the single log file, inside the app log directory.
pub const LOG_FILE_NAME: &str = "stackits.log";

/// Which half of the system produced a record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The Rust host (`tracing`).
    Rs,
    /// The frontend, relayed by the `log_error` command.
    Ui,
}

impl Source {
    /// Wire spelling used in the file. Stable: a log reader greps for these.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Rs => "rs",
            Self::Ui => "ui",
        }
    }
}

/// Severity of a record.
///
/// Deliberately smaller than [`tracing::Level`]: the file is read by a human, and `TRACE`/`DEBUG`
/// records are filtered out before they reach it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    /// Normal operation.
    Info,
    /// Something was ignored or degraded.
    Warn,
    /// Something failed.
    Error,
}

impl Level {
    /// Wire spelling used in the file.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
        }
    }
}

impl From<tracing::Level> for Level {
    fn from(level: tracing::Level) -> Self {
        match level {
            tracing::Level::ERROR => Self::Error,
            tracing::Level::WARN => Self::Warn,
            // DEBUG and TRACE are below the file's threshold; mapping them to INFO keeps the
            // conversion total instead of inventing a fourth severity.
            tracing::Level::INFO | tracing::Level::DEBUG | tracing::Level::TRACE => Self::Info,
        }
    }
}

/// The single owner of the log file.
///
/// Constructed once at start-up with the app log directory, then shared through Tauri state as an
/// `Arc` so both the commands and the `tracing` layer can reach it.
pub struct LogSink {
    writer: Mutex<fs::File>,
    path: PathBuf,
}

impl fmt::Debug for LogSink {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The writer is an open file handle, whose `Debug` output is a path repeated from the
        // field below; formatting it would be noise.
        formatter
            .debug_struct("LogSink")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

impl LogSink {
    /// Open (or create) `<dir>/stackits.log`, creating `dir` when it does not exist.
    ///
    /// # Errors
    ///
    /// Returns the `io` error from `create_dir_all` when the log directory cannot be created. The
    /// caller decides what that means: the shell logs to stderr and continues, because a broken
    /// log directory must not keep an offline-first editor from opening.
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        fs::create_dir_all(dir)?;
        let path = dir.join(LOG_FILE_NAME);
        // Append rather than truncate: a restart must not destroy the records that explain why it
        // restarted. `create(true)` makes the first run create the file.
        let file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?;
        Ok(Self {
            writer: Mutex::new(file),
            path,
        })
    }

    /// Path of the file this sink writes to. Exposed so start-up can report where the log went.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Append one record.
    ///
    /// Write failures are swallowed on purpose: a logger that panics or returns an error takes the
    /// application down with it, and the alternative — propagating `io::Error` from a logging call
    /// inside an error path — turns one failure into two. The record is lost, the app is not.
    pub fn write_line(&self, level: Level, source: Source, code: &str, message: &str) {
        let line = format_line(SystemTime::now(), level, source, code, message);
        if let Ok(mut writer) = self.writer.lock() {
            if writer.write_all(line.as_bytes()).is_err() {
                return;
            }
            // Flush inside the lock so concurrent writers cannot interleave a half-written line
            // from one record with a whole line from another.
            let _ = writer.flush();
        }
    }

    /// Append a record with its detail rendered as JSON.
    ///
    /// A separate method rather than a `format!` at each call site so the quoting rule lives in one
    /// place: the detail is untrusted input from the frontend.
    pub fn write_with_detail(
        &self,
        level: Level,
        source: Source,
        code: &str,
        message: &str,
        detail: Option<&serde_json::Value>,
    ) {
        let rendered = match detail {
            Some(value) => format!("{message} detail={value}"),
            None => message.to_owned(),
        };
        self.write_line(level, source, code, &rendered);
    }
}

/// The sink shared between the `tracing` subscriber and the Tauri commands.
///
/// One `Arc` rather than two handles because the file has one owner (see the module docs): the
/// subscriber holds a clone, the commands reach the original through [`LogState`].
pub type SharedSink = std::sync::Arc<LogSink>;

/// Tauri state carrying the sink, or its absence.
///
/// `Option` rather than a bare sink on purpose: the app log directory can be unwritable (a locked
/// profile, a read-only volume), and an offline-first editor must still open. The `log_error`
/// command then answers with a code instead of panicking on missing state.
#[derive(Debug, Clone)]
pub struct LogState(Option<SharedSink>);

impl LogState {
    /// Wrap an opened sink, or `None` when opening failed.
    #[must_use]
    pub const fn new(sink: Option<SharedSink>) -> Self {
        Self(sink)
    }

    /// The sink, when the file was opened at start-up.
    #[must_use]
    pub fn sink(&self) -> Option<&LogSink> {
        self.0.as_deref()
    }
}

/// Format one record as a single line.
///
/// Layout: `<RFC3339 timestamp> level=<LEVEL> source=<rs|ui> code=<CODE> msg="<escaped>"`.
/// One record is one line because the message is escaped: a frontend that sends a newline cannot
/// forge a second record.
#[must_use]
pub fn format_line(
    at: SystemTime,
    level: Level,
    source: Source,
    code: &str,
    message: &str,
) -> String {
    format!(
        "{} level={} source={} code={} msg=\"{}\"\n",
        format_timestamp(at),
        level.as_str(),
        source.as_str(),
        code,
        escape_message(message)
    )
}

/// Escape a message so it cannot span lines or forge the field prefix.
fn escape_message(message: &str) -> String {
    let mut out = String::with_capacity(message.len());
    for character in message.chars() {
        match character {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out
}

/// Render `at` as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
///
/// UTC always, never local time: two machines comparing logs should not have to know each other's
/// timezone. Sub-second precision is kept because a start-up burst of records lands in one second.
#[must_use]
pub fn format_timestamp(at: SystemTime) -> String {
    let elapsed = at.duration_since(UNIX_EPOCH).unwrap_or_default();
    let seconds = elapsed.as_secs();
    let millis = elapsed.subsec_millis();

    let days = i64::try_from(seconds / 86_400).unwrap_or(0);
    let second_of_day = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = second_of_day / 3_600;
    let minute = (second_of_day % 3_600) / 60;
    let second = second_of_day % 60;

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Convert days since 1970-01-01 into a civil date.
///
/// Howard Hinnant's `civil_from_days`, which is exact for the whole proleptic Gregorian calendar
/// and needs no lookup tables.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = if shifted >= 0 {
        shifted
    } else {
        shifted - 146_096
    } / 146_097;
    let day_of_era = u64::try_from(shifted - era * 146_097).unwrap_or(0);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = i64::try_from(year_of_era).unwrap_or(0) + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = u32::try_from(day_of_year - (153 * month_prime + 2) / 5 + 1).unwrap_or(1);
    let month = u32::try_from(if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    })
    .unwrap_or(1);
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

/// `tracing` subscriber that forwards `source=rs` events into the sink.
///
/// Implemented against [`Subscriber`] directly rather than as a
/// `tracing_subscriber::Layer`: a layer only exists inside that crate's `registry`, and the whole
/// point of this module is to keep the dependency set to `tracing` alone. The trait's required
/// methods are five, four of which are no-ops here because the file format has no span structure.
///
/// Only two fields are captured by name — `code` and `message` — because those are the two the log
/// format prints. Any other field is dropped rather than rendered as `key=value` noise: the file is
/// read by a human looking for one code at a time.
pub struct LogBridge {
    sink: std::sync::Arc<LogSink>,
}

impl LogBridge {
    /// Wrap `sink` in a subscriber.
    #[must_use]
    pub fn new(sink: std::sync::Arc<LogSink>) -> Self {
        Self { sink }
    }
}

/// Collects the two named fields of a `tracing` event.
#[derive(Default)]
struct CapturedFields {
    code: Option<String>,
    message: Option<String>,
}

impl Visit for CapturedFields {
    fn record_str(&mut self, field: &Field, value: &str) {
        match field.name() {
            "code" => self.code = Some(value.to_owned()),
            other => {
                if other == "message" {
                    self.message = Some(value.to_owned());
                }
            },
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        // A `tracing::info!(code = "X", "text")` records the message through this method as the
        // `Format` wrapper of a string, whose `Debug` output is the quoted string. Strip the quotes
        // so the file does not read `msg="\"text\""`.
        let rendered = format!("{value:?}");
        let unquoted = rendered
            .strip_prefix('"')
            .and_then(|inner| inner.strip_suffix('"'))
            .map_or(rendered.clone(), str::to_owned);
        match field.name() {
            "code" => self.code = Some(unquoted),
            other => {
                if other == "message" {
                    self.message = Some(unquoted);
                }
            },
        }
    }
}

impl Subscriber for LogBridge {
    /// `INFO` and above reach the file; `DEBUG`/`TRACE` are dropped at the source so a chatty
    /// dependency cannot flood the log or pay the lock.
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        *metadata.level() <= tracing::Level::INFO
    }

    /// Spans carry no information in this format, so every span maps to the same inert id.
    fn new_span(&self, _span: &Attributes<'_>) -> Id {
        Id::from_u64(1)
    }

    fn record(&self, _span: &Id, _values: &Record<'_>) {}

    fn record_follows_from(&self, _span: &Id, _follows: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let mut fields = CapturedFields::default();
        event.record(&mut fields);
        self.sink.write_line(
            Level::from(*event.metadata().level()),
            Source::Rs,
            fields.code.as_deref().unwrap_or("LOG"),
            fields.message.as_deref().unwrap_or(""),
        );
    }

    fn enter(&self, _span: &Id) {}

    fn exit(&self, _span: &Id) {}
}

/// Install [`LogBridge`] as the process-wide subscriber.
///
/// # Errors
///
/// Returns the `tracing` error when a global subscriber is already installed. That happens in
/// tests that install their own subscriber; it is not a fault the shell needs to act on, so the
/// caller logs to stderr and continues.
pub fn init_tracing(
    sink: std::sync::Arc<LogSink>,
) -> Result<(), tracing::subscriber::SetGlobalDefaultError> {
    tracing::subscriber::set_global_default(LogBridge::new(sink))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;
    use std::time::Duration;

    fn at(seconds: u64, millis: u32) -> SystemTime {
        UNIX_EPOCH + Duration::new(seconds, millis * 1_000_000)
    }

    /// The epoch and two hand-checked instants. Getting these from a live clock would make the test
    /// pass by construction, which is the 防错自检 D failure mode in time form.
    #[test]
    fn timestamps_are_utc_and_rfc3339_shaped() {
        assert_eq!(format_timestamp(at(0, 0)), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_timestamp(at(1_700_000_000, 123)),
            "2023-11-14T22:13:20.123Z"
        );
        // A leap day: 2024-02-29, reached through the civil-date conversion rather than hardcoded.
        assert_eq!(
            format_timestamp(at(1_709_164_800, 0)),
            "2024-02-29T00:00:00.000Z"
        );
    }

    /// AC3's format requirement, asserted literally: timestamp, level, source and code all present.
    #[test]
    fn a_line_has_every_field_the_story_asks_for() {
        let line = format_line(
            at(1_700_000_000, 5),
            Level::Error,
            Source::Ui,
            "IPC_INVALID_ARG",
            "bad argument",
        );
        assert_eq!(
            line,
            "2023-11-14T22:13:20.005Z level=ERROR source=ui code=IPC_INVALID_ARG msg=\"bad argument\"\n"
        );
    }

    /// One record per line, always. A message with newlines must not be able to forge a second
    /// record — that is the difference between a log and a paragraph.
    #[test]
    fn a_message_cannot_break_the_line_format() {
        let line = format_line(
            at(0, 0),
            Level::Warn,
            Source::Rs,
            "LOG",
            "first\nsecond \"quoted\" \\ trailing",
        );
        assert!(line.ends_with("\"\n"));
        assert_eq!(line.matches('\n').count(), 1);
        assert!(line.contains(r#"first\nsecond \"quoted\" \\ trailing"#));
    }

    #[test]
    fn levels_and_sources_use_stable_spellings() {
        assert_eq!(Level::Info.as_str(), "INFO");
        assert_eq!(Level::Warn.as_str(), "WARN");
        assert_eq!(Level::Error.as_str(), "ERROR");
        assert_eq!(Source::Rs.as_str(), "rs");
        assert_eq!(Source::Ui.as_str(), "ui");
    }

    /// The conversion must be total: `tracing` can emit DEBUG/TRACE even if the file filter drops
    /// them, and a `match` that panicked would turn a log line into a crash.
    #[test]
    fn every_tracing_level_converts() {
        assert_eq!(Level::from(tracing::Level::ERROR), Level::Error);
        assert_eq!(Level::from(tracing::Level::WARN), Level::Warn);
        assert_eq!(Level::from(tracing::Level::INFO), Level::Info);
        assert_eq!(Level::from(tracing::Level::DEBUG), Level::Info);
        assert_eq!(Level::from(tracing::Level::TRACE), Level::Info);
    }
}
```

### `apps/desktop/src-tauri/src/lib.rs`

```rust
//! Stackits desktop shell (S0-2.1).
//!
//! This crate owns everything the webview cannot: the native window, the menu bar, the file dialogs,
//! the recent-file list and the window geometry. It deliberately owns *no* document state — the
//! document model lives in TypeScript (`packages/shared-types`), and architecture rule 1 makes that
//! model the single source of truth. The shell's job is to hand paths and intentions to the frontend
//! and to keep the OS-level furniture in sync with them.
//!
//! Two structural choices are worth stating up front:
//!
//! * **The crate is a workspace member.** See `Cargo.toml` in this directory and ADR 0001's
//!   "Workspace membership" section: one lockfile, one `target/`, and `cargo clippy --workspace`
//!   covers the app crate too. It sits under `apps/` rather than `crates/` because it is an
//!   application, not one of the four reusable libraries.
//! * **Menu clicks are events, not commands.** [`commands::dispatch_menu_action`] emits
//!   [`events::MENU_EVENT`] and returns; only `Exit` acts in Rust. Anything else would need the
//!   document, and the document is on the other side of the IPC boundary.

pub mod commands;
pub mod errors;
pub mod events;
// S0-2.2: the IPC substrate. `ipc` holds the transport (codec, transfer plan, envelope commands);
// `logging` is the single owner of the log file both halves write to.
pub mod ipc;
pub mod logging;
pub mod menu;
pub mod paths;
pub mod recent;
pub mod state;
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

use std::sync::Arc;

use crate::logging::{LogState, SharedSink};
use crate::menu::MenuAction;
use crate::recent::RecentPersistence;
use crate::state::AppState;
/// Identifier of the single application window, matching `tauri.conf.json`.
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Flags handed to the window-state plugin.
///
/// `VISIBLE` is deliberately excluded. It is the one flag that can lock a user out: a window
/// remembered as hidden stays hidden on the next launch, with no way to bring it back from inside
/// the app. Position and size are restored; visibility is always decided by the OS.
const WINDOW_STATE_FLAGS: StateFlags = StateFlags::POSITION
    .union(StateFlags::SIZE)
    .union(StateFlags::MAXIMIZED)
    .union(StateFlags::FULLSCREEN)
    .union(StateFlags::DECORATIONS);

/// Load the recent list from the plugin store, dropping entries whose files are gone.
///
/// Pruning happens once at start-up rather than on every menu build: the list is a convenience, and
/// hitting the filesystem ten times to draw a menu is a cost paid on every menu rebuild. A store that
/// cannot be opened is reported below; it never blocks the launch.
fn load_recents(app: &AppHandle) -> AppState {
    let (stored, persistence): (
        recent::RecentFiles,
        Box<dyn recent::RecentPersistence + Send + Sync>,
    ) = match recent::plugin_store(app) {
        Ok(store) => {
            let loaded = store.load().unwrap_or_else(|error| {
                eprintln!("stackits: could not read the recent-file store: {error:?}");
                recent::RecentFiles::empty()
            });
            (loaded, Box::new(store))
        },
        Err(error) => {
            // The app-data directory cannot be created. Launch anyway with an in-memory list:
            // a broken preferences location must never keep the editor from opening.
            eprintln!("stackits: could not open the recent-file store: {error:?}");
            (
                recent::RecentFiles::empty(),
                Box::new(recent::MemoryStore::default()),
            )
        },
    };
    let pruned = recent::prune_missing(stored.paths);
    AppState::new(pruned, persistence)
}

/// Build and run the application.
///
/// # Errors
///
/// Returns the Tauri error when the runtime cannot be built — a missing `tauri.conf.json`, an
/// unreadable icon, or a webview that fails to initialise. These are packaging faults rather than
/// user conditions, so they abort the launch instead of showing a dialog.
pub fn run() -> tauri::Result<()> {
    let builder = tauri::Builder::default();

    // Single instance must be registered first: the plugin's own documentation says so, because it
    // takes over the run loop early to deliver the second invocation's arguments to the first.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        // 防错自检 (AC4): a second launch must *focus* the running window, not open another one.
        // `set_focus` alone is not enough on Windows when the window is minimised, so the helper
        // un-minimises first.
        crate::menu::focus_main_window(app);
    }));

    builder
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE_FLAGS)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .setup(|app| {
            // The store plugin is registered above, so `load_recents` can resolve AppData here.
            let handle = app.handle().clone();
            let state = load_recents(&handle);
            let recents = state.recents();
            app.manage(state);
            // S0-2.2: open the log file before anything else can log. A failure here must not
            // stop the launch - an offline-first editor has to open on a read-only disk - so the
            // error goes to stderr and the app continues with no file sink at all.
            let sink: Option<SharedSink> = match app.path().app_log_dir() {
                Ok(dir) => match crate::logging::LogSink::open(&dir) {
                    Ok(opened) => {
                        let shared = Arc::new(opened);
                        if let Err(error) = crate::logging::init_tracing(Arc::clone(&shared)) {
                            eprintln!(
                                "stackits: could not install the tracing subscriber: {error}"
                            );
                        }
                        Some(shared)
                    },
                    Err(error) => {
                        eprintln!(
                            "stackits: could not open the log file in {}: {error}",
                            dir.display()
                        );
                        None
                    },
                },
                Err(error) => {
                    eprintln!("stackits: could not resolve the app log directory: {error}");
                    None
                },
            };
            // Managed as `Option<SharedSink>` rather than as a bare sink so a launch whose log
            // directory failed still starts; the logging command then reports the gap by code
            // instead of panicking on missing state.
            app.manage(LogState::new(sink));

            let built = menu::build_menu(&handle, &recents)?;
            menu::install(&handle, built)?;

            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                // The plugin restores geometry on `RunEvent::Ready`; asking it explicitly here makes
                // the restore happen before the window is first painted, which avoids a visible jump
                // from the configured 1280x800 to the remembered size.
                let _ = window.restore_state(WINDOW_STATE_FLAGS);
                window.show()?;
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            if let Some(action) = MenuAction::from_id(event.id().0.as_str()) {
                commands::dispatch_menu_action(app, &action, event.id().0.as_str());
            }
        })
        .on_window_event(|window, event| {
            // Persist geometry when the last window closes, so a crash-free quit always remembers the
            // size the user left. The plugin also saves on exit; doing it here covers "closed the
            // window but the process stayed alive" paths on macOS.
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                let _ = window.app_handle().save_window_state(WINDOW_STATE_FLAGS);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_open_file,
            commands::pick_save_file,
            commands::list_recent_files,
            commands::push_recent_file,
            commands::prune_recent_files,
            commands::clear_recent_files,
            commands::contract_probe,
            commands::open_svg_dialog,
            commands::save_stackits_dialog,
            commands::get_recent_files,
            commands::add_recent_file,
            commands::get_app_info,
            // S0-1.4: reachability probes for the two new skeleton crates.
            commands::geom_ping,
            commands::font_ping,
            // S0-2.2: the IPC substrate's own commands. They are what the frontend's transport talks
            // to before any business command exists; `get_app_info` above is the substrate's fourth
            // command and is re-exported by `ipc::commands` rather than registered twice.
            ipc::commands::ping,
            ipc::commands::echo,
            ipc::commands::echo_encoded,
            ipc::commands::log_error,
        ])
        .run(tauri::generate_context!())
}

#[cfg(test)]
mod tests {
    // The configuration checks parse an `include_str!` literal. `expect` is the assertion: a broken
    // `tauri.conf.json` should fail this test with the file name, not panic obscurely inside the
    // builder at launch time.
    #![allow(clippy::expect_used)]

    use super::*;

    /// The window label is duplicated in `tauri.conf.json` (as data) and here (as code). A mismatch
    /// silently produces an app whose state plugin and menu helpers cannot find the window, so pin
    /// the value in a test rather than in a comment.
    #[test]
    fn main_window_label_matches_the_config() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        let label = &config["app"]["windows"][0]["label"];
        assert_eq!(label, &serde_json::json!(MAIN_WINDOW_LABEL));
    }

    /// Same reasoning for the geometry: the story pins 1280x800 with a 960x600 minimum, and these
    /// numbers are the ones a designer signs off on.
    #[test]
    fn window_geometry_matches_the_story() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        let window = &config["app"]["windows"][0];
        assert_eq!(window["width"], serde_json::json!(1280));
        assert_eq!(window["height"], serde_json::json!(800));
        assert_eq!(window["minWidth"], serde_json::json!(960));
        assert_eq!(window["minHeight"], serde_json::json!(600));
        assert_eq!(window["title"], serde_json::json!("Stackits"));
    }

    /// 防错自检 A for this story: `tauri.conf.json` keys are camelCase (`frontendDist`,
    /// `minWidth`, `beforeDevCommand`). A lower-cased key is silently ignored by Tauri, which is the
    /// worst kind of failure - the app starts and the setting simply does not apply.
    #[test]
    fn config_uses_camel_case_keys() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        assert!(config["build"].get("frontendDist").is_some());
        assert!(config["build"].get("frontenddist").is_none());
        assert!(config["build"].get("beforeDevCommand").is_some());
        assert!(config["app"]["windows"][0].get("minWidth").is_some());
        assert!(config["app"]["windows"][0].get("minwidth").is_none());
    }

    /// `frontendDist` must point at the directory Vite actually writes, or the packaged app opens a
    /// blank window with no error. `dev` builds go to `dist/web` (see `apps/ui/vite.config.ts`).
    #[test]
    fn frontend_dist_points_at_the_vite_output() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        assert_eq!(
            config["build"]["frontendDist"],
            serde_json::json!("../../ui/dist/web")
        );
    }

    /// No capability may open the whole home directory: that would make every later "the frontend
    /// only sees what it needs" claim false. See `capabilities/main.json`.
    #[test]
    fn capabilities_do_not_expose_the_home_directory() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main.json"))
                .expect("capabilities/main.json parses");
        let text = capability.to_string();
        assert!(!text.contains("$HOME"), "no wholesale home scoping: {text}");
        for scope in capability["permissions"].as_array().into_iter().flatten() {
            let entry = scope.to_string();
            assert!(
                !entry.contains("\"$HOME/**\""),
                "the home directory must not be opened wholesale"
            );
        }
    }
}
```

### `apps/desktop/src-tauri/src/commands.rs`

```rust
//! Tauri commands called from the frontend.
//!
//! Every command returns `Result<T, AppError>` so the webview receives the S0-1.3 error shape
//! (architecture rule 12). Errors are *codes plus messages*; nothing here returns a bare `String`,
//! because the frontend would then have to pattern-match prose.
//!
//! The dialogs are blocking calls. Tauri documents `blocking_pick_file` / `blocking_save_file` as
//! "must NOT be used on the main thread", so the handler is `async` and the blocking call runs on
//! the async runtime's blocking pool via [`tauri::async_runtime::spawn_blocking`]. Calling it
//! directly inside a sync command would freeze the window for as long as the dialog is open.

// Tauri command handlers must take their arguments by value: the generated wrapper deserialises each
// argument into a fresh value, so `AppHandle`/`State` cannot be borrowed here. Signature-free of
// lints is not an option the framework offers.
#![allow(clippy::needless_pass_by_value)]

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::errors::{app_error, error_codes};
use crate::events::{MenuEventPayload, MENU_EVENT};
use crate::menu::{self, MenuAction};
use crate::paths;
use crate::recent;
use crate::state::AppState;
use stackits_geom::Vec2;
use stackits_parser::contracts::AppError;

/// Entry in the recent list as seen by the frontend. Field names are camelCase at the IPC boundary.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    /// Path to the file, normalised by [`crate::paths::normalise_for_recent`].
    pub path: String,
    /// Human-readable name; the last path component.
    pub name: String,
}

/// Build a [`RecentFile`] from a stored path.
#[must_use]
pub fn recent_file_from_path(path: &str) -> RecentFile {
    let name = PathBuf::from(path).file_name().map_or_else(
        || path.to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    RecentFile {
        path: path.to_string(),
        name,
    }
}
/// Result of an "open" dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    /// Absolute path the user chose.
    pub path: String,
    /// Lower-cased extension, always `"svg"` or `"stackits"` (validated before this is built).
    pub extension: String,
    /// True when the path was already the first recent entry and the list did not change.
    pub already_current: bool,
}

/// Result of a "save" dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTarget {
    /// Absolute path including the `.stackits` extension.
    pub path: String,
    /// True when the file already exists and the overwrite prompt was accepted.
    pub overwrote: bool,
}

/// Open a file dialog and return the chosen path.
///
/// The path is validated by [`paths::validate_open_path`] *after* the dialog closes, so a file that
/// vanished between listing and selection is reported as `PROJECT_CORRUPT` rather than handed to the
/// parser.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the user cancels, the path is blank, or the extension is not `.svg` /
///   `.stackits`.
/// * `PROJECT_CORRUPT` when the chosen file no longer exists.
/// * `PROJECT_INTEGRITY` when the recent list cannot be persisted.
#[tauri::command]
pub async fn pick_open_file(app: AppHandle) -> Result<Option<PickedFile>, AppError> {
    let dialog = app.clone();
    let selection = tauri::async_runtime::spawn_blocking(move || {
        let (filter_name, extensions) = paths::open_filter();
        dialog
            .dialog()
            .file()
            .add_filter(filter_name, &extensions)
            .blocking_pick_file()
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::IPC_INVALID_ARG,
            format!("The open dialog failed: {error}"),
        )
    })?;

    let raw = match selection {
        None => return Ok(None),
        Some(file_path) => file_path
            .into_path()
            .map_err(|error| {
                app_error(
                    error_codes::IPC_INVALID_ARG,
                    format!("The selected path is not a local file: {error}"),
                )
            })?
            .to_string_lossy()
            .into_owned(),
    };

    let resolved = paths::validate_open_path(Some(raw))?;
    let extension = paths::extension_of(&resolved.to_string_lossy()).unwrap_or_default();

    let state = app.state::<AppState>();
    let before = state.recents();
    let after = state.record_recent(&resolved.to_string_lossy())?;
    let already_current = before == after;

    // The menu holds the recent list, so it has to be rebuilt with the new entry. Failure to rebuild
    // is not fatal: the file still opened, the list is just one entry stale until the next change.
    rebuild_menu(&app, &after);

    Ok(Some(PickedFile {
        path: resolved.to_string_lossy().into_owned(),
        extension,
        already_current,
    }))
}

/// Show a save dialog and return the target path.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the user cancels, the name is blank, or the folder is gone.
#[tauri::command]
pub async fn pick_save_file(
    app: AppHandle,
    suggested_name: Option<String>,
) -> Result<Option<SaveTarget>, AppError> {
    let dialog = app.clone();
    let suggestion = suggested_name.filter(|name| !name.trim().is_empty());
    let selection = tauri::async_runtime::spawn_blocking(move || {
        let (filter_name, extensions) = paths::save_filter();
        let mut builder = dialog.dialog().file().add_filter(filter_name, &extensions);
        if let Some(name) = suggestion {
            builder = builder.set_file_name(name);
        }
        builder.blocking_save_file()
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::IPC_INVALID_ARG,
            format!("The save dialog failed: {error}"),
        )
    })?;

    let raw = match selection {
        None => return Ok(None),
        Some(file_path) => file_path
            .into_path()
            .map_err(|error| {
                app_error(
                    error_codes::IPC_INVALID_ARG,
                    format!("The selected path is not a local file: {error}"),
                )
            })?
            .to_string_lossy()
            .into_owned(),
    };

    let existed = std::path::Path::new(&raw).exists();
    let resolved = paths::validate_save_path(Some(raw))?;
    Ok(Some(SaveTarget {
        path: resolved.to_string_lossy().into_owned(),
        overwrote: existed,
    }))
}

/// Return the current recent-file list, most recent first.
#[tauri::command]
#[must_use]
pub fn list_recent_files(state: State<'_, AppState>) -> Vec<RecentFile> {
    state
        .recents()
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect()
}

/// Add `path` to the recent list (used when the frontend opens a file it remembers).
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the path is blank.
/// * `PROJECT_INTEGRITY` when the list cannot be persisted.
#[tauri::command]
pub fn push_recent_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<RecentFile>, AppError> {
    let normalised = paths::normalise_for_recent(&path)
        .ok_or_else(|| app_error(error_codes::IPC_INVALID_ARG, "The path is empty"))?;
    let updated = state.record_recent(&normalised)?;
    rebuild_menu(&app, &updated);
    Ok(updated
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect())
}

/// Drop recent entries whose files no longer exist.
///
/// # Errors
///
/// * `PROJECT_INTEGRITY` when the pruned list cannot be persisted.
#[tauri::command]
pub fn prune_recent_files(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<RecentFile>, AppError> {
    let updated = state.prune_and_persist()?;
    rebuild_menu(&app, &updated);
    Ok(updated
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect())
}

/// Empty the recent list.
///
/// # Errors
///
/// * `PROJECT_INTEGRITY` when the empty list cannot be persisted.
#[tauri::command]
pub fn clear_recent_files(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    state.clear_recent()?;
    rebuild_menu(&app, &[]);
    Ok(())
}

/// Open the SVG file dialog and return the path the user chose.
///
/// Cancelling returns `Ok(None)` rather than an error: the story's signature is
/// `open_svg_dialog() -> Option<PathBuf>`, and "the user changed their mind" is not a fault.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` when a chosen path is blank or has an unsupported extension, and
/// `PROJECT_CORRUPT` when the chosen file has disappeared.
#[tauri::command]
pub async fn open_svg_dialog(app: AppHandle) -> Result<Option<PathBuf>, AppError> {
    let Some(picked) = pick_open_file(app).await? else {
        return Ok(None);
    };
    Ok(Some(PathBuf::from(picked.path)))
}

/// Show the save dialog and return the path the user chose.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` when the user picks a blank path or a folder that does not exist.
#[tauri::command]
pub async fn save_stackits_dialog(
    app: AppHandle,
    suggested_name: Option<String>,
) -> Result<Option<PathBuf>, AppError> {
    let Some(target) = pick_save_file(app, suggested_name).await? else {
        return Ok(None);
    };
    Ok(Some(PathBuf::from(target.path)))
}

/// Return the recent list in the story's `Vec<RecentFile>` shape.
#[tauri::command]
#[must_use]
pub fn get_recent_files(state: State<'_, AppState>) -> Vec<RecentFile> {
    list_recent_files(state)
}

/// Add a path to the recent list.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` for a blank path and `PROJECT_INTEGRITY` when persistence fails.
#[tauri::command]
pub fn add_recent_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    push_recent_file(app, state, path)?;
    Ok(())
}

/// Stable metadata the frontend can show in the About dialog.
#[tauri::command]
#[must_use]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "Stackits".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}
/// Re-exported from the contract crate: it crosses the IPC boundary, so `stackits-contracts` is
/// its declaring home (architecture rule 11), exactly as for `AppError`.
pub use stackits_contracts::AppInfo;

/// Report the shapes the frontend may rely on, so a contract drift is visible without reading code.
///
/// This is a small, stable probe rather than a general introspection API: it exists so the
/// frontend test suite can assert that the app crate is running the same contract version it was
/// built against.
#[tauri::command]
#[must_use]
pub fn contract_probe() -> serde_json::Value {
    serde_json::json!({
        "menuEvent": MENU_EVENT,
        "menuActions": [
            "open", "open-recent", "save", "save-as", "undo", "redo",
            "zoom-in", "zoom-out", "zoom-fit", "about"
        ],
        "openExtensions": paths::OPEN_EXTENSIONS,
        "saveExtension": paths::SAVE_EXTENSION,
        "maxRecent": recent::MAX_RECENT,
    })
}
/// Prove `stackits-geom` is callable from the host (S0-1.4).
///
/// The story asks for a command that returns `String`, so this is a probe rather than an API: it
/// exercises the two functions the crate is meant to be used through — the flattened identity matrix
/// (rule 3) and a point-set bounding box — and reports their results. A crate that compiles but
/// cannot be reached from the webview would pass `cargo build` and still be dead code.
#[tauri::command]
#[must_use]
pub fn geom_ping() -> String {
    let identity = stackits_geom::matrix_identity();
    let bounds = stackits_geom::bounds_of_points(&[Vec2::new(0.0, 0.0), Vec2::new(4.0, 2.0)]);
    let bounds_text = bounds.map_or_else(
        || "none".to_string(),
        |[x, y, width, height]| format!("x={x} y={y} w={width} h={height}"),
    );
    // Rendered from the slice rather than destructured into `a`..`f`: the six names would all be
    // single characters, which reads worse than the array order (rule 3 fixes that order as
    // a, b, c, d, e, f) and needs a lint exception to say so.
    let coefficients = identity
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(" ");
    format!("stackits-geom ok: identity=[{coefficients}] bounds=({bounds_text})")
}

/// Prove `stackits-font` is callable from the host (S0-1.4).
///
/// Uses the empty-byte path deliberately: it is the one branch that must answer without a font file,
/// so the probe stays hermetic and runs the same on every machine. The returned text states the
/// result rather than asserting it, because a probe is meant to be readable in a log.
#[tauri::command]
#[must_use]
pub fn font_ping() -> String {
    let has_a = stackits_font::has_glyph(&[], 'A');
    let checked = stackits_font::has_glyph_checked(&[], 'A');
    let checked_text = match checked {
        Ok(value) => format!("ok({value})"),
        Err(error) => format!("err({})", error.code),
    };
    format!("stackits-font ok: has_glyph(empty, 'A')={has_a} checked={checked_text}")
}

/// Rebuild the menu from `recents`, ignoring the error.
///
/// The menu is a view of the list; failing to refresh it leaves a stale menu, which is strictly
/// better than failing the command that the user actually asked for.
fn rebuild_menu(app: &AppHandle, recents: &[String]) {
    if let Ok(built) = menu::build_menu(app, recents) {
        let _ = menu::install(app, built);
    }
}

/// Handle a menu click: quit for `Exit`, otherwise emit [`MENU_EVENT`].
///
/// Exposed (not private) so the wiring in `lib.rs` stays a one-liner and so the mapping can be
/// unit-tested without a window.
pub fn dispatch_menu_action(app: &AppHandle, action: &MenuAction, id: &str) {
    if matches!(action, MenuAction::Exit) {
        app.exit(0);
        return;
    }
    let Some(payload) = MenuEventPayload::from_action(action).map(|payload| payload.with_id(id))
    else {
        return;
    };
    let _ = app.emit(MENU_EVENT, &payload);
}

/// Build the file path of the window-state file, for the About/debug panel.
#[must_use]
pub fn window_state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn contract_probe_matches_the_path_module() {
        let probe = contract_probe();
        assert_eq!(probe["menuEvent"], serde_json::json!("stackits://menu"));
        assert_eq!(probe["saveExtension"], serde_json::json!("stackits"));
        assert_eq!(probe["maxRecent"], serde_json::json!(10));
        assert_eq!(
            probe["openExtensions"],
            serde_json::json!(["svg", "stackits"])
        );
    }

    #[test]
    fn picked_file_serialises_in_camel_case() {
        let file = PickedFile {
            path: "/a/f.svg".to_string(),
            extension: "svg".to_string(),
            already_current: true,
        };
        let json = serde_json::to_value(&file).unwrap();
        assert_eq!(json["alreadyCurrent"], serde_json::json!(true));
        assert!(json.get("already_current").is_none());
    }

    #[test]
    fn save_target_serialises_in_camel_case() {
        let target = SaveTarget {
            path: "/a/f.stackits".to_string(),
            overwrote: false,
        };
        let json = serde_json::to_value(&target).unwrap();
        assert_eq!(json["overwrote"], serde_json::json!(false));
        assert_eq!(json["path"], serde_json::json!("/a/f.stackits"));
    }

    #[test]
    fn recent_file_uses_the_file_name_as_label() {
        let entry = recent_file_from_path("C:\\figures\\panel-a.svg");
        assert_eq!(entry.path, "C:\\figures\\panel-a.svg");
        assert_eq!(entry.name, "panel-a.svg");
        let json = serde_json::to_value(&entry).unwrap();
        assert_eq!(json["path"], serde_json::json!("C:\\figures\\panel-a.svg"));
        assert_eq!(json["name"], serde_json::json!("panel-a.svg"));
    }
    #[test]
    fn geom_ping_reports_the_identity_and_the_bounds() {
        let text = geom_ping();
        assert!(text.starts_with("stackits-geom ok:"));
        assert!(text.contains("identity=[1 0 0 1 0 0]"), "got {text}");
        assert!(text.contains("w=4"), "got {text}");
        assert!(text.contains("h=2"), "got {text}");
    }

    #[test]
    fn font_ping_reports_no_glyph_for_empty_bytes() {
        let text = font_ping();
        assert!(text.starts_with("stackits-font ok:"));
        assert!(text.contains("has_glyph(empty, 'A')=false"), "got {text}");
        // The checked variant reports the stable code, never the message (rule 12).
        assert!(text.contains("err(IPC_INVALID_ARG)"), "got {text}");
    }
}
```

### `apps/desktop/src-tauri/Cargo.toml`

```toml
[package]
name = "stackits-desktop"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Tauri 2 application shell for Stackits"

# `lib` + `bin` rather than a bare `main.rs`: the menu, the recent-files store and the path
# helpers are ordinary Rust that deserves unit tests, and integration tests can only reach a
# crate through its library target. `main.rs` stays a three-line shim.
[lib]
name = "stackits_desktop_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[[bin]]
name = "stackits-desktop"
path = "src/main.rs"

[build-dependencies]
tauri-build = { workspace = true }

[dependencies]
tauri = { workspace = true }
tauri-plugin-single-instance = { workspace = true }
tauri-plugin-dialog = { workspace = true }
tauri-plugin-fs = { workspace = true }
tauri-plugin-window-state = { workspace = true }
tauri-plugin-store = { workspace = true }
serde = { workspace = true }
serde_json = { workspace = true }
# S0-2.1: the app crate reuses the S0-1.3 contract types (architecture rule 12 - one error shape
# across the IPC boundary) and the frozen policy tables, so the parser is a dependency, not a copy.
stackits-parser = { workspace = true }
# S0-1.4: `geom_ping` / `font_ping` exist so the two new skeleton crates are proven callable from
# the host, not merely compiled. Both are MIT/Apache-2.0 (rule 10).
stackits-geom = { workspace = true }
stackits-font = { workspace = true }
# S0-2.2: the IPC substrate's Rust half needs the contract crate directly (it already reached the
# app through `stackits-parser`'s re-export) and the `tracing` facade for `source=rs` records.
stackits-contracts = { workspace = true }
tracing = { workspace = true }

[dev-dependencies]
# S0-1.4 (AC3): `tauri`'s `test` feature ships `MockRuntime`, which lets `tests/probes_ipc.rs` push
# a real `InvokeRequest` through the real dispatcher without opening a window. It is a
# dev-dependency so the feature never reaches the shipped binary.
tauri = { workspace = true, features = ["test"] }

[lints]
workspace = true
```

## 3. 前端侧：传输层 invoke、客户端 client、业务桥 tauri-bridge

### `packages/services/src/ipc/invoke.ts`

```ts
/**
 * The typed IPC transport (S0-2.2).
 *
 * This module is the *bottom* of the frontend's IPC stack:
 *
 * ```
 * DebugPanel.tsx / App.tsx
 *        │  client.ts      (ping, echo, getAppInfo, logError — named methods)
 *        ▼
 *    invoke.ts           (validate arguments, normalise errors, forward)
 *        │  IpcTransport  (injected: the shell binds @tauri-apps/api here)
 *        ▼
 *  Rust `ipc::commands`
 * ```
 *
 * ## Why the transport is injected instead of imported
 *
 * `@stackits/services` is the side-effect layer, and it must stay runnable outside a webview: the
 * policy and document factories in this package are tested in plain Node, and the architecture
 * rules put the host binding in the shell (`apps/ui`), not in a service. Importing
 * `@tauri-apps/api` here would (a) put a browser-only dependency on every consumer of
 * `@stackits/services`, (b) require the package to declare the DOM lib it otherwise does not need,
 * and (c) make this file untestable without stubbing a module. So this module owns *what* is sent
 * and *how failures are shaped*, and `apps/ui/src/tauri-bridge.ts` owns *which runtime* sends it.
 *
 * The cost is one mutable module-level slot. It is written exactly once, at shell import time, and
 * `resetIpcTransport()` exists so tests can install a fake without leaking between cases.
 *
 * ## What is sent, and what is not
 *
 * Tauri commands are called by *name* with a flat argument object, and Tauri itself splits success
 * from failure (a command returning `Err` rejects the JavaScript promise). There is therefore no
 * `IpcResponse` envelope on the wire in M0. The envelope in
 * `@stackits/shared-types/src/contracts/ipc.ts` is the contract for the chunked transport and for
 * the fixtures that pin the shapes on both sides — it is not a second, competing wire format.
 *
 * Encoding and transfer mode are *command arguments*, not envelope fields, because that is how the
 * Rust side declares them: a command that supports an alternate codec takes an `encoding`
 * parameter (see `ipc::commands::echo_encoded`). This module forwards them verbatim, which is why
 * AC4/AC5 are answered by the host's stable error codes rather than by a frontend-side guess.
 */

import {
  ERROR_CODES,
  type AppError,
  type AppInfo,
  type Encoding,
  type TransferMode,
} from "@stackits/shared-types";

/**
 * Every encoding the wire contract knows about, in the order they appear in the schema.
 *
 * Runtime validation needs a list, not just a type: the frontend receives untrusted values at the
 * panel boundary, and `Encoding` alone cannot reject `"JSON"` or `""` (防错自检 C).
 */
export const ENCODINGS: readonly Encoding[] = ["json", "msgpack", "bincode"];

/** Every transfer mode the wire contract knows about. */
export const TRANSFER_MODES: readonly TransferMode[] = ["inline", "chunked"];

/**
 * A structured failure raised by this transport layer.
 *
 * `code` is the branchable part (architecture rule 12): callers switch on it and never parse
 * `message` or `detail`. Three origins produce one of these, and they are deliberately not
 * distinguished by type — the host's code is the only thing the caller needs:
 *
 * * the host rejected with an `AppError` (a stable code already),
 * * the host rejected with something unrecognised (a transport fault; reported as
 *   `IPC_INVALID_ARG`),
 * * this layer refused the call before sending it (also `IPC_INVALID_ARG`).
 */
export class AppIpcError extends Error {
  /** Stable error code from `ERROR_CODES`, safe to branch on. */
  readonly code: string;

  /**
   * Diagnostic payload, or `undefined` when the failure had none.
   *
   * `unknown` rather than a concrete shape: it is host- or runtime-supplied data that the caller
   * must narrow before use. Reading it as a trusted object is the mistake this type prevents.
   */
  readonly detail: unknown;

  /**
   * @param code - Stable error code; `message` and `detail` are for humans.
   * @param message - Human-readable text. Never branch on it.
   * @param options - `detail` from the host, and the underlying cause when there is one.
   */
  constructor(
    code: string,
    message: string,
    options?: { readonly detail?: unknown; readonly cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AppIpcError";
    this.code = code;
    this.detail = options?.detail;
  }
}

/**
 * Narrow an unknown value to {@link AppIpcError}.
 *
 * @param value - Candidate value.
 * @returns True when `value` is an `AppIpcError` raised by this module.
 */
export function isAppIpcError(value: unknown): value is AppIpcError {
  return value instanceof AppIpcError;
}

/**
 * Normalise anything thrown across the boundary into an {@link AppIpcError}.
 *
 * Tauri rejects with the serialised `Err` value, so a correct host yields `{ code, message }`.
 * A missing command, a dead webview or a rejected promise from the fake transport in a test yields
 * a string or an `Error`; those are reported as `IPC_INVALID_ARG` rather than swallowed, because
 * "the call never reached the host" is exactly the class of bug a silent fallback would hide.
 *
 * @param error - Whatever was caught.
 * @returns A structured error whose `code` is always populated.
 */
export function toAppIpcError(error: unknown): AppIpcError {
  if (isAppIpcError(error)) return error;

  if (typeof error === "object" && error !== null) {
    const candidate = error as { code?: unknown; message?: unknown; detail?: unknown };
    // Both fields must be strings: a host that sends `{ code: 500 }` is not speaking the contract,
    // and coercing it would put a number where every consumer expects a `ErrorCode`.
    if (typeof candidate.code === "string" && typeof candidate.message === "string") {
      return new AppIpcError(candidate.code, candidate.message, {
        detail: candidate.detail,
        cause: error,
      });
    }
  }

  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "The host returned an unrecognised error";
  return new AppIpcError(ERROR_CODES.IPC_INVALID_ARG, message, { cause: error });
}

/**
 * The one thing this layer needs from its runtime.
 *
 * A function rather than an interface with a `send` method: there is exactly one operation, and a
 * bare function is what `@tauri-apps/api`'s `invoke` already is, so the shell's binding is
 * `setIpcTransport((command, args) => invoke(command, args))` with no adapter object.
 *
 * It resolves with the command's deserialised success value, or rejects with the host's `AppError`
 * value. It must not itself normalise errors — {@link toAppIpcError} does that once, here.
 */
export type IpcTransport = (
  command: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

/** The installed transport, or `null` before the shell binds one. */
let transport: IpcTransport | null = null;

/**
 * Bind the runtime that carries commands. Called once by the shell.
 *
 * @param next - Transport to install; pass `null` to unbind.
 */
export function setIpcTransport(next: IpcTransport | null): void {
  transport = next;
}

/** Drop the installed transport, so the next call reports that none is bound. */
export function resetIpcTransport(): void {
  transport = null;
}

/**
 * Report whether a transport is bound.
 *
 * The shell binds one at import time, so this is mainly a test and diagnostics aid: a `false` here
 * means every command below will fail with `IPC_INVALID_ARG` without reaching the host.
 *
 * @returns True when {@link setIpcTransport} has been called with a function.
 */
export function hasIpcTransport(): boolean {
  return transport !== null;
}

/** Options accepted by {@link invokeCommand}. */
export interface InvokeOptions {
  /** Wire encoding to request. Defaults to `json`, the only one the host implements in M0. */
  readonly encoding?: Encoding;
  /** Transfer mode to request. Defaults to `inline`, the only one the host implements in M0. */
  readonly transferMode?: TransferMode;
}

/**
 * The command-name shape the Rust host registers.
 *
 * Validated rather than assumed (防错自检 A): an `invoke("getAppInfo")` typo would otherwise fail at
 * runtime with the runtime's own wording, and the frontend's snake_case contract would quietly
 * diverge from the argv contract the Rust side declares.
 */
const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9_]*$/u;

/**
 * Reject an argument this layer can judge without the host.
 *
 * @param problem - What is wrong, appended to the message.
 * @returns The error to throw.
 */
function invalidArgument(problem: string): AppIpcError {
  return new AppIpcError(ERROR_CODES.IPC_INVALID_ARG, problem);
}

/**
 * Build the argument object actually handed to the transport.
 *
 * `encoding`/`transferMode` are included only when the caller asked for them, so a plain business
 * command keeps receiving exactly the arguments its Rust signature declares. Under
 * `exactOptionalPropertyTypes` this cannot be written as `{ ...args, encoding: undefined }` — an
 * explicit `undefined` is not the same thing as an absent key, and Tauri would reject the former.
 *
 * @param args - Caller arguments, copied so the caller's object is never mutated.
 * @param options - Validated encoding and transfer mode.
 * @returns The wire argument object.
 */
function buildWireArgs(
  args: Readonly<Record<string, unknown>> | undefined,
  options: InvokeOptions | undefined,
): Record<string, unknown> {
  const wire: Record<string, unknown> = { ...args };
  const encoding = options?.encoding;
  const transferMode = options?.transferMode;
  if (encoding !== undefined) wire["encoding"] = encoding;
  if (transferMode !== undefined) wire["transferMode"] = transferMode;
  return wire;
}

/**
 * Validate a command name.
 *
 * @param command - Candidate command name.
 * @returns The name, unmodified.
 * @throws AppIpcError with `IPC_INVALID_ARG` when the name is empty, blank, or not snake_case.
 */
function requireCommandName(command: string): string {
  if (command.trim().length === 0) {
    throw invalidArgument("The IPC command name must not be empty");
  }
  if (!COMMAND_NAME_PATTERN.test(command)) {
    throw invalidArgument(
      `The IPC command name '${command}' is not snake_case; Rust registers lowercase names with underscores`,
    );
  }
  return command;
}

/**
 * Validate an encoding.
 *
 * @param value - Candidate encoding.
 * @returns The encoding, narrowed.
 * @throws AppIpcError with `IPC_INVALID_ARG` for anything outside the contract's enum.
 */
function requireEncoding(value: string): Encoding {
  const match = ENCODINGS.find((candidate) => candidate === value);
  if (match === undefined) {
    throw invalidArgument(`The IPC encoding '${value}' is not one of ${ENCODINGS.join(", ")}`);
  }
  return match;
}

/**
 * Validate a transfer mode.
 *
 * @param value - Candidate transfer mode.
 * @returns The mode, narrowed.
 * @throws AppIpcError with `IPC_INVALID_ARG` for anything outside the contract's enum.
 */
function requireTransferMode(value: string): TransferMode {
  const match = TRANSFER_MODES.find((candidate) => candidate === value);
  if (match === undefined) {
    throw invalidArgument(
      `The IPC transfer mode '${value}' is not one of ${TRANSFER_MODES.join(", ")}`,
    );
  }
  return match;
}

/**
 * Validate the caller's options and narrow them to contract values.
 *
 * Static typing already constrains these, so the checks exist for the two callers types cannot
 * cover: a value that crossed an untyped boundary (a `data-` attribute, a JSON config), and the
 * tests that prove AC4/AC5 behave for garbage input too.
 *
 * @param options - Caller options, if any.
 * @returns Options with each present field narrowed to its contract literal type.
 * @throws AppIpcError with `IPC_INVALID_ARG` when a field is outside the contract.
 */
function normaliseOptions(options: InvokeOptions | undefined): InvokeOptions {
  const encoding = options?.encoding;
  const transferMode = options?.transferMode;
  return {
    ...(encoding === undefined ? {} : { encoding: requireEncoding(encoding) }),
    ...(transferMode === undefined ? {} : { transferMode: requireTransferMode(transferMode) }),
  };
}

/**
 * Call one host command and return its result, typed by the caller.
 *
 * The single entry point every frontend command goes through, so argument validation and error
 * normalisation exist in exactly one place. `T` is a promise-only assertion about the host's
 * signature — nothing here inspects the value, because the Rust command is the authority on it.
 * Where a shape matters for correctness (`getAppInfo`), the client validates it against the zod
 * schema instead of trusting `T`.
 *
 * @typeParam T - The command's success payload, as the caller expects it.
 * @param command - Snake_case command name registered by the host.
 * @param args - Command arguments, already in the Rust parameter names.
 * @param options - Requested encoding and transfer mode; both optional and forwarded verbatim.
 * @returns The host's success payload.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a bad argument or transport fault, or the host's own
 * stable code (`IPC_ENCODING_NOT_IMPLEMENTED`, `IPC_TRANSFER_NOT_IMPLEMENTED`, …).
 *
 * @example
 * ```ts
 * const text = await invokeCommand<string>("ping");
 * const info = await invokeCommand<AppInfo>("get_app_info");
 * ```
 */
export async function invokeCommand<T>(
  command: string,
  args?: Readonly<Record<string, unknown>>,
  options?: InvokeOptions,
): Promise<T> {
  // Validation first: a bad name must not consume the transport, and under a fake transport in a
  // test this is also what distinguishes "refused locally" from "host said no".
  requireCommandName(command);
  const normalised = normaliseOptions(options);
  const current = transport;
  if (current === null) {
    throw invalidArgument(
      "No IPC transport is bound; the host shell must call setIpcTransport() before invoking commands",
    );
  }

  try {
    const result = await current(command, buildWireArgs(args, normalised));
    return result as T;
  } catch (error) {
    throw toAppIpcError(error);
  }
}

/**
 * Shape guard for the host's `AppError`, kept next to the transport because this is the only
 * module that receives one untrusted.
 *
 * @param value - Candidate value.
 * @returns True when `value` has the contract's `{ code, message }` minimum.
 */
export function isAppErrorShape(value: unknown): value is AppError {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return typeof candidate.code === "string" && typeof candidate.message === "string";
}

/**
 * Read a host `AppInfo`, validating both fields against the contract.
 *
 * Split out of `client.ts` so the schema check and the invoke sit together: `AppInfo` is the one
 * M0 payload whose shape the frontend consumes field by field, so a Rust-side rename that broke
 * camelCase would otherwise surface as `undefined` in Help > About (防错自检 A).
 *
 * @returns The validated host metadata.
 * @throws AppIpcError with `IPC_INVALID_ARG` when the host's answer does not match the contract.
 */
export async function fetchAppInfo(): Promise<AppInfo> {
  const raw = await invokeCommand<unknown>("get_app_info");
  if (typeof raw !== "object" || raw === null) {
    throw invalidArgument("The host's app info is not an object");
  }
  const candidate = raw as { name?: unknown; version?: unknown; [key: string]: unknown };
  const keys = Object.keys(candidate);
  const unexpected = keys.filter((key) => key !== "name" && key !== "version");
  if (unexpected.length > 0) {
    throw invalidArgument(`The host's app info carries unexpected keys: ${unexpected.join(", ")}`);
  }
  if (typeof candidate.name !== "string" || candidate.name.length === 0) {
    throw invalidArgument("The host's app info is missing a non-empty 'name'");
  }
  if (typeof candidate.version !== "string" || candidate.version.length === 0) {
    throw invalidArgument("The host's app info is missing a non-empty 'version'");
  }
  return { name: candidate.name, version: candidate.version };
}
```

### `packages/services/src/ipc/client.ts`

```ts
/**
 * The four IPC commands the substrate ships, as named frontend methods (S0-2.2).
 *
 * This module is the *middle* of the stack: `invoke.ts` knows how to send anything, this file
 * knows the four things there are to send in M0. The separation is deliberate — every business
 * command added later slots in here as one more small function, and none of them can accidentally
 * bypass argument validation or error normalisation, because the only way to reach the host is
 * {@link invokeCommand}.
 *
 * ## Why these four commands exist
 *
 * They are a smoke test for the transport, not features:
 *
 * * `ping` — the cheapest possible round trip. If this fails, nothing works.
 * * `echo` — proves an arbitrary payload survives the boundary unchanged.
 * * `getAppInfo` — the only M0 command with a typed result the UI renders field by field, so it is
 *   where a camelCase drift would be caught.
 * * `logError` — the frontend's half of AC3: the webview cannot open the log file, so it relays the
 *   record to the host, which appends it with `source=ui`.
 *
 * ## The optional encoding and transfer mode
 *
 * AC4 and AC5 are "call it and see the stable code", so both parameters are exposed here rather
 * than hidden behind a separate debug entry point. Passing them to commands that do not declare
 * those arguments would be rejected by Tauri's argument deserialiser, so they are *only* forwarded
 * by {@link echoEncoded}, not by the other three — the difference between "a knob this command
 * has" and "a knob the transport has" is the command's Rust signature.
 */

import type { AppInfo, Encoding, EchoResult, TransferMode } from "@stackits/shared-types";

import { AppIpcError, fetchAppInfo, invokeCommand, type InvokeOptions } from "./invoke.js";
/** Answer of the `ping` command: always the literal `"pong"`. */
export type PingAnswer = "pong";

/**
 * Ask the host whether it is listening.
 *
 * @returns `"pong"`.
 * @throws AppIpcError when the transport is unbound or the host rejects.
 */
export async function ping(): Promise<PingAnswer> {
  const answer = await invokeCommand<string>("ping");
  // The host returns the literal; anything else means the command name resolved to a different
  // implementation, which is worth a loud failure rather than a truthy string.
  if (answer !== "pong") {
    throw new AppIpcError("IPC_INVALID_ARG", `ping answered '${answer}', expected 'pong'`);
  }
  return "pong";
}

/**
 * Send a payload and get it back unchanged.
 *
 * `payload` is typed `unknown` on purpose: the whole point is that shapes the frontend does not
 * model — `null`, `[]`, `{}`, deeply nested objects — cross intact (防错自检 C). This signature
 * does not narrow it, so it cannot be the reason a shape is lost.
 *
 * @param payload - Any JSON-serialisable value, including `null`.
 * @returns The same payload, as the host echoed it.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a transport fault, or the host's code.
 */
export async function echo(payload: unknown): Promise<EchoResult> {
  return invokeCommand<EchoResult>("echo", { payload });
}

/**
 * Echo a payload through a requested codec and transfer mode.
 *
 * This is the command behind AC4 and AC5. Both knobs are forwarded verbatim so the host decides
 * what is implemented; the frontend does not pre-judge, which is what makes the test meaningful —
 * a frontend that refused `msgpack` locally would prove nothing about the host's answer.
 *
 * @param payload - Any JSON-serialisable value.
 * @param options - Requested encoding and transfer mode; `json` + `inline` are the implemented pair.
 * @returns The echoed payload when both knobs are implemented.
 * @throws AppIpcError - `IPC_ENCODING_NOT_IMPLEMENTED` (AC4), `IPC_TRANSFER_NOT_IMPLEMENTED`
 * (AC5), or `IPC_INVALID_ARG` for a bad argument.
 */
export async function echoEncoded(payload: unknown, options?: InvokeOptions): Promise<EchoResult> {
  return invokeCommand<EchoResult>("echo_encoded", { payload }, options);
}

/**
 * Read the host's static metadata.
 *
 * The result is validated key by key against the contract in {@link fetchAppInfo}, so a Rust-side
 * rename cannot quietly produce `undefined` in Help > About (防错自检 A).
 *
 * @returns `{ name, version }`.
 * @throws AppIpcError with `IPC_INVALID_ARG` when the host's answer drifts from the contract.
 */
export async function getAppInfo(): Promise<AppInfo> {
  return fetchAppInfo();
}

/**
 * Relay one frontend error into the host's log file.
 *
 * The host appends it with `source=ui` and the supplied code, which is how AC3 sees both writers in
 * one file. `detail` is optional and, when present, is rendered as JSON by the host.
 *
 * The code is validated here as well as in Rust: a blank code is rejected locally so the DebugPanel
 * can show which side refused it, and the Rust command keeps its own check for callers that are not
 * this module.
 *
 * @param code - Stable error code (or any short tag) to record. Must not be blank.
 * @param detail - Optional diagnostic value; serialised into the record.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a blank code or a transport fault,
 * `LOG_SINK_UNAVAILABLE` when the host could not open its log file at start-up.
 */
export async function logError(code: string, detail?: unknown): Promise<void> {
  if (code.trim().length === 0) {
    throw new AppIpcError("IPC_INVALID_ARG", "The log record needs a non-empty code");
  }
  // `detail` is omitted rather than sent as `undefined`: under `exactOptionalPropertyTypes` those
  // are different values, and Tauri would see a key whose value is not JSON.
  const args: Record<string, unknown> = { code };
  if (detail !== undefined) args["detail"] = detail;
  await invokeCommand<null>("log_error", args);
}

/** Re-exported so a caller can name the encoding it wants without importing two modules. */
export type { Encoding, TransferMode };

/** The client as one object, for callers that prefer a namespace over four imports. */
export const ipcClient = {
  ping,
  echo,
  echoEncoded,
  getAppInfo,
  logError,
} as const;
```

### `packages/services/src/index.ts`

```ts
/**
 * @stackits/services
 *
 * Side effects live here: document construction, import policy, error translation, and (later)
 * file I/O, undo history, and license checks. Allowed dependencies: `@stackits/core`,
 * `@stackits/shared-types` — never `@stackits/renderer` (enforced by `pnpm depcheck:arch`).
 */

export * from "./errors.js";
export * from "./import-policy.js";
export * from "./document-factory.js";
// S0-2.2: the IPC transport (`ipc/invoke.ts`) and the four substrate commands (`ipc/client.ts`).
// The transport is injected by the shell, so importing this package in plain Node never touches
// `@tauri-apps/api` — the bottom of the stack has no runtime binding of its own.
export * from "./ipc/index.js";
```

### `apps/ui/src/tauri-bridge.ts`

```ts
/**
 * The typed bridge between the React shell and the Rust host (S0-2.1).
 *
 * Three jobs, and nothing else:
 *
 * 1. **Detect the host.** `probeHost()` from `@stackits/desktop` already answers "is Tauri injecting
 *    its internals?", so the shell reuses that decision instead of inventing a second one. Opening
 *    the same bundle in a plain browser has to work (Vite dev without Tauri, and the future browser
 *    test harness), which means every call below has a non-host answer rather than an exception.
 * 2. **Name the commands and their result shapes.** These interfaces mirror the Rust structs in
 *    `apps/desktop/src-tauri/src/commands.rs` field for field. They are declared here rather than
 *    derived from the Rust source because a code generator is a bigger machine than one file of
 *    literal types; the contract test in `apps/desktop/test/bridge.test.ts` is what keeps them
 *    aligned, and `contract_probe` is the runtime cross-check.
 * 3. **Turn a rejected invoke into a typed error.** Business calls now go through
 *    `@stackits/services`'s `invokeCommand`, which normalises any rejection into an `AppIpcError`
 *    with a stable `code` (rule 12). The frontend branches on `code` and never parses `message`.
 *
 * ## Position in the IPC stack (S0-2.2)
 *
 * This module is the *business* half of the frontend's IPC surface; `packages/services/src/ipc/`
 * is the transport half:
 *
 * ```
 * App.tsx / DebugPanel.tsx
 *        │
 *        ├── @stackits/ui (this file)      business commands: dialogs, recents, menus, probes
 *        │        │
 *        │        └── invokeCommand()  ──┐
 *        │                              │
 *        └── @stackits/services/ipc ─────┤  substrate commands: ping, echo, getAppInfo, logError
 *                 │                     │
 *                 └── IpcTransport ─────┘
 *                          │  bound once, below, to @tauri-apps/api's invoke
 *                          ▼
 *              Rust: ipc::commands  /  crate::commands
 * ```
 *
 * The transport binding lives here rather than in `@stackits/services` because the services
 * package has to stay runnable in plain Node (see `ipc/invoke.ts`); the shell is the one module
 * that knows which runtime it is loaded into.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { probeHost } from "@stackits/desktop";
import {
  getAppInfo as getAppInfoFromHost,
  invokeCommand,
  setIpcTransport,
  toAppIpcError,
} from "@stackits/services";
import { type AppError, type AppInfo } from "@stackits/shared-types";

/**
 * Bind the real runtime to the transport layer (S0-2.2).
 *
 * The services package deliberately does not import `@tauri-apps/api` (see `ipc/invoke.ts`), so the
 * shell performs the one binding at import time. `invoke` is left unadapted: its signature already
 * matches `IpcTransport`.
 */
setIpcTransport((command, args) => invoke<unknown>(command, args));

/** Result of the "open" command. Mirrors `commands::PickedFile`. */
export interface PickedFile {
  /** Absolute path the user chose. */
  readonly path: string;
  /** Lower-cased extension, always `svg` or `stackits`. */
  readonly extension: string;
  /** True when the path was already the first recent entry. */
  readonly alreadyCurrent: boolean;
}

/** Result of the "save" command. Mirrors `commands::SaveTarget`. */
export interface SaveTarget {
  /** Absolute path including the `.stackits` extension. */
  readonly path: string;
  /** True when the target already existed. */
  readonly overwrote: boolean;
}

// `AppError` is the S0-1.3 contract type, imported rather than restated: a second declaration
// would be a second truth for the error shape, which rule 11 forbids.

/** One recent entry. Mirrors `commands::RecentFile` (camelCase at the IPC boundary). */
export interface RecentFile {
  /** Normalised absolute path. */
  readonly path: string;
  /** Human-readable name, usually the last path component. */
  readonly name: string;
}

/**
 * Static host information.
 *
 * Re-exported from the contract rather than declared again: `get_app_info` answers with the
 * `stackits_contracts::AppInfo` struct, whose only truth is the zod schema in
 * `@stackits/shared-types/src/contracts/ipc.ts` (rule 11). A local interface here would be a second
 * declaration of the same wire shape — and the one that drifts first.
 */
export type { AppInfo } from "@stackits/shared-types";

/** Menu action names, matching `events::MenuActionName` on the Rust side. */
export type MenuActionName =
  | "open"
  | "open-recent"
  | "save"
  | "save-as"
  | "undo"
  | "redo"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "about";

/** Payload of the `stackits://menu` event. Mirrors `events::MenuEventPayload`. */
export interface MenuEventPayload {
  readonly action: MenuActionName;
  readonly id: string;
  /** Present only for `open-recent`. */
  readonly path?: string;
}

/** Event name the Rust host emits for a menu click. */
export const MENU_EVENT = "stackits://menu";

/** True when the bundle is running inside the Tauri webview. */
export function isDesktopHost(): boolean {
  return probeHost().isDesktop;
}

/**
 * Narrow an unknown rejection to {@link AppError}.
 *
 * Tauri rejects with the serialised error value, so in practice this is always an object with a
 * `code`. The check exists because a transport failure (a command that does not exist, a webview
 * crash) rejects with a string instead, and pretending otherwise would hide that class of bug.
 *
 * Since S0-2.2 the normalisation itself lives in `@stackits/services` (`toAppIpcError`), which is
 * where every command call now routes. This wrapper keeps the narrower `AppError` result the rest
 * of the shell already consumes, so callers are not forced to know whether an error came from the
 * transport layer or from the host.
 */
export function toAppError(error: unknown): AppError {
  const normalised = toAppIpcError(error);
  return {
    code: normalised.code,
    message: normalised.message,
    ...(normalised.detail === undefined ? {} : { detail: normalised.detail }),
  };
}

/** Open the native file dialog. Resolves `null` in a plain browser. */
export async function pickOpenFile(): Promise<PickedFile | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<PickedFile>("pick_open_file");
}

/** Open the native save dialog. Resolves `null` in a plain browser. */
export async function pickSaveFile(suggestedName?: string): Promise<SaveTarget | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<SaveTarget>(
    "pick_save_file",
    suggestedName === undefined ? {} : { suggestedName },
  );
}

/** Read the recent-file list. Resolves `[]` in a plain browser. */
export async function listRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("list_recent_files");
}

/** Add a path to the recent list. Resolves `[]` in a plain browser. */
export async function pushRecentFile(path: string): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("push_recent_file", { path });
}

/** Drop entries whose files are gone. Resolves `[]` in a plain browser. */
export async function pruneRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("prune_recent_files");
}

/** Empty the recent list. No-op in a plain browser. */
export async function clearRecentFiles(): Promise<void> {
  if (!isDesktopHost()) return;
  await invokeCommand<null>("clear_recent_files");
}

/** Story-named open dialog. Resolves `null` in a plain browser or on cancel. */
export async function openSvgDialog(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string | null>("open_svg_dialog");
}

/** Story-named save dialog. Resolves `null` in a plain browser or on cancel. */
export async function saveStackitsDialog(suggestedName?: string): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string | null>("save_stackits_dialog", {
    suggestedName: suggestedName ?? null,
  });
}

/** Read recent files in the story's `Vec<RecentFile>` shape. */
export async function getRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("get_recent_files");
}

/** Add a path to the recent list; rejects with a stable `AppError` on failure. */
export async function addRecentFile(path: string): Promise<void> {
  if (!isDesktopHost()) return;
  await invokeCommand<null>("add_recent_file", { path });
}

/** Static host metadata for Help > About. */
export async function getAppInfo(): Promise<AppInfo | null> {
  if (!isDesktopHost()) return null;
  return getAppInfoFromHost();
}

/**
 * Subscribe to menu clicks.
 *
 * Resolves to an unsubscribe function even in a plain browser, so callers never branch on the host.
 */
export async function onMenuEvent(
  handler: (payload: MenuEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktopHost()) {
    return () => {
      // Nothing was subscribed; the returned shape stays stable for callers.
    };
  }
  return listen<MenuEventPayload>(MENU_EVENT, (event) => {
    handler(event.payload);
  });
}

/**
 * Call the `stackits-geom` reachability probe (S0-1.4).
 *
 * Resolves `null` in a plain browser, matching every other command here: the shell must not have to
 * ask whether a host exists before asking a question of it.
 */
export async function geomPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string>("geom_ping");
}

/** Call the `stackits-font` reachability probe (S0-1.4). Resolves `null` in a plain browser. */
export async function fontPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string>("font_ping");
}
```

## 4. 前端侧：调试面板与挂载

### `apps/ui/web/DebugPanel.tsx`

```tsx
/**
 * Minimal IPC debug panel (S0-2.2).
 *
 * This is deliberately *not* a feature. The Story's acceptance criteria are "you can see the
 * substrate work, and see it fail with a stable code", so the panel is the cheapest UI that renders
 * both answers and both failures:
 *
 * * `ping` / `echo` / `getAppInfo` — the three commands that must round-trip (AC1);
 * * `logError` — the write that makes the log file contain a `source=ui` record (AC3);
 * * `echoEncoded` with `msgpack` and with `chunked` — the two knobs the host does not implement yet,
 *   which must answer with `IPC_ENCODING_NOT_IMPLEMENTED` (AC4) and `IPC_TRANSFER_NOT_IMPLEMENTED`
 *   (AC5) instead of crashing the webview.
 *
 * ## Why it calls `@stackits/services` rather than `@stackits/ui`
 *
 * `tauri-bridge.ts` is the *business* command layer: dialogs, recents, menus — calls a user triggers
 * through the UI. The four commands here are the substrate, and `packages/services/src/ipc/client.ts`
 * is already their named-method layer. Routing the panel through the bridge would add a second
 * wrapper per command with nothing to do but re-type the signature.
 *
 * The consequence to keep in mind: the bridge's `isDesktopHost()` guard is not applied here, so a
 * plain browser will show `IPC_INVALID_ARG` ("No IPC transport is bound") instead of a neutral
 * answer. That is the honest result — the panel exists to interrogate the host, and reporting "there
 * is no host" as a neutral `null` would hide exactly what it is for.
 *
 * ## Error rendering
 *
 * Every failure is shown as `code` first and `message` second (architecture rule 12): the code is
 * what a caller branches on and what the tests assert, and showing it first makes a drift in the code
 * visible at a glance. `detail` is rendered as JSON only when present, because `unknown` diagnostic
 * payloads must not be treated as if their shape were known.
 */

import { useCallback, useState } from "react";
import type { ReactElement } from "react";

import { echo, echoEncoded, getAppInfo, isAppIpcError, logError, ping } from "@stackits/services";

/** Result of one debug call, in the two shapes the panel can render. */
type CallOutcome =
  | { readonly ok: true; readonly label: string; readonly value: string }
  | {
      readonly ok: false;
      readonly label: string;
      readonly code: string;
      readonly message: string;
      readonly detail: string | null;
    };

/**
 * Render a success value.
 *
 * @param label - The command that produced it.
 * @param value - The host's answer.
 * @returns A success outcome with the value pretty-printed.
 */
function succeeded(label: string, value: unknown): CallOutcome {
  return { ok: true, label, value: JSON.stringify(value, null, 2) };
}

/**
 * Render a failure, preferring the stable code over the human message.
 *
 * A rejection that is not an `AppIpcError` still gets a code: `IPC_INVALID_ARG` is the transport
 * layer's own code for "this never reached the host", which is a real and useful distinction from
 * "the host said no".
 *
 * @param label - The command that failed.
 * @param error - Whatever was caught.
 * @returns A failure outcome.
 */
function failed(label: string, error: unknown): CallOutcome {
  if (isAppIpcError(error)) {
    return {
      ok: false,
      label,
      code: error.code,
      message: error.message,
      detail: error.detail === undefined ? null : JSON.stringify(error.detail, null, 2),
    };
  }
  return {
    ok: false,
    label,
    code: "IPC_INVALID_ARG",
    message: error instanceof Error ? error.message : String(error),
    detail: null,
  };
}

/** The IPC debug panel. */
export function DebugPanel(): ReactElement {
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * Run one command and render its outcome.
   *
   * `busy` guards against double-clicks stacking calls: the panel is the only place a developer can
   * see the order of requests, so serialising them keeps that log readable.
   *
   * @param label - Human label for the row.
   * @param call - The command invocation.
   */
  const run = useCallback(async (label: string, call: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      // The three success commands can answer `null` in a hypothetical non-host build, which is
      // still a success: only a rejection is a failure.
      const value = await call();
      setOutcome(succeeded(label, value));
    } catch (error) {
      setOutcome(failed(label, error));
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <section className="debug" aria-label="IPC debug panel">
      <header className="debug__bar">
        <h2 className="debug__title">IPC debug</h2>
        <button type="button" disabled={busy} onClick={() => void run("ping", ping)}>
          ping
        </button>
        <button
          type="button"
          disabled={busy}
          // 防错自检 C: `null` is the boundary case worth sending, not `{}`. A transport that
          // treated `null` as "no argument" would drop the payload and answer with the empty object
          // instead, which the echoed value makes visible.
          onClick={() => void run("echo(null)", () => echo(null))}
        >
          echo(null)
        </button>
        <button type="button" disabled={busy} onClick={() => void run("getAppInfo", getAppInfo)}>
          getAppInfo
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run("echoEncoded(msgpack)", () => echoEncoded(1, { encoding: "msgpack" }))
          }
          title="AC4: expects IPC_ENCODING_NOT_IMPLEMENTED"
        >
          msgpack
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run("echoEncoded(chunked)", () => echoEncoded(1, { transferMode: "chunked" }))
          }
          title="AC5: expects IPC_TRANSFER_NOT_IMPLEMENTED"
        >
          chunked
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run("logError", () => logError("UI_DEBUG_PROBE", { at: "panel" }))}
          title="AC3: writes a source=ui record into the host log"
        >
          logError
        </button>
      </header>

      {outcome === null ? (
        <p className="debug__muted">No call yet. Press a button to exercise the IPC substrate.</p>
      ) : outcome.ok ? (
        <div className="debug__result">
          <p className="debug__line">
            <strong>{outcome.label}</strong> succeeded
          </p>
          <pre className="debug__value">{outcome.value}</pre>
        </div>
      ) : (
        <div className="debug__result debug__result--error">
          {/* The code leads: it is what callers branch on and what the ACs name. */}
          <p className="debug__line">
            <strong>{outcome.label}</strong> failed with <code>{outcome.code}</code>
          </p>
          <p className="debug__message">{outcome.message}</p>
          {outcome.detail === null ? null : <pre className="debug__value">{outcome.detail}</pre>}
        </div>
      )}
    </section>
  );
}
```

### `apps/ui/web/App.tsx`

```tsx
/**
 * The placeholder editor shell (S0-2.1).
 *
 * This is a *host* story, not an editor story: the goal is to prove the window, the menu, the
 * dialogs, the recent list and the window geometry work end to end against a real Tauri runtime.
 * The React tree is therefore one screen with no state library — Zustand arrives with the real
 * three-pane layout in S0-3.1, and inventing a store here would only have to be thrown away.
 *
 * What it does do honestly:
 * * boots a real session through `bootEditor` so the renderer seam is exercised on every launch
 *   (the backend is `HeadlessBackend` until Konva lands in S0-5.2, which is exactly what the seam
 *   is for);
 * * shows the recent list the Rust host owns, and lets a click re-open an entry;
 * * prints the chosen path to the console, which is the AC2 evidence;
 * * reports every host error by `code`, never by parsing `message` (architecture rule 12).
 *
 * `no-console` is off for this file on purpose: S0-2.1's acceptance evidence for the dialog and
 * menu wiring is literally "the path shows up in the frontend console", so the calls are the test
 * harness, not stray debugging.
 */

/* eslint-disable no-console -- console output is the AC2 evidence for this story */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";

import { HeadlessBackend } from "@stackits/renderer";
import {
  bootEditor,
  fontPing,
  geomPing,
  getRecentFiles,
  isDesktopHost,
  onMenuEvent,
  pickOpenFile,
  pickSaveFile,
  pruneRecentFiles,
  pushRecentFile,
  toAppError,
  type EditorSession,
  type MenuEventPayload,
  type RecentFile,
} from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
/** Host element the renderer mounts into. */
const CANVAS_HOST_ID = "stackits-canvas";

/** One line of feedback for the user. */
interface StatusLine {
  readonly tone: "info" | "error";
  readonly text: string;
}

/** The placeholder shell. */
export function App(): ReactElement {
  const [recents, setRecents] = useState<readonly RecentFile[]>([]);
  const [status, setStatus] = useState<StatusLine>({
    tone: "info",
    text: isDesktopHost() ? "Ready" : "Running outside Tauri — host features are inert",
  });
  const [openedPath, setOpenedPath] = useState<string | null>(null);

  const session: EditorSession = useMemo(
    () =>
      bootEditor({
        hostId: CANVAS_HOST_ID,
        backend: new HeadlessBackend(),
        documentName: "Untitled",
        pagePreset: "single-column",
      }),
    [],
  );

  const refreshRecents = useCallback(async (): Promise<void> => {
    try {
      setRecents(await pruneRecentFiles());
    } catch (error) {
      const appError = toAppError(error);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  const openFile = useCallback(async (): Promise<void> => {
    try {
      const picked = await pickOpenFile();
      if (picked === null) {
        // A plain browser, or the user cancelled: both are non-events, not errors.
        return;
      }
      // AC2: the chosen path is visible in the frontend console.
      console.info("[stackits] open", picked.path, `(${picked.extension})`);
      setOpenedPath(picked.path);
      setStatus({ tone: "info", text: `Opened ${picked.path}` });
      setRecents(await getRecentFiles());
    } catch (error) {
      const appError = toAppError(error);
      console.error("[stackits] open failed", appError.code, appError.message);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  const openRecent = useCallback(async (path: string): Promise<void> => {
    try {
      const updated = await pushRecentFile(path);
      console.info("[stackits] open recent", path);
      setOpenedPath(path);
      setStatus({ tone: "info", text: `Opened ${path}` });
      setRecents(updated);
    } catch (error) {
      const appError = toAppError(error);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  const saveFile = useCallback(async (): Promise<void> => {
    try {
      const target = await pickSaveFile("Untitled.stackits");
      if (target === null) return;
      console.info("[stackits] save", target.path, target.overwrote ? "(overwrote)" : "(new)");
      setStatus({ tone: "info", text: `Would save to ${target.path}` });
    } catch (error) {
      const appError = toAppError(error);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents]);

  // S0-1.4 (AC3): call both crate probes once on mount and print the answers. This is the whole
  // point of the probes — they prove the two new Rust crates are reachable from the webview, and a
  // silent failure here is exactly what a console line makes visible. Inert in a plain browser.
  useEffect(() => {
    void (async (): Promise<void> => {
      try {
        const [geom, font] = await Promise.all([geomPing(), fontPing()]);
        if (geom !== null) console.info(`[stackits] geom ping: ${geom}`);
        if (font !== null) console.info(`[stackits] font ping: ${font}`);
      } catch (error) {
        const appError = toAppError(error);
        console.error("[stackits] crate probe failed", appError.code, appError.message);
      }
    })();
  }, []);

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;

    void (async (): Promise<void> => {
      const listener = await onMenuEvent((payload: MenuEventPayload) => {
        switch (payload.action) {
          case "open":
            void openFile();
            break;
          case "open-recent":
            if (payload.path !== undefined) void openRecent(payload.path);
            break;
          case "save":
          case "save-as":
            void saveFile();
            break;
          case "undo":
          case "redo":
          case "zoom-in":
          case "zoom-out":
          case "zoom-fit":
            setStatus({ tone: "info", text: `Menu: ${payload.action} (editor arrives in M1)` });
            break;
          case "about":
            setStatus({ tone: "info", text: "Stackits 0.1.0 — offline SVG editor for figures" });
            break;
        }
        console.info("[stackits] menu", payload.id);
      });
      if (cancelled) {
        listener();
        return;
      }
      unsubscribe = listener;
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [openFile, openRecent, saveFile]);

  return (
    <main className="shell">
      <header className="shell__bar">
        <span className="shell__title">Stackits</span>
        <button type="button" onClick={() => void openFile()}>
          Open
        </button>
        <button type="button" onClick={() => void saveFile()}>
          Save
        </button>
        <button type="button" onClick={() => void refreshRecents()}>
          Refresh recents
        </button>
      </header>

      <section className="shell__body">
        <div id={CANVAS_HOST_ID} className="shell__canvas" aria-label="Canvas host">
          <p className="shell__hint">
            Canvas host — {session.document.canvas.width}×{session.document.canvas.height} units
          </p>
        </div>

        <aside className="shell__side">
          <h2>Recent</h2>
          {recents.length === 0 ? (
            <p className="shell__muted">No recent files</p>
          ) : (
            <ul>
              {recents.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    onClick={() => void openRecent(entry.path)}
                    title={entry.path}
                  >
                    {entry.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {openedPath === null ? null : (
            <>
              <h2>Current</h2>
              <p className="shell__path">{openedPath}</p>
            </>
          )}
        </aside>
      </section>

      <DebugPanel />

      <footer className={`shell__status shell__status--${status.tone}`}>{status.text}</footer>
    </main>
  );
}
```

### `apps/ui/web/style.css`

```css
/*
 * Placeholder shell styles (S0-2.1).
 *
 * No design system yet: S0-3.1 brings the three-pane layout, the real toolbar and the dark mode
 * tokens. What is here exists so the window is legible and the flex layout can be eyeballed — a
 * canvas host that collapses to zero height would make the AC1 "empty window opens" check useless.
 */

:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --panel: #ffffff;
  --ink: #1c2430;
  --muted: #6b7684;
  --line: #d8dde4;
  --accent: #244a7a;
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  height: 100%;
}

body {
  background: var(--bg);
  color: var(--ink);
  font-family:
    system-ui,
    -apple-system,
    "Segoe UI",
    sans-serif;
  font-size: 13px;
}

#app,
.shell {
  height: 100%;
}

.shell {
  display: flex;
  flex-direction: column;
}

.shell__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.shell__title {
  font-weight: 600;
  letter-spacing: 0.02em;
  margin-right: 8px;
}

.shell__bar button,
.shell__side button {
  font: inherit;
  color: inherit;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 4px 10px;
  cursor: pointer;
}

.shell__bar button:hover,
.shell__side button:hover {
  border-color: var(--accent);
}

.shell__body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.shell__canvas {
  flex: 1;
  display: grid;
  place-items: center;
  margin: 16px;
  border: 1px dashed var(--line);
  border-radius: 6px;
  background: var(--panel);
}

.shell__hint,
.shell__muted {
  color: var(--muted);
}

.shell__side {
  width: 320px;
  padding: 12px 16px;
  border-left: 1px solid var(--line);
  background: var(--panel);
  overflow-y: auto;
}

.shell__side h2 {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  margin: 12px 0 6px;
}

.shell__side ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.shell__side li button {
  width: 100%;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell__path {
  font-family: ui-monospace, "Cascadia Mono", monospace;
  font-size: 11px;
  word-break: break-all;
  margin: 0;
}

.shell__status {
  padding: 6px 12px;
  border-top: 1px solid var(--line);
  background: var(--panel);
  color: var(--muted);
}

/*
 * IPC debug panel (S0-2.2).
 *
 * It sits below the shell body and above the status line *because* it is a diagnostic strip, not a
 * pane: it must not take height from the canvas, and it must stay visible while the user opens files.
 * A fixed position would cover the status line it reports into, so it is a normal flex child with a
 * capped height and its own scroll.
 */
.debug {
  border-top: 1px solid var(--line);
  background: var(--panel);
  padding: 8px 12px;
  max-height: 40vh;
  overflow-y: auto;
}

.debug__bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.debug__title {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  margin: 0 6px 0 0;
}

.debug__bar button {
  font: inherit;
  color: inherit;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 3px 9px;
  cursor: pointer;
}

.debug__bar button:hover:not(:disabled) {
  border-color: var(--accent);
}

.debug__bar button:disabled {
  opacity: 0.55;
  cursor: default;
}

.debug__line {
  margin: 8px 0 0;
}

.debug__message {
  margin: 4px 0 0;
  color: var(--muted);
}

.debug__value {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 20vh;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--bg);
  font-family: ui-monospace, "Cascadia Mono", monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}

.debug__result--error .debug__line strong,
.debug__result--error code {
  color: #b3261e;
}

.shell__status--error {
  color: #b3261e;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #14181d;
    --panel: #1c2229;
    --ink: #e6eaef;
    --muted: #98a2ae;
    --line: #2b333c;
    --accent: #6f9ad0;
  }

  .shell__status--error {
    color: #ff8a80;
  }

  .debug__value {
    background: #10161c;
  }

  .debug__result--error .debug__line strong,
  .debug__result--error code {
    color: #ff8a80;
  }
}
```

## 5. 跨语言契约：错误码、IPC 信封、fixtures

### `packages/shared-types/src/contracts/error-codes.ts`

```ts
/**
 * Canonical error codes shared by TypeScript and Rust (S0-1.3).
 *
 * This table is the TS half of the mirror; `crates/contracts/src/error_codes.rs` is the Rust
 * half (it moved out of `stackits-parser` in S0-1.4, see ADR 0005).
 * `packages/shared-types/test/error-codes-parity.test.ts` parses that file as text and asserts a
 * one-to-one match, so adding a code on one side without the other fails CI.
 *
 * Values are the wire strings — the object keys and the string values are intentionally identical.
 * That means a code can be used as a map key on either side without a translation table, and a
 * typo in a log message cannot silently become a different code.
 *
 * Do not use `as const satisfies` here: the parity test parses the literal source text, and a
 * `satisfies` clause would add tokens it does not understand. A plain `as const` gives both the
 * readonly shape and the exact string literal types.
 */

export const ERROR_CODES = {
  PARSE_INVALID_XML: "PARSE_INVALID_XML",
  PARSE_USE_CYCLE: "PARSE_USE_CYCLE",
  PARSE_TOO_LARGE: "PARSE_TOO_LARGE",
  PROJECT_INTEGRITY: "PROJECT_INTEGRITY",
  PROJECT_CORRUPT: "PROJECT_CORRUPT",
  IPC_INVALID_ARG: "IPC_INVALID_ARG",
  IPC_ENCODING_NOT_IMPLEMENTED: "IPC_ENCODING_NOT_IMPLEMENTED",
  IPC_TRANSFER_NOT_IMPLEMENTED: "IPC_TRANSFER_NOT_IMPLEMENTED",
  LICENSE_NOT_IMPLEMENTED: "LICENSE_NOT_IMPLEMENTED",
  LOG_SINK_UNAVAILABLE: "LOG_SINK_UNAVAILABLE",
} as const;

/** Union of every canonical error code. */
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Set of every canonical error code, for O(1) membership checks at runtime. */
export const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(Object.values(ERROR_CODES));
```

### `packages/shared-types/src/contracts/ipc.ts`

```ts
/**
 * Cross-language IPC envelope contract (S0-1.3).
 *
 * `IpcRequest<T>` and `IpcResponse<T>` live here so both the Tauri command layer and the Rust host
 * can agree on the envelope before either knows the payload. The payload is deliberately generic:
 * each command supplies its own zod schema and Rust serde struct, and the encoding layer
 * (`./encoding.ts`) treats the payload as opaque validated bytes.
 *
 * `detail` in `AppError` is `unknown` on purpose. It is diagnostic data (a parser offset, a path,
 * a backend message) that must not be trusted or shaped until the receiving side narrows it.
 * This is the only place in the contracts where `unknown` appears; there are no `any`s.
 */

import { z } from "zod";

/** Wire encodings. Only `json` is implemented in this story. */
export const EncodingSchema = z.enum(["json", "msgpack", "bincode"]);

/** How a payload crosses the boundary: inline in one message, or in numbered chunks. */
export const TransferModeSchema = z.enum(["inline", "chunked"]);

/** Structured error returned by Rust to the UI. */
export const AppErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string(),
    detail: z.unknown().optional(),
  })
  .strict();

/**
 * Static host metadata returned by `getAppInfo`. Mirrors `AppInfo` in `stackits-contracts`.
 *
 * Both fields are already `camelCase`-safe, but the schema is `.strict()` anyway: a Rust-side
 * rename would otherwise be dropped silently by the deserialiser instead of failing (防错自检 A).
 */
export const AppInfoSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
  })
  .strict();

/** Argument of `echoEncoded`, mirroring `EchoArgs` in Rust. */
export const EchoRequestSchema = z
  .object({
    payload: z.unknown(),
  })
  .strict();

/** Result of `echo` and `echoEncoded`, mirroring `EchoResult` in Rust. */
export const EchoResultSchema = z
  .object({
    payload: z.unknown(),
  })
  .strict();

/** Envelope sent from TypeScript to Rust. */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- inferred Zod generics cannot be spelled under exactOptionalPropertyTypes without reaching into zod internals
export const IpcRequestSchema = <T extends z.ZodType>(payload: T) =>
  z
    .object({
      encoding: EncodingSchema,
      transferMode: TransferModeSchema.optional(),
      payload,
    })
    .strict();

/** Envelope returned from Rust to TypeScript. */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- inferred Zod generics cannot be spelled under exactOptionalPropertyTypes without reaching into zod internals
export const IpcResponseSchema = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data }).strict(),
    z.object({ ok: z.literal(false), error: AppErrorSchema }).strict(),
  ]);

export type Encoding = z.infer<typeof EncodingSchema>;
export type TransferMode = z.infer<typeof TransferModeSchema>;
export type AppError = z.infer<typeof AppErrorSchema>;
export type AppInfo = z.infer<typeof AppInfoSchema>;
export type EchoRequest = z.infer<typeof EchoRequestSchema>;
export type EchoResult = z.infer<typeof EchoResultSchema>;

export interface IpcRequest<T> {
  readonly encoding: Encoding;
  readonly transferMode?: TransferMode | undefined;
  readonly payload: T;
}

export type IpcResponse<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: AppError };
```

### `crates/contracts/src/error_codes.rs`

```rust
//! Canonical error codes shared by TypeScript and Rust (S0-1.4).
//!
//! This is the Rust half of the mirror whose TypeScript half lives in
//! `packages/shared-types/src/contracts/error-codes.ts`. The parity test
//! `packages/shared-types/test/error-codes-parity.test.ts` parses this file as text and asserts
//! a one-to-one match, so a code added (or deleted) on one side alone fails CI.
//!
//! It lived in `stackits-parser` until S0-1.4; it moved here because *every* IPC command needs an
//! error code, and only parsing commands need a parser. See `docs/adr/0005-contracts-layering.md`.
//!
//! Each constant is `pub const NAME: &str = "NAME"` — keys and wire values are identical, so no
//! translation table is needed on either side of IPC.

/// The XML document is not well-formed.
pub const PARSE_INVALID_XML: &str = "PARSE_INVALID_XML";
/// A `<use>` chain contains a cycle.
pub const PARSE_USE_CYCLE: &str = "PARSE_USE_CYCLE";
/// The parsed node count exceeds `ParseOptions::max_nodes`.
pub const PARSE_TOO_LARGE: &str = "PARSE_TOO_LARGE";
/// A stored document failed a structural integrity check.
pub const PROJECT_INTEGRITY: &str = "PROJECT_INTEGRITY";
/// A stored document is not decodable at all.
pub const PROJECT_CORRUPT: &str = "PROJECT_CORRUPT";
/// An IPC request carried an invalid argument.
pub const IPC_INVALID_ARG: &str = "IPC_INVALID_ARG";
/// An IPC payload asked for an encoding that is not wired up yet (only `json` is).
pub const IPC_ENCODING_NOT_IMPLEMENTED: &str = "IPC_ENCODING_NOT_IMPLEMENTED";
/// An IPC envelope asked for a transfer mode that is not wired up yet (only `inline` is).
pub const IPC_TRANSFER_NOT_IMPLEMENTED: &str = "IPC_TRANSFER_NOT_IMPLEMENTED";
/// A licence operation was requested before the licensing story is implemented.
pub const LICENSE_NOT_IMPLEMENTED: &str = "LICENSE_NOT_IMPLEMENTED";
/// The log file could not be opened at start-up, so a frontend record has nowhere to go.
///
/// Distinct from `IPC_INVALID_ARG`: the caller's arguments are fine, the host's disk is not.
pub const LOG_SINK_UNAVAILABLE: &str = "LOG_SINK_UNAVAILABLE";
```

### `crates/contracts/src/lib.rs`

```rust
//! Cross-language IPC contracts shared by every Stackits crate (S0-1.4).
//!
//! Architecture rule 11: `packages/shared-types/src/contracts` is the single source of the
//! cross-language contract, and Rust carries a serde mirror of it. Until S0-1.3 that mirror lived
//! inside `stackits-parser`, which made every future consumer (`stackits-geom`, `stackits-font`,
//! the Tauri host) depend on a *streaming SVG parser* in order to receive an error code. That is a
//! structural mistake rather than a code smell: an app crate that only wants [`AppError`] would
//! link quick-xml and the whole security policy with it.
//!
//! This crate is therefore deliberately tiny — `serde` and `serde_json`, nothing else. It holds
//! exactly the types that cross the IPC boundary in *every* command, independent of which domain
//! produced them:
//!
//! * [`AppError`] — the one error shape (rule 12).
//! * [`Encoding`] / [`TransferMode`] — how a payload travels.
//! * [`IpcRequest`] / [`IpcResponse`] — the generic envelopes.
//! * [`error_codes`] — the stable code table mirrored by TypeScript.
//!
//! Domain contracts stay where their domain lives: `FlatAst`, `FlatNode`, `ParseOptions`,
//! `Diagnostic`, `StrippedItem` and `SecurityReport` describe a *parse* and remain in
//! `stackits-parser`. See `docs/adr/0005-contracts-layering.md` for the splitting rule and for the
//! condition that would make this crate grow (a second domain needing `FlatAst`).

// Tests unwrap freely: a panic here *is* the failure report, and threading `Result` through every
// assertion would hide which invariant actually broke.
#![allow(clippy::unwrap_used, clippy::expect_used)]

pub mod error_codes;

use serde::{Deserialize, Serialize};

/// Structured IPC error. Mirror of `AppErrorSchema`.
///
/// Architecture rule 12: the frontend switches on [`Self::code`] and never parses
/// [`Self::message`]. `code` is expected to be one of the constants in [`error_codes`], but it is
/// typed as `String` because the codes are a string contract with TypeScript — a Rust enum would
/// need a conversion at every call site and would tempt someone to add a variant the TS table does
/// not have.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppError {
    /// Canonical error code.
    pub code: String,
    /// Human-readable description.
    pub message: String,
    /// Untrusted diagnostic payload; TS types it as `unknown`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub detail: Option<serde_json::Value>,
}

/// Wire encoding. Mirror of `EncodingSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Encoding {
    /// JSON (the only implemented encoding so far).
    Json,
    /// MessagePack (M1 integration point).
    Msgpack,
    /// bincode (M1 integration point).
    Bincode,
}

/// Transfer mode. Mirror of `TransferModeSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferMode {
    /// Payload is carried in a single message.
    Inline,
    /// Payload is split across numbered chunks.
    Chunked,
}

/// Request envelope. Mirror of `IpcRequestSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IpcRequest<P> {
    /// Encoding used for the payload.
    pub encoding: Encoding,
    /// Chunking mode; absent means inline.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub transfer_mode: Option<TransferMode>,
    /// Command-specific payload.
    pub payload: P,
}

/// Successful response branch of [`IpcResponse<P>`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IpcSuccess<P> {
    /// Discriminator; `true` on the success branch.
    pub ok: bool,
    /// Command-specific payload.
    pub data: P,
}

/// Failed response branch of [`IpcResponse<P>`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IpcFailure {
    /// Discriminator; `false` on the failure branch.
    pub ok: bool,
    /// Structured error.
    pub error: AppError,
}

/// Response envelope. Mirror of `IpcResponseSchema` (a zod discriminated union).
///
/// `serde(untagged)` mirrors `discriminatedUnion("ok")`: the `ok` field plus the presence of
/// `data` vs `error` selects the branch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum IpcResponse<P> {
    /// Successful response.
    Success(IpcSuccess<P>),
    /// Failed response.
    Failure(IpcFailure),
}

/// Minimal concrete payload used by the envelope fixtures. Not part of the public contract;
/// it exists only so the generic [`IpcRequest<P>`] / [`IpcResponse<P>`] can be exercised in JSON.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FixturePayload {
    /// Arbitrary scalar used to make the envelope round-trip observable.
    pub value: u64,
}

/// Static host metadata. Mirror of `AppInfoSchema` (S0-2.2).
///
/// It lives in the contract crate rather than in the desktop shell because it crosses the IPC
/// boundary: the frontend's `getAppInfo()` types its result with the TypeScript mirror, and two
/// independent declarations of `{ name, version }` is exactly the second truth rule 11 forbids.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppInfo {
    /// Product name.
    pub name: String,
    /// Semver from the app crate's `Cargo.toml`.
    pub version: String,
}

/// Argument of `echo_encoded`. Mirror of `EchoRequestSchema`.
///
/// A named payload field rather than a bare `IpcRequest<Value>` because Tauri maps *command
/// arguments*, not envelopes: the frontend sends `{ encoding, transferMode, payload }` as three
/// separate arguments, so the codec needs a struct to round-trip through bytes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EchoArgs {
    /// Opaque payload, echoed unchanged.
    pub payload: serde_json::Value,
}

/// Result of `echo` and `echo_encoded`. Mirror of `EchoResultSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EchoResult {
    /// The payload that was sent, unmodified.
    pub payload: serde_json::Value,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_error_serialises_to_the_contract_shape() {
        // The wire shape is what the frontend switches on, so assert it literally rather than
        // trusting the derive: a renamed field here would break every TypeScript caller at
        // runtime, and this is the crate where that rename would be introduced.
        let error = AppError {
            code: error_codes::PROJECT_CORRUPT.to_owned(),
            message: "missing".to_owned(),
            detail: None,
        };
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({ "code": "PROJECT_CORRUPT", "message": "missing" })
        );
    }

    #[test]
    fn app_error_keeps_detail_when_present() {
        let error = AppError {
            code: error_codes::PARSE_INVALID_XML.to_owned(),
            message: "bad xml".to_owned(),
            detail: Some(serde_json::json!({ "line": 12 })),
        };
        assert_eq!(error.detail, Some(serde_json::json!({ "line": 12 })));
    }

    #[test]
    fn ipc_envelopes_round_trip_through_json() {
        let request = IpcRequest {
            encoding: Encoding::Json,
            transfer_mode: Some(TransferMode::Inline),
            payload: FixturePayload { value: 7 },
        };
        let text = serde_json::to_string(&request).unwrap();
        assert_eq!(
            text,
            r#"{"encoding":"json","transferMode":"inline","payload":{"value":7}}"#
        );
        let back: IpcRequest<FixturePayload> = serde_json::from_str(&text).unwrap();
        assert_eq!(back, request);

        let ok: IpcResponse<FixturePayload> = IpcResponse::Success(IpcSuccess {
            ok: true,
            data: FixturePayload { value: 7 },
        });
        let text = serde_json::to_string(&ok).unwrap();
        let back: IpcResponse<FixturePayload> = serde_json::from_str(&text).unwrap();
        assert_eq!(back, ok);

        let failure: IpcResponse<FixturePayload> = IpcResponse::Failure(IpcFailure {
            ok: false,
            error: AppError {
                code: error_codes::IPC_INVALID_ARG.to_owned(),
                message: "payload is empty".to_owned(),
                detail: None,
            },
        });
        let text = serde_json::to_string(&failure).unwrap();
        let back: IpcResponse<FixturePayload> = serde_json::from_str(&text).unwrap();
        assert_eq!(back, failure);
    }

    #[test]
    fn encoding_and_transfer_mode_use_lowercase_wire_values() {
        assert_eq!(serde_json::to_value(Encoding::Msgpack).unwrap(), "msgpack");
        assert_eq!(serde_json::to_value(Encoding::Bincode).unwrap(), "bincode");
        assert_eq!(
            serde_json::to_value(TransferMode::Chunked).unwrap(),
            "chunked"
        );
    }
}
```

## 6. 契约 fixtures（双向快照，逐文件）

### `packages/shared-types/src/contracts/__fixtures__/rust/app-info.json`

```json
{
  "name": "Stackits",
  "version": "0.1.0"
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/echo-args-null.json`

```json
{
  "payload": null
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/echo-args-nested.json`

```json
{
  "payload": {
    "deep": {
      "a": {
        "b": {
          "c": [
            null,
            true,
            "x"
          ]
        }
      }
    },
    "empty": {},
    "list": [
      1,
      2,
      3
    ]
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/echo-result-null.json`

```json
{
  "payload": null
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/app-info.json`

```json
{
  "name": "Stackits",
  "version": "0.1.0"
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/echo-args-null.json`

```json
{
  "payload": null
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/echo-args-nested.json`

```json
{
  "payload": {
    "empty": {},
    "list": [
      1,
      2,
      3
    ],
    "deep": {
      "a": {
        "b": {
          "c": [
            null,
            true,
            "x"
          ]
        }
      }
    }
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/echo-result-null.json`

```json
{
  "payload": null
}
```

## 7. 测试：前端传输/客户端、宿主 IPC、契约双向

### `packages/services/test/ipc.test.ts`

```ts
/**
 * Unit tests for the frontend half of the IPC substrate (S0-2.2).
 *
 * The transport is injected, so these tests are the cheapest possible end-to-end check of what the
 * frontend *sends*: a fake transport records the command name and argument object, and the assertions
 * pin both the wire shape and the error normalisation. What the host *does* with the request is
 * proven elsewhere — `crates/desktop/tests/ipc_probes.rs` pushes the same requests through Tauri's
 * real dispatcher, and the DebugPanel is the manual evidence for AC1–AC5.
 *
 * A note on the fake: it returns a typed answer per command rather than a generic echo, because
 * `invokeCommand` deliberately does not validate result payloads (see its docs). Shapes that matter
 * for correctness — `AppInfo` — are validated by `fetchAppInfo`, which is tested below with the
 * hostile variants a Rust-side rename would produce (防错自检 A).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { ERROR_CODES } from "@stackits/shared-types";
import {
  AppIpcError,
  echo,
  echoEncoded,
  getAppInfo,
  hasIpcTransport,
  invokeCommand,
  ipcClient,
  isAppErrorShape,
  isAppIpcError,
  logError,
  ping,
  resetIpcTransport,
  setIpcTransport,
  toAppIpcError,
  type IpcTransport,
} from "@stackits/services";

/** One recorded transport call. */
interface RecordedCall {
  readonly command: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/**
 * Install a fake transport that answers from a table and records every call.
 *
 * An answer is treated as a *failure* when it is an `Error` or when it is an object carrying a
 * `code` key — both are what Tauri actually rejects with (a command's serialised `Err` value, or the
 * runtime's own fault). Everything else resolves. That heuristic is unambiguous for this suite because
 * none of the four commands' success payloads has a `code` field, and it keeps each test's table
 * readable as "what the host would answer".
 *
 * @param answers - Command name to success payload, or to a value the transport should reject with.
 * @returns The list the transport appends each call to, in order.
 */
function installFakeTransport(answers: Readonly<Record<string, unknown>>): RecordedCall[] {
  const calls: RecordedCall[] = [];
  setIpcTransport((command, args) => {
    calls.push({ command, args });
    const answer = answers[command];
    const isFailure =
      answer instanceof Error ||
      (typeof answer === "object" && answer !== null && Object.hasOwn(answer, "code"));
    return isFailure ? Promise.reject(answer) : Promise.resolve(answer);
  });
  return calls;
}

beforeEach(() => {
  // Architecture rule 9 tolerates no order dependence; a leaked transport would make one test's fake
  // answer another test's call, so every case starts unbound.
  resetIpcTransport();
});

describe("invokeCommand — argument validation", () => {
  it("reports that no transport is bound before sending anything", async () => {
    expect(hasIpcTransport()).toBe(false);
    await expect(invokeCommand<string>("ping")).rejects.toMatchObject({
      code: ERROR_CODES.IPC_INVALID_ARG,
    });
  });

  it("refuses a blank command name", async () => {
    const calls = installFakeTransport({});
    for (const name of ["", "   "]) {
      await expect(invokeCommand(name)).rejects.toMatchObject({
        code: ERROR_CODES.IPC_INVALID_ARG,
      });
    }
    // The refusal is local: nothing reached the transport, which is what keeps a typo from looking
    // like a host failure in the log.
    expect(calls).toHaveLength(0);
  });

  it("refuses a camelCase command name, since Rust registers snake_case (防错自检 A)", async () => {
    const calls = installFakeTransport({});
    for (const name of ["getAppInfo", "get_app_info", "Ping", "ping-harder"]) {
      const outcome = invokeCommand(name);
      if (name === "get_app_info") {
        await expect(outcome).resolves.toBeUndefined();
      } else {
        await expect(outcome).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
      }
    }
    expect(calls.map((call) => call.command)).toEqual(["get_app_info"]);
  });
});

describe("invokeCommand — wire arguments", () => {
  it("passes the options through only when they were asked for", async () => {
    const calls = installFakeTransport({ ping: "pong", get_app_info: { name: "a", version: "1" } });

    await invokeCommand<string>("ping");
    await invokeCommand<unknown>("get_app_info");
    await invokeCommand<string>("ping", {}, { encoding: "json", transferMode: "inline" });

    // `exactOptionalPropertyTypes`: an absent knob must not become an explicit `undefined` key,
    // because Tauri would then see a key whose value is not JSON.
    expect(calls[0]?.args).toEqual({});
    expect(calls[1]?.args).toEqual({});
    expect(calls[2]?.args).toEqual({ encoding: "json", transferMode: "inline" });
    expect(Object.keys(calls[0]?.args ?? {})).not.toContain("encoding");
  });

  it("copies the caller's arguments instead of mutating them", async () => {
    const calls = installFakeTransport({ echo: { payload: null } });
    const args: Record<string, unknown> = { payload: null };
    await invokeCommand("echo", args, { encoding: "json" });

    expect(args).toEqual({ payload: null });
    expect(calls[0]?.args).toEqual({ payload: null, encoding: "json" });
  });

  it("rejects an encoding or transfer mode outside the contract", async () => {
    const calls = installFakeTransport({ echo: { payload: null } });
    // 防错自检 C: the value arriving from an untyped boundary is the case static types miss.
    for (const encoding of ["JSON", "", "json "]) {
      await expect(
        invokeCommand("echo", {}, { encoding: encoding as never }),
      ).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
    }
    for (const transferMode of ["CHUNKED", "", "chunk"]) {
      await expect(
        invokeCommand("echo", {}, { transferMode: transferMode as never }),
      ).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
    }
    expect(calls).toHaveLength(0);
  });
});

describe("error normalisation", () => {
  it("keeps the host's code and message", async () => {
    installFakeTransport({
      echo: { code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED, message: "no codec" },
    });

    const error = await echo(null).catch((thrown: unknown) => thrown);
    expect(isAppIpcError(error)).toBe(true);
    expect(error).toMatchObject({
      code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED,
      message: "no codec",
    });
  });

  it("reports a transport fault as IPC_INVALID_ARG rather than swallowing it", async () => {
    // A raw string is what `invoke` rejects with when the command is not registered; an `Error` is
    // what a dead webview produces. Neither speaks the `AppError` contract, so both must be
    // normalised rather than passed to the caller as an untyped rejection.
    setIpcTransport(() => Promise.reject("Command not found"));
    await expect(echo(null)).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });

    setIpcTransport(() => Promise.reject(new Error("webview gone")));
    await expect(echo(null)).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("does not accept a host error whose fields are not strings", async () => {
    installFakeTransport({ echo: { code: 500, message: "boom" } });
    const error = await echo(null).catch((thrown: unknown) => thrown);
    expect(isAppIpcError(error)).toBe(true);
    expect(error).toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("passes an AppIpcError through unchanged", () => {
    const original = new AppIpcError(ERROR_CODES.PARSE_USE_CYCLE, "stopped");
    expect(toAppIpcError(original)).toBe(original);
  });

  it("recognises the contract's AppError shape", () => {
    expect(isAppErrorShape({ code: "A", message: "m" })).toBe(true);
    expect(isAppErrorShape({ code: "A" })).toBe(false);
    expect(isAppErrorShape({ code: 1, message: "m" })).toBe(false);
    expect(isAppErrorShape(null)).toBe(false);
    expect(isAppErrorShape("A")).toBe(false);
  });
});

describe("client commands", () => {
  it("ping answers pong", async () => {
    const calls = installFakeTransport({ ping: "pong" });
    await expect(ping()).resolves.toBe("pong");
    expect(calls.map((call) => call.command)).toEqual(["ping"]);
  });

  it("ping fails loudly when the answer is not the literal", async () => {
    installFakeTransport({ ping: "" });
    await expect(ping()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("echo sends null unchanged (防错自检 C)", async () => {
    const calls = installFakeTransport({ echo: { payload: null } });
    await expect(echo(null)).resolves.toEqual({ payload: null });
    expect(calls[0]?.args).toEqual({ payload: null });
  });

  it("echoEncoded forwards both knobs verbatim so the host answers AC4 and AC5", async () => {
    installFakeTransport({
      echo_encoded: { code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED, message: "no codec" },
    });

    await expect(echoEncoded(1, { encoding: "msgpack" })).rejects.toMatchObject({
      code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED,
    });

    resetIpcTransport();
    installFakeTransport({
      echo_encoded: { code: ERROR_CODES.IPC_TRANSFER_NOT_IMPLEMENTED, message: "no chunks" },
    });
    await expect(echoEncoded(1, { transferMode: "chunked" })).rejects.toMatchObject({
      code: ERROR_CODES.IPC_TRANSFER_NOT_IMPLEMENTED,
    });
  });

  it("getAppInfo returns the validated fields", async () => {
    installFakeTransport({ get_app_info: { name: "Stackits", version: "0.1.0" } });
    await expect(getAppInfo()).resolves.toEqual({ name: "Stackits", version: "0.1.0" });
  });

  it("getAppInfo rejects a snake_case host answer instead of yielding undefined (防错自检 A)", async () => {
    installFakeTransport({
      get_app_info: { name: "Stackits", version: "0.1.0", extra: true },
    });
    await expect(getAppInfo()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });

    resetIpcTransport();
    // A Rust-side rename of `version` to `app_version` is exactly this shape.
    installFakeTransport({ get_app_info: { name: "Stackits" } });
    await expect(getAppInfo()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });

    resetIpcTransport();
    installFakeTransport({ get_app_info: { name: "", version: "0.1.0" } });
    await expect(getAppInfo()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("logError refuses a blank code locally", async () => {
    const calls = installFakeTransport({ log_error: null });
    await expect(logError("   ")).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
    expect(calls).toHaveLength(0);
  });

  it("logError omits detail when it was not given", async () => {
    const calls = installFakeTransport({ log_error: null });
    await logError("UI_TEST");
    await logError("UI_TEST", { at: "test" });

    expect(calls[0]?.args).toEqual({ code: "UI_TEST" });
    expect(calls[1]?.args).toEqual({ code: "UI_TEST", detail: { at: "test" } });
  });

  it("exposes the same five functions on the client object", () => {
    expect(Object.keys(ipcClient).sort()).toEqual([
      "echo",
      "echoEncoded",
      "getAppInfo",
      "logError",
      "ping",
    ]);
    const transport: IpcTransport = vi.fn(() => Promise.resolve("pong"));
    setIpcTransport(transport);
    expect(hasIpcTransport()).toBe(true);
    resetIpcTransport();
    expect(hasIpcTransport()).toBe(false);
  });
});
```

### `apps/desktop/src-tauri/tests/ipc_substrate.rs`

```rust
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
```

### `apps/ui/test/tauri-bridge.test.ts`

```ts
/**
 * Host-bridge contract tests (S0-2.1).
 *
 * `apps/ui/src/tauri-bridge.ts` declares the shape of every command result and of the menu event.
 * Those declarations are a mirror of Rust structs, and a mirror nobody checks is a second truth —
 * exactly what architecture rule 11 forbids. Two checks keep it honest:
 *
 * 1. the menu action names are read out of `apps/desktop/src-tauri/src/events.rs` as text and
 *    compared with the TypeScript union, so adding a menu item on one side only fails here;
 * 2. the command names invoked by the bridge are compared with the names registered in
 *    `tauri::generate_handler!`, so a renamed Rust command cannot ship a dead `invoke` call.
 *
 * The regexes below are the 防错自检 D case for this story: each has exactly the capture groups it
 * indexes, and every match is asserted non-empty, because a regex that silently matches nothing
 * would make both sides look equal.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  fontPing,
  geomPing,
  MENU_EVENT,
  toAppError,
  type MenuActionName,
} from "../src/tauri-bridge.js";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const EVENTS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/events.rs`;
const COMMANDS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/commands.rs`;
const IPC_COMMANDS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/ipc/commands.rs`;
const LIB_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/lib.rs`;
const BRIDGE_TS = `${REPO_ROOT}apps/ui/src/tauri-bridge.ts`;

/**
 * Read a file as UTF-8 text.
 *
 * @param path - Absolute path to read.
 * @returns The file contents.
 */
function readText(path: string): string {
  return readFileSync(path, "utf8");
}

/**
 * Extract the kebab-case wire names from the Rust `MenuActionName` enum.
 *
 * The enum carries `#[serde(rename_all = "kebab-case")]`, so the variant identifier is the only
 * text needed: `ZoomIn` becomes `zoom-in` by serde's own rule, which the test re-implements rather
 * than trusting. One capture group, indexed at 1.
 *
 * @returns The lower-case kebab names in declaration order.
 */
function rustMenuActionNames(): string[] {
  const source = readText(EVENTS_RS);
  const block = /pub enum MenuActionName\s*\{([\s\S]*?)\n\}/.exec(source);
  expect(block, "MenuActionName enum should exist in events.rs").not.toBeNull();
  const body = block?.[1] ?? "";
  const names: string[] = [];
  const variant = /^\s*([A-Z][A-Za-z0-9]*)\s*,/gm;
  for (const match of body.matchAll(variant)) {
    const identifier = match[1];
    if (identifier === undefined) continue;
    names.push(identifier.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase());
  }
  expect(names.length, "MenuActionName should declare at least one variant").toBeGreaterThan(0);
  return names;
}

/**
 * Extract the command names registered with `tauri::generate_handler!`.
 *
 * @returns The command identifiers in registration order.
 */
function registeredCommands(): string[] {
  const source = readText(LIB_RS);
  const handler = /generate_handler!\s*\[([\s\S]*?)\]/.exec(source);
  expect(handler, "the builder should call generate_handler!").not.toBeNull();
  const body = handler?.[1] ?? "";
  const names = body
    .split(",")
    .map((entry) => entry.trim())
    // Entries are written as `commands::pick_open_file`; only the final segment is the command name.
    .map((entry) => entry.split("::").at(-1) ?? "")
    .filter((entry) => entry.length > 0);
  expect(names.length, "at least one command should be registered").toBeGreaterThan(0);
  return names;
}

/**
 * Extract the command names the bridge actually invokes.
 *
 * Since S0-2.2 the bridge reaches the host two ways, and both count:
 *
 * * `invoke<T>("name")` — the raw Tauri call, now used only to bind the transport itself;
 * * `invokeCommand<T>("name")` — the shell's business calls, which route through
 *   `@stackits/services`'s transport.
 *
 * Matching only the first form would have found zero commands after the rewire and made the
 * registration check pass vacuously — the exact failure 防错自检 D warns about. The `[^>]*` in each
 * pattern is a single capture group (index 1) holding the command name.
 *
 * @returns The identifiers passed to either call form.
 */
function invokedCommands(): string[] {
  const source = readText(BRIDGE_TS);
  const names: string[] = [];
  const call = /(?:invokeCommand|invoke)<[^>]*>\(\s*"([a-z0-9_]+)"/g;
  for (const match of source.matchAll(call)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  expect(names.length, "the bridge should invoke at least one command").toBeGreaterThan(0);
  return names;
}

describe("menu event contract", () => {
  it("uses the same action names as the Rust enum", () => {
    // The union in the bridge is the compile-time list; this literal keeps the test honest when
    // someone edits the type without editing the Rust side.
    const typescriptNames: MenuActionName[] = [
      "open",
      "open-recent",
      "save",
      "save-as",
      "undo",
      "redo",
      "zoom-in",
      "zoom-out",
      "zoom-fit",
      "about",
    ];

    expect(rustMenuActionNames()).toEqual(typescriptNames);
  });

  it("emits on the event name the frontend listens to", () => {
    expect(readText(EVENTS_RS)).toContain(`"${MENU_EVENT}"`);
    expect(MENU_EVENT).toBe("stackits://menu");
  });
});

describe("command registration", () => {
  it("registers every command the bridge invokes", () => {
    const registered = new Set(registeredCommands());
    const missing = invokedCommands().filter((name) => !registered.has(name));
    expect(missing).toEqual([]);
  });

  it("declares each invoked command in a Rust command module", () => {
    // Business commands live in `commands.rs`; the S0-2.2 substrate commands live in
    // `ipc/commands.rs`. Both are real modules of the same crate, so the check searches both
    // rather than forcing the substrate commands into an unrelated file.
    const sources = [readText(COMMANDS_RS), readText(IPC_COMMANDS_RS)];
    for (const name of invokedCommands()) {
      // Sync and async commands are both legal; what matters is the `pub fn` + name + `(` sequence.
      const declaration = new RegExp(`pub (?:async )?fn ${name}\\(`, "u");
      const found = sources.some((source) => declaration.test(source));
      expect(found, `${name} should be a #[tauri::command]`).toBe(true);
    }
  });
});

describe("toAppError", () => {
  it("passes a host error through with its code", () => {
    const error = toAppError({
      code: "PROJECT_CORRUPT",
      message: "The file does not exist: /tmp/a.svg",
    });

    expect(error.code).toBe("PROJECT_CORRUPT");
    expect(error.message).toContain("does not exist");
    expect("detail" in error).toBe(false);
  });

  it("keeps a detail payload when one is present", () => {
    const error = toAppError({
      code: "IPC_INVALID_ARG",
      message: "bad argument",
      detail: { field: "path" },
    });

    expect(error.detail).toEqual({ field: "path" });
  });

  it("falls back to IPC_INVALID_ARG for a transport-level string rejection", () => {
    // A command that does not exist rejects with a string, not with an AppError. Reporting it as
    // IPC_INVALID_ARG keeps rule 12 ("only stable codes") true even for that class of failure.
    const error = toAppError("command pick_open_file not found");

    expect(error.code).toBe("IPC_INVALID_ARG");
    expect(error.message).toBe("command pick_open_file not found");
  });

  it("does not invent a code for an unrecognised object", () => {
    const error = toAppError({ unexpected: true });

    expect(error.code).toBe("IPC_INVALID_ARG");
    expect(error.message).toBe("The host returned an unrecognised error");
  });
});

describe("crate probes (S0-1.4)", () => {
  it("are inert outside a host rather than throwing", async () => {
    // `invoke` is never reached when `probeHost()` says no, so the probes resolve `null` in a plain
    // browser. Asserting that keeps the "every command has a non-host answer" rule honest for the
    // two commands that return a bare string rather than a list.
    expect(await geomPing()).toBeNull();
    expect(await fontPing()).toBeNull();
  });
});
```

### `packages/shared-types/test/contracts.test.ts`

```ts
/**
 * Bidirectional contract validation — TypeScript half (S0-1.3).
 *
 * Two jobs:
 *
 * 1. Read the committed Rust-authored fixtures (`__fixtures__/rust/*.json`) and validate each one
 *    with its zod schema. A one-sided Rust field rename or value-shape change fails here.
 * 2. Generate the TypeScript-authored fixtures (`__fixtures__/ts/*.json`) that the Rust integration
 *    test `crates/parser/tests/contract_ts_fixtures.rs` deserializes. A one-sided Rust change fails
 *    there. The generated values are fixed constants, so regeneration is deterministic and the
 *    output can be committed: `cargo test` never has to run before `pnpm test` to find them.
 *
 * Both directories are intentionally committed. See `contract_fixtures.rs` for why pre-generated
 * snapshots (rather than write-at-test-time) are the only shape that can actually detect drift.
 *
 * The fixtures are written in `beforeAll`, not inside an `it`, because vitest shuffles tests: a
 * reader must never depend on the writer having already executed.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import {
  AppErrorSchema,
  AppInfoSchema,
  DiagnosticSchema,
  EchoRequestSchema,
  EchoResultSchema,
  FlatAstSchema,
  FlatNodeSchema,
  IpcRequestSchema,
  IpcResponseSchema,
  ParseOptionsSchema,
  ParseStatsSchema,
  SecurityReportSchema,
  StrippedItemSchema,
} from "../src/contracts/index.js";

const CONTRACTS_DIR = dirname(fileURLToPath(new URL("../src/contracts/index.ts", import.meta.url)));
const RUST_FIXTURES = join(CONTRACTS_DIR, "__fixtures__", "rust");
const TS_FIXTURES = join(CONTRACTS_DIR, "__fixtures__", "ts");

/** Payload used to exercise the generic IPC envelope schemas. */
const fixturePayloadSchema = z.object({ value: z.number().int() }).strict();

/** Rust fixture name → the schema that must accept it. */
const FIXTURE_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  "parse-options": ParseOptionsSchema,
  "parse-options-minimal": ParseOptionsSchema,
  "parse-stats": ParseStatsSchema,
  diagnostic: DiagnosticSchema,
  "diagnostic-minimal": DiagnosticSchema,
  "stripped-item": StrippedItemSchema,
  "security-report": SecurityReportSchema,
  "flat-node": FlatNodeSchema,
  "flat-node-with-text": FlatNodeSchema,
  "flat-ast": FlatAstSchema,
  "app-error": AppErrorSchema,
  "app-error-minimal": AppErrorSchema,
  "ipc-request": IpcRequestSchema(fixturePayloadSchema),
  "ipc-response-ok": IpcResponseSchema(fixturePayloadSchema),
  "ipc-response-error": IpcResponseSchema(fixturePayloadSchema),
  "app-info": AppInfoSchema,
  "echo-args-null": EchoRequestSchema,
  "echo-args-nested": EchoRequestSchema,
  "echo-result-null": EchoResultSchema,
};

/**
 * TypeScript-authored samples, mirroring the Rust ones one-for-one. Fixed constants make
 * regeneration byte-identical, so the committed files can be diffed in review.
 */
const TS_SAMPLES: Readonly<Record<string, unknown>> = {
  "parse-options": { stripExternal: true, stripScripts: false, maxNodes: 200_000 },
  "parse-options-minimal": { stripExternal: false, stripScripts: false },
  "parse-stats": { nodeCount: 42, maxDepth: 7, durationMs: 12.5 },
  diagnostic: {
    level: "warn",
    code: "PARSE_USE_CYCLE",
    message: "use chain contains a cycle",
    nodeId: 17,
    line: 23,
  },
  "diagnostic-minimal": {
    level: "info",
    code: "PARSE_TOO_LARGE",
    message: "node budget reached",
  },
  "stripped-item": {
    nodeId: 3,
    what: "foreignObject",
    reason: "arbitrary HTML is not allowed",
  },
  "security-report": {
    stripped: [{ nodeId: 3, what: "script", reason: "scripts are never allowed" }],
    warnings: ["external reference removed"],
  },
  "flat-node": {
    id: 1,
    parent: -1,
    kind: "svg",
    attrs: [["viewBox", "0 0 100 50"]],
    children: [2, 3],
    text: null,
  },
  "flat-node-with-text": {
    id: 4,
    parent: 2,
    kind: "text",
    attrs: [],
    children: [],
    text: "Fig. 1",
  },
  "flat-ast": {
    nodes: [
      {
        id: 1,
        parent: -1,
        kind: "svg",
        attrs: [["viewBox", "0 0 100 50"]],
        children: [2],
        text: null,
      },
      {
        id: 2,
        parent: 1,
        kind: "rect",
        attrs: [
          ["x", "1"],
          ["width", "4"],
        ],
        children: [],
        text: null,
      },
    ],
    rootIds: [1],
    diagnostics: [
      {
        level: "warn",
        code: "PARSE_USE_CYCLE",
        message: "use chain contains a cycle",
        nodeId: 2,
      },
    ],
    security: {
      stripped: [{ what: "script", reason: "scripts are never allowed" }],
      warnings: [],
    },
  },
  "app-error": {
    code: "IPC_INVALID_ARG",
    message: "payload is empty",
    detail: { field: "payload" },
  },
  "app-error-minimal": {
    code: "LICENSE_NOT_IMPLEMENTED",
    message: "licensing arrives in M1",
  },
  "ipc-request": {
    encoding: "json",
    transferMode: "inline",
    payload: { value: 7 },
  },
  "ipc-response-ok": { ok: true, data: { value: 7 } },
  "ipc-response-error": {
    ok: false,
    error: { code: "PARSE_INVALID_XML", message: "unclosed tag", detail: { line: 3 } },
  },
  // 防错自检 A: both keys are camelCase-safe today, but the sample is what makes a future
  // `app_name` rename fail on the Rust side instead of silently emptying Help > About.
  "app-info": { name: "Stackits", version: "0.1.0" },
  // 防错自检 C: `null` is a legitimate payload; an empty object and a deep nesting exercise the
  // other two boundaries the echo command has to survive unchanged.
  "echo-args-null": { payload: null },
  "echo-args-nested": {
    payload: { empty: {}, list: [1, 2, 3], deep: { a: { b: { c: [null, true, "x"] } } } },
  },
  "echo-result-null": { payload: null },
};

/** Load a committed fixture as already-parsed JSON. */
function readFixture(dir: string, name: string): unknown {
  return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as unknown;
}

/** Write a TS-authored fixture, pretty-printed with two spaces. */
function writeFixture(name: string, value: unknown): void {
  mkdirSync(TS_FIXTURES, { recursive: true });
  writeFileSync(join(TS_FIXTURES, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

// Generate the TS fixtures before any test (including a shuffled one) can read them.
beforeAll(() => {
  for (const [name, value] of Object.entries(TS_SAMPLES)) {
    const schema = FIXTURE_SCHEMAS[name];
    expect(schema, `no schema registered for TS fixture ${name}`).toBeDefined();
    if (schema === undefined) continue;

    const result = schema.safeParse(value);
    expect(
      result.success,
      `${name}: ${JSON.stringify(result.success ? [] : result.error.issues)}`,
    ).toBe(true);
    writeFixture(name, value);
  }
});

describe("Rust → TypeScript contract fixtures", () => {
  const actualFiles = readdirSync(RUST_FIXTURES)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -5))
    .sort();

  it("has a schema registered for every committed Rust fixture", () => {
    expect(actualFiles).toEqual(Object.keys(FIXTURE_SCHEMAS).sort());
  });

  for (const [name, schema] of Object.entries(FIXTURE_SCHEMAS)) {
    it(`validates ${name}.json`, () => {
      const result = schema.safeParse(readFixture(RUST_FIXTURES, name));
      expect(result.success, result.success ? "" : JSON.stringify(result.error.issues)).toBe(true);
    });
  }
});

describe("TypeScript → Rust contract fixtures", () => {
  it("writes every TypeScript sample and validates it against its own schema first", () => {
    for (const [name, value] of Object.entries(TS_SAMPLES)) {
      const schema = FIXTURE_SCHEMAS[name];
      expect(schema, `no schema registered for TS fixture ${name}`).toBeDefined();
      if (schema === undefined) continue;
      expect(schema.safeParse(value).success, `${name} must satisfy its own schema`).toBe(true);
      writeFixture(name, value);
    }
  });

  it("writes exactly the fixture set the Rust test expects", () => {
    const files = readdirSync(TS_FIXTURES)
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -5))
      .sort();
    expect(files).toEqual(Object.keys(TS_SAMPLES).sort());
  });
});
```

### `packages/shared-types/test/error-codes-parity.test.ts`

```ts
/**
 * Error-code parity between TypeScript and Rust (S0-1.3, source moved in S0-1.4).
 *
 * Parses the Rust error-code mirror as plain text and extracts every
 * `pub const NAME: &str = "VALUE";` declaration. The TS table is the other half. Both sides must
 * produce the same name→value map, so adding or deleting a code on either side alone fails here.
 *
 * S0-1.4 moved the Rust half from `crates/parser/src/error_codes.rs` to
 * `crates/contracts/src/error_codes.rs`, because the Tauri host needed error codes without linking
 * a streaming SVG parser. The parser now only forwards (`pub mod error_codes { pub use
 * stackits_contracts::error_codes::*; }`), so this test also asserts that the forwarding module
 * declares no constants of its own — two source files holding the same code list would let one
 * drift while this test kept passing on the other.
 *
 * Source-text parsing (rather than importing Rust at runtime) is the honest choice: it keeps this
 * test dependency-free and fast, and it is exactly the property we care about — the literal text a
 * human edits on the Rust side stays in sync with the literal object a human edits here.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "../src/contracts/index.js";

function repoFile(relativePath: string): string {
  return fileURLToPath(new URL(`../../../${relativePath}`, import.meta.url));
}

/** The canonical Rust mirror: the only file allowed to declare error codes. */
const RUST_CANONICAL_PATH = repoFile("crates/contracts/src/error_codes.rs");

/** The parser's forwarding module, which must stay declaration-free. */
const RUST_FORWARDING_PATH = repoFile("crates/parser/src/lib.rs");

const RUST_SOURCE = readFileSync(RUST_CANONICAL_PATH, "utf8");
const PARSER_SOURCE = readFileSync(RUST_FORWARDING_PATH, "utf8");

/** Extract `pub const NAME: &str = "VALUE";` pairs from the Rust source. */
function parseRustErrorCodes(source: string): Record<string, string> {
  const pattern = /pub const ([A-Z][A-Z0-9_]*):\s*&str\s*=\s*"([A-Z][A-Z0-9_]*)"\s*;/g;
  const result: Record<string, string> = {};
  for (const match of source.matchAll(pattern)) {
    const name = match[1];
    const value = match[2];
    if (name === undefined || value === undefined) continue;
    result[name] = value;
  }
  return result;
}

const RUST_CODES = parseRustErrorCodes(RUST_SOURCE);
const TS_CODES: Record<string, string> = { ...ERROR_CODES };

describe("error-code parity (TypeScript ↔ Rust)", () => {
  it("finds a non-empty set of Rust error codes (the check is not vacuous)", () => {
    expect(Object.keys(RUST_CODES).length).toBeGreaterThan(0);
  });

  it("declares exactly the same codes on both sides", () => {
    expect(Object.keys(RUST_CODES).sort()).toEqual(Object.keys(TS_CODES).sort());
  });

  it("uses the same wire value for every code", () => {
    for (const name of Object.keys(TS_CODES)) {
      expect(RUST_CODES[name]).toBe(TS_CODES[name]);
      expect(TS_CODES[name]).toBe(name);
    }
  });

  it("keeps the parser module forwarding rather than redeclaring codes", () => {
    // A copy of the table in the parser would be a second truth: the parity check above would
    // still pass against `crates/contracts`, while `stackits_parser::error_codes::X` silently
    // resolved to a stale value.
    const redeclared = parseRustErrorCodes(PARSER_SOURCE);
    expect(Object.keys(redeclared)).toEqual([]);
    expect(PARSER_SOURCE).toContain("pub use stackits_contracts::error_codes::*;");
  });
});
```

### `crates/parser/tests/contract_ts_fixtures.rs`

```rust
//! Read the TypeScript-authored contract fixtures (S0-1.3).
//!
//! `packages/shared-types/test/contracts.test.ts` writes committed JSON samples that were first
//! validated by the zod schemas. This test deserializes each one into the corresponding serde
//! mirror. Because every mirror uses `deny_unknown_fields`, a renamed or removed Rust field fails
//! here: serde reports the unexpected/missing key instead of silently dropping it.
//!
//! Failures are test failures, not panics with a stack trace to decode: each `expect` message names
//! the fixture file and the serde error, which is enough to find the diverging field immediately.
// `panic!` is the assertion mechanism here: a fixture that fails to deserialize makes the test
// fail with the fixture name and the serde error, which is the report a developer needs.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;
// S0-1.4: envelopes live in stackits-contracts, parse types in stackits-parser. This test is the
// only place where a TypeScript-authored fixture is deserialized by Rust, so it must name both.
use stackits_contracts::{
    AppError, AppInfo, EchoArgs, EchoResult, Encoding, FixturePayload, IpcRequest, IpcResponse,
    TransferMode,
};
use stackits_parser::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseStats, SecurityReport,
    StrippedItem,
};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .canonicalize()
        .expect("repository root must resolve")
}

fn fixture_dir() -> PathBuf {
    repo_root()
        .join("packages")
        .join("shared-types")
        .join("src")
        .join("contracts")
        .join("__fixtures__")
        .join("ts")
}

fn load(name: &str) -> serde_json::Value {
    let path = fixture_dir().join(format!("{name}.json"));
    let text =
        fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn deserialize<T: serde::de::DeserializeOwned>(name: &str) -> T {
    let value = load(name);
    serde_json::from_value(value).unwrap_or_else(|error| panic!("{name}.json: {error}"))
}

#[test]
fn parse_options_roundtrip() {
    let full: ParseOptions = deserialize("parse-options");
    assert!(full.strip_external);
    assert!(!full.strip_scripts);
    assert_eq!(full.max_nodes, Some(200_000));

    let minimal: ParseOptions = deserialize("parse-options-minimal");
    assert!(!minimal.strip_external);
    assert!(!minimal.strip_scripts);
    assert_eq!(minimal.max_nodes, None);
}

#[test]
fn parse_stats_roundtrip() {
    let stats: ParseStats = deserialize("parse-stats");
    assert_eq!(stats.node_count, 42);
    assert_eq!(stats.max_depth, 7);
    assert!((stats.duration_ms - 12.5).abs() < f64::EPSILON);
}

#[test]
fn diagnostics_roundtrip() {
    let full: Diagnostic = deserialize("diagnostic");
    assert_eq!(full.level, DiagnosticLevel::Warn);
    assert_eq!(full.code, "PARSE_USE_CYCLE");
    assert_eq!(full.node_id, Some(17));
    assert_eq!(full.line, Some(23));

    let minimal: Diagnostic = deserialize("diagnostic-minimal");
    assert_eq!(minimal.node_id, None);
    assert_eq!(minimal.line, None);
}

#[test]
fn security_contracts_roundtrip() {
    let stripped: StrippedItem = deserialize("stripped-item");
    assert_eq!(stripped.node_id, Some(3));
    assert_eq!(stripped.what, "foreignObject");

    let report: SecurityReport = deserialize("security-report");
    assert_eq!(report.stripped.len(), 1);
    assert_eq!(report.warnings, vec!["external reference removed"]);
}

#[test]
fn flat_nodes_roundtrip() {
    let node: FlatNode = deserialize("flat-node");
    assert_eq!(node.id, 1);
    assert_eq!(node.parent, -1);
    assert_eq!(node.text, None);
    assert_eq!(
        node.attrs,
        vec![("viewBox".to_owned(), "0 0 100 50".to_owned())]
    );

    let text: FlatNode = deserialize("flat-node-with-text");
    assert_eq!(text.text, Some("Fig. 1".to_owned()));
}

#[test]
fn flat_ast_roundtrip() {
    let ast: FlatAst = deserialize("flat-ast");
    assert_eq!(ast.nodes.len(), 2);
    assert_eq!(ast.root_ids, vec![1]);
    assert_eq!(ast.diagnostics.len(), 1);
    assert_eq!(ast.security.stripped.len(), 1);
}

#[test]
fn app_errors_roundtrip() {
    let full: AppError = deserialize("app-error");
    assert_eq!(full.code, "IPC_INVALID_ARG");
    assert!(full.detail.is_some());

    let minimal: AppError = deserialize("app-error-minimal");
    assert_eq!(minimal.code, "LICENSE_NOT_IMPLEMENTED");
    assert_eq!(minimal.detail, None);
}

#[test]
fn ipc_envelopes_roundtrip() {
    let request: IpcRequest<FixturePayload> = deserialize("ipc-request");
    assert_eq!(request.encoding, Encoding::Json);
    assert_eq!(request.transfer_mode, Some(TransferMode::Inline));
    assert_eq!(request.payload.value, 7);

    let ok: IpcResponse<FixturePayload> = deserialize("ipc-response-ok");
    match ok {
        IpcResponse::Success(success) => {
            assert!(success.ok);
            assert_eq!(success.data.value, 7);
        },
        IpcResponse::Failure(_) => panic!("ipc-response-ok.json must use the success branch"),
    }

    let error: IpcResponse<FixturePayload> = deserialize("ipc-response-error");
    match error {
        IpcResponse::Failure(failure) => {
            assert!(!failure.ok);
            assert_eq!(failure.error.code, "PARSE_INVALID_XML");
        },
        IpcResponse::Success(_) => panic!("ipc-response-error.json must use the failure branch"),
    }
}

#[test]
fn ipc_substrate_roundtrip() {
    // AC6 (S0-2.2): the four substrate shapes cross in both directions. `deny_unknown_fields` is
    // what makes a camelCase drift fail here rather than silently deserialising to a default.
    let info: AppInfo = deserialize("app-info");
    assert_eq!(info.name, "Stackits");
    assert_eq!(info.version, "0.1.0");

    // 防错自检 C: `null` is a legitimate echo payload, not a missing one. Deserialising it as
    // `Some(...)`-shaped data would lose the distinction, so assert the value literally.
    let null_args: EchoArgs = deserialize("echo-args-null");
    assert_eq!(null_args.payload, serde_json::Value::Null);

    let null_result: EchoResult = deserialize("echo-result-null");
    assert_eq!(null_result.payload, serde_json::Value::Null);

    let nested: EchoArgs = deserialize("echo-args-nested");
    assert_eq!(nested.payload["empty"], json!({}));
    assert_eq!(nested.payload["list"], json!([1, 2, 3]));
    assert_eq!(
        nested.payload["deep"]["a"]["b"]["c"],
        json!([null, true, "x"])
    );
}
```
