/**
 * Default {@link Renderer} façade: owns a backend, tracks the current viewport, and keeps the
 * lifecycle invariants in one place instead of in every backend.
 *
 * The façade is deliberately thin — it validates, remembers the last document, and forwards. That
 * keeps the "document model is the only truth" rule intact: the façade never caches node geometry,
 * so a stale copy cannot outlive a document edit.
 */

import type { DocumentModel, ExportOptions, NodeId, NodePatch, Vec2 } from "@stackits/shared-types";
import type {
  HitResult,
  RasterOptions,
  RenderOptions,
  Renderer,
  RendererBackend,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererCapabilityError, RendererNotMountedError } from "./renderer.js";
import {
  assertValidViewport,
  createViewport,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "./viewport.js";

/** Default hit tolerance in CSS pixels; callers can override per invocation. */
export const DEFAULT_HIT_TOLERANCE = 4;

/** Backend-agnostic renderer façade. */
export class DefaultRenderer implements Renderer {
  public readonly capabilities: RendererCapabilities;

  private readonly backend: RendererBackend;
  private viewport: Viewport;
  private lastDocument: DocumentModel | null = null;
  private lastOptions: RenderOptions | undefined;
  private mounted = false;

  public constructor(backend: RendererBackend, initialViewport: Viewport) {
    assertValidViewport(initialViewport);
    this.backend = backend;
    this.capabilities = backend.capabilities;
    this.viewport = initialViewport;
  }

  public mount(hostElementId: string): void {
    this.backend.mount(hostElementId);
    this.mounted = true;
  }

  public unmount(): void {
    if (this.mounted) this.backend.unmount();
    this.mounted = false;
    this.lastDocument = null;
  }

  public isMounted(): boolean {
    return this.mounted;
  }

  /**
   * Replace the viewport.
   *
   * @throws InvalidViewportError - Any field is non-finite, or `zoom`/`width`/`height` is not
   *   positive. Validated on the way in so that a bad viewport can never reach `hitTest`.
   */
  public setViewport(viewport: Viewport): void {
    assertValidViewport(viewport);
    this.viewport = viewport;
    // Pan/zoom is a container transform in backends that have one; no document walk, no shape churn.
    // An unmounted renderer only records the viewport — mount()/render() will apply it.
    if (this.mounted) this.backend.applyViewport?.(viewport);
  }

  public getViewport(): Viewport {
    return this.viewport;
  }

  public redraw(): void {
    if (this.lastDocument === null) return;
    // requestDraw paints the existing scene (e.g. Konva layer.batchDraw). Backends without a
    // scene graph fall back to a full pass, preserving the pre-optimisation contract.
    if (this.backend.requestDraw !== undefined) {
      this.backend.requestDraw();
      return;
    }
    this.render(this.lastDocument, this.viewport, this.lastOptions);
  }

  public render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    if (viewport !== undefined) {
      assertValidViewport(viewport);
      this.viewport = viewport;
    }
    this.lastDocument = doc;
    this.lastOptions = options;
    this.backend.render(doc, this.viewport, options);
  }

  public hitTest(doc: DocumentModel, point: Vec2, tolerance = DEFAULT_HIT_TOLERANCE): HitResult[] {
    this.assertMounted();
    return this.backend.hitTest(doc, point, tolerance);
  }

  public screenToDocument(point: Vec2): Vec2 {
    this.assertMounted();
    return this.backend.screenToDocument(point, this.viewport);
  }

  public documentToScreen(point: Vec2): Vec2 {
    this.assertMounted();
    return this.backend.documentToScreen(point, this.viewport);
  }

  public async toRaster(options: Partial<RasterOptions> = {}): Promise<Uint8Array> {
    this.assertMounted();
    return this.backend.toRaster({
      mimeType: options.mimeType ?? "image/png",
      quality: options.quality ?? 1,
      pixelRatio: options.pixelRatio ?? this.viewport.devicePixelRatio,
    });
  }

  public updateNodes(patches: readonly NodePatch[]): void {
    this.assertMounted();
    if (this.lastDocument === null) {
      throw new RendererNotMountedError();
    }

    // A backend that can patch avoids repainting 200k nodes for a one-handle drag; one that cannot
    // falls back to a full pass, which is correct but slower. Either way the document model stays
    // the source of truth — the renderer only receives what changed.
    if (this.backend.patch !== undefined) {
      this.backend.patch(this.lastDocument, patches);
      return;
    }
    this.backend.render(this.lastDocument, this.viewport, this.lastOptions);
  }

  public async export(options: ExportOptions): Promise<Uint8Array> {
    this.assertMounted();
    if (this.backend.export === undefined) {
      throw new RendererCapabilityError(`export to ${options.format}`);
    }
    return this.backend.export(options);
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}

/**
 * Build a façade over a backend you constructed yourself.
 *
 * Renamed from `createRenderer` in S0-5.1: the kind-based factory took that name, and having two
 * functions called `createRenderer` — one taking a backend, one taking a string — is exactly the
 * kind of overload that compiles fine and misleads every reader.
 *
 * @param backend - The backend to drive; its `capabilities` become the façade's.
 * @param width - Initial visible width in document units.
 * @param height - Initial visible height in document units.
 * @returns A mounted-capable façade.
 */
export function createRendererForBackend(
  backend: RendererBackend,
  width = 800,
  height = 600,
): Renderer {
  return new DefaultRenderer(backend, createViewport(width, height));
}

/**
 * Convert a screen point to document coordinates using pure geometry.
 *
 * Exposed for backends that do not need to override the transform, and for tests that check the
 * façade and a backend agree on the sign convention.
 */
export { screenToDocumentPoint, documentToScreenPoint };

/** Re-export for consumers that need to type a selection without importing shared-types twice. */
export type Selection = readonly NodeId[];
