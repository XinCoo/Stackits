# Story S0-6.1 Rust 流式解析骨架 交付文件

> 本文件由 `node scripts/bundle-story-s0-6-1.mjs` 从仓库实际文件生成，请勿手工编辑。
> 数据流：契约（`contracts.rs`）→ 分类层（`flat_ast.rs`）→ 事件驱动解析（`stream.rs`）→ CLI/基准。
> 文档模型仍是唯一真相（规则 1）；本 Story 只建无损扁平树，安全过滤留给 S0-6.2。

## 1. 契约基线：错误码（TS 唯一源 ⇄ Rust 镜像）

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

## 2. ParseDomain 契约镜像（Rust）

### `crates/parser/src/contracts.rs`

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

## 3. 分类层与事件驱动解析器

### `crates/parser/src/flat_ast.rs`

```rust
//! Typed classification layer over the flattened AST (S0-6.1).
//!
//! The wire shape of [`crate::contracts::FlatNode`] and [`crate::contracts::FlatAst`] is owned by `contracts.rs`, which is the Rust
//! mirror of `packages/shared-types/src/contracts/parse.ts` (architecture rule 11: the TypeScript
//! zod schema is the single source of truth). This module deliberately does **not** duplicate those
//! structs. It adds the [`crate::flat_ast::NodeKind`] classification the Story asks for as a *derived view*: a node's
//! `kind` string stays lossless on the wire (`foreignObject`, `linearGradient`, ...), while
//! [`crate::flat_ast::NodeKind`] answers the coarse "what kind of shape is this?" question for later stories.
//!
//! Keeping the string on the wire and the enum in Rust avoids a contract break: changing
//! `FlatNode::kind` to an enum would collapse every element outside the 15 known tags into `other`,
//! which would erase exactly the information S0-6.2's cleanup pass needs. See the Story's design
//! notes and the confirmed decision recorded there.

pub use crate::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseStats, SecurityReport,
    StrippedItem,
};

/// Coarse classification of a flattened node, derived from its lower-cased local element name.
///
/// The fifteen known tags mirror the Story's `NodeKind` enumeration. Every other SVG element —
/// including `foreignObject`, `linearGradient`, `clipPath` and vendor-prefixed dialect tags — maps
/// to [`Self::Other`] **without** being rejected; the original tag name remains in
/// [`FlatNode::kind`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NodeKind {
    /// `<svg>` document root.
    Svg,
    /// `<g>` grouping node.
    G,
    /// `<path>` arbitrary path data.
    Path,
    /// `<text>` text node.
    Text,
    /// `<rect>` rectangle.
    Rect,
    /// `<circle>` circle.
    Circle,
    /// `<ellipse>` ellipse.
    Ellipse,
    /// `<line>` straight line.
    Line,
    /// `<polygon>` closed polyline.
    Polygon,
    /// `<polyline>` open polyline.
    Polyline,
    /// `<use>` reference to a reusable element.
    Use,
    /// `<image>` raster image.
    Image,
    /// `<defs>` definitions container.
    Defs,
    /// `<tspan>` text span.
    Tspan,
    /// Any element outside the fifteen known tags.
    Other,
}

impl NodeKind {
    /// Every variant, in declaration order. Useful for exhaustive tests and mapping tables.
    pub const ALL: [Self; 15] = [
        Self::Svg,
        Self::G,
        Self::Path,
        Self::Text,
        Self::Rect,
        Self::Circle,
        Self::Ellipse,
        Self::Line,
        Self::Polygon,
        Self::Polyline,
        Self::Use,
        Self::Image,
        Self::Defs,
        Self::Tspan,
        Self::Other,
    ];

    /// Classify a lower-cased local element name. Unknown names map to [`Self::Other`].
    ///
    /// The function lower-cases its input defensively: callers normally pass [`FlatNode::kind`],
    /// which is already normalised, but an adapter handing over a raw tag such as `"foreignObject"`
    /// still gets a deterministic answer.
    #[must_use]
    pub fn from_local_name(name: &str) -> Self {
        match name.to_ascii_lowercase().as_str() {
            "svg" => Self::Svg,
            "g" => Self::G,
            "path" => Self::Path,
            "text" => Self::Text,
            "rect" => Self::Rect,
            "circle" => Self::Circle,
            "ellipse" => Self::Ellipse,
            "line" => Self::Line,
            "polygon" => Self::Polygon,
            "polyline" => Self::Polyline,
            "use" => Self::Use,
            "image" => Self::Image,
            "defs" => Self::Defs,
            "tspan" => Self::Tspan,
            _ => Self::Other,
        }
    }

    /// Stable lowercase name of this classification. `Other` has no single tag name, hence `""`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Svg => "svg",
            Self::G => "g",
            Self::Path => "path",
            Self::Text => "text",
            Self::Rect => "rect",
            Self::Circle => "circle",
            Self::Ellipse => "ellipse",
            Self::Line => "line",
            Self::Polygon => "polygon",
            Self::Polyline => "polyline",
            Self::Use => "use",
            Self::Image => "image",
            Self::Defs => "defs",
            Self::Tspan => "tspan",
            Self::Other => "",
        }
    }
}

impl FlatNode {
    /// Derived classification of this node, without consuming or rewriting its wire `kind`.
    #[must_use]
    pub fn node_kind(&self) -> NodeKind {
        NodeKind::from_local_name(&self.kind)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn every_known_tag_classifies_to_its_variant() {
        for kind in NodeKind::ALL {
            if kind == NodeKind::Other {
                continue;
            }
            assert_eq!(NodeKind::from_local_name(kind.as_str()), kind);
        }
    }

    #[test]
    fn unknown_and_camel_case_tags_are_other_but_keep_their_string() {
        assert_eq!(NodeKind::from_local_name("lineargradient"), NodeKind::Other);
        assert_eq!(NodeKind::from_local_name("foreignObject"), NodeKind::Other);
        let node = FlatNode {
            id: 1,
            parent: -1,
            kind: "foreignobject".to_string(),
            attrs: Vec::new(),
            children: Vec::new(),
            text: None,
        };
        assert_eq!(node.node_kind(), NodeKind::Other);
        assert_eq!(node.kind, "foreignobject");
    }
}
```

