import { describe, expect, it } from "vitest";

import { PAGE_PRESETS, createDocument } from "@stackits/services";
import { createEmptyDocument } from "@stackits/core";
import type { Canvas } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

describe("createDocument", () => {
  it("creates a single-column document by default", () => {
    const doc = createDocument({ name: "Figure 1" });

    expect(doc.name).toBe("Figure 1");
    expect(doc.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(doc.canvas).toEqual(PAGE_PRESETS["single-column"]);
    expect(doc.layers).toHaveLength(1);
    expect(doc.assets).toEqual({});
    expect(doc.provenance).toBeUndefined();
  });

  it("stamps a document id with the doc prefix", () => {
    const doc = createDocument({ name: "Figure 2" });
    expect(doc.id.startsWith("doc_")).toBe(true);
  });

  it("gives the default layer an identity transform and full visibility", () => {
    const doc = createDocument({ name: "Figure 3" });
    const layer = doc.layers[0];

    expect(layer?.name).toBe("Layer 1");
    expect(layer?.visible).toBe(true);
    expect(layer?.locked).toBe(false);
    expect(layer?.transform).toEqual(IDENTITY);
    expect(layer?.childIds).toEqual([]);
    expect(layer?.id.startsWith("layer_")).toBe(true);
  });

  it("starts with an empty node table", () => {
    const doc = createDocument({ name: "Figure 4" });
    expect(doc.nodes).toEqual({});
  });

  it("delegates the skeleton to core.createEmptyDocument", () => {
    // AC4: this service must not build `layers` / `nodes` / `schemaVersion` itself, or a schema
    // change leaves a second skeleton behind. Asserting the *shape* is all a black-box test can do,
    // so the proof is behavioural: the two entry points must agree on every structural field while
    // differing only in what the service layer owns (name and page geometry).
    const canvas: Canvas = { width: 300, height: 200, background: "#ffffff" };
    const fromService = createDocument({ name: "Same", canvas });
    const fromCore = createEmptyDocument(canvas, { name: "Same" });

    expect(fromService.schemaVersion).toBe(fromCore.schemaVersion);
    expect(Object.keys(fromService)).toEqual(Object.keys(fromCore));
    expect(fromService.layers[0]?.name).toBe(fromCore.layers[0]?.name);
    expect(fromService.layers[0]?.childIds).toEqual(fromCore.layers[0]?.childIds);
    expect(fromService.nodes).toEqual(fromCore.nodes);
    expect(fromService.components).toEqual(fromCore.components);
    expect(fromService.assets).toEqual(fromCore.assets);
  });

  it("returns the supplied canvas unchanged, optional unit included", () => {
    // Callers compare the canvas they passed in; re-stamping `unit` here would break that silently.
    const doc = createDocument({ name: "Units" });
    expect(doc.canvas).toEqual(PAGE_PRESETS["single-column"]);
    expect(doc.canvas.unit).toBeUndefined();
  });

  it("applies every built-in page preset", () => {
    for (const preset of ["single-column", "1.5-column", "double-column"] as const) {
      const doc = createDocument({ name: preset, preset });
      expect(doc.canvas).toEqual(PAGE_PRESETS[preset]);
    }
  });

  it("sizes presets for the target journal columns", () => {
    expect(PAGE_PRESETS["single-column"].width).toBeLessThan(PAGE_PRESETS["1.5-column"].width);
    expect(PAGE_PRESETS["1.5-column"].width).toBeLessThan(PAGE_PRESETS["double-column"].width);
  });

  it("accepts an explicit canvas", () => {
    const canvas: Canvas = { width: 300, height: 200, background: null };
    const doc = createDocument({ name: "Custom", canvas });
    expect(doc.canvas).toEqual(canvas);
  });

  it("requires a canvas for the custom preset", () => {
    expect(() => createDocument({ name: "Custom", preset: "custom" })).toThrowError(
      /custom page preset requires an explicit canvas/,
    );
  });

  it("accepts the custom preset when a canvas is supplied", () => {
    const canvas: Canvas = { width: 123, height: 456, background: "#000000" };
    const doc = createDocument({ name: "Custom", preset: "custom", canvas });
    expect(doc.canvas).toEqual(canvas);
  });

  it("rejects non-positive or non-finite canvas dimensions", () => {
    const invalid: readonly number[] = [0, -1, Number.NaN, Number.POSITIVE_INFINITY];

    for (const dimension of invalid) {
      expect(() =>
        createDocument({
          name: "Bad",
          canvas: { width: dimension, height: 100, background: null },
        }),
      ).toThrowError(/canvas\.width/);

      expect(() =>
        createDocument({
          name: "Bad",
          canvas: { width: 100, height: dimension, background: null },
        }),
      ).toThrowError(/canvas\.height/);
    }
  });

  it("issues a fresh document and layer id on every call", () => {
    const first = createDocument({ name: "A" });
    const second = createDocument({ name: "B" });

    expect(first.id).not.toBe(second.id);
    expect(first.layers[0]?.id).not.toBe(second.layers[0]?.id);
  });
});
