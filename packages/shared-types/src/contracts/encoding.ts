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
