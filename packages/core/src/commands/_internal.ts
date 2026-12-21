/**
 * Internal helpers shared by the structural editing commands (S1-1.2).
 *
 * Every node write goes through the ADR 0009 capability: a core-built table copies exactly one
 * 512-bucket, while a document reconstructed from disk (no capability) falls back to a plain-record
 * spread that preserves the pre-S0-4.1b behaviour. Nothing here ever `structuredClone`s the document —
 * undo must stay O(1) at 200 000 nodes, which is the whole point of storing commands, not snapshots.
 *
 * @module core/commands/_internal
 */
import type { DocumentModel, NodeId, SceneNode } from "@stackits/shared-types";
import { isContainerNode, readNodeTable } from "@stackits/shared-types";

/** A pending node write. `node: null` deletes the entry. */
export interface NodeWrite {
  readonly id: NodeId;
  readonly node: SceneNode | null;
}

/**
 * Where a node sits: a layer (parentId is null) or a container node (group/svg).
 *
 * A layer is not a node, so a layer-owned node has `parentId === null` (document.ts invariant);
 * the layer is recorded separately. A container-owned node carries the container's id in `parentId`.
 */
export interface ParentRef {
  readonly parentId: NodeId | null;
  readonly layerId: string;
}

/**
 * Apply a batch of node writes in one pass, using the table capability when present.
 *
 * Table writes chain on the same table so multiple nodes in one command are written to the same
 * immutable table view; a plain record is spread once and mutated on the copy.
 */
export function applyNodeWrites(doc: DocumentModel, writes: readonly NodeWrite[]): DocumentModel {
  const table = readNodeTable(doc.nodes);
  if (table !== null) {
    let next = table;
    for (const write of writes) {
      next = write.node === null ? next.withoutNode(write.id) : next.withNode(write.id, write.node);
    }
    return { ...doc, nodes: next.view };
  }
  const record: Record<NodeId, SceneNode> = { ...doc.nodes };
  for (const write of writes) {
    if (write.node === null) {
      delete record[write.id];
    } else {
      record[write.id] = write.node;
    }
  }
  return { ...doc, nodes: record };
}

/** Resolve a parent reference to its `childIds`, or `null` when the reference is stale. */
export function childIdsOf(doc: DocumentModel, ref: ParentRef): readonly NodeId[] | null {
  if (ref.parentId === null) {
    const layer = doc.layers.find((candidate) => candidate.id === ref.layerId);
    return layer?.childIds ?? null;
  }
  const node = doc.nodes[ref.parentId];
  if (node === undefined || !isContainerNode(node)) return null;
  return node.childIds;
}

/**
 * Write a container's `childIds`.
 *
 * A layer is a document field (cheap array replace); a container node is itself a table entry, so it
 * is written through {@link applyNodeWrites} to keep the capability path intact.
 */
export function writeChildIds(
  doc: DocumentModel,
  ref: ParentRef,
  childIds: readonly NodeId[],
): DocumentModel {
  if (ref.parentId === null) {
    let changed = false;
    const layers = doc.layers.map((layer) => {
      if (layer.id !== ref.layerId || layer.childIds === childIds) return layer;
      changed = true;
      return { ...layer, childIds };
    });
    return changed ? { ...doc, layers } : doc;
  }
  const node = doc.nodes[ref.parentId];
  if (node === undefined || !isContainerNode(node)) return doc;
  return applyNodeWrites(doc, [{ id: ref.parentId, node: { ...node, childIds } }]);
}

/** Insert an id into a paint-order list at `index` (clamped; default append). */
export function insertChildId(
  childIds: readonly NodeId[],
  id: NodeId,
  index?: number,
): readonly NodeId[] {
  const at = index === undefined ? childIds.length : Math.max(0, Math.min(index, childIds.length));
  if (childIds[at] === id && childIds.indexOf(id) === at) return childIds;
  const next = childIds.filter((candidate) => candidate !== id);
  const adjusted = Math.min(at, next.length);
  next.splice(adjusted, 0, id);
  return next;
}

/** Remove the first occurrence of an id from a paint-order list. */
export function removeChildId(childIds: readonly NodeId[], id: NodeId): readonly NodeId[] {
  const index = childIds.indexOf(id);
  if (index === -1) return childIds;
  const next = childIds.slice();
  next.splice(index, 1);
  return next;
}

/** Find the layer that owns a node id, walking up container ancestors (cycle-safe). */
function findLayerOfNode(
  doc: DocumentModel,
  nodeId: NodeId,
  visited: ReadonlySet<NodeId>,
): string | null {
  if (visited.has(nodeId)) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(nodeId);
  for (const layer of doc.layers) {
    if (layer.childIds.includes(nodeId)) return layer.id;
  }
  const node = doc.nodes[nodeId];
  if (node === undefined || node.parentId === null) return null;
  return findLayerOfNode(doc, node.parentId, nextVisited);
}

/** Locate where a stored node currently sits, or `null` when it is orphaned. */
export function findParentRef(doc: DocumentModel, nodeId: NodeId): ParentRef | null {
  const node = doc.nodes[nodeId];
  if (node === undefined) return null;
  for (const layer of doc.layers) {
    if (layer.childIds.includes(nodeId)) {
      return { parentId: null, layerId: layer.id };
    }
  }
  if (node.parentId === null) return null;
  const layerId = findLayerOfNode(doc, node.parentId, new Set<NodeId>());
  if (layerId === null) return null;
  return { parentId: node.parentId, layerId };
}
