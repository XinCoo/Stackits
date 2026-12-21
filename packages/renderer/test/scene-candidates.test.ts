/**
 * Shared scene traversal used by both render backends (S1-1.1, decision D2).
 * Proves that culling, paint order and the 5000-nearest cap live in one pure module, so the
 * Konva baseline and the Pixi spike cannot drift apart.
 */
import { describe, expect, it } from "vitest";

import type {
  DocumentModel,
  Layer,
  NodeId,
  RectNode,
  SceneNode,
  SvgNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

import { CULL_MARGIN, selectSceneCandidates } from "../src/scene-candidates.js";

const viewport = {
  width: 100,
  height: 100,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: 1,
};

function rect(id: NodeId, x: number, y: number): RectNode {
  return {
    id,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: fromTranslation(x, y),
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function documentOf(nodes: readonly RectNode[]): DocumentModel {
  const layerId = "layer" as NodeId;
  const layer: Layer = {
    id: layerId,
    name: "Layer",
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: nodes.map((node) => node.id),
  };
  const table: Record<string, SceneNode> = {};
  for (const node of nodes) table[node.id] = { ...node, parentId: layerId };
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc",
    name: "fixture",
    canvas: { width: 100, height: 100, background: null },
    layers: [layer],
    nodes: table as DocumentModel["nodes"],
    components: {},
    assets: {},
  };
}

describe("selectSceneCandidates", () => {
  it("keeps paint order after the nearest-first cap", () => {
    const nodes = Array.from({ length: 5001 }, (_, index) =>
      rect(`n${String(index)}` as NodeId, index % 50, Math.floor(index / 50)),
    );
    const selected = selectSceneCandidates(documentOf(nodes), viewport, undefined);
    expect(selected.exceeds).toBe(true);
    expect(selected.ordered).toHaveLength(5000);
    for (let index = 1; index < selected.ordered.length; index += 1) {
      expect(selected.ordered[index]!.order).toBeGreaterThan(selected.ordered[index - 1]!.order);
    }
  });

  it("applies the same culling margin to every backend", () => {
    expect(CULL_MARGIN).toBe(16);
    const inside = rect("inside" as NodeId, 10, 10);
    const outside = rect("outside" as NodeId, 500, 500);
    const selected = selectSceneCandidates(documentOf([inside, outside]), viewport, undefined);
    expect(selected.ordered.map((candidate) => candidate.node.id)).toEqual(["inside"]);
  });

  it("applies an svg transform once and does not re-apply a group transform", () => {
    const child = rect("child" as NodeId, 5, 5);
    const svg: SvgNode = {
      ...child,
      id: "svg" as NodeId,
      kind: "svg",
      transform: fromTranslation(10, 20),
      width: 100,
      height: 100,
      childIds: [child.id],
    };
    const layerId = "layer" as NodeId;
    const layer: Layer = {
      id: layerId,
      name: "Layer",
      visible: true,
      locked: false,
      transform: IDENTITY,
      childIds: [svg.id],
    };
    const doc: DocumentModel = {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      id: "doc",
      name: "fixture",
      canvas: { width: 100, height: 100, background: null },
      layers: [layer],
      nodes: {
        [svg.id]: { ...svg, parentId: layerId },
        [child.id]: { ...child, parentId: svg.id },
      },
      components: {},
      assets: {},
    };
    const selected = selectSceneCandidates(doc, viewport, undefined);
    expect(selected.ordered).toHaveLength(1);
    expect(selected.ordered[0]?.world[4]).toBe(15);
    expect(selected.ordered[0]?.world[5]).toBe(25);
  });
});
