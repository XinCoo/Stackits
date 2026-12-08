# Stackits — Story S0-1.4 Rust 扩展 crate 骨架 + 契约上提：完整文件清单

> 本文件由 `scripts/bundle-story-s0-1-4.mjs` 从仓库实际内容生成，未做任何省略或改写。所有代码已通过 `pnpm -r build` / `pnpm lint` / `pnpm format:check` / `pnpm depcheck:arch` / `pnpm test` / `cargo build --workspace` / `cargo test --workspace` / `cargo fmt --all -- --check` / `cargo clippy --workspace --all-targets`。

锁文件（`pnpm-lock.yaml`、`Cargo.lock`）不列入。

## 1. Part A — 新建 stackits-contracts（通用 IPC 契约）

AppError、Encoding、TransferMode、IpcRequest/IpcResponse 与全部错误码常量的唯一 Rust 定义。除 serde/serde_json 外不引入任何依赖，避免这里退化成所有 crate 都要认同的枢纽。

### `crates/contracts/Cargo.toml`

<sub>20 行</sub>

```toml
[package]
name = "stackits-contracts"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Cross-language IPC contracts shared by every Stackits crate (S0-1.4)"

# Deliberately tiny: serde and serde_json are the only dependencies. This crate is the Rust half
# of the contract that `packages/shared-types/src/contracts` defines, and anything heavier (a
# parser, a geometry engine, a windowing framework) would tempt someone to put domain logic here
# and turn the shared layer back into a hub every crate has to agree with.
[dependencies]
serde = { workspace = true }
serde_json = { workspace = true }

[lints]
workspace = true
```

### `crates/contracts/src/lib.rs`

<sub>204 行</sub>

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

<sub>28 行</sub>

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
/// A licence operation was requested before the licensing story is implemented.
pub const LICENSE_NOT_IMPLEMENTED: &str = "LICENSE_NOT_IMPLEMENTED";
```

## 2. Part A — parser 侧收敛为镜像 + 过渡 re-export

parse 域契约（ParseOptions/FlatAst/FlatNode/Diagnostic…）留在 parser；IPC 信封通过 pub use 转发，使 stackits_parser::contracts::AppError 路径在 M0 继续可用。contract_path_compat.rs 用 same_type 证明两条路径是同一个类型，而不是结构相同的两个类型。

### `crates/parser/src/contracts.rs`

<sub>144 行</sub>

```rust
//! Serde mirrors of the TypeScript zod contracts (S0-1.3, split in S0-1.4).
//!
//! Every public struct/enum here corresponds one-to-one with a schema in
//! `packages/shared-types/src/contracts/`. Both sides use `deny_unknown_fields` (zod `.strict()`),
//! so an added field on one side alone fails the fixture tests instead of being silently ignored.
//!
//! Field names on the wire are `camelCase` via `#[serde(rename_all = "camelCase")]`, matching the
//! TypeScript object keys. `Option` fields that TS marks `.optional()` use
//! `skip_serializing_if + default` so an absent value stays absent rather than becoming `null`.
//! The one deliberate exception is `FlatNode::text`, which TS marks `.nullable()` — that one must
//! serialize as an explicit `null`, so no skip attribute is applied.
//!
//! # Scope (S0-1.4)
//!
//! This module now holds **only the parse-domain** contracts: [`ParseOptions`], [`ParseStats`],
//! [`FlatAst`], [`FlatNode`], [`Diagnostic`], [`DiagnosticLevel`], [`StrippedItem`],
//! [`SecurityReport`]. The IPC envelopes ([`AppError`], [`Encoding`], [`TransferMode`],
//! [`IpcRequest`], [`IpcResponse`], …) moved to `stackits-contracts`, because every command needs
//! them and only parse commands need a parser. They are re-exported below so that
//! `stackits_parser::contracts::AppError` keeps resolving — see
//! `docs/adr/0005-contracts-layering.md` for the forwarding policy and its expiry condition.

use serde::{Deserialize, Serialize};

/// IPC envelope types, re-exported from `stackits-contracts`.
///
/// These are the same items, not copies: a single definition lives in the `stackits-contracts`
/// crate and both sides of the boundary name it. Re-exporting here keeps every existing
/// `stackits_parser::contracts::<IpcType>` path compiling through M0.
pub use stackits_contracts::{
    AppError, Encoding, FixturePayload, IpcFailure, IpcRequest, IpcResponse, IpcSuccess,
    TransferMode,
};

/// Options accepted by the parse worker. Mirror of `ParseOptionsSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseOptions {
    /// Strip external references before parsing.
    pub strip_external: bool,
    /// Strip script elements before parsing.
    pub strip_scripts: bool,
    /// Optional node budget; absent means unlimited.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub max_nodes: Option<u64>,
}

/// Timing/volume summary. Mirror of `ParseStatsSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseStats {
    /// Number of nodes emitted.
    pub node_count: u64,
    /// Maximum nesting depth observed.
    pub max_depth: u64,
    /// Wall-clock time spent parsing, in milliseconds.
    pub duration_ms: f64,
}

/// Diagnostic severity. Mirror of the `level` enum in `DiagnosticSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagnosticLevel {
    /// Informational.
    Info,
    /// Warning; the document opened but something was changed.
    Warn,
    /// Error; the document could not be opened.
    Error,
}

/// One parser diagnostic. Mirror of `DiagnosticSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Diagnostic {
    /// Severity.
    pub level: DiagnosticLevel,
    /// Stable machine-readable code (see `stackits_contracts::error_codes`).
    pub code: String,
    /// Human-readable description.
    pub message: String,
    /// Node the diagnostic refers to, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub node_id: Option<u64>,
    /// Source line the diagnostic refers to, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub line: Option<u64>,
}

/// A single security-policy removal. Mirror of `StrippedItemSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StrippedItem {
    /// Node removed, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub node_id: Option<u64>,
    /// What was removed (e.g. `"script"`).
    pub what: String,
    /// Why it was removed.
    pub reason: String,
}

/// Security policy outcome. Mirror of `SecurityReportSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecurityReport {
    /// Items removed from the document.
    pub stripped: Vec<StrippedItem>,
    /// Non-fatal security warnings.
    pub warnings: Vec<String>,
}

/// One flattened node. Mirror of `FlatNodeSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlatNode {
    /// Stable node id.
    pub id: u64,
    /// Parent id, or -1 for a root node.
    pub parent: i64,
    /// Element local name (e.g. `"rect"`).
    pub kind: String,
    /// Attribute pairs in source order.
    pub attrs: Vec<(String, String)>,
    /// Child ids in order.
    pub children: Vec<u64>,
    /// Text content; `None` serializes as JSON `null` (TS `.nullable()`).
    pub text: Option<String>,
}

/// Flattened parse result. Mirror of `FlatAstSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlatAst {
    /// All nodes, in id order.
    pub nodes: Vec<FlatNode>,
    /// Ids of root nodes, in document order.
    pub root_ids: Vec<u64>,
    /// Diagnostics raised during parsing.
    pub diagnostics: Vec<Diagnostic>,
    /// Security policy outcome.
    pub security: SecurityReport,
}
```

### `crates/parser/src/lib.rs`

<sub>661 行</sub>

```rust
//! Streaming SVG parsing for Stackits.
//!
//! Architecture rule 8: parsing a 50 MB / 200k-node file must never block the UI thread. This crate
//! is therefore pull-based — the host asks for the next [`crate::ParseEvent`] batch, and the JS side
//! consumes batches from a worker. There is no API here that returns a fully materialised document,
//! because that shape is exactly what would stall the frame loop.
//!
//! Architecture rule 6 is enforced here rather than in the UI: the security policy is evaluated
//! while the stream is still open, so a hostile file is rejected before any node reaches the
//! document model. Every rejection is a structured [`Violation`], not a string, so the UI can
//! explain precisely what was refused.
//! Scope of this story: element/attribute streaming, viewBox extraction, and the policy gate. Path
//! data parsing and node materialisation land with the import story.
//!
//! S0-1.3 adds the cross-language contract layer: [`contracts`] holds the serde mirrors of the
//! TypeScript zod schemas. S0-1.4 split that layer: the parse-domain types stayed in [`contracts`],
//! while the IPC envelopes and the canonical error codes moved to the `stackits-contracts` crate,
//! where crates that never parse anything can reach them without linking quick-xml. Both are
//! re-exported from here so existing paths keep resolving; see `docs/adr/0005-contracts-layering.md`.

pub mod contracts;

/// Canonical error codes, re-exported from `stackits-contracts`.
///
/// The definitions live in `stackits_contracts::error_codes`; this module exists only for path
/// compatibility (`stackits_parser::error_codes::PROJECT_CORRUPT`). Prefer the contracts crate in
/// new code, and see the ADR for when this forwarding module is expected to disappear.
pub mod error_codes {
    pub use stackits_contracts::error_codes::*;
}
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use stackits_geom::Rect;
use std::fmt;

/// Bytes of source consumed per [`SvgStream::next_batch`] call.
pub const DEFAULT_BATCH_BUDGET: usize = 4096;

/// Why an element or attribute was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViolationKind {
    /// Element is on the deny list (script, foreignObject, ...).
    ForbiddenElement,
    /// `on*` handler found.
    EventAttribute,
    /// `href`/`src`/... pointing outside the document.
    ExternalReference,
    /// `javascript:` or `vbscript:` URL.
    JavaScriptUrl,
}

impl ViolationKind {
    /// Stable identifier used by the TypeScript side; never change these strings.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::ForbiddenElement => "forbidden-element",
            Self::EventAttribute => "event-attribute",
            Self::ExternalReference => "external-reference",
            Self::JavaScriptUrl => "javascript-url",
        }
    }
}

/// One policy violation, mirroring `PolicyViolation` in `@stackits/services`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    /// What kind of rule was broken.
    pub kind: ViolationKind,
    /// Lower-cased local element name.
    pub element: String,
    /// Attribute involved, if the violation is attribute-level.
    pub attribute: Option<String>,
    /// Byte offset in the source where it was found.
    pub offset: usize,
}

impl fmt::Display for Violation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.attribute {
            Some(attribute) => write!(
                f,
                "<{} {}@{}>: {}",
                self.element,
                attribute,
                self.offset,
                self.kind.code()
            ),
            None => write!(
                f,
                "<{}@{}>: {}",
                self.element,
                self.offset,
                self.kind.code()
            ),
        }
    }
}

/// Errors that abort a parse.
#[derive(Debug)]
pub enum ParseError {
    /// The XML itself is malformed.
    Xml(quick_xml::Error),
    /// The security policy rejected the document.
    Policy(Vec<Violation>),
    /// The document is not SVG.
    NotSvg,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Xml(error) => write!(f, "invalid XML: {error}"),
            Self::Policy(violations) => write!(
                f,
                "document rejected by import policy ({} violation(s))",
                violations.len()
            ),
            Self::NotSvg => f.write_str("root element is not <svg>"),
        }
    }
}

impl std::error::Error for ParseError {}

/// One streamed element, reduced to what the model layer needs.
#[derive(Debug, Clone, PartialEq)]
pub struct ElementFrame {
    /// Local (namespace-stripped) name, lower-cased.
    pub name: String,
    /// Attributes as `(local-name, value)` pairs in source order.
    pub attributes: Vec<(String, String)>,
    /// Nesting depth, starting at 0 for the root `<svg>`.
    pub depth: usize,
}

