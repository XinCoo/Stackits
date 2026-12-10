/**
 * @stackits/renderer
 *
 * The renderer abstraction (rule 2): the contract re-export, viewport geometry, a recording mock,
 * a headless backend, and the kind-based factory.
 *
 * Allowed dependency: `@stackits/shared-types` only — enforced by `pnpm depcheck:arch`.
 *
 * Nothing exported from here may name a drawing library: `createRenderer("konva")` throws
 * `RendererKindNotImplementedError` until S0-5.2, and that single throw is what keeps Konva out of
 * every other call site in the meantime.
 */

export * from "./renderer.js";
export * from "./errors.js";
export * from "./viewport.js";
export * from "./headless-backend.js";
export * from "./default-renderer.js";
export * from "./mock-renderer.js";
export * from "./factory.js";