### `crates/parser/src/stream.rs`

```rust
//! Event-driven SVG → `FlatAst` parser (S0-6.1).
//!
//! This is the *document-model* path: it materialises a flattened tree using only the contract
//! types (architecture rule 1 — the renderer never sees this shape, and this shape never sees the
//! renderer). It is intentionally separate from the older pull-based [`crate::SvgStream`] frame
//! path, which remains the policy pre-flight used by the importer dialog.
//!
//! # State machine
//!
//! ```text
//! stack: Vec<node-index>      # open elements, innermost last
//! for each quick-xml event:
//!   Start/Empty -> resolve local names -> append FlatNode -> link to stack.last() as parent
//!   Start       -> push index                Empty -> do not push (self-closing)
//!   Text/CData/GeneralRef -> append decoded chars to stack.last().text (skip whitespace-only)
//!   End         -> stack.pop()
//!   Eof         -> finish; no root seen is PARSE_EMPTY_INPUT
//! ```
//!
//! IDs are 1-based and assigned in document order, so a node's `Vec` index is `id - 1`. That makes
//! parent/child linking O(1) and keeps IDs stable across saves (architecture rule 9).
//!
//! # Naming (防错自检 A/B)
//!
//! Element `kind` is the lower-cased local name (`svg`, `rect`), matching the frozen contract
//! fixtures. Attribute keys keep the **original case of the local name** (`viewBox`,
//! `preserveAspectRatio`) so the document model can round-trip camelCase SVG attributes, but the
//! namespace prefix is stripped (`xlink:href` → `href`) per ADR 0003. Prefixes are *not* otherwise
//! distinguished, so the security policy in S0-6.2 sees one canonical `href` key.

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use serde_json::json;
use stackits_contracts::error_codes::{
    PARSE_EMPTY_INPUT, PARSE_INVALID_XML, PARSE_NOT_SVG, PARSE_TOO_LARGE,
};
use stackits_contracts::AppError;

use crate::contracts::{FlatAst, FlatNode, ParseOptions, SecurityReport};

/// Build an `AppError` with an optional structured detail payload.
fn app_error(
    code: &str,
    message: impl Into<String>,
    detail: Option<serde_json::Value>,
) -> AppError {
    AppError {
        code: code.to_string(),
        message: message.into(),
        detail,
    }
}

/// 1-based line and column (in bytes) for a byte offset in the source.
fn line_column(bytes: &[u8], offset: u64) -> (u64, u64) {
    let end = (offset as usize).min(bytes.len());
    let prefix = &bytes[..end];
    let line = prefix.iter().filter(|&&b| b == b'\n').count() as u64 + 1;
    let column = prefix
        .iter()
        .rposition(|&b| b == b'\n')
        .map_or(end as u64 + 1, |index| (end - index) as u64);
    (line, column)
}

/// Lower-cased, prefix-stripped local name of an element (matches the frozen `kind` fixtures).
fn element_local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_ascii_lowercase()
}

/// Prefix-stripped local name of an attribute, preserving the source case (防错自检 A).
fn attribute_local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_owned()
}

/// Copy one start-tag's attributes into an ordered `(name, value)` vector.
fn collect_attributes(start: &BytesStart<'_>) -> Result<Vec<(String, String)>, quick_xml::Error> {
    let mut attributes = Vec::new();
    for attribute in start.attributes() {
        let attribute = attribute?;
        let key = attribute_local_name(attribute.key.as_ref());
        let value = attribute
            .normalized_value(XmlVersion::default())?
            .into_owned();
        attributes.push((key, value));
    }
    Ok(attributes)
}

/// Decode one `Event::GeneralRef` payload into text.
///
/// Numeric references resolve to their character; the five predefined XML entities map to their
/// literal characters. An unknown named entity is kept verbatim (`&name;`) rather than dropped —
/// a document with a DTD-defined entity then stays lossless at this stage.
fn decode_general_ref(name: &str) -> Option<String> {
    if let Some(stripped) = name.strip_prefix('#') {
        let code = if let Some(hex) = stripped
            .strip_prefix('x')
            .or_else(|| stripped.strip_prefix('X'))
        {
            u32::from_str_radix(hex, 16).ok()
        } else {
            stripped.parse::<u32>().ok()
        }?;
        return char::from_u32(code).map(|c| c.to_string());
    }
    match name {
        "amp" => Some("&".to_string()),
        "lt" => Some("<".to_string()),
        "gt" => Some(">".to_string()),
        "quot" => Some("\"".to_string()),
        "apos" => Some("'".to_string()),
        _ => Some(format!("&{name};")),
    }
}

