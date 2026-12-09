/**
 * Storage policy tests (S0-3.1).
 *
 * These pin the distinction the shell's status bar depends on: a key that was never written is a
 * first launch, not damage. Reporting the two the same way made a brand-new install announce
 * "storage degraded" before the user had done anything, which is how a warning becomes furniture.
 *
 * Every failure mode the module claims to survive gets a case here: absent storage, a storage that
 * throws on read, a storage that throws on write, unparseable text, and a validator rejection that is
 * distinct from a value the validator legitimately maps to `null`.
 */

import { describe, expect, it } from "vitest";

import {
  encodeValue,
  probeStorage,
  readStored,
  removeStored,
  STORAGE_KEYS,
  writeStored,
  type StorageLike,
} from "../src/storage.js";

/** An in-memory `Storage` with optional injected faults. */
interface FakeStorage extends StorageLike {
  readonly entries: Map<string, string>;
  /** When set, every `getItem` throws this. */
  readError: Error | null;
  /** When set, every `setItem` throws this. */
  writeError: Error | null;
  /** Keys removed, in order, so a test can assert the probe cleans up after itself. */
  readonly removals: string[];
}

/**
 * Build a fake storage.
 *
 * @param initial - Entries to preload.
 * @returns The storage, with both fault switches off.
 */
function createFakeStorage(initial: Record<string, string> = {}): FakeStorage {
  const entries = new Map(Object.entries(initial));
  const removals: string[] = [];

  const storage: FakeStorage = {
    entries,
    readError: null,
    writeError: null,
    removals,
    getItem: (key: string): string | null => {
      if (storage.readError !== null) throw storage.readError;
      return entries.get(key) ?? null;
    },
    setItem: (key: string, value: string): void => {
      if (storage.writeError !== null) throw storage.writeError;
      entries.set(key, value);
    },
    removeItem: (key: string): void => {
      removals.push(key);
      entries.delete(key);
    },
  };

  return storage;
}

/** Validator used by most cases: accept a string, reject everything else. */
function asString(raw: unknown): string | null {
  return typeof raw === "string" ? raw : null;
}

describe("STORAGE_KEYS", () => {
  it("prefixes every key so the webview namespace stays ours", () => {
    for (const key of Object.values(STORAGE_KEYS)) {
      expect(key.startsWith("stackits.")).toBe(true);
    }
  });

  it("spells keys in lower-case with no capitals that could drift (防错自检 A)", () => {
    for (const key of Object.values(STORAGE_KEYS)) {
      expect(key).toBe(key.toLowerCase());
      expect(key).not.toMatch(/[A-Z]/u);
    }
  });
});

describe("readStored", () => {
  it("reports a key that was never written as a plain default, not a degradation", () => {
    const storage = createFakeStorage();
    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(false);
  });

  it("reads a stored value back", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: '"dark"' });
    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("dark");
    expect(result.degraded).toBe(false);
  });

  it("degrades when storage is absent entirely", () => {
    const result = readStored(null, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("degrades when the read throws", () => {
    const storage = createFakeStorage();
    storage.readError = new Error("SecurityError");

    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("degrades on unparseable JSON instead of throwing", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "{not json" });

    expect(() => readStored(storage, STORAGE_KEYS.theme, asString, "system")).not.toThrow();
    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");
    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("leaves corrupt text in place so a later version can still read it", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "{not json" });
    readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(storage.entries.get(STORAGE_KEYS.theme)).toBe("{not json");
    expect(storage.removals).toEqual([]);
  });

  it("degrades when the validator rejects the parsed value", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "42" });

    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("accepts a stored null when the validator allows it (防错自检 C: value三态)", () => {
    // `null` is what the validator uses to mean "unusable", so a legitimately-null value must be
    // returned by a validator that cannot produce it — the point is that the *text* `"null"` parses
    // and reaches the validator rather than being treated as a missing key.
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "null" });
    const seen: unknown[] = [];
    const validator = (raw: unknown): string | null => {
      seen.push(raw);
      return "fallback-of-validator";
    };

    const result = readStored(storage, STORAGE_KEYS.theme, validator, "system");

    expect(seen).toEqual([null]);
    expect(result.value).toBe("fallback-of-validator");
    expect(result.degraded).toBe(false);
  });

  it("does not confuse an empty string with a missing value (防错自检 C)", () => {
    // `""` is not JSON, so it degrades; a missing key does not. Both answer with the fallback but the
    // `degraded` flag must differ, which is precisely the bug this file was written for.
    const missing = readStored(createFakeStorage(), STORAGE_KEYS.theme, asString, "system");
    const empty = readStored(
      createFakeStorage({ [STORAGE_KEYS.theme]: "" }),
      STORAGE_KEYS.theme,
      asString,
      "system",
    );

    expect(missing.value).toBe(empty.value);
    expect(missing.degraded).toBe(false);
    expect(empty.degraded).toBe(true);
  });
});