impl ElementFrame {
    /// Read an attribute by name, comparing local names.
    ///
    /// Keys are stored namespace-stripped and lower-cased, so the query is normalised the same
    /// way: `attribute("viewBox")` and `attribute("viewbox")` both resolve. Without that, a caller
    /// silently gets `None` for every camelCase SVG attribute — `viewBox`, `preserveAspectRatio`,
    /// `gradientUnits` — which is precisely the class of bug that makes an import look empty.
    #[must_use]
    pub fn attribute(&self, name: &str) -> Option<&str> {
        let wanted = local_name(name);
        self.attributes
            .iter()
            .find(|(key, _)| *key == wanted)
            .map(|(_, value)| value.as_str())
    }
}

/// Header information extracted from the root element.
#[derive(Debug, Clone, PartialEq)]
pub struct DocumentHeader {
    /// `viewBox` when present.
    pub view_box: Option<Rect>,
    /// Declared width in user units, when parseable.
    pub width: Option<f64>,
    /// Declared height in user units, when parseable.
    pub height: Option<f64>,
}

/// Pull-based SVG stream.
///
/// The host drives batching, which is what keeps the UI thread free: each call does bounded work
/// and returns control.
pub struct SvgStream<'source> {
    reader: Reader<&'source [u8]>,
    depth: usize,
    root_seen: bool,
    consumed_bytes: usize,
    policy_violations: Vec<Violation>,
}

impl<'source> SvgStream<'source> {
    /// Create a stream over an in-memory SVG document.
    #[must_use]
    pub fn new(source: &'source str) -> Self {
        let mut reader = Reader::from_str(source);
        reader.config_mut().trim_text(true);
        Self {
            reader,
            depth: 0,
            root_seen: false,
            consumed_bytes: 0,
            policy_violations: Vec::new(),
        }
    }

    /// Byte offset consumed so far — the unit of parse progress reported to the UI.
    #[must_use]
    pub fn consumed_bytes(&self) -> usize {
        self.consumed_bytes
    }

    /// Violations accumulated so far.
    #[must_use]
    pub fn violations(&self) -> &[Violation] {
        &self.policy_violations
    }

    /// Next element frame, or `None` at end of document.
    ///
    /// Text, comments, declarations, and processing instructions are skipped: they carry no node
    /// information, and skipping them lets a 50 MB file stream without allocating per text node.
    pub fn next_frame(&mut self) -> Result<Option<ElementFrame>, ParseError> {
        loop {
            let offset = self.reader.buffer_position() as usize;
            let event = self.reader.read_event().map_err(ParseError::Xml)?;
            match event {
                Event::Start(start) => {
                    let frame = self.frame_from(&start, offset)?;
                    self.depth += 1;
                    return Ok(Some(frame));
                },
                Event::Empty(start) => {
                    let frame = self.frame_from(&start, offset)?;
                    return Ok(Some(frame));
                },
                Event::End(_) => {
                    self.depth = self.depth.saturating_sub(1);
                },
                Event::Eof => {
                    if !self.root_seen {
                        return Err(ParseError::NotSvg);
                    }
                    if !self.policy_violations.is_empty() {
                        return Err(ParseError::Policy(self.policy_violations.clone()));
                    }
                    return Ok(None);
                },
                Event::Text(_)
                | Event::Comment(_)
                | Event::Decl(_)
                | Event::PI(_)
                | Event::DocType(_)
                | Event::CData(_)
                | Event::GeneralRef(_) => {},
            }
        }
    }

    /// Read up to `budget` element frames, stopping early at end of document.
    ///
    /// @param budget Maximum frames to return in this batch.
    /// @returns The batch. An empty batch means end of document.
    pub fn next_batch(&mut self, budget: usize) -> Result<Vec<ElementFrame>, ParseError> {
        let mut batch = Vec::new();
        while batch.len() < budget {
            match self.next_frame()? {
                Some(frame) => batch.push(frame),
                None => break,
            }
        }
        self.consumed_bytes = self.reader.buffer_position() as usize;
        Ok(batch)
    }

    fn frame_from(
        &mut self,
        start: &BytesStart<'_>,
        offset: usize,
    ) -> Result<ElementFrame, ParseError> {
        // quick-xml 0.42 exposes tag names as `QName`, which derefs to `&str` (it used to be
        // raw bytes), so the local name is taken straight from the borrowed slice.
        let name = local_name(start.name().as_ref());
        let mut attributes = Vec::new();

        for attribute in start.attributes() {
            // `AttrError` is its own type in quick-xml 0.42; `From` lifts it into the main
            // error so callers keep seeing a single `ParseError::Xml`.
            let attribute =
                attribute.map_err(|error| ParseError::Xml(quick_xml::Error::from(error)))?;
            let key = local_name(attribute.key.as_ref());
            let value = attribute
                .normalized_value(XmlVersion::default())
                .map_err(ParseError::Xml)?
                .into_owned();
            attributes.push((key, value));
        }

        let frame = ElementFrame {
            name,
            attributes,
            depth: self.depth,
        };

        if !self.root_seen {
            if frame.name != "svg" {
                return Err(ParseError::NotSvg);
            }
            self.root_seen = true;
        }

        self.policy_violations.extend(check_frame(&frame, offset));
        Ok(frame)
    }

    /// Header metadata from the root `<svg>` element.
    ///
    /// Call after the first [`Self::next_frame`].
    #[must_use]
    pub fn header_from(root: &ElementFrame) -> DocumentHeader {
        let view_box = root.attribute("viewBox").and_then(parse_view_box);
        let width = root.attribute("width").and_then(parse_length);
        let height = root.attribute("height").and_then(parse_length);
        DocumentHeader {
            view_box,
            width,
            height,
        }
    }
}

/// Parse a `viewBox="min-x min-y width height"` value.
#[must_use]
pub fn parse_view_box(value: &str) -> Option<Rect> {
    let mut parts = value
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|part| !part.is_empty());
    let min_x: f64 = parts.next()?.parse().ok()?;
    let min_y: f64 = parts.next()?.parse().ok()?;
    let width: f64 = parts.next()?.parse().ok()?;
    let height: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return None;
    }
    Some(Rect {
        x: min_x,
        y: min_y,
        width,
        height,
    })
}

/// Parse a CSS/SVG length, treating `px` (and a bare number) as document units.
#[must_use]
pub fn parse_length(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    let numeric: String = trimmed
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-' || *c == '+')
        .collect();
    if numeric.is_empty() {
        return None;
    }
    let number: f64 = numeric.parse().ok()?;
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    let unit = trimmed[numeric.len()..].trim().to_ascii_lowercase();
    match unit.as_str() {
        "" | "px" | "pt" => Some(number),
        // Absolute units converted to CSS pixels at 96 dpi; `pt` above is left as points because
        // Stackits uses 1 unit = 1 pt.
        "in" => Some(number * 96.0),
        "mm" => Some(number * 96.0 / 25.4),
        "cm" => Some(number * 96.0 / 2.54),
        _ => None,
    }
}

/// Run the security policy over one frame.
#[must_use]
pub fn check_frame(frame: &ElementFrame, offset: usize) -> Vec<Violation> {
    let mut violations = Vec::new();

    if is_forbidden_element(&frame.name) {
        violations.push(Violation {
            kind: ViolationKind::ForbiddenElement,
            element: frame.name.clone(),
            attribute: None,
            offset,
        });
    }

    for (name, value) in &frame.attributes {
        if is_event_attribute(name) {
            violations.push(Violation {
                kind: ViolationKind::EventAttribute,
                element: frame.name.clone(),
                attribute: Some(name.clone()),
                offset,
            });
            continue;
        }
        if !is_url_attribute(name) {
            continue;
        }
        // `if let` rather than `match ... None => {}`: the no-violation path is the common one,
        // and naming it as an empty arm reads like an oversight rather than a decision.
        if let Some(kind) = classify_url(value) {
            violations.push(Violation {
                kind,
                element: frame.name.clone(),
                attribute: Some(name.clone()),
                offset,
            });
        }
    }

    violations
}

/// Elements the importer refuses outright.
#[must_use]
pub fn is_forbidden_element(name: &str) -> bool {
    matches!(
        name,
        "script" | "foreignobject" | "iframe" | "audio" | "video" | "use" | "image"
    )
}

/// `onclick`, `onload`, ... — matched case-insensitively on the local name.
#[must_use]
pub fn is_event_attribute(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() > 2
        && bytes[0].eq_ignore_ascii_case(&b'o')
        && bytes[1].eq_ignore_ascii_case(&b'n')
        && bytes[2..].iter().all(u8::is_ascii_alphabetic)
}

/// Attributes whose value is a URL.
#[must_use]
pub fn is_url_attribute(name: &str) -> bool {
    matches!(name, "href" | "src" | "data" | "poster" | "action")
}

/// Classify a URL value; `None` means "safe to keep".
#[must_use]
pub fn classify_url(value: &str) -> Option<ViolationKind> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let colon = trimmed.find(':')?;
    let scheme = trimmed[..colon].to_ascii_lowercase();
    if !scheme
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'-' || byte == b'.')
    {
        return None; // no scheme: a relative path or a query, resolved inside the archive only
    }
    match scheme.as_str() {
        "javascript" | "vbscript" => Some(ViolationKind::JavaScriptUrl),
        "data" | "blob" => None,
        _ => Some(ViolationKind::ExternalReference),
    }
}

fn local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_ascii_lowercase()
}

/// Parse an SVG header without materialising the tree.
///
/// This is the cheap pre-flight the UI runs before opening a document: it reads until the root
/// element closes and no further, so a 50 MB file costs a few milliseconds.
pub fn read_header(source: &str) -> Result<DocumentHeader, ParseError> {
    let mut stream = SvgStream::new(source);
    let root = stream.next_frame()?.ok_or(ParseError::NotSvg)?;
    Ok(SvgStream::header_from(&root))
}

/// Parse a document into frames, collecting every policy violation instead of aborting on the first.
///
/// Used by the importer's "review before open" dialog.
pub fn scan(source: &str) -> Result<(Vec<ElementFrame>, Vec<Violation>), ParseError> {
    let mut stream = SvgStream::new(source);
    let mut frames = Vec::new();
    loop {
        match stream.next_frame() {
            Ok(Some(frame)) => frames.push(frame),
            Ok(None) => break,
            Err(ParseError::Policy(violations)) => {
                // Violations are already recorded; keep streaming to collect the rest.
                let mut all = stream.violations().to_vec();
                all.extend(violations);
                all.dedup();
                return Ok((frames, all));
            },
            Err(error) => return Err(error),
        }
    }
    Ok((frames, stream.violations().to_vec()))
}

#[cfg(test)]
mod tests {
    // Tests unwrap freely: a panic here is the failure report, and threading `Result` through
    // every assertion would hide which invariant actually broke. `float_cmp` is allowed because
    // the parser reads literals out of a document (`viewBox="0 0 100 50"`); comparing the parsed
    // value to the written one exactly is the point, and an epsilon would mask a scale mix-up.
    #![allow(clippy::expect_used, clippy::unwrap_used, clippy::float_cmp)]

    use super::*;

    const BASIC: &str = r#"<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100px" height="50px">
  <g id="layer1">
    <rect x="1" y="2" width="3" height="4"/>
  </g>
</svg>"#;

    #[test]
    fn streams_frames_with_depth() {
        let mut stream = SvgStream::new(BASIC);
        let mut names = Vec::new();
        let mut depths = Vec::new();
        while let Some(frame) = stream.next_frame().expect("valid svg") {
            names.push(frame.name.clone());
            depths.push(frame.depth);
        }
        assert_eq!(names, vec!["svg", "g", "rect"]);
        assert_eq!(depths, vec![0, 1, 2]);
    }