/// Append decoded text to the currently open node, skipping indentation-only whitespace.
fn append_text(nodes: &mut [FlatNode], stack: &[usize], text: &str) {
    if text.is_empty() {
        return;
    }
    let Some(&index) = stack.last() else {
        return;
    };
    if let Some(node) = nodes.get_mut(index) {
        let target = node.text.get_or_insert_with(String::new);
        target.push_str(text);
    }
}

/// Allocate one node and link it to its parent. Returns the node's `Vec` index.
fn push_node(
    nodes: &mut Vec<FlatNode>,
    root_ids: &mut Vec<u64>,
    stack: &[usize],
    kind: String,
    attrs: Vec<(String, String)>,
    max_nodes: Option<u64>,
) -> Result<usize, AppError> {
    if let Some(max) = max_nodes {
        if nodes.len() as u64 >= max {
            return Err(app_error(
                PARSE_TOO_LARGE,
                format!("node budget of {max} exceeded"),
                Some(json!({ "maxNodes": max, "nodeCount": nodes.len() })),
            ));
        }
    }
    let id = (nodes.len() + 1) as u64;
    let parent_index = stack.last().copied();
    let parent = parent_index.map_or(-1_i64, |index| (index + 1) as i64);
    if let Some(index) = parent_index {
        if let Some(node) = nodes.get_mut(index) {
            node.children.push(id);
        }
    } else {
        root_ids.push(id);
    }
    nodes.push(FlatNode {
        id,
        parent,
        kind,
        attrs,
        children: Vec::new(),
        text: None,
    });
    Ok(nodes.len() - 1)
}

/// Parse an SVG byte slice into a flattened AST.
///
/// The XML reader is pull-based and never materialises the whole source as DOM; the returned
/// `FlatAst` is the document-model representation the import story consumes. This function is
/// synchronous by design — the host invokes it from a worker/Tauri command thread, never the UI
/// thread (architecture rule 8).
///
/// # Errors
///
/// - `PARSE_EMPTY_INPUT` — no document element at all.
/// - `PARSE_NOT_SVG` — the document element is not `<svg>`.
/// - `PARSE_INVALID_XML` — malformed XML; `detail` carries 1-based `line`/`column`/`offset`.
/// - `PARSE_TOO_LARGE` — `opts.max_nodes` was exceeded; detail carries the budget and count.
pub fn parse_svg_bytes(bytes: &[u8], opts: &ParseOptions) -> Result<FlatAst, AppError> {
    // `strip_external` and `strip_scripts` are policy switches owned by S0-6.2; this story only
    // builds the lossless tree, so they are deliberately not applied here.
    let mut reader = Reader::from_reader(bytes);
    let mut nodes: Vec<FlatNode> = Vec::new();
    let mut root_ids: Vec<u64> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut root_seen = false;

    loop {
        let event = reader.read_event().map_err(|error| {
            let offset = reader.error_position();
            let (line, column) = line_column(bytes, offset);
            app_error(
                PARSE_INVALID_XML,
                format!("invalid XML: {error}"),
                Some(json!({ "line": line, "column": column, "offset": offset })),
            )
        })?;

        match event {
            Event::Start(start) => {
                let kind = element_local_name(start.name().as_ref());
                if !root_seen {
                    if kind != "svg" {
                        let (line, column) = line_column(bytes, reader.buffer_position());
                        return Err(app_error(
                            PARSE_NOT_SVG,
                            format!("expected <svg> root, found <{kind}>"),
                            Some(json!({ "line": line, "column": column })),
                        ));
                    }
                    root_seen = true;
                }
                let attrs = collect_attributes(&start).map_err(|error| {
                    let offset = reader.buffer_position();
                    let (line, column) = line_column(bytes, offset);
                    app_error(
                        PARSE_INVALID_XML,
                        format!("invalid attribute: {error}"),
                        Some(json!({ "line": line, "column": column, "offset": offset })),
                    )
                })?;
                let index = push_node(
                    &mut nodes,
                    &mut root_ids,
                    &stack,
                    kind,
                    attrs,
                    opts.max_nodes,
                )?;
                stack.push(index);
            },
            Event::Empty(empty) => {
                let kind = element_local_name(empty.name().as_ref());
                if !root_seen {
                    if kind != "svg" {
                        let (line, column) = line_column(bytes, reader.buffer_position());
                        return Err(app_error(
                            PARSE_NOT_SVG,
                            format!("expected <svg> root, found <{kind}>"),
                            Some(json!({ "line": line, "column": column })),
                        ));
                    }
                    root_seen = true;
                }
                let attrs = collect_attributes(&empty).map_err(|error| {
                    let offset = reader.buffer_position();
                    let (line, column) = line_column(bytes, offset);
                    app_error(
                        PARSE_INVALID_XML,
                        format!("invalid attribute: {error}"),
                        Some(json!({ "line": line, "column": column, "offset": offset })),
                    )
                })?;
                push_node(
                    &mut nodes,
                    &mut root_ids,
                    &stack,
                    kind,
                    attrs,
                    opts.max_nodes,
                )?;
            },
            Event::End(_) => {
                stack.pop();
            },
            Event::Text(text) => {
                let decoded = text.xml10_content().into_owned();
                if !decoded.trim().is_empty() {
                    append_text(&mut nodes, &stack, &decoded);
                }
            },
            Event::CData(cdata) => {
                append_text(&mut nodes, &stack, cdata.into_inner().as_ref());
            },
            Event::GeneralRef(reference) => {
                if let Some(decoded) = decode_general_ref(reference.as_ref()) {
                    append_text(&mut nodes, &stack, &decoded);
                }
            },
            Event::Comment(_) | Event::Decl(_) | Event::PI(_) | Event::DocType(_) => {},
            Event::Eof => break,
        }
    }

    if !root_seen {
        return Err(app_error(
            PARSE_EMPTY_INPUT,
            "document has no <svg> root element",
            Some(json!({ "line": 1, "column": 1 })),
        ));
    }

    Ok(FlatAst {
        nodes,
        root_ids,
        diagnostics: Vec::new(),
        security: SecurityReport {
            stripped: Vec::new(),
            warnings: Vec::new(),
        },
    })
}

