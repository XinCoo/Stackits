import { describe, expect, it } from "vitest";

import {
  DEFAULT_HIT_TOLERANCE,
  DefaultRenderer,
  createRendererForBackend,
  createViewport,
} from "@stackits/renderer";
import { HeadlessBackend } from "@stackits/renderer";
import type { Document, NodeId, RectNode } from "@stackits/shared-types";
import type { RendererBackend } from "@stackits/renderer";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 5,
    height: 5,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function document(): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_default",
    name: "Default renderer fixture",
    canvas: { width: 50, height: 50, background: null },
    layers: [
      {
        id: "layer_default",
        name: "Layer 1",
        visible: true,
        locked: false,
        transform: IDENTITY,
        childIds: ["node_default_1" as NodeId],
      },
    ],
    nodes: { ["node_default_1" as NodeId]: rect("node_default_1") },
    components: {},
    assets: {},
  };
}

describe("createViewport", () => {
  it("builds a 1:1 viewport with a top-left origin", () => {
    expect(createViewport(320, 240)).toEqual({
      width: 320,
      height: 240,
      zoom: 1,
      origin: { x: 0, y: 0 },
      devicePixelRatio: 1,
    });
  });
});

describe("DefaultRenderer", () => {
  it("exposes the backend's capabilities", () => {
    const backend = new HeadlessBackend();
    const renderer = new DefaultRenderer(backend, createViewport(100, 100));
    expect(renderer.capabilities).toBe(backend.capabilities);
  });

  it("is unmounted until mount is called", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(renderer.isMounted()).toBe(false);
    renderer.mount("host");
    expect(renderer.isMounted()).toBe(true);
    renderer.unmount();
    expect(renderer.isMounted()).toBe(false);
  });

  it("refuses every drawing operation before mount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(() => renderer.render(document())).toThrowError(/mount/i);
    expect(() => renderer.hitTest(document(), { x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.screenToDocument({ x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.documentToScreen({ x: 0, y: 0 })).toThrowError(/mount/i);
  });

  it("refuses to draw after unmount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.unmount();
    expect(() => renderer.render(document())).toThrowError(/mount/i);
  });

  it("forwards render to the backend", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    renderer.render(document());

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual(["node_default_1"]);
  });

  it("uses a 1:1 viewport by default", () => {
    const renderer = createRendererForBackend(new HeadlessBackend(), 1024, 768);
    expect(renderer.getViewport()).toEqual(createViewport(1024, 768));
  });

  it("stores an explicit viewport passed to render", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    const zoomed = { ...createViewport(10, 10), zoom: 4 };

    renderer.render(document(), zoomed);

    expect(renderer.getViewport()).toEqual(zoomed);
  });

  it("updates the viewport through setViewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    const next = { ...createViewport(10, 10), zoom: 2 };
    renderer.setViewport(next);
    expect(renderer.getViewport()).toEqual(next);
  });

  it("does nothing on redraw before anything has been rendered", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    expect(() => renderer.redraw()).not.toThrow();
    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("replays the last document on redraw", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(1);
  });

  it("uses the backend's incremental viewport and draw path when available", () => {
    const backend = new HeadlessBackend() as HeadlessBackend & RendererBackend;
    const seen: string[] = [];
    backend.applyViewport = (viewport) => {
      seen.push(`viewport:${String(viewport.zoom)}`);
    };
    backend.requestDraw = () => {
      seen.push("draw");
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());
    const rendersBefore = backend.recordedCalls().length;

    renderer.setViewport({ ...createViewport(10, 10), zoom: 2 });
    renderer.redraw();

    expect(seen).toEqual(["viewport:2", "draw"]);
    expect(backend.recordedCalls()).toHaveLength(rendersBefore);
  });

  it("forgets the last document on unmount", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());
    renderer.unmount();
    renderer.mount("host");

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("defaults hit tolerance to the documented constant", () => {
    const hitTolerance = { seen: -1 };
    const spyBackend = new HeadlessBackend();
    const original = spyBackend.hitTest.bind(spyBackend);
    spyBackend.hitTest = (_doc, _point, tolerance) => {
      hitTolerance.seen = tolerance;
      return original(_doc, _point, tolerance);
    };
    const renderer = createRendererForBackend(spyBackend);
    renderer.mount("host");

    renderer.hitTest(document(), { x: 1, y: 1 });
    expect(hitTolerance.seen).toBe(DEFAULT_HIT_TOLERANCE);

    renderer.hitTest(document(), { x: 1, y: 1 }, 12);
    expect(hitTolerance.seen).toBe(12);
  });

  it("converts coordinates using the current viewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.setViewport({
      width: 100,
      height: 100,
      zoom: 2,
      origin: { x: 5, y: 5 },
      devicePixelRatio: 1,
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
    expect(renderer.screenToDocument({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("fills raster default options from the viewport", async () => {
    const seen: { mimeType?: string; quality?: number; pixelRatio?: number } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      seen.quality = options.quality;
      seen.pixelRatio = options.pixelRatio;
      return Promise.resolve(new Uint8Array([1, 2, 3]));
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.setViewport({ ...createViewport(10, 10), devicePixelRatio: 2 });

    const bytes = await renderer.toRaster();

    expect(seen).toEqual({ mimeType: "image/png", quality: 1, pixelRatio: 2 });
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("passes explicit raster options through", async () => {
    const seen: { mimeType?: string } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      return Promise.resolve(new Uint8Array());
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    await renderer.toRaster({ mimeType: "image/jpeg", quality: 0.8 });

    expect(seen.mimeType).toBe("image/jpeg");
  });
});
