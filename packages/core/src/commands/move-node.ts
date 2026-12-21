/**
 * `MoveNode` — move one node's transform, optionally reparenting it (S1-1.2, D3-A).
 *
 * This is the extended core counterpart of the shared-types reference implementation. The extra
 * `parentChange` field moves the id between two containers and rewrites `parentId`; transform-only
 * moves of the same node still merge into one undo step, while a reparent never merges (mixing two
 * different parent changes into one entry would lose the intermediate parent on undo).
 *
 * @module core/commands/move-node
 */
import type { Command, DocumentModel, Matrix, NodeId } from "@stackits/shared-types";
import { readNodeTable } from "@stackits/shared-types";
import {
  applyNodeWrites,
  childIdsOf,
  insertChildId,
  removeChildId,
  writeChildIds,
} from "./_internal.js";
import type { ParentChange } from "./types.js";

export interface MoveNodeInput {
  /** Plain string id of the node to move. */
  readonly nodeId: string;
  /** Transform before the edit (used by revert). */
  readonly from: Matrix;
  /** Transform after the edit (used by apply). */
  readonly to: Matrix;
  /** Optional container change; when present the command also rewrites childIds and parentId. */
  readonly parentChange?: ParentChange;
  /** Menu label; defaults to `"Move node"`. */
  readonly label?: string;
}

export interface MoveNodeCommand extends Command<DocumentModel> {
  readonly nodeId: string;
  readonly from: Matrix;
  readonly to: Matrix;
  readonly parentChange?: ParentChange;
}

export function createMoveNodeCommand(input: MoveNodeInput): MoveNodeCommand {
  const key = input.nodeId as NodeId;
  const label = input.label ?? "Move node";
  /** Original paint-order index in `parentChange.from`, captured on first apply. */
  let originalIndex: number | undefined;

  const replaceTransform = (document: DocumentModel, transform: Matrix): DocumentModel => {
    const previous = document.nodes[key];
    if (previous === undefined) return document;
    const table = readNodeTable(document.nodes);
    if (table !== null) {
      return { ...document, nodes: table.withNode(key, { ...previous, transform }).view };
    }
    return {
      ...document,
      nodes: { ...document.nodes, [key]: { ...previous, transform } },
    };
  };

  const reparent = (document: DocumentModel, forward: boolean): DocumentModel => {
    const change = input.parentChange;
    if (change === undefined) return document;
    const source = forward ? change.from : change.to;
    const target = forward ? change.to : change.from;
    let next = document;
    const sourceIds = childIdsOf(next, source);
    if (sourceIds !== null) {
      next = writeChildIds(next, source, removeChildId(sourceIds, key));
    }
    const targetIds = childIdsOf(next, target);
    if (targetIds !== null) {
      const at = forward ? undefined : originalIndex;
      next = writeChildIds(next, target, insertChildId(targetIds, key, at));
    }
    const node = next.nodes[key];
    if (node !== undefined) {
      next = applyNodeWrites(next, [{ id: key, node: { ...node, parentId: target.parentId } }]);
    }
    return next;
  };

  const apply = (document: DocumentModel): DocumentModel => {
    if (input.parentChange !== undefined && originalIndex === undefined) {
      const ids = childIdsOf(document, input.parentChange.from);
      originalIndex = ids?.indexOf(key) ?? -1;
    }
    let next = replaceTransform(document, input.to);
    next = reparent(next, true);
    return next;
  };

  const revert = (document: DocumentModel): DocumentModel => {
    let next = replaceTransform(document, input.from);
    next = reparent(next, false);
    return next;
  };

  return {
    id: `move:${input.nodeId}`,
    label,
    mergeKey: `move:${input.nodeId}`,
    nodeId: input.nodeId,
    from: input.from,
    to: input.to,
    ...(input.parentChange !== undefined ? { parentChange: input.parentChange } : {}),
    apply,
    revert,
    merge: (next) => {
      if (input.parentChange !== undefined) return null; // D3-A: reparent never merges
      if (!isMoveNodeCommand(next) || next.nodeId !== input.nodeId) return null;
      if (next.parentChange !== undefined) return null;
      return createMoveNodeCommand({ nodeId: input.nodeId, from: input.from, to: next.to, label });
    },
  };
}

export function isMoveNodeCommand(command: Command<DocumentModel>): command is MoveNodeCommand {
  return "nodeId" in command && "to" in command && "from" in command;
}