/// Default parse options: no policy stripping, unlimited node budget.
#[must_use]
pub fn default_parse_options() -> ParseOptions {
    ParseOptions {
        strip_external: false,
        strip_scripts: false,
        max_nodes: None,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    const SIMPLE: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
  <g id="layer">
    <rect x="1" y="2" width="3" height="4"/>
  </g>
  <text>Hello &amp; bye</text>
</svg>"#;

    #[test]
    fn parses_node_tree_and_parent_links() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes.len(), 4);
        assert_eq!(ast.root_ids, vec![1]);
        assert_eq!(ast.nodes[0].kind, "svg");
        assert_eq!(ast.nodes[0].children, vec![2, 4]);
        assert_eq!(ast.nodes[1].parent, 1);
        assert_eq!(ast.nodes[2].parent, 2);
        assert_eq!(ast.nodes[3].parent, 1);
        assert!(ast.security.stripped.is_empty());
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn preserves_attribute_order_and_camel_case() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        let attrs = &ast.nodes[0].attrs;
        let names: Vec<&str> = attrs.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(names, vec!["xmlns", "viewBox"]);
        assert!(names.contains(&"viewBox"));
        assert!(!names.contains(&"viewbox"));
        assert_eq!(attrs[1].1, "0 0 10 10");
    }

    #[test]
    fn xlink_href_is_normalised_to_href() {
        let svg = "<svg xmlns:xlink=\"http://www.w3.org/1999/xlink\"><use xlink:href=\"#a\" href=\"#b\"/></svg>";
        let ast = parse_svg_bytes(svg.as_bytes(), &default_parse_options()).unwrap();
        let attrs = &ast.nodes[1].attrs;
        let names: Vec<&str> = attrs.iter().map(|(key, _)| key.as_str()).collect();
        // quick-xml filters the xmlns:* declaration out of `Attributes`; both href spellings
        // are normalised to the local name `href` (ADR 0003).
        assert_eq!(names, vec!["href", "href"]);
    }

    #[test]
    fn collects_text_with_entity_decoding() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes[3].text.as_deref(), Some("Hello & bye"));
    }

    #[test]
    fn invalid_xml_returns_structured_error_not_panic() {
        let error = parse_svg_bytes(b"<svg><rect></svg>", &default_parse_options()).unwrap_err();
        assert_eq!(error.code, PARSE_INVALID_XML);
        let detail = error.detail.expect("detail is present");
        assert!(detail.get("line").is_some());
        assert!(detail.get("column").is_some());
    }

    #[test]
    fn empty_and_non_svg_root_have_distinct_codes() {
        let empty = parse_svg_bytes(b"  \n ", &default_parse_options()).unwrap_err();
        assert_eq!(empty.code, PARSE_EMPTY_INPUT);
        let other = parse_svg_bytes(b"<html/>", &default_parse_options()).unwrap_err();
        assert_eq!(other.code, PARSE_NOT_SVG);
    }
    #[test]
    fn unknown_elements_are_kept_as_other() {
        let svg = "<svg><linearGradient id=\"g\"/><foreignObject><div/></foreignObject></svg>";
        let ast = parse_svg_bytes(svg.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes.len(), 4);
        assert_eq!(ast.nodes[1].kind, "lineargradient");
        assert_eq!(ast.nodes[2].kind, "foreignobject");
        assert_eq!(ast.nodes[3].kind, "div");
        for node in ast.nodes.iter().skip(1) {
            assert_eq!(node.node_kind(), crate::flat_ast::NodeKind::Other);
        }
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn max_nodes_is_enforced() {
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: Some(2),
        };
        let error = parse_svg_bytes(SIMPLE.as_bytes(), &opts).unwrap_err();
        assert_eq!(error.code, PARSE_TOO_LARGE);
        let detail = error.detail.as_ref().expect("detail is present");
        assert_eq!(detail["maxNodes"], serde_json::json!(2));
    }
}
```

## 4. CLI：parse-bench（stdout=FlatAst JSON，stderr=统计）

### `crates/parser/src/cli.rs`

```rust
//! `parse-bench` — a tiny CLI for validating one SVG fixture outside Tauri (S0-6.1).
//!
//! It exists so `pnpm bench:parse` and CI can ask "does this fixture parse, how many nodes did it
//! produce, and how long did it take?" without booting the desktop shell. The parsed
//! [`FlatAst`] is written to **stdout** as JSON; timing and node counts go to **stderr** so they
//! never pollute the machine-readable stream (S0-7.2 consumes stdout).
//!
//! # Arguments (防错自检 E)
//!
//! ```text
//! parse-bench --file=path/to.svg --encoding=json
//! parse-bench --file path/to.svg --encoding json
//! ```
//!
//! `--key=value` and `--key value` are both accepted. Any unknown flag, a missing value, an empty
//! value, a value that is itself a flag, or a duplicated key is a hard error — the parser never
//! silently swallows an argument the caller meant to pass. `--encoding` defaults to `json`, the
//! only supported encoding (mirrors the contract's `Encoding` enum).

