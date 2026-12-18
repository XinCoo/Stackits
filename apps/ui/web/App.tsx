/**
 * The application root (S0-3.1; Konva backend attached in S0-5.2).
 *
 * Owns the two things that must exist exactly once per window and must survive a re-render: the store
 * bundle and the theme/media-query wiring, plus the renderer backend that paints the canvas host.
 * Everything visual below it is {@link AppShell}.
 *
 * ## Why the stores are created here and not in `main.tsx`
 *
 * `main.tsx` creates the React root; this component creates the session. Keeping them apart means a
 * test can mount `<App/>` on its own and get a complete, isolated editor — no shared module state, no
 * leaked `localStorage` subscription between files. The one thing `App` must not do is re-create the
 * bundle on a re-render, so it is built inside a lazy `useState` initialiser with no dependencies.
 *
 * ## StrictMode and the store lifetime
 *
 * React 18's `StrictMode` mounts, unmounts and remounts every component in development, which means
 * the effect that detaches persistence runs once before the "real" mount. `dispose()` only removes the
 * store's `subscribe` callback — it does not clear state — so the bundle keeps its document and its
 * persisted preferences across that cycle. Creating the bundle in a `useState` initialiser (rather
 * than in an effect) is what makes the second mount reuse the first mount's stores instead of
 * rebuilding them from `localStorage`.
 */

import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { KonvaBackend } from "@stackits/renderer";
import type { RendererBackend } from "@stackits/renderer";
import { bootEditor, createEditorStores, probeStorage } from "@stackits/ui";
import type { EditorStores } from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
import { AppShell } from "./layout/AppShell.js";
import { EditorStoresProvider, WebThemeProvider } from "./stores-context.js";

export interface AppProps {
  /**
   * Backend factory for the editor session. Defaults to the Konva backend in S0-5.2; tests that
   * need deterministic headless draws inject `() => new HeadlessBackend()` instead.
   */
  readonly backendFactory?: () => RendererBackend;
}

const defaultBackendFactory = (): RendererBackend => KonvaBackend.create();

/**
 * Build the store bundle once per mount.
 *
 * @param backendFactory - Creates the backend mounted into `#stackits-canvas`.
 * @returns The bundle, with persistence attached to `localStorage` when it is usable.
 */
function useStores(backendFactory: () => RendererBackend): EditorStores {
  const [stores] = useState<EditorStores>(() => {
    // `probeStorage` returns `null` when the webview refuses storage (private mode, a locked-down
    // profile); the stores then run in memory and the status bar says so. Passing `window.localStorage`
    // directly would throw a `SecurityError` at construction instead.
    const storage = probeStorage(typeof window === "undefined" ? null : window.localStorage);
    return createEditorStores({ storage });
  });

  // One session, created for its document. The Konva backend mounts a Stage into the canvas host;
  // tests inject a headless backend so they don't depend on a canvas implementation.
  useEffect(() => {
    const session = bootEditor({
      hostId: "stackits-canvas",
      backend: backendFactory(),
      documentName: "Untitled",
      pagePreset: "single-column",
    });

    stores.open(session.document, null);

    return (): void => {
      session.renderer.unmount();
      stores.close();
      stores.dispose();
    };
  }, [stores, backendFactory]);

  return stores;
}

/** The editor application. */
export function App({ backendFactory = defaultBackendFactory }: AppProps = {}): ReactElement {
  const stores = useStores(backendFactory);

  return (
    <EditorStoresProvider stores={stores}>
      <WebThemeProvider>
        <AppShell rightPanelExtra={<DebugPanel />} />
      </WebThemeProvider>
    </EditorStoresProvider>
  );
}
