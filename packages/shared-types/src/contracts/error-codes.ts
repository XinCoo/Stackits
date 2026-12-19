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
  PARSE_DUPLICATE_ID: "PARSE_DUPLICATE_ID",
  PARSE_INVALID_PARENT: "PARSE_INVALID_PARENT",
  PARSE_MISSING_FIELD: "PARSE_MISSING_FIELD",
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
