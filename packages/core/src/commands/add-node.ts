/**
 * `AddNode` — insert a node into a layer or container (S1-1.2).
 *
 * The caller supplies the complete node and its destination container; the command is therefore
 * pure and total. Applying writes the node and inserts its id into the container's `childIds`;
 * reverting removes the id and deletes the node. Both paths go through the ADR 0009 table
 * capability with a plain-record fallback.
 *
 * @module core/commands/add-node
 */
import type { Command, DocumentModel, SceneNode } from "@stackits/shared-types";
import {
  applyNodeWrites,
  childIdsOf,
  insertChildId,
  removeChildId,
  writeChildIds,
} from "./_internal.js";
import type { ParentRef } from "./types.js";

export interface AddNodeInput {
  /** The complete node to insert. Its `id` is stable and supplied by the caller (rule 9). */
  readonly node: SceneNode;
  /** Destination layer or container node. */
  readonly parent: ParentRef;
  /** Paint-order index within the container; defaults to append. */
  readonly index?: number;
  /** Menu label; defaults to `"Add node"`. */
  readonly label?: string;
}

export interface AddNodeCommand extends Command<DocumentModel> {
  readonly nodeId: string;
  readonly node: SceneNode;
  readonly parent: ParentRef;
}

export function createAddNodeCommand(input: AddNodeInput): AddNodeCommand {
  const key = input.node.id;
  const label = input.label ?? "Add node";

  const apply = (document: DocumentModel): DocumentModel => {
    const parentIds = childIdsOf(document, input.parent);
    if (parentIds === null) return document; // stale container -> no-op
    let next = applyNodeWrites(document, [{ id: key, node: input.node }]);
    next = writeChildIds(next, input.parent, insertChildId(parentIds, key, input.index));
    return next;
  };

  const revert = (document: DocumentModel): DocumentModel => {
    const parentIds = childIdsOf(document, input.parent);
    let next = document;
    if (parentIds !== null) {
      next = writeChildIds(next, input.parent, removeChildId(parentIds, key));
    }
    return applyNodeWrites(next, [{ id: key, node: null }]);
  };

  return {
    id: `add:${input.node.id}`,
    label,
    mergeKey: `add:${input.node.id}`, // distinct ids never merge
    nodeId: input.node.id,
    node: input.node,
    parent: input.parent,
    apply,
    revert,
  };
}

export function isAddNodeCommand(command: Command<DocumentModel>): command is AddNodeCommand {
  return "node" in command && "parent" in command;
}
