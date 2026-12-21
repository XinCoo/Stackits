/**
 * S1-1.2 — core editing commands and undo stack.
 *
 * Every test uses the table-backed document produced by `createEmptyDocument` so the ADR 0009
 * capability path is exercised; one dedicated group rebuilds the same document from a plain record
 * to prove the spread fallback still works. Round-trip tests compare the full document by value —
 * structure, NodeIds, paint order and `originalD` must all come back identical.
 */
import { describe, expect, it } from "vitest";

import type {
  CanvasInfo,
  DocumentModel,
  GroupNode,
  NodeId,
  PathNode,
  RectNode,
  SceneNode,
} from "@stackits/shared-types";
import { IDENTITY, fromTranslation, readNodeTable } from "@stackits/shared-types";

import { createEmptyDocument } from "../src/model/create-empty-document.js";
import { createNodeTable } from "../src/model/node-table.js";
import {
  createAddNodeCommand,
  createMoveNodeCommand,
  createRemoveNodeCommand,
  createSetNodePropsCommand,
  History,
  isAddNodeCommand,
  isMoveNodeCommand,
  isRemoveNodeCommand,
  isSetNodePropsCommand,
  SharedHistory,
} from "../src/index.js";

const CANVAS: CanvasInfo = { width: 800, height: 600, background: null };
const LAYER = "layer-1";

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
    height: 20,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function path(id: string): PathNode {
  return {
    id: id as NodeId,
    kind: "path",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    d: "M0 0 L10 10",
    originalD: "M0 0 L10 10 Z",
    fill: "none",
    stroke: null,
    fillRule: "nonzero",
  };
}

function group(id: string, childIds: readonly NodeId[]): GroupNode {
  return {
    id: id as NodeId,
    kind: "group",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    childIds,
  };
}

/** Empty document with a deterministic layer id (the generated one uses a random suffix). */
function fresh(): DocumentModel {
  const doc = createEmptyDocument(CANVAS);
  const layer = { ...doc.layers[0]!, id: LAYER };
  return { ...doc, layers: [layer] };
}

/** Insert nodes into the layer of a table-backed document, preserving paint order. */
function withNodes(doc: DocumentModel, nodes: readonly SceneNode[]): DocumentModel {
  const record: Record<NodeId, SceneNode> = {};
  for (const node of nodes) record[node.id] = node;
  const table = createNodeTable(record);
  const layer = { ...doc.layers[0]!, childIds: nodes.map((n) => n.id) };
  return { ...doc, layers: [layer], nodes: table.view };
}

describe("commands/set-node-props (S1-1.2 AC1)", () => {
  it("apply writes the patch and revert restores every touched field", () => {
    const doc = withNodes(fresh(), [rect("a")]);
    const command = createSetNodePropsCommand({
      nodeId: "a",
      patch: { name: "Renamed", opacity: 0.5, width: 99 },
    });
    const after = command.apply(doc);
    expect(after.nodes["a" as NodeId]).toMatchObject({ name: "Renamed", opacity: 0.5, width: 99 });
    expect(doc.nodes["a" as NodeId]).toMatchObject({ opacity: 1, width: 10 });
    expect(command.revert(after)).toEqual(doc);
  });

  it("never writes identity fields or originalD even when the caller supplies them", () => {
    const doc = withNodes(fresh(), [path("p")]);
    const command = createSetNodePropsCommand({
      nodeId: "p",
      // Deliberately pass forbidden fields through an untyped object (the runtime filter is the gate).
      patch: { d: "M9 9", id: "hacked", kind: "rect", parentId: "x", originalD: "M0 0" } as never,
    });
    const after = command.apply(doc);
    const node = after.nodes["p" as NodeId]!;
    expect(node.id).toBe("p");
    expect(node.kind).toBe("path");
    expect(node.parentId).toBeNull();
    // originalD is provenance and must be byte-identical (rule 4).
    expect((node as PathNode).originalD).toBe("M0 0 L10 10 Z");
    expect((node as PathNode).d).toBe("M9 9");
  });

  it("two consecutive patches on one node merge into a single undo step", () => {
    const history = new History(fresh());
    const doc = history.execute(
      createAddNodeCommand({ node: rect("a"), parent: { parentId: null, layerId: LAYER } }),
    );
    const one = createSetNodePropsCommand({ nodeId: "a", patch: { opacity: 0.8 } });
    const two = createSetNodePropsCommand({ nodeId: "a", patch: { width: 42 } });
    history.execute(one);
    history.execute(two);
    expect(history.depth).toBe(2); // add + one merged set-props
    expect(history.current.nodes["a" as NodeId]).toMatchObject({ opacity: 0.8, width: 42 });
    history.undo();
    // The single undo restores both fields (the merged command kept the earliest before-state).
    expect(history.current.nodes["a" as NodeId]).toMatchObject({ opacity: 1, width: 10 });
    expect(doc).toBeDefined();
  });

  it("is a no-op for an unknown node id", () => {
    const doc = fresh();
    const command = createSetNodePropsCommand({ nodeId: "missing", patch: { opacity: 0 } });
    expect(command.apply(doc)).toBe(doc);
    expect(command.revert(doc)).toBe(doc);
  });

  it("is recognized by its structural guard", () => {
    expect(isSetNodePropsCommand(createSetNodePropsCommand({ nodeId: "a", patch: {} }))).toBe(true);
    expect(
      isSetNodePropsCommand(createMoveNodeCommand({ nodeId: "a", from: IDENTITY, to: IDENTITY })),
    ).toBe(false);
  });
});