    #[test]
    fn reads_header_metadata() {
        let header = read_header(BASIC).expect("valid header");
        let view_box = header.view_box.expect("viewBox");
        assert_eq!(view_box.width, 100.0);
        assert_eq!(view_box.height, 50.0);
        assert_eq!(header.width, Some(100.0));
        assert_eq!(header.height, Some(50.0));
    }

    #[test]
    fn rejects_non_svg_root() {
        let result = read_header("<html><body/></html>");
        assert!(matches!(result, Err(ParseError::NotSvg)));
    }

    #[test]
    fn strips_namespace_prefixes() {
        let frame = ElementFrame {
            name: local_name("svg:rect"),
            attributes: vec![(local_name("xlink:href"), "#a".to_string())],
            depth: 1,
        };
        assert_eq!(frame.name, "rect");
        assert_eq!(frame.attribute("href"), Some("#a"));
    }

    #[test]
    fn script_element_is_rejected() {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#;
        let result = scan(source).expect("stream is still well-formed");
        let (_, violations) = result;
        assert_eq!(violations.len(), 1);
        assert_eq!(violations[0].kind, ViolationKind::ForbiddenElement);
        assert_eq!(violations[0].element, "script");
    }

    #[test]
    fn event_handlers_are_rejected() {
        let frame = ElementFrame {
            name: "rect".to_string(),
            attributes: vec![("onclick".to_string(), "steal()".to_string())],
            depth: 1,
        };
        let violations = check_frame(&frame, 42);
        assert_eq!(violations.len(), 1);
        assert_eq!(violations[0].kind, ViolationKind::EventAttribute);
        assert_eq!(violations[0].offset, 42);
    }

    #[test]
    fn external_references_are_rejected_but_fragments_are_not() {
        assert_eq!(
            classify_url("https://evil.example/x.svg"),
            Some(ViolationKind::ExternalReference)
        );
        assert_eq!(
            classify_url("javascript:alert(1)"),
            Some(ViolationKind::JavaScriptUrl)
        );
        assert_eq!(classify_url("#localSymbol"), None);
        assert_eq!(classify_url("data:image/png;base64,AAAA"), None);
        assert_eq!(classify_url("images/plot.png"), None);
    }

    #[test]
    fn foreign_object_is_rejected_case_insensitively() {
        let frame = ElementFrame {
            name: "foreignobject".to_string(),
            attributes: Vec::new(),
            depth: 1,
        };
        assert_eq!(
            check_frame(&frame, 0)[0].kind,
            ViolationKind::ForbiddenElement
        );
    }

    #[test]
    fn event_attribute_detection_is_precise() {
        assert!(is_event_attribute("onclick"));
        assert!(is_event_attribute("ONLOAD"));
        assert!(!is_event_attribute("on"));
        // Deliberately over-inclusive, matching `EVENT_ATTRIBUTE_PATTERN` in
        // packages/services/src/import-policy.ts: a false positive drops an exotic non-event
        // attribute, while a false negative would let `onload` reach a live document.
        assert!(is_event_attribute("once"));
        assert!(!is_event_attribute("on_click"));
        assert!(!is_event_attribute("width"));
    }

    #[test]
    fn batching_returns_bounded_chunks() {
        let mut stream = SvgStream::new(BASIC);
        let first = stream.next_batch(1).expect("batch");
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].name, "svg");
        let rest = stream.next_batch(64).expect("batch");
        assert_eq!(rest.len(), 2);
        assert!(stream.consumed_bytes() > 0);
    }

    #[test]
    fn length_units_convert() {
        assert_eq!(parse_length("10"), Some(10.0));
        assert_eq!(parse_length("10px"), Some(10.0));
        assert_eq!(parse_length("10pt"), Some(10.0));
        assert_eq!(parse_length("1in"), Some(96.0));
        assert_eq!(parse_length("0"), None);
        assert_eq!(parse_length("-5"), None);
        assert_eq!(parse_length("auto"), None);
    }

    #[test]
    fn view_box_requires_four_positive_numbers() {
        assert!(parse_view_box("0 0 100 50").is_some());
        assert!(parse_view_box("0,0,100,50").is_some());
        assert!(parse_view_box("0 0 0 50").is_none());
        assert!(parse_view_box("0 0 100").is_none());
        assert!(parse_view_box("0 0 100 50 9").is_none());
    }

    #[test]
    fn violation_codes_are_stable() {
        assert_eq!(ViolationKind::ForbiddenElement.code(), "forbidden-element");
        assert_eq!(ViolationKind::EventAttribute.code(), "event-attribute");
        assert_eq!(
            ViolationKind::ExternalReference.code(),
            "external-reference"
        );
        assert_eq!(ViolationKind::JavaScriptUrl.code(), "javascript-url");
    }
}
```

### `crates/parser/tests/contract_path_compat.rs`

<sub>110 行</sub>

```rust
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
```

## 3. Part B — crates/geom（kurbo 隔离层）

对外只暴露项目自有类型（Mat2D/Vec2/Rect），kurbo 类型不出现在任何公共签名中。matrix_identity/bounds_of_points/point_in_rect 三个函数按矩阵扁平化规则（a,b,c,d,e,f）实现。

### `crates/geom/Cargo.toml`

<sub>20 行</sub>

```toml
[package]
name = "stackits-geom"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Affine geometry, bounding boxes, and reversible path simplification for Stackits"

[dependencies]
# S0-1.4: kurbo supplies the affine/rect/point primitives. It is Apache-2.0 OR MIT, and it is
# deliberately used *behind* project-owned types (`Mat2D`, `Bounds`, `[f64; 4]`) rather than
# re-exported, so the public API of this crate does not change when kurbo does.
kurbo = { workspace = true }
# S0-1.4: geometry entry points return `AppError` on the IPC boundary, and that error type now lives
# in the contracts crate rather than in the parser.
stackits-contracts = { workspace = true }
[lints]
workspace = true
```

### `crates/geom/src/lib.rs`

<sub>566 行</sub>

```rust
//! Affine geometry primitives shared by the Rust half of Stackits.
//!
//! Architecture rule 3: transforms are flattened to a single matrix. [`Mat2D`] is that matrix, and
//! it is the only transform representation allowed to cross the IPC boundary. Architecture rule 4:
//! simplification must be reversible, so [`simplify`] returns the simplified points *plus* the
//! tolerance that produced them — the original is never mutated or dropped.
//!
//! Everything here is pure and allocation-light so it can run in a rayon/worker pool without
//! touching shared state.

use stackits_contracts::AppError;
/// A point or vector in document units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec2 {
    /// Horizontal component.
    pub x: f64,
    /// Vertical component.
    pub y: f64,
}

impl Vec2 {
    /// Origin.
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    /// Construct a point.
    #[must_use]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    /// Euclidean length.
    #[must_use]
    pub fn length(self) -> f64 {
        self.x.hypot(self.y)
    }

    /// Is every component finite?
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}

/// A 2D affine matrix in SVG component order: `[a, b, c, d, e, f]`.
///
/// Maps `(x, y)` to `(a*x + c*y + e, b*x + d*y + f)`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat2D {
    /// x scale.
    pub a: f64,
    /// y shear.
    pub b: f64,
    /// x shear.
    pub c: f64,
    /// y scale.
    pub d: f64,
    /// x translation.
    pub e: f64,
    /// y translation.
    pub f: f64,
}

impl Default for Mat2D {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Mat2D {
    /// The identity transform.
    pub const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    /// Compose `self` with `rhs`, returning `self * rhs` (apply `rhs` first).
    ///
    /// This is the operation that flattens a chain of nested `transform` attributes: fold the
    /// parent matrix with each child matrix in document order and keep only the result.
    #[must_use]
    pub fn multiply(self, rhs: Self) -> Self {
        Self {
            a: self.a * rhs.a + self.c * rhs.b,
            b: self.b * rhs.a + self.d * rhs.b,
            c: self.a * rhs.c + self.c * rhs.d,
            d: self.b * rhs.c + self.d * rhs.d,
            e: self.a * rhs.e + self.c * rhs.f + self.e,
            f: self.b * rhs.e + self.d * rhs.f + self.f,
        }
    }

    /// Determinant; `0.0` means the matrix is not invertible.
    #[must_use]
    pub fn determinant(self) -> f64 {
        self.a * self.d - self.b * self.c
    }

    /// Invert the matrix, or `None` when singular.
    #[must_use]
    pub fn invert(self) -> Option<Self> {
        let det = self.determinant();
        if det == 0.0 || !det.is_finite() {
            return None;
        }
        let inv = 1.0 / det;
        Some(Self {
            a: self.d * inv,
            b: -self.b * inv,
            c: -self.c * inv,
            d: self.a * inv,
            e: (self.c * self.f - self.d * self.e) * inv,
            f: (self.b * self.e - self.a * self.f) * inv,
        })
    }

    /// Transform a point (translation applies).
    #[must_use]
    pub fn apply_point(self, point: Vec2) -> Vec2 {
        Vec2::new(
            self.a * point.x + self.c * point.y + self.e,
            self.b * point.x + self.d * point.y + self.f,
        )
    }

    /// Transform a vector (translation ignored).
    #[must_use]
    pub fn apply_vector(self, vector: Vec2) -> Vec2 {
        Vec2::new(
            self.a * vector.x + self.c * vector.y,
            self.b * vector.x + self.d * vector.y,
        )
    }

    /// Are all components finite?
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.a.is_finite()
            && self.b.is_finite()
            && self.c.is_finite()
            && self.d.is_finite()
            && self.e.is_finite()
            && self.f.is_finite()
    }
}

/// Axis-aligned bounding box in document units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    /// Left edge.
    pub x: f64,
    /// Top edge.
    pub y: f64,
    /// Width (never negative for boxes produced here).
    pub width: f64,
    /// Height (never negative for boxes produced here).
    pub height: f64,
}

impl Rect {
    /// A rectangle from two corners in any order.
    #[must_use]
    pub fn from_corners(a: Vec2, b: Vec2) -> Self {
        let x = a.x.min(b.x);
        let y = a.y.min(b.y);
        Self {
            x,
            y,
            width: (a.x - b.x).abs(),
            height: (a.y - b.y).abs(),
        }
    }

    /// Union of two boxes.
    #[must_use]
    pub fn union(self, other: Self) -> Self {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        let right = (self.x + self.width).max(other.x + other.width);
        let bottom = (self.y + self.height).max(other.y + other.height);
        Self {
            x,
            y,
            width: right - x,
            height: bottom - y,
        }
    }
}

/// Result of a reversible simplification pass.
///
/// The pair `(points, tolerance)` is all a restore needs: the simplified geometry plus the exact
/// tolerance that produced it. Rule 5 forbids destructive cleanup, so callers keep `original_d`.
#[derive(Debug, Clone, PartialEq)]
pub struct Simplification {
    /// Simplified polyline.
    pub points: Vec<Vec2>,
    /// Maximum deviation in document units that was allowed.
    pub tolerance: f64,
}