describe("writeStored", () => {
  it("writes and reads back through the same encoding", () => {
    const storage = createFakeStorage();

    expect(writeStored(storage, STORAGE_KEYS.layout, { left: 240, right: 300 })).toBe(true);

    const result = readStored<{ left: number; right: number }>(
      storage,
      STORAGE_KEYS.layout,
      (raw) => {
        if (typeof raw !== "object" || raw === null) return null;
        const candidate = raw as { left?: unknown; right?: unknown };
        return typeof candidate.left === "number" && typeof candidate.right === "number"
          ? { left: candidate.left, right: candidate.right }
          : null;
      },
      { left: 0, right: 0 },
    );

    expect(result.value).toEqual({ left: 240, right: 300 });
    expect(result.degraded).toBe(false);
  });

  it("swallows a write failure and reports it", () => {
    const storage = createFakeStorage();
    storage.writeError = new Error("QuotaExceededError");

    expect(writeStored(storage, STORAGE_KEYS.theme, "dark")).toBe(false);
    expect(storage.entries.size).toBe(0);
  });

  it("is a no-op without storage", () => {
    expect(writeStored(null, STORAGE_KEYS.theme, "dark")).toBe(false);
  });

  it("refuses a value that is not representable as JSON", () => {
    const storage = createFakeStorage();
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;

    const wrote = writeStored(storage, STORAGE_KEYS.layout, cyclic);

    expect(wrote).toBe(false);
    expect(storage.entries.size).toBe(0);
  });
});

describe("encodeValue", () => {
  it("returns null for undefined and for a function", () => {
    expect(encodeValue(undefined)).toBeNull();
    expect(encodeValue(() => 0)).toBeNull();
  });

  it("returns null rather than throwing on a cyclic structure", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    expect(encodeValue(cyclic)).toBeNull();
  });

  it("returns null rather than throwing on a BigInt", () => {
    expect(encodeValue(1n)).toBeNull();
  });

  it("encodes ordinary values", () => {
    expect(encodeValue({ a: 1 })).toBe('{"a":1}');
    expect(encodeValue("x")).toBe('"x"');
    expect(encodeValue(null)).toBe("null");
  });
});

describe("removeStored", () => {
  it("removes a key", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: '"dark"' });

    removeStored(storage, STORAGE_KEYS.theme);

    expect(storage.entries.has(STORAGE_KEYS.theme)).toBe(false);
  });

  it("swallows a failure and is a no-op without storage", () => {
    expect(() => removeStored(null, STORAGE_KEYS.theme)).not.toThrow();

    const storage = createFakeStorage();
    storage.removeItem = (): void => {
      throw new Error("denied");
    };
    expect(() => removeStored(storage, STORAGE_KEYS.theme)).not.toThrow();
  });
});

describe("probeStorage", () => {
  it("accepts an object with the three methods and leaves no probe entry behind", () => {
    const storage = createFakeStorage();

    expect(probeStorage(storage)).toBe(storage);
    expect(storage.entries.has(`${STORAGE_KEYS.layout}.probe`)).toBe(false);
  });

  it("rejects a non-object, a partial object, and null", () => {
    expect(probeStorage(undefined)).toBeNull();
    expect(probeStorage(null)).toBeNull();
    expect(probeStorage("localStorage")).toBeNull();
    expect(probeStorage({ getItem: () => null })).toBeNull();
  });

  it("rejects a storage that exposes the interface but refuses writes", () => {
    // The private-mode case: every method exists, `setItem` throws.
    const storage = createFakeStorage();
    storage.writeError = new Error("SecurityError");

    expect(probeStorage(storage)).toBeNull();
  });

  it("uses a throwaway key rather than a real one", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: '"dark"' });
    probeStorage(storage);

    expect(storage.entries.get(STORAGE_KEYS.theme)).toBe('"dark"');
  });
});
