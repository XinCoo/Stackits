# Stackits — Story S0-1.3 跨语言契约层：完整文件清单

> 本文件由 `scripts/bundle-story-s0-1-3.mjs` 从仓库实际内容生成，未做任何省略或改写。所有代码已通过 `pnpm -r build` / `pnpm lint` / `pnpm format:check` / `pnpm depcheck:arch` / `pnpm test` / `cargo build --workspace` / `cargo test --workspace` / `cargo fmt --check` / `cargo clippy --workspace --all-targets`。

锁文件（`pnpm-lock.yaml`、`Cargo.lock`）不列入。

## 1. TS 契约 schema（packages/shared-types/src/contracts/）

zod schema 及其推导类型；所有 schema 均为 strict，未知字段即契约违规。

### `packages/shared-types/src/contracts/parse.ts`

<sub>100 行</sub>

```ts
/**
 * Cross-language parse contract (S0-1.3).
 *
 * This file is the TypeScript half of the single source of truth for the Rust parser boundary.
 * Every schema here has a serde mirror in `crates/parser/src/contracts.rs`; the mirror is checked
 * bidirectionally by fixtures (see `packages/shared-types/test/contracts.test.ts` and
 * `crates/parser/tests/contract_ts_fixtures.rs`).
 *
 * Schemas are **strict**: an unknown field is a contract violation, not something to ignore.
 * That is deliberate — the failure mode this layer prevents is "one side gained a field and the
 * other kept quietly dropping it".
 *
 * Node ids are plain `number` on the wire (not the branded `NodeId` from `../node.js`): the Rust
 * side emits integers, and a brand cannot cross an IPC boundary. The domain layer is responsible
 * for branding after validation.
 */

import { z } from "zod";

/** Options accepted by the Rust parse worker. */
export const ParseOptionsSchema = z
  .object({
    stripExternal: z.boolean(),
    stripScripts: z.boolean(),
    maxNodes: z.number().int().positive().optional(),
  })
  .strict();

/** Timing/volume summary returned alongside a parsed document. */
export const ParseStatsSchema = z
  .object({
    nodeCount: z.number().int().nonnegative(),
    maxDepth: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  })
  .strict();

/** One parser diagnostic. `nodeId` and `line` are absent rather than null when unknown. */
export const DiagnosticSchema = z
  .object({
    level: z.enum(["info", "warn", "error"]),
    code: z.string().min(1),
    message: z.string(),
    nodeId: z.number().int().nonnegative().optional(),
    line: z.number().int().positive().optional(),
  })
  .strict();

/** A single security-policy removal, reported rather than silently performed. */
export const StrippedItemSchema = z
  .object({
    nodeId: z.number().int().nonnegative().optional(),
    what: z.string().min(1),
    reason: z.string(),
  })
  .strict();

/** Security policy outcome for an import. */
export const SecurityReportSchema = z
  .object({
    stripped: z.array(StrippedItemSchema),
    warnings: z.array(z.string()),
  })
  .strict();

/**
 * One node in the flattened AST.
 *
 * `parent` is -1 for a root node (rather than nullable) so that Rust can use a plain `i64` and
 * the JSON stays free of null-vs-absent ambiguity on a hot path.
 */
export const FlatNodeSchema = z
  .object({
    id: z.number().int().nonnegative(),
    parent: z.number().int(),
    kind: z.string().min(1),
    attrs: z.array(z.tuple([z.string(), z.string()])),
    children: z.array(z.number().int().nonnegative()),
    text: z.string().nullable(),
  })
  .strict();

/** Flattened parse result. `rootIds` indexes into `nodes` and is ordered. */
export const FlatAstSchema = z
  .object({
    nodes: z.array(FlatNodeSchema),
    rootIds: z.array(z.number().int().nonnegative()),
    diagnostics: z.array(DiagnosticSchema),
    security: SecurityReportSchema,
  })
  .strict();

export type ParseOptions = z.infer<typeof ParseOptionsSchema>;
export type ParseStats = z.infer<typeof ParseStatsSchema>;
export type Diagnostic = z.infer<typeof DiagnosticSchema>;
export type StrippedItem = z.infer<typeof StrippedItemSchema>;
export type SecurityReport = z.infer<typeof SecurityReportSchema>;
export type FlatNode = z.infer<typeof FlatNodeSchema>;
export type FlatAst = z.infer<typeof FlatAstSchema>;
```

