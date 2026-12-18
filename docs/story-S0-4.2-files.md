# Story S0-4.2 磁盘持久化 交付文件

> 本文件由 `node scripts/bundle-story-s0-4-2.mjs` 从仓库实际文件生成，请勿手工编辑。
> 分层顺序：跨语言契约 → Rust 镜像 → core 帧与水合 → 宿主 ZIP/IPC → 前端 Worker → 测试 → 性能证据 → 设计记录。

## 1. 跨语言契约：zod 唯一源、错误码、双向 fixtures

### `packages/shared-types/src/contracts/project.ts`

```ts
/**
 * `.stackits` container contract (S0-4.2).
 *
 * The 50 MB document never crosses IPC as a JSON string. A Web Worker builds the UTF-8 bytes of
 * `document.json`, transfers the `ArrayBuffer` to the main thread, and the main thread passes it
 * to Tauri as the WHOLE raw invoke payload (`invoke(cmd, new Uint8Array(buf))`). Passing `{ bytes }`
 * instead would make `@tauri-apps/api` JSON-encode it into a number array — many copies and a
 * guaranteed long task — so metadata travels inside the same byte payload as a
 * `[u32 LE metaLen][UTF-8 JSON meta][body]` prefix ({@link SaveFrameMetaSchema}). HTTP headers
 * cannot carry a non-ASCII Windows path, which is why they are deliberately not used here.
 *
 * Frame layout (both directions):
 *
 * ```
 * [ document.json bytes ][ asset bytes... ][ original.svg bytes ]
 * ```
 *
 * `ProjectFrameHeader.documentByteLength` and each `ByteRange` offset (relative to the start of
 * the frame body) are the only way to slice it. On the Rust → JS return path the same body is
 * prefixed with a 4-byte little-endian header length plus the JSON-encoded header (also on the
 * save path, where the header is wrapped in `SaveFrameMeta`), and returned as
 * `tauri::ipc::Response::new(Vec<u8>)` (resolves to an `ArrayBuffer` on the frontend).
 *
 * All four JSON-serializable shapes here have serde mirrors in `crates/contracts/src/lib.rs`;
 * `deny_unknown_fields` on both sides is what makes a camelCase drift fail instead of silently
 * defaulting (防错自检 A).
 */

import { z } from "zod";

/** `manifest.json` — container-level metadata, distinct from the document's `schemaVersion`. */
export const ManifestSchema = z
  .object({
    /** Container format version. Independent of `document.json.schemaVersion` (currently 2). */
    formatVersion: z.literal(1),
    /** Stable id of the contained document; must match `document.json.id`. */
    documentId: z.string().min(1),
    /** ISO-8601 creation timestamp. */
    createdAt: z.string().min(1),
    /** Semver of the writer, for diagnostics only — never used to branch (rule 12). */
    appVersion: z.string().min(1),
    /** Number of binary assets stored under `assets/`. */
    assetCount: z.number().int().nonnegative(),
  })
  .strict();

/** Wire type of {@link ManifestSchema}. */
export type Manifest = z.infer<typeof ManifestSchema>;

/** A byte range in a raw frame body. Offsets are relative to the start of that body. */
export const ByteRangeSchema = z
  .object({
    id: z.string().min(1),
    mimeType: z.string().min(1),
    offset: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
  })
  .strict();

/** Wire type of {@link ByteRangeSchema}. */
export type ByteRange = z.infer<typeof ByteRangeSchema>;

/**
 * How to slice a raw frame body. Wrapped in {@link SaveFrameMetaSchema} on save, and prepended
 * directly to the returned `ArrayBuffer` on load.
 */
export const ProjectFrameHeaderSchema = z
  .object({
    manifest: ManifestSchema,
    documentByteLength: z.number().int().nonnegative(),
    assets: z.array(ByteRangeSchema),
    /** Optional embedded original SVG (`original.svg`); absent when the document had none. */
    originalSvg: ByteRangeSchema.optional(),
  })
  .strict();

/** Wire type of {@link ProjectFrameHeaderSchema}. */
export type ProjectFrameHeader = z.infer<typeof ProjectFrameHeaderSchema>;

/** One binary asset carried in a save request before it is sliced into a frame body. */
export const AssetPayloadSchema = z
  .object({
    id: z.string().min(1),
    mimeType: z.string().min(1),
    bytes: z.instanceof(Uint8Array),
  })
  .strict();

/** Wire type of {@link AssetPayloadSchema}. */
export type AssetPayload = z.infer<typeof AssetPayloadSchema>;

/** TS-facing save request. Decomposed into a raw body + header before crossing IPC. */
export const SaveStackitsRequestSchema = z
  .object({
    path: z.string().min(1),
    header: ProjectFrameHeaderSchema,
    document: z.instanceof(Uint8Array),
    assets: z.array(AssetPayloadSchema),
    originalSvg: z.instanceof(Uint8Array).optional(),
  })
  .strict();

/** Wire type of {@link SaveStackitsRequestSchema}. */
export type SaveStackitsRequest = z.infer<typeof SaveStackitsRequestSchema>;

/** TS-facing load response. The worker decodes it from the returned `ArrayBuffer`. */
export const LoadStackitsResponseSchema = z
  .object({
    header: ProjectFrameHeaderSchema,
    document: z.instanceof(Uint8Array),
    assets: z.array(AssetPayloadSchema),
    originalSvg: z.instanceof(Uint8Array).optional(),
  })
  .strict();

/** Wire type of {@link LoadStackitsResponseSchema}. */
export type LoadStackitsResponse = z.infer<typeof LoadStackitsResponseSchema>;

/**
 * Metadata prefix of a raw save payload: `[u32 LE metaLen][UTF-8 JSON meta][body]`.
 *
 * Keeping the path here (rather than in an HTTP header) is what lets a Chinese Windows path reach
 * Rust unchanged — browser `Headers` are restricted to the ByteString character set.
 */
export const SaveFrameMetaSchema = z
  .object({
    path: z.string().min(1),
    header: ProjectFrameHeaderSchema,
  })
  .strict();

/** Wire type of {@link SaveFrameMetaSchema}. */
export type SaveFrameMeta = z.infer<typeof SaveFrameMetaSchema>;

/** IPC command names, validated by the transport as snake_case (防错自检 A). */
export const PROJECT_IO_COMMANDS = Object.freeze({
  save: "save_stackits_file",
  load: "load_stackits_file",
} as const);
```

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
  PARSE_EMPTY_INPUT: "PARSE_EMPTY_INPUT",
  PARSE_NOT_SVG: "PARSE_NOT_SVG",
  PARSE_USE_CYCLE: "PARSE_USE_CYCLE",
  PARSE_TOO_LARGE: "PARSE_TOO_LARGE",
  PROJECT_INTEGRITY: "PROJECT_INTEGRITY",
  PROJECT_CORRUPT: "PROJECT_CORRUPT",
  PROJECT_VERSION_UNSUPPORTED: "PROJECT_VERSION_UNSUPPORTED",
  PROJECT_IO: "PROJECT_IO",
  PROJECT_INVALID_ARCHIVE: "PROJECT_INVALID_ARCHIVE",
  PROJECT_MANIFEST_UNSUPPORTED: "PROJECT_MANIFEST_UNSUPPORTED",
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

### `packages/shared-types/src/contracts/index.ts`

```ts
/**
 * Cross-language contract barrel (S0-1.3).
 *
 * Importers should use this module rather than reaching into individual contract files: it is the
 * stable boundary, and the fixture generator pins this exact export surface.
 */

export * from "./parse.js";
export * from "./ipc.js";
export * from "./error-codes.js";
export * from "./encoding.js";
export * from "./project.js";
```

### `packages/shared-types/src/contracts/__fixtures__/rust/project-frame-header.json`

```json
{
  "manifest": {
    "formatVersion": 1,
    "documentId": "doc-fixture",
    "createdAt": "2026-12-18T00:00:00.000Z",
    "appVersion": "0.0.0-test",
    "assetCount": 1
  },
  "documentByteLength": 128,
  "assets": [
    {
      "id": "asset-0",
      "mimeType": "image/png",
      "offset": 128,
      "length": 64
    }
  ],
  "originalSvg": {
    "id": "original.svg",
    "mimeType": "image/svg+xml",
    "offset": 192,
    "length": 256
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/project-frame-header.json`

```json
{
  "manifest": {
    "formatVersion": 1,
    "documentId": "doc-fixture",
    "createdAt": "2026-12-18T00:00:00.000Z",
    "appVersion": "0.0.0-test",
    "assetCount": 1
  },
  "documentByteLength": 128,
  "assets": [
    {
      "id": "asset-0",
      "mimeType": "image/png",
      "offset": 128,
      "length": 64
    }
  ],
  "originalSvg": {
    "id": "original.svg",
    "mimeType": "image/svg+xml",
    "offset": 192,
    "length": 256
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/save-frame-meta.json`

```json
{
  "path": "C:\\Users\\中文\\实验.stackits",
  "header": {
    "manifest": {
      "formatVersion": 1,
      "documentId": "doc-fixture",
      "createdAt": "2026-12-18T00:00:00.000Z",
      "appVersion": "0.0.0-test",
      "assetCount": 1
    },
    "documentByteLength": 128,
    "assets": [
      {
        "id": "asset-0",
        "mimeType": "image/png",
        "offset": 128,
        "length": 64
      }
    ],
    "originalSvg": {
      "id": "original.svg",
      "mimeType": "image/svg+xml",
      "offset": 192,
      "length": 256
    }
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/save-frame-meta.json`

```json
{
  "path": "C:\\Users\\中文\\实验.stackits",
  "header": {
    "manifest": {
      "formatVersion": 1,
      "documentId": "doc-fixture",
      "createdAt": "2026-12-18T00:00:00.000Z",
      "appVersion": "0.0.0-test",
      "assetCount": 1
    },
    "documentByteLength": 128,
    "assets": [
      {
        "id": "asset-0",
        "mimeType": "image/png",
        "offset": 128,
        "length": 64
      }
    ],
    "originalSvg": {
      "id": "original.svg",
      "mimeType": "image/svg+xml",
      "offset": 192,
      "length": 256
    }
  }
}
```

## 2. Rust serde 镜像：IPC 信封与稳定错误码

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
/// The source contains no document element at all (empty or whitespace-only input).
pub const PARSE_EMPTY_INPUT: &str = "PARSE_EMPTY_INPUT";
/// The document element is not `<svg>`.
pub const PARSE_NOT_SVG: &str = "PARSE_NOT_SVG";
/// A `<use>` chain contains a cycle.
pub const PARSE_USE_CYCLE: &str = "PARSE_USE_CYCLE";
/// The parsed node count exceeds `ParseOptions::max_nodes`.
pub const PARSE_TOO_LARGE: &str = "PARSE_TOO_LARGE";
/// A stored document failed a structural integrity check.
pub const PROJECT_INTEGRITY: &str = "PROJECT_INTEGRITY";
/// A stored document declares a `schemaVersion` this build cannot read.
///
/// Distinct from `PROJECT_CORRUPT`: the bytes are well formed and the version is understood as a
/// number, it is just not one of ours (schema v1 is rejected, not migrated -- ADR 0008).
pub const PROJECT_VERSION_UNSUPPORTED: &str = "PROJECT_VERSION_UNSUPPORTED";
/// A stored document is not decodable at all.
pub const PROJECT_CORRUPT: &str = "PROJECT_CORRUPT";
/// A filesystem or ZIP operation failed while reading/writing a `.stackits` file.
pub const PROJECT_IO: &str = "PROJECT_IO";
/// The central directory or entry framing of a `.stackits` ZIP is invalid.
pub const PROJECT_INVALID_ARCHIVE: &str = "PROJECT_INVALID_ARCHIVE";
/// `manifest.json` is missing, malformed, or declares an unsupported `formatVersion`.
pub const PROJECT_MANIFEST_UNSUPPORTED: &str = "PROJECT_MANIFEST_UNSUPPORTED";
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

## 3. core：帧编解码、摊平/水合与公共导出

### `packages/core/src/model/project-io.ts`

