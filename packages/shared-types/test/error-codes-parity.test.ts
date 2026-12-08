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