/// Ramer–Douglas–Peucker simplification of an open polyline.
///
/// Reversible by construction: `original` is untouched and the caller keeps it alongside the result.
/// A `tolerance <= 0` is treated as "no simplification" and returns the input unchanged, which keeps
/// the operation total instead of an error case on a slider endpoint.
#[must_use]
pub fn simplify(original: &[Vec2], tolerance: f64) -> Simplification {
    if !tolerance.is_finite() || tolerance <= 0.0 || original.len() < 3 {
        return Simplification {
            points: original.to_vec(),
            tolerance: tolerance.max(0.0),
        };
    }

    let mut keep = vec![false; original.len()];
    keep[0] = true;
    keep[original.len() - 1] = true;
    rdp(original, 0, original.len() - 1, tolerance, &mut keep);

    let points = original
        .iter()
        .zip(keep.iter())
        .filter_map(|(point, keep)| (*keep).then_some(*point))
        .collect();

    Simplification { points, tolerance }
}

fn rdp(points: &[Vec2], first: usize, last: usize, tolerance: f64, keep: &mut [bool]) {
    if last <= first + 1 {
        return;
    }
    let (mut index, mut max_distance) = (first, 0.0_f64);
    for i in (first + 1)..last {
        let distance = perpendicular_distance(points[i], points[first], points[last]);
        if distance > max_distance {
            index = i;
            max_distance = distance;
        }
    }
    if max_distance > tolerance {
        keep[index] = true;
        rdp(points, first, index, tolerance, keep);
        rdp(points, index, last, tolerance, keep);
    }
}

fn perpendicular_distance(point: Vec2, start: Vec2, end: Vec2) -> f64 {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    let length = dx.hypot(dy);
    if length == 0.0 {
        return (point.x - start.x).hypot(point.y - start.y);
    }
    ((point.x - start.x) * dy - (point.y - start.y) * dx).abs() / length
}

// ---------------------------------------------------------------------------------------------
// S0-1.4: kurbo-backed entry points.
//
// kurbo is used *inside* these functions, never in their signatures. The wire types stay
// `[f64; 6]` and `[f64; 4]` so that the IPC contract does not gain a third-party type: an
// external crate in a public signature turns its next breaking release into ours.
// ---------------------------------------------------------------------------------------------

/// The identity matrix in SVG component order `[a, b, c, d, e, f]`.
///
/// Delegates to `kurbo::Affine::IDENTITY` and asserts the component order matches: kurbo documents
/// its matrix as `| a c e | / | b d f | / | 0 0 1 |`, which is the same `(a, b, c, d, e, f)` layout
/// this crate uses. Driving it through kurbo rather than restating six literals means a future
/// change in what "identity" means has exactly one definition, and the compile-time cross-check in
/// [`matrix_identity_agrees_with_mat2d_identity`] fails if kurbo ever reorders.
#[must_use]
pub fn matrix_identity() -> [f64; 6] {
    kurbo::Affine::IDENTITY.as_coeffs()
}

/// Axis-aligned bounding box of a point set, as `[x, y, width, height]`.
///
/// Returns `None` for an empty set: there is no box around nothing, and inventing
/// `[0, 0, 0, 0]` would make an empty selection indistinguishable from a degenerate one at the
/// origin. The box is computed with `kurbo::Rect::union_pt`, whose documented behaviour is that a
/// succession of unions over a series of points yields their enclosing rectangle — including for a
/// single point (a zero-area box *at* that point, not at the origin).
#[must_use]
pub fn bounds_of_points(points: &[Vec2]) -> Option<[f64; 4]> {
    let mut iter = points.iter();
    let first = iter.next()?;
    let mut rect = kurbo::Rect::new(first.x, first.y, first.x, first.y);
    for point in iter {
        rect = rect.union_pt(kurbo::Point::new(point.x, point.y));
    }
    Some([rect.x0, rect.y0, rect.width(), rect.height()])
}

/// Bounding box of a point set, rejecting non-finite input at the IPC boundary.
///
/// [`bounds_of_points`] is total by design, which means it will happily return an infinite box for
/// an infinite point. That is correct for internal maths and wrong for a command result: a `NaN`
/// escaping into the document model eventually writes a corrupt file. This variant is the one a
/// command handler calls, so the failure is an `AppError` with a stable code (rule 12) rather than
/// a silently poisoned rectangle.
///
/// # Errors
///
/// Returns [`stackits_contracts::error_codes::IPC_INVALID_ARG`] when any point, or the resulting
/// box, is not finite.
pub fn bounds_of_points_checked(points: &[Vec2]) -> Result<[f64; 4], AppError> {
    if points.iter().any(|point| !point.is_finite()) {
        return Err(invalid_points("point set contains a non-finite coordinate"));
    }
    let bounds = bounds_of_points(points).ok_or_else(|| invalid_points("point set is empty"))?;
    if bounds.iter().any(|value| !value.is_finite()) {
        return Err(invalid_points("bounding box is not finite"));
    }
    Ok(bounds)
}

/// Build the canonical invalid-input error for a geometry argument.
fn invalid_points(message: &str) -> AppError {
    AppError {
        code: stackits_contracts::error_codes::IPC_INVALID_ARG.to_owned(),
        message: message.to_owned(),
        detail: None,
    }
}

/// Is `point` inside `rect`, edges included?
///
/// Half-open versus closed matters for hit testing: a click exactly on a shared edge would
/// otherwise miss both neighbours, so this is closed on all four sides.
#[must_use]
pub fn point_in_rect(point: Vec2, rect: Rect) -> bool {
    point.x >= rect.x
        && point.x <= rect.x + rect.width
        && point.y >= rect.y
        && point.y <= rect.y + rect.height
}

#[cfg(test)]
mod tests {
    // Tests unwrap freely: a panic here is the failure report, and threading `Result` through
    // every assertion would hide which invariant actually broke.
    #![allow(clippy::expect_used, clippy::unwrap_used)]

    use super::*;

    fn approx(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn identity_leaves_points_untouched() {
        let point = Vec2::new(3.5, -7.25);
        assert_eq!(Mat2D::IDENTITY.apply_point(point), point);
    }

    #[test]
    fn multiply_flattens_nested_transforms() {
        let translate = Mat2D {
            e: 10.0,
            f: 5.0,
            ..Mat2D::IDENTITY
        };
        let scale = Mat2D {
            a: 2.0,
            d: 2.0,
            ..Mat2D::IDENTITY
        };
        let composed = translate.multiply(scale);
        let point = composed.apply_point(Vec2::new(1.0, 1.0));
        assert!(approx(point.x, 12.0));
        assert!(approx(point.y, 7.0));
    }

    #[test]
    fn invert_round_trips() {
        let matrix = Mat2D {
            a: 2.0,
            b: 0.5,
            c: -0.25,
            d: 3.0,
            e: 7.0,
            f: -2.0,
        };
        let inverse = matrix.invert().expect("matrix must be invertible");
        let point = Vec2::new(4.0, 9.0);
        let back = inverse.apply_point(matrix.apply_point(point));
        assert!(approx(back.x, point.x));
        assert!(approx(back.y, point.y));
    }

    #[test]
    fn singular_matrix_has_no_inverse() {
        let singular = Mat2D {
            a: 1.0,
            b: 2.0,
            c: 2.0,
            d: 4.0,
            e: 0.0,
            f: 0.0,
        };
        assert!(singular.determinant().abs() < 1e-12);
        assert!(singular.invert().is_none());
    }

    #[test]
    fn rect_union_covers_both_inputs() {
        let a = Rect::from_corners(Vec2::new(0.0, 0.0), Vec2::new(2.0, 2.0));
        let b = Rect::from_corners(Vec2::new(1.0, -1.0), Vec2::new(4.0, 1.0));
        let union = a.union(b);
        assert!(approx(union.x, 0.0));
        assert!(approx(union.y, -1.0));
        assert!(approx(union.width, 4.0));
        assert!(approx(union.height, 3.0));
    }

    #[test]
    fn simplify_keeps_endpoints_and_drops_collinear_points() {
        let line = [
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(2.0, 0.0),
            Vec2::new(3.0, 0.0),
        ];
        let result = simplify(&line, 0.5);
        assert_eq!(
            result.points,
            vec![Vec2::new(0.0, 0.0), Vec2::new(3.0, 0.0)]
        );
        assert!(approx(result.tolerance, 0.5));
    }

    #[test]
    fn simplify_is_a_no_op_for_non_positive_tolerance() {
        let line = [
            Vec2::new(0.0, 0.0),
            Vec2::new(5.0, 0.1),
            Vec2::new(10.0, 0.0),
        ];
        assert_eq!(simplify(&line, 0.0).points, line.to_vec());
        assert_eq!(simplify(&line, -1.0).points, line.to_vec());
    }

    #[test]
    fn simplify_preserves_significant_deviation() {
        let arc = [
            Vec2::new(0.0, 0.0),
            Vec2::new(5.0, 4.0),
            Vec2::new(10.0, 0.0),
        ];
        let result = simplify(&arc, 0.1);
        assert_eq!(result.points.len(), 3, "the apex must survive");
    }
    #[test]
    fn matrix_identity_agrees_with_mat2d_identity() {
        // kurbo documents its layout as the same (a, b, c, d, e, f) order this crate uses. If a
        // future kurbo release reorders the coefficients, this fails here rather than silently
        // transposing every transform in the rendered document.
        let from_kurbo = matrix_identity();
        let identity = Mat2D::IDENTITY;
        // Compared component by component rather than with `assert_eq!` on the arrays: kurbo
        // documents the layout as (a, b, c, d, e, f), which happens to be exactly these six
        // numbers, but a float comparison of arrays is both a clippy warning and the wrong
        // assertion — it would reject a value that differs only in the last bit.
        let expected = [
            identity.a, identity.b, identity.c, identity.d, identity.e, identity.f,
        ];
        for (index, (actual, want)) in from_kurbo.iter().zip(expected.iter()).enumerate() {
            assert!(
                approx(*actual, *want),
                "coefficient {index}: {actual} != {want}"
            );
        }
    }

    #[test]
    fn bounds_of_points_wraps_every_point() {
        let points = [
            Vec2::new(2.0, 3.0),
            Vec2::new(-1.0, 7.5),
            Vec2::new(4.5, -2.0),
        ];
        let bounds = bounds_of_points(&points).expect("non-empty set has bounds");
        assert!(approx(bounds[0], -1.0));
        assert!(approx(bounds[1], -2.0));
        assert!(approx(bounds[2], 5.5));
        assert!(approx(bounds[3], 9.5));
    }

    #[test]
    fn bounds_of_a_single_point_is_zero_area_at_that_point() {
        // 防错自检 C: the degenerate case must be distinguished from "no points". A single point
        // yields a zero-area box *at the point*, not the origin and not None.
        let bounds =
            bounds_of_points(&[Vec2::new(5.0, -3.0)]).expect("a single point still has a box");
        assert!(approx(bounds[0], 5.0));
        assert!(approx(bounds[1], -3.0));
        assert!(approx(bounds[2], 0.0));
        assert!(approx(bounds[3], 0.0));
    }

    #[test]
    fn bounds_of_no_points_is_none() {
        assert_eq!(bounds_of_points(&[]), None);
    }

    #[test]
    fn bounds_checked_rejects_non_finite_and_empty() {
        let non_finite = bounds_of_points_checked(&[Vec2::new(0.0, 0.0), Vec2::new(f64::NAN, 1.0)])
            .expect_err("NaN must be rejected");
        assert_eq!(
            non_finite.code,
            stackits_contracts::error_codes::IPC_INVALID_ARG
        );
        assert!(non_finite.message.contains("non-finite"));

        let empty = bounds_of_points_checked(&[]).expect_err("empty must be rejected");
        assert_eq!(empty.code, stackits_contracts::error_codes::IPC_INVALID_ARG);
        assert!(empty.message.contains("empty"));
    }

    #[test]
    fn bounds_checked_accepts_a_finite_box() {
        let bounds = bounds_of_points_checked(&[Vec2::new(0.0, 0.0), Vec2::new(2.0, 2.0)])
            .expect("finite input is accepted");
        assert!(approx(bounds[2], 2.0));
        assert!(approx(bounds[3], 2.0));
    }

    #[test]
    fn point_in_rect_includes_all_four_edges() {
        // Closed on every side: a click exactly on a shared edge must hit rather than miss.
        let rect = Rect::from_corners(Vec2::new(0.0, 0.0), Vec2::new(10.0, 4.0));
        assert!(point_in_rect(Vec2::new(0.0, 0.0), rect), "top-left corner");
        assert!(
            point_in_rect(Vec2::new(10.0, 4.0), rect),
            "bottom-right corner"
        );
        assert!(point_in_rect(Vec2::new(5.0, 4.0), rect), "bottom edge");
        assert!(point_in_rect(Vec2::new(10.0, 2.0), rect), "right edge");
        assert!(point_in_rect(Vec2::new(5.0, 2.0), rect), "interior");
        assert!(
            !point_in_rect(Vec2::new(-0.0001, 2.0), rect),
            "just outside left"
        );
        assert!(
            !point_in_rect(Vec2::new(5.0, 4.0001), rect),
            "just outside bottom"
        );
    }

    #[test]
    fn point_in_rect_is_false_for_a_zero_area_rect_off_the_point() {
        // 防错自检 C: a zero-area rect is a legitimate value, not an error, and containment
        // degrades to point equality rather than becoming vacuously true.
        let dot = Rect::from_corners(Vec2::new(3.0, 3.0), Vec2::new(3.0, 3.0));
        assert!(point_in_rect(Vec2::new(3.0, 3.0), dot));
        assert!(!point_in_rect(Vec2::new(3.5, 3.0), dot));
    }
}
```

## 4. Part B — crates/font（allsorts 隔离层）

has_glyph / has_glyph_checked：空字节返回 false 而不是报错，解析失败以 AppError 返回。flate2_rust 特性避免引入 C 工具链依赖。

### `crates/font/Cargo.toml`

<sub>20 行</sub>

```toml
[package]
name = "stackits-font"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Font metrics queries for Stackits scientific figure text (offline, no system font enumeration)"

[dependencies]
# S0-1.4: real font-table interrogation. allsorts is Apache-2.0 (rule 10 permits it); the workspace
# dependency disables default features so the pure-Rust flate2 backend is used and no C toolchain is
# required on any build host.
allsorts = { workspace = true }
stackits-contracts = { workspace = true }
stackits-geom = { workspace = true }

[lints]
workspace = true
```

### `crates/font/src/lib.rs`

<sub>529 行</sub>

```rust
//! Font metrics for scientific figure text.
//!
//! Two jobs, both offline: measure text so layout does not need a canvas round-trip, and answer the
//! question this product exists to answer — *is this label legible at print size?* Journal guidance
//! is expressed in points, so [`FontMetrics::min_legible_size_pt`] encodes the rules the tool checks
//! against rather than leaving them to the author's memory.
//!
//! S0-1.1 ships the metric model and a metrics table for the two fonts we bundle (Helvetica-metric
//! and Arial-metric compatible). Glyph outline loading lands with the text-rendering story.
//!
//! S0-1.4 adds real glyph-table interrogation through `allsorts`: [`has_glyph`] answers "does this
//! font file actually contain this character" from the bytes alone, with no system font enumeration
//! and no canvas. That is the question the import validator needs (rule 6's sibling problem: a
//! label set in a face the document does not carry renders as tofu on another machine).
//! Shaping, kerning, and outline extraction still land with the text-rendering story.

use allsorts::binary::read::ReadScope;
use allsorts::font::{Font, MatchingPresentation};
use allsorts::font_data::FontData;
use stackits_contracts::AppError;
use stackits_geom::Rect;

/// Horizontal advance of one character, in 1/1000 em (the AFM unit).
pub type AdvanceWidth = u16;

/// How a label should be treated when checking journal rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextRole {
    /// Axis tick labels and legend entries.
    Label,
    /// Axis titles.
    AxisTitle,
    /// Panel letters (A, B, C).
    PanelLetter,
    /// Figure caption.
    Caption,
}