```ts
/**
 * `.stackits` document serialisation and raw-frame helpers (S0-4.2, ADR 0008/0010).
 *
 * Two representations of the same document exist, deliberately:
 *
 * - `DocumentModel.nodes` is a runtime id-keyed table (optionally backed by the S0-4.1b buckets).
 * - `PersistedDocument.nodes` is a flat ARRAY (ADR 0008 Decision 4). Array order carries no meaning;
 *   paint order lives only in `Layer.childIds` / `GroupNode.childIds`.
 *
 * Keeping the persisted shape free of bucket layout means a future runtime change needs no schema
 * migration. `deserializeDocument` deliberately returns a plain-record-backed model (no `NODE_TABLE`
 * capability) — rule 1 says the model is the truth, the table is only an implementation detail.
 *
 * The byte-frame helpers below are pure and shared by the Worker (save) and the bridge (load) so
 * that both directions slice the same layout. Large byte payloads are transferred as `ArrayBuffer`
 * ownership, never JSON-encoded: see `packages/shared-types/src/contracts/project.ts` for the wire
 * contract and `docs/adr/0010-stackits-container.md` for the rationale.
 */

import type {
  AssetPayload,
  ByteRange,
  DocumentModel,
  Manifest,
  NodeId,
  ProjectFrameHeader,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, ProjectFrameHeaderSchema } from "@stackits/shared-types";

import { hydrateNodeTable, flattenNodeTable } from "./node-table.js";

/** Process-level error for a document that cannot be interpreted. Never used for content warnings. */
export class ProjectDocumentError extends Error {
  public constructor(
    public readonly code: "PROJECT_VERSION_UNSUPPORTED" | "PROJECT_CORRUPT",
    message: string,
  ) {
    super(message);
    this.name = "ProjectDocumentError";
  }
}

/** `document.json` payload: the on-disk shape of a document schema v2. */
export interface PersistedDocument extends Omit<DocumentModel, "nodes"> {
  nodes: SceneNode[];
}

/** Result of reading a document back: the model plus content-level diagnostics (rule H). */
export interface DeserializeResult {
  document: DocumentModel;
  /** Ids that were skipped (empty or duplicate); surfaced as warnings, not thrown. */
  skipped: string[];
}

/**
 * Convert the runtime model into its persisted shape.
 *
 * The returned object shares every node object with the input (no deep copy): cleanup undo relies
 * on structural sharing (rule 5), and a 200k-node deep copy would breach the UI budget. Only the
 * node CONTAINER is newly allocated.
 */
export function serializeDocument(document: DocumentModel): PersistedDocument {
  const flat = flattenNodeTable(document.nodes);
  return { ...document, nodes: Object.values(flat) };
}

/**
 * Rebuild a runtime model from `document.json`.
 *
 * A schema version this build cannot read is a hard failure with a stable code (rule 12); invalid
 * or duplicate node ids are content warnings and are dropped instead of aborting the load (rule H,
 * 防错自检 C).
 */
export function deserializeDocument(payload: PersistedDocument): DeserializeResult {
  if (payload.schemaVersion !== DOCUMENT_SCHEMA_VERSION) {
    throw new ProjectDocumentError(
      "PROJECT_VERSION_UNSUPPORTED",
      `document.json schemaVersion ${String(payload.schemaVersion)} is not supported (expected ${String(DOCUMENT_SCHEMA_VERSION)})`,
    );
  }

  const record: Record<NodeId, SceneNode> = {};
  const skipped: string[] = [];
  for (const node of payload.nodes) {
    if (node === null || typeof node !== "object" || typeof node.id !== "string") {
      skipped.push("<invalid>");
      continue;
    }
    if (node.id.length === 0) {
      skipped.push("<empty>");
      continue;
    }
    if (record[node.id] !== undefined) {
      skipped.push(node.id);
      continue;
    }
    record[node.id] = node;
  }

  const table = hydrateNodeTable(record);
  return {
    document: { ...payload, nodes: table.view },
    skipped,
  };
}

/** Build the small JSON header that describes a raw frame body. */
export function buildFrameHeader(
  manifest: Manifest,
  documentByteLength: number,
  assets: readonly AssetPayload[],
  originalSvgByteLength?: number,
): ProjectFrameHeader {
  let offset = documentByteLength;
  const ranges: ByteRange[] = assets.map((asset) => {
    const range: ByteRange = {
      id: asset.id,
      mimeType: asset.mimeType,
      offset,
      length: asset.bytes.byteLength,
    };
    offset += asset.bytes.byteLength;
    return range;
  });
  const originalSvg: ByteRange | undefined =
    originalSvgByteLength === undefined
      ? undefined
      : { id: "original.svg", mimeType: "image/svg+xml", offset, length: originalSvgByteLength };

  return {
    manifest,
    documentByteLength,
    assets: ranges,
    ...(originalSvg === undefined ? {} : { originalSvg }),
  };
}

/**
 * Concatenate a save request into one raw body.
 *
 * Fast path: with no assets and no original SVG the document bytes are returned BY REFERENCE — no
 * allocation and no copy, which is what keeps the 50 MB benchmark honest. The header still travels
 * in the save-frame prefix ({@link encodeSaveFrame}), so nothing is lost by skipping the frame here.
 */
export function encodeFrameBytes(
  header: ProjectFrameHeader,
  document: Uint8Array,
  assets: readonly AssetPayload[],
  originalSvg?: Uint8Array,
): Uint8Array {
  if (header.documentByteLength !== document.byteLength) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      `frame header says ${String(header.documentByteLength)} document bytes, got ${String(document.byteLength)}`,
    );
  }
  if (header.assets.length !== assets.length) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      `frame header says ${String(header.assets.length)} assets, got ${String(assets.length)}`,
    );
  }
  for (let index = 0; index < assets.length; index += 1) {
    const range = header.assets[index];
    const asset = assets[index];
    if (range === undefined || asset === undefined) continue;
    if (range.id !== asset.id || range.length !== asset.bytes.byteLength) {
      throw new ProjectDocumentError(
        "PROJECT_CORRUPT",
        `asset range ${String(index)} disagrees with payload`,
      );
    }
  }

  if (assets.length === 0 && originalSvg === undefined) return document;

  const total =
    document.byteLength +
    assets.reduce((sum, asset) => sum + asset.bytes.byteLength, 0) +
    (originalSvg?.byteLength ?? 0);
  const body = new Uint8Array(total);
  let cursor = 0;
  body.set(document, cursor);
  cursor += document.byteLength;
  for (const asset of assets) {
    body.set(asset.bytes, cursor);
    cursor += asset.bytes.byteLength;
  }
  if (originalSvg !== undefined) body.set(originalSvg, cursor);
  return body;
}

/**
 * Slice a Rust-produced `[u32 LE header length][JSON header][body]` buffer.
 *
 * Every returned `Uint8Array` is a VIEW onto the original `ArrayBuffer` — no copies. This is the
 * load-side counterpart of the Worker's transfer: ownership moved once, then all slices are free.
 */
export function decodeFrameBuffer(buffer: ArrayBuffer): {
  header: ProjectFrameHeader;
  document: Uint8Array;
  assets: AssetPayload[];
  originalSvg?: Uint8Array;
} {
  if (buffer.byteLength < 4) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      "frame buffer shorter than its length prefix",
    );
  }
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  if (headerLength === 0 || 4 + headerLength > buffer.byteLength) {
    throw new ProjectDocumentError("PROJECT_CORRUPT", "frame header length is out of range");
  }
  const json = new TextDecoder("utf-8").decode(new Uint8Array(buffer, 4, headerLength));
  const header = ProjectFrameHeaderSchema.parse(JSON.parse(json));
  const bodyStart = 4 + headerLength;
  const bodyEnd = buffer.byteLength - bodyStart;
  if (header.documentByteLength > bodyEnd) {
    throw new ProjectDocumentError("PROJECT_CORRUPT", "documentByteLength exceeds frame body");
  }

  const document = new Uint8Array(buffer, bodyStart, header.documentByteLength);
  const assets: AssetPayload[] = header.assets.map((range) => {
    if (range.offset + range.length > bodyEnd) {
      throw new ProjectDocumentError(
        "PROJECT_CORRUPT",
        `asset range ${range.id} exceeds frame body`,
      );
    }
    return {
      id: range.id,
      mimeType: range.mimeType,
      bytes: new Uint8Array(buffer, bodyStart + range.offset, range.length),
    };
  });
  const originalSvgRange = header.originalSvg;
  if (
    originalSvgRange !== undefined &&
    originalSvgRange.offset + originalSvgRange.length > bodyEnd
  ) {
    throw new ProjectDocumentError("PROJECT_CORRUPT", "original.svg range exceeds frame body");
  }

  return {
    header,
    document,
    assets,
    ...(originalSvgRange === undefined
      ? {}
      : {
          originalSvg: new Uint8Array(
            buffer,
            bodyStart + originalSvgRange.offset,
            originalSvgRange.length,
          ),
        }),
  };
}

/**
 * Build the complete raw payload sent to `save_stackits_file`.
 *
 * Layout: `[u32 LE metaLen][UTF-8 JSON SaveFrameMeta][document][assets][original.svg]`. The four
 * byte prefix and JSON mirror `project_io::decode_save_meta` in the Rust host; both sides use the
 * same framing so neither has to parse the other's message text (rule 12).
 *
 * @param request - Path, frame header and body from the caller.
 * @returns One contiguous byte buffer ready for `invokeRawCommand`.
 */
export function encodeSaveFrame(request: {
  readonly path: string;
  readonly header: ProjectFrameHeader;
  readonly document: Uint8Array;
  readonly assets: readonly AssetPayload[];
  readonly originalSvg?: Uint8Array;
}): Uint8Array {
  const body = encodeFrameBytes(
    request.header,
    request.document,
    request.assets,
    request.originalSvg,
  );
  const meta = {
    path: request.path,
    header: request.header,
  };
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  if (metaBytes.byteLength > 0xffff_ffff) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      "save metadata exceeds the u32 length prefix",
    );
  }
  const prefix = new Uint8Array(4);
  new DataView(prefix.buffer).setUint32(0, metaBytes.byteLength, true);
  const out = new Uint8Array(prefix.byteLength + metaBytes.byteLength + body.byteLength);
  out.set(prefix, 0);
  out.set(metaBytes, prefix.byteLength);
  out.set(body, prefix.byteLength + metaBytes.byteLength);
  return out;
}

/** UTF-8 encode a persisted document. The caller owns the returned buffer and may transfer it. */
export function encodeDocument(document: PersistedDocument): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(document));
}

/** Decode a `document.json` byte slice (never parses a message — rule 12). */
export function decodeDocument(bytes: Uint8Array): PersistedDocument {
  return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as PersistedDocument;
}
```

### `packages/core/src/model/node-table.ts`

```ts
/**
 * The runtime backing store for `DocumentModel.nodes` (S0-4.1b, ADR 0008/0009).
 *
 * ## Why buckets
 *
 * A flat table makes lookup O(1), but a naive immutable update spreads all N keys. The S0-4.1a
 * investigation measured 158 ms for a single `add` on 200k nodes — 31x the 5 ms UI gate. Hashing
 * each id into one of 512 buckets makes a write copy only that bucket (~N/390 keys at 200k), which
 * is constant with respect to the document as a whole and stays well inside the gate.
 *
 * ## What is and is not public
 *
 * Buckets are an implementation detail: the contract in `@stackits/shared-types` exposes only
 * `NodeTable` (size/view/get/has/withNode/withoutNode/forEach) and the `NODE_TABLE` capability symbol.
 * Nothing here changes the persisted shape — S0-4.2 will write `nodes` as a flat ARRAY, never as
 * buckets. This module is therefore allowed to evolve its layout without a schema migration.
 *
 * ## Immutability
 *
 * `withNode`/`withoutNode` return a NEW table; the old one remains valid (rule 5, cheap undo). The
 * `view` is a read-only Proxy so an accidental `doc.nodes[id] = ...` fails loudly instead of silently
 * corrupting a bucket shared with an older document state. Reads of `view[id]`, `Object.keys(view)`,
 * `for...in`, and `JSON.stringify(view)` all behave like a plain record.
 */

import type { NodeId, NodeTable, SceneNode } from "@stackits/shared-types";
import { NODE_TABLE } from "@stackits/shared-types";

/** Number of hash buckets. Fixed at 512 (ADR 0008); independent of document size. */
export const BUCKET_COUNT = 512;

type Bucket = Record<NodeId, SceneNode>;

/**
 * Map a node id to one of the {@link BUCKET_COUNT} buckets.
 *
 * A 31-multiplication polynomial hash with `Math.imul` for exact 32-bit arithmetic. The modulo is
 * taken before `Math.abs` so the result is always in `[0, 511]` even for the minimum int32.
 * Deterministic across runs so a document rebuilt from the same ids lands in the same buckets.
 */
export function bucketIndex(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash % BUCKET_COUNT);
}

class BucketedNodeTable implements NodeTable {
  public readonly size: number;
  public readonly view: Readonly<Record<NodeId, SceneNode>>;

  public constructor(
    private readonly buckets: readonly Bucket[],
    size: number,
  ) {
    this.size = size;
    this.view = createView(this);
  }

  public get(id: NodeId): SceneNode | undefined {
    return this.buckets[bucketIndex(id)]?.[id];
  }

  public has(id: NodeId): boolean {
    return this.buckets[bucketIndex(id)]?.[id] !== undefined;
  }

  public withNode(id: NodeId, node: SceneNode): NodeTable {
    const index = bucketIndex(id);
    const bucket = this.buckets[index] ?? {};
    const existed = bucket[id] !== undefined;
    const nextBucket: Bucket = { ...bucket, [id]: node };
    // The outer array has a fixed 512 entries — copying its references is O(1) in document size.
    const nextBuckets = this.buckets.slice();
    nextBuckets[index] = nextBucket;
    return new BucketedNodeTable(nextBuckets, existed ? this.size : this.size + 1);
  }

  public withoutNode(id: NodeId): NodeTable {
    const index = bucketIndex(id);
    const bucket = this.buckets[index];
    if (bucket === undefined || bucket[id] === undefined) return this;
    const nextBucket: Bucket = { ...bucket };
    delete nextBucket[id];
    const nextBuckets = this.buckets.slice();
    nextBuckets[index] = nextBucket;
    return new BucketedNodeTable(nextBuckets, this.size - 1);
  }

  public forEach(visit: (id: NodeId, node: SceneNode) => void): void {
    for (const bucket of this.buckets) {
      for (const id of Object.keys(bucket) as NodeId[]) {
        const node = bucket[id];
        if (node !== undefined) visit(id, node);
      }
    }
  }
}

/**
 * Build a read-only, plain-object-shaped view over a table.
 *
 * The `NODE_TABLE` symbol is answered from the `get`/`has` traps but deliberately omitted from
 * `ownKeys`, so `Object.keys`, `JSON.stringify` and structural equality only see node ids. A write
 * attempt throws instead of mutating a bucket that an older document state still references.
 */
function createView(table: BucketedNodeTable): Readonly<Record<NodeId, SceneNode>> {
  const target: Record<NodeId, SceneNode> = {};
  return new Proxy(target, {
    get(_target, property): SceneNode | NodeTable | undefined {
      if (property === NODE_TABLE) return table;
      if (typeof property !== "string") return undefined;
      return table.get(property as NodeId);
    },
    has(_target, property): boolean {
      if (property === NODE_TABLE) return true;
      if (typeof property !== "string") return false;
      return table.has(property as NodeId);
    },
    ownKeys(): string[] {
      const ids: string[] = [];
      table.forEach((id) => {
        ids.push(id);
      });
      return ids;
    },
    getOwnPropertyDescriptor(_target, property): PropertyDescriptor | undefined {
      if (typeof property !== "string") return undefined;
      const node = table.get(property as NodeId);
      if (node === undefined) return undefined;
      return { value: node, enumerable: true, configurable: true, writable: false };
    },
    set(): boolean {
      throw new TypeError("node table view is read-only; use withNode/withoutNode");
    },
    deleteProperty(): boolean {
      throw new TypeError("node table view is read-only; use withNode/withoutNode");
    },
  });
}

/** Build a table from a plain id-keyed record, in one pass. */
export function createNodeTable(record: Readonly<Record<NodeId, SceneNode>>): NodeTable {
  const buckets: Bucket[] = Array.from({ length: BUCKET_COUNT }, () => ({}));
  let size = 0;
  for (const id of Object.keys(record) as NodeId[]) {
    const node = record[id];
    if (node === undefined) continue;
    const bucket = buckets[bucketIndex(id)];
    if (bucket === undefined) continue;
    bucket[id] = node;
    size += 1;
  }
  return new BucketedNodeTable(buckets, size);
}

/**
 * Rebuild a 512-bucket table and its read-only Proxy view from a persisted node record (S0-4.2).
 *
 * Named separately from {@link createNodeTable} so the persistence path reads as the inverse of
 * {@link flattenNodeTable}: round-trip tests pair the two explicitly, and ADR 0009's "Proxy view is
 * restored" acceptance criterion has a single function to point at.
 *
 * @param payload - Plain id-keyed nodes read from `document.json`.
 * @returns A table with O(1) `get`/`withNode` and a read-only Proxy view.
 */
export function hydrateNodeTable(payload: Readonly<Record<NodeId, SceneNode>>): NodeTable {
  return createNodeTable(payload);
}

/** The single empty table every new document starts from. */
export function createEmptyNodeTable(): NodeTable {
  return createNodeTable({});
}

/**
 * Materialise a plain, id-keyed record from any `DocumentModel.nodes` value.
 *
 * An S0-4.1b table's `view` is a Proxy whose target is empty; `Object.keys(view)` works but the
 * object itself is not structured-cloneable (ADR 0009). `document.json` therefore stores a flat
 * array of nodes, not this record — the record is an in-memory interchange shape only.
 */
export function flattenNodeTable(
  nodes: Readonly<Record<NodeId, SceneNode>>,
): Record<NodeId, SceneNode> {
  const table = (nodes as { [NODE_TABLE]?: NodeTable })[NODE_TABLE];
  if (table !== undefined) {
    const flat: Record<NodeId, SceneNode> = {};
    table.forEach((id, node) => {
      flat[id] = node;
    });
    return flat;
  }
  return { ...nodes };
}

/**
 * Rebuild a runtime node table from persisted nodes, skipping invalid ids (防错自检 C).
 *
 * A missing/empty id, or a key that disagrees with `node.id`, is a document-content problem: it is
 * collected in `skipped` and the rest of the document still loads. Returning a `Result` here would
 * violate rule H — diagnostics belong in `FlatAst.diagnostics`/the load report, not exceptions.
 */
export function hydrateNodeTableWithDiagnostics(nodes: Readonly<Record<NodeId, SceneNode>>): {
  table: NodeTable;
  skipped: string[];
} {
  const accepted: Record<NodeId, SceneNode> = {};
  const skipped: string[] = [];
  for (const id of Object.keys(nodes) as NodeId[]) {
    const node = nodes[id];
    if (node === undefined) continue;
    if (id.length === 0 || node.id !== id) {
      skipped.push(id.length === 0 ? "<empty>" : id);
      continue;
    }
    accepted[id] = node;
  }
  return { table: createNodeTable(accepted), skipped };
}
```

### `packages/core/src/index.ts`

```ts
/**
 * @stackits/core
 *
 * The document model's operations: identity, traversal, and (later) structural editing.
 * Pure functions only — no renderer, no DOM, no I/O.
 *
 * Architecture rule: this package must NOT depend on `@stackits/renderer`, and does not.
 */

export * from "./ids.js";
export * from "./model/create-empty-document.js";
export * from "./model/node-table.js";
export * from "./model/project-io.js";
export * from "./shortcuts.js";
export * from "./traversal.js";
```

## 4. 宿主：ZIP32 容器、raw IPC 命令与注册

### `apps/desktop/src-tauri/src/project_io.rs`

