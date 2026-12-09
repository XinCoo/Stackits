/**
 * Shortcut registry tests (S0-3.1).
 *
 * AC3 asks for three things: a duplicate binding in the same scope errors, scopes are isolated, and
 * `Mod` resolves to the right physical key per platform. The cases below cover those three plus the
 * combo grammar's edge branches, because a tokenizer that silently accepts `"Mod+"` is the kind of
 * defect that only shows up as "my shortcut does nothing" months later.
 */

import { describe, expect, it, vi } from "vitest";

import {
  GLOBAL_SCOPE,
  ShortcutConflictError,
  ShortcutRegistry,
  ShortcutSyntaxError,
  comboFromEvent,
  createShortcutRegistry,
  formatCombo,
  parseCombo,
} from "@stackits/core";

const noop = (): void => undefined;

describe("parseCombo", () => {
  it("parses modifiers in any order into the same value", () => {
    const first = parseCombo("Mod+Shift+S");
    const second = parseCombo("shift+mod+s");
    expect(first).toEqual({ key: "s", mod: true, alt: false, shift: true });
    expect(second).toEqual(first);
  });

  it("parses a bare key with no modifier", () => {
    expect(parseCombo("Escape")).toEqual({ key: "escape", mod: false, alt: false, shift: false });
  });

  it("parses the literal plus key written as Mod++", () => {
    expect(parseCombo("Mod++")).toEqual({ key: "+", mod: true, alt: false, shift: false });
  });

  it("normalizes key aliases and case", () => {
    expect(parseCombo("Mod+Esc").key).toBe("escape");
    expect(parseCombo("Mod+ENTER").key).toBe("enter");
    expect(parseCombo("Mod+ArrowUp").key).toBe("arrowup");
  });

  it.each([
    ["", "empty"],
    ["Mod+", "missing key"],
    ["Hyper+S", "unknown modifier"],
    ["Mod+Mod+S", "duplicate modifier"],
    ["Alt+Alt+S", "duplicate modifier"],
    ["Shift+Shift+S", "duplicate modifier"],
    ["Mod+++", "empty modifier segment"],
  ])("rejects %s", (combo) => {
    expect(() => parseCombo(combo)).toThrow(ShortcutSyntaxError);
  });
});

describe("formatCombo", () => {
  it("emits a canonical order regardless of input order", () => {
    expect(formatCombo(parseCombo("shift+mod+s"))).toBe("Mod+Shift+S");
  });

  it("round-trips through parseCombo", () => {
    for (const combo of ["Mod+S", "Mod+Shift+Z", "Mod++", "Escape", "Alt+ArrowLeft"]) {
      expect(formatCombo(parseCombo(combo))).toBe(combo);
    }
  });
});

describe("comboFromEvent", () => {
  it("maps Mod to Ctrl on windows", () => {
    expect(comboFromEvent({ key: "s", ctrlKey: true }, "windows")).toBe("Mod+S");
    expect(comboFromEvent({ key: "s", metaKey: true }, "windows")).toBe("S");
  });

  it("maps Mod to Meta on macos", () => {
    expect(comboFromEvent({ key: "s", metaKey: true }, "macos")).toBe("Mod+S");
    expect(comboFromEvent({ key: "s", ctrlKey: true }, "macos")).toBe("S");
  });

  it("includes alt and shift when held", () => {
    expect(comboFromEvent({ key: "S", ctrlKey: true, shiftKey: true, altKey: true })).toBe(
      "Mod+Alt+Shift+S",
    );
  });

  it("reports the plus key rather than an empty combo", () => {
    expect(comboFromEvent({ key: "+", ctrlKey: true })).toBe("Mod++");
  });

  it("collapses the space bar to a named key", () => {
    expect(comboFromEvent({ key: " " })).toBe("Space");
  });

  it("returns Unidentified when the browser reports no key", () => {
    expect(comboFromEvent({ key: "Unidentified", ctrlKey: true })).toBe("Unidentified");
    expect(comboFromEvent({ key: "" })).toBe("Unidentified");
  });
});

