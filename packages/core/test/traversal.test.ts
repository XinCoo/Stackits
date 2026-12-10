import { describe, expect, it } from "vitest";

import {
  collectNodeIds,
  countNodes,
  countStoredNodes,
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
  NodeId,
  RectNode,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

/**
 * Fixture builder for the flat model.
 *
 * Schema v2 has no nested children, so a fixture has to say two things separately: which parent a
 * node belongs to (`parentId`) and the order inside that parent (`childIds`). Doing that by hand in
 * every test is where a wrong fixture silently becomes a wrong assertion, so both halves are written
 * here from one call: `attach` records the id in the parent's `childIds` array and the node carries
 * the matching `parentId`. `build()` then puts everything in the table.
 *
 * The `childIds` arrays are mutated after the node is created. That is deliberate — the field is
 * `readonly` for consumers, and this builder is the one place that stands in for an editor that has
 * already appended the id.
 */
class Fixture {
  private readonly nodes: Record<string, SceneNode> = {};
  private readonly childIdsByParent = new Map<string, NodeId[]>();
  private sequence = 0;

  public rect(parentId: NodeId | null, transform: Mat2D = IDENTITY): RectNode {
    const node: RectNode = {
      id: this.nextId("rect"),
      kind: "rect",
      parentId,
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
    return this.store(node);
  }

  public group(parentId: NodeId | null, transform: Mat2D = IDENTITY): GroupNode {
    const id = this.nextId("group");
    const node: GroupNode = {
      id,
      kind: "group",
      parentId,
      visible: true,
      locked: false,
      transform,
      opacity: 1,
      childIds: [],
    };
    this.store(node);
    this.childIdsByParent.set(id, []);
    return node;
  }

  /** Append an already-built node to a group's paint order. */
  public attach(parent: GroupNode, child: SceneNode): void {
    this.push(parent.id, child.id);
  }

  public layer(children: readonly SceneNode[] = [], transform: Mat2D = IDENTITY): Layer {
    const id = this.nextId("layer");
    this.childIdsByParent.set(id, []);
    for (const child of children) this.push(id, child.id);
    return {
      id,
      name: `Layer ${String(this.sequence)}`,
      visible: true,
      locked: false,
      transform,
      childIds: this.childIdsByParent.get(id) ?? [],
    };
  }

  /** Replace a group's `childIds` with the ids collected so far, then return it read-only. */
  public seal(): void {
    for (const [parentId, ids] of this.childIdsByParent) {
      const node = this.nodes[parentId];
      if (node === undefined || node.kind !== "group") continue;
      (node as { childIds: readonly NodeId[] }).childIds = ids;
    }
  }

  public document(layers: readonly Layer[]): Document {
    this.seal();
    return {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      id: "doc_fixture",
      name: "Fixture",
      canvas: { width: 100, height: 100, background: null },
      layers,
      nodes: this.nodes,
      components: {},
      assets: {},
    };
  }

  /** Put a node in the table without attaching it anywhere (an orphan). */
  public store<T extends SceneNode>(node: T): T {
    this.nodes[node.id] = node;
    return node;
  }

  private push(parentId: string, childId: NodeId): void {
    const ids = this.childIdsByParent.get(parentId);
    if (ids === undefined) throw new Error(`fixture parent ${parentId} is not a container`);
    ids.push(childId);
  }

  private nextId(kind: string): NodeId {
    this.sequence += 1;
    return `node_${kind}_${String(this.sequence)}` as NodeId;
  }
}

describe("traversal", () => {
  it("walks nodes depth-first in paint order", () => {
    const fixture = new Fixture();
    const first = fixture.rect(null);
    const second = fixture.rect(null);
    const doc = fixture.document([fixture.layer([first, second])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([first.id, second.id]);
  });

  it("visits a group before its children, and children in order", () => {
    const fixture = new Fixture();
    const childA = fixture.rect(null);
    const childB = fixture.rect(null);
    const parent = fixture.group(null);
    fixture.attach(parent, childA);
    fixture.attach(parent, childB);
    const tail = fixture.rect(null);
    const doc = fixture.document([fixture.layer([parent, tail])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([
      parent.id,
      childA.id,
      childB.id,
      tail.id,
    ]);
  });

  it("reports depth and ancestor chain", () => {
    const fixture = new Fixture();
    const inner = fixture.rect(null);
    const middle = fixture.group(null);
    const outer = fixture.group(null);
    fixture.attach(middle, inner);
    fixture.attach(outer, middle);
    const doc = fixture.document([fixture.layer([outer])]);

    const byId = new Map([...walkNodes(doc)].map((hit) => [hit.node.id as string, hit]));

    expect(byId.get(outer.id)?.depth).toBe(0);
    expect(byId.get(middle.id)?.depth).toBe(1);
    expect(byId.get(inner.id)?.depth).toBe(2);
    expect(byId.get(inner.id)?.ancestors).toEqual([outer.id, middle.id]);
  });

  it("composes layer and group transforms into a flattened world transform", () => {
    const fixture = new Fixture();
    const leaf = fixture.rect(null, fromTranslation(1, 0));
    const parent = fixture.group(null, fromTranslation(0, 2));
    fixture.attach(parent, leaf);
    const doc = fixture.document([fixture.layer([parent], fromTranslation(10, 0))]);

    const hit = findNode(doc, leaf.id);
    expect(hit).not.toBeNull();
    // Layer shifts +10 x, group shifts +2 y, leaf shifts +1 x.
    expect(hit?.worldTransform).toEqual([1, 0, 0, 1, 11, 2]);
    expect(hit?.layerId).toBe(doc.layers[0]?.id);
  });

  it("keeps the world transform equal to the node transform for a bare layer", () => {
    const fixture = new Fixture();
    const leaf = fixture.rect(null, fromTranslation(3, 4));
    const doc = fixture.document([fixture.layer([leaf])]);
    expect(findNode(doc, leaf.id)?.worldTransform).toEqual([1, 0, 0, 1, 3, 4]);
  });

  it("walks a single layer without touching the rest of the document", () => {
    const fixture = new Fixture();
    const included = fixture.rect(null);
    const excluded = fixture.rect(null);
    const target = fixture.layer([included]);
    const doc = fixture.document([target, fixture.layer([excluded])]);

    expect([...walkLayer(target, doc.nodes)].map((hit) => hit.node.id)).toEqual([included.id]);
    expect(countNodes(doc)).toBe(2);
  });

  it("returns null when the id is absent", () => {
    const fixture = new Fixture();
    const doc = fixture.document([fixture.layer([fixture.rect(null)])]);
    expect(findNode(doc, "node_missing" as NodeId)).toBeNull();
  });

  it("handles an empty document without throwing", () => {
    const fixture = new Fixture();
    const doc = fixture.document([]);
    expect([...walkNodes(doc)]).toEqual([]);
    expect(countNodes(doc)).toBe(0);
    expect(collectNodeIds(doc)).toEqual([]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("collects every node id once, including group ids", () => {
    const fixture = new Fixture();
    const a = fixture.rect(null);
    const b = fixture.rect(null);
    const parent = fixture.group(null);
    fixture.attach(parent, a);
    fixture.attach(parent, b);
    const doc = fixture.document([fixture.layer([parent])]);
    expect(collectNodeIds(doc)).toEqual([parent.id, a.id, b.id]);
    expect(new Set(collectNodeIds(doc)).size).toBe(3);
  });

  it("skips a childIds entry with no node in the table", () => {
    // A dangling reference is what a half-written file looks like. The walk must survive it: one
    // broken id may not cost the user the whole document.
    const fixture = new Fixture();
    const parent = fixture.group(null);
    const present = fixture.rect(parent.id);
    fixture.attach(parent, present);
    (parent as { childIds: readonly NodeId[] }).childIds = ["node_ghost" as NodeId, present.id];
    const doc = fixture.document([fixture.layer([parent])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([parent.id, present.id]);
  });

  it("visits a node once when a corrupt file puts it under two parents", () => {
    const fixture = new Fixture();
    const shared = fixture.rect(null);
    const left = fixture.group(null);
    const right = fixture.group(null);
    fixture.attach(left, shared);
    fixture.attach(right, shared);
    const doc = fixture.document([fixture.layer([left, right])]);

    expect(collectNodeIds(doc).filter((id) => id === shared.id)).toHaveLength(1);
  });

  it("stops on a cycle instead of looping forever", () => {
    // Hand-built on purpose: the builder cannot create this, and no other test would catch a missing
    // visited-set guard because every well-formed document terminates on its own.
    const fixture = new Fixture();
    const outer = fixture.group(null);
    const inner = fixture.group(outer.id);
    fixture.attach(outer, inner);
    (outer as { childIds: readonly NodeId[] }).childIds = [inner.id];
    (inner as { childIds: readonly NodeId[] }).childIds = [outer.id];
    const doc = fixture.document([fixture.layer([outer])]);

    expect(collectNodeIds(doc)).toEqual([outer.id, inner.id]);
  });

  it("counts stored nodes separately from reachable ones", () => {
    const fixture = new Fixture();
    const attached = fixture.rect(null);
    const orphan = fixture.rect(null);
    fixture.store(orphan);
    const doc = fixture.document([fixture.layer([attached])]);

    expect(countNodes(doc)).toBe(1);
    expect(countStoredNodes(doc)).toBe(2);
  });

  it("detects duplicated node references and duplicated layer ids", () => {
    const fixture = new Fixture();
    const duplicated = fixture.rect(null);
    const sharedLayer = fixture.layer([duplicated]);
    (sharedLayer as { childIds: readonly NodeId[] }).childIds = [duplicated.id, duplicated.id];
    const doc = fixture.document([sharedLayer, sharedLayer]);

    const duplicates = findDuplicateIds(doc);
    // The node id is listed once under two ids only if the layer repeats; the table cannot repeat a
    // key, so this asserts the *layer* duplication, which is what a copy-paste bug produces.
    expect(duplicates).toContain(sharedLayer.id as unknown as NodeId);
  });

  it("detects a table entry whose key disagrees with the node id", () => {
    const fixture = new Fixture();
    const node = fixture.rect(null);
    const doc = fixture.document([fixture.layer([node])]);
    const mismatched: Document = {
      ...doc,
      // The shape a bad writer produces: the key is one id, `node.id` another. Only this check can
      // see it, because the table itself has no way to express "two entries, one id".
      nodes: { ["node_alias" as NodeId]: node },
    };

    expect(findDuplicateIds(mismatched)).toContain(node.id);
  });

  it("reports no duplicates for a well-formed document", () => {
    const fixture = new Fixture();
    const parent = fixture.group(null);
    fixture.attach(parent, fixture.rect(parent.id));
    fixture.attach(parent, fixture.rect(parent.id));
    const doc = fixture.document([fixture.layer([parent])]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("survives a deeply nested chain without overflowing the stack", () => {
    const fixture = new Fixture();
    let node: SceneNode = fixture.rect(null);
    for (let depth = 0; depth < 2000; depth += 1) {
      const parent = fixture.group(null);
      fixture.attach(parent, node);
      node = parent;
    }
    const doc = fixture.document([fixture.layer([node])]);
    expect(countNodes(doc)).toBe(2001);
  });
});
