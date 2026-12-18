import { describe, expect, it } from "vitest";

import {
  MockRenderer,
  RendererDisposedError,
  createRenderer,
  createViewport,
  isRendererKind,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "@stackits/renderer";
import type { HitResult, Viewport } from "@stackits/renderer";
import type { Document, NodeId, NodePatch, RectNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

const MOCK_NODE_ID = "node_mock_1" as NodeId;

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
    id: "doc_mock",
    name: "Mock fixture",
    canvas: { width: 50, height: 50, background: null },
    layers: [
      {
        id: "layer_mock",
        name: "Layer 1",
        visible: true,
        locked: false,
        transform: IDENTITY,
        childIds: [MOCK_NODE_ID],
      },
    ],
    nodes: { [MOCK_NODE_ID]: rect(MOCK_NODE_ID) },
    components: {},
    assets: {},
  };
}

const VIEWPORT: Viewport = createViewport(800, 600);

describe("MockRenderer lifecycle", () => {
  it("is unmounted before mount and mounted after", () => {
    const renderer = new MockRenderer();
    expect(renderer.isMounted()).toBe(false);

    renderer.mount("host");

    expect(renderer.isMounted()).toBe(true);
    renderer.unmount();
    expect(renderer.isMounted()).toBe(false);
  });

  it("records mount and unmount with their arguments", () => {
    const renderer = new MockRenderer();

    renderer.mount("canvas-host");
    renderer.unmount();

    expect(renderer.recordedCalls()).toEqual([
      { method: "mount", hostElementId: "canvas-host" },
      { method: "unmount" },
    ]);
  });

  it("rejects an empty host element id", () => {
    const renderer = new MockRenderer();

    expect(() => renderer.mount("")).toThrowError(RangeError);
    expect(renderer.countOf("mount")).toBe(0);
  });

  it("does not require mount before recording drawing calls", () => {
    // Deliberate divergence from DefaultRenderer, which throws: the mock's job is to let a UI test
    // assert on intent, including the intent to draw before mounting. That ordering bug belongs to
    // the façade's test, not to every test that uses the mock.
    const renderer = new MockRenderer();

    expect(() => renderer.render(document())).not.toThrow();
    expect(renderer.countOf("render")).toBe(1);
  });
});

describe("MockRenderer dispose", () => {
  it("is idempotent", () => {
    const renderer = new MockRenderer();

    renderer.dispose();
    renderer.dispose();
    renderer.dispose();

    expect(renderer.countOf("dispose")).toBe(1);
    expect(renderer.isDisposed()).toBe(true);
  });

  it.each([
    ["mount", (r: MockRenderer) => r.mount("host")],
    ["unmount", (r: MockRenderer) => r.unmount()],
    ["isMounted", (r: MockRenderer) => r.isMounted()],
    ["setViewport", (r: MockRenderer) => r.setViewport(VIEWPORT)],
    ["getViewport", (r: MockRenderer) => r.getViewport()],
    ["redraw", (r: MockRenderer) => r.redraw()],
    ["render", (r: MockRenderer) => r.render(document())],
    ["updateNodes", (r: MockRenderer) => r.updateNodes([])],
    ["hitTest", (r: MockRenderer) => r.hitTest(document(), { x: 0, y: 0 })],
    ["screenToDocument", (r: MockRenderer) => r.screenToDocument({ x: 0, y: 0 })],
    ["documentToScreen", (r: MockRenderer) => r.documentToScreen({ x: 0, y: 0 })],
  ])("throws on %s after dispose", (_name, call) => {
    const renderer = new MockRenderer();
    renderer.dispose();

    expect(() => call(renderer)).toThrowError(RendererDisposedError);
  });

  it("throws on toRaster and export after dispose", async () => {
    const renderer = new MockRenderer();
    renderer.dispose();

    await expect(renderer.toRaster()).rejects.toBeInstanceOf(RendererDisposedError);
    await expect(
      renderer.export({
        format: "png",
        pixelRatio: 1,
        quality: 1,
        background: null,
      }),
    ).rejects.toBeInstanceOf(RendererDisposedError);
  });
});