describe("commands/add-node (S1-1.2 AC1)", () => {
  it("inserts at the requested paint-order index and reverts exactly", () => {
    const doc = withNodes(fresh(), [rect("a"), rect("b")]);
    const command = createAddNodeCommand({
      node: rect("x"),
      parent: { parentId: null, layerId: LAYER },
      index: 1,
    });
    const after = command.apply(doc);
    expect(after.layers[0]!.childIds).toEqual(["a", "x", "b"]);
    expect(after.nodes["x" as NodeId]).toBeDefined();
    expect(command.revert(after)).toEqual(doc);
  });

  it("appends when no index is given and is a no-op for a stale container", () => {
    const doc = fresh();
    const ok = createAddNodeCommand({
      node: rect("a"),
      parent: { parentId: null, layerId: LAYER },
    });
    expect(ok.apply(doc).layers[0]!.childIds).toEqual(["a"]);
    const stale = createAddNodeCommand({
      node: rect("b"),
      parent: { parentId: null, layerId: "nope" },
    });
    expect(stale.apply(doc)).toBe(doc);
  });

  it("is recognized by its structural guard", () => {
    expect(
      isAddNodeCommand(
        createAddNodeCommand({ node: rect("a"), parent: { parentId: null, layerId: LAYER } }),
      ),
    ).toBe(true);
    expect(isAddNodeCommand(createRemoveNodeCommand({ nodeId: "a" }))).toBe(false);
  });
});

describe("commands/remove-node (S1-1.2 AC1)", () => {
  it("removes a node and restores its paint-order position on undo", () => {
    const doc = withNodes(fresh(), [rect("a"), rect("b"), rect("c")]);
    const command = createRemoveNodeCommand({ nodeId: "b" });
    const after = command.apply(doc);
    expect(after.layers[0]!.childIds).toEqual(["a", "c"]);
    expect(after.nodes["b" as NodeId]).toBeUndefined();
    expect(command.revert(after)).toEqual(doc);
  });

  it("is a no-op for an unknown node id", () => {
    const doc = fresh();
    const command = createRemoveNodeCommand({ nodeId: "missing" });
    expect(command.apply(doc)).toBe(doc);
    expect(command.revert(doc)).toBe(doc);
  });

  it("is recognized by its structural guard", () => {
    expect(isRemoveNodeCommand(createRemoveNodeCommand({ nodeId: "a" }))).toBe(true);
    expect(
      isRemoveNodeCommand(createMoveNodeCommand({ nodeId: "a", from: IDENTITY, to: IDENTITY })),
    ).toBe(false);
  });
});

describe("commands/move-node (S1-1.2 AC1, D3-A)", () => {
  it("round-trips a transform-only move", () => {
    const doc = withNodes(fresh(), [rect("a")]);
    const to = fromTranslation(12, 7);
    const command = createMoveNodeCommand({ nodeId: "a", from: IDENTITY, to });
    const after = command.apply(doc);
    expect(after.nodes["a" as NodeId]!.transform).toEqual(to);
    expect(command.revert(after)).toEqual(doc);
  });

  it("merges consecutive transform moves of the same node", () => {
    const history = new History(withNodes(fresh(), [rect("a")]));
    history.execute(
      createMoveNodeCommand({ nodeId: "a", from: IDENTITY, to: fromTranslation(1, 0) }),
    );
    history.execute(
      createMoveNodeCommand({
        nodeId: "a",
        from: fromTranslation(1, 0),
        to: fromTranslation(5, 0),
      }),
    );
    expect(history.depth).toBe(1);
    expect(history.current.nodes["a" as NodeId]!.transform).toEqual(fromTranslation(5, 0));
  });

  it("reparents into a group and restores parentId, paint order and transform on undo", () => {
    const doc = withNodes(fresh(), [rect("a"), rect("b"), group("g", ["a"] as NodeId[])]);
    // 'a' is parented to group g (so it lives ONLY in g's childIds); 'b' and 'g' live in the layer.
    // Building a consistent starting state matters: a node may appear in exactly one container.
    const parented = {
      ...doc,
      layers: [{ ...doc.layers[0]!, childIds: ["b", "g"] as NodeId[] }],
      nodes: {
        ...doc.nodes,
        ["a" as NodeId]: { ...doc.nodes["a" as NodeId]!, parentId: "g" as NodeId },
      },
    };
    const command = createMoveNodeCommand({
      nodeId: "a",
      from: IDENTITY,
      to: fromTranslation(3, 4),
      parentChange: {
        from: { parentId: "g" as NodeId, layerId: LAYER },
        to: { parentId: null, layerId: LAYER },
      },
    });
    const after = command.apply(parented);
    expect(after.nodes["a" as NodeId]!.parentId).toBeNull();
    expect((after.nodes["g" as NodeId] as GroupNode).childIds).not.toContain("a");
    expect(after.layers[0]!.childIds).toContain("a");
    expect(command.revert(after)).toEqual(parented);
  });

  it("never merges a reparent, even for the same node", () => {
    const a = createMoveNodeCommand({
      nodeId: "a",
      from: IDENTITY,
      to: fromTranslation(1, 0),
      parentChange: {
        from: { parentId: null, layerId: LAYER },
        to: { parentId: "g" as NodeId, layerId: LAYER },
      },
    });
    const b = createMoveNodeCommand({
      nodeId: "a",
      from: fromTranslation(1, 0),
      to: fromTranslation(2, 0),
    });
    expect(a.merge?.(b)).toBeNull();
    expect(b.merge?.(a)).toBeNull();
  });

  it("is recognized by its structural guard", () => {
    expect(
      isMoveNodeCommand(createMoveNodeCommand({ nodeId: "a", from: IDENTITY, to: IDENTITY })),
    ).toBe(true);
    expect(isMoveNodeCommand(createRemoveNodeCommand({ nodeId: "a" }))).toBe(false);
  });
});