```rust
//! Minimal ZIP container + raw byte frame for `.stackits` files (S0-4.2, ADR 0010).
//!
//! `zip` could not be fetched in the offline build environment, so this module implements the
//! small subset of the ZIP spec that the container needs: local headers, a central directory and
//! an EOCD record, with DEFLATE (method 8) via the already-locked `flate2` crate. No ZIP64: the
//! 50 MB design target is far below the 4 GiB ZIP32 limit, and exceeding it is a stable error
//! rather than a silent truncation.
//!
//! The large document is never JSON-encoded into an IPC argument. Save receives one raw byte
//! payload whose first four bytes give the length of a JSON `SaveFrameMeta` (path + frame header);
//! load returns one raw byte buffer whose first four bytes give the length of a `ProjectFrameHeader`.
//! Putting the save metadata in the body, rather than in HTTP headers, preserves non-ASCII Windows
//! paths. Frontend views slice the rest without copying (see `packages/core/src/model/project-io.ts`).

use std::io::{Read, Write};

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use stackits_contracts::error_codes;
use stackits_contracts::{AppError, ByteRange, Manifest, ProjectFrameHeader, SaveFrameMeta};

/// One named entry in a `.stackits` archive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZipEntry {
    /// Archive path, e.g. `document.json` or `assets/0`.
    pub name: String,
    /// Uncompressed bytes.
    pub bytes: Vec<u8>,
}

fn app_error(code: &'static str, message: impl Into<String>) -> AppError {
    AppError {
        code: code.to_owned(),
        message: message.into(),
        detail: None,
    }
}

/// CRC-32 (IEEE 802.3) table. Computed once; `flate2` does not re-export its own table.
fn crc32(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (index, slot) in table.iter_mut().enumerate() {
        let mut value = index as u32;
        for _ in 0..8 {
            value = if value & 1 != 0 {
                0xEDB8_8320 ^ (value >> 1)
            } else {
                value >> 1
            };
        }
        *slot = value;
    }
    let mut crc = 0xFFFF_FFFFu32;
    for byte in data {
        crc = table[((crc ^ u32::from(*byte)) & 0xFF) as usize] ^ (crc >> 8);
    }
    !crc
}

fn checked_u32(value: usize, what: &str) -> Result<u32, AppError> {
    u32::try_from(value).map_err(|_| {
        app_error(
            error_codes::PROJECT_IO,
            format!("{what} exceeds the 4 GiB ZIP32 limit"),
        )
    })
}

/// Write a DEFLATE-compressed ZIP archive. Entry order is preserved in the central directory.
pub fn write_zip(entries: &[ZipEntry]) -> Result<Vec<u8>, AppError> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();

    for entry in entries {
        let name = entry.name.as_bytes();
        // The ZIP local/central headers store the name length as u16, not u32.
        let name_len = u16::try_from(name.len()).map_err(|_| {
            app_error(
                error_codes::PROJECT_IO,
                format!("ZIP entry name '{}' exceeds 65535 bytes", entry.name),
            )
        })?;
        let raw_len = checked_u32(entry.bytes.len(), "ZIP entry")?;

        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&entry.bytes).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("deflate failed for {}: {error}", entry.name),
            )
        })?;
        let compressed = encoder.finish().map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("deflate finish failed for {}: {error}", entry.name),
            )
        })?;
        let compressed_len = checked_u32(compressed.len(), "deflated ZIP entry")?;
        let checksum = crc32(&entry.bytes);
        let offset = checked_u32(out.len(), "ZIP local header offset")?;

        // Local file header (signature, version, flags, method 8, zeroed time/date).
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&8u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&checksum.to_le_bytes());
        out.extend_from_slice(&compressed_len.to_le_bytes());
        out.extend_from_slice(&raw_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name);
        out.extend_from_slice(&compressed);

        // Central directory header.
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&8u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&checksum.to_le_bytes());
        central.extend_from_slice(&compressed_len.to_le_bytes());
        central.extend_from_slice(&raw_len.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
    }

    let central_offset = checked_u32(out.len(), "ZIP central directory offset")?;
    let central_len = checked_u32(central.len(), "ZIP central directory")?;
    let count = checked_u32(entries.len(), "ZIP entry count")?;
    // EOCD stores the entry count as a u16; ZIP64 is deliberately out of scope.
    let count = u16::try_from(count).map_err(|_| {
        app_error(
            error_codes::PROJECT_IO,
            "ZIP entry count exceeds the 65535 EOCD limit (ZIP64 is not supported)",
        )
    })?;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&central_len.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    Ok(out)
}

fn invalid(message: impl Into<String>) -> AppError {
    app_error(error_codes::PROJECT_INVALID_ARCHIVE, message)
}

/// Read a DEFLATE ZIP archive written by [`write_zip`] (also accepts method 0 / stored entries).
#[allow(clippy::too_many_lines)] // ZIP 字段校验逐条展开，拆分会牺牲错误定位
pub fn read_zip(bytes: &[u8]) -> Result<Vec<ZipEntry>, AppError> {
    if bytes.len() < 22 {
        return Err(invalid("ZIP archive is shorter than an EOCD record"));
    }
    // Find the EOCD from the end (a ZIP comment may follow it).
    let search_start = bytes.len() - 22;
    let mut eocd = None;
    for index in (0..=search_start).rev() {
        if bytes[index..index + 4] == 0x0605_4b50u32.to_le_bytes() {
            eocd = Some(index);
            break;
        }
    }
    let eocd = eocd.ok_or_else(|| invalid("ZIP end-of-central-directory record not found"))?;
    let cursor = |at: usize| -> Result<u32, AppError> {
        let slice: [u8; 4] = bytes
            .get(at..at + 4)
            .ok_or_else(|| invalid("truncated ZIP record"))?
            .try_into()
            .map_err(|_| invalid("truncated ZIP record"))?;
        Ok(u32::from_le_bytes(slice))
    };
    // EOCD entry counts are u16 (offsets 8 and 10); the u32 fields start at 12.
    let count = u16::from_le_bytes(
        bytes
            .get(eocd + 10..eocd + 12)
            .ok_or_else(|| invalid("truncated EOCD record"))?
            .try_into()
            .map_err(|_| invalid("truncated EOCD record"))?,
    ) as usize;
    let central_size = cursor(eocd + 12)? as usize;
    let central_offset = cursor(eocd + 16)? as usize;
    if central_offset
        .checked_add(central_size)
        .is_none_or(|end| end > eocd)
    {
        return Err(invalid("ZIP central directory overlaps the EOCD record"));
    }

    let mut central = &bytes[central_offset..central_offset + central_size];
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        if central.len() < 46 {
            return Err(invalid("truncated ZIP central directory header"));
        }
        let signature = u32::from_le_bytes(
            central[0..4]
                .try_into()
                .map_err(|_| invalid("bad signature"))?,
        );
        if signature != 0x0201_4b50 {
            return Err(invalid("unexpected ZIP central directory signature"));
        }
        let method = u16::from_le_bytes(
            central[10..12]
                .try_into()
                .map_err(|_| invalid("bad method"))?,
        );
        let name_len = u16::from_le_bytes(
            central[28..30]
                .try_into()
                .map_err(|_| invalid("bad name length"))?,
        ) as usize;
        let extra_len = u16::from_le_bytes(
            central[30..32]
                .try_into()
                .map_err(|_| invalid("bad extra length"))?,
        ) as usize;
        let comment_len = u16::from_le_bytes(
            central[32..34]
                .try_into()
                .map_err(|_| invalid("bad comment length"))?,
        ) as usize;
        let local_offset = u32::from_le_bytes(
            central[42..46]
                .try_into()
                .map_err(|_| invalid("bad local offset"))?,
        ) as usize;
        let name_end = 46usize
            .checked_add(name_len)
            .and_then(|value| value.checked_add(extra_len))
            .and_then(|value| value.checked_add(comment_len))
            .ok_or_else(|| invalid("ZIP entry lengths overflow"))?;
        if name_end > central.len() {
            return Err(invalid("ZIP entry name extends past the central directory"));
        }
        let name = String::from_utf8(central[46..46 + name_len].to_vec())
            .map_err(|_| invalid("ZIP entry name is not UTF-8"))?;
        central = &central[name_end..];

        if local_offset + 30 > bytes.len() {
            return Err(invalid("ZIP local header offset out of range"));
        }
        let local = &bytes[local_offset..];
        let local_sig = u32::from_le_bytes(
            local[0..4]
                .try_into()
                .map_err(|_| invalid("bad local signature"))?,
        );
        if local_sig != 0x0403_4b50 {
            return Err(invalid("unexpected ZIP local header signature"));
        }
        let local_name_len = u16::from_le_bytes(
            local[26..28]
                .try_into()
                .map_err(|_| invalid("bad local name length"))?,
        ) as usize;
        let local_extra_len = u16::from_le_bytes(
            local[28..30]
                .try_into()
                .map_err(|_| invalid("bad local extra length"))?,
        ) as usize;
        let compressed_len = u32::from_le_bytes(
            local[18..22]
                .try_into()
                .map_err(|_| invalid("bad compressed size"))?,
        ) as usize;
        let data_start = local_offset
            .checked_add(30)
            .and_then(|value| value.checked_add(local_name_len))
            .and_then(|value| value.checked_add(local_extra_len))
            .ok_or_else(|| invalid("ZIP data offset overflow"))?;
        let data_end = data_start
            .checked_add(compressed_len)
            .ok_or_else(|| invalid("ZIP data length overflow"))?;
        if data_end > bytes.len() {
            return Err(invalid("ZIP entry data extends past the archive"));
        }
        let compressed = &bytes[data_start..data_end];
        let raw = match method {
            0 => compressed.to_vec(),
            8 => {
                let mut decoder = DeflateDecoder::new(compressed);
                let mut buffer = Vec::new();
                decoder
                    .read_to_end(&mut buffer)
                    .map_err(|error| invalid(format!("deflate failed for {name}: {error}")))?;
                buffer
            },
            other => {
                return Err(invalid(format!(
                    "unsupported ZIP method {other} for {name}"
                )))
            },
        };
        let expected_crc =
            u32::from_le_bytes(local[14..18].try_into().map_err(|_| invalid("bad CRC"))?);
        if crc32(&raw) != expected_crc {
            return Err(invalid(format!("CRC mismatch for {name}")));
        }
        entries.push(ZipEntry { name, bytes: raw });
    }
    Ok(entries)
}

/// Find an entry by its exact archive path.
pub fn entry<'a>(entries: &'a [ZipEntry], name: &str) -> Result<&'a [u8], AppError> {
    entries
        .iter()
        .find(|entry| entry.name == name)
        .map(|entry| entry.bytes.as_slice())
        .ok_or_else(|| invalid(format!("missing ZIP entry {name}")))
}

/// Compute body ranges for a load frame. Offsets are relative to the body (after the 4-byte
/// length prefix and JSON header), matching `decodeFrameBuffer` in `@stackits/core`.
pub fn body_ranges(
    document_len: usize,
    assets: &[Vec<u8>],
    original_svg: Option<&[u8]>,
) -> (usize, Vec<ByteRange>, Option<ByteRange>) {
    let mut offset = document_len;
    let ranges: Vec<ByteRange> = assets
        .iter()
        .enumerate()
        .map(|(index, bytes)| {
            let range = ByteRange {
                id: format!("asset-{index}"),
                mime_type: "application/octet-stream".to_owned(),
                offset,
                length: bytes.len(),
            };
            offset += bytes.len();
            range
        })
        .collect();
    let original = original_svg.map(|bytes| {
        let range = ByteRange {
            id: "original.svg".to_owned(),
            mime_type: "image/svg+xml".to_owned(),
            offset,
            length: bytes.len(),
        };
        offset += bytes.len();
        range
    });
    (document_len, ranges, original)
}

/// Prefix a raw body with `[u32 LE header length][JSON header]`.
pub fn encode_frame(header: &ProjectFrameHeader, body: &[u8]) -> Result<Vec<u8>, AppError> {
    let json = serde_json::to_vec(header).map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("header encode failed: {error}"),
        )
    })?;
    let header_len = checked_u32(json.len(), "frame header")?;
    let mut out = Vec::with_capacity(4 + json.len() + body.len());
    out.extend_from_slice(&header_len.to_le_bytes());
    out.extend_from_slice(&json);
    out.extend_from_slice(body);
    Ok(out)
}

/// Decoded `[u32 LE metaLen][JSON meta][body]` save payload.
#[derive(Debug)]
pub struct SaveMeta {
    /// Destination path from the save dialog.
    pub path: String,
    /// How to slice `body`.
    pub header: ProjectFrameHeader,
    /// `document.json` + assets + optional original SVG, unframed.
    pub body: Vec<u8>,
}

/// Decode the raw save payload into its metadata and unframed body.
///
/// The prefix mirrors `encode_frame`: both directions use a little-endian `u32` length followed by
/// UTF-8 JSON, so neither side needs HTTP headers (which cannot carry non-ASCII Windows paths).
pub fn decode_save_meta(framed: &[u8]) -> Result<SaveMeta, AppError> {
    if framed.len() < 4 {
        return Err(invalid("save payload shorter than its length prefix"));
    }
    let meta_len = u32::from_le_bytes(
        framed[..4]
            .try_into()
            .map_err(|_| invalid("bad save payload length prefix"))?,
    ) as usize;
    let meta_end = meta_len
        .checked_add(4)
        .ok_or_else(|| invalid("save meta length overflow"))?;
    if meta_end > framed.len() {
        return Err(invalid("save meta length exceeds payload"));
    }
    let meta: SaveFrameMeta = serde_json::from_slice(&framed[4..meta_end]).map_err(|error| {
        app_error(
            error_codes::PROJECT_INVALID_ARCHIVE,
            format!("save metadata is malformed: {error}"),
        )
    })?;
    Ok(SaveMeta {
        path: meta.path,
        header: meta.header,
        body: framed[meta_end..].to_vec(),
    })
}

/// Read `manifest.json` and reject a container version this build cannot open.
pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest, AppError> {
    let manifest: Manifest = serde_json::from_slice(bytes).map_err(|error| {
        app_error(
            error_codes::PROJECT_MANIFEST_UNSUPPORTED,
            format!("manifest.json is malformed: {error}"),
        )
    })?;
    if manifest.format_version != 1 {
        return Err(app_error(
            error_codes::PROJECT_MANIFEST_UNSUPPORTED,
            format!(
                "manifest formatVersion {} is not supported (expected 1)",
                manifest.format_version
            ),
        ));
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)] // 测试用 unwrap 让失败定位到具体断言
    use super::*;

    #[test]
    fn zip_round_trip_preserves_bytes_and_names() {
        let entries = vec![
            ZipEntry {
                name: "document.json".to_owned(),
                bytes: br#"{"schemaVersion":2}"#.to_vec(),
            },
            ZipEntry {
                name: "assets/0".to_owned(),
                bytes: vec![0u8, 1, 2, 255],
            },
        ];
        let archive = write_zip(&entries).unwrap();
        let back = read_zip(&archive).unwrap();
        assert_eq!(back, entries);
    }

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn corrupt_crc_is_rejected() {
        let mut archive = write_zip(&[ZipEntry {
            name: "document.json".to_owned(),
            bytes: b"hello".to_vec(),
        }])
        .unwrap();
        // Flip a byte in the compressed stream (past the 30-byte local header + name).
        let at = 30 + "document.json".len();
        archive[at] ^= 0xFF;
        let error = read_zip(&archive).unwrap_err();
        assert_eq!(error.code, error_codes::PROJECT_INVALID_ARCHIVE);
    }

    #[test]
    fn save_meta_round_trips_a_non_ascii_path() {
        let header = ProjectFrameHeader {
            manifest: Manifest {
                format_version: 1,
                document_id: "doc-1".to_owned(),
                created_at: "2026-12-18T00:00:00.000Z".to_owned(),
                app_version: "test".to_owned(),
                asset_count: 0,
            },
            document_byte_length: 4,
            assets: Vec::new(),
            original_svg: None,
        };
        let meta = SaveFrameMeta {
            path: "C:\\Users\\中文\\文档\\实验.stackits".to_owned(),
            header,
        };
        let json = serde_json::to_vec(&meta).unwrap();
        let mut framed = (json.len() as u32).to_le_bytes().to_vec();
        framed.extend_from_slice(&json);
        framed.extend_from_slice(&[1, 2, 3, 4, 5]);

        let decoded = decode_save_meta(&framed).unwrap();
        assert_eq!(decoded.path, meta.path);
        assert_eq!(decoded.header, meta.header);
        assert_eq!(decoded.body, vec![1, 2, 3, 4, 5]);
    }

    #[test]
    fn save_meta_rejects_a_truncated_prefix_and_an_oversized_length() {
        for framed in [vec![1, 2, 3], 0xFFFF_FFFFu32.to_le_bytes().to_vec()] {
            let error = decode_save_meta(&framed).unwrap_err();
            assert_eq!(error.code, error_codes::PROJECT_INVALID_ARCHIVE);
        }
    }

    #[test]
    fn manifest_rejects_an_unknown_format_version() {
        let bytes = br#"{"formatVersion":99,"documentId":"d","createdAt":"t","appVersion":"a","assetCount":0}"#;
        let error = parse_manifest(bytes).unwrap_err();
        assert_eq!(error.code, error_codes::PROJECT_MANIFEST_UNSUPPORTED);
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
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::errors::{app_error, error_codes};
use crate::events::{MenuEventPayload, MENU_EVENT};
use crate::menu::{self, MenuAction};
use crate::paths;
use crate::project_io;
use crate::recent;
use crate::state::AppState;
use stackits_contracts::ProjectFrameHeader;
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

/// Save a `.stackits` container.
///
/// The large document is the *whole* invoke payload (raw bytes): putting it inside `{ bytes }`
/// would make `@tauri-apps/api` JSON-encode it as a number array. Metadata (path + frame header)
/// travels in a `[u32 LE metaLen][UTF-8 JSON meta][body]` prefix inside that same payload, so no
/// HTTP header ever has to carry a non-ASCII Windows path. ZIP work runs on the blocking pool.
#[tauri::command]
pub async fn save_stackits_file(request: Request<'_>) -> Result<(), AppError> {
    let framed = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => {
            return Err(app_error(
                error_codes::IPC_INVALID_ARG,
                "save_stackits_file requires a raw byte body",
            ));
        },
    };
    let meta = project_io::decode_save_meta(&framed)?;
    let path = meta.path;
    let header = meta.header;
    let raw = meta.body;

    let document_end = header.document_byte_length;
    if document_end > raw.len() {
        return Err(app_error(
            error_codes::PROJECT_INVALID_ARCHIVE,
            "documentByteLength exceeds the raw body",
        ));
    }
    let mut ranges: Vec<(String, usize, usize)> = Vec::with_capacity(header.assets.len() + 1);
    for range in &header.assets {
        let end = range.offset.checked_add(range.length).ok_or_else(|| {
            app_error(error_codes::PROJECT_INVALID_ARCHIVE, "asset range overflow")
        })?;
        if range.offset < document_end || end > raw.len() {
            return Err(app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                format!("asset range {} is outside the raw body", range.id),
            ));
        }
        ranges.push((range.id.clone(), range.offset, end));
    }
    if let Some(range) = &header.original_svg {
        let end = range.offset.checked_add(range.length).ok_or_else(|| {
            app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                "original.svg range overflow",
            )
        })?;
        if range.offset < document_end || end > raw.len() {
            return Err(app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                "original.svg range is outside the raw body",
            ));
        }
        ranges.push((range.id.clone(), range.offset, end));
    }

    let manifest_text = serde_json::to_vec(&header.manifest).map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("manifest encode failed: {error}"),
        )
    })?;
    let mut entries: Vec<project_io::ZipEntry> = vec![
        project_io::ZipEntry {
            name: "manifest.json".to_owned(),
            bytes: manifest_text,
        },
        project_io::ZipEntry {
            name: "document.json".to_owned(),
            bytes: raw[..document_end].to_vec(),
        },
    ];
    for (index, (id, start, end)) in ranges.iter().enumerate() {
        let name = if id == "original.svg" {
            "original.svg".to_owned()
        } else {
            format!("assets/{index}")
        };
        entries.push(project_io::ZipEntry {
            name,
            bytes: raw[*start..*end].to_vec(),
        });
    }

    tauri::async_runtime::spawn_blocking(move || -> Result<(), AppError> {
        let archive = project_io::write_zip(&entries)?;
        std::fs::write(&path, archive).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot write {path}: {error}"),
            )
        })
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("save task failed: {error}"),
        )
    })??;
    Ok(())
}

/// Load a `.stackits` container and return one framed `ArrayBuffer` to the frontend.
#[tauri::command]
pub async fn load_stackits_file(path: String) -> Result<Response, AppError> {
    let frame = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, AppError> {
        let bytes = std::fs::read(&path).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot read {path}: {error}"),
            )
        })?;
        let entries = project_io::read_zip(&bytes)?;
        let manifest = project_io::parse_manifest(project_io::entry(&entries, "manifest.json")?)?;
        let document = project_io::entry(&entries, "document.json")?.to_vec();
        let assets: Vec<Vec<u8>> = entries
            .iter()
            .filter(|entry| entry.name.starts_with("assets/"))
            .map(|entry| entry.bytes.clone())
            .collect();
        // `filter` keeps central-directory order, which is the order the ranges were built in.
        let original = project_io::entry(&entries, "original.svg")
            .ok()
            .map(<[u8]>::to_vec);
        let (document_len, asset_ranges, original_range) =
            project_io::body_ranges(document.len(), &assets, original.as_deref());
        let header = ProjectFrameHeader {
            manifest,
            document_byte_length: document_len,
            assets: asset_ranges,
            original_svg: original_range,
        };
        let mut body = document;
        for asset in assets {
            body.extend_from_slice(&asset);
        }
        if let Some(original) = original {
            body.extend_from_slice(&original);
        }
        project_io::encode_frame(&header, &body)
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("load task failed: {error}"),
        )
    })??;
    Ok(Response::new(frame))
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
pub mod project_io;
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
            // S0-4.2: raw-byte `.stackits` container I/O.
            commands::save_stackits_file,
            commands::load_stackits_file,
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
# S0-4.2: DEFLATE backend for the hand-written ZIP container (pure Rust, already in the lockfile).
flate2 = { workspace = true }

[dev-dependencies]
# S0-1.4 (AC3): `tauri`'s `test` feature ships `MockRuntime`, which lets `tests/probes_ipc.rs` push
# a real `InvokeRequest` through the real dispatcher without opening a window. It is a
# dev-dependency so the feature never reaches the shipped binary.
tauri = { workspace = true, features = ["test"] }

[lints]
workspace = true
```

