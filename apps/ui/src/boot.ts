/**
 * @stackits/ui — composition root for the editor shell.
 *
 * This package is the only one allowed to depend on every other TS package; it wires the document
 * model, the renderer façade, and the service layer together. In S0-1.1 it is deliberately
 * framework-free (no React yet): the shell story adds the React tree on top of `bootEditor`, and
 * keeping the composition root testable without a DOM is worth more than an empty `<App/>` today.
 */

import type { Document } from "@stackits/shared-types";
import type { Renderer, RendererBackend } from "@stackits/renderer";
import { createRendererForBackend, createViewport } from "@stackits/renderer";
import type { PagePreset } from "@stackits/services";
import { createDocument } from "@stackits/services";

/** Everything the shell needs after startup. */
export interface EditorSession {
  /** The single source of truth; the renderer only ever reads it. */
  readonly document: Document;
  /** Renderer façade — the shell never sees the backend type. */
  readonly renderer: Renderer;
}

export interface BootEditorOptions {
  /** Host element id the renderer mounts into. */
  readonly hostId: string;
  /** Canvas backend chosen by the shell (Konva in the app, headless in tests). */
  readonly backend: RendererBackend;
  readonly documentName?: string;
  readonly pagePreset?: PagePreset;
  readonly viewport?: { readonly width: number; readonly height: number };
}

export interface BootEditorAsyncOptions {
  /** Host element id the renderer mounts into. */
  readonly hostId: string;
  /**
   * An already-constructed renderer façade, or a promise of one — the composition root owns
   * construction (e.g. `createRendererAsync("pixi")`), boot only awaits, mounts and renders.
   * Keeping this a `Renderer` means no Pixi/Konva type ever crosses into `apps/ui`, and the
   * synchronous seam stays intact.
   */
  readonly renderer: Renderer | Promise<Renderer>;
  readonly documentName?: string;
  readonly pagePreset?: PagePreset;
  readonly viewport?: { readonly width: number; readonly height: number };
}

/**
 * Bind an already-built document and renderer façade into a session.
 * Shared by the synchronous (`bootEditor`) and asynchronous (`bootEditorAsync`) paths.
 */
function finishSession(document: Document, renderer: Renderer, hostId: string): EditorSession {
  renderer.mount(hostId);
  renderer.render(document);
  return { document, renderer };
}

/**
 * Create a new session: one document plus a renderer bound to it.
 *
 * @throws RangeError when the document name is blank or the viewport is non-positive.
 */
export function bootEditor(options: BootEditorOptions): EditorSession {
  const documentName = options.documentName?.trim() ?? "Untitled";
  if (documentName.length === 0) throw new RangeError("documentName must not be blank");

  const preset = options.pagePreset ?? "single-column";
  const document = createDocument({ name: documentName, preset });

  const viewport = options.viewport ?? {
    width: document.canvas.width,
    height: document.canvas.height,
  };
  const renderer = createRendererForBackend(options.backend, viewport.width, viewport.height);
  return finishSession(document, renderer, options.hostId);
}

/**
 * Async counterpart of {@link bootEditor} for backends whose construction awaits (PixiJS v8 calls
 * `Application.init()`). The renderer is constructed by the caller and passed in already ready, so
 * this function introduces no drawing-library type and stays a pure composition step.
 *
 * @throws RangeError when the document name is blank.
 */
export async function bootEditorAsync(options: BootEditorAsyncOptions): Promise<EditorSession> {
  const documentName = options.documentName?.trim() ?? "Untitled";
  if (documentName.length === 0) throw new RangeError("documentName must not be blank");

  const renderer = await options.renderer;
  const preset = options.pagePreset ?? "single-column";
  const document = createDocument({ name: documentName, preset });
  const viewport = options.viewport ?? {
    width: document.canvas.width,
    height: document.canvas.height,
  };
  renderer.setViewport(createViewport(viewport.width, viewport.height));
  return finishSession(document, renderer, options.hostId);
}
