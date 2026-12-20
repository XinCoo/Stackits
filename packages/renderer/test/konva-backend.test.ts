/**
 * Konva backend behaviour (S0-5.2).
 *
 * Real drawing is never asserted here: Node-side Vitest aliases `konva` to a side-effect-free stub,
 * and jsdom has no canvas implementation. Every drawing assertion therefore injects a fake stage,
 * layer and shape factory through the test-only `KonvaBackend.withDependencies` seam. What this file
 * does prove is the part that matters architecturally: the backend keeps document coordinates flat,
 * maps hit results back to stable node ids, patches one shape without rebuilding the scene, and
 * enforces the mount lifecycle.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  RendererAlreadyMountedError,
  RendererCapabilityError,
  RendererHostNotFoundError,
  RendererNotMountedError,
  createRenderer,
  createRendererForBackend,
  isRendererKind,
} from "@stackits/renderer";
import type {
  ComponentNode,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  Layer,
  LineNode,
  NodeId,
  PathNode,
  RectNode,
  SceneNode,
  TextNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

import { KonvaBackend } from "../src/konva-backend.js";
import type {
  KonvaBackendDependencies,
  KonvaShapeAttributes,
  LayerLike,
  ShapeLike,
  StageLike,
} from "../src/konva-backend.js";

let sequence = 0;
const created = new Map<string, SceneNode>();

beforeEach(() => {
  sequence = 0;
  created.clear();
});

function nodeId(): NodeId {
  sequence += 1;
  return `node_konva_${String(sequence)}` as NodeId;
}

function adopt(parentId: NodeId, children: readonly SceneNode[]): NodeId[] {
  return children.map((child) => {
    created.set(child.id, { ...child, parentId });
    return child.id;
  });
}

function rect(overrides: Partial<RectNode> = {}): RectNode {
  const node: RectNode = {
    id: nodeId(),
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function path(overrides: Partial<PathNode> = {}): PathNode {
  const node: PathNode = {
    id: nodeId(),
    kind: "path",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    d: "M0 0L1 1Z",
    originalD: "M0 0L1 1Z",
    fill: "#000000",
    stroke: null,
    fillRule: "nonzero",
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function ellipse(overrides: Partial<EllipseNode> = {}): EllipseNode {
  const node: EllipseNode = {
    id: nodeId(),
    kind: "ellipse",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    radiusX: 5,
    radiusY: 5,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function line(overrides: Partial<LineNode> = {}): LineNode {
  const node: LineNode = {
    id: nodeId(),
    kind: "line",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    x: 0,
    y: 0,
    x2: 10,
    y2: 10,
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function text(overrides: Partial<TextNode> = {}): TextNode {
  const node: TextNode = {
    id: nodeId(),
    kind: "text",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    text: "label",
    fontFamily: "sans-serif",
    fontSize: 12,
    fontWeight: 400,
    italic: false,
    align: "left",
    formula: null,
    fill: "#000000",
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function image(overrides: Partial<ImageNode> = {}): ImageNode {
  const node: ImageNode = {
    id: nodeId(),
    kind: "image",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    assetId: "asset-1",
    width: 20,
    height: 20,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function component(overrides: Partial<ComponentNode> = {}): ComponentNode {
  const node: ComponentNode = {
    id: nodeId(),
    kind: "component",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    componentId: "component-1",
    width: 20,
    height: 20,
    overrides: {},
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function group(children: readonly SceneNode[], overrides: Partial<GroupNode> = {}): GroupNode {
  const node: GroupNode = {
    id: nodeId(),
    kind: "group",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    childIds: adopt(nodeId() as NodeId, children),
    ...overrides,
  };
  // The group id is allocated after its children so child ids stay deterministic; overwrite the
  // provisional id once and repair the children's parent links.
  const provisional = node.childIds;
  const realId = node.id;
  created.delete(realId);
  node.childIds = adopt(
    realId,
    children.map((child) => created.get(child.id) ?? child),
  );
  void provisional;
  created.set(realId, node);
  return node;
}

function layer(children: readonly SceneNode[], overrides: Partial<Layer> = {}): Layer {
  sequence += 1;
  const id = `layer_konva_${String(sequence)}` as NodeId;
  return {
    id,
    name: `Layer ${String(sequence)}`,
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: adopt(id, children),
    ...overrides,
  };
}

function document(layers: readonly Layer[]): DocumentModel {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_konva",
    name: "Konva fixture",
    canvas: { width: 100, height: 100, background: null },
    layers,
    nodes: Object.fromEntries(created) as DocumentModel["nodes"],
    components: {},
    assets: {},
  };
}

const viewport = {
  width: 800,
  height: 600,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: 1,
};

interface FakeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

class FakeShape implements ShapeLike {
  public readonly attrs: Record<string, unknown> = {};
  public readonly setAttrsCalls: Record<string, unknown>[] = [];
  public readonly setAttrCalls: { readonly key: string; readonly value: unknown }[] = [];
  public destroyed = false;

  public constructor(
    private readonly clientRectValue: FakeRect = { x: 0, y: 0, width: 10, height: 10 },
  ) {}

  public setAttrs(config: Record<string, unknown>): void {
    this.setAttrsCalls.push({ ...config });
    Object.assign(this.attrs, config);
  }

  public setAttr(key: string, value: unknown): void {
    this.setAttrCalls.push({ key, value });
    this.attrs[key] = value;
  }

  public opacity(value?: number): number | this {
    if (value === undefined) return (this.attrs.opacity as number | undefined) ?? 1;
    this.attrs.opacity = value;
    return this;
  }

  public visible(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.visible as boolean | undefined) ?? true;
    this.attrs.visible = value;
    return this;
  }

  public listening(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.listening as boolean | undefined) ?? true;
    this.attrs.listening = value;
    return this;
  }

  public name(value?: string): string | this {
    if (value === undefined) return (this.attrs.name as string | undefined) ?? "";
    this.attrs.name = value;
    return this;
  }

  public getClientRect(): FakeRect {
    return this.clientRectValue;
  }

  public destroy(): void {
    this.destroyed = true;
  }
}

class FakeLayer implements LayerLike {
  public readonly children: ShapeLike[] = [];
  public readonly positionCalls: { readonly x: number; readonly y: number }[] = [];
  public readonly scaleCalls: { readonly x: number; readonly y: number }[] = [];
  public destroyChildrenCalls = 0;
  public batchDrawCalls = 0;
  public destroyed = false;

  public add(shape: ShapeLike): void {
    this.children.push(shape);
  }

  public destroyChildren(): void {
    this.destroyChildrenCalls += 1;
    this.children.length = 0;
  }

  public destroy(): void {
    this.destroyed = true;
  }

  public position(value: { readonly x: number; readonly y: number }): void {
    this.positionCalls.push({ ...value });
  }

  public scale(value: { readonly x: number; readonly y: number }): void {
    this.scaleCalls.push({ ...value });
  }

  public batchDraw(): void {
    this.batchDrawCalls += 1;
  }
}

class FakeStage implements StageLike {
  public readonly layers: LayerLike[] = [];
  public readonly intersectionPoints: { readonly x: number; readonly y: number }[] = [];
  public readonly dataUrlCalls: Record<string, unknown>[] = [];
  public size: { readonly width: number; readonly height: number } | null = null;
  public destroyed = false;
  public readonly positionCalls: { readonly x: number; readonly y: number }[] = [];
  public readonly scaleCalls: { readonly x: number; readonly y: number }[] = [];

  public constructor(
    private readonly intersection: ShapeLike | null,
    private readonly dataUrl: string,
  ) {}

  public add(layer: LayerLike): void {
    this.layers.push(layer);
  }

  public destroy(): void {
    this.destroyed = true;
  }

  public position(value: { readonly x: number; readonly y: number }): void {
    this.positionCalls.push({ ...value });
  }

  public scale(value: { readonly x: number; readonly y: number }): void {
    this.scaleCalls.push({ ...value });
  }

  public getIntersection(point: { readonly x: number; readonly y: number }): ShapeLike | null {
    this.intersectionPoints.push({ ...point });
    return this.intersection;
  }

  public toDataURL(config: Record<string, unknown>): string {
    this.dataUrlCalls.push({ ...config });
    return this.dataUrl;
  }
}

interface CreatedShape {
  readonly node: SceneNode;
  readonly attrs: KonvaShapeAttributes;
  readonly shape: FakeShape;
}

interface FakeDeps {
  readonly deps: KonvaBackendDependencies;
  readonly stage: FakeStage;
  readonly layer: FakeLayer;
  readonly created: CreatedShape[];
  readonly hostIds: string[];
}

function fakeDeps(
  options: {
    readonly hosts?: readonly string[];
    readonly clientWidth?: number;
    readonly clientHeight?: number;
    readonly intersection?: ShapeLike | null;
    readonly dataUrl?: string;
  } = {},
): FakeDeps {
  const hosts = options.hosts ?? ["host"];
  const hostIds: string[] = [];
  const createdShapes: CreatedShape[] = [];
  const layer = new FakeLayer();
  const stage = new FakeStage(
    options.intersection ?? null,
    options.dataUrl ?? "data:image/png;base64,AA==",
  );
  return {
    stage,
    layer,
    created: createdShapes,
    hostIds,
    deps: {
      resolveHost: (hostElementId) => {
        hostIds.push(hostElementId);
        if (!hosts.includes(hostElementId)) return null;
        return {
          ...(options.clientWidth === undefined ? {} : { clientWidth: options.clientWidth }),
          ...(options.clientHeight === undefined ? {} : { clientHeight: options.clientHeight }),
        };
      },
      createStage: (_host, width, height) => {
        stage.size = { width, height };
        return stage;
      },
      createLayer: () => layer,
      createShape: (node, attrs) => {
        const shape = new FakeShape();
        createdShapes.push({ node, attrs, shape });
        return shape;
      },
    },
  };
}

describe("Konva factory (AC1)", () => {
  it("recognises and constructs the konva kind", () => {
    expect(isRendererKind("konva")).toBe(true);
    expect(() => createRenderer("konva")).not.toThrow();
    expect(createRenderer("konva").capabilities.supportsRasterExport).toBe(true);
  });
});

describe("KonvaBackend lifecycle (AC2)", () => {
  it("mounts an empty document into the host and destroys the stage on unmount", () => {
    const fake = fakeDeps({ clientWidth: 640, clientHeight: 480 });
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");

    expect(fake.hostIds).toEqual(["host"]);
    expect(fake.stage.size).toEqual({ width: 640, height: 480 });
    expect(fake.stage.layers).toEqual([fake.layer]);

    backend.render(document([]), viewport);
    expect(fake.created).toEqual([]);
    expect(fake.layer.children).toEqual([]);

    backend.unmount();
    expect(fake.stage.destroyed).toBe(true);
    expect(() => backend.render(document([]), viewport)).toThrow(RendererNotMountedError);
  });

  it("uses fallback dimensions when the host reports none", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    expect(fake.stage.size).toEqual({ width: 800, height: 600 });
  });

  it("rejects a missing host, an empty id, a double mount and an early unmount", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);

    expect(() => backend.mount("")).toThrow(RendererHostNotFoundError);
    expect(() => backend.mount("missing")).toThrow(RendererHostNotFoundError);
    expect(() => backend.unmount()).toThrow(RendererNotMountedError);

    backend.mount("host");
    expect(() => backend.mount("host")).toThrow(RendererAlreadyMountedError);
  });
});

describe("KonvaBackend document sync (AC3, rule 3)", () => {
  it("renders every leaf kind and never creates a nested group", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(
      document([
        layer([
          rect(),
          path(),
          ellipse(),
          line(),
          text(),
          image(),
          component(),
          group([rect(), path()]),
        ]),
      ]),
      viewport,
    );

    expect(fake.created.map((entry) => entry.node.kind)).toEqual([
      "rect",
      "path",
      "ellipse",
      "line",
      "text",
      "image",
      "component",
      "rect",
      "path",
    ]);
    expect(fake.created.some((entry) => entry.node.kind === "group")).toBe(false);
    expect(fake.layer.children).toHaveLength(fake.created.length);
  });

  it("flattens layer and node transforms into one shape matrix", () => {
    const child = rect({
      transform: fromTranslation(5, 7),
      opacity: 0.8,
    });
    const parent = group([child], {
      transform: fromTranslation(1000, 1000),
      opacity: 0.5,
    });
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([parent], { transform: fromTranslation(10, 20) })]), viewport);

    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]?.attrs).toMatchObject({
      x: 15,
      y: 27,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      opacity: 0.4,
    });
    // A group's own transform is deliberately not applied a second time: the document already
    // stores resolved child matrices. This is the mechanical proof of rule 3 for this backend.
    expect(fake.created[0]?.attrs.x).not.toBe(1015);
  });

  it("applies the viewport as one flat Stage transform", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([rect()])]), {
      ...viewport,
      zoom: 2,
      origin: { x: 10, y: 20 },
    });

    expect(fake.stage.positionCalls).toEqual([{ x: -20, y: -40 }]);
    expect(fake.stage.scaleCalls).toEqual([{ x: 2, y: 2 }]);
    expect(fake.layer.positionCalls).toEqual([]);
  });

  it("applyViewport moves the Stage and batches a draw without rebuilding shapes", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([rect()])]), viewport);
    const createdBefore = fake.created.length;
    const destroyedBefore = fake.layer.destroyChildrenCalls;

    backend.applyViewport({ ...viewport, zoom: 3, origin: { x: 7, y: 9 } });

    expect(fake.stage.positionCalls.at(-1)).toEqual({ x: -21, y: -27 });
    expect(fake.stage.scaleCalls.at(-1)).toEqual({ x: 3, y: 3 });
    expect(fake.created.length).toBe(createdBefore);
    expect(fake.layer.destroyChildrenCalls).toBe(destroyedBefore);
    expect(fake.layer.batchDrawCalls).toBeGreaterThan(0);
  });

  it("requestDraw only batches the existing scene", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([rect()])]), viewport);
    const createdBefore = fake.created.length;
    const destroyedBefore = fake.layer.destroyChildrenCalls;
    const drawsBefore = fake.layer.batchDrawCalls;

    backend.requestDraw();

    expect(fake.layer.batchDrawCalls).toBe(drawsBefore + 1);
    expect(fake.created.length).toBe(createdBefore);
    expect(fake.layer.destroyChildrenCalls).toBe(destroyedBefore);
    expect(fake.stage.positionCalls).toHaveLength(1);
  });
});

describe("KonvaBackend hit testing (AC3)", () => {
  it("maps a Stage intersection back to the stable node and layer id", () => {
    const target = rect();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    const doc = document([layer([target])]);
    const layerId = doc.layers[0]?.id ?? "";
    backend.render(doc, viewport);
    const shape = fake.created[0]?.shape;
    expect(shape).toBeDefined();
    if (shape === undefined) throw new Error("expected one shape");
    (fake.stage as unknown as { intersection: ShapeLike | null }).intersection = shape;

    const hits = backend.hitTest(doc, { x: 3, y: 4 }, 0);
    expect(hits).toEqual([{ nodeId: target.id, layerId, distance: 0 }]);
    expect(fake.stage.intersectionPoints).toEqual([{ x: 3, y: 4 }]);
  });

  it("uses screen coordinates in the stage and returns [] for an unknown shape", () => {
    const fake = fakeDeps({ intersection: new FakeShape() });
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([rect()])]), {
      ...viewport,
      zoom: 2,
      origin: { x: 10, y: 20 },
    });

    const hits = backend.hitTest(document([]), { x: 30, y: 40 }, 0);
    expect(hits).toEqual([]);
    expect(fake.stage.intersectionPoints).toEqual([{ x: 40, y: 40 }]);
  });

  it("adds near-miss shapes inside tolerance, nearest first", () => {
    const near = rect();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    const doc = document([layer([near])]);
    const layerId = doc.layers[0]?.id ?? "";
    backend.render(doc, viewport);
    const shape = fake.created[0]?.shape;
    expect(shape).toBeDefined();
    if (shape === undefined) throw new Error("expected one shape");
    (shape as unknown as { clientRectValue: FakeRect }).clientRectValue = {
      x: 20,
      y: 20,
      width: 10,
      height: 10,
    };

    expect(backend.hitTest(document([]), { x: 18, y: 25 }, 3)).toEqual([
      { nodeId: near.id, layerId, distance: 2 },
    ]);
    expect(backend.hitTest(document([]), { x: 18, y: 25 }, 1)).toEqual([]);
  });
});

describe("KonvaBackend patch (AC3)", () => {
  it("updates one shape without rebuilding the scene", () => {
    const first = rect();
    const second = rect();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    const renderer = createRendererForBackend(backend, viewport.width, viewport.height);
    renderer.mount("host");
    const doc = document([layer([first, second])]);
    renderer.render(doc);

    const firstShape = fake.created[0]?.shape;
    const secondShape = fake.created[1]?.shape;
    expect(firstShape).toBeDefined();
    expect(secondShape).toBeDefined();
    if (firstShape === undefined || secondShape === undefined)
      throw new Error("expected two shapes");

    const setAttrsBefore = firstShape.setAttrsCalls.length;
    renderer.updateNodes([
      {
        nodeId: first.id,
        transform: fromTranslation(4, 5),
        opacity: 0.5,
        visible: false,
        locked: true,
        fill: "#ff0000",
      },
    ]);

    expect(fake.created).toHaveLength(2);
    expect(fake.layer.destroyChildrenCalls).toBe(1);
    expect(firstShape.setAttrsCalls.length).toBe(setAttrsBefore + 1);
    expect(firstShape.attrs).toMatchObject({
      x: 4,
      y: 5,
      opacity: 0.5,
      visible: false,
      listening: false,
      fill: "#ff0000",
    });
    expect(secondShape.setAttrsCalls).toEqual([]);
  });

  it("patches path data without touching originalD and rebuilds for a group patch", () => {
    const target = path();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    const renderer = createRendererForBackend(backend, viewport.width, viewport.height);
    renderer.mount("host");
    const doc = document([layer([target])]);
    renderer.render(doc);

    renderer.updateNodes([{ nodeId: target.id, d: "M1 1L2 2Z" }]);
    expect(fake.created[0]?.shape.setAttrCalls).toContainEqual({ key: "data", value: "M1 1L2 2Z" });
    expect(target.originalD).toBe("M0 0L1 1Z");

    const before = fake.created.length;
    renderer.updateNodes([{ nodeId: "missing" as NodeId, visible: false }]);
    expect(fake.created.length).toBeGreaterThan(before);
  });
});

describe("KonvaBackend raster and export (AC2)", () => {
  it("decodes a data URL into bytes and keeps unsupported exports as capability errors", async () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([]), viewport);

    expect(
      Array.from(await backend.toRaster({ mimeType: "image/png", quality: 1, pixelRatio: 1 })),
    ).toEqual([0]);
    await expect(
      backend.export({ format: "png", pixelRatio: 1, quality: 1, background: null }),
    ).resolves.toBeInstanceOf(Uint8Array);
    expect(() =>
      backend.export({ format: "svg", pixelRatio: 1, quality: 1, background: null }),
    ).toThrow(RendererCapabilityError);
    expect(() =>
      backend.export({ format: "png", pixelRatio: 1, quality: 1, background: "#ffffff" }),
    ).toThrow(RendererCapabilityError);
  });
});