### `Cargo.toml`

```toml
[workspace]
resolver = "3"
# Resolver 3 is MSRV-aware: `cargo update` refuses to pick a version whose `rust-version` exceeds
# the workspace's. Without it, adding a Tauri dependency silently pulls `tauri-utils 2.11`,
# `wry 0.58` and `time 0.3.55`, all of which need rustc >= 1.88 - and the failure surfaces as an
# unreadable wall of "requires rustc 1.92" instead of "this version is too new for you". With it,
# cargo picks the newest version each dependency can actually compile under 1.87.0.
members = [
    "crates/contracts",
    "crates/parser",
    "crates/geom",
    "crates/font",
    "crates/license",
    "apps/desktop/src-tauri",
]
# S0-2.1: `default-members` keeps the reusable libraries as the *default* selection for bare
# `cargo test` / `cargo clippy` / `cargo build`. Adding the Tauri crate to `members` (above) puts it
# in one lockfile and one target directory, but the app crate pulls in the whole webview tree, so a
# routine `cargo test` on a library change must not compile it. `cargo metadata --no-deps` reports
# these under `workspace_default_members`. Note that an explicit `--workspace` selects *all*
# members and therefore still includes the app crate: that flag overrides `default-members` by
# Cargo's design, and `cargo build --workspace` is exactly the deliberate full-build path.
#
# S0-1.4 grew the library selection from four to five: `stackits-contracts` joined `members` and
# `default-members`, because it is now the bottom of the crate graph that the other four build on.
default-members = [
    "crates/contracts",
    "crates/parser",
    "crates/geom",
    "crates/font",
    "crates/license",
]
# S0-1.1 pinned this to exactly four crates so that `cargo build --workspace` could not silently
# grow. S0-2.1 restores the deferred Tauri host, and it is a member on purpose: one lockfile, one
# `target/` directory shared by every crate, and `cargo clippy --workspace` covering the app crate
# too. It is an *application* crate under `apps/`, not a library under `crates/` - the split is what
# keeps "four reusable libraries" readable at a glance. See ADR 0001, "Workspace membership".
#
# The app crate is only buildable with the Tauri CLI's environment present; it still compiles as a
# plain crate, which is what `cargo build --workspace` exercises here.
exclude = []

[workspace.package]
version = "0.1.0"
edition = "2021"
rust-version = "1.87"
license = "MIT OR Apache-2.0"
publish = false

[workspace.dependencies]
# S0-1.4: the bottom of the crate graph. Everything below depends on it, so it is declared first.
stackits-contracts = { path = "crates/contracts" }
stackits-geom = { path = "crates/geom" }
stackits-parser = { path = "crates/parser" }
stackits-font = { path = "crates/font" }
# Only the dependencies a sibling crate actually consumes live here. `stackits-license` is
# intentionally absent: nothing depends on it yet, and cargo warns about every unused workspace
# dependency. `stackits-parser` joined in S0-2.1, when the Tauri host started reusing the contract
# types - and S0-1.4 moved those shared types down into `stackits-contracts`. `stackits-font`
# joined in S0-1.4, when the desktop crate started calling it from the `font_ping` probe; the
# `geom_ping` probe is why `stackits-geom` is reachable from the app crate too.
# S0-1.1: quick-xml backs the streaming SVG parser in `stackits-parser`.
quick-xml = "0.42"
# S0-1.4 geometry: kurbo is Apache-2.0 OR MIT and carries the affine/rect/point maths that
# `stackits-geom` exposes under project-owned types.
kurbo = "0.13.1"
# S0-1.4 font metrics: allsorts is Apache-2.0 (architecture rule 10 permits it; the story records
# the rationale). Default features pull `flate2` with its C zlib backend, which would need a C
# toolchain on every build host; `flate2_rust` selects the pure-Rust backend instead.
allsorts = { version = "0.17.0", default-features = false, features = ["flate2_rust"] }
# serde/serde_json came with S0-1.3: serde derives power the cross-language contract structs and
# serde_json drives the bidirectional fixture tests. Both are MIT or Apache-2.0 licensed, so
# architecture rule 10 (no paid production dependency) still holds.
serde = { version = "1", features = ["derive"] }
serde_json = "1"
# S0-2.2: `tracing` is the structured event API the Rust half of the log file is written through.
# MIT (rule 10). Only the facade is needed: `logging.rs` implements `tracing::Subscriber` directly,
# so `tracing-subscriber` and `tracing-appender` are deliberately *not* dependencies - see that
# module's docs for why.
# `tracing` facade, MIT. 0.1 is the whole publishing line, so a caret range cannot cross a break.
tracing = "0.1"
# S0-4.2: DEFLATE for the `.stackits` ZIP container. `zip` could not be fetched in this offline
# environment, so the host writes the ZIP framing itself (see `project_io.rs`). `flate2` is already
# in the lockfile via allsorts, is MIT OR Apache-2.0, and with `rust_backend` needs no C toolchain.
flate2 = { version = "1", default-features = false, features = ["rust_backend"] }
# --- S0-2.1: the Tauri host -------------------------------------------------------------------
# Pinned to 2.11.x, not the 2.13.x that `"2"` would resolve to today. tauri 2.12+ raises its MSRV
# to 1.92, and this workspace pins 1.87.0 in `rust-toolchain.toml`. The whole point of a pinned
# toolchain is that `cargo build` either works everywhere or fails loudly here; letting cargo pick
# a version that needs a newer rustc would push that failure onto whoever builds next. All six
# crates below are MIT OR Apache-2.0 (architecture rule 10).
tauri = "2.11"
tauri-build = "2.6"
tauri-plugin-single-instance = "2.4"
tauri-plugin-dialog = "2.7"
tauri-plugin-fs = "2.5"
tauri-plugin-window-state = "2.4"
tauri-plugin-store = "2.4"
# Lint policy shared by every crate. Crates opt in with `[lints] workspace = true`.
# Warnings here are CI-visible; only correctness-level lints are denied so that a new
# pedantic suggestion in a future clippy release cannot turn the build red on its own.
[workspace.lints.rust]
unsafe_code = "forbid"
missing_docs = "warn"
rust_2018_idioms = { level = "warn", priority = -1 }
unreachable_pub = "warn"

[workspace.lints.clippy]
pedantic = { level = "warn", priority = -1 }
doc_markdown = "allow"
module_name_repetitions = "allow"
must_use_candidate = "allow"
missing_errors_doc = "allow"
missing_panics_doc = "allow"
cast_precision_loss = "allow"
cast_possible_truncation = "allow"
cast_sign_loss = "allow"
# AFM advance tables legitimately assign the same width to many glyphs (`' '` and `'!'` are both
# 278 units). Collapsing those arms into ranges would obscure the table against the AFM spec,
# which is the reference a reviewer checks character by character.
match_same_arms = "allow"
unwrap_used = "warn"
expect_used = "warn"
panic = "warn"

[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
panic = "abort"
```

## 5. 前端：raw 传输、Worker 与主线程入口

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

/**
 * The byte-carrying half of the transport (S0-4.2).
 *
 * `.stackits` documents are tens of megabytes: passing them as a named argument would make
 * `@tauri-apps/api` JSON-encode the `Uint8Array` into a number array (many copies, one long task).
 * Tauri instead accepts the whole payload as raw bytes. The save metadata is *inside* those bytes
 * (`[u32 LE metaLen][UTF-8 JSON meta][body]`) because HTTP headers are Latin-1 and cannot carry a
 * non-ASCII Windows path; see `SaveFrameMetaSchema` in `@stackits/shared-types`. The `headers`
 * argument is kept for forward compatibility and is empty on the M0 document path. This function
 * is the *only* path those bytes take; unlike {@link IpcTransport} it resolves to an `ArrayBuffer`,
 * which the host produces with `tauri::ipc::Response::new(Vec<u8>)`.
 */
export type RawIpcTransport = (
  command: string,
  body: Uint8Array,
  headers: Readonly<Record<string, string>>,
) => Promise<ArrayBuffer>;

/** The installed transport, or `null` before the shell binds one. */
let transport: IpcTransport | null = null;

/** The installed byte transport, or `null` before the shell binds one. */
let rawTransport: RawIpcTransport | null = null;

/**
 * Bind the runtime that carries commands. Called once by the shell.
 *
 * @param next - Transport to install; pass `null` to unbind.
 */
export function setIpcTransport(next: IpcTransport | null): void {
  transport = next;
}

/**
 * Bind the runtime that carries raw byte payloads. Called once by the shell.
 *
 * @param next - Byte transport to install; pass `null` to unbind.
 */
export function setRawIpcTransport(next: RawIpcTransport | null): void {
  rawTransport = next;
}

