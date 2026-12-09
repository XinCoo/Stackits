/**
 * The services package's IPC surface (S0-2.2).
 *
 * Two modules, in dependency order:
 *
 * * `invoke.ts` — the transport: argument validation, error normalisation, and the injectable
 *   runtime slot. Everything below it is runtime-agnostic.
 * * `client.ts` — the four M0 commands as named methods.
 *
 * Re-exporting both keeps the public surface one import for consumers
 * (`import { ping, logError } from "@stackits/services"`), which is what the DebugPanel and the
 * shell bridge both do.
 */

export * from "./invoke.js";
export * from "./client.js";
