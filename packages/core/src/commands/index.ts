/**
 * Core command factories (S1-1.2).
 *
 * All four factories live here so the document model's edit operations are owned by core, while the
 * generic `Command`/`History` contract remains re-exported from `@stackits/shared-types`.
 *
 * @module core/commands
 */
export type * from "./types.js";
export * from "./set-node-props.js";
export * from "./add-node.js";
export * from "./remove-node.js";
export * from "./move-node.js";