use std::env;
use std::fs;
use std::process::ExitCode;

use stackits_parser::contracts::FlatAst;
use stackits_parser::stream::{default_parse_options, parse_svg_bytes};

/// Parsed command line. Kept as a struct so validation is one pure function.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Args {
    /// Path to the SVG file to parse.
    file: String,
    /// Output encoding; only `json` is currently supported.
    encoding: String,
}

/// Store a value once, rejecting empty values, flag-looking values and duplicates.
fn set_once(slot: &mut Option<String>, value: &str, name: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err(format!("{name} requires a non-empty value"));
    }
    if value.starts_with("--") {
        return Err(format!(
            "{name} requires a value (found another flag: {value})"
        ));
    }
    if slot.is_some() {
        return Err(format!("{name} was supplied more than once"));
    }
    *slot = Some(value.to_string());
    Ok(())
}

/// Parse and validate CLI arguments.
///
/// # Errors
///
/// Returns a human-readable message for: a missing value, an empty value, a flag used as a value,
/// an unknown flag, a duplicated key, a missing `--file`, or an unsupported `--encoding`.
fn parse_args(args: &[String]) -> Result<Args, String> {
    let mut file: Option<String> = None;
    let mut encoding: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        if let Some(value) = arg.strip_prefix("--file=") {
            set_once(&mut file, value, "--file")?;
            index += 1;
            continue;
        }
        if arg == "--file" {
            let value = args
                .get(index + 1)
                .ok_or_else(|| "--file requires a value".to_string())?;
            set_once(&mut file, value, "--file")?;
            index += 2;
            continue;
        }
        if let Some(value) = arg.strip_prefix("--encoding=") {
            set_once(&mut encoding, value, "--encoding")?;
            index += 1;
            continue;
        }
        if arg == "--encoding" {
            let value = args
                .get(index + 1)
                .ok_or_else(|| "--encoding requires a value".to_string())?;
            set_once(&mut encoding, value, "--encoding")?;
            index += 2;
            continue;
        }
        return Err(format!("unknown argument: {arg}"));
    }

    let file = file.ok_or_else(|| "missing required argument: --file".to_string())?;
    let encoding = encoding.unwrap_or_else(|| "json".to_string());
    if encoding != "json" {
        return Err(format!(
            "unsupported encoding: {encoding} (only json is available)"
        ));
    }
    Ok(Args { file, encoding })
}

