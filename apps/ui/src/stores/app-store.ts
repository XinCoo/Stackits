/**
 * Application-level store (S0-3.1).
 *
 * Owns the state that outlives a document: theme, pane widths, the current file path, and the
 * viewport transform. Document *content* is deliberately not here — see `document-store.ts` — because
 * a store that holds both cannot answer "did the document change?" without comparing a 200k-node
 * tree (rule 1: the document model is the truth, the view is a projection of it).
 *
 * ## Vanilla store, thin React binding
 *
 * Built with `createStore` from `zustand/vanilla` rather than the React `create`, so the whole store
 * can be constructed and driven in a Node test with no DOM and no renderer. The React binding is a
 * `useStore` call in the shell's components; nothing in this file knows React exists.
 *
 * ## Persistence is a subscriber, not part of the reducer
 *
 * Width and theme changes happen during a drag, which is dozens of writes per second. Every action
 * here is a pure state transition, and the persistence subscription installed at the bottom decides
 * *what* to write and *when* — that split is what keeps the actions cheap and the storage policy in
 * one auditable place.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import {
  DEFAULT_LAYOUT,
  clampPaneWidth,
  clampZoom,
  fitPanes,
  normalizeLayout,
} from "../layout/metrics.js";
import type { LayoutWidths, PaneId } from "../layout/metrics.js";
import { STORAGE_KEYS, readStored, writeStored } from "../storage.js";
import type { StorageLike } from "../storage.js";
import { isThemePreference, resolveTheme } from "../theme.js";
import type { ResolvedTheme, ThemePreference } from "../theme.js";

/** Viewport in document units: top-left origin plus a zoom factor. */
export interface ViewportState {
  /** Document x of the visible area's left edge. */
  readonly x: number;
  /** Document y of the visible area's top edge. */
  readonly y: number;
  /** Zoom factor; `1` is 100%. Bounded by `ZOOM_LIMITS`. */
  readonly scale: number;
}

/** Size of the canvas host in CSS pixels, measured by the shell. */
export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

/** Everything the app store holds. */
export interface AppState {
  /** The user's theme choice; `system` defers to {@link systemPrefersDark}. */
  readonly themePreference: ThemePreference;
  /** The OS answer, in state so a change re-renders the shell without a query per component. */
  readonly systemPrefersDark: boolean;
  /** The resolved theme — what the CSS actually applies. */
  readonly theme: ResolvedTheme;
  /** Requested pane widths, before window-fit shrink. */
  readonly layout: LayoutWidths;
  /** Pane widths after fitting the measured window; what the splitter renders. */
  readonly fittedLayout: LayoutWidths;
  /** Path of the open file, or `null` for a document that has never been saved. */
  readonly currentFilePath: string | null;
  /** Viewport transform. */
  readonly viewport: ViewportState;
  /** Measured canvas host size; `0×0` until the shell reports one. */
  readonly canvasSize: CanvasSize;
  /** `true` when at least one persisted value could not be read back. */
  readonly storageDegraded: boolean;
}

/** Actions on the app store. */
export interface AppActions {
  /** Set the theme preference and recompute {@link AppState.theme}. */
  setThemePreference(preference: ThemePreference): void;
  /** Advance light → dark → system. */
  cycleTheme(): void;
  /** Record the OS `prefers-color-scheme` answer. */
  setSystemPrefersDark(prefersDark: boolean): void;
  /** Set one pane's width, clamped to its limits. */
  setPaneWidth(pane: PaneId, width: number): void;
  /** Replace both widths at once (used by a reset-layout command). */
  setLayout(layout: LayoutWidths): void;
  /** Restore {@link DEFAULT_LAYOUT}. */
  resetLayout(): void;
  /** Record the open file path. */
  setCurrentFilePath(path: string | null): void;
  /** Replace the viewport transform wholesale. */
  setViewport(viewport: ViewportState): void;
  /** Set the zoom factor, clamped. */
  setScale(scale: number): void;
  /** Multiply the current zoom by `factor`, clamped. */
  zoomBy(factor: number): void;
  /** Reset zoom to 100% and scroll to the document origin. */
  resetViewport(): void;
  /** Record the measured canvas size and refit the panes. */
  setCanvasSize(size: CanvasSize): void;
}

/** The store's full shape. */
export type AppStore = AppState & AppActions;

/** Zoom step for the `+` / `-` shortcuts: one press is a 20% change, as in most editors. */
export const ZOOM_STEP = 1.2;

/** Initial viewport: 100% at the document origin. */
const INITIAL_VIEWPORT: ViewportState = { x: 0, y: 0, scale: 1 };

/**
 * Validate a persisted theme preference.
 *
 * @param raw - Stored value.
 * @returns The preference, or `null` when the value is not one.
 */
function validateTheme(raw: unknown): ThemePreference | null {
  return isThemePreference(raw) ? raw : null;
}