describe("ShortcutRegistry", () => {
  it("refuses a duplicate combo in the same scope", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+S", noop);

    expect(() => registry.register(GLOBAL_SCOPE, "Mod+S", noop)).toThrow(ShortcutConflictError);
    // The error names the offending pair so a red build explains itself.
    try {
      registry.register(GLOBAL_SCOPE, "mod+s", noop);
    } catch (error) {
      expect(error).toBeInstanceOf(ShortcutConflictError);
      const conflict = error as ShortcutConflictError;
      expect(conflict.scope).toBe(GLOBAL_SCOPE);
      expect(conflict.combo).toBe("Mod+S");
    }
  });

  it("treats differently spelled but equal combos as the same binding", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+Shift+S", noop);
    expect(() => registry.register(GLOBAL_SCOPE, "shift\+mod+s", noop)).toThrow(
      ShortcutConflictError,
    );
  });

  it("allows the same combo in two scopes", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+Z", noop);
    expect(() => registry.register("canvas", "Mod+Z", noop)).not.toThrow();
    expect(registry.registrations()).toHaveLength(2);
  });

  it("prefers the requested scope over the global fallback", () => {
    const registry = createShortcutRegistry();
    const global = vi.fn();
    const canvas = vi.fn();
    registry.register(GLOBAL_SCOPE, "Mod+Z", global);
    registry.register("canvas", "Mod+Z", canvas);

    expect(registry.resolve("canvas", { key: "z", ctrlKey: true })?.handler).toBe(canvas);
    expect(registry.resolve("dialog", { key: "z", ctrlKey: true })?.handler).toBe(global);
    expect(registry.resolve("canvas", { key: "z" })).toBeNull();
  });

  it("detects a conflict without registering one", () => {
    const registry = createShortcutRegistry();
    expect(registry.detectConflict(GLOBAL_SCOPE, "Mod+O")).toBeNull();
    registry.register(GLOBAL_SCOPE, "Mod+O", noop);
    const conflict = registry.detectConflict(GLOBAL_SCOPE, "mod+o");
    expect(conflict?.combo).toBe("Mod+O");
    expect(conflict?.scope).toBe(GLOBAL_SCOPE);
  });

  it("removes a binding through its handle, idempotently", () => {
    const registry = createShortcutRegistry();
    const handle = registry.register(GLOBAL_SCOPE, "Mod+O", noop);

    handle.dispose();
    handle.dispose();
    expect(registry.registrations()).toHaveLength(0);
    expect(registry.resolve(GLOBAL_SCOPE, { key: "o", ctrlKey: true })).toBeNull();
  });

  it("does not let a stale handle delete its replacement", () => {
    const registry = createShortcutRegistry();
    const stale = registry.register(GLOBAL_SCOPE, "Mod+O", noop);
    stale.dispose();
    const replacement = vi.fn();
    registry.register(GLOBAL_SCOPE, "Mod+O", replacement);

    stale.dispose();
    expect(registry.resolve(GLOBAL_SCOPE, { key: "o", ctrlKey: true })?.handler).toBe(replacement);
  });

  it("unregisters by scope and combo", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+S", noop);
    expect(registry.unregister(GLOBAL_SCOPE, "Mod+S")).toBe(true);
    expect(registry.unregister(GLOBAL_SCOPE, "Mod+S")).toBe(false);
  });

  it("clears every binding", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+S", noop);
    registry.register("canvas", "Mod+Z", noop);
    registry.clear();
    expect(registry.registrations()).toHaveLength(0);
  });

  it("resolves Mod against the requested platform", () => {
    const registry = new ShortcutRegistry();
    const handler = vi.fn();
    registry.register(GLOBAL_SCOPE, "Mod+Y", handler);

    expect(registry.resolve(GLOBAL_SCOPE, { key: "y", ctrlKey: true }, "windows")?.handler).toBe(
      handler,
    );
    expect(registry.resolve(GLOBAL_SCOPE, { key: "y", metaKey: true }, "windows")).toBeNull();
    expect(registry.resolve(GLOBAL_SCOPE, { key: "y", metaKey: true }, "macos")?.handler).toBe(
      handler,
    );
  });
});
