/**
 * Viewport culling — pure geometry and ranking (S0-UI-3).
 *
 * No drawing library, no DOM: every assertion is on numbers returned by `src/culling.ts`.
 * 防错自检 D is exercised explicitly: the numeric regex has no capture groups and a test fails if
 * both min/max stay at their sentinels (the classic "both empty so it passed" trap).
 */
import { describe, expect, it } from "vitest";

import type { NodeId, PathNode, RectNode, SceneNode, TextNode } from "@stackits/shared-types";
import { IDENTITY, fromTranslation } from "@stackits/shared-types";

import {
  EMPTY_BOUNDS,
  MAX_VISIBLE_SHAPES,
  SHAPES_PER_FRAME,
  distanceToBounds,
  intersects,
  nearestFirst,
  nodeLocalBounds,
  nodeWorldBounds,
  selectVisible,
  visibleDocRect,
  viewportCentre,
  type CullCandidate,
} from "../src/culling.js";

let seq = 0;
function id(): NodeId {
  seq += 1;
  return `node_cull_${String(seq)}` as NodeId;
}

function rect(overrides: Partial<RectNode> = {}): RectNode {
  return {
    id: id(),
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
}

function path(d: string): PathNode {
  return {
    id: id(),
    kind: "path",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    d,
    originalD: d,
    fill: "#000000",
    stroke: null,
    fillRule: "nonzero",
  };
}

function text(overrides: Partial<TextNode> = {}): TextNode {
  return {
    id: id(),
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
}

const viewport = {
  width: 800,
  height: 600,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: 1,
};

describe("visibleDocRect — CSS-pixel contract (decision 3)", () => {
  it("uses the full size at zoom 1", () => {
    expect(visibleDocRect(viewport)).toEqual({ minX: 0, minY: 0, maxX: 800, maxY: 600 });
  });

  it("divides by zoom: 0.1 sees 10x the document width", () => {
    expect(visibleDocRect({ ...viewport, zoom: 0.1 })).toEqual({
      minX: 0,
      minY: 0,
      maxX: 8000,
      maxY: 6000,
    });
  });

  it("divides by zoom: 10 sees 1/10 of the document width", () => {
    expect(visibleDocRect({ ...viewport, zoom: 10 })).toEqual({
      minX: 0,
      minY: 0,
      maxX: 80,
      maxY: 60,
    });
  });

  it("anchors at origin and expands symmetrically with margin", () => {
    expect(visibleDocRect({ ...viewport, origin: { x: 100, y: 200 } }, 16)).toEqual({
      minX: 84,
      minY: 184,
      maxX: 916,
      maxY: 816,
    });
  });

  it("falls back to zoom 1 for a non-positive zoom", () => {
    expect(visibleDocRect({ ...viewport, zoom: 0 })).toEqual(
      visibleDocRect({ ...viewport, zoom: 1 }),
    );
  });

  it("centres the ranking reference in the visible document rectangle", () => {
    expect(viewportCentre({ ...viewport, origin: { x: 100, y: 200 } })).toEqual({ x: 500, y: 500 });
  });
});

describe("nodeLocalBounds — pure computation (decision 1)", () => {
  it("parses path numbers as x/y pairs — no capture-group trap", () => {
    const bounds = nodeLocalBounds(path("M10 20 L30 40"));
    // If the regex returned no matches, min/max would stay at ±Infinity and this would fail.
    expect(bounds).toEqual({ minX: 10, minY: 20, maxX: 30, maxY: 40 });
    expect(Number.isFinite(bounds.maxX)).toBe(true);
  });

  it("keeps negative coordinates and exponent notation", () => {
    expect(nodeLocalBounds(path("M-5 -10 L2e1 4"))).toEqual({
      minX: -5,
      minY: -10,
      maxX: 20,
      maxY: 4,
    });
  });

  it("returns EMPTY_BOUNDS for a path with no numbers", () => {
    expect(nodeLocalBounds(path("M Z"))).toEqual(EMPTY_BOUNDS);
  });

  it("estimates text width from character count with no DOM measurement", () => {
    expect(nodeLocalBounds(text({ text: "label", fontSize: 10 }))).toEqual({
      minX: 0,
      minY: 0,
      maxX: 30,
      maxY: 12,
    });
  });

  it("accounts for multi-line text and alignment", () => {
    expect(nodeLocalBounds(text({ text: "ab\ncdef", fontSize: 10, align: "center" }))).toEqual({
      minX: -12,
      minY: 0,
      maxX: 12,
      maxY: 24,
    });
  });

  it("uses rect/ellipse/line geometry without measuring", () => {
    expect(nodeLocalBounds(rect({ width: 4, height: 6 }))).toEqual({
      minX: 0,
      minY: 0,
      maxX: 4,
      maxY: 6,
    });
  });

  it("caches by node identity (lazy WeakMap, no LRU thrash)", () => {
    const node = path("M1 2 L3 4");
    const first = nodeLocalBounds(node);
    expect(nodeLocalBounds(node)).toBe(first); // same object, zero re-parse
  });
});

describe("nodeWorldBounds — flat composed matrix", () => {
  it("translates a rect box by the matrix", () => {
    expect(nodeWorldBounds(rect(), fromTranslation(5, 7))).toEqual({
      minX: 5,
      minY: 7,
      maxX: 15,
      maxY: 17,
    });
  });

  it("expands a rotated box conservatively — never under-estimates", () => {
    const rotated: [number, number, number, number, number, number] = [0, 1, -1, 0, 0, 0];
    const bounds = nodeWorldBounds(rect({ width: 10, height: 2 }), rotated);
    expect(bounds.minX).toBeLessThanOrEqual(-2);
    expect(bounds.maxX).toBeGreaterThanOrEqual(0);
    expect(bounds.maxY).toBeGreaterThanOrEqual(10);
  });
});

describe("intersects / distance / ranking", () => {
  it("detects overlap, disjointness and touching edges", () => {
    const a = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(intersects(a, { minX: 5, minY: 5, maxX: 15, maxY: 15 })).toBe(true);
    expect(intersects(a, { minX: 20, minY: 20, maxX: 30, maxY: 30 })).toBe(false);
    expect(intersects(a, { minX: 10, minY: 10, maxX: 12, maxY: 12 })).toBe(true);
  });

  it("returns zero distance inside a box and Euclidean distance outside", () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(distanceToBounds(box, 5, 5)).toBe(0);
    expect(distanceToBounds(box, 13, 14)).toBe(5);
  });

  it("ranks nearest-to-centre and breaks ties by paint order", () => {
    const candidates: CullCandidate<RectNode>[] = [
      { node: rect(), order: 0, bounds: { minX: 100, minY: 100, maxX: 110, maxY: 110 } },
      { node: rect(), order: 1, bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },
      { node: rect(), order: 2, bounds: { minX: 20, minY: 20, maxX: 30, maxY: 30 } },
    ];
    const selected = nearestFirst(candidates, 5, 5, 2);
    expect(selected.map((candidate) => candidate.order)).toEqual([1, 2]);
  });
});

describe("threshold truncation", () => {
  it("exports the agreed constants", () => {
    expect(MAX_VISIBLE_SHAPES).toBe(5000);
    expect(SHAPES_PER_FRAME).toBe(1000);
  });

  it("keeps only the nearest 5000 of 5001 visible candidates", () => {
    const candidates: CullCandidate<RectNode>[] = [];
    for (let i = 0; i <= MAX_VISIBLE_SHAPES; i += 1) {
      candidates.push({
        node: rect({ transform: fromTranslation(i, i) }),
        order: i,
        bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
      });
    }
    const visible = selectVisible(candidates, viewport);
    const selected = nearestFirst(visible, 0, 0, MAX_VISIBLE_SHAPES);
    expect(selected).toHaveLength(MAX_VISIBLE_SHAPES);
    expect(selected[0]?.order).toBe(0);
    expect(selected[MAX_VISIBLE_SHAPES - 1]?.order).toBe(MAX_VISIBLE_SHAPES - 1);
  });
});

describe("50k perf evidence", () => {
  it("computes 50,000 world AABBs in under 1 second (AC1)", () => {
    const nodes: SceneNode[] = [];
    for (let i = 0; i < 50_000; i += 1) {
      nodes.push(
        rect({ width: 2, height: 2, transform: fromTranslation(i % 1000, Math.floor(i / 1000)) }),
      );
    }
    const matrix = fromTranslation(3, 4);
    const start = performance.now();
    let sum = 0;
    for (const node of nodes) sum += nodeWorldBounds(node, matrix).maxX;
    const elapsed = performance.now() - start;
    expect(sum).toBeGreaterThan(0); // guard against dead-code elimination
    expect(elapsed).toBeLessThan(1000);
  });
});