### `packages/shared-types/src/contracts/ipc.ts`

<sub>62 行</sub>

```ts
﻿/**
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

export interface IpcRequest<T> {
  readonly encoding: Encoding;
  readonly transferMode?: TransferMode | undefined;
  readonly payload: T;
}

export type IpcResponse<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: AppError };
```

### `packages/shared-types/src/contracts/error-codes.ts`

<sub>32 行</sub>

```ts
﻿/**
 * Canonical error codes shared by TypeScript and Rust (S0-1.3).
 *
 * This table is the TS half of the mirror; `crates/parser/src/error_codes.rs` is the Rust half.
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
  LICENSE_NOT_IMPLEMENTED: "LICENSE_NOT_IMPLEMENTED",
} as const;

/** Union of every canonical error code. */
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Set of every canonical error code, for O(1) membership checks at runtime. */
export const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(Object.values(ERROR_CODES));
```

### `packages/shared-types/src/contracts/encoding.ts`

<sub>47 行</sub>

```ts
/**
 * IPC payload encoding placeholders (S0-1.3).
 *
 * `json` is complete: it uses `JSON.stringify`/`JSON.parse` and is the only encoding the MVP uses.
 * `msgpack` and `bincode` throw a typed, explicit error so that an accidental call fails loudly
 * instead of silently falling back to JSON (which would make the format flag a lie).
 *
 * M1 integration point: replace the two throwing branches with real codecs (ts-msgpack / a Rust
 * bincode worker). The signatures are already final, so no call site has to change — only these
 * two functions.
 */

import type { Encoding } from "./ipc.js";

/** Error thrown by an encoding that is defined but not implemented yet. */
export class EncodingNotImplementedError extends Error {
  public readonly encoding: Encoding;
  public readonly phase: "encode" | "decode";

  public constructor(encoding: Encoding, phase: "encode" | "decode") {
    super(
      `IPC encoding '${encoding}' is not implemented (${phase}); ` +
        "only 'json' is available in S0-1.3. M1 integration point: contracts/encoding.ts",
    );
    this.name = "EncodingNotImplementedError";
    this.encoding = encoding;
    this.phase = phase;
  }
}

/** Serialise a value with the requested wire encoding. */
export function encode<T>(encoding: Encoding, value: T): Uint8Array {
  if (encoding === "json") {
    return new TextEncoder().encode(JSON.stringify(value));
  }
  throw new EncodingNotImplementedError(encoding, "encode");
}

/** Deserialise a value with the requested wire encoding. */
export function decode<T>(encoding: Encoding, bytes: Uint8Array): T {
  if (encoding === "json") {
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text) as T;
  }
  throw new EncodingNotImplementedError(encoding, "decode");
}
```

### `packages/shared-types/src/contracts/index.ts`

<sub>12 行</sub>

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
```

## 2. Rust 镜像结构（crates/parser/src/）

serde 镜像与错误码常量，deny_unknown_fields 与 zod .strict() 对应。

### `crates/parser/src/contracts.rs`

<sub>214 行</sub>

```rust
//! Serde mirrors of the TypeScript zod contracts (S0-1.3).
//!
//! Every public struct/enum here corresponds one-to-one with a schema in
//! `packages/shared-types/src/contracts/`. Both sides use `deny_unknown_fields` (zod `.strict()`),
//! so an added field on one side alone fails the fixture tests instead of being silently ignored.
//!
//! Field names on the wire are `camelCase` via `#[serde(rename_all = "camelCase")]`, matching the
//! TypeScript object keys. `Option` fields that TS marks `.optional()` use
//! `skip_serializing_if + default` so an absent value stays absent rather than becoming `null`.
//! The one deliberate exception is `FlatNode::text`, which TS marks `.nullable()` 鈥?that one must
//! serialize as an explicit `null`, so no skip attribute is applied.

