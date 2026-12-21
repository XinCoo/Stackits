/**
 * PixiJS backend behaviour (S1-1.1). No drawing library is exercised: Vitest aliases `pixi.js` to a
 * side-effect-free stub and every drawing edge is injected. What is asserted is the boundary:
 * flat transforms, shared scene selection, single-node patch, stable hit ids, and lifecycle.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  AsyncRendererKindError,
  RendererAlreadyMountedError,
  RendererCapabilityError,
  RendererHostNotFoundError,
  RendererNotMountedError,
  createRenderer,
  createRendererAsync,
  isRendererKind,
} from "@stackits/renderer";
import type { DocumentModel, Layer, NodeId, RectNode, SceneNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

import { PixiBackend } from "../src/pixi-backend.js";
import type {
  PixiApplicationLike,
  PixiBackendDependencies,
  PixiContainerLike,
  PixiDisplayLike,
  PixiGraphicsLike,
  PixiHost,
  PixiShapeAttributes,
} from "../src/pixi-backend.js";

let sequence = 0;
const nodes = new Map<NodeId, SceneNode>();

beforeEach(() => {
  sequence = 0;
  nodes.clear();
});

function makeRect(overrides: Partial<RectNode> = {}): RectNode {
  sequence += 1;
  const node: RectNode = {
    id: `pixi_node_${String(sequence)}` as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#ff0000",
    stroke: null,
    ...overrides,
  };
  nodes.set(node.id, node);
  return node;
}

function makeDocument(children: readonly SceneNode[]): DocumentModel {
  const layerId = "layer_pixi" as NodeId;
  for (const child of children) nodes.set(child.id, { ...child, parentId: layerId });
  const layer: Layer = {
    id: layerId,
    name: "Layer",
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: children.map((child) => child.id),
  };
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_pixi",
    name: "Pixi fixture",
    canvas: { width: 800, height: 600, background: null },
    layers: [layer],
    nodes: Object.fromEntries(nodes) as DocumentModel["nodes"],
    components: {},
    assets: {},
  };
}

interface ViewportFixture {
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly origin: { readonly x: number; readonly y: number };
  readonly devicePixelRatio: number;
}

const viewport: ViewportFixture = {
  width: 800,
  height: 600,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: 1,
};

class FakePoint {
  public x = 0;
  public y = 0;
  public set(x: number, y: number): void {
    this.x = x;
    this.y = y;
  }
}

class FakeDisplay implements PixiDisplayLike {
  public readonly position = new FakePoint();
  public readonly scale = new FakePoint();
  public readonly skew = new FakePoint();
  public rotation = 0;
  public alpha = 1;
  public visible = true;
  public label = "";
  public destroyed = false;

  public destroy(): void {
    this.destroyed = true;
  }
}

class FakeGraphics extends FakeDisplay implements PixiGraphicsLike {
  public readonly calls: string[] = [];
  public rect(): this {
    this.calls.push("rect");
    return this;
  }
  public circle(): this {
    this.calls.push("circle");
    return this;
  }
  public ellipse(): this {
    this.calls.push("ellipse");
    return this;
  }
  public moveTo(): this {
    this.calls.push("moveTo");
    return this;
  }
  public lineTo(): this {
    this.calls.push("lineTo");
    return this;
  }
  public fill(): this {
    this.calls.push("fill");
    return this;
  }
  public stroke(): this {
    this.calls.push("stroke");
    return this;
  }
  public clear(): this {
    this.calls.push("clear");
    return this;
  }
}

class FakeContainer extends FakeDisplay implements PixiContainerLike {
  public readonly children: PixiDisplayLike[] = [];
  public addChild(child: PixiDisplayLike): void {
    this.children.push(child);
  }
  public addChildAt(child: PixiDisplayLike, index: number): void {
    this.children.splice(index, 0, child);
  }
  public removeChildAt(index: number): PixiDisplayLike | undefined {
    return this.children.splice(index, 1)[0];
  }
  public removeChildren(): void {
    this.children.length = 0;
  }
}

interface Harness {
  readonly backend: PixiBackend;
  readonly app: PixiApplicationLike & { renderCount: number; destroyCount: number };
  readonly stage: FakeContainer;
  readonly host: PixiHost & { readonly appended: unknown[] };
  readonly created: PixiDisplayLike[];
  readonly scheduled: number;
}

async function harness(): Promise<Harness> {
  const stage = new FakeContainer();
  const app: PixiApplicationLike & { renderCount: number; destroyCount: number } = {
    stage,
    renderer: { type: 1 },
    canvas: { setAttribute: () => undefined },
    renderCount: 0,
    destroyCount: 0,
    async init(): Promise<void> {},
    render(): void {
      this.renderCount += 1;
    },
    destroy(): void {
      this.destroyCount += 1;
    },
  };
  const host = {
    appended: [] as unknown[],
    appendChild(child: unknown): void {
      host.appended.push(child);
    },
  };
  const created: PixiDisplayLike[] = [];
  const deps: PixiBackendDependencies = {
    resolveHost: (id) => (id === "host" ? host : null),
    createApplication: async () => app,
    createShape: (_node: SceneNode, attrs: PixiShapeAttributes) => {
      const shape = new FakeGraphics();
      // Mirrors the real backend: transform properties are assigned directly, no setAttrs helper.
      shape.position.set(attrs.x, attrs.y);
      shape.scale.set(attrs.scaleX, attrs.scaleY);
      shape.skew.set(attrs.skewX, 0);
      shape.rotation = attrs.rotation;
      shape.alpha = attrs.opacity;
      shape.visible = attrs.visible;
      shape.label = attrs.name;
      created.push(shape);
      return shape;
    },
    frameScheduler: (task) => task(),
  };
  const backend = await PixiBackend.withDependencies(deps);
  return { backend, app, stage, host, created, scheduled: 0 };
}

describe("Pixi backend lifecycle and boundary", () => {
  it("rejects work before mount and double mount", async () => {
    const { backend } = await harness();
    expect(() => backend.render(makeDocument([]), viewport)).toThrow(RendererNotMountedError);
    expect(() => backend.mount("missing")).toThrow(RendererHostNotFoundError);
    expect(() => backend.mount("")).toThrow(RendererHostNotFoundError);
    backend.mount("host");
    expect(() => backend.mount("host")).toThrow(RendererAlreadyMountedError);
  });

  it("flattens one world matrix into Pixi attributes in radians", async () => {
    const { backend, stage, app } = await harness();
    backend.mount("host");
    const node = makeRect({ transform: fromTranslation(40, 25) });
    backend.render(makeDocument([node]), viewport, { showSelection: false });
    expect(stage.children).toHaveLength(1);
    const shape = stage.children[0] as FakeGraphics;
    expect(shape.position.x).toBe(40);
    expect(shape.position.y).toBe(25);
    expect(shape.rotation).toBe(0);
    expect(app.renderCount).toBeGreaterThan(0);
  });

  it("uses the same viewport culling as Konva", async () => {
    const { backend, stage } = await harness();
    backend.mount("host");
    const inside = makeRect({ transform: fromTranslation(20, 20) });
    const outside = makeRect({ transform: fromTranslation(5000, 5000) });
    backend.render(makeDocument([inside, outside]), viewport, { showSelection: false });
    expect(stage.children).toHaveLength(1);
    expect((stage.children[0] as FakeGraphics).position.x).toBe(20);
  });

  it("patches one shape without rebuilding the scene", async () => {
    const { backend, stage, created } = await harness();
    backend.mount("host");
    const node = makeRect({ transform: fromTranslation(20, 20) });
    backend.render(makeDocument([node]), viewport, { showSelection: false });
    const before = created.length;
    backend.patch(makeDocument([node]), [{ nodeId: node.id, transform: fromTranslation(99, 20) }]);
    expect(created).toHaveLength(before);
    expect(stage.children).toHaveLength(1);
    expect((stage.children[0] as FakeGraphics).position.x).toBe(99);
  });

  it("maps hit results back to stable node ids", async () => {
    const { backend } = await harness();
    backend.mount("host");
    const node = makeRect({ transform: fromTranslation(20, 20) });
    const doc = makeDocument([node]);
    backend.render(doc, viewport, { showSelection: false });
    const hits = backend.hitTest(doc, { x: 22, y: 22 }, 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.nodeId).toBe(node.id);
    expect(backend.hitTest(doc, { x: 400, y: 400 }, 1)).toEqual([]);
  });

  it("fails loudly for out-of-spike export capabilities", async () => {
    const { backend } = await harness();
    backend.mount("host");
    expect(() => backend.toRaster({ mimeType: "image/png", quality: 1, pixelRatio: 1 })).toThrow(
      RendererCapabilityError,
    );
    expect(() =>
      backend.export({ format: "svg", pixelRatio: 1, quality: 1, background: null }),
    ).toThrow(RendererCapabilityError);
  });

  it("round-trips screen/document coordinates through the shared viewport math", async () => {
    const { backend } = await harness();
    const point = { x: 123, y: 45 };
    const zoomed = { ...viewport, zoom: 2, origin: { x: 10, y: 10 } };
    const docPoint = backend.screenToDocument(point, zoomed);
    expect(backend.documentToScreen(docPoint, zoomed)).toEqual(point);
  });
});

describe("factory with an async backend", () => {
  it("recognises pixi but refuses to construct it synchronously", () => {
    expect(isRendererKind("pixi")).toBe(true);
    expect(() => createRenderer("pixi")).toThrow(AsyncRendererKindError);
  });

  it("builds a pixi renderer through the async factory", async () => {
    const renderer = await createRendererAsync("pixi");
    expect(renderer.capabilities.supportsText).toBe(true);
    expect(isRendererKind("konva")).toBe(true);
  });
});