/** Drop the installed transport, so the next call reports that none is bound. */
export function resetIpcTransport(): void {
  transport = null;
  rawTransport = null;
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

/** Report whether a byte transport is bound (mainly a test/diagnostics aid). */
export function hasRawIpcTransport(): boolean {
  return rawTransport !== null;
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
 * Send one raw byte payload to a host command and receive its `ArrayBuffer` reply.
 *
 * The counterpart of {@link invokeCommand} for the `.stackits` document path (S0-4.2). Argument
 * validation mirrors the JSON path so a typo fails here rather than inside the webview, and the
 * same {@link toAppIpcError} normalisation applies to rejections: rule 12 callers still branch on a
 * stable code, never on the host's message.
 *
 * @param command - Snake_case command name registered by the host.
 * @param body - The complete raw frame body; ownership stays with the caller.
 * @param headers - Reserved metadata headers; empty for the M0 document path.
 * @returns The host's raw reply as an `ArrayBuffer`.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a bad argument or an unbound transport, otherwise the
 * host's own stable code.
 */
export async function invokeRawCommand(
  command: string,
  body: Uint8Array,
  headers: Readonly<Record<string, string>>,
): Promise<ArrayBuffer> {
  requireCommandName(command);
  if (!(body instanceof Uint8Array)) {
    throw invalidArgument("A raw IPC call requires a Uint8Array body");
  }
  for (const [name, value] of Object.entries(headers)) {
    if (name.trim().length === 0 || typeof value !== "string") {
      throw invalidArgument(`Raw IPC header '${name}' must have a string value`);
    }
  }
  const current = rawTransport;
  if (current === null) {
    throw invalidArgument(
      "No raw IPC transport is bound; the host shell must call setRawIpcTransport() before sending files",
    );
  }
  try {
    return await current(command, body, headers);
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
import { decodeFrameBuffer } from "@stackits/core";
import { encodeInWorker, type ProjectEncodeRequest } from "./project-worker.js";
import {
  getAppInfo as getAppInfoFromHost,
  invokeCommand,
  invokeRawCommand,
  setIpcTransport,
  setRawIpcTransport,
  toAppIpcError,
} from "@stackits/services";
import { PROJECT_IO_COMMANDS, type AppError, type AppInfo } from "@stackits/shared-types";

/**
 * Bind the real runtime to the transport layer (S0-2.2).
 *
 * The services package deliberately does not import `@tauri-apps/api` (see `ipc/invoke.ts`), so the
 * shell performs the one binding at import time. `invoke` is left unadapted: its signature already
 * matches `IpcTransport`.
 */
setIpcTransport((command, args) => invoke<unknown>(command, args));

/**
 * Bind the raw byte transport used by `.stackits` save (S0-4.2).
 *
 * `@tauri-apps/api`'s `invoke` accepts a `Uint8Array` as the *whole* argument object and hands it to
 * the host untouched; wrapping it in `{ bytes }` would JSON-encode 50 MB into a number array. No
 * HTTP headers are set: the save metadata travels inside the byte payload (see
 * `packages/shared-types/src/contracts/project.ts`), so a non-ASCII Windows path reaches Rust whole.
 */
setRawIpcTransport((command, body) => invoke<ArrayBuffer>(command, body));

/** Result of slicing a Rust-produced load frame. Reuses core's shape, never restated here. */
export type LoadedProjectFrame = ReturnType<typeof decodeFrameBuffer>;

/**
 * Serialise the current document and write it to the path from the save dialog (S0-4.2).
 *
 * The heavy `JSON.stringify` runs in a Worker (`encodeInWorker`); only one transferable byte buffer
 * crosses back to the main thread and then into Tauri. Nothing is JSON-encoded by the IPC layer.
 */
export async function saveProjectFile(request: ProjectEncodeRequest): Promise<void> {
  const response = await encodeInWorker(request);
  await invokeRawCommand(PROJECT_IO_COMMANDS.save, response.bytes, {});
}

/**
 * Read a `.stackits` file via the Rust host and slice it into zero-copy views (S0-4.2).
 *
 * The ZIP decode and CRC check run on Rust's blocking pool; the main thread only slices the returned
 * `ArrayBuffer`. Resolves `null` in a plain browser so the shell needs no host check.
 */
export async function loadProjectFile(path: string): Promise<LoadedProjectFrame | null> {
  if (!isDesktopHost()) return null;
  const buffer = await invokeCommand<ArrayBuffer>(PROJECT_IO_COMMANDS.load, { path });
  return decodeFrameBuffer(buffer);
}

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

### `apps/ui/src/project-worker.ts`

```ts
/**
 * Pure save-side encoder, shared by the Web Worker and by Node tests (S0-4.2).
 *
 * `JSON.stringify` of a 200k-node document is a long task: it must run in a Worker, never on the UI
 * thread (hard rule 8). Keeping the *logic* here and only the `self` plumbing in
 * `apps/ui/web/project.worker.ts` means the same bytes can be asserted in a normal Vitest test —
 * the browser adapter is a five-line shell, not a second implementation that can drift.
 *
 * The worker never sees a `DocumentModel` Proxy view: the main thread first calls
 * `serializeDocument` (ADR 0009 notes Proxy views are not transferable), then transfers the plain
 * `PersistedDocument` into this function.
 */

import {
  buildFrameHeader,
  encodeDocument,
  encodeSaveFrame,
  type PersistedDocument,
} from "@stackits/core";
import type { AssetPayload, Manifest } from "@stackits/shared-types";

/** One request the worker understands. Discriminated so a future decode request can be added. */
export interface ProjectEncodeRequest {
  readonly kind: "encode";
  /** Absolute destination path from the save dialog. Must stay a string (non-ASCII Windows paths). */
  readonly path: string;
  /** Plain persisted document, already flattened by `serializeDocument` on the main thread. */
  readonly document: PersistedDocument;
  /** Container metadata; `assetCount` is recomputed here from `assets` (防错自检 D). */
  readonly manifest: Manifest;
  /** Binary assets to append after `document.json`. */
  readonly assets: readonly AssetPayload[];
  /** Raw SVG retained verbatim for non-destructive cleanup (rule 5). */
  readonly originalSvg?: Uint8Array;
}

/** Response of an encode request. `bytes` is the sole transferable; no JSON envelope is sent back. */
export interface ProjectEncodeResponse {
  readonly kind: "encoded";
  readonly bytes: Uint8Array;
}

/**
 * Encode a persisted document into the raw save payload.
 *
 * @param request - Encode request with document, manifest and assets.
 * @returns The framed bytes: `[u32 LE metaLen][UTF-8 JSON meta][document][assets][original.svg]`.
 * @throws Error when the request kind is unknown — never silently ignores a field (防错自检 E).
 */
export function handleProjectEncodeRequest(request: ProjectEncodeRequest): ProjectEncodeResponse {
  if (request.kind !== "encode") {
    throw new Error(`unknown project worker request kind: ${String(request.kind)}`);
  }

  const documentBytes = encodeDocument(request.document);
  const originalSvg = request.originalSvg;
  const header = buildFrameHeader(
    { ...request.manifest, assetCount: request.assets.length },
    documentBytes.byteLength,
    request.assets,
    originalSvg?.byteLength,
  );
  const bytes = encodeSaveFrame({
    path: request.path,
    header,
    document: documentBytes,
    assets: request.assets,
    ...(originalSvg === undefined ? {} : { originalSvg }),
  });
  return { kind: "encoded", bytes };
}

/** Minimal worker handle the shell has to provide; the Node test path uses the pure function. */
export interface ProjectWorkerHandle {
  encode(request: ProjectEncodeRequest): Promise<ProjectEncodeResponse>;
}

let workerFactory: (() => ProjectWorkerHandle) | null = null;

/** Bind the browser `Worker` factory. Called once from the web composition root (S0-4.2). */
export function setProjectWorkerFactory(factory: (() => ProjectWorkerHandle) | null): void {
  workerFactory = factory;
}

/**
 * Encode in a Worker when one is bound, otherwise inline.
 *
 * The inline branch is for Node tests and the plain-browser fallback only: the 200k-node save path
 * always binds a Worker in the desktop shell (hard rule 8).
 */
export async function encodeInWorker(
  request: ProjectEncodeRequest,
): Promise<ProjectEncodeResponse> {
  const factory = workerFactory;
  if (factory === null) return handleProjectEncodeRequest(request);
  return factory().encode(request);
}
```

### `apps/ui/web/project.worker.ts`

```ts
/// <reference lib="webworker" />
/**
 * Vite worker entry: the only place that knows about `self` (S0-4.2).
 *
 * All encoding logic lives in `apps/ui/src/project-worker.ts` so it can be unit-tested in Node.
 * This file is a shell: receive a plain request, call the pure function, transfer the single byte
 * buffer back. Keeping it this small is what stops a browser-only copy of the framing from drifting.
 */

import {
  handleProjectEncodeRequest,
  type ProjectEncodeRequest,
  type ProjectEncodeResponse,
} from "../src/project-worker.js";

const workerGlobal = self as unknown as DedicatedWorkerGlobalScope;

workerGlobal.onmessage = (event: MessageEvent<ProjectEncodeRequest>): void => {
  const response: ProjectEncodeResponse = handleProjectEncodeRequest(event.data);
  // Transfer, never clone: a cloned 50 MB buffer would be a second long task on the worker side.
  workerGlobal.postMessage(response, [response.bytes.buffer as ArrayBuffer]);
};
```

### `apps/ui/web/project-worker-client.ts`

```ts
/**
 * Browser-only binding for the save Worker (S0-4.2).
 *
 * Kept in `web/` rather than `src/` because `new Worker(new URL(...))` needs Vite's module graph and
 * the DOM `Worker` type; `apps/ui/src` must stay runnable under plain Node (AGENTS.md 分层规则).
 */

import {
  setProjectWorkerFactory,
  type ProjectEncodeRequest,
  type ProjectEncodeResponse,
} from "@stackits/ui";

/**
 * Bind one module Worker to the bridge.
 *
 * A single worker is enough: saves are user-driven and serialised by the dialog. The factory shape
 * still lets a test inject a fake without touching `Worker`.
 */
export function bindProjectWorker(): void {
  const worker = new Worker(new URL("./project.worker.ts", import.meta.url), {
    type: "module",
  });

  setProjectWorkerFactory(() => ({
    encode: (request: ProjectEncodeRequest): Promise<ProjectEncodeResponse> =>
      new Promise<ProjectEncodeResponse>((resolve, reject) => {
        worker.onmessage = (event: MessageEvent<ProjectEncodeResponse>): void => {
          resolve(event.data);
        };
        worker.onerror = (event: ErrorEvent): void => {
          reject(
            event.error instanceof Error
              ? event.error
              : new Error(String(event.message) || "project worker failed"),
          );
        };
        worker.postMessage(request);
      }),
  }));
}
```

### `apps/ui/web/main.tsx`

```tsx
/**
 * Browser entry point for the Tauri webview (S0-2.1).
 *
 * Deliberately tiny: create the React root, render the placeholder shell, and report a fatal mount
 * failure in the one place a browser will show it. All host wiring lives in `./tauri-bridge.ts`, and
 * all editor wiring lives in `@stackits/ui`'s `bootEditor` — this file is the seam between them.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import { bindProjectWorker } from "./project-worker-client.js";
import "./style.css";

const container = document.getElementById("app");

if (container === null) {
  // The document has no mount point, which means `index.html` and this file disagree. Throwing here
  // is better than an empty window with no explanation.
  throw new Error("index.html is missing the #app mount point");
}

// Bind the save Worker before any component can call `saveProjectFile` (S0-4.2, rule 8).
bindProjectWorker();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

### `apps/ui/src/index.ts`

```ts
/**
 * @stackits/ui
 *
 * Composition root for the editor shell. The only package permitted to depend on all others.
 *
 * What lives here is framework-free: the boot path, the host bridge, and the layout/store/theme logic
 * behind the React tree. The React components themselves live in `web/`, because this package is a
 * NodeNext library with `lib: ["ES2023"]` and no JSX — a `.tsx` here would need the package's whole
 * build story changed for one directory. The dependency direction is still one-way: `web/` imports
 * `@stackits/ui`, never the reverse.
 */

export * from "./boot.js";
export * from "./tauri-bridge.js";
export * from "./project-worker.js";

export * from "./layout/metrics.js";
export * from "./theme.js";
export * from "./storage.js";

export * from "./stores/app-store.js";
export * from "./stores/document-store.js";
export * from "./stores/history-store.js";
export * from "./stores/editor-stores.js";

export * from "./shortcuts/bindings.js";
```

## 6. 单测与快照校验

### `packages/core/test/project-io.test.ts`

```ts
import { describe, expect, it } from "vitest";

import {
  type AssetPayload,
  type CanvasInfo,
  IDENTITY,
  type DocumentModel,
  type NodeId,
  type ProjectFrameHeader,
  type RectNode,
  type SceneNode,
} from "@stackits/shared-types";

import {
  buildFrameHeader,
  createEmptyDocument,
  decodeDocument,
  decodeFrameBuffer,
  deserializeDocument,
  encodeDocument,
  encodeFrameBytes,
  encodeSaveFrame,
  flattenNodeTable,
  hydrateNodeTable,
  ProjectDocumentError,
  serializeDocument,
} from "@stackits/core";

const CANVAS: CanvasInfo = { width: 1920, height: 1080, background: null };
const MANIFEST = {
  formatVersion: 1 as const,
  documentId: "doc-roundtrip",
  createdAt: "2026-12-18T00:00:00.000Z",
  appVersion: "0.0.0-test",
  assetCount: 0,
};

function rect(id: string, index = 0): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10 + index,
    height: 20,
    cornerRadius: 0,
    fill: "#ff0000",
    stroke: null,
  };
}

function withRects(document: DocumentModel, nodes: SceneNode[]): DocumentModel {
  let table = hydrateNodeTable(flattenNodeTable(document.nodes));
  for (const node of nodes) table = table.withNode(node.id, node);
  return { ...document, nodes: table.view };
}

/** Mirror the Rust `encode_frame` return framing so the TS decoder sees the real wire shape. */
function toRustFrame(header: ProjectFrameHeader, body: Uint8Array): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.byteLength + body.byteLength);
  new DataView(out.buffer).setUint32(0, json.byteLength, true);
  out.set(json, 4);
  out.set(body, 4 + json.byteLength);
  return out.buffer;
}

describe("flattenNodeTable / hydrateNodeTable (S0-4.2 AC1, ADR 0009)", () => {
  it("round-trips an empty document to a plain record and back", () => {
    const empty = createEmptyDocument(CANVAS);
    const flat = flattenNodeTable(empty.nodes);
    expect(Object.getPrototypeOf(flat)).toBe(Object.prototype);
    expect(Object.keys(flat)).toHaveLength(0);

    const hydrated = hydrateNodeTable(flat);
    expect(hydrated.size).toBe(0);
    expect(Object.keys(hydrated.view)).toHaveLength(0);
  });

  it("round-trips 200k nodes with every NodeId and structure intact", () => {
    const count = 200_000;
    const nodes: SceneNode[] = Array.from({ length: count }, (_, index) =>
      rect(`n-${index}`, index),
    );
    const document = withRects(createEmptyDocument(CANVAS), nodes);

    const started = performance.now();
    const flat = flattenNodeTable(document.nodes);
    const hydrated = hydrateNodeTable(flat);
    const elapsed = performance.now() - started;

    let mismatches = 0;
    for (let index = 0; index < count; index += 1) {
      const id = `n-${index}`;
      if (hydrated.get(id as NodeId) !== document.nodes[id as NodeId]) mismatches += 1;
    }
    expect(Object.keys(flat)).toHaveLength(count);
    expect(hydrated.size).toBe(count);
    expect(mismatches).toBe(0);
    // Informational only: the hard budget is the benchmark suite, not a CI host's speed.
    expect(elapsed).toBeGreaterThanOrEqual(0);
  }, 30_000);

  it("skips empty and duplicate ids with explicit warnings instead of throwing", () => {
    const payload = {
      schemaVersion: 2 as const,
      id: "doc-dirty",
      name: "Dirty",
      canvas: CANVAS,
      layers: [],
      components: {},
      assets: {},
      nodes: [rect("ok"), { ...rect(""), id: "" as NodeId }, rect("ok")],
    };
    const result = deserializeDocument(payload);
    expect(result.skipped).toEqual(["<empty>", "ok"]);
    expect(Object.keys(result.document.nodes)).toEqual(["ok"]);
  });

  it("rejects an unsupported schemaVersion with a stable code (rule 12)", () => {
    const payload = {
      schemaVersion: 1,
      id: "doc-old",
      name: "Old",
      canvas: CANVAS,
      layers: [],
      components: {},
      assets: {},
      nodes: [],
    };
    expect(() => deserializeDocument(payload as never)).toThrowError(ProjectDocumentError);
    try {
      deserializeDocument(payload as never);
    } catch (error: unknown) {
      expect((error as ProjectDocumentError).code).toBe("PROJECT_VERSION_UNSUPPORTED");
    }
  });
});

describe("raw frame framing (S0-4.2 AC1/AC3)", () => {
  it("encodes the path inside the byte payload so non-ASCII Windows paths survive", () => {
    const document = withRects(createEmptyDocument(CANVAS), [rect("n-1")]);
    const persisted = serializeDocument(document);
    const documentBytes = encodeDocument(persisted);
    const header = buildFrameHeader(
      { ...MANIFEST, documentId: persisted.id },
      documentBytes.byteLength,
      [],
    );
    const path = "C:\\Users\\中文\\文档\\实验.stackits";
    const framed = encodeSaveFrame({
      path,
      header,
      document: documentBytes,
      assets: [],
    });

    const metaLength = new DataView(framed.buffer, framed.byteOffset, framed.byteLength).getUint32(
      0,
      true,
    );
    const meta = JSON.parse(new TextDecoder().decode(framed.subarray(4, 4 + metaLength))) as {
      path: string;
    };
    expect(meta.path).toBe(path);

    const body = framed.slice(4 + metaLength);
    const frameBuffer = toRustFrame(header, body);
    const sliced = decodeFrameBuffer(frameBuffer);
    expect(sliced.header.manifest.formatVersion).toBe(1);
    expect(sliced.header.assets).toHaveLength(0);
    expect(decodeDocument(sliced.document)).toEqual(persisted);
  });

  it("keeps asset and original.svg slices zero-copy views of one buffer", () => {
    const documentBytes = encodeDocument(
      serializeDocument(withRects(createEmptyDocument(CANVAS), [])),
    );
    const assets: AssetPayload[] = [
      { id: "asset-0", mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]) },
      { id: "asset-1", mimeType: "image/png", bytes: new Uint8Array([4, 5]) },
    ];
    const originalSvg = new TextEncoder().encode("<svg/>");
    const header = buildFrameHeader(
      MANIFEST,
      documentBytes.byteLength,
      assets,
      originalSvg.byteLength,
    );
    const body = encodeFrameBytes(header, documentBytes, assets, originalSvg);
    const framed = encodeSaveFrame({
      path: "C:/tmp/a.stackits",
      header,
      document: documentBytes,
      assets,
      originalSvg,
    });

    const prefixLength = new DataView(framed.buffer, framed.byteOffset, 4).getUint32(0, true);
    const frameBuffer = toRustFrame(header, framed.slice(4 + prefixLength));
    const sliced = decodeFrameBuffer(frameBuffer);
    expect(body.byteLength).toBe(
      documentBytes.byteLength +
        assets.reduce((sum, asset) => sum + asset.bytes.byteLength, 0) +
        originalSvg.byteLength,
    );
    expect(sliced.assets.map((asset) => [...asset.bytes])).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
    expect(new TextDecoder().decode(sliced.originalSvg ?? new Uint8Array())).toBe("<svg/>");
    expect(sliced.document.buffer).toBe(frameBuffer);
    expect(sliced.assets[0]?.bytes.buffer).toBe(frameBuffer);
  });

  it("rejects a header whose declared document length disagrees with the payload", () => {
    const documentBytes = encodeDocument(serializeDocument(createEmptyDocument(CANVAS)));
    const header = buildFrameHeader(MANIFEST, documentBytes.byteLength + 1, []);
    expect(() => encodeFrameBytes(header, documentBytes, [])).toThrowError(ProjectDocumentError);
  });
});
```

### `apps/ui/test/project-worker.test.ts`

```ts
import { afterEach, describe, expect, it, vi } from "vitest";

import { createEmptyDocument, flattenNodeTable, hydrateNodeTable } from "@stackits/core";
import {
  PROJECT_IO_COMMANDS,
  SaveFrameMetaSchema,
  type NodeId,
  type RectNode,
} from "@stackits/shared-types";
import { resetIpcTransport, setRawIpcTransport } from "@stackits/services";

import {
  encodeInWorker,
  handleProjectEncodeRequest,
  setProjectWorkerFactory,
  type ProjectEncodeRequest,
  type ProjectEncodeResponse,
  type ProjectWorkerHandle,
} from "../src/project-worker.js";
import { saveProjectFile as bridgeSaveProjectFile } from "../src/tauri-bridge.js";

