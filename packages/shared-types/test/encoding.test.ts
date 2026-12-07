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