describe("MockRenderer recording", () => {
  it("records render with the document id, the effective viewport and null options", () => {
    const renderer = new MockRenderer();

    renderer.render(document());

    expect(renderer.callsOf("render")).toEqual([
      { method: "render", documentId: "doc_mock", viewport: VIEWPORT, options: null },
    ]);
  });

  it("records options when given and adopts the passed viewport", () => {
    const renderer = new MockRenderer();
    const zoomed = { ...VIEWPORT, zoom: 3 };

    renderer.render(document(), zoomed, { showSelection: true });

    const [call] = renderer.callsOf("render");
    expect(call?.viewport).toEqual(zoomed);
    expect(call?.options).toEqual({ showSelection: true });
  });

  it("records patches without interpreting them", () => {
    const renderer = new MockRenderer();
    const patches: readonly NodePatch[] = [{ nodeId: "node_mock_1" as NodeId, visible: false }];

    renderer.updateNodes(patches);

    expect(renderer.callsOf("updateNodes")[0]?.patches).toEqual(patches);
  });

  it("records redraw as a distinct call from render", () => {
    const renderer = new MockRenderer();

    renderer.render(document());
    renderer.redraw();

    expect(renderer.countOf("render")).toBe(1);
    expect(renderer.countOf("redraw")).toBe(1);
  });

  it("clears history without touching lifecycle state", () => {
    const renderer = new MockRenderer();
    renderer.mount("host");
    renderer.render(document());

    renderer.clearCalls();

    expect(renderer.recordedCalls()).toEqual([]);
    expect(renderer.isMounted()).toBe(true);
  });
});

describe("MockRenderer viewport", () => {
  it("returns the viewport set through setViewport", () => {
    const renderer = new MockRenderer();
    const next: Viewport = {
      width: 1024,
      height: 768,
      zoom: 2.5,
      origin: { x: -10, y: 20 },
      devicePixelRatio: 2,
    };

    renderer.setViewport(next);

    expect(renderer.getViewport()).toEqual(next);
    expect(renderer.callsOf("setViewport")[0]?.viewport).toEqual(next);
  });

  it("defaults to a 1:1 800×600 view", () => {
    expect(new MockRenderer().getViewport()).toEqual(createViewport(800, 600));
  });

  it("honours a viewport passed to the constructor", () => {
    const given = createViewport(320, 240);

    expect(new MockRenderer({ viewport: given }).getViewport()).toBe(given);
  });

  it("rejects a zero zoom instead of storing it", () => {
    // A mock that accepted `zoom: 0` would let a real division-by-zero reach production, because
    // the UI tests that use this mock are the only place anyone would notice.
    const renderer = new MockRenderer();

    expect(() => renderer.setViewport({ ...VIEWPORT, zoom: 0 })).toThrowError(/zoom/);
    expect(renderer.getViewport()).toEqual(VIEWPORT);
  });

  it("rejects a NaN origin", () => {
    const renderer = new MockRenderer();

    expect(() =>
      renderer.setViewport({ ...VIEWPORT, origin: { x: Number.NaN, y: 0 } }),
    ).toThrowError(/origin\.x/);
  });
});

