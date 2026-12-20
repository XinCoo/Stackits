/**
 * Renderer contract (architecture rule 2).
 *
 * Everything the UI needs to talk to a renderer lives here, in the package that owns the document
 * model — so that the interface cannot accidentally mention a drawing library's types. A backend
 * implements {@link RendererBackend}; the UI only ever sees {@link Renderer}.
 *
 * This file is deliberately DOM-free and library-free: the host element is identified by a string,
 * images leave as `Uint8Array`, and no `HTMLElement`, `CanvasRenderingContext2D` or third-party
 * node type appears in any signature. That is what makes swapping the drawing library a change to
 * one backend instead of a change to every caller.
 */

import type { DocumentModel, NodeId, StrokeStyle } from "./document.js";
import type { Matrix, Point } from "./matrix.js";

/** `Point` in document coordinates; `Vec2` remains as the historical alias for it. */
export type { Point, Vec2 } from "./matrix.js";

/**
 * Viewport state: what part of the document is on screen, and at what scale.
 *
 * `zoom` and `devicePixelRatio` are separate on purpose — zoom is a user action, DPR is a property
 * of the screen. Conflating them is what makes exported images come out at the wrong resolution.
 */
export interface Viewport {
  /**
   * Visible width in CSS pixels (screen space), NOT document units.
   * Divide by `zoom` to obtain the visible document span: `width / zoom`.
   * This is the contract culling uses to derive the visible document rectangle.
   */
  readonly width: number;
  /**
   * Visible height in CSS pixels (screen space), NOT document units.
   * Divide by `zoom` to obtain the visible document span: `height / zoom`.
   */
  readonly height: number;
  /** Document → screen scale; `1` means 100%. */
  readonly zoom: number;
  /** Top-left corner of the visible area, in document units. */
  readonly origin: Point;
  /** Device pixel ratio reported by the host (webviews may report fractional values). */
  readonly devicePixelRatio: number;
}

/** A hit-test result, ordered from topmost to bottom as the user perceives z-order. */
export interface HitResult {
  readonly nodeId: NodeId;
  readonly layerId: string;
  /** Distance from the pointer to the shape in document units; `0` inside a filled shape. */
  readonly distance: number;
}

/** Capabilities a backend declares, so the UI can degrade instead of feature-detecting a library. */
export interface RendererCapabilities {
  readonly supportsText: boolean;
  readonly supportsImages: boolean;
  readonly supportsGradients: boolean;
  /** Whether the backend can rasterise a subregion to PNG/JPEG bytes. */
  readonly supportsRasterExport: boolean;
  /** True when rendering happens off the main thread (worker/offscreen). */
  readonly offMainThread: boolean;
}

/** Options for a single render pass. */
export interface RenderOptions {
  /** Draw only these layer ids; `null` means "respect document visibility". */
  readonly layerFilter?: readonly string[] | null;
  /** Skip these node ids — used for live drag previews without mutating the document. */
  readonly hiddenNodeIds?: ReadonlySet<NodeId>;
  /** Draw selection outlines on top of content. */
  readonly showSelection?: boolean;
  /** Node ids to outline as selected. */
  readonly selection?: readonly NodeId[];
}

/** Rasterisation parameters for {@link RendererBackend.toRaster}. */
export interface RasterOptions {
  readonly mimeType: "image/png" | "image/jpeg";
  /** Encoder quality for lossy formats, 0..1. */
  readonly quality: number;
  /** Pixels per document unit; usually the viewport zoom × device pixel ratio. */
  readonly pixelRatio: number;
}

/**
 * A partial update to one node.
 *
 * Patches are the only way external code changes geometry through the renderer: a renderer that
 * receives a whole document cannot tell what moved, so it repaints everything. Absent fields mean
 * "unchanged" — this is what lets a drag of one handle stay a single-node update on a 200k-node
 * document.
 */
export interface NodePatch {
  readonly nodeId: NodeId;
  /** Replacement world matrix, already flattened (rule 3). */
  readonly transform?: Matrix;
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly locked?: boolean;
  readonly name?: string;
  readonly fill?: string;
  /** `null` removes the stroke; omitted leaves it untouched. */
  readonly stroke?: StrokeStyle | null;
  /** New path data for a path node; `originalD` is never patched (rule 4). */
  readonly d?: string;
}

/** What an export produces. Kept declarative so the UI can offer exactly what a backend supports. */
export type ExportFormat = "png" | "jpeg" | "svg" | "pdf";

/**
 * Export request.
 *
 * `area` is in document units and defaults to the canvas rectangle: exporting a panel of a figure
 * must not depend on what happens to be scrolled into view.
 */
