/**
 * @stackits/renderer
 *
 * The renderer abstraction (rule 2): interfaces plus a headless backend.
 * Allowed dependency: `@stackits/shared-types` only — enforced by `pnpm depcheck:arch`.
 */

export * from "./renderer.js";
export * from "./headless-backend.js";
export * from "./default-renderer.js";