describe("MockRenderer hit testing", () => {
  const HIT: HitResult = { nodeId: "node_mock_1" as NodeId, layerId: "layer_mock", distance: 0 };

  it("returns [] when nothing is under the point", () => {
    const renderer = new MockRenderer();

    expect(renderer.hitTest(document(), { x: 10, y: 10 })).toEqual([]);
  });

  it("returns the preset hits for a document point", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 10, y: 20 }), [HIT]]]),
    });

    expect(renderer.hitTest(document(), { x: 10, y: 20 })).toEqual([HIT]);
  });

  it("returns a copy so a caller cannot corrupt the preset", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 0, y: 0 }), [HIT]]]),
    });

    const first = renderer.hitTest(document(), { x: 0, y: 0 });
    first.length = 0;

    expect(renderer.hitTest(document(), { x: 0, y: 0 })).toHaveLength(1);
  });

  it("records the matched count and the default tolerance", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 1, y: 2 }), [HIT]]]),
    });

    renderer.hitTest(document(), { x: 1, y: 2 });

    expect(renderer.callsOf("hitTest")[0]).toEqual({
      method: "hitTest",
      point: { x: 1, y: 2 },
      tolerance: 4,
      matched: 1,
    });
  });

  it("passes tolerance through untouched", () => {
    const renderer = new MockRenderer();

    renderer.hitTest(document(), { x: 0, y: 0 }, 12.5);

    expect(renderer.callsOf("hitTest")[0]?.tolerance).toBe(12.5);
  });

  it("misses when given a screen point under a non-identity viewport", () => {
    // The documented contract is "hitTest takes document coordinates". This test encodes what a
    // mistake looks like: with zoom 2 and origin (100,100), the screen point (200,200) is the
    // document point (200,200) only by coincidence, and a preset keyed on the document point is
    // what the caller must supply.
    const renderer = new MockRenderer({
      viewport: {
        width: 800,
        height: 600,
        zoom: 2,
        origin: { x: 100, y: 100 },
        devicePixelRatio: 1,
      },
      hits: new Map([[MockRenderer.hitKey({ x: 200, y: 200 }), [HIT]]]),
    });

    expect(renderer.hitTest(document(), { x: 200, y: 200 })).toEqual([HIT]);
    expect(renderer.hitTest(document(), { x: 50, y: 50 })).toEqual([]);
  });
});

