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

/// `.stackits` container metadata. Mirror of `ManifestSchema` (S0-4.2, ADR 0010).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    /// Container format version. Must be 1; checked at the command boundary.
    pub format_version: u32,
    /// Stable id of the contained document; must match `document.json.id`.
    pub document_id: String,
    /// ISO-8601 creation timestamp.
    pub created_at: String,
    /// Writer version, for diagnostics only — never branched on (rule 12).
    pub app_version: String,
    /// Number of binary assets in the archive.
    pub asset_count: usize,
}

/// A byte range inside a raw frame body. Mirror of `ByteRangeSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ByteRange {
    /// Asset id, or `original.svg`.
    pub id: String,
    /// MIME type of the stored bytes.
    pub mime_type: String,
    /// Offset from the start of the raw frame body.
    pub offset: usize,
    /// Number of bytes at `offset`.
    pub length: usize,
}

/// How to slice a raw frame body. Mirror of `ProjectFrameHeaderSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectFrameHeader {
    /// Container metadata.
    pub manifest: Manifest,
    /// Length of the `document.json` slice at the start of the body.
    pub document_byte_length: usize,
    /// Asset byte ranges, in body order.
    pub assets: Vec<ByteRange>,
    /// Optional embedded original SVG.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub original_svg: Option<ByteRange>,
}

/// Metadata prefixed to a raw save payload: `[u32 LE metaLen][UTF-8 JSON meta][body]`.
///
/// The path and frame header travel inside the byte payload, never as HTTP headers: a Windows
/// path with non-ASCII characters cannot be represented in a browser `Headers` ByteString.
/// Mirror of `SaveFrameMetaSchema` in `@stackits/shared-types`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveFrameMeta {
    /// Absolute destination path chosen by the save dialog.
    pub path: String,
    /// How to slice the body that follows this metadata.
    pub header: ProjectFrameHeader,
}

/// Result half of `load_stackits_file`, prepended with a 4-byte little-endian header length.
/// The frontend slices this into views; no JSON encoding of document bytes ever occurs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectFrame {
    /// JSON header describing the body.
    pub header: ProjectFrameHeader,
    /// Raw `document.json` bytes.
    pub document: Vec<u8>,
    /// Asset payloads, aligned with `header.assets`.
    pub assets: Vec<Vec<u8>>,
    /// Raw original SVG bytes, when present.
    pub original_svg: Option<Vec<u8>>,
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