impl TextRole {
    /// Minimum legible size for this role, in points.
    ///
    /// The values follow the usual "≥6 pt for any label, ≥7 pt for captions" guidance that most
    /// journals in our target market apply. Encoding them here keeps the check consistent across the
    /// UI, the import validator, and the exported proof sheet.
    #[must_use]
    pub const fn min_legible_size_pt(self) -> f64 {
        match self {
            Self::Label => 6.0,
            Self::AxisTitle => 7.0,
            Self::PanelLetter => 8.0,
            Self::Caption => 7.0,
        }
    }
}

/// A font face Stackits can measure without touching the system font list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Face {
    /// Helvetica-metric (Arial compatible) sans-serif — the default scientific figure face.
    Helvetica,
    /// Times-metric (Times New Roman compatible) serif.
    Times,
}

/// Measurement inputs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextStyle {
    /// Face to measure with.
    pub face: Face,
    /// Size in document units (1 unit = 1 pt).
    pub size_pt: f64,
    /// Additional letter spacing in points.
    pub letter_spacing_pt: f64,
}

/// Ascender/descender proportions, used for tight bounding boxes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VerticalMetrics {
    /// Distance above the baseline, as a fraction of the em size.
    pub ascent_ratio: f64,
    /// Distance below the baseline, as a fraction of the em size.
    pub descent_ratio: f64,
}

impl Face {
    /// Fractional vertical metrics for this face.
    #[must_use]
    pub const fn vertical_metrics(self) -> VerticalMetrics {
        match self {
            Self::Helvetica => VerticalMetrics {
                ascent_ratio: 0.718,
                descent_ratio: 0.207,
            },
            Self::Times => VerticalMetrics {
                ascent_ratio: 0.662,
                descent_ratio: 0.216,
            },
        }
    }

    /// Advance width for one ASCII character, falling back to the face's `default` advance.
    ///
    /// The tables are deliberately sparse: they cover the printable ASCII range that scientific
    /// labels actually use, and anything else is measured with the average advance which is close
    /// enough for layout estimation and never wrong enough to break a bounding box.
    #[must_use]
    pub fn advance_width(self, ch: char) -> AdvanceWidth {
        match self {
            Self::Helvetica => helvetica_advance(ch),
            Self::Times => times_advance(ch),
        }
    }
}

/// Measured extents of a single-line string.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextExtents {
    /// Width in document units.
    pub width: f64,
    /// Height in document units (ascent + descent).
    pub height: f64,
    /// Offset of the first baseline below the top of the box.
    pub baseline_offset: f64,
}

/// Measure a single-line string.
///
/// @param text The string to measure.
/// @param style Face, size, and tracking.
/// @returns Width, height, and baseline offset in document units.
#[must_use]
pub fn measure_line(text: &str, style: TextStyle) -> TextExtents {
    let em = style.size_pt / 1000.0;
    let mut units: u32 = 0;
    let mut chars: u32 = 0;
    for ch in text.chars() {
        units += u32::from(style.face.advance_width(ch));
        chars += 1;
    }
    let tracking = if chars > 0 {
        style.letter_spacing_pt * f64::from(chars.saturating_sub(1))
    } else {
        0.0
    };
    let width = f64::from(units) * em + tracking;

    let vertical = style.face.vertical_metrics();
    let ascent = vertical.ascent_ratio * style.size_pt;
    let descent = vertical.descent_ratio * style.size_pt;

    TextExtents {
        width,
        height: ascent + descent,
        baseline_offset: ascent,
    }
}

/// Bounding box of a string rendered with its top-left corner at `origin`.
#[must_use]
pub fn bounding_box(text: &str, style: TextStyle, origin: (f64, f64)) -> Rect {
    let extents = measure_line(text, style);
    Rect {
        x: origin.0,
        y: origin.1,
        width: extents.width,
        height: extents.height,
    }
}

/// Does this text violate the legibility rule for its role?
#[must_use]
pub fn is_below_legibility(text: StyleCheck) -> bool {
    text.size_pt < text.role.min_legible_size_pt()
}

/// Legibility input bundle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StyleCheck {
    /// What the text is used for.
    pub role: TextRole,
    /// Rendered size in points.
    pub size_pt: f64,
}

// ---------------------------------------------------------------------------------------------
// S0-1.4: glyph presence, from font bytes only.
// ---------------------------------------------------------------------------------------------

/// Does `font_bytes` contain a glyph for `ch`?
///
/// This is intentionally *false* on every failure path — empty input, truncated data, an unknown
/// container, a font without a `cmap`, or a character mapped to `.notdef` (glyph index 0). The
/// caller's question is "will this character render", and a damaged font answers it the same way an
/// absent glyph does: it will not. Returning `Result` here would force every caller to invent a
/// policy for corrupt files at the point where they only want a boolean.
///
/// Use [`has_glyph_checked`] on the IPC boundary, where a corrupt font *is* worth an error code.
///
/// Only the WinAnsi/Unicode `cmap` is consulted; `ch` is not shaped and no variation selector is
/// applied. That is the whole check for "is this character in this file".
#[must_use]
pub fn has_glyph(font_bytes: &[u8], ch: char) -> bool {
    lookup_glyph_index(font_bytes, ch).is_some_and(|index| index != 0)
}

/// [`has_glyph`], with unreadable font data reported as an `AppError`.
///
/// # Errors
///
/// Returns [`stackits_contracts::error_codes::IPC_INVALID_ARG`] when `font_bytes` is empty or is
/// not a font this build can read. A *readable* font lacking the glyph is `Ok(false)`, not an
/// error: absence of a glyph is an answer, not a failure.
pub fn has_glyph_checked(font_bytes: &[u8], ch: char) -> Result<bool, AppError> {
    if font_bytes.is_empty() {
        return Err(font_error("font data is empty"));
    }
    lookup_glyph_index(font_bytes, ch)
        .map(|index| index != 0)
        .ok_or_else(|| font_error("font data could not be parsed"))
}

/// Shared `parse` wrapper: `Some(glyph_index)` only when the font parsed and the lookup ran.
///
/// allsorts reports parse failures as `ParseError`/`ReadWriteError`; both are collapsed into `None`
/// here because the public surface is a tri-state (parsed + found, parsed + missing, unparsable)
/// and the two error enums are not part of this crate's contract.
fn lookup_glyph_index(font_bytes: &[u8], ch: char) -> Option<u16> {
    let scope = ReadScope::new(font_bytes);
    // Explicit turbofish: `ReadScope::read` is generic over `ReadBinaryDep`, and the blanket impl for
    // `ReadBinary` gives every type two candidate instantiations, so inference alone cannot pick
    // `FontData` here.
    let font_data = scope.read::<FontData<'_>>().ok()?;
    let provider = font_data.table_provider(0).ok()?;
    let mut font = Font::new(provider).ok()?;
    let (glyph_index, _variation) =
        font.lookup_glyph_index(ch, MatchingPresentation::NotRequired, None);
    Some(glyph_index)
}

/// Build the canonical invalid-argument error for a font argument.
fn font_error(message: &str) -> AppError {
    AppError {
        code: stackits_contracts::error_codes::IPC_INVALID_ARG.to_owned(),
        message: message.to_owned(),
        detail: None,
    }
}

