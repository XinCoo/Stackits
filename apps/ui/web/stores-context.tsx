/**
 * React context for the editor stores (S0-3.1).
 *
 * The one React-aware piece of the shell that is not itself a component. `createEditorStores` builds
 * the stores; this module is how a component reaches them, and it is also the reason the React tree
 * never calls `createStore` directly.
 *
 * ## Why a context and not a module-level singleton
 *
 * A module singleton cannot be reset between tests, and a second window in the same process would
 * share it — two shells driving one document, which is precisely the state rule 1 exists to prevent.
 * The context makes the binding explicit at the mount point: one provider, one document, and a test
 * that mounts its own provider gets its own stores.
 *
 * ## Why `WebThemeProvider` is separate from the store
 *
 * The store holds the *preference* and the *resolved theme*; the DOM write (`data-theme` on `<html>`)
 * is a side effect that only exists in a browser. Keeping it in a component means the store stays
 * construction-safe in Node, and the effect is written once instead of in every consumer.
 */

import { createContext, useContext, useEffect } from "react";
import type { ReactElement, ReactNode } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import type { EditorStores } from "@stackits/ui";
import { DARK_MEDIA_QUERY, THEME_ATTRIBUTE } from "@stackits/ui";
import type { EditorRuntime } from "@stackits/ui";

/** Context value: the wired store bundle. `null` outside a provider. */
const EditorStoresContext = createContext<EditorStores | null>(null);

/** Context value: the runtime assembled after boot. `null` before the renderer mounts. */
const EditorRuntimeContext = createContext<EditorRuntime | null>(null);

/** Props for {@link EditorRuntimeProvider}. */
export interface EditorRuntimeProviderProps {
  readonly runtime: EditorRuntime | null;
  readonly children: ReactNode;
}

/** Publish the runtime to the React tree. */
export function EditorRuntimeProvider(props: EditorRuntimeProviderProps): ReactElement {
  return (
    <EditorRuntimeContext.Provider value={props.runtime}>
      {props.children}
    </EditorRuntimeContext.Provider>
  );
}

/**
 * Read the runtime, or `null` before boot / in a test that renders the shell alone.
 *
 * Unlike the stores context this is deliberately nullable: `AppShell` must remain mountable in the
 * S0-3.1 layout tests, where no renderer is booted.
 */
export function useEditorRuntime(): EditorRuntime | null {
  return useContext(EditorRuntimeContext);
}

/** Props for {@link EditorStoresProvider}. */
export interface EditorStoresProviderProps {
  /** The bundle from `createEditorStores`. Owned by the caller, never created here. */
  readonly stores: EditorStores;
  readonly children: ReactNode;
}

/**
 * Publish a store bundle to the React tree.
 *
 * @param props - The bundle and the subtree that may read it.
 * @returns The provider element.
 */
export function EditorStoresProvider(props: EditorStoresProviderProps): ReactElement {
  return (
    <EditorStoresContext.Provider value={props.stores}>
      {props.children}
    </EditorStoresContext.Provider>
  );
}

/**
 * Read the store bundle.
 *
 * @returns The bundle from the nearest provider.
 * @throws {Error} When called outside {@link EditorStoresProvider} — a mounting bug, not a data case,
 *   so it fails loudly at the first render rather than producing an empty shell.
 */
export function useEditorStores(): EditorStores {
  const stores = useContext(EditorStoresContext);
  if (stores === null) {
    throw new Error("useEditorStores must be used inside <EditorStoresProvider>");
  }
  return stores;
}

/**
 * Subscribe one component to one store with a selector, re-rendering on referential change.
 *
 * Wraps Zustand's `useStore` so components do not each import the store library, and — the reason it
 * is a named hook — so the selector's stability requirement has one documented home: a selector that
 * allocates a fresh object on every call re-renders on every store write. Callers select a single
 * field or a primitive, or memoize.
 *
 * @param store - The store to read.
 * @param selector - Pure projection from state to the value the component needs.
 * @returns The selected value.
 */
export function useStoreSelector<State, Selected>(
  store: StoreApi<State>,
  selector: (state: State) => Selected,
): Selected {
  return useStore(store, selector);
}

/** Props for {@link WebThemeProvider}. */
export interface WebThemeProviderProps {
  readonly children: ReactNode;
}

/**
 * Apply the resolved theme to the document and track the OS preference.
 *
 * Two responsibilities, both browser-only:
 *  1. write `data-theme` on `<html>` so the stylesheet has a single input;
 *  2. keep the store's `systemPrefersDark` current when the OS setting changes while the app is open.
 *
 * The media-query listener is added once here and removed on unmount; it does not exist in Node, which
 * is why it is here and not in `createAppStore`.
 *
 * @param props - The subtree to theme.
 * @returns The element, after the theme effect runs.
 */
export function WebThemeProvider(props: WebThemeProviderProps): ReactElement {
  const stores = useEditorStores();
  const app = stores.app;

  // One subscription for the whole tree: without it, "system" would freeze at whatever the OS said
  // when the window opened, and the user would see a light app on a dark desktop until relaunch.
  useEffect(() => {
    const query = window.matchMedia(DARK_MEDIA_QUERY);
    app.getState().setSystemPrefersDark(query.matches);

    const onChange = (event: MediaQueryListEvent): void => {
      app.getState().setSystemPrefersDark(event.matches);
    };

    // `addEventListener` rather than the deprecated `addListener`: jsdom and every current webview
    // support it, and the old API is gone from the spec.
    query.addEventListener("change", onChange);
    return (): void => {
      query.removeEventListener("change", onChange);
    };
  }, [app]);

  const theme = useStoreSelector(app, (state) => state.theme);

  useEffect(() => {
    document.documentElement.setAttribute(THEME_ATTRIBUTE, theme);
  }, [theme]);

  return <>{props.children}</>;
}
