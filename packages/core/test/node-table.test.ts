import { describe, expect, it } from "vitest";

import type { CanvasInfo, NodeId, RectNode, SceneNode } from "@stackits/shared-types";
import {
  createMoveNodeCommand,
  IDENTITY,
  NODE_TABLE,
  readNodeTable,
  fromTranslation,
} from "@stackits/shared-types";

import { createEmptyDocument } from "../src/model/create-empty-document.js";
import {
  BUCKET_COUNT,
  bucketIndex,
  createEmptyNodeTable,
  createNodeTable,
} from "../src/model/node-table.js";
import { countStoredNodes, forEachDocumentNode } from "../src/traversal.js";

const CANVAS: CanvasInfo = { width: 800, height: 600, background: null };
const emptyDoc = () => createEmptyDocument(CANVAS);

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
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
  };
}

describe("node-table/bucketIndex", () => {
  it("maps every id into the bucket range deterministically", () => {
    for (let i = 0; i < 2000; i += 1) {
      const id = `node_${i.toString(36)}`;
      const index = bucketIndex(id);
      expect(Number.isInteger(index)).toBe(true);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(BUCKET_COUNT);
      expect(bucketIndex(id)).toBe(index);
    }
  });

  it("distributes ids across many buckets (no degenerate hash)", () => {
    const used = new Set<number>();
    for (let i = 0; i < 20000; i += 1) used.add(bucketIndex(`node_${i}`));
    expect(used.size).toBeGreaterThan(BUCKET_COUNT * 0.9);
  });
});

describe("node-table/createNodeTable", () => {
  it("exposes a flat view equal to the source record", () => {
    const a = rect("a");
    const b = rect("b");
    const record: Record<NodeId, SceneNode> = { [a.id]: a, [b.id]: b };
    const table = createNodeTable(record);
    expect(table.size).toBe(2);
    expect(table.view[a.id]).toBe(a);
    expect(table.view[b.id]).toBe(b);
    expect(table.has(a.id)).toBe(true);
    expect(table.has("missing" as NodeId)).toBe(false);
    expect(table.get("missing" as NodeId)).toBeUndefined();
    expect(Object.keys(table.view).sort()).toEqual(["a", "b"]);
  });

  it("the view serialises like a plain record, without leaking the capability symbol", () => {
    const table = createNodeTable({ [rect("a").id]: rect("a") });
    expect(JSON.parse(JSON.stringify(table.view))).toEqual({
      a: expect.objectContaining({ id: "a", kind: "rect" }),
    });
    expect(Object.getOwnPropertySymbols(table.view)).toEqual([]);
  });

  it("an empty table's view is structurally equal to {}", () => {
    expect(createEmptyNodeTable().view).toEqual({});
    expect(emptyDoc().nodes).toEqual({});
  });
});

describe("node-table/immutability", () => {
  it("withNode returns a new table and leaves the original valid", () => {
    const a = rect("a");
    const original = createNodeTable({ [a.id]: a });
    const next = original.withNode(a.id, { ...a, opacity: 0.5 });

    expect(next).not.toBe(original);
    expect(original.size).toBe(1);
    expect(next.size).toBe(1);
    expect(original.get(a.id)?.opacity).toBe(1);
    expect(next.get(a.id)?.opacity).toBe(0.5);
    expect(original.view[a.id]?.opacity).toBe(1);
  });

  it("withNode on a new id increments size; withoutNode on a missing id is a no-op", () => {
    const original = createEmptyNodeTable();
    const withA = original.withNode("a" as NodeId, rect("a"));
    expect(withA.size).toBe(1);
    expect(original.size).toBe(0);
    expect(withA.withoutNode("missing" as NodeId)).toBe(withA);
    const removed = withA.withoutNode("a" as NodeId);
    expect(removed.size).toBe(0);
    expect(removed.get("a" as NodeId)).toBeUndefined();
  });

  it("the view rejects writes instead of silently corrupting a shared bucket", () => {
    const table = createNodeTable({ [rect("a").id]: rect("a") });
    expect(() => {
      // Intentionally exercise the runtime guard; the contract types the view as Readonly.
      (table.view as Record<string, SceneNode>)["a"] = rect("a");
    }).toThrow(TypeError);
    expect(() => {
      delete (table.view as Record<string, SceneNode>)["a"];
    }).toThrow(TypeError);
  });

  it("forEach visits every stored node exactly once", () => {
    const nodes = Array.from({ length: 5000 }, (_, i) => rect(`n${i}`));
    const record: Record<NodeId, SceneNode> = {};
    for (const node of nodes) record[node.id] = node;
    const seen: string[] = [];
    createNodeTable(record).forEach((id, node) => {
      seen.push(id);
      expect(node.id).toBe(id);
    });
    expect(seen.sort()).toEqual(nodes.map((n) => n.id).sort());
  });
});