fn helvetica_advance(ch: char) -> AdvanceWidth {
    match ch {
        ' ' => 278,
        '!' => 278,
        '"' => 355,
        '#' => 556,
        '$' => 556,
        '%' => 889,
        '&' => 667,
        '\'' => 191,
        '(' | ')' => 333,
        '*' => 389,
        '+' => 584,
        ',' => 278,
        '-' => 333,
        '.' => 278,
        '/' => 278,
        '0'..='9' => 556,
        ':' => 278,
        ';' => 278,
        '<' | '>' => 584,
        '=' => 584,
        '?' => 556,
        '@' => 1015,
        'A' => 667,
        'B' => 667,
        'C' => 722,
        'D' => 722,
        'E' => 667,
        'F' => 611,
        'G' => 778,
        'H' => 722,
        'I' => 278,
        'J' => 500,
        'K' => 667,
        'L' => 556,
        'M' => 833,
        'N' => 722,
        'O' => 778,
        'P' => 667,
        'Q' => 778,
        'R' => 722,
        'S' => 667,
        'T' => 611,
        'U' => 722,
        'V' => 667,
        'W' => 944,
        'X' => 667,
        'Y' => 667,
        'Z' => 611,
        '[' | ']' => 278,
        '\\' => 278,
        '^' => 469,
        '_' => 556,
        '`' => 333,
        'a' => 556,
        'b' => 556,
        'c' => 500,
        'd' => 556,
        'e' => 556,
        'f' => 278,
        'g' => 556,
        'h' => 556,
        'i' => 222,
        'j' => 222,
        'k' => 500,
        'l' => 222,
        'm' => 833,
        'n' => 556,
        'o' => 556,
        'p' => 556,
        'q' => 556,
        'r' => 333,
        's' => 500,
        't' => 278,
        'u' => 556,
        'v' => 500,
        'w' => 722,
        'x' => 500,
        'y' => 500,
        'z' => 500,
        '{' | '}' => 334,
        '|' => 260,
        '~' => 584,
        _ => 556,
    }
}

fn times_advance(ch: char) -> AdvanceWidth {
    match ch {
        ' ' => 250,
        '!' => 333,
        '"' => 408,
        '#' => 500,
        '$' => 500,
        '%' => 833,
        '&' => 778,
        '\'' => 180,
        '(' | ')' => 333,
        '*' => 500,
        '+' => 564,
        ',' => 250,
        '-' => 333,
        '.' => 250,
        '/' => 278,
        '0'..='9' => 500,
        ':' => 278,
        ';' => 278,
        '<' | '>' => 564,
        '=' => 564,
        '?' => 444,
        '@' => 921,
        'A' => 722,
        'B' => 667,
        'C' => 667,
        'D' => 722,
        'E' => 611,
        'F' => 556,
        'G' => 722,
        'H' => 722,
        'I' => 333,
        'J' => 389,
        'K' => 722,
        'L' => 611,
        'M' => 889,
        'N' => 722,
        'O' => 722,
        'P' => 556,
        'Q' => 722,
        'R' => 667,
        'S' => 556,
        'T' => 611,
        'U' => 722,
        'V' => 722,
        'W' => 944,
        'X' => 722,
        'Y' => 722,
        'Z' => 611,
        '[' | ']' => 333,
        '\\' => 278,
        '^' => 469,
        '_' => 500,
        '`' => 333,
        'a' => 444,
        'b' => 500,
        'c' => 444,
        'd' => 500,
        'e' => 444,
        'f' => 333,
        'g' => 500,
        'h' => 500,
        'i' => 278,
        'j' => 278,
        'k' => 500,
        'l' => 278,
        'm' => 778,
        'n' => 500,
        'o' => 500,
        'p' => 500,
        'q' => 500,
        'r' => 333,
        's' => 389,
        't' => 278,
        'u' => 500,
        'v' => 500,
        'w' => 722,
        'x' => 500,
        'y' => 500,
        'z' => 444,
        '{' | '}' => 480,
        '|' => 200,
        '~' => 541,
        _ => 500,
    }
}

#[cfg(test)]
mod tests {
    // Metrics are compared with `assert_eq!` against literals on purpose: the AFM table is a
    // lookup, not a computation, so an "approximate" comparison would hide the very drift the
    // table test exists to catch. `expect_used`/`unwrap_used` are allowed for the same reason as
    // in the other crates: a panic in a test is the failure report.
    #![allow(clippy::expect_used, clippy::unwrap_used, clippy::float_cmp)]

    use super::*;

    fn style(face: Face, size_pt: f64) -> TextStyle {
        TextStyle {
            face,
            size_pt,
            letter_spacing_pt: 0.0,
        }
    }

    #[test]
    fn empty_string_has_zero_advance() {
        let extents = measure_line("", style(Face::Helvetica, 10.0));
        assert_eq!(extents.width, 0.0);
        assert!(extents.height > 0.0, "line height must not collapse");
    }

    #[test]
    fn width_scales_linearly_with_size() {
        let small = measure_line("Scale bar", style(Face::Helvetica, 5.0));
        let large = measure_line("Scale bar", style(Face::Helvetica, 10.0));
        assert!((large.width - small.width * 2.0).abs() < 1e-9);
    }

    #[test]
    fn letter_spacing_adds_to_each_gap() {
        let plain = measure_line("abc", style(Face::Helvetica, 10.0));
        let tracked = measure_line(
            "abc",
            TextStyle {
                face: Face::Helvetica,
                size_pt: 10.0,
                letter_spacing_pt: 2.0,
            },
        );
        assert!((tracked.width - plain.width - 4.0).abs() < 1e-9);
    }

    #[test]
    fn times_is_narrower_than_helvetica_for_lowercase() {
        let helvetica = measure_line("aaaaaaaa", style(Face::Helvetica, 10.0));
        let times = measure_line("aaaaaaaa", style(Face::Times, 10.0));
        assert!(times.width < helvetica.width);
    }

    #[test]
    fn legibility_threshold_matches_role() {
        assert!(is_below_legibility(StyleCheck {
            role: TextRole::Label,
            size_pt: 5.5,
        }));
        assert!(!is_below_legibility(StyleCheck {
            role: TextRole::Label,
            size_pt: 6.0,
        }));
        assert!(is_below_legibility(StyleCheck {
            role: TextRole::Caption,
            size_pt: 6.9,
        }));
    }

    #[test]
    fn bounding_box_starts_at_origin() {
        let rect = bounding_box("A", style(Face::Helvetica, 12.0), (10.0, 20.0));
        assert_eq!((rect.x, rect.y), (10.0, 20.0));
        assert!(rect.width > 0.0);
        assert!(rect.height > 0.0);
    }
    #[test]
    fn empty_font_bytes_has_no_glyph() {
        // 防错自检 C: empty input must be answered explicitly. A zero-length slice reaches
        // ReadScope::new happily, so without this test the failure would surface as whatever
        // allsorts happens to return for a magic-byte read on an empty buffer.
        assert!(!has_glyph(&[], 'A'));
        assert!(!has_glyph(&[], '\u{4E2D}'));
    }

    #[test]
    fn empty_font_bytes_is_an_invalid_argument() {
        let error = has_glyph_checked(&[], 'A').expect_err("empty font data must be rejected");
        assert_eq!(error.code, stackits_contracts::error_codes::IPC_INVALID_ARG);
        assert!(error.message.contains("empty"));
    }

    #[test]
    fn garbage_font_bytes_has_no_glyph() {
        // 防错自检 C: "present but unreadable" is a different case from "absent". Both must be
        // false, and neither may panic — the bytes are attacker-controlled input from a file.
        assert!(!has_glyph(b"not a font at all", 'A'));
        assert!(!has_glyph(&[0x00, 0x01, 0x00, 0x00], 'A'));
        let error = has_glyph_checked(b"not a font at all", 'A')
            .expect_err("unparsable data must be reported on the checked path");
        assert_eq!(error.code, stackits_contracts::error_codes::IPC_INVALID_ARG);
        assert!(error.message.contains("parsed"));
    }
}
```

## 5. Part B — 宿主可达性（Tauri 命令 + 前端桥 + 挂载调用）

geom_ping / font_ping 注册进 generate_handler!，tauri-bridge 加封装，App.tsx 挂载时调用一次并打印；probes_ipc.rs 把同一个 InvokeRequest 送进真实分发器，并附一条“未注册命令必须失败”的反向对照。compile 通过但调不通的 crate 等同死代码，这一层就是 AC3 的证据来源。

### `apps/desktop/src-tauri/Cargo.toml`

<sub>49 行</sub>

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

[dev-dependencies]
# S0-1.4 (AC3): `tauri`'s `test` feature ships `MockRuntime`, which lets `tests/probes_ipc.rs` push
# a real `InvokeRequest` through the real dispatcher without opening a window. It is a
# dev-dependency so the feature never reaches the shipped binary.
tauri = { workspace = true, features = ["test"] }

[lints]
workspace = true
```

### `apps/desktop/src-tauri/build.rs`

<sub>38 行</sub>

```rust
//! Build script for the Stackits desktop shell.
//!
//! `tauri_build::build()` reads `tauri.conf.json`, embeds the icon set as a Windows resource,
//! generates the permission schemas referenced by `capabilities/main.json`, and writes the
//! `tauri::generate_context!` inputs. Without it the crate fails to link on Windows with a missing
//! `icon.ico` error and the capability schema path does not exist.

fn main() {
    tauri_build::build();
    embed_common_controls_manifest_in_test_binaries();
}

/// Embed the Common-Controls v6 side-by-side manifest into this crate's **test** binaries.
///
/// `tauri` imports `TaskDialogIndirect` from `comctl32.dll`. That export exists only in the
/// Common-Controls *v6* assembly, which Windows activates when the executable carries a manifest
/// requesting `Microsoft.Windows.Common-Controls` 6.0.0.0. `tauri_build::build()` embeds such a
/// manifest into the application binary, but nothing does the same for `target/debug/deps/*.exe`
/// test binaries, so every `cargo test` executable that touches `tauri` died during load with
/// STATUS_ENTRYPOINT_NOT_FOUND (0xC0000139) before `main` ran.
///
/// The linker directive is scoped to test targets, so the application binary keeps the manifest
/// its build script produced.
fn embed_common_controls_manifest_in_test_binaries() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "windows" {
        return;
    }

    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/test-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
    println!(
        "cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}",
        manifest.display()
    );
}
```

### `apps/desktop/src-tauri/tests/test-manifest.xml`

<sub>38 行</sub>

```
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!--
  Application manifest for the crate's *test* binaries.

  Why this file exists: `tauri` links against `TaskDialogIndirect`, which only exists in
  comctl32 **v6** — the version Windows activates solely when the executable carries a
  side-by-side manifest requesting `Microsoft.Windows.Common-Controls` 6.0.0.0.

  `cargo`/`rustc` embed that manifest into the app binary (tauri's build script), but NOT
  into `target/debug/deps/*.exe` test binaries. Without it the loader resolves the import
  against comctl32 v5 in System32, finds no `TaskDialogIndirect` export, and kills the
  process with STATUS_ENTRYPOINT_NOT_FOUND (0xC0000139) *before* `main` runs — no test
  body ever executes. `build.rs` therefore passes /MANIFEST:EMBED and this file as
  /MANIFESTINPUT for test targets only (`cargo:rustc-link-arg-tests`), leaving the
  application binary's own manifest untouched.
-->
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity
    type="win32"
    name="Stackits.Desktop.Tests"
    version="1.0.0.0"
    processorArchitecture="*"
  />
  <description>Stackits desktop crate test binaries</description>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
</assembly>
```

### `apps/desktop/src-tauri/src/commands.rs`

<sub>490 行</sub>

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

/// Information shown in Help > About.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// Product name.
    pub name: String,
    /// Semver from the app crate's `Cargo.toml`.
    pub version: String,
}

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

### `apps/desktop/src-tauri/src/lib.rs`

<sub>237 行</sub>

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
pub mod menu;
pub mod paths;
pub mod recent;
pub mod state;

use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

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

### `apps/desktop/src-tauri/tests/probes_ipc.rs`

<sub>113 行</sub>

```rust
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
```

### `apps/ui/src/tauri-bridge.ts`

<sub>218 行</sub>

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
 * 3. **Turn a rejected invoke into a typed error.** Tauri rejects with whatever the command returned
 *    in `Err`, which for this crate is always the S0-1.3 `AppError` (rule 12). The frontend branches
 *    on `code` and never parses `message`.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { probeHost } from "@stackits/desktop";
import { ERROR_CODES, type AppError } from "@stackits/shared-types";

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

/** Static host information. Mirrors `commands::AppInfo`. */
export interface AppInfo {
  /** Product name. */
  readonly name: string;
  /** Semver from the app crate's Cargo.toml. */
  readonly version: string;
}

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
 */
