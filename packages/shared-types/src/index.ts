/**
 * @stackits/shared-types
 *
 * Contract-only package: types, constants, and pure type-level helpers shared by every layer.
 * It must not depend on any other workspace package (enforced by `pnpm depcheck:arch`).
 */

export * from "./contracts/index.js";
export * from "./mat2d.js";
export * from "./node.js";
export * from "./document.js";
