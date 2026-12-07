import { describe, expect, it } from "vitest";

import {
  collectNodeIds,
  countNodes,
  findDuplicateIds,
  findNode,
  walkLayer,
  walkNodes,
} from "@stackits/core";
import type {
  Document,
  GroupNode,
  Layer,
  Mat2D,
  Node,
  NodeId,
  RectNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

let sequence = 0;
function nodeId(): NodeId {
  sequence += 1;
  return `node_fixture_${String(sequence)}` as NodeId;
}

function rect(transform: Mat2D = IDENTITY): RectNode {
  return {
    id: nodeId(),
    kind: "rect",
    visible: true,
    locked: false,
    transform,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function group(children: readonly Node[], transform: Mat2D = IDENTITY): GroupNode {
  return {
    id: nodeId(),
    kind: "group",
    visible: true,
    locked: false,
    transform,
    opacity: 1,
    children,
  };
}

function layer(children: readonly Node[], transform: Mat2D = IDENTITY): Layer {
  return {
    id: `layer_fixture_${String((sequence += 1))}`,
    name: `Layer ${String(sequence)}`,
    visible: true,
    locked: false,
    transform,
    children,
  };
}

function document(layers: readonly Layer[]): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_fixture",
    name: "Fixture",
    canvas: { width: 100, height: 100, background: null },
    layers,
    components: {},
    assets: {},
  };
}

describe("traversal", () => {
  it("walks nodes depth-first in paint order", () => {
    const first = rect();
    const second = rect();
    const doc = document([layer([first, second])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([first.id, second.id]);
  });

  it("visits a group before its children, and children in order", () => {
    const childA = rect();
    const childB = rect();
    const parent = group([childA, childB]);
    const tail = rect();
    const doc = document([layer([parent, tail])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([
      parent.id,
      childA.id,
      childB.id,
      tail.id,
    ]);
  });

  it("reports depth and ancestor chain", () => {
    const inner = rect();
    const middle = group([inner]);
    const outer = group([middle]);
    const doc = document([layer([outer])]);

    const hits = [...walkNodes(doc)];
    const byId = new Map(hits.map((hit) => [hit.node.id as string, hit]));

    expect(byId.get(outer.id)?.depth).toBe(0);
    expect(byId.get(middle.id)?.depth).toBe(1);
    expect(byId.get(inner.id)?.depth).toBe(2);
    expect(byId.get(inner.id)?.ancestors).toEqual([outer.id, middle.id]);
  });

  it("composes layer and group transforms into a flattened world transform", () => {
    const leaf = rect(fromTranslation(1, 0));
    const parent = group([leaf], fromTranslation(0, 2));
    const doc = document([layer([parent], fromTranslation(10, 0))]);

    const hit = findNode(doc, leaf.id);
    expect(hit).not.toBeNull();
    // Layer shifts +10 x, group shifts +2 y, leaf shifts +1 x.
    expect(hit?.worldTransform).toEqual([1, 0, 0, 1, 11, 2]);
    expect(hit?.layerId).toBe(doc.layers[0]?.id);
  });

  it("keeps the world transform equal to the node transform for a bare layer", () => {
    const leaf = rect(fromTranslation(3, 4));
    const doc = document([layer([leaf])]);
    expect(findNode(doc, leaf.id)?.worldTransform).toEqual([1, 0, 0, 1, 3, 4]);
  });

  it("walks a single layer without touching the rest of the document", () => {
    const included = rect();
    const excluded = rect();
    const target = layer([included]);
    const doc = document([target, layer([excluded])]);

    expect([...walkLayer(target)].map((hit) => hit.node.id)).toEqual([included.id]);
    expect(countNodes(doc)).toBe(2);
  });

  it("returns null when the id is absent", () => {
    const doc = document([layer([rect()])]);
    expect(findNode(doc, "node_missing" as NodeId)).toBeNull();
  });

  it("handles an empty document without throwing", () => {
    const doc = document([]);
    expect([...walkNodes(doc)]).toEqual([]);
    expect(countNodes(doc)).toBe(0);
    expect(collectNodeIds(doc)).toEqual([]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("collects every node id once, including group ids", () => {
    const a = rect();
    const b = rect();
    const parent = group([a, b]);
    const doc = document([layer([parent])]);
    expect(collectNodeIds(doc)).toEqual([parent.id, a.id, b.id]);
    expect(new Set(collectNodeIds(doc)).size).toBe(3);
  });

  it("detects duplicated node ids and duplicated layer ids", () => {
    const duplicated = rect();
    const sharedLayer = layer([duplicated, duplicated]);
    const doc = document([sharedLayer, { ...sharedLayer }]);

    const duplicates = findDuplicateIds(doc);
    expect(duplicates).toContain(duplicated.id);
    expect(duplicates).toContain(sharedLayer.id as unknown as NodeId);
  });

  it("reports no duplicates for a well-formed document", () => {
    const doc = document([layer([group([rect(), rect()])])]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("survives a deeply nested tree without overflowing the stack", () => {
    let node: Node = rect();
    for (let depth = 0; depth < 2000; depth += 1) {
      node = group([node]);
    }
    const doc = document([layer([node])]);
    expect(countNodes(doc)).toBe(2001);
  });
});