const RECT: RectNode = {
  id: "rect-1" as NodeId,
  kind: "rect",
  parentId: null,
  visible: true,
  locked: false,
  transform: [1, 0, 0, 1, 0, 0],
  opacity: 1,
  width: 10,
  height: 20,
  cornerRadius: 0,
  fill: "#ff0000",
  stroke: null,
};

const MANIFEST = {
  formatVersion: 1 as const,
  documentId: "doc-worker",
  createdAt: "2026-12-18T00:00:00.000Z",
  appVersion: "0.0.0-test",
  assetCount: 0,
};

function request(path = "C:\\Users\\中文\\文档\\实验.stackits"): ProjectEncodeRequest {
  const empty = createEmptyDocument({ width: 800, height: 600, background: null });
  let table = hydrateNodeTable(flattenNodeTable(empty.nodes));
  table = table.withNode(RECT.id, RECT);
  return {
    kind: "encode",
    path,
    document: { ...empty, nodes: Object.values(table.view) },
    manifest: MANIFEST,
    assets: [],
  };
}

afterEach(() => {
  setProjectWorkerFactory(null);
  resetIpcTransport();
});

describe("project worker encoder (S0-4.2 AC1, rule 8)", () => {
  it("builds a framed payload with a non-ASCII path inside the bytes", () => {
    const req = request();
    const response = handleProjectEncodeRequest(req);
    const view = new DataView(
      response.bytes.buffer,
      response.bytes.byteOffset,
      response.bytes.byteLength,
    );
    const metaLength = view.getUint32(0, true);
    const metaJson = new TextDecoder().decode(response.bytes.subarray(4, 4 + metaLength));
    const meta = SaveFrameMetaSchema.parse(JSON.parse(metaJson));

    expect(meta.path).toBe(req.path);
    expect(meta.header.manifest.documentId).toBe(MANIFEST.documentId);
    expect(meta.header.documentByteLength).toBeGreaterThan(0);
    expect(response.bytes.byteLength).toBeGreaterThan(metaLength + 4);
  });

  it("delegates to the injected worker handle instead of encoding inline", async () => {
    let received: ProjectEncodeRequest | undefined;
    const handle: ProjectWorkerHandle = {
      encode: vi.fn(async (req: ProjectEncodeRequest) => {
        received = req;
        const response: ProjectEncodeResponse = {
          kind: "encoded",
          bytes: new Uint8Array([1, 2, 3]),
        };
        return response;
      }),
    };
    setProjectWorkerFactory(() => handle);

    const response = await encodeInWorker(request());
    expect(handle.encode).toHaveBeenCalledOnce();
    expect(received?.kind).toBe("encode");
    expect([...response.bytes]).toEqual([1, 2, 3]);
  });

  it("rejects an unknown request kind (防错自检 E)", () => {
    expect(() =>
      handleProjectEncodeRequest({ ...request(), kind: "decode" } as never),
    ).toThrowError(/unknown project worker request kind/);
  });
});

