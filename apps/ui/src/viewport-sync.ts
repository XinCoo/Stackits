/**
 * The single bridge from the shell camera to the renderer (S0-UI-1).
 *
 * `AppShell` dispatches store actions only; this module subscribes to the app store and is the sole
 * business caller of `renderer.setViewport()`. Keeping it in `src/` makes the subscription testable
 * without React and enforces the "view never touches the renderer" boundary.
 */

import type { Renderer } from "@stackits/renderer";
import type { StoreApi } from "zustand/vanilla";

import type { AppState } from "./stores/app-store.js";
import type { DocumentStoreState } from "./stores/document-store.js";
import { clampPan, toRendererViewport } from "./viewport-math.js";

/** Stores the synchronizer reads. */
export interface ViewportSyncStores {
  readonly app: StoreApi<AppState>;
  readonly doc: StoreApi<DocumentStoreState>;
}

/**
 * Subscribe camera changes to the renderer and paint immediately.
 *
 * The first call establishes the renderer camera from the store; later calls redraw with the last
 * document. Panning is clamped against the open document so the content cannot be lost off screen.
 *
 * @param stores - Editor stores (app camera, document canvas size).
 * @param renderer - The mounted renderer façade.
 * @returns A disposer that removes the subscription.
 */
export function bindViewportSync(stores: ViewportSyncStores, renderer: Renderer): () => void {
  const sync = (): void => {
    const app = stores.app.getState();
    const document = stores.doc.getState().doc;
    const size = { width: app.canvasSize.width, height: app.canvasSize.height };
    const candidate = clampPan(
      app.viewport,
      size,
      document === null ? size : { width: document.canvas.width, height: document.canvas.height },
    );
    renderer.setViewport(toRendererViewport(candidate, size));
    renderer.redraw();
  };

  sync();
  return stores.app.subscribe(sync);
}
