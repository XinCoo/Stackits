/**
 * The application root (S0-3.1; Konva backend in S0-5.2; open flow in S0-UI-1; PixiJS became the
 * default engine in S1-1.3).
 *
 * Owns the things that must exist exactly once per window: the store bundle, the renderer session
 * (booted after the canvas host exists), and the runtime that routes menu events into the open flow.
 * Everything visual below it is {@link AppShell}.
 *
 * ## Two startup seams
 *
 * `backendFactory` is the synchronous injection point kept for tests and for the Konva control
 * backend: it builds a `RendererBackend` synchronously. Production uses `rendererFactory`, which
 * resolves a fully-initialised `Renderer` façade asynchronously (PixiJS v8 needs `await init()`).
 * Both converge on `bootEditor`/`bootEditorAsync`; neither leaks a drawing-library type into the
 * shell.
 *
 * ## Why the runtime is nullable and the effect is cancelled
 *
 * React 18 `StrictMode` mounts, unmounts and remounts once in development. The boot effect creates a
 * fresh renderer on each pass; between the cleanup and the new effect the context briefly holds
 * `null`, which `AppShell` treats as "no open action available yet" rather than crashing.
 */
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { createRendererAsync } from "@stackits/renderer";
import type { Renderer, RendererBackend } from "@stackits/renderer";
import { invokeCommand } from "@stackits/services";
import type { ParseOptions, ParseSvgResponse } from "@stackits/shared-types";
import {
  bootEditor,
  bootEditorAsync,
  createEditorRuntime,
  createEditorStores,
  isDesktopHost,
  loadProjectFile,
  onMenuEvent,
  pickOpenFile,
  probeStorage,
} from "@stackits/ui";
import type { EditorRuntime, EditorSession, EditorStores, OpenFlowIpc } from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
import { AppShell } from "./layout/AppShell.js";
import { EditorRuntimeProvider, EditorStoresProvider, WebThemeProvider } from "./stores-context.js";

export interface AppProps {
  /**
   * Synchronous backend injection point. When supplied, the shell uses `bootEditor` with this
   * backend (tests inject a headless backend; Konva control tests inject `KonvaBackend.create()`).
   * Takes precedence over `rendererFactory` so existing control tests stay deterministic.
   */
  readonly backendFactory?: () => RendererBackend;
  /**
   * Asynchronous renderer-façade injection point. Defaults to `createRendererAsync("pixi")`, the
   * production default engine. Tests inject a stub façade so they never load WebGL.
   */
  readonly rendererFactory?: () => Promise<Renderer>;
}

const defaultRendererFactory = (): Promise<Renderer> => createRendererAsync("pixi");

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
export function App({
  backendFactory,
  rendererFactory = defaultRendererFactory,
}: AppProps = {}): ReactElement {
  const stores = useStores();
  const [runtime, setRuntime] = useState<EditorRuntime | null>(null);
  const [hostReady] = useState(() => isDesktopHost());

  useEffect(() => {
    // StrictMode mounts, unmounts and remounts in development. An async boot may still be in
    // flight when cleanup runs; `cancelled` prevents a stale session from being published and
    // disposes the renderer that finished after its effect was torn down.
    let cancelled = false;
    let activeRuntime: EditorRuntime | undefined;
    let activeRenderer: Renderer | undefined;

    void (async () => {
      let session: EditorSession;
      if (backendFactory !== undefined) {
        // Synchronous seam: no await, so the session is published in the same tick as the effect.
        session = bootEditor({
          hostId: "stackits-canvas",
          backend: backendFactory(),
          documentName: "未命名",
          pagePreset: "single-column",
        });
      } else {
        const renderer = await rendererFactory();
        session = await bootEditorAsync({
          hostId: "stackits-canvas",
          renderer,
          documentName: "未命名",
          pagePreset: "single-column",
        });
      }

      if (cancelled) {
        // The effect was torn down while we awaited; never publish a stale session.
        session.renderer.unmount();
        return;
      }

      activeRenderer = session.renderer;
      stores.open(session.document, null);
      activeRuntime = createEditorRuntime({ session, stores, ipc: hostIpc });
      setRuntime(activeRuntime);
    })();

    return (): void => {
      cancelled = true;
      setRuntime(null);
      activeRuntime?.dispose();
      activeRenderer?.unmount();
      stores.close();
      stores.dispose();
    };
  }, [stores, backendFactory, rendererFactory]);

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