describe("saveProjectFile transport (S0-4.2 AC2)", () => {
  it("sends one raw byte payload and no JSON envelope", async () => {
    setProjectWorkerFactory(() => ({
      encode: async () => ({ kind: "encoded" as const, bytes: new Uint8Array([9, 8, 7]) }),
    }));
    let commandSeen = "";
    let bodySeen: Uint8Array | undefined;
    let headerSeen: Readonly<Record<string, string>> | undefined;
    setRawIpcTransport(async (command, body, headers) => {
      commandSeen = command;
      bodySeen = body;
      headerSeen = headers;
      return new ArrayBuffer(0);
    });

    await bridgeSaveProjectFile(request());

    expect(commandSeen).toBe(PROJECT_IO_COMMANDS.save);
    expect([...(bodySeen ?? [])]).toEqual([9, 8, 7]);
    expect(headerSeen).toEqual({});
  });

  it("falls back to inline encoding when no worker is bound (Node tests)", async () => {
    setRawIpcTransport(async () => new ArrayBuffer(0));
    await expect(bridgeSaveProjectFile(request())).resolves.toBeUndefined();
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
  ProjectFrameHeaderSchema,
  ParseOptionsSchema,
  ParseStatsSchema,
  SecurityReportSchema,
  SaveFrameMetaSchema,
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
  "project-frame-header": ProjectFrameHeaderSchema,
  "save-frame-meta": SaveFrameMetaSchema,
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
  "project-frame-header": {
    manifest: {
      formatVersion: 1,
      documentId: "doc-fixture",
      createdAt: "2026-12-18T00:00:00.000Z",
      appVersion: "0.0.0-test",
      assetCount: 1,
    },
    documentByteLength: 128,
    assets: [{ id: "asset-0", mimeType: "image/png", offset: 128, length: 64 }],
    originalSvg: { id: "original.svg", mimeType: "image/svg+xml", offset: 192, length: 256 },
  },
  "save-frame-meta": {
    path: "C:\\Users\\中文\\实验.stackits",
    header: {
      manifest: {
        formatVersion: 1,
        documentId: "doc-fixture",
        createdAt: "2026-12-18T00:00:00.000Z",
        appVersion: "0.0.0-test",
        assetCount: 1,
      },
      documentByteLength: 128,
      assets: [{ id: "asset-0", mimeType: "image/png", offset: 128, length: 64 }],
      originalSvg: { id: "original.svg", mimeType: "image/svg+xml", offset: 192, length: 256 },
    },
  },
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

### `crates/parser/tests/contract_fixtures.rs`

```rust
//! Regenerate the Rust→TypeScript contract fixtures (S0-1.3).
//!
//! # Why fixtures are pre-generated and committed
//!
//! There are two honest options for cross-language fixtures:
//!
//! 1. **Write them at test time.** Simple, but it destroys the check. If a Rust field is renamed,
//!    the generator writes the new name and the TypeScript validator reads the new name — both
//!    sides "pass" while the contract has silently drifted. It also makes `cargo test` mutate the
//!    source tree, which is hostile to CI caches.
//! 2. **Pre-generate and commit them.** The fixtures are a frozen snapshot of the contract at a
//!    point in time. A one-sided change makes the *other* side's test fail, which is the entire
//!    point. Regeneration becomes an explicit, reviewable action that changes a `.json` file a
//!    human can see in the diff.
//!
//! This file implements option 2. It is `#[ignore]`d so a normal `cargo test` never rewrites the
//! snapshot. Regenerate deliberately with:
//!
//! ```text
//! cargo test -p stackits-parser --test contract_fixtures -- --ignored
//! ```
//!
//! and commit the resulting JSON together with the code change that required it.

// The generator uses expect() on purpose: a failure here means the fixture set is incomplete,
// and a panic is the clearest possible report. This file never runs in a normal `cargo test`.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::json;
// S0-1.4: the parse-domain types stay in stackits-parser; the IPC envelopes come from the
// contracts crate. One generator writes both so a single command refreshes the whole snapshot.
use stackits_contracts::{
    AppError, AppInfo, ByteRange, EchoArgs, EchoResult, Encoding, FixturePayload, IpcFailure,
    IpcRequest, IpcResponse, IpcSuccess, Manifest, ProjectFrameHeader, SaveFrameMeta, TransferMode,
};
use stackits_parser::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseStats, SecurityReport,
    StrippedItem,
};

/// Repository root, derived from this integration test's manifest directory
/// (`crates/parser`). Going up two levels lands at the workspace root.
fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .canonicalize()
        .expect("repository root must be resolvable")
}

/// Directory that holds the Rust-authored snapshots.
fn fixture_dir() -> PathBuf {
    repo_root()
        .join("packages")
        .join("shared-types")
        .join("src")
        .join("contracts")
        .join("__fixtures__")
        .join("rust")
}

/// Write one JSON fixture, pretty-printed with two spaces to match Prettier's JSON style.
fn write_fixture<T: Serialize>(dir: &Path, name: &str, value: &T) {
    let mut text = serde_json::to_string_pretty(value).expect("contract value must serialize");
    text.push('\n');
    fs::write(dir.join(format!("{name}.json")), text).expect("fixture must be writable");
}

#[test]
// One long generator body is deliberate: the fixtures read as a single table of contract samples, and
// splitting it into helpers would separate each sample from the comment describing its edge case.
#[allow(clippy::too_many_lines)]
#[ignore = "fixtures are committed snapshots; run explicitly when the contract changes"]
fn generate_rust_contract_fixtures() {
    let dir = fixture_dir();
    fs::create_dir_all(&dir).expect("fixture directory must be creatable");

    // Each sample exercises the edge of its schema: optional fields both present and absent,
    // null vs missing, empty arrays, and both branches of the discriminated IPC union.
    write_fixture(
        &dir,
        "parse-options",
        &ParseOptions {
            strip_external: true,
            strip_scripts: false,
            max_nodes: Some(200_000),
        },
    );
    write_fixture(
        &dir,
        "parse-options-minimal",
        &ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: None,
        },
    );
    write_fixture(
        &dir,
        "parse-stats",
        &ParseStats {
            node_count: 42,
            max_depth: 7,
            duration_ms: 12.5,
        },
    );
    write_fixture(
        &dir,
        "diagnostic",
        &Diagnostic {
            level: DiagnosticLevel::Warn,
            code: "PARSE_USE_CYCLE".to_owned(),
            message: "use chain contains a cycle".to_owned(),
            node_id: Some(17),
            line: Some(23),
        },
    );
    write_fixture(
        &dir,
        "diagnostic-minimal",
        &Diagnostic {
            level: DiagnosticLevel::Info,
            code: "PARSE_TOO_LARGE".to_owned(),
            message: "node budget reached".to_owned(),
            node_id: None,
            line: None,
        },
    );
    write_fixture(
        &dir,
        "stripped-item",
        &StrippedItem {
            node_id: Some(3),
            what: "foreignObject".to_owned(),
            reason: "arbitrary HTML is not allowed".to_owned(),
        },
    );
    write_fixture(
        &dir,
        "security-report",
        &SecurityReport {
            stripped: vec![StrippedItem {
                node_id: Some(3),
                what: "script".to_owned(),
                reason: "scripts are never allowed".to_owned(),
            }],
            warnings: vec!["external reference removed".to_owned()],
        },
    );
    write_fixture(
        &dir,
        "flat-node",
        &FlatNode {
            id: 1,
            parent: -1,
            kind: "svg".to_owned(),
            attrs: vec![("viewBox".to_owned(), "0 0 100 50".to_owned())],
            children: vec![2, 3],
            text: None,
        },
    );
    write_fixture(
        &dir,
        "flat-node-with-text",
        &FlatNode {
            id: 4,
            parent: 2,
            kind: "text".to_owned(),
            attrs: vec![],
            children: vec![],
            text: Some("Fig. 1".to_owned()),
        },
    );
    write_fixture(
        &dir,
        "flat-ast",
        &FlatAst {
            nodes: vec![
                FlatNode {
                    id: 1,
                    parent: -1,
                    kind: "svg".to_owned(),
                    attrs: vec![("viewBox".to_owned(), "0 0 100 50".to_owned())],
                    children: vec![2],
                    text: None,
                },
                FlatNode {
                    id: 2,
                    parent: 1,
                    kind: "rect".to_owned(),
                    attrs: vec![
                        ("x".to_owned(), "1".to_owned()),
                        ("width".to_owned(), "4".to_owned()),
                    ],
                    children: vec![],
                    text: None,
                },
            ],
            root_ids: vec![1],
            diagnostics: vec![Diagnostic {
                level: DiagnosticLevel::Warn,
                code: "PARSE_USE_CYCLE".to_owned(),
                message: "use chain contains a cycle".to_owned(),
                node_id: Some(2),
                line: None,
            }],
            security: SecurityReport {
                stripped: vec![StrippedItem {
                    node_id: None,
                    what: "script".to_owned(),
                    reason: "scripts are never allowed".to_owned(),
                }],
                warnings: vec![],
            },
        },
    );
    write_fixture(
        &dir,
        "app-error",
        &AppError {
            code: "IPC_INVALID_ARG".to_owned(),
            message: "payload is empty".to_owned(),
            detail: Some(json!({ "field": "payload" })),
        },
    );
    write_fixture(
        &dir,
        "app-info",
        &AppInfo {
            name: "Stackits".to_owned(),
            version: "0.1.0".to_owned(),
        },
    );
    write_fixture(
        &dir,
        "echo-args-null",
        &EchoArgs {
            payload: serde_json::Value::Null,
        },
    );
    write_fixture(
        &dir,
        "echo-args-nested",
        &EchoArgs {
            payload: json!({
                "empty": {},
                "list": [1, 2, 3],
                "deep": { "a": { "b": { "c": [null, true, "x"] } } },
            }),
        },
    );
    write_fixture(
        &dir,
        "echo-result-null",
        &EchoResult {
            payload: serde_json::Value::Null,
        },
    );
    write_fixture(
        &dir,
        "ipc-request",
        &IpcRequest {
            encoding: Encoding::Json,
            transfer_mode: Some(TransferMode::Inline),
            payload: FixturePayload { value: 7 },
        },
    );
    write_fixture(
        &dir,
        "ipc-response-ok",
        &IpcResponse::Success(IpcSuccess {
            ok: true,
            data: FixturePayload { value: 7 },
        }),
    );
    write_fixture(
        &dir,
        "ipc-response-error",
        &IpcResponse::<FixturePayload>::Failure(IpcFailure {
            ok: false,
            error: AppError {
                code: "PARSE_INVALID_XML".to_owned(),
                message: "unclosed tag".to_owned(),
                detail: Some(json!({ "line": 3 })),
            },
        }),
    );

    // S0-4.2: the .stackits framing contracts. One sample with an asset and an original SVG,
    // one minimal sample, so both optional branches are pinned on both sides.
    let frame_header = ProjectFrameHeader {
        manifest: Manifest {
            format_version: 1,
            document_id: "doc-fixture".to_owned(),
            created_at: "2026-12-18T00:00:00.000Z".to_owned(),
            app_version: "0.0.0-test".to_owned(),
            asset_count: 1,
        },
        document_byte_length: 128,
        assets: vec![ByteRange {
            id: "asset-0".to_owned(),
            mime_type: "image/png".to_owned(),
            offset: 128,
            length: 64,
        }],
        original_svg: Some(ByteRange {
            id: "original.svg".to_owned(),
            mime_type: "image/svg+xml".to_owned(),
            offset: 192,
            length: 256,
        }),
    };
    write_fixture(&dir, "project-frame-header", &frame_header);
    write_fixture(
        &dir,
        "save-frame-meta",
        &SaveFrameMeta {
            path: "C:\\Users\\中文\\实验.stackits".to_owned(),
            header: frame_header,
        },
    );
}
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
    AppError, AppInfo, ByteRange, EchoArgs, EchoResult, Encoding, FixturePayload, IpcRequest,
    IpcResponse, Manifest, ProjectFrameHeader, SaveFrameMeta, TransferMode,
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

/// S0-4.2: the framing contracts travel as a `[u32 metaLen][JSON meta][raw body]` byte payload.
/// A one-sided camelCase/field rename must fail here, not silently produce a zero-length range.
#[test]
fn project_frame_contracts_roundtrip() {
    let header: ProjectFrameHeader = deserialize("project-frame-header");
    assert_eq!(
        header.manifest,
        Manifest {
            format_version: 1,
            document_id: "doc-fixture".to_owned(),
            created_at: "2026-12-18T00:00:00.000Z".to_owned(),
            app_version: "0.0.0-test".to_owned(),
            asset_count: 1,
        }
    );
    assert_eq!(header.document_byte_length, 128);
    assert_eq!(
        header.assets,
        vec![ByteRange {
            id: "asset-0".to_owned(),
            mime_type: "image/png".to_owned(),
            offset: 128,
            length: 64,
        }]
    );
    assert_eq!(
        header.original_svg.as_ref().map(|range| range.length),
        Some(256)
    );

    let meta: SaveFrameMeta = deserialize("save-frame-meta");
    assert_eq!(meta.path, "C:\\Users\\中文\\实验.stackits");
    assert_eq!(meta.header, header);
}
```

## 7. 性能证据与门禁接线

### `benchmarks/runner/suites/project.mjs`

```js
/**
 * `bench:project` — measures a `.stackits` save→load cycle including deflate and disk I/O.
 *
 * The runner has no dependencies and runs from a clean checkout before `pnpm install`, so this
 * suite re-states the shipped algorithms in plain JavaScript, exactly like `patch.mjs`:
 *
 * - `packages/core/src/model/project-io.ts` framing (`[u32 len][JSON][body]`),
 * - `packages/core/src/model/node-table.ts` bucket view / flat record,
 * - `apps/desktop/src-tauri/src/project_io.rs` ZIP32 container (method 8 / DEFLATE).
 *
 * Rust's own ZIP writer/reader is verified byte-for-byte by
 * `project_io::tests::zip_round_trip_preserves_bytes_and_names`, and the TS/Rust framing parity is
 * exercised by `packages/core/test/project-io.test.ts`; this suite supplies the *time* evidence for
 * S0-4.2 AC2 on a 200 000-node document.
 *
 * @module benchmarks/runner/suites/project
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

const BUCKET_COUNT = 512;

const u16 = (value) => {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value, 0);
  return buffer;
};
const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value, 0);
  return buffer;
};

/** CRC-32 table, identical to `crc32` in `apps/desktop/src-tauri/src/project_io.rs`. */
const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

/** @param {Buffer} data */
function crc32(data) {
  let crc = 0xffff_ffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

/**
 * @param {{ name: string, bytes: Buffer }[]} entries
 * @returns {Buffer}
 */
function writeZip(entries) {
  const locals = [];
  /** @type {Buffer[]} */
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    if (name.length > 0xffff) throw new RangeError(`ZIP entry name too long: ${entry.name}`);
    const compressed = deflateRawSync(entry.bytes);
    const checksum = crc32(entry.bytes);
    const local = Buffer.concat([
      u32(0x0403_4b50),
      u16(20),
      u16(0),
      u16(8),
      u16(0),
      u16(0),
      u32(checksum),
      u32(compressed.length),
      u32(entry.bytes.length),
      u16(name.length),
      u16(0),
      name,
      compressed,
    ]);
    locals.push(local);
    central.push(
      Buffer.concat([
        u32(0x0201_4b50),
        u16(20),
        u16(20),
        u16(0),
        u16(8),
        u16(0),
        u16(0),
        u32(checksum),
        u32(compressed.length),
        u32(entry.bytes.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]),
    );
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const eocd = Buffer.concat([
    u32(0x0605_4b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(directory.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, directory, eocd]);
}

/**
 * @param {Buffer} bytes
 * @returns {Map<string, Buffer>}
 */
function readZip(bytes) {
  let eocd = -1;
  for (let index = bytes.length - 22; index >= 0; index -= 1) {
    if (bytes.readUInt32LE(index) === 0x0605_4b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP EOCD not found");
  const count = bytes.readUInt16LE(eocd + 10);
  const directory = bytes.subarray(
    bytes.readUInt32LE(eocd + 16),
    bytes.readUInt32LE(eocd + 16) + bytes.readUInt32LE(eocd + 12),
  );
  /** @type {Map<string, Buffer>} */
  const entries = new Map();
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    if (directory.readUInt32LE(cursor) !== 0x0201_4b50)
      throw new Error("bad central directory signature");
    const nameLength = directory.readUInt16LE(cursor + 28);
    const name = directory.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const local = directory.readUInt32LE(cursor + 42);
    const localNameLength = bytes.readUInt16LE(local + 26);
    const localExtraLength = bytes.readUInt16LE(local + 28);
    const compressedLength = bytes.readUInt32LE(local + 18);
    const start = local + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(start, start + compressedLength);
    entries.set(name, inflateRawSync(compressed));
    cursor +=
      46 + nameLength + directory.readUInt16LE(cursor + 30) + directory.readUInt16LE(cursor + 32);
  }
  return entries;
}

/** @param {string} id */
function bucketIndex(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  return Math.abs(hash % BUCKET_COUNT);
}

/** @param {Record<string, any>} flat */
function createView(flat) {
  /** @type {Array<Record<string, any>>} */
  const buckets = Array.from({ length: BUCKET_COUNT }, () => ({}));
  for (const [id, node] of Object.entries(flat)) buckets[bucketIndex(id)][id] = node;
  return new Proxy(
    {},
    {
      get: (_t, property) =>
        typeof property === "string" ? buckets[bucketIndex(property)]?.[property] : undefined,
      ownKeys: () => buckets.flatMap((bucket) => Object.keys(bucket)),
      getOwnPropertyDescriptor: (_t, property) => {
        if (typeof property !== "string") return undefined;
        const node = buckets[bucketIndex(property)]?.[property];
        return node === undefined
          ? undefined
          : { configurable: true, enumerable: true, writable: false, value: node };
      },
    },
  );
}

/** @param {number} nodes */
function buildFlatDocument(nodes) {
  /** @type {Record<string, any>} */
  const flat = {};
  for (let i = 0; i < nodes; i += 1) {
    const id = `node_${i.toString(36).padStart(5, "0")}`;
    flat[id] = {
      id,
      kind: "rect",
      parentId: null,
      visible: true,
      locked: false,
      transform: [1, 0, 0, 1, i, i],
      opacity: 1,
      width: 10,
      height: 20,
      fill: "#ff0000",
    };
  }
  return flat;
}

/**
 * Build `project` suite descriptors.
 *
 * @param {{ derivedDir: string, nodeCounts?: readonly number[], iterations?: number }} options
 * @returns {Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => Promise<unknown>,
 * }>}
 */
export function describeProjectSuites({
  derivedDir,
  nodeCounts = DEFAULT_NODE_COUNTS,
  iterations = 3,
}) {
  return nodeCounts.map((nodes) => {
    const flat = buildFlatDocument(nodes);
    const document = JSON.stringify(flat);
    const manifest = {
      formatVersion: 1,
      documentId: `bench-${nodes}`,
      createdAt: "2026-12-18T00:00:00.000Z",
      appVersion: "bench",
      assetCount: 0,
    };
    const path = join(derivedDir, `project-${nodes}.stackits`);
    return {
      name: "project",
      fixture: `fixture-${nodes}.svg`,
      unitCount: nodes,
      unitLabel: "nodes",
      iterations,
      operation: async () => {
        // Save: Proxy view → plain record → framed bytes → ZIP → disk.
        const plain = { ...createView(flat) };
        const body = Buffer.from(JSON.stringify(plain), "utf8");
        const headerJson = Buffer.from(
          JSON.stringify({
            manifest,
            documentByteLength: body.length,
            assets: [],
          }),
          "utf8",
        );
        const archive = writeZip([
          { name: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest), "utf8") },
          {
            name: "document.json",
            bytes: Buffer.concat([u32(headerJson.length), headerJson, body]),
          },
        ]);
        await writeFile(path, archive);

        // Load: disk → ZIP → framed bytes → plain record → Proxy view.
        const entries = readZip(await readFile(path));
        const framed = entries.get("document.json");
        if (framed === undefined) throw new Error("document.json missing");
        const headerLength = framed.readUInt32LE(0);
        const parsedHeader = JSON.parse(framed.subarray(4, 4 + headerLength).toString("utf8"));
        const parsed = JSON.parse(framed.subarray(4 + headerLength).toString("utf8"));
        const view = createView(parsed);
        const firstId = Object.keys(parsed)[0];
        if (firstId === undefined || view[firstId]?.id !== firstId)
          throw new Error("hydrated node id mismatch");
        if (parsedHeader.documentByteLength !== framed.length - 4 - headerLength)
          throw new Error("documentByteLength mismatch");
        return document.length;
      },
    };
  });
}
```

### `benchmarks/runner/cli.mjs`

```js
#!/usr/bin/env node
/**
 * Benchmark runner CLI.
 *
 * Usage:
 *   node benchmarks/runner/cli.mjs gen      # write fixtures into benchmarks/derived
 *   node benchmarks/runner/cli.mjs parse    # measure SVG parsing, record parse.json
 *   node benchmarks/runner/cli.mjs render   # measure draw-call emission, record render.json
 *   node benchmarks/runner/cli.mjs patch    # measure a single node edit, record patch.json
 *   node benchmarks/runner/cli.mjs project   # measure a .stackits save→load cycle, record project.json
 *   node benchmarks/runner/cli.mjs gate     # evaluate recorded results against budgets
 *   node benchmarks/runner/cli.mjs all      # gen -> parse -> render -> patch -> project -> gate
 *
 * Every subcommand exits non-zero on failure, so `pnpm bench:gate` is usable in CI as-is.
 *
 * The runner intentionally depends on nothing outside Node's standard library: it must run on a
 * fresh clone before `pnpm install`, and it must not drag a licensed benchmark suite into a
 * buyout-priced product (architecture rule 10).
 *
 * @module benchmarks/runner/cli
 */

import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runSuite, writeReport } from "./harness.mjs";
import { DEFAULT_NODE_COUNTS, FILE_NAMES } from "./shared.mjs";
import { runGate } from "./suites/gate.mjs";
import { generateFixtures } from "./suites/gen.mjs";
import { describeParseSuites } from "./suites/parse.mjs";
import { describePatchBaseline, describePatchSuites } from "./suites/patch.mjs";
import { describeProjectSuites } from "./suites/project.mjs";
import { describeRenderSuites } from "./suites/render.mjs";

const RUNNER_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(RUNNER_DIR, "..", "..");
const DERIVED_DIR = join(REPO_ROOT, "benchmarks", "derived");

/**
 * @param {string} message
 */
function log(message) {
  process.stdout.write(`[bench] ${message}\n`);
}

/**
 * Parses `--nodes=1000,20000` and `--iterations=3` style flags.
 *
 * @param {readonly string[]} argv
 * @returns {{ nodeCounts: readonly number[], iterations: number | undefined }}
 */
function parseFlags(argv) {
  /** @type {readonly number[]} */
  let nodeCounts = DEFAULT_NODE_COUNTS;
  /** @type {number | undefined} */
  let iterations;

  for (const arg of argv) {
    if (arg.startsWith("--nodes=")) {
      const parts = arg.slice("--nodes=".length).split(",");
      const parsed = parts.map((part) => Number.parseInt(part.trim(), 10));
      // Every part must be a positive integer. Filtering bad parts out instead would silently
      // benchmark fewer fixtures than the caller asked for: `pnpm` on Windows collapses
      // `--nodes=1000,20000` into one token, and dropping the remainder turned a two-fixture run
      // into a one-fixture run whose later `parse` failed on a missing file.
      if (parsed.some((value) => !Number.isInteger(value) || value <= 0)) {
        throw new RangeError(`--nodes must list positive integers, received "${arg}"`);
      }
      nodeCounts = parsed;
    } else if (arg.startsWith("--iterations=")) {
      const parsed = Number.parseInt(arg.slice("--iterations=".length), 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new RangeError(`--iterations must be a positive integer, received "${arg}"`);
      }
      iterations = parsed;
    } else {
      throw new RangeError(`unknown flag "${arg}"`);
    }
  }

  return { nodeCounts, iterations };
}

/**
 * @param {readonly number[]} nodeCounts
 * @returns {Promise<void>}
 */
async function commandGen(nodeCounts) {
  await mkdir(DERIVED_DIR, { recursive: true });
  const written = await generateFixtures({ derivedDir: DERIVED_DIR, nodeCounts, log });
  await writeReport(
    DERIVED_DIR,
    "gen",
    written.map((entry) => ({
      name: "gen",
      fixture: `fixture-${entry.nodes}.svg`,
      iterations: 1,
      unitCount: entry.nodes,
      unitLabel: "elements",
      latencyMs: { p50: 0, p95: 0, mean: 0, min: 0, max: 0 },
      throughputPerSecond: 0,
      recordedAt: new Date().toISOString(),
    })),
  );
  log(`wrote ${written.length} fixture file(s) and ${FILE_NAMES.gen}`);
}

/**
 * @param {"parse" | "render" | "patch" | "project"} suiteName
 * @param {{ nodeCounts: readonly number[], iterations: number | undefined }} flags
 * @returns {Promise<void>}
 */
async function commandMeasure(suiteName, flags) {
  const descriptors =
    suiteName === "parse"
      ? await describeParseSuites({
          derivedDir: DERIVED_DIR,
          nodeCounts: flags.nodeCounts,
          iterations: flags.iterations ?? 3,
        })
      : suiteName === "project"
        ? describeProjectSuites({
            derivedDir: DERIVED_DIR,
            nodeCounts: flags.nodeCounts,
            iterations: flags.iterations ?? 3,
          })
        : suiteName === "render"
          ? describeRenderSuites({
              nodeCounts: flags.nodeCounts,
              iterations: flags.iterations ?? 5,
            })
          : [
              ...describePatchSuites({
                nodeCounts: flags.nodeCounts,
                iterations: flags.iterations ?? 20,
              }),
              describePatchBaseline(
                flags.nodeCounts[flags.nodeCounts.length - 1] ?? 200000,
                flags.iterations ?? 20,
              ),
            ];

  /** @type {import("./harness.mjs").SuiteResult[]} */
  const results = [];
  for (const descriptor of descriptors) {
    const result = await runSuite(descriptor);
    results.push(result);
    log(
      `${result.name} ${result.fixture}: p50=${result.latencyMs.p50}ms ` +
        `p95=${result.latencyMs.p95}ms throughput=${result.throughputPerSecond}/${result.unitLabel}/s`,
    );
  }

  const target = await writeReport(DERIVED_DIR, suiteName, results);
  log(`recorded ${results.length} result(s) -> ${target}`);
}

/**
 * Evaluates recorded results and prints one line per check.
 *
 * @returns {Promise<number>} Process exit code.
 */
async function commandGate() {
  const { checks, skippedSuites, unbudgeted, failed, passed } = await runGate({
    derivedDir: DERIVED_DIR,
  });

  for (const suite of skippedSuites) {
    log(`skip suite ${suite}: no recorded result (run \`pnpm bench:${suite}\` first)`);
  }
  for (const entry of unbudgeted) {
    log(`skip ${entry}: no budget defined for this fixture size`);
  }
  for (const check of checks) {
    const verdict = check.passed ? "ok  " : "FAIL";
    const suffix = check.note === undefined ? "" : ` (${check.note})`;
    log(
      `${verdict} ${check.suite}/${check.fixture} ${check.metric}=${check.actual} ` +
        `budget=${check.budget}${suffix}`,
    );
  }

  if (checks.length === 0) {
    log("gate: no budgeted results recorded yet - nothing to enforce");
    return 0;
  }
  log(`gate: ${passed} passed, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

/**
 * Entry point.
 *
 * @param {readonly string[]} argv `process.argv.slice(2)`.
 * @returns {Promise<number>} Process exit code.
 */
export async function main(argv) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  switch (command) {
    case "gen":
      await commandGen(flags.nodeCounts);
      return 0;
    case "parse":
      await commandMeasure("parse", flags);
      return 0;
    case "render":
      await commandMeasure("render", flags);
      return 0;
    case "patch":
      await commandMeasure("patch", flags);
      return 0;
    case "project":
      await commandMeasure("project", flags);
      return 0;
    case "gate":
      return commandGate();
    case "all":
      await commandGen(flags.nodeCounts);
      await commandMeasure("parse", flags);
      await commandMeasure("render", flags);
      await commandMeasure("patch", flags);
      await commandMeasure("project", flags);
      return commandGate();
    case undefined:
      log(
        "usage: node benchmarks/runner/cli.mjs <gen|parse|render|patch|project|gate|all> [--nodes=...] [--iterations=...]",
      );
      return 1;
    default:
      log(`unknown command "${command}"`);
      return 1;
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(
        `[bench] failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
```

### `benchmarks/runner/suites/gate.mjs`

```js
/**
 * `bench:gate` — turns recorded benchmark results into pass/fail.
 *
 * The gate is deliberately separate from the suites: a suite records what happened, the gate
 * decides whether that is acceptable. Keeping them apart means a slow machine can re-record
 * (`pnpm bench:gen`) without silently loosening the budget for everyone.
 *
 * Budgets are p95 latency per fixture size rather than absolute totals, because the product
 * promise is interactive responsiveness ("200 000 nodes must stay editable"), not aggregate
 * throughput.
 *
 * @module benchmarks/runner/suites/gate
 */

import { readReport } from "../harness.mjs";

/**
 * @typedef {{ p50: number, p95: number, mean: number, min: number, max: number }} LatencyStats
 * @typedef {{
 *   name: string, fixture: string, iterations: number, unitCount: number, unitLabel: string,
 *   latencyMs: LatencyStats, throughputPerSecond: number, recordedAt: string,
 * }} SuiteResult
 * @typedef {{ suite: string, fixture: string, metric: string, actual: number, budget: number, passed: boolean, note?: string }} GateCheck
 */

/**
 * Budget table: `suite -> fixture -> metric -> ceiling`.
 *
 * Numbers are ceilings with headroom for CI noise; they are not targets. A regression that pushes
 * past them is a real signal, and a pass does not mean the code is fast — only that it has not
 * become decisively slower.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>}
 */
export const BUDGETS = Object.freeze({
  parse: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 25 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 250 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 2500 }),
  }),
  render: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 10 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 120 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 1200 }),
  }),
  // A single node edit must stay inside one 60 fps frame (~16 ms) and comfortably under the
  // story's 5 ms gate, even at the 200 000-node ceiling. The bucket table writes O(1) buckets
  // regardless of document size, so the same tight budget applies to every fixture.
  patch: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 5 }),
  }),
  // AC2: one full .stackits save+load cycle at the 200 000-node / 50 MB ceiling must stay ≤ 5 s.
  // Smaller fixtures share the ceiling: the promise is about the large-file case, not micro speed.
  project: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
  }),
});

