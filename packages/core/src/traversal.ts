/**
 * Pure traversal helpers over the flattened document graph.
 *
 * Everything here is a pure function: it never mutates the document and never touches the DOM.
 * Services and the UI build their read models on top of these primitives.
 *
 * ## Why this is a graph walk, not a tree recursion
 *
 * Since schema v2 (ADR 0008) nodes live in ONE table (`DocumentModel.nodes`) and each parent holds
 * the ids of its children in paint order (`Layer.childIds`, `GroupNode.childIds`). Traversal is
 * therefore "follow ids through a table", which is what makes it iterative and cheap: no node
 * objects are copied, and a 200k-node file is a 200k-entry loop.
 *
 * Two consequences are load-bearing:
 *
 * - A missing id is *skipped*, never thrown on. Readers meet half-written and hostile files; a walk
 *   that throws would turn one dangling reference into "the editor cannot open this". Reporting is
 *   `validateDocument`'s job, not the traversal's.
 * - A cycle is cut by a visited set. `childIds` is authored data, so a corrupt file can reach a node
 *   twice; without the guard the walk would never terminate. Cutting at the second visit is the same
 *   answer the renderer needs (paint each node once).
 */

import type { Document, Layer, Mat2D, Node, NodeId, SceneNode } from "@stackits/shared-types";
import { isContainerNode, multiply, readNodeTable } from "@stackits/shared-types";

/** A node together with the context needed to address it. */
export interface NodeHit {
  readonly node: Node;
  readonly layerId: string;
  /** Ancestor ids from the layer root down to (but excluding) `node`. */
  readonly ancestors: readonly NodeId[];
  /** Depth inside the layer: 0 for a direct child of the layer. */
  readonly depth: number;
  /** Matrix composed from the layer transform and every ancestor group. */
  readonly worldTransform: Mat2D;
}

/** A plain id-keyed node lookup; the runtime `NodeTable` capability is named in shared-types. */
export type NodeLookup = Readonly<Record<NodeId, SceneNode>>;

/**
 * Visit every stored node exactly once, without enumerating a plain-record copy.
 *
 * When `doc.nodes` is a core-built table this walks its buckets directly (no `ownKeys` on the
 * read-only Proxy, which would be O(N) per call). A document reconstructed from disk has no table
 * capability, so it falls back to `Object.entries` on the plain record.
 */
export function forEachDocumentNode(
  doc: Document,
  visit: (id: NodeId, node: SceneNode) => void,
): void {
  const table = readNodeTable(doc.nodes);
  if (table !== null) {
    table.forEach(visit);
    return;
  }
  for (const [id, node] of Object.entries(doc.nodes) as Array<[NodeId, SceneNode]>) {
    visit(id, node);
  }
}

/**
 * Depth-first walk over every node in the document, in paint order.
 *
 * Iterative rather than recursive: a 200k-node file can produce a chain deep enough to overflow the
 * JS stack, and rule 8 forbids anything that can stall the UI. Layer order is document order, so the
 * generator's output is exactly the order a renderer paints in.
 */
export function* walkNodes(doc: Document): Generator<NodeHit> {
  for (const layer of doc.layers) {
    yield* walkLayer(layer, doc.nodes);
  }
}

/**
 * Depth-first walk over a single layer's nodes.
 *
 * @param layer - The layer whose `childIds` seed the walk.
 * @param nodes - The document's node table; ids absent from it are skipped.
 */
export function* walkLayer(layer: Layer, nodes: NodeLookup): Generator<NodeHit> {
  const stack: Array<{
    readonly node: SceneNode;
    readonly ancestors: readonly NodeId[];
    readonly depth: number;
    readonly parentTransform: Mat2D;
  }> = [];

  // Push backwards so the first child is visited first: the stack is LIFO, and paint order is the
  // order the user sees.
  for (let index = layer.childIds.length - 1; index >= 0; index -= 1) {
    const id = layer.childIds[index];
    if (id === undefined) continue;
    const node = nodes[id];
    if (node === undefined) continue;
    stack.push({ node, ancestors: [], depth: 0, parentTransform: layer.transform });
  }

  const visited = new Set<string>();

  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    const { node, ancestors, depth, parentTransform } = entry;

    // A corrupt file can list one node under two parents, or under itself. Painting it once is both
    // what the renderer needs and what stops this loop from running forever.
    if (visited.has(node.id)) continue;
    visited.add(node.id);

    const worldTransform = multiply(parentTransform, node.transform);
    yield { node, layerId: layer.id, ancestors, depth, worldTransform };

    if (isContainerNode(node)) {
      const childAncestors = [...ancestors, node.id];
      for (let index = node.childIds.length - 1; index >= 0; index -= 1) {
        const childId = node.childIds[index];
        if (childId === undefined) continue;
        const child = nodes[childId];
        if (child === undefined) continue;
        stack.push({
          node: child,
          ancestors: childAncestors,
          depth: depth + 1,
          parentTransform: worldTransform,
        });
      }
    }
  }
}

/**
 * Find one node by id, or `null`.
 *
 * O(1): the table is exactly what the flat model buys. The hit still carries the world transform,
 * which is why this composes rather than returning a bare node.
 */
export function findNode(doc: Document, id: NodeId): NodeHit | null {
  if (doc.nodes[id] === undefined) return null;
  for (const hit of walkNodes(doc)) {
    if (hit.node.id === id) return hit;
  }
  return null;
}

/** Count nodes without materialising an array — safe on 200k-node documents. */
export function countNodes(doc: Document): number {
  let total = 0;
  for (const _ of walkNodes(doc)) total += 1;
  return total;
}

/**
 * Count the entries in the node table, reachable or not.
 *
 * `countNodes` walks the graph and therefore only sees what a `childIds` chain reaches; this sees
 * everything stored. The two disagreeing is a defect (an orphaned node), which is why both exist.
 */
export function countStoredNodes(doc: Document): number {
  const table = readNodeTable(doc.nodes);
  return table === null ? Object.keys(doc.nodes).length : table.size;
}

/** Collect every reachable id in the document; used by the uniqueness invariant check. */
export function collectNodeIds(doc: Document): NodeId[] {
  const ids: NodeId[] = [];
  for (const hit of walkNodes(doc)) ids.push(hit.node.id);
  return ids;
}

/**
 * Rule 9 invariant: ids are unique across the whole document, layers included.
 *
 * @returns The duplicated ids, empty when the document is valid.
 */
export function findDuplicateIds(doc: Document): NodeId[] {
  const seen = new Set<string>();
  const duplicates = new Set<NodeId>();

  for (const layer of doc.layers) {
    if (seen.has(layer.id)) duplicates.add(layer.id as NodeId);
    seen.add(layer.id);
  }

  // The table's keys cannot repeat, so a duplicate here can only mean a stored node whose key and
  // whose `id` field disagree — which is why both are checked. `forEachDocumentNode` keeps this
  // O(N) over buckets instead of materialising an entries array through the Proxy's `ownKeys`.
  forEachDocumentNode(doc, (key, node) => {
    if (key !== node.id) duplicates.add(node.id);
    if (seen.has(node.id)) duplicates.add(node.id);
    seen.add(node.id);
  });

  return [...duplicates];
}
