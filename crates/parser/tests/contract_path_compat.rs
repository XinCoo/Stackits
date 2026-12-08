//! Path compatibility for the contract layer (S0-1.4, AC2).
//!
//! S0-1.4 moved the IPC envelopes out of `stackits-parser` into `stackits-contracts`. Every
//! `use stackits_parser::contracts::AppError;` in the Tauri host predates that move and must keep
//! compiling, so the parser forwards rather than copies.
//!
//! This test is the compiler's guard rail, written as code: it names the old paths explicitly and
//! asserts the forwarded items are the *same types* as the ones in `stackits-contracts`. A
//! hand-written wrapper struct would satisfy a mere `use` but fail the type identity checks below —
//! which is the failure mode that matters, because two nominally different `AppError`s would
//! serialize identically and be rejected only when someone tried to pass one where the other was
//! expected.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use stackits_contracts::AppError as ContractsAppError;
use stackits_contracts::Encoding as ContractsEncoding;
use stackits_contracts::IpcResponse as ContractsIpcResponse;
use stackits_contracts::TransferMode as ContractsTransferMode;
use stackits_parser::contracts::AppError as ParserAppError;
use stackits_parser::contracts::Encoding as ParserEncoding;
use stackits_parser::contracts::IpcFailure as ParserIpcFailure;
use stackits_parser::contracts::IpcRequest as ParserIpcRequest;
use stackits_parser::contracts::IpcResponse as ParserIpcResponse;
use stackits_parser::contracts::IpcSuccess as ParserIpcSuccess;
use stackits_parser::contracts::TransferMode as ParserTransferMode;
use stackits_parser::error_codes as ParserErrorCodes;

/// Assigns a value of one type to a binding whose type is the other. Compiles only if they are the
/// same type — no coercion, no wrapper, no `as`.
fn same_type<T>(value: T) -> T {
    value
}

#[test]
fn app_error_paths_are_one_type() {
    let from_contracts: ContractsAppError = ContractsAppError {
        code: stackits_contracts::error_codes::PROJECT_CORRUPT.to_owned(),
        message: "missing".to_owned(),
        detail: None,
    };
    let from_parser: ParserAppError = same_type(from_contracts.clone());
    let back: ContractsAppError = same_type(from_parser);
    assert_eq!(back, from_contracts);
    assert_eq!(back.code, stackits_contracts::error_codes::PROJECT_CORRUPT);
}

#[test]
fn error_code_constants_are_the_same_values() {
    // The forwarding module must surface the contract crate's constants, not a copy. Comparing the
    // strings catches a divergence that type identity cannot.
    assert_eq!(
        ParserErrorCodes::IPC_INVALID_ARG,
        stackits_contracts::error_codes::IPC_INVALID_ARG
    );
    assert_eq!(
        ParserErrorCodes::LICENSE_NOT_IMPLEMENTED,
        stackits_contracts::error_codes::LICENSE_NOT_IMPLEMENTED
    );
    assert_eq!(ParserErrorCodes::PROJECT_INTEGRITY, "PROJECT_INTEGRITY");
}

#[test]
fn encoding_and_transfer_mode_paths_are_one_type() {
    let encoding: ParserEncoding = same_type(ContractsEncoding::Json);
    let _: ContractsEncoding = same_type(encoding);
    let mode: ParserTransferMode = same_type(ContractsTransferMode::Chunked);
    let _: ContractsTransferMode = same_type(mode);
}

#[test]
fn response_envelope_paths_are_one_type() {
    let success: ParserIpcResponse<stackits_contracts::FixturePayload> =
        same_type(ContractsIpcResponse::Success(ParserIpcSuccess {
            ok: true,
            data: stackits_contracts::FixturePayload { value: 3 },
        }));
    let json = serde_json::to_string(&success).expect("success envelope serializes");
    assert_eq!(json, r#"{"ok":true,"data":{"value":3}}"#);

    let failure: ParserIpcResponse<stackits_contracts::FixturePayload> =
        same_type(ContractsIpcResponse::Failure(ParserIpcFailure {
            ok: false,
            error: ParserAppError {
                code: stackits_contracts::error_codes::IPC_INVALID_ARG.to_owned(),
                message: "bad".to_owned(),
                detail: None,
            },
        }));
    let json = serde_json::to_string(&failure).expect("failure envelope serializes");
    assert_eq!(
        json,
        r#"{"ok":false,"error":{"code":"IPC_INVALID_ARG","message":"bad"}}"#
    );
}

#[test]
fn request_envelope_path_round_trips() {
    let request: ParserIpcRequest<stackits_contracts::FixturePayload> = ParserIpcRequest {
        encoding: ParserEncoding::Json,
        transfer_mode: Some(ParserTransferMode::Inline),
        payload: stackits_contracts::FixturePayload { value: 9 },
    };
    let text = serde_json::to_string(&request).expect("request serializes");
    assert_eq!(
        text,
        r#"{"encoding":"json","transferMode":"inline","payload":{"value":9}}"#
    );
}
