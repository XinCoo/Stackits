import { describe, expect, it } from "vitest";

import type { DocumentModel, Layer, RectNode, SceneNode } from "@stackits/shared-types";
import {
  createMoveNodeCommand,
  DOCUMENT_SCHEMA_VERSION,
  fromTranslation,
  History,
  IDENTITY,
  isMoveNodeCommand,
} from "@stackits/shared-types";

function rect(id: string, transform = IDENTITY, parentId: string | null = null): RectNode {
  return {
    id: id as RectNode["id"],
    kind: "rect",
    parentId: parentId as RectNode["id"] | null,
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

/**
 * Build a schema-v2 document from nodes in paint order.
 *
 * The table and the layer's `childIds` are derived from the same array, so a test can never
 * accidentally describe a node that exists but is unreachable, or a reference to a node that does
 * not exist (that shape is covered by `validateDocument`'s own tests, not here).
 */
function document(nodes: readonly SceneNode[]): DocumentModel {
  const table: Record<string, SceneNode> = {};
  for (const node of nodes) table[node.id] = node;

  const layer: Layer = {
    id: "layer-1",
    name: "Layer 1",
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: nodes.filter((node) => node.parentId === null).map((node) => node.id),
  };
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc-1",
    name: "Test",
    canvas: { width: 800, height: 600, background: null },
    layers: [layer],
    nodes: table as DocumentModel["nodes"],
    components: {},
    assets: {},
  };
}

/** Resolve a node by id, failing loudly: a silently missing node would make a test vacuously pass. */
function nodeById(doc: DocumentModel, id: string): SceneNode {
  const node = doc.nodes[id as SceneNode["id"]];
  if (node === undefined) throw new Error(`test document has no node ${id}`);
  return node;
}

/** The first node a renderer would paint in layer 0. */
function firstNode(doc: DocumentModel): SceneNode {
  const layer = doc.layers[0];
  if (layer === undefined) throw new Error("test document has no layer");
  const firstId = layer.childIds[0];
  if (firstId === undefined) throw new Error("test layer is empty");
  return nodeById(doc, firstId);
}

const MOVED = fromTranslation(25, -10);

describe("commands/createMoveNodeCommand", () => {
  it("applies the new transform", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.apply(document([rect("n1")]));
    expect(firstNode(after).transform).toEqual(MOVED);
  });

  it("reverts to the previous transform", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.revert(document([rect("n1", MOVED)]));
    expect(firstNode(after).transform).toEqual(IDENTITY);
  });

  it("does not mutate the node it replaces", () => {
    const node = rect("n1");
    const doc = document([node]);
    createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }).apply(doc);
    expect(node.transform).toEqual(IDENTITY);
  });

  it("leaves other nodes untouched", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.apply(document([rect("n1"), rect("n2")]));
    expect(nodeById(after, "n2").transform).toEqual(IDENTITY);
  });

  it("finds a node nested inside a group", () => {
    const group: SceneNode = {
      id: "g1" as SceneNode["id"],
      kind: "group",
      parentId: null,
      visible: true,
      locked: false,
      transform: IDENTITY,
      opacity: 1,
      childIds: ["deep" as SceneNode["id"]],
    };
    const command = createMoveNodeCommand({ nodeId: "deep", from: IDENTITY, to: MOVED });
    const after = command.apply(document([group, rect("deep", IDENTITY, "g1")]));
    const container = firstNode(after);
    expect(container.kind).toBe("group");
    // A group's children are reached through the table, exactly as a renderer reaches them: this is
    // the regression guard for "the table has the node but the lookup still goes through a tree".
    expect(nodeById(after, "deep").transform).toEqual(MOVED);
  });

  it("relabels when a label is supplied", () => {
    const command = createMoveNodeCommand({
      nodeId: "n1",
      from: IDENTITY,
      to: MOVED,
      label: "Nudge",
    });
    expect(command.label).toBe("Nudge");
  });

  it("defaults the label", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    expect(command.label).toBe("Move node");
  });

  it("uses the node id as its merge key", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    expect(command.mergeKey).toBe("move:n1");
  });

  it("merges a second move of the same node", () => {
    const first = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const second = createMoveNodeCommand({ nodeId: "n1", from: MOVED, to: IDENTITY });
    const merged = first.merge?.(second);
    expect(merged).not.toBeNull();
    if (merged === null || merged === undefined) return;
    // The narrowed type is what lets the test read the endpoints; without `isMoveNodeCommand`
    // exported this assertion would need a cast, which is exactly what the merge logic avoids.
    expect(isMoveNodeCommand(merged)).toBe(true);
    if (!isMoveNodeCommand(merged)) return;
    expect(merged.from).toEqual(IDENTITY);
    expect(merged.to).toEqual(IDENTITY);
  });

  it("refuses to merge a move of a different node", () => {
    const first = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const second = createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED });
    expect(first.merge?.(second)).toBeNull();
  });
});

