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
// S0-2.2: the IPC transport (`ipc/invoke.ts`) and the four substrate commands (`ipc/client.ts`).
// The transport is injected by the shell, so importing this package in plain Node never touches
// `@tauri-apps/api` — the bottom of the stack has no runtime binding of its own.
export * from "./ipc/index.js";
// S0-6.2: FlatAst → DocumentModel mapping with sliced yielding.
export * from "./parse/index.js";