/// Serialise the AST to the requested encoding and write it to stdout.
///
/// # Errors
///
/// Returns `false` only if serde cannot serialise the AST (which should be impossible for the
/// contract types, but is handled so the CLI never prints a partial document).
fn emit(ast: &FlatAst, encoding: &str) -> bool {
    debug_assert_eq!(encoding, "json");
    match serde_json::to_string(ast) {
        Ok(json) => {
            println!("{json}");
            true
        },
        Err(error) => {
            eprintln!("parse-bench: cannot encode AST: {error}");
            false
        },
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let parsed = match parse_args(&args) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("parse-bench: {message}");
            eprintln!(
                "usage: parse-bench --file=PATH [--encoding=json] | \\
                 parse-bench --file PATH [--encoding json]"
            );
            return ExitCode::FAILURE;
        },
    };

    let bytes = match fs::read(&parsed.file) {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!("parse-bench: cannot read {}: {error}", parsed.file);
            return ExitCode::FAILURE;
        },
    };

    let started = std::time::Instant::now();
    let ast = match parse_svg_bytes(&bytes, &default_parse_options()) {
        Ok(ast) => ast,
        Err(error) => {
            eprintln!(
                "parse-bench: parse failed with code {}: {}",
                error.code, error.message
            );
            return ExitCode::FAILURE;
        },
    };
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

    // stdout: the machine-readable FlatAst (Story requirement 5).
    if !emit(&ast, &parsed.encoding) {
        return ExitCode::FAILURE;
    }

    // stderr: human-readable diagnostics, never mixed into the JSON stream.
    eprintln!(
        "parse-bench: {} nodes, {} roots, {:.2} ms, encoding={}",
        ast.nodes.len(),
        ast.root_ids.len(),
        elapsed_ms,
        parsed.encoding
    );
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    #[test]
    fn accepts_equals_form() {
        assert_eq!(
            parse_args(&args(&["--file=B1.svg"])).unwrap(),
            Args {
                file: "B1.svg".to_string(),
                encoding: "json".to_string(),
            }
        );
    }

    #[test]
    fn accepts_separate_value_form() {
        assert_eq!(
            parse_args(&args(&["--file", "B2.svg"])).unwrap(),
            Args {
                file: "B2.svg".to_string(),
                encoding: "json".to_string(),
            }
        );
    }

    #[test]
    fn accepts_encoding_in_both_forms() {
        assert_eq!(
            parse_args(&args(&["--file=a.svg", "--encoding=json"]))
                .unwrap()
                .encoding,
            "json"
        );
        assert_eq!(
            parse_args(&args(&["--file", "a.svg", "--encoding", "json"]))
                .unwrap()
                .encoding,
            "json"
        );
    }

    #[test]
    fn rejects_missing_empty_unknown_and_duplicate() {
        assert!(parse_args(&[]).is_err());
        assert!(parse_args(&args(&["--file"])).is_err());
        assert!(parse_args(&args(&["--file="])).is_err());
        assert!(parse_args(&args(&["--file", ""])).is_err());
        assert!(parse_args(&args(&["--wat", "x"])).is_err());
        assert!(parse_args(&args(&["--file=a", "--file=b"])).is_err());
    }

    #[test]
    fn rejects_unsupported_missing_and_duplicate_encoding() {
        assert!(parse_args(&args(&["--file=a.svg", "--encoding=msgpack"])).is_err());
        assert!(parse_args(&args(&["--file=a.svg", "--encoding"])).is_err());
        assert!(parse_args(&args(&["--file=a.svg", "--encoding="])).is_err());
        assert!(parse_args(&args(&[
            "--file=a.svg",
            "--encoding=json",
            "--encoding=json"
        ]))
        .is_err());
    }

    #[test]
    fn rejects_flag_used_as_a_value() {
        assert!(parse_args(&args(&["--file", "--encoding=json"])).is_err());
    }

    #[test]
    fn rejects_a_bare_positional_argument() {
        assert_eq!(
            parse_args(&args(&["B1.svg"])).unwrap_err(),
            "unknown argument: B1.svg"
        );
    }
}
```

## 5. Criterion 基准：B1–B5 + JSON 报告 + 预算/告警线

### `crates/parser/benches/parse-svg-bench.rs`

```rust
//! Criterion benchmark over the B1–B5 parser fixtures (S0-6.1).
//!
//! Fixture SVGs are intentionally not committed (see `benchmarks/files/manifest.json` and
//! `.gitignore`): regenerate them with `pnpm bench:gen` before running this benchmark. Missing
//! files are skipped, so a fresh clone still builds and the JSON report records what was measured.
//!
//! Two numbers are produced per fixture:
//!
//! - a Criterion distribution (`target/criterion/...`), for statistics and regression comparison;
//! - a single warm-run wall time in `benchmarks/derived/parse-bench.json`, for the Story's
//!   `B5 50 MiB < 3000 ms` acceptance check and its 1.5x CI warning line.

use std::fs;
use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use criterion::Criterion;
use serde_json::{json, Value};
use stackits_parser::stream::{default_parse_options, parse_svg_bytes};

/// Hard budget from the Story for B5 (50 MiB / 200k nodes).
const BUDGET_MS: f64 = 3000.0;
/// CI warns at 1.5x the budget.
const WARN_FACTOR: f64 = 1.5;

/// One fixture from `benchmarks/files/manifest.json`.
struct BenchCase {
    /// Stable fixture id (B1..B5), used as the Criterion benchmark id.
    id: String,
    /// Absolute path to the generated SVG.
    path: PathBuf,
}

/// Locate the workspace root from the crate manifest (no reliance on the current directory).
fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
}

/// Read the manifest and return the fixtures that are actually present on disk.
fn available_cases(root: &Path) -> Vec<BenchCase> {
    let manifest_path = root.join("benchmarks").join("files").join("manifest.json");
    let raw = match fs::read_to_string(&manifest_path) {
        Ok(raw) => raw,
        Err(error) => {
            eprintln!("bench: cannot read {}: {error}", manifest_path.display());
            return Vec::new();
        },
    };
    let manifest: Value = match serde_json::from_str(&raw) {
        Ok(manifest) => manifest,
        Err(error) => {
            eprintln!("bench: invalid manifest: {error}");
            return Vec::new();
        },
    };
    let Some(files) = manifest.get("files").and_then(Value::as_array) else {
        return Vec::new();
    };
    files
        .iter()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.to_owned();
            let name = entry.get("file")?.as_str()?;
            let path = root.join("benchmarks").join("files").join(name);
            if !path.is_file() {
                eprintln!("bench: {} is missing, skipping", path.display());
                return None;
            }
            Some(BenchCase { id, path })
        })
        .collect()
}

/// One measured fixture, written into the JSON report.
#[derive(serde::Serialize)]
struct CaseReport {
    /// Fixture id.
    id: String,
    /// Fixture file name (not the absolute path, which is machine-specific).
    file: String,
    /// Input size in bytes.
    bytes: u64,
    /// Nodes in the flattened AST.
    nodes: usize,
    /// Root node count (normally 1).
    root_ids: usize,
    /// Deepest nesting level.
    max_depth: u64,
    /// Wall clock milliseconds for one parse.
    elapsed_ms: f64,
}

