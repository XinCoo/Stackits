import { describe, expect, it } from "vitest";

import { probeHost } from "@stackits/desktop";

describe("probeHost", () => {
  it("reports a browser/CI environment when the Tauri globals are absent", () => {
    const probe = probeHost({});
    expect(probe.isDesktop).toBe(false);
    expect(probe.appVersion).toBeNull();
    expect(probe.reason).toBe("Tauri internals are not injected");
  });

  it("detects injected Tauri internals", () => {
    const probe = probeHost({ __TAURI_INTERNALS__: { invoke: () => undefined } });
    expect(probe.isDesktop).toBe(true);
    expect(probe.reason).toBeNull();
  });

  it("treats a non-object internals global as not injected", () => {
    const probe = probeHost({ __TAURI_INTERNALS__: "nope" });
    expect(probe.isDesktop).toBe(false);
    expect(probe.reason).toBe("Tauri internals have an unexpected type");
  });

  it("treats a null internals global as not injected", () => {
    expect(probeHost({ __TAURI_INTERNALS__: null }).isDesktop).toBe(false);
  });

  it("never throws on hostile scopes", () => {
    expect(() => probeHost({})).not.toThrow();
    expect(() => probeHost({ __TAURI_INTERNALS__: Symbol("s") })).not.toThrow();
  });

  it("falls back to the ambient scope when none is supplied", () => {
    // In Vitest's node environment there is no Tauri host, so this must be a clean negative.
    const probe = probeHost();
    expect(typeof probe.isDesktop).toBe("boolean");
    expect(probe.isDesktop).toBe(false);
  });
});
