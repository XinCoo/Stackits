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