describe("MockRenderer coordinate conversion", () => {
  it("applies zoom and origin in both directions", () => {
    const renderer = new MockRenderer({
      viewport: { width: 100, height: 100, zoom: 2, origin: { x: 5, y: 5 }, devicePixelRatio: 1 },
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
    expect(renderer.screenToDocument({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("round-trips a point", () => {
    const viewport: Viewport = {
      width: 640,
      height: 480,
      zoom: 1.75,
      origin: { x: -32, y: 12.5 },
      devicePixelRatio: 2,
    };
    const renderer = new MockRenderer({ viewport });

    const roundTripped = renderer.screenToDocument(
      renderer.documentToScreen({ x: 123.5, y: 67.25 }),
    );

    expect(roundTripped.x).toBeCloseTo(123.5, 10);
    expect(roundTripped.y).toBeCloseTo(67.25, 10);
  });

  it("does not scale by devicePixelRatio", () => {
    // CSS pixels on both sides: a backend that allocated a 2× buffer must not turn screen points
    // into device pixels here, or every pointer lands at half the intended coordinate.
    const renderer = new MockRenderer({
      viewport: { width: 100, height: 100, zoom: 1, origin: { x: 0, y: 0 }, devicePixelRatio: 2 },
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("records each conversion call", () => {
    const renderer = new MockRenderer();

    renderer.documentToScreen({ x: 1, y: 2 });
    renderer.screenToDocument({ x: 3, y: 4 });

    expect(renderer.callsOf("documentToScreen")[0]).toEqual({
      method: "documentToScreen",
      point: { x: 1, y: 2 },
    });
    expect(renderer.callsOf("screenToDocument")[0]).toEqual({
      method: "screenToDocument",
      point: { x: 3, y: 4 },
    });
  });
});

describe("MockRenderer raster and export", () => {
  it("returns empty bytes from toRaster and fills defaults from the viewport", async () => {
    const renderer = new MockRenderer({ viewport: { ...VIEWPORT, devicePixelRatio: 2 } });

    const bytes = await renderer.toRaster();

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes).toHaveLength(0);
    expect(renderer.callsOf("toRaster")[0]?.options).toEqual({
      mimeType: "image/png",
      quality: 1,
      pixelRatio: 2,
    });
  });

  it("passes explicit raster options through", async () => {
    const renderer = new MockRenderer();

    await renderer.toRaster({ mimeType: "image/jpeg", quality: 0.8, pixelRatio: 3 });

    expect(renderer.callsOf("toRaster")[0]?.options).toEqual({
      mimeType: "image/jpeg",
      quality: 0.8,
      pixelRatio: 3,
    });
  });

  it("returns empty bytes from export and records the request verbatim", async () => {
    const renderer = new MockRenderer();
    const options = {
      format: "svg" as const,
      pixelRatio: 1,
      quality: 1,
      background: null,
    };

    const bytes = await renderer.export(options);

    expect(bytes).toHaveLength(0);
    expect(renderer.callsOf("export")[0]?.options).toEqual(options);
  });

  it("reports capabilities that match what it actually does", () => {
    const { capabilities } = new MockRenderer();

    expect(capabilities.supportsRasterExport).toBe(false);
    expect(capabilities.offMainThread).toBe(false);
  });

  it("accepts capability overrides so a test can exercise a capable backend path", () => {
    const renderer = new MockRenderer({
      capabilities: {
        supportsText: true,
        supportsImages: true,
        supportsGradients: true,
        supportsRasterExport: true,
        offMainThread: true,
      },
    });

    expect(renderer.capabilities.supportsRasterExport).toBe(true);
  });
});

describe("createRenderer factory", () => {
  it("returns a MockRenderer for kind mock", () => {
    const renderer = createRenderer("mock");

    expect(renderer).toBeInstanceOf(MockRenderer);
  });

  it("honours width/height shorthand", () => {
    expect(createRenderer("mock", { width: 1024, height: 768 }).getViewport()).toEqual(
      createViewport(1024, 768),
    );
  });

  it("prefers an explicit viewport over the shorthand", () => {
    const viewport = createViewport(10, 20);

    expect(createRenderer("mock", { viewport, width: 99, height: 99 }).getViewport()).toBe(
      viewport,
    );
  });

  it("throws UnknownRendererKindError for an unknown kind", () => {
    // The value is typed as `string & {}` so this call site needs no cast, which is the point: the
    // factory is the runtime gate for values that arrive from settings or a query string.
    expect(() => createRenderer("webgl2")).toThrowError(/unknown renderer kind "webgl2"/);
  });

  it("constructs a Konva-backed façade for kind konva (S0-5.2)", () => {
    const renderer = createRenderer("konva");

    expect(renderer.capabilities.supportsText).toBe(true);
    expect(renderer.capabilities.supportsRasterExport).toBe(true);
    expect(renderer.isMounted()).toBe(false);
  });

  it("names the known kinds in the unknown-kind error", () => {
    expect(() => createRenderer("canvas2d")).toThrowError(/konva, mock/);
  });

  it("rejects the empty string", () => {
    expect(() => createRenderer("")).toThrowError(/unknown renderer kind ""/);
  });
});

describe("isRendererKind", () => {
  it.each(["mock", "konva"])("accepts %s", (kind) => {
    expect(isRendererKind(kind)).toBe(true);
  });

  it.each(["", "Konva", "webgl", 42, null, undefined, {}])("rejects %s", (value) => {
    expect(isRendererKind(value)).toBe(false);
  });

  it("is case-sensitive, because the factory is", () => {
    // `"Konva"` is a typo, not an alias; accepting it would hide the typo the error exists to show.
    expect(isRendererKind("MOCK")).toBe(false);
  });
});

describe("viewport geometry helpers", () => {
  it("agrees with the façade's conversion", () => {
    const viewport: Viewport = {
      width: 100,
      height: 100,
      zoom: 4,
      origin: { x: 2, y: 3 },
      devicePixelRatio: 1,
    };

    expect(documentToScreenPoint({ x: 10, y: 10 }, viewport)).toEqual({ x: 32, y: 28 });
    expect(screenToDocumentPoint({ x: 32, y: 28 }, viewport)).toEqual({ x: 10, y: 10 });
  });
});
