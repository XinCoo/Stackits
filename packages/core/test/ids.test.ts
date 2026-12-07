import { describe, expect, it } from "vitest";

import { idPrefix, mintId, resetIdCounterForTests } from "@stackits/core";

describe("ids", () => {
  it("mints IDs with the requested prefix", () => {
    const id = mintId("node");
    expect(id.startsWith("node_")).toBe(true);
    expect(idPrefix(id)).toBe("node");
  });

  it("round-trips every prefix", () => {
    for (const prefix of ["doc", "layer", "node", "asset"] as const) {
      expect(idPrefix(mintId(prefix))).toBe(prefix);
    }
  });

  it("mints distinct IDs even within the same millisecond", () => {
    resetIdCounterForTests();
    const ids = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      ids.add(mintId("node"));
    }
    expect(ids.size).toBe(500);
  });

  it("keeps the random suffix wide enough to survive a counter reset", () => {
    resetIdCounterForTests();
    const first = mintId("node");
    resetIdCounterForTests();
    const second = mintId("node");
    expect(first).not.toBe(second);
  });

  it("reports null for strings that carry no known prefix", () => {
    expect(idPrefix("nonsense_123")).toBeNull();
    expect(idPrefix("")).toBeNull();
    expect(idPrefix("nodewithoutseparator")).toBeNull();
  });
});
