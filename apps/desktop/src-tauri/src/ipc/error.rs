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
