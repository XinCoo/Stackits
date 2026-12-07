/**
 * @stackits/services
 *
 * Side effects live here: document construction, import policy, error translation, and (later)
 * file I/O, undo history, and license checks. Allowed dependencies: `@stackits/core`,
 * `@stackits/shared-types` — never `@stackits/renderer` (enforced by `pnpm depcheck:arch`).
 */

export * from "./errors.js";
export * from "./import-policy.js";
export * from "./document-factory.js";
