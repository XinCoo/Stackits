/**
 * @stackits/renderer
 *
 * The renderer abstraction (rule 2): the contract re-export, viewport geometry, a recording mock,
 * a headless backend, the Konva backend, and the kind-based factory.
 *
 * Allowed dependencies: `@stackits/shared-types` plus `konva`, whose import is confined to the one
 * file `src/konva-backend.ts` (ADR 0011) and enforced by `pnpm depcheck:arch` and the package-
 * surface test.
 *
 * Nothing exported from here may name a drawing library: `KonvaBackend.create()` takes no arguments
 * and the `Renderer` contract still speaks only in ids, matrices and `Uint8Array`.
 */

export * from "./renderer.js";
export * from "./errors.js";
export * from "./viewport.js";
export * from "./culling.js";
export * from "./headless-backend.js";
export * from "./default-renderer.js";
export * from "./mock-renderer.js";
export * from "./factory.js";
export { KonvaBackend } from "./konva-backend.js";
export { PixiBackend } from "./pixi-backend.js";
export * from "./scene-candidates.js";