describe("commands/History", () => {
  it("starts at the initial document with an empty stack", () => {
    const history = new History(document([]));
    expect(history.depth).toBe(0);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });

  it("reports no undo label on an empty stack", () => {
    expect(new History(document([])).undoLabel()).toBeNull();
  });

  it("reports no redo label on an empty stack", () => {
    expect(new History(document([])).redoLabel()).toBeNull();
  });

  it("applies a command and grows the stack", () => {
    const history = new History(document([rect("n1")]));
    const after = history.execute(
      createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }),
    );
    expect(firstNode(after).transform).toEqual(MOVED);
    expect(history.depth).toBe(1);
    expect(history.canUndo()).toBe(true);
  });

  it("exposes the undo label of the newest command", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(history.undoLabel()).toBe("Move node");
  });

  it("undoes back to the original document", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    const result = history.undo();
    expect(result.ok).toBe(true);
    expect(firstNode(result.document).transform).toEqual(IDENTITY);
    expect(history.canRedo()).toBe(true);
  });

  it("redoes an undone command", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    const result = history.redo();
    expect(result.ok).toBe(true);
    expect(firstNode(result.document).transform).toEqual(MOVED);
  });

  it("refuses to undo an empty stack", () => {
    const result = new History(document([])).undo();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("empty-undo");
  });

  it("refuses to redo an empty stack", () => {
    const result = new History(document([])).redo();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("empty-redo");
  });

  it("drops the redo branch when a new edit arrives", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: IDENTITY }));
    expect(history.canRedo()).toBe(false);
  });

  it("merges consecutive moves of the same node into one entry", () => {
    const history = new History(document([rect("n1")]));
    const step = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: fromTranslation(1, 0) });
    const finish = createMoveNodeCommand({
      nodeId: "n1",
      from: fromTranslation(1, 0),
      to: fromTranslation(2, 0),
    });
    history.execute(step);
    history.execute(finish);
    expect(history.depth).toBe(1);
    const undone = history.undo();
    expect(firstNode(undone.document).transform).toEqual(IDENTITY);
  });

  it("keeps moves of different nodes as separate entries", () => {
    const history = new History(document([rect("n1"), rect("n2")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.execute(createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED }));
    expect(history.depth).toBe(2);
  });

  it("enforces the configured limit by dropping the oldest entries", () => {
    const history = new History(document([rect("n1"), rect("n2")]), { limit: 2 });
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.execute(createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED }));
    history.execute(
      createMoveNodeCommand({ nodeId: "n1", from: MOVED, to: fromTranslation(1, 1) }),
    );
    expect(history.depth).toBe(2);
  });

  it("notifies subscribers on execute", () => {
    const history = new History(document([rect("n1")]));
    const seen: DocumentModel[] = [];
    history.subscribe((doc) => {
      seen.push(doc);
    });
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(seen).toHaveLength(1);
    const latest = seen[0];
    if (latest === undefined) throw new Error("subscriber was never called");
    expect(firstNode(latest).transform).toEqual(MOVED);
  });

  it("stops notifying after unsubscribe", () => {
    const history = new History(document([rect("n1")]));
    let calls = 0;
    const unsubscribe = history.subscribe(() => {
      calls += 1;
    });
    unsubscribe();
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(calls).toBe(0);
  });

  it("resets the document and clears both stacks", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    history.reset(document([]));
    expect(history.depth).toBe(0);
    expect(history.canRedo()).toBe(false);
    expect(history.current.layers).toHaveLength(1);
  });

  it("throws when a command executes the history re-entrantly", () => {
    const history = new History(document([rect("n1")]));
    const bad = {
      id: "bad",
      label: "Bad",
      mergeKey: "bad",
      apply: (doc: DocumentModel): DocumentModel => {
        history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
        return doc;
      },
      revert: (doc: DocumentModel): DocumentModel => doc,
    };
    expect(() => history.execute(bad)).toThrow(/not re-entrant/);
  });

  it("keeps the document unchanged when a command throws", () => {
    const history = new History(document([rect("n1")]));
    const before = history.current;
    const failing = {
      id: "boom",
      label: "Boom",
      mergeKey: "boom",
      apply: (): DocumentModel => {
        throw new Error("command failed");
      },
      revert: (doc: DocumentModel): DocumentModel => doc,
    };
    expect(() => history.execute(failing)).toThrow("command failed");
    expect(history.current).toBe(before);
    expect(history.depth).toBe(0);
  });
});
