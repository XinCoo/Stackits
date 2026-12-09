/**
 * `localStorage` access with an explicit failure policy (S0-3.1).
 *
 * Every read here is a *parse of an untrusted input*: the value was written by a previous version of
 * the app, by a different build, or by hand. So each reader takes a validator and a fallback, and the
 * only thing it may do with bad data is return the fallback. That is AC6's "corrupt JSON degrades to
 * the default instead of throwing", applied once so no caller has to remember it.
 *
 * ## Why the storage object is injected
 *
 * `localStorage` does not exist in Node, throws on access when a webview has third-party storage
 * blocked, and throws *on write* when the quota is exhausted — three different failure modes at three
 * different call sites. Passing a {@link StorageLike} lets the tests exercise all three without a DOM,
 * and lets the shell degrade to in-memory state when the real storage is unavailable.
 *
 * ## Keys are lower-case, hyphen-separated, and prefixed
 *
 * The prefix keeps Stackits keys distinguishable in a webview shared with the devtools of whatever
 * else Tauri loads, and the shape is enforced by {@link STORAGE_KEYS} being the only place a key is
 * spelled. A key written as `stackits.theme` in one file and `Stackits.Theme` in another is invisible
 * to a type checker and produces "my theme does not persist" (防错自检 A, applied to storage keys).
 */

/** The subset of the DOM `Storage` interface this module uses. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Every persisted key, in one place. */
export const STORAGE_KEYS = {
  theme: "stackits.theme",
  layout: "stackits.layout",
} as const;

/** Outcome of a read: the value plus whether the stored value was unusable. */
export interface ReadResult<T> {
  readonly value: T;
  /**
   * `true` when a stored value existed but could not be used: storage was absent or refused the read,
   * the text was not JSON, or the validator rejected it.
   *
   * A missing key is *not* degradation -- see {@link readStored}.
   */
  readonly degraded: boolean;
}
/**
 * Serialize a value, returning `null` when the value cannot be represented.
 *
 * `JSON.stringify` returns `undefined` (not a string) for `undefined` and for a function, and it
 * throws on a BigInt or a cyclic structure. A caller that stored the result anyway would write the
 * string `"undefined"`, which then fails to parse on next launch — so the check lives here.
 *
 * @param value - Value to encode.
 * @returns The JSON text, or `null` when the value is not representable.
 */
export function encodeValue(value: unknown): string | null {
  try {
    const text: unknown = JSON.stringify(value);
    return typeof text === "string" ? text : null;
  } catch {
    // A structural failure (cycle, BigInt) is not a crash worth propagating: the caller's job is to
    // keep working with defaults, and a thrown error here would break the render, not the write.
    return null;
  }
}

/**
 * Read and validate one stored value.
 *
 * @param storage - Storage to read from; `null` degrades immediately.
 * @param key - Key to read.
 * @param validate - Validator turning `unknown` into `T`, or `null` when the value is unusable.
 * @param fallback - Value to use when the read fails.
 * @returns The validated value and whether a degradation happened.
 */
export function readStored<T>(
  storage: StorageLike | null,
  key: string,
  validate: (raw: unknown) => T | null,
  fallback: T,
): ReadResult<T> {
  if (storage === null) return { value: fallback, degraded: true };

  let text: string | null;
  try {
    text = storage.getItem(key);
  } catch {
    // Blocked storage, a hostile webview policy, or a quota/serialization error on read.
    return { value: fallback, degraded: true };
  }

  // A missing key is not a degradation: on a first launch neither preference has ever been written,
  // and reporting that as "storage degraded" teaches the user to ignore the warning before it means
  // anything. Degradation is reserved for a value that exists and could not be honoured.
  if (text === null) return { value: fallback, degraded: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Corrupt JSON is the AC6 case. The key is deliberately left in place: deleting it during a read
    // would make a read-modify-write pair destroy a user's value if a later version can parse it.
    return { value: fallback, degraded: true };
  }

  const value = validate(parsed);
  if (value === null) return { value: fallback, degraded: true };
  return { value, degraded: false };
}

/**
 * Write one value, ignoring a storage failure.
 *
 * Persistence is a convenience: a lost layout after a relaunch is not worth an error dialog, and a
 * thrown write inside a React effect would unmount the tree. The boolean exists so a test can assert
 * the failure was *swallowed* rather than never attempted.
 *
 * @param storage - Storage to write to; `null` is a no-op.
 * @param key - Key to write.
 * @param value - Value to encode and store.
 * @returns `true` when the value was written.
 */
export function writeStored(storage: StorageLike | null, key: string, value: unknown): boolean {
  if (storage === null) return false;
  const text = encodeValue(value);
  if (text === null) return false;
  try {
    storage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove one key, ignoring a storage failure.
 *
 * @param storage - Storage to modify; `null` is a no-op.
 * @param key - Key to remove.
 */
export function removeStored(storage: StorageLike | null, key: string): void {
  if (storage === null) return;
  try {
    storage.removeItem(key);
  } catch {
    // Nothing to recover from, and nothing the user could do about it.
  }
}

/**
 * Wrap a `Storage` in a {@link StorageLike}, or return `null` when it is unusable.
 *
 * Reading `localStorage` itself can throw (a webview with storage disabled raises a `SecurityError`
 * on the property access, not on the method), so the probe is a property access inside a `try`.
 *
 * @param candidate - `window.localStorage`, or whatever a caller has.
 * @returns The storage, or `null` when it is absent or refuses a probe write.
 */
export function probeStorage(candidate: unknown): StorageLike | null {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    typeof (candidate as Partial<StorageLike>).getItem !== "function" ||
    typeof (candidate as Partial<StorageLike>).setItem !== "function" ||
    typeof (candidate as Partial<StorageLike>).removeItem !== "function"
  ) {
    return null;
  }

  const storage = candidate as StorageLike;
  // A successful method lookup does not mean writes are allowed: private-mode webviews expose the
  // full interface and throw on `setItem`. Probing with the real key would overwrite the user's data,
  // so the probe uses a throwaway key and removes it again.
  const probeKey = `${STORAGE_KEYS.layout}.probe`;
  try {
    storage.setItem(probeKey, "1");
    storage.removeItem(probeKey);
    return storage;
  } catch {
    return null;
  }
}
