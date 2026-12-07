/**
 * @stackits/desktop — Tauri host boundary (placeholder for S0-1.1).
 *
 * The Tauri application (`apps/desktop/src-tauri`) is initialised in a later story: adding it now
 * would put a fifth crate in `cargo build --workspace`, which this story pins at exactly four.
 * This package defines the boundary the shell will use, so the shape of the eventual IPC calls is
 * fixed before any Rust command exists.
 */

/** Result of probing whether we are running inside the Tauri host. */
export interface HostProbe {
  readonly isDesktop: boolean;
  /** Host version string when available; `null` when running in a browser/CI. */
  readonly appVersion: string | null;
  /** Why the platform layer is unavailable, for logging — never shown raw to users. */
  readonly reason: string | null;
}

/**
 * Inspect the injected Tauri globals without throwing.
 *
 * @param scope The global object to inspect (`globalThis` by default; injectable for tests).
 */
export function probeHost(scope: Record<string, unknown> = ambientScope()): HostProbe {
  const internals = scope["__TAURI_INTERNALS__"];
  if (internals === undefined || internals === null) {
    return { isDesktop: false, appVersion: null, reason: "Tauri internals are not injected" };
  }
  if (typeof internals !== "object") {
    return {
      isDesktop: false,
      appVersion: null,
      reason: "Tauri internals have an unexpected type",
    };
  }
  return { isDesktop: true, appVersion: null, reason: null };
}

/**
 * The ambient scope, widened for property probing.
 *
 * `globalThis` already satisfies `Record<string, unknown>` structurally, so no assertion is
 * needed here; the widening only documents intent for readers and keeps the parameter default
 * free of casts at the call site.
 */
function ambientScope(): Record<string, unknown> {
  return globalThis;
}