export function toAppError(error: unknown): AppError {
  if (typeof error === "object" && error !== null && "code" in error && "message" in error) {
    const candidate = error as { code: unknown; message: unknown; detail?: unknown };
    if (typeof candidate.code === "string" && typeof candidate.message === "string") {
      return {
        code: candidate.code,
        message: candidate.message,
        ...(candidate.detail === undefined ? {} : { detail: candidate.detail }),
      };
    }
  }
  return {
    code: ERROR_CODES.IPC_INVALID_ARG,
    message: typeof error === "string" ? error : "The host returned an unrecognised error",
  };
}

/** Open the native file dialog. Resolves `null` in a plain browser. */
export async function pickOpenFile(): Promise<PickedFile | null> {
  if (!isDesktopHost()) return null;
  return invoke<PickedFile>("pick_open_file");
}

/** Open the native save dialog. Resolves `null` in a plain browser. */
export async function pickSaveFile(suggestedName?: string): Promise<SaveTarget | null> {
  if (!isDesktopHost()) return null;
  return invoke<SaveTarget>("pick_save_file", suggestedName === undefined ? {} : { suggestedName });
}

/** Read the recent-file list. Resolves `[]` in a plain browser. */
export async function listRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("list_recent_files");
}

/** Add a path to the recent list. Resolves `[]` in a plain browser. */
export async function pushRecentFile(path: string): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("push_recent_file", { path });
}

/** Drop entries whose files are gone. Resolves `[]` in a plain browser. */
export async function pruneRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("prune_recent_files");
}

/** Empty the recent list. No-op in a plain browser. */
export async function clearRecentFiles(): Promise<void> {
  if (!isDesktopHost()) return;
  await invoke<null>("clear_recent_files");
}

/** Story-named open dialog. Resolves `null` in a plain browser or on cancel. */
export async function openSvgDialog(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invoke<string | null>("open_svg_dialog");
}

/** Story-named save dialog. Resolves `null` in a plain browser or on cancel. */
export async function saveStackitsDialog(suggestedName?: string): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invoke<string | null>("save_stackits_dialog", {
    suggestedName: suggestedName ?? null,
  });
}

/** Read recent files in the story's `Vec<RecentFile>` shape. */
export async function getRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("get_recent_files");
}

/** Add a path to the recent list; rejects with a stable `AppError` on failure. */
export async function addRecentFile(path: string): Promise<void> {
  if (!isDesktopHost()) return;
  await invoke<null>("add_recent_file", { path });
}

/** Static host metadata for Help > About. */
export async function getAppInfo(): Promise<AppInfo | null> {
  if (!isDesktopHost()) return null;
  return invoke<AppInfo>("get_app_info");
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
  return invoke<string>("geom_ping");
}

/** Call the `stackits-font` reachability probe (S0-1.4). Resolves `null` in a plain browser. */
export async function fontPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invoke<string>("font_ping");
}
```

### `apps/ui/test/tauri-bridge.test.ts`

<sub>200 行</sub>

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
 * @returns The identifiers passed to `invoke`.
 */
function invokedCommands(): string[] {
  const source = readText(BRIDGE_TS);
  const names: string[] = [];
  const call = /invoke<[^>]*>\(\s*"([a-z0-9_]+)"/g;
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

  it("declares each invoked command in commands.rs", () => {
    const source = readText(COMMANDS_RS);
    for (const name of invokedCommands()) {
      // Sync and async commands are both legal; what matters is the `pub fn` + name + `(` sequence.
      const declaration = new RegExp(`pub (?:async )?fn ${name}\\(`, "u");
      expect(declaration.test(source), `${name} should be a #[tauri::command]`).toBe(true);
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

### `apps/ui/web/App.tsx`

<sub>244 行</sub>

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

      <footer className={`shell__status shell__status--${status.tone}`}>{status.text}</footer>
    </main>
  );
}
```

## 6. 契约一致性与工作区成员（AC1/AC5）

错误码 parity 测试改为解析 crates/contracts/src/error_codes.rs，并断言 parser 未自行声明错误码；根 Cargo.toml 的 members 六项、default-members 五项。

### `packages/shared-types/test/error-codes-parity.test.ts`

<sub>81 行</sub>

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

### `Cargo.toml`

<sub>121 行</sub>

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

## 7. 架构决策记录（AC4）

ADR 0005 记录契约分层取舍、转发策略与失效条件；ADR 0001 追加第二次成员演进（5→6，default 4→5）。ADR 编号为 0005 而非 Story 原文的 0004，原因见 0005 正文首段。

### `docs/adr/0005-contracts-layering.md`

<sub>111 行</sub>

```md
# ADR 0005 — Contract layering: shared IPC types live below the parser

- **Status:** Accepted (S0-1.4)
- **Supersedes:** nothing. **Amends:** ADR 0001 (workspace membership) and ADR 0002 (hybrid language
  boundary), by narrowing where the shared half of the contract lives.
- **Numbering note:** S0-1.4's story text asked for `0004-contracts-layering.md`. **0004 is already
  taken** by `0004-naming-aliases.md` (S0-1.2, the `node.ts`/`mat2d.ts` shim decision), so this ADR
  is numbered 0005 and the deviation is recorded here rather than resolved by renumbering a committed
  ADR. Renumbering would have broken the `docs/adr/0004-naming-aliases.md` references already in the
  repo for less value than this note costs.

## Context

S0-1.3 put the cross-language contract in two homes: TypeScript schemas under
`packages/shared-types/src/contracts/` and their Rust mirrors under `crates/parser/src/`. One file
held two different kinds of thing:

- **Transport contracts** — `AppError`, `Encoding`, `TransferMode`, `IpcRequest<T>`,
  `IpcResponse<T>`, and the error-code constants. These describe how _any_ host command talks to the
  webview. They have nothing to do with SVG.
- **Parse-domain contracts** — `FlatAst`, `FlatNode`, `Diagnostic`, `ParseOptions`, `ParseStats`,
  `SecurityReport`, `StrippedItem`. These describe the result of a parse and are meaningless without a
  parser.

S0-2.1 made the cost visible. The Tauri host owns dialogs, menus, recent files and window state — most
of its commands never parse anything — yet every one of them imports `stackits_parser::contracts::
AppError` for the single error shape rule 12 requires. S0-1.4 then added two crates (`geom`, `font`)
that need `AppError` and must not depend on a streaming XML parser. The alternative — making
`stackits-geom` depend on `stackits-parser` so it can return an error object — would put quick-xml in
the dependency tree of a geometry library. That is the kind of edge that survives only because nobody
looks at it.

## Decision

Create `crates/contracts` (`stackits-contracts`), depending only on `serde` + `serde_json`, as the
**bottom** of the Rust crate graph. Move into it:

| Item                                                             | Was                                | Is                                    |
| ---------------------------------------------------------------- | ---------------------------------- | ------------------------------------- |
| `AppError`                                                       | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `Encoding`, `TransferMode`                                       | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `IpcRequest<T>`, `IpcResponse<T>`, `IpcSuccess<T>`, `IpcFailure` | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `FixturePayload`                                                 | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `PARSE_INVALID_XML` … `LICENSE_NOT_IMPLEMENTED`                  | `crates/parser/src/error_codes.rs` | `crates/contracts/src/error_codes.rs` |

Keep in `stackits-parser`: `ParseOptions`, `ParseStats`, `DiagnosticLevel`, `Diagnostic`,
`StrippedItem`, `SecurityReport`, `FlatNode`, `FlatAst` — the parse result and its inputs.

Keep the old paths working through a **forwarding** re-export, not a copy:

```rust
// crates/parser/src/contracts.rs
pub use stackits_contracts::{
    AppError, Encoding, FixturePayload, IpcFailure, IpcRequest, IpcResponse, IpcSuccess,
    TransferMode,
};

// crates/parser/src/lib.rs
pub mod error_codes {
    pub use stackits_contracts::error_codes::*;
}
```

Both blocks are marked transitional in their doc comments and are removable in M1.

The TypeScript side does not split: `packages/shared-types/src/contracts/` stays one directory,
because a non-parsing TS module is already cheap to import (`parse.ts` is a zod schema set, not a
parser). Rule 11's "single source" refers to the TS side, which is unchanged; the Rust side is a
mirror and this ADR only decides where the mirror's shared half sits.

## Why the split is partial

A full move (all contracts into `stackits-contracts`) was rejected for now: `FlatAst` describes a
parse result, so putting it in a parser-free crate means the crate would hold types nothing in it can
construct — dead weight that invites a second, drifting definition later. The domain payloads stay
next to the code that produces them.

**M1 trigger:** if `geom` or `font` ever needs a parse-domain type (most plausibly `FlatNode` for
path-node geometry, or `Diagnostic` for reporting a font-parsing fault alongside a parse fault),
re-open this decision and move _that_ type down — with the same forwarding shim and the same
type-identity test. Do not move the whole set speculatively.

## Why forwarding rather than a fixup commit

A contract move touches every call site. Doing it in one commit means the tree is briefly wrong in a
way that compiles in neither half-state if the commit is interrupted; doing it gradually without a
shim means `stackits_parser::contracts::AppError` stops resolving while the host still names it. The
shim makes the move atomic _in behaviour_ and non-atomic in time, which is what a monorepo of six
crates needs.

A wrapper (`pub struct AppError(stackits_contracts::AppError);`) was rejected: two nominally different
types that serialize identically are the exact failure mode this layer exists to prevent, and the
failure would surface at runtime, not at compile time. `crates/parser/tests/contract_path_compat.rs`
pins the difference by asserting type _identity_ through a generic `same_type` function.

## Consequences

- `stackits-geom` and `stackits-font` depend on `stackits-contracts`, not on `stackits-parser`. The
  dependency graph is a tree again: `contracts ← {geom, font, parser, license?}`.
- The error-code parity test (`packages/shared-types/test/error-codes-parity.test.ts`) now parses
  `crates/contracts/src/error_codes.rs` and additionally asserts that `crates/parser/src/lib.rs`
  declares **zero** codes — so the shim cannot quietly become a second table.
