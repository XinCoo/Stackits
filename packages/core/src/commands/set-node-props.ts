/**
 * `SetNodeProps` — change writable fields of one node (S1-1.2).
 *
 * Identity fields (`id`, `kind`, `parentId`) and provenance (`originalD`) are filtered at runtime
 * as well as being absent from {@link NodePropsPatch} (rules 4 and 9). The command captures the
 * exact previous values of only the touched fields on first apply, so undo restores them without
 * ever snapshotting the document.
 *
 * @module core/commands/set-node-props
 */
import type { Command, DocumentModel, NodeId, SceneNode } from "@stackits/shared-types";
import { applyNodeWrites } from "./_internal.js";
import type { NodePropsPatch } from "./types.js";

const FORBIDDEN_FIELDS = new Set(["id", "kind", "parentId", "originalD"]);

/** Return a copy of the patch with identity/provenance fields removed. */
function sanitize(patch: NodePropsPatch): NodePropsPatch {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!FORBIDDEN_FIELDS.has(key)) clean[key] = value;
  }
  return clean;
}

export interface SetNodePropsInput {
  /** Plain string id of the node to edit (branded at the lookup boundary). */
  readonly nodeId: string;
  /** Writable fields and their new values. */
  readonly patch: NodePropsPatch;
  /** Menu label; defaults to `"Set node properties"`. */
  readonly label?: string;
}

export interface SetNodePropsCommand extends Command<DocumentModel> {
  readonly nodeId: string;
  readonly patch: NodePropsPatch;
  /** Internal: the captured before-state, exposed so a merge can union two snapshots. */
  snapshot(): Readonly<Partial<SceneNode>> | null;
}

/** Internal factory that lets {@link createSetNodePropsCommand} seed an already-captured before-state during a merge. */
function build(
  input: SetNodePropsInput,
  seedBefore: Partial<SceneNode> | null,
): SetNodePropsCommand {
  const key = input.nodeId as NodeId;
  const patch = sanitize(input.patch);
  const touched = Object.keys(patch);
  const label = input.label ?? "Set node properties";
  let before = seedBefore;

  const apply = (document: DocumentModel): DocumentModel => {
    const node = document.nodes[key];
    if (node === undefined) return document;
    if (before === null) {
      const snapshot: Record<string, unknown> = {};
      for (const field of touched) {
        snapshot[field] = (node as unknown as Record<string, unknown>)[field];
      }
      before = snapshot;
    }
    return applyNodeWrites(document, [{ id: key, node: { ...node, ...patch } }]);
  };

  const revert = (document: DocumentModel): DocumentModel => {
    if (before === null) return document;
    const node = document.nodes[key];
    if (node === undefined) return document;
    return applyNodeWrites(document, [{ id: key, node: { ...node, ...before } as SceneNode }]);
  };

  return {
    id: `set-props:${input.nodeId}`,
    label,
    mergeKey: `set-props:${input.nodeId}`,
    nodeId: input.nodeId,
    patch,
    apply,
    revert,
    snapshot: () => before,
    merge: (next) => {
      if (!isSetNodePropsCommand(next) || next.nodeId !== input.nodeId) return null;
      // Union both snapshots: `before` holds the first patch's fields, `next.snapshot()` holds the
      // second's. One undo then restores every field touched across the whole drag.
      return build(
        { nodeId: input.nodeId, patch: { ...patch, ...next.patch }, label },
        { ...before, ...next.snapshot() },
      );
    },
  };
}

export function createSetNodePropsCommand(input: SetNodePropsInput): SetNodePropsCommand {
  return build(input, null);
}

export function isSetNodePropsCommand(
  command: Command<DocumentModel>,
): command is SetNodePropsCommand {
  return "nodeId" in command && "patch" in command && "snapshot" in command;
}
