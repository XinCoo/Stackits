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
import { createRendererForBackend } from "@stackits/renderer";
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
  renderer.mount(options.hostId);
  renderer.render(document);

  return { document, renderer };
}
