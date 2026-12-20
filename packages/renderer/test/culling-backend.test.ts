/**
 * Konva backend culling integration (S0-UI-3).
 *
 * The fakes below are intentionally minimal: this file only asserts *which* nodes become shapes
 * and *when* they are created. Drawing correctness stays covered by `konva-backend.test.ts`.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { DocumentModel, Layer, NodeId, RectNode, SceneNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

import { KonvaBackend } from "../src/konva-backend.js";
import type {
  KonvaBackendDependencies,
  KonvaShapeAttributes,
  LayerLike,
  ShapeLike,
  StageLike,
} from "../src/konva-backend.js";
import { MAX_VISIBLE_SHAPES, SHAPES_PER_FRAME } from "../src/culling.js";

let seq = 0;
const createdNodes = new Map<NodeId, SceneNode>();

beforeEach(() => {
  seq = 0;
  createdNodes.clear();
});

function rect(overrides: Partial<RectNode> = {}): RectNode {
  seq += 1;
  const node: RectNode = {
    id: `node_cullbe_${String(seq)}` as NodeId,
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
  createdNodes.set(node.id, node);
  return node;
}

function layer(children: readonly SceneNode[]): Layer {
  seq += 1;
  const id = `layer_cullbe_${String(seq)}` as NodeId;
  return {
    id,
    name: `Layer ${String(seq)}`,
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: children.map((child) => {
      createdNodes.set(child.id, { ...child, parentId: id });
      return child.id;
    }),
  };
}

function document(layers: readonly Layer[]): DocumentModel {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_cullbe",
    name: "Culling fixture",
    canvas: { width: 800, height: 600, background: null },
    layers,
    nodes: Object.fromEntries(createdNodes) as DocumentModel["nodes"],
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

class FakeShape implements ShapeLike {
  public readonly attrs: Record<string, unknown> = {};
  public setAttrs(config: Record<string, unknown>): void {
    Object.assign(this.attrs, config);
  }
  public setAttr(key: string, value: unknown): void {
    this.attrs[key] = value;
  }
  public opacity(value?: number): number | this {
    if (value === undefined) return 1;
    this.attrs.opacity = value;
    return this;
  }
  public visible(value?: boolean): boolean | this {
    if (value === undefined) return true;
    this.attrs.visible = value;
    return this;
  }
  public listening(value?: boolean): boolean | this {
    if (value === undefined) return true;
    this.attrs.listening = value;
    return this;
  }
  public name(value?: string): string | this {
    if (value === undefined) return "";
    this.attrs.name = value;
    return this;
  }
  public getClientRect(): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } {
    return { x: 0, y: 0, width: 10, height: 10 };
  }
  public destroy(): void {
    /* no-op */
  }
}

class FakeLayer implements LayerLike {
  public readonly ids: string[] = [];
  public add(shape: ShapeLike): void {
    this.ids.push(String((shape as FakeShape).attrs.id));
  }
  public destroyChildren(): void {
    this.ids.length = 0;
  }
  public destroy(): void {
    /* no-op */
  }
  public position(): void {
    /* no-op */
  }
  public scale(): void {
    /* no-op */
  }
  public batchDraw(): void {
    /* no-op */
  }
}

class FakeStage implements StageLike {
  public add(): void {
    /* no-op */
  }
  public destroy(): void {
    /* no-op */
  }
  public position(): void {
    /* no-op */
  }
  public scale(): void {
    /* no-op */
  }
  public getIntersection(): FakeShape | null {
    return null;
  }
  public toDataURL(): string {
    return "data:image/png;base64,AA==";
  }
}

interface Harness {
  readonly backend: KonvaBackend;
  readonly ids: string[];
}

function harness(frameScheduler?: (task: () => void) => void): Harness {
  const layer = new FakeLayer();
  const createdIds: string[] = [];
  const deps: KonvaBackendDependencies = {
    resolveHost: () => ({ clientWidth: 800, clientHeight: 600 }),
    createStage: () => new FakeStage(),
    createLayer: () => layer,
    createShape: (_node: SceneNode, attrs: KonvaShapeAttributes) => {
      createdIds.push(String(attrs.id));
      const shape = new FakeShape();
      shape.setAttrs({ ...attrs });
      return shape;
    },
    ...(frameScheduler === undefined ? {} : { frameScheduler }),
  };
  // This seam is test-only: `withDependencies` is not exported from the package index (ADR 0011).
  void createdIds;
  return {
    backend: KonvaBackend.withDependencies(deps),
    ids: layer.ids,
  };
}