describe("commands/history adapter (S1-1.2 D1-A/D2-A)", () => {
  it("push is an alias for execute and keeps the same document", () => {
    const doc = withNodes(fresh(), [rect("a")]);
    const history = new History(doc);
    const pushed = history.push(
      createSetNodePropsCommand({ nodeId: "a", patch: { opacity: 0.3 } }),
    );
    expect(pushed.nodes["a" as NodeId]!.opacity).toBe(0.3);
    expect(history.current).toBe(pushed);
    expect(history.undo().document).toEqual(doc);
  });

  it("is the same engine as the shared-types History (re-export, not a fork)", () => {
    expect(SharedHistory).toBeDefined();
    expect(new History(fresh())).toBeInstanceOf(SharedHistory);
  });

  it("rejects an empty undo/redo with a stable reason", () => {
    const history = new History(fresh());
    expect(history.undo()).toMatchObject({ ok: false, reason: "empty-undo" });
    expect(history.redo()).toMatchObject({ ok: false, reason: "empty-redo" });
  });

  it("clears the redo branch after a new edit", () => {
    const history = new History(fresh());
    history.push(
      createAddNodeCommand({ node: rect("a"), parent: { parentId: null, layerId: LAYER } }),
    );
    history.undo();
    expect(history.canRedo()).toBe(true);
    history.push(
      createAddNodeCommand({ node: rect("b"), parent: { parentId: null, layerId: LAYER } }),
    );
    expect(history.canRedo()).toBe(false);
  });

  it("refuses re-entrant execution", () => {
    const history = new History(fresh());
    const reentrant = {
      id: "reentrant",
      label: "reentrant",
      mergeKey: "reentrant",
      apply: () =>
        history.execute(
          createAddNodeCommand({ node: rect("z"), parent: { parentId: null, layerId: LAYER } }),
        ),
      revert: (document: DocumentModel) => document,
    };
    expect(() => history.execute(reentrant)).toThrow(/not re-entrant/);
  });

  it("keeps at most 200 undo entries", () => {
    const history = new History(fresh());
    for (let i = 0; i < 205; i += 1) {
      history.push(createSetNodePropsCommand({ nodeId: `n${i}`, patch: { opacity: 0.5 } }));
    }
    expect(history.depth).toBe(200);
  });
});

describe("commands/plain-record fallback (S1-1.2 AC1)", () => {
  it("works on a document reconstructed from disk (no table capability)", () => {
    const tableDoc = withNodes(fresh(), [rect("a"), rect("b")]);
    const plain: DocumentModel = {
      ...tableDoc,
      nodes: Object.fromEntries(
        Object.entries(tableDoc.nodes).map(([id, node]) => [id, { ...node }]),
      ),
    };
    expect(readNodeTable(plain.nodes)).toBeNull();

    const command = createRemoveNodeCommand({ nodeId: "a" });
    const after = command.apply(plain);
    expect(after.layers[0]!.childIds).toEqual(["b"]);
    expect(after.nodes["a" as NodeId]).toBeUndefined();
    expect(command.revert(after)).toEqual(plain);
  });
});

describe("commands/read-only view (S1-1.2 AC2)", () => {
  it("mutating a node-table view throws TypeError and leaves the table unchanged", () => {
    const doc = withNodes(fresh(), [rect("a")]);
    const table = readNodeTable(doc.nodes)!;
    expect(() => {
      (table.view as unknown as Record<string, unknown>)["injected"] = rect("injected");
    }).toThrow(TypeError);
    expect(table.size).toBe(1);
  });
});
