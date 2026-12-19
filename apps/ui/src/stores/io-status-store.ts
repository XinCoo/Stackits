/**
 * Transient IO status for the open pipeline (S0-UI-1).
 *
 * Kept out of `app-store` on purpose: preferences and layout are durable, while "we are parsing
 * frame 3 of 5" is a fact about one in-flight operation. A separate store also lets the shell render
 * progress without re-rendering the theme/layout subtree on every slice.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import type { ParseProgress, SecurityReport } from "@stackits/shared-types";

/** Coarse phase shown in the status bar. */
export type IoPhase = "idle" | "dialog" | "reading" | "parsing" | "rendering" | "done" | "error";

/** A stable code plus human text; callers branch on `code` only (rule 12). */
export interface IoErrorInfo {
  readonly code: string;
  readonly message: string;
}

/** Everything the shell needs to display an open operation. */
export interface IoStatusState {
  readonly phase: IoPhase;
  readonly progress: ParseProgress | null;
  readonly error: IoErrorInfo | null;
  readonly security: SecurityReport | null;
  /** Content-level warnings (e.g. skipped node ids), kept separate from host failures (rule H). */
  readonly warnings: readonly string[];
}

/** Actions that drive an open operation. */
export interface IoStatusActions {
  begin(phase?: IoPhase): void;
  setProgress(progress: ParseProgress): void;
  setSecurity(security: SecurityReport | null, warnings?: readonly string[]): void;
  succeed(): void;
  fail(code: string, message: string): void;
  reset(): void;
}

/** Full IO store shape. */
export type IoStatusStore = StoreApi<IoStatusState & IoStatusActions>;

/** Initial state: nothing running, no report, no error. */
export const INITIAL_IO_STATUS: IoStatusState = {
  phase: "idle",
  progress: null,
  error: null,
  security: null,
  warnings: [],
};

/**
 * Create one IO status store.
 *
 * @returns A vanilla Zustand store usable in Node tests and from the React shell.
 */
export function createIoStatusStore(): IoStatusStore {
  return createStore<IoStatusState & IoStatusActions>((set) => ({
    ...INITIAL_IO_STATUS,
    begin: (phase = "reading"): void =>
      set({
        phase,
        error: null,
        ...(phase === "dialog" ? { progress: null, security: null, warnings: [] } : {}),
      }),
    setProgress: (progress): void => set({ progress }),
    setSecurity: (security, warnings = []): void => set({ security, warnings }),
    succeed: (): void => set({ phase: "done" }),
    fail: (code, message): void => set({ phase: "error", error: { code, message } }),
    reset: (): void => set(INITIAL_IO_STATUS),
  }));
}