use serde::{Deserialize, Serialize};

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
    /// Stable machine-readable code (see `crate::error_codes`).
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

/// Structured IPC error. Mirror of `AppErrorSchema`.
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
    /// JSON (the only implemented encoding in S0-1.3).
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

/// Successful response branch of `IpcResponse<P>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IpcSuccess<P> {
    /// Discriminator; `true` on the success branch.
    pub ok: bool,
    /// Command-specific payload.
    pub data: P,
}

/// Failed response branch of `IpcResponse<P>`.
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
/// it exists only so the generic `IpcRequest<P>` / `IpcResponse<P>` can be exercised in JSON.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FixturePayload {
    /// Arbitrary scalar used to make the envelope round-trip observable.
    pub value: u64,
}
```

### `crates/parser/src/error_codes.rs`

<sub>25 行</sub>

```rust
//! Canonical error codes shared by TypeScript and Rust (S0-1.3).
//!
//! This is the Rust half of the mirror whose TypeScript half lives in
//! `packages/shared-types/src/contracts/error-codes.ts`. The parity test
//! `packages/shared-types/test/error-codes-parity.test.ts` parses this file as text and asserts
//! a one-to-one match, so a code added (or deleted) on one side alone fails CI.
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

### `crates/parser/src/lib.rs`

<sub>648 行</sub>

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
//! TypeScript zod schemas, and [`error_codes`] holds the canonical error codes shared with TS.

pub mod contracts;
pub mod error_codes;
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
    // every assertion would hide which invariant actually broke.
    #![allow(clippy::expect_used, clippy::unwrap_used)]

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

## 3. 双向契约校验测试

Rust→TS 校验 + TS 样本生成、TS→Rust 反序列化、错误码一致性、编码占位测试。

### `packages/shared-types/test/contracts.test.ts`

<sub>232 行</sub>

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
  DiagnosticSchema,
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

<sub>58 行</sub>

```ts
/**
 * Error-code parity between TypeScript and Rust (S0-1.3).
 *
 * Parses `crates/parser/src/error_codes.rs` as plain text and extracts every
 * `pub const NAME: &str = "VALUE";` declaration. The TS table is the other half. Both sides must
 * produce the same name→value map, so adding or deleting a code on either side alone fails here.
 *
 * Source-text parsing (rather than importing Rust at runtime) is the honest choice: it keeps this
 * test dependency-free and fast, and it is exactly the property we care about — the literal text a
 * human edits on the Rust side stays in sync with the literal object a human edits here.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ERROR_CODES } from "../src/contracts/index.js";

const RUST_ERROR_CODES_PATH = fileURLToPath(
  new URL("../../../crates/parser/src/error_codes.rs", import.meta.url),
);

const RUST_SOURCE = readFileSync(RUST_ERROR_CODES_PATH, "utf8");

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
});
```

### `packages/shared-types/test/encoding.test.ts`

<sub>62 行</sub>

```ts
/**
 * IPC encoding tests (S0-1.3).
 *
 * `json` is fully exercised (round-trip with a real contract type). `msgpack` and `bincode` are
 * asserted to throw an explicit `EncodingNotImplementedError` that names both the encoding and the
 * phase — the point is that an accidental call fails loudly instead of silently falling back to
 * JSON and making the format flag on the wire a lie.
 */

import { describe, expect, it } from "vitest";

import {
  EncodingNotImplementedError,
  ParseOptionsSchema,
  decode,
  encode,
} from "../src/contracts/index.js";
import type { ParseOptions } from "../src/contracts/index.js";

describe("IPC encoding", () => {
  it("round-trips a real contract value through json", () => {
    const value: ParseOptions = { stripExternal: true, stripScripts: false, maxNodes: 200_000 };
    const bytes = encode("json", value);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBeGreaterThan(0);

    const parsed = decode<ParseOptions>("json", bytes);
    expect(ParseOptionsSchema.safeParse(parsed).success).toBe(true);
    expect(parsed).toEqual(value);
  });

  it("encodes to UTF-8 JSON bytes", () => {
    expect(new TextDecoder().decode(encode("json", { a: 1 }))).toBe('{"a":1}');
  });

  it.each(["msgpack", "bincode"] as const)(
    "throws a clear not-implemented error for %s encode",
    (encoding) => {
      expect(() => encode(encoding, { a: 1 })).toThrow(EncodingNotImplementedError);
      try {
        encode(encoding, { a: 1 });
      } catch (error) {
        expect(error).toBeInstanceOf(EncodingNotImplementedError);
        const typed = error as EncodingNotImplementedError;
        expect(typed.encoding).toBe(encoding);
        expect(typed.phase).toBe("encode");
        expect(typed.message).toContain("not implemented");
        expect(typed.message).toContain("M1 integration point");
      }
    },
  );

  it.each(["msgpack", "bincode"] as const)(
    "throws a clear not-implemented error for %s decode",
    (encoding) => {
      expect(() => decode(encoding, new Uint8Array([1, 2, 3]))).toThrow(
        EncodingNotImplementedError,
      );
    },
  );
});
```

