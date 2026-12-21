/**
 * Browser-side harness for the S0-7.2 live render benchmark.
 *
 * Builds a deterministic 200 000-node document in-page, mounts the real Konva backend through the
 * public `Renderer` facade (never touching Konva directly), and exposes a small async API on
 * `window.__bench` for the Node runner to drive via `page.evaluate`.
 *
 * Hard rule 2: this file imports only `@stackits/renderer` and `@stackits/shared-types` — no Konva
 * namespace type or instance appears here.
 * Hard rule 8: every wait uses requestAnimationFrame; the renderer's own frame scheduler drains
 * large candidate sets across frames, so no single task runs unbounded.
 */
import { DOCUMENT_SCHEMA_VERSION } from "@stackits/shared-types";
import type {
  DocumentModel,
  Layer,
  Matrix,
  NodeId,
  SceneNode,
  StrokeStyle,
} from "@stackits/shared-types";
import { createRendererAsync, isRendererKind } from "@stackits/renderer";
import type { Renderer, Viewport } from "@stackits/renderer";

const NODE_COUNT = 200000;
const HOST_ID = "bench-host";
const VIEW_WIDTH = 1200;
const VIEW_HEIGHT = 800;
/** Engine under test. Driven by the runner so every engine sees the same document and viewport. */
const REQUESTED_ENGINE = new URLSearchParams(window.location.search).get("renderer") ?? "konva";
if (!isRendererKind(REQUESTED_ENGINE)) {
  throw new Error(`unknown renderer engine "${REQUESTED_ENGINE}"`);
}
const ENGINE = REQUESTED_ENGINE;
const SPREAD_X = 3000;
const SPREAD_Y = 2000;
const SEED = 0x5f3a1c;
/** Frames needed for the 5000/1000 chunked shape creation to drain before steady-state sampling. */
const SCENE_SETTLE_FRAMES = 8;

/** Mirrors `benchmarks/runner/suites/gen.mjs`: deterministic, zero-dependency Mulberry32. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STROKE: StrokeStyle = Object.freeze({
  paint: "#334455",
  width: 0.5,
  linecap: "butt",
  linejoin: "miter",
  dashArray: [],
});

/** Build one layer with `count` deterministic leaves; positions live in the flat matrix (rule 3). */
function buildDocument(count: number): DocumentModel {
  const random = mulberry32(SEED);
  const nodes: Record<string, SceneNode> = {};
  const childIds: NodeId[] = [];

  for (let i = 0; i < count; i += 1) {
    const id = `bench-${i}` as NodeId;
    const x = Math.round(random() * SPREAD_X * 100) / 100;
    const y = Math.round(random() * SPREAD_Y * 100) / 100;
    const size = Math.round((2 + random() * 40) * 100) / 100;
    const base = {
      id,
      parentId: null,
      visible: true,
      locked: false,
      transform: [1, 0, 0, 1, x, y] as Matrix,
      opacity: 1,
      name: `bench-${i}`,
    };
    let node: SceneNode;
    switch (i % 4) {
      case 0:
        node = {
          ...base,
          kind: "rect",
          width: size,
          height: size,
          cornerRadius: 0,
          fill: "#4488cc",
          stroke: STROKE,
        };
        break;
      case 1:
        node = {
          ...base,
          kind: "ellipse",
          radiusX: size / 2,
          radiusY: size / 2,
          fill: "none",
          stroke: STROKE,
        };
        break;
      case 2: {
        const d = `M0 0L${size} 0L${size} ${size}`;
        node = {
          ...base,
          kind: "path",
          d,
          originalD: d,
          fill: "none",
          stroke: STROKE,
          fillRule: "nonzero",
        };
        break;
      }
      default:
        node = {
          ...base,
          kind: "line",
          x: 0,
          y: 0,
          x2: size,
          y2: size,
          stroke: STROKE,
        };
    }
    nodes[id] = node;
    childIds.push(id);
  }

  // Guarantee a patch target exactly at the viewport centre so patch() hits one live shape instead
  // of falling back to a full document sync (which would measure the wrong thing).
  const targetId = "bench-0" as NodeId;
  nodes[targetId] = {
    kind: "rect",
    id: targetId,
    parentId: null,
    visible: true,
    locked: false,
    transform: [1, 0, 0, 1, VIEW_WIDTH / 2, VIEW_HEIGHT / 2],
    opacity: 1,
    name: "bench-patch-target",
    width: 40,
    height: 40,
    cornerRadius: 0,
    fill: "#ff8844",
    stroke: STROKE,
  };

  const layer: Layer = {
    id: "bench-layer",
    name: "Benchmark layer",
    visible: true,
    locked: false,
    transform: [1, 0, 0, 1, 0, 0],
    childIds,
  };

  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "bench-document",
    name: "S0-7.2 live benchmark",
    canvas: { width: SPREAD_X, height: SPREAD_Y, background: "#ffffff", unit: "px" },
    layers: [layer],
    nodes,
    components: {},
    assets: {},
  };
}

interface BenchApi {
  readonly ready: true;
  readonly rendererKind: string;
  readonly rendererType: string;
  readonly nodeCount: number;
  renderOnce(): Promise<number>;
  steadyFrames(count: number): Promise<number[]>;
  patch(): number;
  heapBytes(): number;
}

declare global {
  interface Window {
    __bench?: BenchApi;
  }
}

/** One animation frame; rAF is only a paint-completion observation hook (hard rule 2). */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

const doc = buildDocument(NODE_COUNT);
const viewport: Viewport = {
  width: VIEW_WIDTH,
  height: VIEW_HEIGHT,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: window.devicePixelRatio || 1,
};
const renderer: Renderer = await createRendererAsync(ENGINE, { viewport });
renderer.mount(HOST_ID);
const rendererType =
  document.querySelector("#bench-host canvas")?.getAttribute("data-pixi-renderer-type") ?? "";

window.__bench = {
  ready: true,
  rendererKind: ENGINE,
  rendererType,
  nodeCount: NODE_COUNT,
  async renderOnce(): Promise<number> {
    const started = performance.now();
    renderer.render(doc, viewport);
    // Two frames let the renderer's injectable frame scheduler drain its first chunk.
    await nextFrame();
    await nextFrame();
    return performance.now() - started;
  },
  async steadyFrames(count: number): Promise<number[]> {
    for (let i = 0; i < SCENE_SETTLE_FRAMES; i += 1) await nextFrame();
    const frames: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const started = performance.now();
      renderer.setViewport({ ...viewport, origin: { x: (i % 40) * 4, y: 0 } });
      renderer.redraw();
      await nextFrame();
      frames.push(performance.now() - started);
    }
    return frames;
  },
  patch(): number {
    const started = performance.now();
    renderer.updateNodes([{ nodeId: "bench-0" as NodeId, fill: "#22aa66" }]);
    return performance.now() - started;
  },
  heapBytes(): number {
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    return memory?.usedJSHeapSize ?? 0;
  },
};
