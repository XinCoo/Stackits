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
/// A `FlatAst` contains two nodes with the same id.
pub const PARSE_DUPLICATE_ID: &str = "PARSE_DUPLICATE_ID";
/// A `FlatAst` node points at a parent that does not exist, or a parent chain forms a cycle.
pub const PARSE_INVALID_PARENT: &str = "PARSE_INVALID_PARENT";
/// A `FlatAst` node is missing a field the document model requires (e.g. a path's `d`).
pub const PARSE_MISSING_FIELD: &str = "PARSE_MISSING_FIELD";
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
