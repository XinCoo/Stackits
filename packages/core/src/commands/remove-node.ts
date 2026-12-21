/**
 * `RemoveNode` — delete a node, remembering enough to restore it exactly (S1-1.2).
 *
 * The command captures the node object, its parent reference and its paint-order index on first
 * apply. Undo reinserts at the original position with the original `parentId`, so both structure
 * and paint order round-trip. A node that is not in any layer is still removed; its undo simply
 * restores the node entry without a parent list.
 *
 * @module core/commands/remove-node
 */
import type { Command, DocumentModel, NodeId, SceneNode } from "@stackits/shared-types";
import {
  applyNodeWrites,
  childIdsOf,
  findParentRef,
  insertChildId,
  removeChildId,
  writeChildIds,
} from "./_internal.js";
import type { ParentRef } from "./types.js";

interface RemoveSnapshot {
  readonly node: SceneNode;
  readonly parent: ParentRef | null;
  readonly index: number;
}

export interface RemoveNodeInput {
  /** Plain string id of the node to remove. */
  readonly nodeId: string;
  /** Menu label; defaults to `"Remove node"`. */
  readonly label?: string;
}

export interface RemoveNodeCommand extends Command<DocumentModel> {
  readonly nodeId: string;
}

export function createRemoveNodeCommand(input: RemoveNodeInput): RemoveNodeCommand {
  const key = input.nodeId as NodeId;
  const label = input.label ?? "Remove node";
  let snapshot: RemoveSnapshot | null = null;

  const apply = (document: DocumentModel): DocumentModel => {
    const node = document.nodes[key];
    if (node === undefined) return document;
    if (snapshot === null) {
      const parent = findParentRef(document, key);
      const ids = parent === null ? null : childIdsOf(document, parent);
      snapshot = { node, parent, index: ids?.indexOf(key) ?? -1 };
    }
    let next = document;
    if (snapshot.parent !== null) {
      const ids = childIdsOf(next, snapshot.parent);
      if (ids !== null) next = writeChildIds(next, snapshot.parent, removeChildId(ids, key));
    }
    return applyNodeWrites(next, [{ id: key, node: null }]);
  };

  const revert = (document: DocumentModel): DocumentModel => {
    if (snapshot === null) return document;
    let next = applyNodeWrites(document, [{ id: key, node: snapshot.node }]);
    if (snapshot.parent !== null) {
      const ids = childIdsOf(next, snapshot.parent);
      if (ids !== null) {
        next = writeChildIds(next, snapshot.parent, insertChildId(ids, key, snapshot.index));
      }
    }
    return next;
  };

  return {
    id: `remove:${input.nodeId}`,
    label,
    mergeKey: `remove:${input.nodeId}`, // distinct ids never merge
    nodeId: input.nodeId,
    apply,
    revert,
  };
}

export function isRemoveNodeCommand(command: Command<DocumentModel>): command is RemoveNodeCommand {
  return "nodeId" in command && command.id.startsWith("remove:");
}
