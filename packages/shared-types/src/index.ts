/**
 * @stackits/shared-types
 *
 * Contract-only package: types, constants, and pure helpers shared by every layer. It must not
 * depend on any other workspace package (enforced by `pnpm depcheck:arch`).
 *
 * Module layout, in dependency order — nothing below imports anything above it:
 *
 * - `contracts/` — cross-language IPC contracts mirrored by `crates/parser` (rule 11).
 * - `matrix.ts`   — 2D affine matrices, the flattened transform representation (rule 3).
 * - `document.ts` — the document model: nodes, layers, canvas, components, assets (rule 1).
 * - `renderer.ts` — the Renderer contract, free of any drawing-library type (rule 2).
 * - `commands.ts` — the undoable-edit contract (rule 5).
 * - `node.ts` / `mat2d.ts` — compatibility shims re-exporting from `document.ts` / `matrix.ts`.
 */

export * from "./contracts/index.js";
export * from "./matrix.js";
export * from "./document.js";
export * from "./renderer.js";
export * from "./commands.js";
export * from "./node.js";
export * from "./mat2d.js";