/**
 * Validate persisted layout widths.
 *
 * Never returns `null`: {@link normalizeLayout} salvages a partially valid record, and rejecting it
 * wholesale would throw away the pane the user *did* set.
 *
 * @param raw - Stored value.
 * @returns Widths clamped to their limits.
 */
function validateLayout(raw: unknown): LayoutWidths {
  return normalizeLayout(raw);
}

/** Options for {@link createAppStore}. */
export interface CreateAppStoreOptions {
  /** Storage to load from and persist to; `null` disables persistence. */
  readonly storage?: StorageLike | null;
  /** Initial OS colour-scheme answer. Defaults to `false` (light). */
  readonly systemPrefersDark?: boolean;
}

/** The app store plus the handle that detaches its persistence. */
export interface AppStoreHandle {
  readonly store: StoreApi<AppStore>;
  /** Detach persistence; the store keeps working in memory. */
  dispose(): void;
}

/**
 * Create the app store, loading persisted theme and layout.
 *
 * @param options - Storage and initial system theme.
 * @returns The store and a disposer for its persistence subscription.
 */
export function createAppStore(options: CreateAppStoreOptions = {}): AppStoreHandle {
  const storage = options.storage ?? null;
  const systemPrefersDark = options.systemPrefersDark === true;

  const storedTheme = readStored(storage, STORAGE_KEYS.theme, validateTheme, "system");
  const storedLayout = readStored(storage, STORAGE_KEYS.layout, validateLayout, DEFAULT_LAYOUT);

  const store = createStore<AppStore>()((set, get) => ({
    themePreference: storedTheme.value,
    systemPrefersDark,
    theme: resolveTheme(storedTheme.value, systemPrefersDark),
    layout: storedLayout.value,
    fittedLayout: storedLayout.value,
    currentFilePath: null,
    viewport: INITIAL_VIEWPORT,
    canvasSize: { width: 0, height: 0 },
    storageDegraded: storedTheme.degraded || storedLayout.degraded,

    setThemePreference: (preference: ThemePreference): void => {
      set({
        themePreference: preference,
        theme: resolveTheme(preference, get().systemPrefersDark),
      });
    },

    cycleTheme: (): void => {
      const order: readonly ThemePreference[] = ["light", "dark", "system"];
      const index = order.indexOf(get().themePreference);
      const next = order[(index + 1) % order.length] ?? "system";
      get().setThemePreference(next);
    },

    setSystemPrefersDark: (prefersDark: boolean): void => {
      set({
        systemPrefersDark: prefersDark,
        theme: resolveTheme(get().themePreference, prefersDark),
      });
    },

    setPaneWidth: (pane: PaneId, width: number): void => {
      const current = get().layout;
      const next: LayoutWidths = {
        left: pane === "left" ? clampPaneWidth("left", width) : current.left,
        right: pane === "right" ? clampPaneWidth("right", width) : current.right,
      };
      set({ layout: next, fittedLayout: fitPanes(get().canvasSize.width, next) });
    },

    setLayout: (layout: LayoutWidths): void => {
      const next: LayoutWidths = {
        left: clampPaneWidth("left", layout.left),
        right: clampPaneWidth("right", layout.right),
      };
      set({ layout: next, fittedLayout: fitPanes(get().canvasSize.width, next) });
    },

    resetLayout: (): void => {
      set({
        layout: DEFAULT_LAYOUT,
        fittedLayout: fitPanes(get().canvasSize.width, DEFAULT_LAYOUT),
      });
    },

    setCurrentFilePath: (path: string | null): void => {
      set({ currentFilePath: path });
    },

    setViewport: (viewport: ViewportState): void => {
      set({ viewport: { ...viewport, scale: clampZoom(viewport.scale) } });
    },

    setScale: (scale: number): void => {
      set({ viewport: { ...get().viewport, scale: clampZoom(scale) } });
    },

    zoomBy: (factor: number): void => {
      const { viewport } = get();
      // A non-finite factor would poison the viewport; zero or negative is not a zoom at all.
      if (!Number.isFinite(factor) || factor <= 0) return;
      set({ viewport: { ...viewport, scale: clampZoom(viewport.scale * factor) } });
    },

    resetViewport: (): void => {
      set({ viewport: INITIAL_VIEWPORT });
    },

    setCanvasSize: (size: CanvasSize): void => {
      set({ canvasSize: size, fittedLayout: fitPanes(size.width, get().layout) });
    },
  }));

  // Persist only the two user preferences, and only when they actually changed: `subscribe` fires for
  // every transition including the viewport's, and writing on each of those would serialize the
  // layout on every pan frame for no reason.
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.themePreference !== previous.themePreference) {
      writeStored(storage, STORAGE_KEYS.theme, state.themePreference);
    }
    if (
      state.layout.left !== previous.layout.left ||
      state.layout.right !== previous.layout.right
    ) {
      writeStored(storage, STORAGE_KEYS.layout, state.layout);
    }
  });

  return {
    store,
    dispose: (): void => {
      unsubscribe();
    },
  };
}
