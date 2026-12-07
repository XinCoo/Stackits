/**
 * Pure traversal helpers over the document tree.
 *
 * Everything here is a pure function: it never mutates the document and never touches the DOM.
 * Services and the UI build their read models on top of these primitives.
 */

import type { Document, GroupNode, Layer, Mat2D, Node, NodeId } from "@stackits/shared-types";
import { multiply } from "@stackits/shared-types";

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

/**
 * Depth-first walk over every node in the document, in paint order.
 *
 * Iterative rather than recursive: a 200k-node file can produce a tree deep enough to overflow
 * the JS stack, and rule 8 forbids anything that can stall the UI.
 */
export function* walkNodes(doc: Document): Generator<NodeHit> {
  for (const layer of doc.layers) {
    yield* walkLayer(layer);
  }
}

/** Depth-first walk over a single layer's nodes. */
export function* walkLayer(layer: Layer): Generator<NodeHit> {
  const stack: Array<{
    readonly node: Node;
    readonly ancestors: readonly NodeId[];
    readonly depth: number;
    readonly parentTransform: Mat2D;
  }> = [];

  // Push backwards so the first child is visited first.
  for (let i = layer.children.length - 1; i >= 0; i -= 1) {
    const child = layer.children[i];
    if (child === undefined) continue;
    stack.push({
      node: child,
      ancestors: [],
      depth: 0,
      parentTransform: layer.transform,
    });
  }

  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    const { node, ancestors, depth, parentTransform } = entry;
    const worldTransform = multiply(parentTransform, node.transform);
    yield { node, layerId: layer.id, ancestors, depth, worldTransform };

    if (isGroup(node)) {
      const childAncestors = [...ancestors, node.id];
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        const child = node.children[i];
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

/** Find one node by id, or `null`. */
export function findNode(doc: Document, id: NodeId): NodeHit | null {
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

/** Collect every id in the document; used by the uniqueness invariant check. */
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
    if (seen.has(layer.id)) duplicates.add(layer.id as unknown as NodeId);
    seen.add(layer.id);
  }
  for (const hit of walkNodes(doc)) {
    const id = hit.node.id;
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return [...duplicates];
}

function isGroup(node: Node): node is GroupNode {
  return node.kind === "group";
}
