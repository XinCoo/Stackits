/**
 * Renderer abstraction (architecture rule 2).
 *
 * HARD RULE: no type in this file — or anywhere in this package's public surface — may come from
 * Konva, Canvas2D, or any other rendering library. The renderer is a *view*: it consumes the
 * document model and paints it. Swapping Konva for WebGL later must not touch document code.
 *
 * A backend implements {@link RendererBackend}; the UI only ever sees {@link Renderer}.
 */

import type { Document, Mat2D, Node, NodeId, Vec2 } from "@stackits/shared-types";

/** Pixel ratio handling for HiDPI screens. */
export interface Viewport {
  /** Visible width in document units. */
  readonly width: number;
  readonly height: number;
  /** Document -> screen scale, 1 = 100%. */
  readonly zoom: number;
  /** Top-left corner of the view in document units. */
  readonly origin: Vec2;
  /** Device pixel ratio reported by the host (Tauri webview can report fractional values). */
  readonly devicePixelRatio: number;
}

/** A hit-test result, ordered from topmost to bottom, as the user perceives z-order. */
export interface HitResult {
  readonly nodeId: NodeId;
  readonly layerId: string;
  /** Distance from the pointer to the shape, in document units; `0` when inside a filled shape. */
  readonly distance: number;
}

/**
 * Capabilities a backend declares, so the UI can degrade gracefully instead of feature-detecting
 * a concrete library.
 */
export interface RendererCapabilities {
  readonly supportsText: boolean;
  readonly supportsImages: boolean;
  readonly supportsGradients: boolean;
  /** Whether the backend can rasterise a subregion to a PNG/JPEG blob for export. */
  readonly supportsRasterExport: boolean;
  /** True when rendering happens off the main thread (worker/offscreen). */
  readonly offMainThread: boolean;
}

/** Options for a render pass. */
export interface RenderOptions {
  /** Draw only these layers (ids); `null` means "respect document visibility". */
  readonly layerFilter?: readonly string[] | null;
  /** Skip nodes whose id is in this set — used for live drag previews without mutating the doc. */
  readonly hiddenNodeIds?: ReadonlySet<NodeId>;
  /** Draw selection outlines on top of content. */
  readonly showSelection?: boolean;
  /** Node ids to outline as selected. */
  readonly selection?: readonly NodeId[];
}

/**
 * The rendering backend. Implemented by `KonvaBackend` (S1) and, later, by a WebGL/WebGPU backend.
 *
 * Lifecycle: `mount` -> N × `render` -> `unmount`. Every method must be tolerant of being called
 * before `mount` by throwing {@link RendererNotMountedError} rather than crashing the UI.
 */
export interface RendererBackend {
  readonly capabilities: RendererCapabilities;
  /** Attach to a host element identified by id (a string, so this package stays DOM-typed-free). */
  mount(hostElementId: string): void;
  unmount(): void;
  render(doc: Document, viewport: Viewport, options?: RenderOptions): void;
  /** Hit-test in document coordinates. Must return `[]` when nothing is under the point. */
  hitTest(doc: Document, point: Vec2, tolerance: number): HitResult[];
  /** Convert a screen point (CSS pixels, host-relative) to document coordinates. */
  screenToDocument(point: Vec2, viewport: Viewport): Vec2;
  /** Convert document coordinates to screen points. */
  documentToScreen(point: Vec2, viewport: Viewport): Vec2;
  /** Rasterise the current view; returns encoded bytes as a `Uint8Array` (no DOM type leaks). */
  toRaster(options: RasterOptions): Promise<Uint8Array>;
}

export interface RasterOptions {
  readonly mimeType: "image/png" | "image/jpeg";
  /** Encoder quality for lossy formats, 0..1. */
  readonly quality: number;
  readonly pixelRatio: number;
}

/** Raised when a backend method is used before `mount` or after `unmount`. */
export class RendererNotMountedError extends Error {
  public constructor() {
    super("Renderer backend used before mount() or after unmount()");
    this.name = "RendererNotMountedError";
  }
}

/** Raised when a backend cannot honour a request (e.g. raster export unsupported). */
export class RendererCapabilityError extends Error {
  public constructor(capability: string) {
    super(`Renderer backend does not support: ${capability}`);
    this.name = "RendererCapabilityError";
  }
}

/**
 * The façade the UI talks to. Adds viewport bookkeeping and lifecycle guards around a backend so
 * that every backend implementation does not have to re-implement them.
 */
export interface Renderer {
  readonly capabilities: RendererCapabilities;
  mount(hostElementId: string): void;
  unmount(): void;
  isMounted(): boolean;
  setViewport(viewport: Viewport): void;
  getViewport(): Viewport;
  /** Re-render with the last document/viewport. */
  redraw(): void;
  render(doc: Document, viewport?: Viewport, options?: RenderOptions): void;
  hitTest(doc: Document, point: Vec2, tolerance?: number): HitResult[];
  screenToDocument(point: Vec2): Vec2;
  documentToScreen(point: Vec2): Vec2;
  toRaster(options?: Partial<RasterOptions>): Promise<Uint8Array>;
}

/** Compose the world matrix of a node from a chain of ancestor matrices (rule 3). */
export function composeWorldTransform(chain: readonly Mat2D[]): Mat2D {
  let result: Mat2D = [1, 0, 0, 1, 0, 0];
  for (const matrix of chain) {
    const [a1, b1, c1, d1, e1, f1] = result;
    const [a2, b2, c2, d2, e2, f2] = matrix;
    result = [
      a1 * a2 + c1 * b2,
      b1 * a2 + d1 * b2,
      a1 * c2 + c1 * d2,
      b1 * c2 + d1 * d2,
      a1 * e2 + c1 * f2 + e1,
      b1 * e2 + d1 * f2 + f1,
    ];
  }
  return result;
}

/**
 * Decide whether a node contributes to the current pass.
 * Kept in this package (not the backend) so every backend shares one definition of "drawable".
 */
export function isNodeDrawable(
  node: Node,
  options: RenderOptions | undefined,
  parentVisible: boolean,
): boolean {
  if (!parentVisible) return false;
  if (!node.visible) return false;
  if (node.opacity <= 0) return false;
  if (options?.hiddenNodeIds?.has(node.id) === true) return false;
  return true;
}