### `crates/parser/tests/contract_fixtures.rs`

<sub>261 行</sub>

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
use stackits_parser::contracts::{
    AppError, Diagnostic, DiagnosticLevel, Encoding, FixturePayload, FlatAst, FlatNode, IpcFailure,
    IpcRequest, IpcResponse, IpcSuccess, ParseOptions, ParseStats, SecurityReport, StrippedItem,
    TransferMode,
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
        "app-error-minimal",
        &AppError {
            code: "LICENSE_NOT_IMPLEMENTED".to_owned(),
            message: "licensing arrives in M1".to_owned(),
            detail: None,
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
}
```

### `crates/parser/tests/contract_ts_fixtures.rs`

<sub>162 行</sub>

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

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};

use stackits_parser::contracts::{
    AppError, Diagnostic, FixturePayload, FlatAst, FlatNode, IpcRequest, IpcResponse, ParseOptions,
    ParseStats, SecurityReport, StrippedItem,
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
    assert_eq!(
        full.level,
        stackits_parser::contracts::DiagnosticLevel::Warn
    );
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
    assert_eq!(request.encoding, stackits_parser::contracts::Encoding::Json);
    assert_eq!(
        request.transfer_mode,
        Some(stackits_parser::contracts::TransferMode::Inline)
    );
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
```

## 4. 提交的双语 fixture 快照

预生成并提交；Rust 生成器 #[ignore]，TS 写入器固定常量，两侧均不依赖对方先运行。

### `packages/shared-types/src/contracts/__fixtures__/rust/app-error-minimal.json`

<sub>5 行</sub>

```json
{
  "code": "LICENSE_NOT_IMPLEMENTED",
  "message": "licensing arrives in M1"
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/app-error.json`

<sub>8 行</sub>

```json
{
  "code": "IPC_INVALID_ARG",
  "message": "payload is empty",
  "detail": {
    "field": "payload"
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/diagnostic-minimal.json`

<sub>6 行</sub>

```json
{
  "level": "info",
  "code": "PARSE_TOO_LARGE",
  "message": "node budget reached"
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/diagnostic.json`

<sub>8 行</sub>

```json
{
  "level": "warn",
  "code": "PARSE_USE_CYCLE",
  "message": "use chain contains a cycle",
  "nodeId": 17,
  "line": 23
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/flat-ast.json`

<sub>42 行</sub>

```json
{
  "nodes": [
    {
      "id": 1,
      "parent": -1,
      "kind": "svg",
      "attrs": [["viewBox", "0 0 100 50"]],
      "children": [2],
      "text": null
    },
    {
      "id": 2,
      "parent": 1,
      "kind": "rect",
      "attrs": [
        ["x", "1"],
        ["width", "4"]
      ],
      "children": [],
      "text": null
    }
  ],
  "rootIds": [1],
  "diagnostics": [
    {
      "level": "warn",
      "code": "PARSE_USE_CYCLE",
      "message": "use chain contains a cycle",
      "nodeId": 2
    }
  ],
  "security": {
    "stripped": [
      {
        "what": "script",
        "reason": "scripts are never allowed"
      }
    ],
    "warnings": []
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/flat-node-with-text.json`

<sub>9 行</sub>

```json
{
  "id": 4,
  "parent": 2,
  "kind": "text",
  "attrs": [],
  "children": [],
  "text": "Fig. 1"
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/flat-node.json`

<sub>9 行</sub>

```json
{
  "id": 1,
  "parent": -1,
  "kind": "svg",
  "attrs": [["viewBox", "0 0 100 50"]],
  "children": [2, 3],
  "text": null
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/ipc-request.json`

<sub>8 行</sub>

```json
{
  "encoding": "json",
  "transferMode": "inline",
  "payload": {
    "value": 7
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/ipc-response-error.json`

<sub>11 行</sub>

```json
{
  "ok": false,
  "error": {
    "code": "PARSE_INVALID_XML",
    "message": "unclosed tag",
    "detail": {
      "line": 3
    }
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/ipc-response-ok.json`

<sub>7 行</sub>

```json
{
  "ok": true,
  "data": {
    "value": 7
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/parse-options-minimal.json`

<sub>5 行</sub>

```json
{
  "stripExternal": false,
  "stripScripts": false
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/parse-options.json`

<sub>6 行</sub>

```json
{
  "stripExternal": true,
  "stripScripts": false,
  "maxNodes": 200000
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/parse-stats.json`

<sub>6 行</sub>

```json
{
  "nodeCount": 42,
  "maxDepth": 7,
  "durationMs": 12.5
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/security-report.json`

<sub>11 行</sub>

```json
{
  "stripped": [
    {
      "nodeId": 3,
      "what": "script",
      "reason": "scripts are never allowed"
    }
  ],
  "warnings": ["external reference removed"]
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/stripped-item.json`

<sub>6 行</sub>

```json
{
  "nodeId": 3,
  "what": "foreignObject",
  "reason": "arbitrary HTML is not allowed"
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/app-error-minimal.json`

<sub>5 行</sub>

```json
{
  "code": "LICENSE_NOT_IMPLEMENTED",
  "message": "licensing arrives in M1"
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/app-error.json`

<sub>8 行</sub>

```json
{
  "code": "IPC_INVALID_ARG",
  "message": "payload is empty",
  "detail": {
    "field": "payload"
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/diagnostic-minimal.json`

<sub>6 行</sub>

```json
{
  "level": "info",
  "code": "PARSE_TOO_LARGE",
  "message": "node budget reached"
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/diagnostic.json`

<sub>8 行</sub>

```json
{
  "level": "warn",
  "code": "PARSE_USE_CYCLE",
  "message": "use chain contains a cycle",
  "nodeId": 17,
  "line": 23
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/flat-ast.json`

<sub>57 行</sub>

```json
{
  "nodes": [
    {
      "id": 1,
      "parent": -1,
      "kind": "svg",
      "attrs": [
        [
          "viewBox",
          "0 0 100 50"
        ]
      ],
      "children": [
        2
      ],
      "text": null
    },
    {
      "id": 2,
      "parent": 1,
      "kind": "rect",
      "attrs": [
        [
          "x",
          "1"
        ],
        [
          "width",
          "4"
        ]
      ],
      "children": [],
      "text": null
    }
  ],
  "rootIds": [
    1
  ],
  "diagnostics": [
    {
      "level": "warn",
      "code": "PARSE_USE_CYCLE",
      "message": "use chain contains a cycle",
      "nodeId": 2
    }
  ],
  "security": {
    "stripped": [
      {
        "what": "script",
        "reason": "scripts are never allowed"
      }
    ],
    "warnings": []
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/flat-node-with-text.json`

<sub>9 行</sub>

```json
{
  "id": 4,
  "parent": 2,
  "kind": "text",
  "attrs": [],
  "children": [],
  "text": "Fig. 1"
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/flat-node.json`

<sub>17 行</sub>

```json
{
  "id": 1,
  "parent": -1,
  "kind": "svg",
  "attrs": [
    [
      "viewBox",
      "0 0 100 50"
    ]
  ],
  "children": [
    2,
    3
  ],
  "text": null
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/ipc-request.json`

<sub>8 行</sub>

```json
{
  "encoding": "json",
  "transferMode": "inline",
  "payload": {
    "value": 7
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/ipc-response-error.json`

<sub>11 行</sub>

```json
{
  "ok": false,
  "error": {
    "code": "PARSE_INVALID_XML",
    "message": "unclosed tag",
    "detail": {
      "line": 3
    }
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/ipc-response-ok.json`

<sub>7 行</sub>

```json
{
  "ok": true,
  "data": {
    "value": 7
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/parse-options-minimal.json`

<sub>5 行</sub>

```json
{
  "stripExternal": false,
  "stripScripts": false
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/parse-options.json`

<sub>6 行</sub>

```json
{
  "stripExternal": true,
  "stripScripts": false,
  "maxNodes": 200000
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/parse-stats.json`

<sub>6 行</sub>

```json
{
  "nodeCount": 42,
  "maxDepth": 7,
  "durationMs": 12.5
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/security-report.json`

<sub>13 行</sub>

```json
{
  "stripped": [
    {
      "nodeId": 3,
      "what": "script",
      "reason": "scripts are never allowed"
    }
  ],
  "warnings": [
    "external reference removed"
  ]
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/stripped-item.json`

<sub>6 行</sub>

```json
{
  "nodeId": 3,
  "what": "foreignObject",
  "reason": "arbitrary HTML is not allowed"
}
```

## 5. 依赖与门禁改动（相对 S0-1.1）

新增 zod、serde、serde_json；fixtures 目录从 Prettier 检查中排除。

### `packages/shared-types/package.json`

<sub>28 行</sub>

```json
{
  "name": "@stackits/shared-types",
  "version": "0.0.0",
  "private": true,
  "description": "Shared document model and geometry types for Stackits",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "dependencies": {
    "zod": "^4.6.7"
  },
  "scripts": {
    "build": "tsc -b",
    "test": "vitest run --config ../../vitest.config.ts",
    "clean": "tsc -b --clean"
  }
}
```

### `crates/parser/Cargo.toml`

<sub>18 行</sub>

```toml
[package]
name = "stackits-parser"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Streaming SVG parser and security policy for Stackits (quick-xml, non-blocking)"

[dependencies]
stackits-geom = { workspace = true }
quick-xml = { workspace = true }
# S0-1.3: serde derives mirror the TypeScript zod contracts; serde_json drives fixture tests.
serde = { workspace = true }
serde_json = { workspace = true }
[lints]
workspace = true
```

### `Cargo.toml`

<sub>56 行</sub>

```toml
[workspace]
resolver = "2"
members = ["crates/parser", "crates/geom", "crates/font", "crates/license"]

[workspace.package]
version = "0.1.0"
edition = "2021"
rust-version = "1.87"
license = "MIT OR Apache-2.0"
publish = false

[workspace.dependencies]
stackits-geom = { path = "crates/geom" }
# Only the dependencies a sibling crate actually consumes live here. `stackits-font`,
# `stackits-parser` and `stackits-license` are intentionally absent: nothing depends on them yet, and
# cargo warns about every unused workspace dependency. They join this table as plain path
# dependencies when the Tauri host starts using them in the IPC story.
quick-xml = "0.42"
# serde/serde_json came with S0-1.3: serde derives power the cross-language contract structs and
# serde_json drives the bidirectional fixture tests. Both are MIT or Apache-2.0 licensed, so
# architecture rule 10 (no paid production dependency) still holds.
serde = { version = "1", features = ["derive"] }
serde_json = "1"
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

### `.prettierignore`

<sub>20 行</sub>

```
node_modules
dist
build
coverage
target
benchmarks/derived
pnpm-lock.yaml
*.tsbuildinfo

# Generated review artefacts (scripts/bundle-story.mjs). Formatting them would rewrite the
# embedded file contents that are the whole point of the document.
docs/story-*-files.md

# Bidirectional contract fixtures are generated by the test suite with JSON.stringify;
# reformatting them here would be undone on the next `pnpm test` run.
packages/shared-types/src/contracts/__fixtures__

# Generated S0-1.3 review artefact (scripts/bundle-story-s0-1-3.mjs).
docs/story-S0-1.3-files.md
```

---

**合计 47 个文件，2356 行。**