/// Depth of a node, walking `parent` links (IDs are 1-based indices).
fn depth_of(nodes: &[stackits_parser::contracts::FlatNode], index: usize) -> u64 {
    let mut depth = 0;
    let mut parent = nodes.get(index).map_or(-1, |node| node.parent);
    while parent >= 0 {
        depth += 1;
        parent = nodes
            .get((parent - 1) as usize)
            .map_or(-1, |node| node.parent);
    }
    depth
}

fn main() {
    let root = workspace_root();
    let cases = available_cases(&root);
    let opts = default_parse_options();

    let mut criterion: Criterion = Criterion::default()
        .sample_size(10)
        .warm_up_time(Duration::from_millis(300))
        .measurement_time(Duration::from_millis(1200))
        .configure_from_args();

    let mut reports = Vec::new();
    for case in &cases {
        let bytes = match fs::read(&case.path) {
            Ok(bytes) => bytes,
            Err(error) => {
                eprintln!("bench: cannot read {}: {error}", case.path.display());
                continue;
            },
        };
        criterion.bench_function(&case.id, |bench| {
            bench.iter(|| {
                let result = parse_svg_bytes(black_box(&bytes), black_box(&opts));
                black_box(result.ok());
            });
        });

        let started = Instant::now();
        let ast = parse_svg_bytes(&bytes, &opts).unwrap_or_else(|error| {
            panic!("{} failed with {}: {}", case.id, error.code, error.message)
        });
        let elapsed = started.elapsed();
        let max_depth = (0..ast.nodes.len())
            .map(|index| depth_of(&ast.nodes, index))
            .max()
            .unwrap_or(0);
        reports.push(CaseReport {
            id: case.id.clone(),
            file: case
                .path
                .file_name()
                .map_or_else(String::new, |name| name.to_string_lossy().into_owned()),
            bytes: bytes.len() as u64,
            nodes: ast.nodes.len(),
            root_ids: ast.root_ids.len(),
            max_depth,
            elapsed_ms: elapsed.as_secs_f64() * 1000.0,
        });
    }
    criterion.final_summary();

    let mut warnings = Vec::new();
    for report in &reports {
        if report.elapsed_ms > BUDGET_MS * WARN_FACTOR {
            warnings.push(format!(
                "{} took {:.1} ms, above the {:.0} ms warning line",
                report.id,
                report.elapsed_ms,
                BUDGET_MS * WARN_FACTOR
            ));
        }
    }
    let report_value = json!({
        "schemaVersion": 1,
        "budgetMs": BUDGET_MS,
        "warnMs": BUDGET_MS * WARN_FACTOR,
        "cases": reports,
        "warnings": warnings,
    });
    let output = root
        .join("benchmarks")
        .join("derived")
        .join("parse-bench.json");
    if let Some(parent) = output.parent() {
        if let Err(error) = fs::create_dir_all(parent) {
            eprintln!("bench: cannot create {}: {error}", parent.display());
        }
    }
    match serde_json::to_string_pretty(&report_value) {
        Ok(text) => {
            if let Err(error) = fs::write(&output, format!("{text}\n")) {
                eprintln!("bench: cannot write {}: {error}", output.display());
            } else {
                println!("bench: wrote {}", output.display());
            }
        },
        Err(error) => eprintln!("bench: cannot serialize report: {error}"),
    }
    for warning in &warnings {
        eprintln!("bench: WARNING: {warning}");
    }
}
```

## 6. 构建与接线

### `crates/parser/Cargo.toml`

```toml
[package]
name = "stackits-parser"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Streaming SVG parser and security policy for Stackits (quick-xml, non-blocking)"

# S0-6.1: a small CLI that parses one SVG file and prints node statistics. It exists so the
# benchmark fixtures can be validated outside a Tauri session.
[[bin]]
name = "parse-bench"
path = "src/cli.rs"

[dependencies]
stackits-contracts = { workspace = true }
stackits-geom = { workspace = true }
quick-xml = { workspace = true }
# S0-1.3: serde derives mirror the TypeScript zod contracts; serde_json drives fixture tests.
# S0-1.4 keeps them here for the parse-domain structs; the IPC envelopes moved to
# stackits-contracts, which owns its own copy of these two dependencies.
serde = { workspace = true }
serde_json = { workspace = true }

[dev-dependencies]
# S0-6.1: Criterion gives statistically meaningful parse timings. Apache-2.0 OR MIT (rule 10),
# rust-version 1.86 <= our pinned 1.87.0, and resolver = "3" keeps it that way.
criterion = "0.8"

