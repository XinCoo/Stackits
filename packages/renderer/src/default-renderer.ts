/**
 * Default {@link Renderer} façade: owns a backend, tracks the current viewport, and keeps the
 * lifecycle invariants in one place instead of in every backend.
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

/** Default hit tolerance in CSS pixels; callers can override per invocation. */
export const DEFAULT_HIT_TOLERANCE = 4;

/** Standard viewport for a 1:1, origin-at-top-left view. */
export function createViewport(width: number, height: number): Viewport {
  return {
    width,
    height,
    zoom: 1,
    origin: { x: 0, y: 0 },
    devicePixelRatio: 1,
  };
}

/** Backend-agnostic renderer façade. */
export class DefaultRenderer implements Renderer {
  public readonly capabilities: RendererCapabilities;

  private readonly backend: RendererBackend;
  private viewport: Viewport;
  private lastDocument: DocumentModel | null = null;
  private lastOptions: RenderOptions | undefined;
  private mounted = false;

  public constructor(backend: RendererBackend, initialViewport: Viewport) {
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

  public setViewport(viewport: Viewport): void {
    this.viewport = viewport;
  }

  public getViewport(): Viewport {
    return this.viewport;
  }

  public redraw(): void {
    if (this.lastDocument === null) return;
    this.render(this.lastDocument, this.viewport, this.lastOptions);
  }

  public render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    if (viewport !== undefined) this.viewport = viewport;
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

/** Convenience: build a façade over a backend with a default 1:1 viewport. */
export function createRenderer(backend: RendererBackend, width = 800, height = 600): Renderer {
  return new DefaultRenderer(backend, createViewport(width, height));
}

/** Re-export for consumers that need to type a selection without importing shared-types twice. */
export type Selection = readonly NodeId[];
