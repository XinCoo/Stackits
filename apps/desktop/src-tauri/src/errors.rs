//! The single error shape used across the Tauri boundary.
//!
//! Architecture rule 12: a cross-language error is a *stable code* plus a human-readable message,
//! and the frontend must never parse the message to decide what happened. There is therefore
//! exactly one error struct in the project — `stackits_parser::contracts::AppError`, the Rust mirror
//! of the TypeScript `AppErrorSchema` — and this module only supplies a constructor for it.
//!
//! Building a second error type here (a `thiserror` enum, a `Result<T, String>`) would be the
//! easiest way to drift from the contract: the frontend switch on `code` would silently stop
//! matching after the first rename. So every fallible Tauri command returns `Result<T, AppError>`.

use serde::Serialize;
use stackits_parser::contracts::AppError;

/// Re-exported so command modules import one path instead of two.
pub use stackits_parser::error_codes;

/// Build an [`AppError`] with no diagnostic payload.
///
/// `code` is expected to be one of the constants in [`error_codes`]. It is typed as `&str` rather
/// than an enum because the codes are a *string* contract with TypeScript; a Rust enum would need a
/// conversion at every call site and would tempt someone to add a variant that the TS table does
/// not have.
#[must_use]
pub fn app_error(code: &str, message: impl Into<String>) -> AppError {
    AppError {
        code: code.to_string(),
        message: message.into(),
        detail: None,
    }
}

/// Build an [`AppError`] carrying a structured, serialisable detail payload.
///
/// # Errors
///
/// Returns an `AppError` with [`error_codes::IPC_INVALID_ARG`] when `detail` cannot be serialised,
/// because a detail that cannot cross IPC is a programming mistake that must not be swallowed.
pub fn app_error_with_detail<D: Serialize>(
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
            code: error_codes::IPC_INVALID_ARG.to_string(),
            message: format!("The error detail could not be serialised: {error}"),
            detail: None,
        },
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn builds_a_code_and_message() {
        let error = app_error(error_codes::IPC_INVALID_ARG, "bad argument");
        assert_eq!(error.code, "IPC_INVALID_ARG");
        assert_eq!(error.message, "bad argument");
        assert_eq!(error.detail, None);
    }

    /// The wire shape is what the frontend switches on, so assert it literally rather than trusting
    /// the derive: a renamed field here would break every TypeScript caller at runtime.
    #[test]
    fn serialises_to_the_contract_shape() {
        let error = app_error(error_codes::PROJECT_CORRUPT, "missing");
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "code": "PROJECT_CORRUPT", "message": "missing" })
        );
    }

    #[test]
    fn detail_is_kept_when_provided() {
        let error = app_error_with_detail(
            error_codes::PARSE_INVALID_XML,
            "bad xml",
            &serde_json::json!({ "line": 12 }),
        );
        assert_eq!(error.detail, Some(serde_json::json!({ "line": 12 })));
    }
}