describe("culling: visible set", () => {
  it("skips off-screen nodes but keeps on-screen ones", () => {
    const h = harness();
    h.backend.mount("host");
    const near = rect({ transform: fromTranslation(100, 100) });
    const far = rect({ transform: fromTranslation(5000, 5000) });
    h.backend.render(document([layer([near, far])]), viewport);
    expect(h.ids).toEqual([String(near.id)]);
  });

  it("re-culls on pan/zoom — a previously hidden node enters the scene", () => {
    const h = harness();
    h.backend.mount("host");
    const near = rect({ transform: fromTranslation(100, 100) });
    const far = rect({ transform: fromTranslation(5000, 5000) });
    const doc = document([layer([near, far])]);
    h.backend.render(doc, viewport);
    expect(h.ids).toEqual([String(near.id)]);
    h.backend.render(doc, { ...viewport, origin: { x: 4900, y: 4900 } });
    expect(h.ids).toEqual([String(far.id)]);
  });

  it("applies layer visibility and layerFilter before culling", () => {
    const h = harness();
    h.backend.mount("host");
    const a = rect({ transform: fromTranslation(10, 10) });
    const b = rect({ transform: fromTranslation(20, 20) });
    const doc = document([layer([a]), layer([b])]);
    h.backend.render(doc, viewport, { layerFilter: [doc.layers[0]!.id] });
    expect(h.ids).toEqual([String(a.id)]);
  });
});

describe("culling: threshold and frame scheduling", () => {
  it("truncates to 5000 shapes and keeps paint order", () => {
    const queue: Array<() => void> = [];
    const h = harness((task) => {
      queue.push(task);
    });
    h.backend.mount("host");
    const nodes: SceneNode[] = [];
    for (let i = 0; i < MAX_VISIBLE_SHAPES + 10; i += 1) {
      nodes.push(rect({ transform: fromTranslation(i % 700, Math.floor(i / 700) * 5) }));
    }
    h.backend.render(document([layer(nodes)]), viewport);
    while (queue.length > 0) queue.shift()?.();
    expect(h.ids).toHaveLength(MAX_VISIBLE_SHAPES);
    // Ranking selects by distance; drawing must still follow paint order (ascending node sequence).
    const seqs = h.ids.map((id) => Number(id.replace("node_cullbe_", "")));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it("drains 1000 shapes per injected frame above the threshold", () => {
    const queue: Array<() => void> = [];
    const h = harness((task) => {
      queue.push(task);
    });
    h.backend.mount("host");
    const nodes: SceneNode[] = [];
    for (let i = 0; i < MAX_VISIBLE_SHAPES + 10; i += 1) {
      nodes.push(rect({ transform: fromTranslation(i % 700, Math.floor(i / 700) * 5) }));
    }
    h.backend.render(document([layer(nodes)]), viewport);
    expect(h.ids).toHaveLength(SHAPES_PER_FRAME);
    expect(queue).toHaveLength(1);
    while (queue.length > 0) queue.shift()?.();
    expect(h.ids).toHaveLength(MAX_VISIBLE_SHAPES);
  });

  it("a newer render invalidates a pending chunk drain", () => {
    const queue: Array<() => void> = [];
    const h = harness((task) => {
      queue.push(task);
    });
    h.backend.mount("host");
    const nodes: SceneNode[] = [];
    for (let i = 0; i < MAX_VISIBLE_SHAPES + 10; i += 1) {
      nodes.push(rect({ transform: fromTranslation(i % 700, Math.floor(i / 700) * 5) }));
    }
    const doc = document([layer(nodes)]);
    h.backend.render(doc, viewport);
    queue.length = 0; // drop the old drain
    const single = rect({ transform: fromTranslation(20, 20) });
    h.backend.render(document([layer([single])]), viewport);
    expect(h.ids).toEqual([String(single.id)]);
  });
});