[[bench]]
name = "parse-svg-bench"
harness = false
[lints]
workspace = true
```

### `crates/parser/src/lib.rs`

```rust
//! Streaming SVG parsing for Stackits.
//! Architecture rule 8: parsing a 50 MB / 200k-node file must never block the UI thread. The crate
//! therefore exposes **two** paths, both intended to run off the UI thread (a Tauri command/worker):
//!
//! - [`SvgStream`] is pull-based — the host asks for the next [`ElementFrame`] batch and the JS side
//!   consumes batches from a worker. This is the importer dialog's policy pre-flight.
//! - [`stream::parse_svg_bytes`] materialises the flattened document-model tree ([`contracts::FlatAst`]) once,
//!   for the document-model import and for benchmarking (B1–B5). It stays off the frame loop.
//!
//! Architecture rule 6 is enforced here rather than in the UI: the security policy is evaluated
//! while the stream is still open, so a hostile file is rejected before any node reaches the
//! document model. Every rejection is a structured [`Violation`], not a string, so the UI can
//! explain precisely what was refused.
//! Scope of the original story: element/attribute streaming, viewBox extraction, and the policy gate.
//! Path data parsing and node materialisation land with the import story.
//!
//! S0-1.3 adds the cross-language contract layer: [`contracts`] holds the serde mirrors of the
//! TypeScript zod schemas. S0-1.4 split that layer: the parse-domain types stayed in [`contracts`],
//! while the IPC envelopes and the canonical error codes moved to the `stackits-contracts` crate,
//! where crates that never parse anything can reach them without linking quick-xml. Both are
//! re-exported from here so existing paths keep resolving; see `docs/adr/0005-contracts-layering.md`.

pub mod contracts;

/// Typed classification layer over the flattened AST (S0-6.1).
pub mod flat_ast;

/// Event-driven SVG → FlatAst parser (S0-6.1).
pub mod stream;

/// Parse SVG bytes into a flattened AST using the default parse options.
pub use stream::parse_svg_bytes;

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
        assert_eq!(frame.name, "rect");
        assert_eq!(frame.attribute("href"), Some("#a"));
        // 防错自检 C: distinguish a missing key from a present key with an empty value.
        assert_eq!(frame.attribute("missing"), None);
        let empty = ElementFrame {
            name: "rect".to_string(),
            attributes: vec![("width".to_string(), String::new())],
            depth: 1,
        };
        assert_eq!(empty.attribute("width"), Some(""));
        assert_eq!(empty.attribute("height"), None);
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
        // 防错自检 C: an empty value must not be assumed to parse as Some, and the unit must be
        // matched case-insensitively ("10PX" is 10 px, not an invalid unit).
        assert_eq!(parse_length(""), None);
        assert_eq!(parse_length("10PX"), Some(10.0));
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

## 7. 设计记录

### `docs/adr/0006-flatnode-kind-string.md`

```markdown
# ADR 0006 — `FlatNode.kind` stays a string; `NodeKind` is a derived Rust view

- **Status:** Accepted (S0-6.1)
- **Supersedes:** nothing. **Relates to:** ADR 0003 (namespace local-name normalisation), ADR 0005
  (contract layering).

## Context

Story S0-6.1 asks for a `NodeKind` enum covering `svg / g / path / text / rect / circle / ellipse /
line / polygon / polyline / use / image / defs / tspan / other`, while the frozen cross-language
contract has `FlatNode.kind: z.string().min(1)` (Rust mirror: `pub kind: String`). The contract was
frozen in S0-1.3 and is validated bidirectionally by fixtures (`__fixtures__/rust/` and
`__fixtures__/ts/`); changing its wire shape would be a breaking change across both languages and
every stored fixture.

There is a second, stronger reason to keep the string. The enum has exactly fifteen known tags and
one catch-all. Mapping `linearGradient`, `foreignObject`, `clipPath` and vendor dialect tags to
`other` discards the only information that distinguishes them. That is exactly the information the
S0-6.2 security/cleanup pass needs (防错自检 B), and architecture rule 5 requires cleanup to be
non-destructive and reversible — so the original local name must survive into the document model.

## Decision

1. **The wire shape does not change.** `FlatNode.kind` remains a lower-cased local-name `String` in
   both `packages/shared-types/src/contracts/parse.ts` and `crates/parser/src/contracts.rs`.
   Element names are lower-cased and prefix-stripped (`<foreignObject>` → `"foreignobject"`) to
   match the existing fixtures and `local_name()` behaviour.
2. **The enum is a derived view, not a transport type.** `crates/parser/src/flat_ast.rs` defines
   `NodeKind` (15 variants incl. `Other`) with `from_local_name(&str)`, `as_str()`, `ALL`, and an
   extension `FlatNode::node_kind() -> NodeKind`. Unknown names map to `Other` **without** being
   rejected; the original tag stays in `kind`.
3. **Attribute keys keep their source case.** Element `kind` is lower-cased, but attribute keys are
   prefix-stripped only (`viewBox` stays `"viewBox"`, `xlink:href` becomes `"href"`). This is the
   contract that 防错自检 A/B tests pin, and it is consistent with ADR 0003's local-name rule for
   namespaces.

## Consequences

- No TS schema, Rust serde mirror, or fixture changes are required for S0-6.1; only two new stable
  error codes (`PARSE_EMPTY_INPUT`, `PARSE_NOT_SVG`) are added symmetrically to the TS source and
  Rust mirror, and are covered by the existing parity test.
- Consumers that need a coarse tag classification call `node.node_kind()`; consumers that need the
  original tag (cleanup/security) read `node.kind`.
- A future story may promote `NodeKind` to a first-class contract field only via an explicit,
  bidirectional fixture migration — never by silently changing the `kind` field's type.
```
