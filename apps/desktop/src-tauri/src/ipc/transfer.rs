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