- The fixture generator stays in `stackits-parser` (`crates/parser/tests/contract_fixtures.rs`) because
  it emits the parse-domain payloads too; only the envelope fixtures it writes come from
  `stackits-contracts`. The two `__fixtures__` directories are unchanged in shape.
- `default-members` grows to five libraries. The app crate stays out of it, so a routine library test
  run still does not compile the webview tree.
- M1 cleanup: delete the two forwarding blocks and repoint call sites. The `same_type` test disappears
  with them; the parity test's "parser declares zero codes" assertion stays useful until then and is
  deleted in the same commit.
```

### `docs/adr/0001-monorepo.md`

<sub>211 行</sub>

```md
# ADR 0001 — Monorepo layout and package boundaries

- Status: Accepted
- Date: 2026-12-06
- Deciders: Stackits core team
- Story: S0-1.1

## Context

Stackits is a desktop SVG editor with four constraints that pull the packaging in different
directions:

1. **Offline-first** — no service may be assumed at runtime, so every capability must ship in the
   binary. That rules out splitting functionality into separately-deployed services and makes the
   _process_ boundary, not the network boundary, the interesting one.
2. **50 MB / 200 000 nodes must stay fluid** — the expensive work (SVG scanning, geometry) has to
   live in Rust, which means the repo is polyglot and needs an explicit rule about which side owns
   what.
3. **The document model must survive the renderer** — the product must be able to swap or upgrade
   Konva without touching project files. This is only enforceable if the model is in a package that
   _cannot_ import the renderer.
4. **Buyout licensing** — the dependency surface must stay small and auditable, so a large
   "framework" package that bundles everything is a liability.

The alternative we rejected was a single `src/` tree with path aliases. It is simpler to start and
becomes unmaintainable the moment two areas need different tsconfig `lib` sets (Node-side services
vs DOM-side renderer) or different test environments.

## Decision

Use a pnpm workspace with **five TypeScript packages, two app shells, and four Rust crates**, with
dependency direction enforced by `dependency-cruiser` in CI.

```
apps/desktop          Tauri 2 shell — the only thing that may talk to the OS
apps/ui               React editor surface — composition root, may import everything
packages/shared-types Document model + Renderer interface contract — imports nothing
packages/core         Traversal, ids, transforms — imports shared-types only
packages/renderer     Renderer abstraction + backends — imports shared-types only
packages/services     Parsing hand-off, history, import policy, licensing — imports core + shared-types
crates/parser         quick-xml streaming SVG parse (Rust)
crates/geom           Mat2D, RDP simplification (Rust)
crates/font           Metric-compatible text measurement (Rust)
crates/license        LicenseGate evaluation + machine binding (Rust)
```

### The five rules, and the failure each one prevents

| Rule                                                    | Prevented failure                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `shared-types` imports no workspace package             | A Konva or parser type leaking into the document model, after which the model can never be extracted    |
| `core` must not import `renderer`                       | History/undo or save logic depending on canvas state; the renderer becomes load-bearing for persistence |
| `renderer` imports only `shared-types`                  | Canvas code reaching into traversal or I/O, making the renderer untestable in isolation                 |
| `services` must not import `renderer`                   | A service triggering a redraw directly, which desynchronises the model and the view                     |
| `apps/ui` may import all of the above, and nothing else | Any package importing an app shell, which would make the shell un-swappable and create cycles           |

`apps/ui` is deliberately _unconstrained_ by a rule rather than granted an exception: it is the
composition root, so "no rule" is the honest statement. `apps/desktop` is a placeholder in this
story (see below).

### Consequences of putting the document model in `shared-types`

The model had to move out of `core` because `renderer` may only import `shared-types` — the Renderer
interface needs `Document`/`Node` types, so those types must live where the renderer can see them
without importing `core`. `core` therefore holds _behaviour over the model_ (traversal, id minting),
not the model itself.

### Cross-package imports resolve through workspace links, not tsconfig paths

`paths` aliases would resolve any package from anywhere and would make the boundary check
meaningless — worse, the AC2 violation test (adding `core → renderer`) would still _compile_ under
aliases. Workspace protocol (`workspace:*`) plus `composite` project references means an undeclared
dependency fails the build, and `depcheck:arch` fails for the semantic reason as well.

### Builds use TypeScript project references

`tsc -b` at the root plus per-package `composite: true`. This gives incremental builds (important
once the model grows) and makes build order a property of the code rather than a script someone has
to remember to update.

## Rejected alternatives

- **Single package, one tsconfig.** Fastest to start; loses the ability to compile the Node-side
  services without DOM libs, and makes "the model cannot import the renderer" a convention instead
  of a check.
- **Nx or Turborepo.** Both bring a task graph we do not need yet (pnpm's topological order is
  sufficient for six packages) and add a licence and config surface to audit.
- **One crate for all Rust.** Would put quick-xml, geometry, and the license gate in one
  compilation unit, so the license crate could call into the parser; the four-crate split keeps
  `license` dependency-free on purpose (it must not be able to leak parser input into a signature
  check).
- **Tauri's `src-tauri` scaffold in this story.** `cargo build --workspace` must contain exactly the
  four crates, and a Tauri shell crate would pull in the whole Tauri dependency tree plus a
  `build.rs` before any story needs it. `apps/desktop` ships a typed host probe instead, and the
  Tauri crate arrives in the shell story.

## How this is enforced

- `pnpm depcheck:arch` — `scripts/depcheck-arch.mjs` runs dependency-cruiser over the real import
  graph and exits non-zero on any violation. It also fails if a workspace package produced _no_
  modules, so a rule cannot pass merely because it was never given anything to check.
- `pnpm -r build` — project references make an undeclared cross-package import a build error.
- `pnpm depcheck:arch` in `pnpm verify` — runs before `build` there, so a layering mistake is
  reported as a layering mistake instead of a confusing type error.

## Verification note

AC2 of S0-1.1 requires proving the check actually fires. The check was verified by temporarily
adding `import "@stackits/renderer";` to `packages/core/src/index.ts`, confirming
`depcheck:arch` exits 1 with `core-does-not-depend-on-renderer`, then removing the import and
confirming the check returns to green. A boundary rule that has never been observed failing is an
untested rule.

## Workspace membership (amended by S0-2.1)

S0-1.1 pinned `members` to exactly four crates and recorded the reason: `cargo build --workspace`
was the story's acceptance command, and a fifth member would have made that command mean something
it did not yet support. S0-2.1 pays that debt and changes the count, so the change is recorded here
rather than left visible only in `Cargo.toml`.

**Before (S0-1.1):** `crates/parser`, `crates/geom`, `crates/font`, `crates/license` — four
reusable libraries, no application crate.

**After (S0-2.1):** the same four, plus `apps/desktop/src-tauri` as a fifth member.

### Why the app crate is a member and not `exclude`d

The alternative — `exclude = ["apps/desktop/src-tauri"]` plus its own lockfile — was rejected on
three counts:

1. **One lockfile.** An excluded crate resolves its own dependency graph, so `tauri`'s transitive
   versions could drift from the ones the rest of the workspace builds against. The measured cost of
   that drift is not theoretical: resolving outside the workspace's MSRV-aware resolver is what
   pulled `tauri 2.13`, `tauri-utils 2.11`, `wry 0.58` and `time 0.3.55` — all requiring rustc
   ≥ 1.88 — into a workspace pinned to 1.87.0.
2. **One `target/`.** A separate crate root means a separate build directory and a cold rebuild of
   the shared Tauri tree on every switch.
3. **Coverage by the existing gates.** `cargo clippy --workspace --all-targets` and
   `cargo test --workspace` reach a member automatically; an excluded crate needs its own gate
   wiring, which is exactly the kind of second path that rots.

### Why it is still not under `crates/`

The four `crates/*` entries are **libraries** with no `main` and no Tauri dependency; they are the
parts of a future WASM/sidecar split that must stay framework-free. `apps/desktop/src-tauri` is an
**application**: it owns a window, a menu, and plugin registration, and nothing may depend on it.
Keeping it under `apps/` keeps that asymmetry readable from the directory listing alone.

### Consequences

- `cargo build --workspace` (AC5) now compiles the Tauri tree, so the pin in `rust-toolchain.toml`
  is load-bearing rather than decorative: without a pinned channel the workspace would not build on
  a machine whose default toolchain is older than 1.92.
- `resolver = "3"` in the root `Cargo.toml` is required, not stylistic. Resolver 2 does not consult
  `rust-version` when choosing versions, which is how the MSRV-incompatible set above got locked in
  the first place.
- The app crate depends on `stackits-parser`, not on a copy of its types: the IPC error shape and
  the frozen policy tables have exactly one definition (architecture rules 11 and 12).
- Adding a sixth member later (for example a CLI) requires no new decision — it is the same rule
  applied again: a member if it shares the dependency graph, under `apps/` if it is an application.

## Workspace membership, second amendment (S0-1.4)

S0-2.1 left the note above: a sixth _library_ member would be “the same rule applied again”. S0-1.4
is that case, and it changed one thing the note did not anticipate.

**Before (S0-2.1):** five members (`contracts` did not exist) — `crates/parser`, `crates/geom`,
`crates/font`, `crates/license`, `apps/desktop/src-tauri`; `default-members` held the four
libraries.

**After (S0-1.4):** six members — the same five plus `crates/contracts`; `default-members` holds
five libraries.

### Why `contracts` is a library at the _bottom_ of the graph

The alternative was to leave `AppError`, `Encoding`, `IpcRequest`/`IpcResponse` and the error-code
constants in `stackits-parser` and have `geom`/`font` depend on the parser. That is backwards: an
IPC envelope has nothing to do with XML, and a geometry crate that links a streaming XML parser so
it can return an error object is a dependency nobody would defend in review. Pulling the shared
types down into a crate with no opinion about XML is the smaller graph and the honest one.

The split is _partial_ on purpose: the parse-domain payloads (`FlatAst`, `FlatNode`, `Diagnostic`,
`ParseOptions`, `ParseStats`, `SecurityReport`, `StrippedItem`) stay in `stackits-parser`, because
they describe a parse result and only the parser can produce one. See ADR 0005 for that line and for
the M1 trigger that would move more of it.

### Why the `stackits_parser::` paths still resolve

S0-2.1's host code imports `stackits_parser::contracts::AppError` and
`stackits_parser::error_codes`. Moving the definitions without a forwarding layer would have forced
a single commit that touches every call site — and a partially-applied move of a _contract_ is
worse than either endpoint, because the two halves would disagree at runtime instead of at compile
time.

So `crates/parser/src/contracts.rs` re-exports the moved items and
`crates/parser/src/lib.rs` re-exports the error-code module. Both are transitional: the doc
comments say so, and `crates/parser/tests/contract_path_compat.rs` enforces that the re-export is a
re-export (type identity, not a look-alike wrapper). The paths can be deleted in M1 once every call
site has been repointed; until then they are the migration, not a second definition.

### Consequences

- `default-members` grew from four to five, so a bare `cargo test` now also runs the contract crate
  — which is correct: it has tests, and they are the cheapest ones in the workspace.
- The dependency graph gained one edge per library crate (`→ stackits-contracts`) and lost the
  _implied_ edge from `geom`/`font` to `stackits-parser` that the rejected option would have
  created. Net: fewer, narrower edges.
- `apps/desktop` gained `stackits-geom` and `stackits-font` as dependencies for the S0-1.4 probes.
  Those probes are the only reason the edges exist, and they are what makes the two skeleton crates
  more than dead code: `geom_ping` / `font_ping` are reachable from the webview, proven by test.
```

---

**合计 23 个文件，4453 行。**
