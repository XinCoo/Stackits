/**
 * Public command types for the core editing layer (S1-1.2).
 *
 * The generic `Command`/`History` contract stays in `@stackits/shared-types` (AGENTS.md boundary:
 * generic tools are allowed there, business factories live in core). This module only pins the
 * document-specialised alias the factories below return.
 *
 * @module core/commands/types
 */
import type { Command, DocumentModel, SceneNode } from "@stackits/shared-types";
import type { ParentRef } from "./_internal.js";

export type { ParentRef } from "./_internal.js";

/** A command that edits a document model. */
export type NodeCommand = Command<DocumentModel>;

/** Mutable fields of one node kind, with identity and provenance fields removed. */
type MutableOf<T> = Omit<T, "id" | "kind" | "parentId" | "originalD">;

/** Distribute over the SceneNode union so kind-specific fields stay type-checked. */
type PartialNode<T> = T extends unknown ? Partial<MutableOf<T>> : never;

/**
 * A property patch. `id`, `kind`, `parentId` and `originalD` cannot be written (rules 4 and 9):
 * they are absent from the type and additionally filtered at runtime in `set-node-props.ts`.
 */
export type NodePropsPatch = PartialNode<SceneNode>;

/**
 * Optional reparenting for a move command. `from` and `to` are the full container references, so
 * reverting restores both the paint-order index and the `parentId` field without guessing.
 */
export interface ParentChange {
  readonly from: ParentRef;
  readonly to: ParentRef;
}