describe("node-table/capability detection", () => {
  it("readNodeTable finds the capability on a table view and returns null for a plain record", () => {
    const table = createNodeTable({ [rect("a").id]: rect("a") });
    expect(readNodeTable(table.view)).toBe(table);
    expect(readNodeTable({ [rect("b").id]: rect("b") })).toBeNull();
    expect(readNodeTable(emptyDoc().nodes)).not.toBeNull();
    expect(NODE_TABLE in table.view).toBe(true);
    expect(NODE_TABLE in { [rect("b").id]: rect("b") }).toBe(false);
  });
});

describe("node-table/moveNode fast path", () => {
  it("rewrites through the table without touching siblings, for both table and plain records", () => {
    const a = rect("a");
    const b = rect("b");
    const record: Record<NodeId, SceneNode> = { [a.id]: a, [b.id]: b };
    const command = createMoveNodeCommand({
      nodeId: "a",
      from: IDENTITY,
      to: fromTranslation(25, -10),
    });

    const fromTable = command.apply({
      ...emptyDoc(),
      nodes: createNodeTable(record).view,
    });
    expect(fromTable.nodes[a.id]?.transform).toEqual(fromTranslation(25, -10));
    expect(readNodeTable(fromTable.nodes)).not.toBeNull();
    expect(fromTable.nodes[b.id]).toBe(b);

    const fromPlain = command.apply({ ...emptyDoc(), nodes: record });
    expect(fromPlain.nodes[a.id]?.transform).toEqual(fromTranslation(25, -10));
    expect(readNodeTable(fromPlain.nodes)).toBeNull();
    expect(fromPlain.nodes[b.id]).toBe(b);
  });
});

describe("node-table/traversal", () => {
  it("countStoredNodes is O(1) on a table-backed document and correct on a plain record", () => {
    const nodes = Array.from({ length: 3000 }, (_, i) => rect(`n${i}`));
    const record: Record<NodeId, SceneNode> = {};
    for (const node of nodes) record[node.id] = node;
    const table = createNodeTable(record);
    const doc = { ...emptyDoc(), nodes: table.view };
    expect(countStoredNodes(doc)).toBe(3000);
    expect(countStoredNodes({ ...doc, nodes: record })).toBe(3000);
  });

  it("forEachDocumentNode walks a table without materialising keys, and falls back on plain records", () => {
    const a = rect("a");
    const b = rect("b");
    const record: Record<NodeId, SceneNode> = { [a.id]: a, [b.id]: b };
    const table = createNodeTable(record);
    const doc = { ...emptyDoc(), nodes: table.view };
    const seenTable: string[] = [];
    forEachDocumentNode(doc, (id) => seenTable.push(id));
    expect(seenTable.sort()).toEqual(["a", "b"]);

    const seenPlain: string[] = [];
    forEachDocumentNode({ ...doc, nodes: record }, (id) => seenPlain.push(id));
    expect(seenPlain.sort()).toEqual(["a", "b"]);
  });
});
