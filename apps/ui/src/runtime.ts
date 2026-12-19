/**
 * Editor runtime (S0-UI-1).
 *
 * Assembles the already-booted renderer, the editor stores and the IO status store into the single
 * object the React tree calls. The renderer is mounted by `bootEditor` in `App.tsx` (a DOM host must
 * exist first); this module owns everything after that point, including the one viewport subscription
 * and menu-event routing.
 */

import type { Renderer } from "@stackits/renderer";

import type { EditorSession } from "./boot.js";
import { createOpenFlow } from "./open-flow.js";
import type { OpenFlowActions, OpenFlowIpc } from "./open-flow.js";
import type { EditorStores } from "./stores/editor-stores.js";
import { createIoStatusStore } from "./stores/io-status-store.js";
import type { IoStatusStore } from "./stores/io-status-store.js";
import type { MenuEventPayload } from "./tauri-bridge.js";
import { bindViewportSync } from "./viewport-sync.js";

/** Everything the runtime needs to be assembled. */
export interface CreateEditorRuntimeOptions {
  readonly session: EditorSession;
  readonly stores: EditorStores;
  readonly ipc: OpenFlowIpc;
  readonly renderer?: Renderer;
}

/** Public runtime surface consumed by `apps/ui/web`. */
export interface EditorRuntime {
  readonly stores: EditorStores;
  readonly io: IoStatusStore;
  readonly renderer: Renderer;
  readonly openFile: OpenFlowActions["openFile"];
  readonly openStackits: OpenFlowActions["openStackits"];
  readonly handleMenuAction: (payload: MenuEventPayload) => Promise<boolean>;
  dispose(): void;
}

/**
 * Assemble the runtime and bind the camera subscription.
 *
 * @param options - Boot session, stores and the injected host bridge.
 * @returns The runtime for the React tree.
 */
export function createEditorRuntime(options: CreateEditorRuntimeOptions): EditorRuntime {
  const renderer = options.renderer ?? options.session.renderer;
  const io = createIoStatusStore();
  const flow = createOpenFlow({ ipc: options.ipc, renderer, stores: options.stores, io });
  const disposeViewport = bindViewportSync(options.stores, renderer);

  return {
    stores: options.stores,
    io,
    renderer,
    openFile: (path) => flow.openFile(path),
    openStackits: (path) => flow.openStackits(path),
    handleMenuAction: (payload) => flow.handleMenuAction(payload.action, payload),
    dispose: () => {
      disposeViewport();
      io.getState().reset();
    },
  };
}
