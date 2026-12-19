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

/// Request for the `parse_svg_file` host command. Mirror of `ParseSvgRequestSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseSvgRequest {
    /// Local path, already validated by `paths::validate_open_path`.
    pub path: String,
    /// Parse/policy options; absent means Rust defaults from `ParseOptions`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub options: Option<ParseOptions>,
}

/// Response from `parse_svg_file`. Mirror of `ParseSvgResponseSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseSvgResponse {
    /// Flattened, policy-filtered AST.
    pub ast: FlatAst,
    /// Parse timing and volume.
    pub stats: ParseStats,
}

/// One progress slice during model construction. Mirror of `ParseProgressSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseProgress {
    /// Nodes folded into the document so far.
    pub processed_nodes: u64,
    /// Total nodes in the flat AST.
    pub total_nodes: u64,
    /// Diagnostics accumulated so far.
    pub diagnostic_count: u64,
    /// True on the final slice.
    pub done: bool,
}
