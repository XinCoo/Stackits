/**
 * The application root (S0-3.1; Konva backend attached in S0-5.2; open flow wired in S0-UI-1).
 *
 * Owns the things that must exist exactly once per window: the store bundle, the renderer session
 * (booted after the canvas host exists), and the runtime that routes menu events into the open flow.
 * Everything visual below it is {@link AppShell}.
 *
 * ## Why the runtime is nullable
 *
 * React 18 `StrictMode` mounts, unmounts and remounts once in development. The boot effect creates a
 * fresh renderer on each pass; between the cleanup and the new effect the context briefly holds
 * `null`, which `AppShell` treats as "no open action available yet" rather than crashing.
 */
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { KonvaBackend } from "@stackits/renderer";
import type { RendererBackend } from "@stackits/renderer";
import { invokeCommand } from "@stackits/services";
import type { ParseOptions, ParseSvgResponse } from "@stackits/shared-types";
import {
  bootEditor,
  createEditorRuntime,
  createEditorStores,
  isDesktopHost,
  loadProjectFile,
  onMenuEvent,
  pickOpenFile,
  probeStorage,
} from "@stackits/ui";
import type { EditorRuntime, EditorStores, OpenFlowIpc } from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
import { AppShell } from "./layout/AppShell.js";
import { EditorRuntimeProvider, EditorStoresProvider, WebThemeProvider } from "./stores-context.js";

export interface AppProps {
  /**
   * Backend factory for the editor session. Defaults to the Konva backend; tests inject a headless
   * backend so they do not depend on a canvas implementation.
   */
  readonly backendFactory?: () => RendererBackend;
}

const defaultBackendFactory = (): RendererBackend => KonvaBackend.create();

/** The one host bridge the open flow uses. Kept outside render so its identity is stable. */
const hostIpc: OpenFlowIpc = {
  pickOpenFile,
  parseSvg: (path: string, options?: ParseOptions): Promise<ParseSvgResponse> => {
    const args: Record<string, unknown> = { path };
    if (options !== undefined) args.options = options;
    return invokeCommand<ParseSvgResponse>("parse_svg_file", args);
  },
  loadProjectFile,
};

/**
 * Build the store bundle once per mount.
 *
 * @returns The bundle, with persistence attached to `localStorage` when it is usable.
 */
function useStores(): EditorStores {
  const [stores] = useState<EditorStores>(() => {
    const storage = probeStorage(typeof window === "undefined" ? null : window.localStorage);
    return createEditorStores({ storage });
  });
  return stores;
}

/** The editor application. */
export function App({ backendFactory = defaultBackendFactory }: AppProps = {}): ReactElement {
  const stores = useStores();
  const [runtime, setRuntime] = useState<EditorRuntime | null>(null);
  const [hostReady] = useState(() => isDesktopHost());

  useEffect(() => {
    const session = bootEditor({
      hostId: "stackits-canvas",
      backend: backendFactory(),
      documentName: "Untitled",
      pagePreset: "single-column",
    });
    stores.open(session.document, null);

    const nextRuntime = createEditorRuntime({ session, stores, ipc: hostIpc });
    setRuntime(nextRuntime);

    return (): void => {
      setRuntime(null);
      nextRuntime.dispose();
      session.renderer.unmount();
      stores.close();
      stores.dispose();
    };
  }, [stores, backendFactory]);

  // Native menu clicks arrive as Tauri events, not commands. `onMenuEvent` is a no-op outside the
  // webview, so the same component works in jsdom layout tests.
  useEffect(() => {
    if (!hostReady || runtime === null) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void onMenuEvent((payload) => {
      void runtime.handleMenuAction(payload);
    }).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    });
    return (): void => {
      cancelled = true;
      unlisten?.();
    };
  }, [hostReady, runtime]);

  return (
    <EditorStoresProvider stores={stores}>
      <EditorRuntimeProvider runtime={runtime}>
        <WebThemeProvider>
          <AppShell rightPanelExtra={<DebugPanel />} />
        </WebThemeProvider>
      </EditorRuntimeProvider>
    </EditorStoresProvider>
  );
}