export interface ExportOptions {
  readonly format: ExportFormat;
  /** Pixels per document unit for raster formats; ignored by vector formats. */
  readonly pixelRatio: number;
  /** Encoder quality for lossy formats, 0..1. */
  readonly quality: number;
  /** Background paint; `null` keeps transparency. */
  readonly background: string | null;
  /** Region to export, `[x, y, width, height]` in document units; defaults to the canvas. */
  readonly area?: readonly [number, number, number, number];
  /** Include nodes hidden in the document (review copies of a draft). */
  readonly includeHidden?: boolean;
}

/**
 * The rendering backend: the only place a drawing library is allowed to appear.
 *
 * Lifecycle is `mount` → N × `render` → `unmount`. Every method tolerates being called out of
 * order by throwing {@link RendererNotMountedError} rather than crashing the UI.
 */
export interface RendererBackend {
  readonly capabilities: RendererCapabilities;
  /** Attach to a host element identified by id (a string, so this package stays DOM-typed-free). */
  mount(hostElementId: string): void;
  unmount(): void;
  render(doc: DocumentModel, viewport: Viewport, options?: RenderOptions): void;
  /** Hit-test in document coordinates; returns `[]` when nothing is under the point. */
  hitTest(doc: DocumentModel, point: Point, tolerance: number): HitResult[];
  /**
   * Apply partial updates without a full document sync.
   *
   * Optional: a backend that cannot patch (e.g. a pure raster backend) may omit it and accept a
   * full {@link render} instead. The façade detects the absence and degrades.
   */
  patch?(doc: DocumentModel, patches: readonly NodePatch[]): void;
  /**
   * Move the viewport without touching the document or the shape tree.
   *
   * Optional: a scene-graph backend can apply one flat container transform (stage scale/x/y), which
   * lets pan/zoom stay a GPU-only operation. A backend with no such container omits it and the façade
   * falls back to a full {@link render}. Never used to change document coordinates.
   */
  applyViewport?(viewport: Viewport): void;
  /**
   * Paint the already-built scene (a batched draw in a scene graph).
   *
   * Optional: must not traverse the document or create/destroy shapes when present. The façade calls
   * this from {@link Renderer.redraw} and only falls back to a full render when it is absent.
   */
  requestDraw?(): void;
  /** Convert a screen point (CSS pixels, host-relative) to document coordinates. */
  screenToDocument(point: Point, viewport: Viewport): Point;
  /** Convert document coordinates to screen points. */
  documentToScreen(point: Point, viewport: Viewport): Point;
  /** Rasterise the current view; returns encoded bytes (no DOM type leaks). */
  toRaster(options: RasterOptions): Promise<Uint8Array>;
  /**
   * Export the document, or a region of it, in one of the supported formats.
   *
   * Optional for the same reason as {@link RendererBackend.patch}: SVG and PDF export do not need a
   * raster pipeline, and a backend that only paints pixels should not have to stub them out.
   */
  export?(options: ExportOptions): Promise<Uint8Array>;
}

/**
 * The façade the UI talks to.
 *
 * Adds viewport bookkeeping and lifecycle guards around a backend so that every backend does not
 * have to re-implement them. This is the type components import; the concrete class lives in
 * `@stackits/renderer`.
 */
export interface Renderer {
  readonly capabilities: RendererCapabilities;
  mount(hostElementId: string): void;
  unmount(): void;
  isMounted(): boolean;
  setViewport(viewport: Viewport): void;
  getViewport(): Viewport;
  /** Re-render with the last document and viewport. */
  redraw(): void;
  render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void;
  /** Apply node patches to the mounted scene without re-syncing the whole document. */
  updateNodes(patches: readonly NodePatch[]): void;
  hitTest(doc: DocumentModel, point: Point, tolerance?: number): HitResult[];
  screenToDocument(point: Point): Point;
  documentToScreen(point: Point): Point;
  toRaster(options?: Partial<RasterOptions>): Promise<Uint8Array>;
  export(options: ExportOptions): Promise<Uint8Array>;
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
 * Compose the world matrix of a node from its ancestor chain (rule 3).
 *
 * The document stores flattened matrices; this exists for import (converting a nesting chain) and
 * for hit-testing a subtree, never as a way to keep nesting alive at runtime.
 */
export function composeWorldTransform(chain: readonly Matrix[]): Matrix {
  let result: Matrix = [1, 0, 0, 1, 0, 0];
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
 *
 * Lives beside the contract so every backend shares one definition of "drawable"; a backend that
 * re-derives it will disagree with the others about zero-opacity groups.
 */
export function isNodeDrawable(
  node: { readonly id: NodeId; readonly visible: boolean; readonly opacity: number },
  options: RenderOptions | undefined,
  parentVisible: boolean,
): boolean {
  if (!parentVisible) return false;
  if (!node.visible) return false;
  if (node.opacity <= 0) return false;
  if (options?.hiddenNodeIds?.has(node.id) === true) return false;
  return true;
}
