/**
 * @stackits/core
 *
 * The document model's operations: identity, traversal, and (later) structural editing.
 * Pure functions only — no renderer, no DOM, no I/O.
 *
 * Architecture rule: this package must NOT depend on `@stackits/renderer`, and does not.
 */

export * from "./ids.js";
export * from "./model/create-empty-document.js";
export * from "./model/node-table.js";
export * from "./model/project-io.js";
export * from "./shortcuts.js";
export * from "./traversal.js";
export * from "./commands/index.js";
export * from "./history.js";
