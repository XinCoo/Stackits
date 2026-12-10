import { describe, expect, it } from "vitest";

import { createEmptyDocument } from "@stackits/core";
import type { CanvasInfo } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

const CANVAS: CanvasInfo = { width: 180, height: 120, background: "#ffffff" };

describe("createEmptyDocument", () => {
  it("stamps the current schema version", () => {
    expect(createEmptyDocument(CANVAS).schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    // Pinned separately: if someone bumps DOCUMENT_SCHEMA_VERSION without an ADR, this line is where
    // the migration debate happens rather than silently in a fixture.
    expect(DOCUMENT_SCHEMA_VERSION).toBe(2);
  });

  it("creates exactly one visible, unlocked layer named Layer 1", () => {
    const doc = createEmptyDocument(CANVAS);

    expect(doc.layers).toHaveLength(1);
    const layer = doc.layers[0];
    expect(layer?.name).toBe("Layer 1");
    expect(layer?.visible).toBe(true);
    expect(layer?.locked).toBe(false);
    expect(layer?.transform).toEqual(IDENTITY);
    expect(layer?.childIds).toEqual([]);
  });

  it("starts with an empty node table rather than a missing one", () => {
    const doc = createEmptyDocument(CANVAS);

    // `{}` and `undefined` behave alike in a lookup but not in a JSON round-trip, and the writer
    // (S0-4.2) serialises `nodes` as an array — so an absent table would be a second code path.
    expect(doc.nodes).toEqual({});
    expect(doc.components).toEqual({});
    expect(doc.assets).toEqual({});
  });

  it("mints distinct document and layer ids on every call", () => {
    const first = createEmptyDocument(CANVAS);
    const second = createEmptyDocument(CANVAS);

    expect(first.id).not.toBe(second.id);
    expect(first.layers[0]?.id).not.toBe(second.layers[0]?.id);
    expect(first.id.startsWith("doc_")).toBe(true);
    expect(first.layers[0]?.id.startsWith("layer_")).toBe(true);
  });

  it("accepts a name and defaults to Untitled", () => {
    expect(createEmptyDocument(CANVAS).name).toBe("Untitled");
    expect(createEmptyDocument(CANVAS, { name: "Figure 2" }).name).toBe("Figure 2");
  });

  it("copies the canvas so later mutation of the argument cannot reach the document", () => {
    const canvas: CanvasInfo = { ...CANVAS };
    const doc = createEmptyDocument(canvas);
    canvas.width = 999;

    expect(doc.canvas.width).toBe(180);
    expect(doc.canvas).not.toBe(canvas);
  });

  it("keeps an absent unit absent instead of inventing one", () => {
    // 防错自检 C: a missing optional value must not be silently filled in. "Absent means the default
    // unit" is a documented rule of `CanvasInfo`; the writer stamps the concrete unit, not this
    // skeleton — filling it here would make `createDocument` return a canvas the caller never passed.
    expect(createEmptyDocument(CANVAS).canvas.unit).toBeUndefined();
    expect(createEmptyDocument({ ...CANVAS, unit: "mm" }).canvas.unit).toBe("mm");
  });

  it("rejects a non-positive or non-finite canvas size", () => {
    // 防错自检 C: zero, negative, NaN and Infinity are each a distinct way to be wrong, and all four
    // must fail loudly here rather than produce a document no renderer can lay out.
    const cases: readonly { readonly label: string; readonly canvas: CanvasInfo }[] = [
      { label: "zero width", canvas: { ...CANVAS, width: 0 } },
      { label: "negative width", canvas: { ...CANVAS, width: -10 } },
      { label: "NaN width", canvas: { ...CANVAS, width: Number.NaN } },
      { label: "Infinite height", canvas: { ...CANVAS, height: Number.POSITIVE_INFINITY } },
      { label: "negative height", canvas: { ...CANVAS, height: -1 } },
    ];

    for (const { label, canvas } of cases) {
      expect(() => createEmptyDocument(canvas), label).toThrowError(/canvas\.(width|height)/);
    }
  });

  it("rejects a blank name instead of storing whitespace", () => {
    expect(() => createEmptyDocument(CANVAS, { name: "" })).toThrowError(/blank/);
    expect(() => createEmptyDocument(CANVAS, { name: "   " })).toThrowError(/blank/);
  });
});