/**
 * Reads a dot-path metric such as `latencyMs.p95` from a suite result.
 *
 * @param {SuiteResult} result
 * @param {string} metric
 * @returns {number | null} Null when the metric does not exist (treated as a configuration error).
 */
export function readMetric(result, metric) {
  const parts = metric.split(".");
  /** @type {unknown} */
  let cursor = result;
  for (const part of parts) {
    if (typeof cursor !== "object" || cursor === null || !(part in cursor)) {
      return null;
    }
    cursor = /** @type {Record<string, unknown>} */ (cursor)[part];
  }
  return typeof cursor === "number" ? cursor : null;
}

/**
 * Evaluates one recorded suite result against the budget table.
 *
 * Returns `null` when there is no budget for this suite/fixture pair. That is a skip, not a
 * failure: fixtures are selectable (`--nodes=...`), so running the benchmark on an ad-hoc size is
 * legitimate and must not red the gate. It is *not* silent - the caller reports each skip.
 *
 * A suite that *has* a budget table but whose metric is missing from the recorded file is a genuine
 * failure: it means the result file was hand-edited or truncated.
 *
 * @param {SuiteResult} result
 * @returns {GateCheck[] | null} Null when this suite/fixture pair is unbudgeted.
 */
export function evaluateResult(result) {
  const fixtureBudgets = BUDGETS[result.name]?.[result.fixture];
  if (fixtureBudgets === undefined) {
    return null;
  }
  /** @type {GateCheck[]} */
  const checks = [];
  for (const [metric, budget] of Object.entries(fixtureBudgets)) {
    const actual = readMetric(result, metric);
    if (actual === null) {
      checks.push({
        suite: result.name,
        fixture: result.fixture,
        metric,
        actual: 0,
        budget,
        passed: false,
        note: `metric "${metric}" is missing from the recorded result`,
      });
      continue;
    }
    checks.push({
      suite: result.name,
      fixture: result.fixture,
      metric,
      actual,
      budget,
      passed: actual <= budget,
    });
  }
  return checks;
}

/**
 * Evaluates every recorded suite in `derivedDir`.
 *
 * Two kinds of absence are reported separately, and neither is a failure:
 *
 * - the suite never ran (whole file missing) -> `skippedSuites`
 * - the suite ran but this fixture has no budget -> `unbudgeted`, since `--nodes=` makes ad-hoc
 *   sizes a normal thing to measure
 *
 * A gate that reds on "nothing measured yet" trains people to ignore it, which is worse than a
 * gate that says exactly what it did not check.
 *
 * @param {{ derivedDir: string, suites?: readonly string[] }} options
 * @returns {Promise<{
 *   checks: GateCheck[],
 *   skippedSuites: string[],
 *   unbudgeted: string[],
 *   failed: number,
 *   passed: number,
 * }>}
 */
export async function runGate({ derivedDir, suites = ["parse", "render", "patch", "project"] }) {
  /** @type {GateCheck[]} */
  const checks = [];
  /** @type {string[]} */
  const skippedSuites = [];
  /** @type {string[]} */
  const unbudgeted = [];

  for (const suite of suites) {
    const report = await readReport(derivedDir, suite);
    if (report === null || report.results.length === 0) {
      skippedSuites.push(suite);
      continue;
    }
    for (const result of report.results) {
      const evaluated = evaluateResult(result);
      if (evaluated === null) {
        unbudgeted.push(`${result.name}/${result.fixture}`);
        continue;
      }
      checks.push(...evaluated);
    }
  }

  const failed = checks.filter((check) => !check.passed).length;
  return { checks, skippedSuites, unbudgeted, failed, passed: checks.length - failed };
}
```

### `package.json`

```json
{
  "name": "stackits",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits — offline-first SVG editor for scientific figures",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "packageManager": "pnpm@12.26.0",
  "engines": {
    "node": ">=22 <25"
  },
  "scripts": {
    "build": "pnpm -r build",
    "test": "vitest run",
    "test:web": "vitest run --config vitest.web.config.ts",
    "test:all": "pnpm test && pnpm test:web",
    "typecheck:test": "tsc -p tsconfig.test.json --noEmit",
    "test:watch": "vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "bench": "node benchmarks/runner/cli.mjs all",
    "bench:gen": "node benchmarks/files/generate.mjs && node benchmarks/files/count-nodes.mjs --check && node benchmarks/runner/cli.mjs gen",
    "bench:parse": "node benchmarks/runner/cli.mjs parse",
    "bench:parse:native": "cargo bench -p stackits-parser --bench parse-svg-bench",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:patch": "node benchmarks/runner/cli.mjs patch",
    "bench:project": "node benchmarks/runner/cli.mjs project",
    "bench:gate": "node benchmarks/runner/cli.mjs gate",
    "depcheck:arch": "node scripts/depcheck-arch.mjs",
    "verify": "pnpm lint && pnpm format:check && pnpm depcheck:arch && pnpm -r build && pnpm typecheck:test && pnpm typecheck:web && pnpm test && pnpm test:web",
    "clean": "node scripts/clean.mjs",
    "bundle:story": "node scripts/bundle-story.mjs",
    "bundle:story:s0-1-2": "node scripts/bundle-story-s0-1-2.mjs",
    "bundle:story:s0-1-3": "node scripts/bundle-story-s0-1-3.mjs",
    "bundle:story:s0-2-1": "node scripts/bundle-story-s0-2-1.mjs",
    "bundle:story:s0-7-1": "node scripts/bundle-story-s0-7-1.mjs",
    "bundle:story:s0-1-4": "node scripts/bundle-story-s0-1-4.mjs",
    "bundle:story:s0-3-1": "node scripts/bundle-story-s0-3-1.mjs",
    "bundle:story:s0-6-1": "node scripts/bundle-story-s0-6-1.mjs",
    "bundle:story:s0-5-1": "node scripts/bundle-story-s0-5-1.mjs",
    "bundle:story:s0-4-1a": "node scripts/bundle-story-s0-4-1a.mjs",
    "bundle:story:s0-4-1b": "node scripts/bundle-story-s0-4-1b.mjs",
    "typecheck:web": "pnpm --filter @stackits/ui typecheck:web"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/node": "^26.6.11",
    "@vitejs/plugin-react": "^5.2.0",
    "dependency-cruiser": "^18.9.0",
    "eslint": "^10.16.0",
    "eslint-config-prettier": "^10.1.9",
    "globals": "^17.15.0",
    "jsdom": "^27.4.0",
    "prettier": "^3.10.2",
    "typescript": "^5.9.3",
    "typescript-eslint": "^8.74.0",
    "vitest": "^5.1.2"
  }
}
```

### `.gitignore`

```text
# Dependencies
node_modules/
.pnpm-store/
.pnpm-debug.log*

# Build output
dist/
build/
out/
*.tsbuildinfo

# Rust
target/
**/*.rs.bk
Cargo.lock.bak

# Tauri regenerates the permission schemas from the plugin manifests on every build.
apps/desktop/src-tauri/gen/schemas/

# Verification screenshots
#
# Local evidence for a story's ACs (window geometry, native dialogs). PNGs of a
# 1536x864 desktop are a few hundred KB each and say nothing a reviewer can grep,
# so they stay out of history; the story's delivery document carries the facts.
.shots/

# Benchmark corpus
#
# B1-B5 are reproducible from fixed seeds with `pnpm bench:gen`, so committing
# 5-50 MiB SVGs would bloat history for no gain. `manifest.json` IS tracked:
# any drift in the generator shows up there as a reviewable diff.
benchmarks/files/B1-matplotlib-multipanel.svg
benchmarks/files/B2-ai-path-explosion.svg
benchmarks/files/B3-inkscape-deep-nesting.svg
benchmarks/files/B4-katex-formulas.svg
benchmarks/files/B5-extreme-50mb.svg
benchmarks/files/real/

# Benchmark artifacts
benchmarks/derived/*.json
benchmarks/derived/fixtures/
benchmarks/derived/*.svg
benchmarks/derived/*.stackits

# Test / coverage output
coverage/
playwright-report/
test-results/
.vitest/

# Editor / OS
.vscode/*
!.vscode/extensions.json
.idea/
*.swp
.DS_Store
Thumbs.db
desktop.ini

# Local secrets (never committed; rule 7)
.env
.env.*
!.env.example
*.pem
*.key

# Logs
*.log
npm-debug.log*
pnpm-debug.log*

# Agent worktrees (harness scratch; each Story is merged into this repo)
.agents/

# Scratch files used to pass a multi-line commit message to `git commit -F`
.git-msg*.txt
```

## 8. 设计记录与交付说明

### `docs/adr/0010-project-container-framing.md`

```markdown
# ADR 0010 — `.stackits` 容器与原始字节帧

- 状态：Accepted（S0-4.2）
- 日期：2026-12-18
- 关联 Story：S0-4.2（磁盘持久化）

## 背景

文档模型已是唯一真相，但落盘格式此前未定义。必须同时满足：20 万节点不因 IPC JSON 编码膨胀；Windows 中文路径不得丢失；不绑定 Konva 序列化；安全备份（原始 SVG）与资源字节可往返；离线环境不能引入新的 ZIP crate。

## 决策

1. `.stackits` 是 **DEFLATE 压缩的 ZIP32 归档**，固定条目：`manifest.json`、`document.json`、可选 `assets/<n>` 与 `original.svg`。`formatVersion = 1`，写入时校验；未知版本以稳定错误码拒绝，不做猜测性兼容。
2. ZIP64 不实现；任何条目/归档超过 `u32::MAX` 一律返回 `PROJECT_IO` 错误，不静默截断。项目根目录已锁定 `flate2`，用它做 DEFLATE；CRC-32 表在本模块内实现（flate2 不重导出）。
3. IPC **不传 JSON 化的大对象**：save 收到一个原始字节 payload，load 返回一个原始字节 payload。字节布局为 `[u32 LE metaLen][UTF-8 JSON meta][body]`：
   - save 的 meta 是 `SaveFrameMeta { path, header }`；body 是 `document.json` 字节 + 各 asset 字节 + 可选原始 SVG 字节。
   - load 的 meta 是 `ProjectFrameHeader`；body 布局相同。
   - 路径与帧头放在 body 前缀而不是 Tauri HTTP headers，因为 headers 的 ByteString 无法承载中文 Windows 路径。
4. `ProjectFrameHeader` 描述 body 切分：`documentByteLength` + `assets: ByteRange[]` + `originalSvg?: ByteRange`。前端水合时只读切片、不整体复制（Proxy 视图摊平后交给 IPC）。
5. 契约唯一源在 `packages/shared-types/src/contracts/project.ts`（zod）；Rust 镜像在 `crates/contracts/src/lib.rs`（serde / camelCase / deny_unknown_fields）。双方通过 `__fixtures__/{rust,ts}/` 双向快照校验。
6. 前端通过 Web Worker 调用 raw IPC；主线程只做结构化和水合，不持有大文档的可变副本。Rust 侧归档读写在 `spawn_blocking` 上执行。
7. 新增稳定错误码 `PROJECT_IO`、`PROJECT_INVALID_ARCHIVE`、`PROJECT_VERSION_UNSUPPORTED`；前端只按 code 分支，不解析 message。

## 备选与理由

- **JSON 文件代替 ZIP**：资源无法内嵌，且没有 manifest/原始备份的自然位置 → 否决。
- **把 meta 放进 IPC headers**：中文路径被 ByteString 破坏 → 否决（已实测过的约束）。
- **引入 `zip` crate**：离线环境无法拉取；自实现 ZIP32 子集已覆盖全部所需字段 → 选择自实现，代价是需显式校验 u16/u32 边界（曾出现把 entry count/name length 写成 u32 的编码 bug，已由双向测试覆盖）。
- **让 load 直接返回 `DocumentModel` JSON**：再次把大文档 JSON 化，违背性能目标 → 否决。

## 后果

- save/load 契约只接受原始字节，JSON body 会以 `IPC_INVALID_ARG` 拒绝。
- Proxy 视图不可 `structuredClone`，落盘前必须摊平为普通记录；读取后再水合。
- 归档超过 4 GiB 或条目数超过 65535 属于显式失败，不是静默降级。
- 新契约面增加 7 个 zod schema + 4 个 Rust struct，已纳入双向 fixtures 与 parity 单测。
```

### `docs/story-S0-4.2-files.md`

```markdown
# S0-4.2 交付说明 — 磁盘持久化

## 改动文件（仓库相对路径）

### 契约
- `packages/shared-types/src/contracts/project.ts`：新增 `ManifestSchema`、`ByteRangeSchema`、`ProjectFrameHeaderSchema`、`AssetPayloadSchema`、`SaveStackitsRequestSchema`、`LoadStackitsResponseSchema`、`SaveFrameMetaSchema` 与 infer 类型；`formatVersion` 用 `z.literal(1)`。
- `packages/shared-types/src/contracts/error-codes.ts` / `crates/contracts/src/error_codes.rs`：新增 `PROJECT_IO`、`PROJECT_INVALID_ARCHIVE`、`PROJECT_VERSION_UNSUPPORTED`；parity 单测覆盖。
- `crates/contracts/src/lib.rs`：Rust serde 镜像（camelCase + deny_unknown_fields）。
- `packages/shared-types/src/contracts/__fixtures__/{rust,ts}/project-frame-header.json`、`save-frame-meta.json`：双向快照，含中文路径与可选 `originalSvg`。
- `packages/shared-types/test/contracts.test.ts`、`crates/parser/tests/contract_fixtures.rs`、`crates/parser/tests/contract_ts_fixtures.rs`：注册新 schema 与断言。

### 核心 / Rust
- `packages/core/src/model/project-io.ts`：`encodeSaveFrame` / `decodeLoadFrame` / 校验切分边界；`packages/core/src/model/node-table.ts` 新增 `hydrateNodeTable`；`packages/core/src/index.ts` 导出。
- `apps/desktop/src-tauri/src/project_io.rs`：ZIP32 写/读、CRC-32、frame 编解码、manifest 版本校验、字节范围边界断言。
- `apps/desktop/src-tauri/src/commands.rs`：`save_stackits_file(request)` 与 `load_stackits_file(path)`，raw body 校验、`spawn_blocking`、稳定错误码。
- `apps/desktop/src-tauri/src/lib.rs` / `Cargo.toml` / 根 `Cargo.toml`：命令注册、flake2 依赖、workspace 成员。

### 前端
- `apps/ui/src/tauri-bridge.ts`：`invokeRawCommand` 直接传 `ArrayBuffer`，`saveStackits/loadStackits` 封装。
- `apps/ui/src/project-worker.ts` / `apps/ui/web/project.worker.ts` / `apps/ui/web/project-worker-client.ts`：Worker 边界与主线程代理；未知 kind 抛错。
- `apps/ui/web/main.tsx` / `apps/ui/src/index.ts`：挂载与导出。

### 测试 / 基准 / 文档
- `packages/core/test/project-io.test.ts`（7 测试）、`apps/ui/test/project-worker.test.ts`（5 测试）。
- `benchmarks/runner/suites/project.mjs`：0 依赖 Node 复刻 ZIP/framing/Proxy，记录落盘+读取耗时。
- `benchmarks/runner/{cli.mjs,suites/gate.mjs}`、`package.json`：`bench:project` 与三档 ≤5000ms 门禁。
- `docs/adr/0010-project-container-framing.md`：容器/帧设计决策。

## 验收结果

- AC1 往返：`project-io.test.ts` 与 Rust `zip_round_trip` 均通过；Proxy 视图摊平→字节→水合后 ID 与结构一致。
- AC2 性能：`pnpm bench:project` 实测 1000/20000/200000 节点 p50 分别 28.044ms / 140.832ms / 1796.076ms；`pnpm bench:gate` 3 passed 0 failed（≤5000ms）。UI 线程只在 Worker 中处理字节。
- AC3 容器：`manifest.json`、`document.json`、`assets/<n>`、`original.svg`；`formatVersion=1`。
- AC4 门禁：`pnpm verify`（含 `typecheck:test`）与 `cargo test --workspace --offline` 全绿。

## 防错自检

- A（大小写）：camelCase 由 zod schema 与 Rust `rename_all` 双向 fixtures 约束；已核对。
- B（命名空间）：不涉及，新契约不是 SVG 属性。
- C（取值）：`project-io.test.ts` 与 Rust 单测覆盖空 body、截断 meta、越界范围、未知版本。
- D（正则）：不涉及，无正则解析。
- E（CLI）：`bench:project` 的 `--nodes` / `--iterations` 已支持 `--key=value` 与 `--key value`，未知参数抛错（沿用 cli.mjs 通用解析）。
- F（Windows DLL）：不涉及新增 tauri-linked test binary。
- G（编码）：fixtures 含中文路径且以 UTF-8 无 BOM 写入，新增文件均为 LF。
- H（错误语义）：落盘失败走稳定错误码 `PROJECT_*`；文档内容问题不在此 Story 范围。
- I（JSDoc）：新增/修改 JSDoc 块已通过 `pnpm typecheck:test`。
```
