/**
 * Cross-language parity for the import security policy (architecture rule 6).
 *
 * The forbidden-element and URL-attribute lists exist **twice on purpose**: the Rust parser must
 * refuse a hostile document before it ever reaches TypeScript, and the TypeScript policy must be
 * able to explain the refusal to the UI. Duplication is the right call (see
 * `docs/adr/0002-hybrid-language.md`), but duplicated security policy rots silently — someone adds
 * `<animate>` to one list and the other keeps letting it through.
 *
 * So this test reads the Rust source and asserts the two tables are identical. It is a source-level
 * check, not a behaviour-level one: it cannot prove the parser *uses* the lists, only that nobody
 * edited one side alone. That is precisely the failure mode being defended against.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { FORBIDDEN_ELEMENTS, URL_ATTRIBUTES } from "@stackits/services";

const PARSER_SOURCE_PATH = fileURLToPath(
  new URL("../../../crates/parser/src/lib.rs", import.meta.url),
);

const RUST_SOURCE = readFileSync(PARSER_SOURCE_PATH, "utf8");

/**
 * Extract the string literals inside the `matches!(...)` body of a Rust function.
 *
 * Deliberately narrow: it locates `pub fn <name>` then the first `matches!(` after it, and reads
 * the quoted literals up to the closing `)`. A regex over the whole file would happily match a
 * neighbouring function if the order ever changed.
 */
function rustMatchesList(functionName: string): string[] {
  const functionStart = RUST_SOURCE.indexOf(`fn ${functionName}`);
  expect(functionStart, `${functionName} must exist in crates/parser/src/lib.rs`).toBeGreaterThan(
    -1,
  );

  const matchesStart = RUST_SOURCE.indexOf("matches!(", functionStart);
  expect(matchesStart, `${functionName} must use matches!`).toBeGreaterThan(-1);

  const matchesEnd = RUST_SOURCE.indexOf(")", matchesStart);
  expect(matchesEnd).toBeGreaterThan(matchesStart);

  const body = RUST_SOURCE.slice(matchesStart, matchesEnd);
  const literals = body.match(/"([^"]*)"/g) ?? [];
  return literals.map((literal) => literal.slice(1, -1)).sort();
}

describe("import policy parity with crates/parser", () => {
  it("forbids exactly the same elements on both sides", () => {
    const rustElements = rustMatchesList("is_forbidden_element");
    const typescriptElements = Object.keys(FORBIDDEN_ELEMENTS).sort();

    expect(rustElements).toEqual(typescriptElements);
  });

  it("treats exactly the same attributes as URL references on both sides", () => {
    const rustAttributes = rustMatchesList("is_url_attribute");
    const typescriptAttributes = [...URL_ATTRIBUTES].sort();

    expect(rustAttributes).toEqual(typescriptAttributes);
  });

  it("compares lower-case local names on both sides", () => {
    // `localName` lower-cases before lookup, and the parser lower-cases when it builds a frame.
    // A camelCase key on either side is therefore unreachable — this asserts the TS half.
    for (const element of Object.keys(FORBIDDEN_ELEMENTS)) {
      expect(element).toBe(element.toLowerCase());
    }
    for (const attribute of URL_ATTRIBUTES) {
      expect(attribute).toBe(attribute.toLowerCase());
      expect(attribute).not.toContain(":");
    }
  });
});
