# Story S0-UI-3 视口裁剪 交付文件

> 本文件由 `node scripts/bundle-story-s0-ui-3.mjs` 从仓库实际文件生成，请勿手工编辑。
> 分层顺序：坐标口径契约 → 纯裁剪模块 → Konva 后端集成 → 包接线 → 单测 → ADR。
> 硬规则 2（接口零 Konva 泄漏）与硬规则 8（不阻塞 UI）贯穿全篇；ADR 0014 记录两项裁决。

## 1. 坐标契约（Viewport 口径消歧）

### `packages/shared-types/src/renderer.ts`

```ts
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
```

## 2. 纯裁剪模块（无 DOM / 无 Konva / 无捕获组）

### `packages/renderer/src/culling.ts`

```ts
/**
 * Viewport culling — pure geometry, no drawing library, no DOM measurement (architecture rules 2/8).
 *
 * ## Coordinate contract (S0-UI-3 decision 3)
 *
 * `Viewport.width`/`height` are **CSS pixels** (screen space). The visible rectangle in document
 * units is therefore `origin … origin + size / zoom`, NOT `origin … origin + size`. Dividing by
 * `zoom` is what makes culling agree with `documentToScreenPoint`/`screenToDocumentPoint` at any
 * zoom level. See the JSDoc on `Viewport` in `@stackits/shared-types` for the same clarification.
 *
 * ## Why no DOM measurement (S0-UI-3 decision 1)
 *
 * Bounds are computed from model facts only: `path.d` numbers are parsed numerically, `text` width
 * is estimated as `chars × fontSize × 0.6`. `measureText`, `getClientRect` and similar APIs are
 * never called — those would turn a pure function into a forced layout and block the UI thread.
 * The estimate is deliberately conservative for paths (control points and arc parameters are
 * counted as corners), so a visible node is never culled by accident.
 *
 * ## Caching
 *
 * `nodeLocalBounds` memoises in a `WeakMap` keyed by the node object. This is a lazy cache with
 * automatic GC eviction — stronger than a fixed LRU here because documents are immutable snapshots
 * and pan/zoom reuses the same node objects. A 50k-node `d` parse is paid once per document, not
 * once per frame.
 */

import type { DocumentModel, Matrix, NodeId, SceneNode, TextNode } from "@stackits/shared-types";

/** Axis-aligned bounding box in document coordinates. */
export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** One drawable candidate produced by a traversal; consumers attach their own payload via `T`. */
export interface CullCandidate<TNode = SceneNode> {
  readonly node: TNode;
  /** Paint-order index of the candidate; used as a stable tie-break when ranking by distance. */
  readonly order: number;
  /** World-space AABB used for intersection and ranking. */
  readonly bounds: Bounds;
}

/** Empty/zero box; returned for containers and degenerate geometry. */
export const EMPTY_BOUNDS: Bounds = Object.freeze({ minX: 0, minY: 0, maxX: 0, maxY: 0 });

/**
 * Numeric tokens in SVG path data. No capture groups (防错自检 D): `match` returns only full
 * matches, so a group-index mismatch cannot silently produce an empty result.
 */
const NUMBER_RE = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

/** Pure text-width heuristic; never calls `measureText` or any DOM API. */
const TEXT_WIDTH_FACTOR = 0.6;
/** Conservative line-height for the same reason. */
const TEXT_LINE_HEIGHT_FACTOR = 1.2;

const localBoundsCache = new WeakMap<SceneNode, Bounds>();

/** A neutral point with no dimensions, used when a path has no numeric tokens. */
function boundsFromNumbers(numbers: readonly string[]): Bounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let sawX = false;
  let sawY = false;
  for (let i = 0; i < numbers.length; i += 2) {
    const x = Number(numbers[i]);
    if (Number.isFinite(x)) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      sawX = true;
    }
    const rawY = numbers[i + 1];
    if (rawY !== undefined) {
      const y = Number(rawY);
      if (Number.isFinite(y)) {
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        sawY = true;
      }
    }
  }
  if (!sawX) return EMPTY_BOUNDS;
  return { minX, minY: sawY ? minY : 0, maxX, maxY: sawY ? maxY : 0 };
}

/** Conservative path box: every number is treated as an (x,y) pair. */
function pathLocalBounds(d: string): Bounds {
  const numbers = d.match(NUMBER_RE);
  return numbers === null || numbers.length === 0 ? EMPTY_BOUNDS : boundsFromNumbers(numbers);
}

/** Pure text box — formula source is ignored; the rendered glyph run is estimated numerically. */
function textLocalBounds(node: TextNode): Bounds {
  const lines = node.text.length > 0 ? node.text.split("\n") : [""];
  let maxChars = 0;
  for (const line of lines) maxChars = Math.max(maxChars, line.length);
  const fontSize = Math.max(0, node.fontSize);
  const width = maxChars * fontSize * TEXT_WIDTH_FACTOR;
  const height = lines.length * fontSize * TEXT_LINE_HEIGHT_FACTOR;
  const minX = node.align === "right" ? -width : node.align === "center" ? -width / 2 : 0;
  return { minX, minY: 0, maxX: minX + width, maxY: height };
}

/** Compute bounds from model facts only. Callers should prefer {@link nodeLocalBounds}. */
function computeLocalBounds(node: SceneNode): Bounds {
  switch (node.kind) {
    case "path":
      return pathLocalBounds(node.d);
    case "rect":
    case "image":
    case "component":
      return {
        minX: 0,
        minY: 0,
        maxX: Math.max(0, node.width),
        maxY: Math.max(0, node.height),
      };
    case "ellipse":
      return {
        minX: -Math.max(0, node.radiusX),
        minY: -Math.max(0, node.radiusY),
        maxX: Math.max(0, node.radiusX),
        maxY: Math.max(0, node.radiusY),
      };
    case "line":
      return {
        minX: Math.min(node.x, node.x2),
        minY: Math.min(node.y, node.y2),
        maxX: Math.max(node.x, node.x2),
        maxY: Math.max(node.y, node.y2),
      };
    case "text":
      return textLocalBounds(node);
    case "group":
    case "svg":
      // Containers draw no shape of their own; culling is applied to leaves.
      return EMPTY_BOUNDS;
  }
}

/**
 * Local geometry box, lazily cached per node object.
 *
 * Documents are immutable snapshots, so pan/zoom (which reuses the same node objects) pays the
 * path/text parse only once. The `WeakMap` evicts automatically when a document is replaced.
 */
export function nodeLocalBounds(node: SceneNode): Bounds {
  const cached = localBoundsCache.get(node);
  if (cached !== undefined) return cached;
  const bounds = computeLocalBounds(node);
  localBoundsCache.set(node, bounds);
  return bounds;
}

/** Transform the four corners of a local box by a flat matrix and take the world AABB. */
export function nodeWorldBounds(node: SceneNode, world: Matrix): Bounds {
  const local = nodeLocalBounds(node);
  const [a, b, c, d, e, f] = world;
  const x1 = a * local.minX + c * local.minY + e;
  const y1 = b * local.minX + d * local.minY + f;
  const x2 = a * local.maxX + c * local.minY + e;
  const y2 = b * local.maxX + d * local.minY + f;
  const x3 = a * local.minX + c * local.maxY + e;
  const y3 = b * local.minX + d * local.maxY + f;
  const x4 = a * local.maxX + c * local.maxY + e;
  const y4 = b * local.maxX + d * local.maxY + f;
  return {
    minX: Math.min(x1, x2, x3, x4),
    minY: Math.min(y1, y2, y3, y4),
    maxX: Math.max(x1, x2, x3, x4),
    maxY: Math.max(y1, y2, y3, y4),
  };
}

/**
 * Visible rectangle in document units.
 *
 * `width`/`height` are CSS pixels (screen space); dividing by `zoom` converts them to the
 * document span. A zoom of 0.1 therefore sees 10× the document width, not 1/10.
 *
 * @param margin optional document-unit expansion on every side, to avoid edge popping while panning.
 */
export function visibleDocRect(
  viewport: {
    readonly width: number;
    readonly height: number;
    readonly zoom: number;
    readonly origin: { readonly x: number; readonly y: number };
  },
  margin = 0,
): Bounds {
  const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
  const halfWidth = viewport.width / zoom / 2;
  const halfHeight = viewport.height / zoom / 2;
  const cx = viewport.origin.x + halfWidth;
  const cy = viewport.origin.y + halfHeight;
  return {
    minX: cx - halfWidth - margin,
    minY: cy - halfHeight - margin,
    maxX: cx + halfWidth + margin,
    maxY: cy + halfHeight + margin,
  };
}

/** AABB intersection; touching edges count as intersecting so boundary nodes never pop. */
export function intersects(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** Distance from a point to the nearest point on a box; `0` when the point is inside. */
export function distanceToBounds(bounds: Bounds, x: number, y: number): number {
  const dx = Math.max(bounds.minX - x, 0, x - bounds.maxX);
  const dy = Math.max(bounds.minY - y, 0, y - bounds.maxY);
  return Math.hypot(dx, dy);
}

/**
 * Rank candidates by distance to the viewport centre and keep the nearest `limit`.
 *
 * Ties are broken by paint order so the selection is deterministic. The caller must restore paint
 * order before creating shapes (the ranking order is for *selection*, not for z-order).
 */
export function nearestFirst<T extends CullCandidate>(
  candidates: readonly T[],
  centreX: number,
  centreY: number,
  limit: number,
): T[] {
  if (limit <= 0) return [];
  return [...candidates]
    .sort((a, b) => {
      const delta =
        distanceToBounds(a.bounds, centreX, centreY) - distanceToBounds(b.bounds, centreX, centreY);
      return delta !== 0 ? delta : a.order - b.order;
    })
    .slice(0, limit);
}

/** Centre of the visible document rectangle — the ranking reference for {@link nearestFirst}. */
export function viewportCentre(viewport: {
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly origin: { readonly x: number; readonly y: number };
}): { readonly x: number; readonly y: number } {
  const rect = visibleDocRect(viewport);
  return { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 };
}

/** Number of document layers/leaves scanned by the last cull — useful for perf evidence. */
export interface CullStats {
  readonly considered: number;
  readonly visible: number;
  readonly selected: number;
}

/** Single-frame cap: at most this many shapes are created, nearest ones first. */
export const MAX_VISIBLE_SHAPES = 5000;
/** Shapes created per animation frame once the candidate set exceeds the cap (S0-UI-3 decision 2). */
export const SHAPES_PER_FRAME = 1000;

/** Drain helper used by tests and benchmarks; keeps the pure API free of document traversal. */
export function selectVisible<T extends CullCandidate>(
  candidates: readonly T[],
  viewport: Parameters<typeof visibleDocRect>[0],
  visibleRect = visibleDocRect(viewport),
): T[] {
  const visible = candidates.filter((candidate) => intersects(candidate.bounds, visibleRect));
  if (visible.length <= MAX_VISIBLE_SHAPES) return visible;
  const centre = viewportCentre(viewport);
  return nearestFirst(visible, centre.x, centre.y, MAX_VISIBLE_SHAPES);
}

/** Read-only view of a document's node count, used by the 50k perf assertion. */
export function countNodes(doc: DocumentModel): number {
  return Object.keys(doc.nodes).length;
}

/** Stable identity helper for NodeId-keyed caches in tests. */
export function nodeKey(id: NodeId): string {
  return String(id);
}
```

## 3. Konva 后端集成（唯一 Konva 豁免文件）

### `packages/renderer/src/konva-backend.ts`

```ts
/**
 * Konva backend — the ONLY file in `@stackits/renderer` allowed to import a drawing library
 * (S0-5.2, ADR 0011).
 *
 * ## Boundary
 *
 * The public contract never mentions Konva. This module's exported class has a zero-argument
 * factory (`KonvaBackend.create()`), and the injectable dependency shape below is structural:
 * it is intentionally NOT re-exported from the package index. `pnpm depcheck:arch` allows exactly
 * one `from.pathNot` exception for this file; `package-surface.test.ts` independently asserts
 * that it is the only importer in `src/`.
 *
 * ## Flat transforms (architecture rule 3)
 *
 * `syncDocument` NEVER creates a group for a document group. A group's `childIds` are visited only
 * to preserve paint order and to propagate visibility/opacity; every shape receives one already
 * composed world matrix (`layer.transform × node.transform`) decomposed into flat attributes.
 * Re-applying a group's transform here would double-apply what the document already stores as a
 * resolved matrix.
 *
 * The viewport is a single flat transform on the layer, never a nested group. Document coordinates
 * therefore stay in shapes and screen coordinates in the stage, which is what makes `hitTest` and
 * the pure viewport conversions agree.
 */

import Konva from "konva";

import type { DocumentModel, Matrix, NodeId, SceneNode } from "@stackits/shared-types";
import { decompose, isContainerNode, multiply } from "@stackits/shared-types";

import type {
  ExportOptions,
  HitResult,
  NodePatch,
  RasterOptions,
  RendererBackend,
  RendererCapabilities,
  RenderOptions,
  Viewport,
} from "./renderer.js";
import {
  composeWorldTransform,
  RendererCapabilityError,
  RendererNotMountedError,
} from "./renderer.js";
import { isNodeDrawable } from "./renderer.js";
import { RendererAlreadyMountedError, RendererHostNotFoundError } from "./errors.js";
import { documentToScreenPoint, screenToDocumentPoint } from "./viewport.js";
import {
  MAX_VISIBLE_SHAPES,
  SHAPES_PER_FRAME,
  intersects,
  nearestFirst,
  nodeWorldBounds,
  viewportCentre,
  visibleDocRect,
  type Bounds,
  type CullCandidate,
} from "./culling.js";
/** Minimal structural view of the mount host; no DOM type enters a public signature. */
export interface KonvaHost {
  readonly clientWidth?: number;
  readonly clientHeight?: number;
}

/** Flat, library-independent attributes handed to the shape factory. */
export interface KonvaShapeAttributes {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Degrees: Konva stores rotation in degrees, the document stores radians. */
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly skewX: number;
  readonly opacity: number;
  readonly visible: boolean;
  readonly listening: boolean;
  readonly fill: string | null;
  readonly stroke: string | null;
  readonly strokeWidth: number | null;
  readonly lineCap: "butt" | "round" | "square" | null;
  readonly lineJoin: "miter" | "round" | "bevel" | null;
  readonly dash: readonly number[] | null;
}

/** The stage surface this backend uses. Structural so no Konva namespace type is needed. */
export interface StageLike {
  add(layer: LayerLike): void;
  destroy(): void;
  getIntersection(point: { readonly x: number; readonly y: number }): ShapeLike | null;
  toDataURL(config: Record<string, unknown>): string;
}

/** The layer surface this backend uses. */
export interface LayerLike {
  add(shape: ShapeLike): void;
  destroyChildren(): void;
  destroy(): void;
  position(value: { readonly x: number; readonly y: number }): void;
  scale(value: { readonly x: number; readonly y: number }): void;
}

/** The shape surface this backend uses. */
export interface ShapeLike {
  setAttrs(config: Record<string, unknown>): void;
  setAttr(key: string, value: unknown): void;
  opacity(value?: number): number | this;
  visible(value?: boolean): boolean | this;
  listening(value?: boolean): boolean | this;
  name(value?: string): string | this;
  getClientRect(config: Record<string, unknown>): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  destroy(): void;
}

/** Minimal constructor table read from the Konva default export at module load. */
interface KonvaRuntime {
  readonly Stage: new (config: Record<string, unknown>) => StageLike;
  readonly Layer: new () => LayerLike;
  readonly Rect: new (config: Record<string, unknown>) => ShapeLike;
  readonly Path: new (config: Record<string, unknown>) => ShapeLike;
  readonly Ellipse: new (config: Record<string, unknown>) => ShapeLike;
  readonly Line: new (config: Record<string, unknown>) => ShapeLike;
  readonly Text: new (config: Record<string, unknown>) => ShapeLike;
}

const RUNTIME = Konva as unknown as KonvaRuntime;
const RAD_TO_DEG = 180 / Math.PI;
const FALLBACK_WIDTH = 800;
const FALLBACK_HEIGHT = 600;

/** Resolve a host through `document.getElementById` without naming a DOM type in this module. */
function resolveHostById(hostElementId: string): KonvaHost | null {
  const dom = globalThis as unknown as {
    readonly document?: { getElementById(id: string): KonvaHost | null };
  };
  const element = dom.document?.getElementById(hostElementId);
  return element ?? null;
}

function positiveSize(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Convert flat attributes into a Konva config, omitting fields whose model value is `null`. */
function konvaConfig(attrs: KonvaShapeAttributes): Record<string, unknown> {
  const config: Record<string, unknown> = {
    id: attrs.id,
    name: attrs.name,
    x: attrs.x,
    y: attrs.y,
    rotation: attrs.rotation,
    scaleX: attrs.scaleX,
    scaleY: attrs.scaleY,
    skewX: attrs.skewX,
    skewY: 0,
    opacity: attrs.opacity,
    visible: attrs.visible,
    listening: attrs.listening,
  };
  if (attrs.fill !== null) config.fill = attrs.fill;
  if (attrs.stroke !== null) config.stroke = attrs.stroke;
  if (attrs.strokeWidth !== null) config.strokeWidth = attrs.strokeWidth;
  if (attrs.lineCap !== null) config.lineCap = attrs.lineCap;
  if (attrs.lineJoin !== null) config.lineJoin = attrs.lineJoin;
  if (attrs.dash !== null && attrs.dash.length > 0) config.dash = [...attrs.dash];
  return config;
}

/**
 * Frame scheduler used when more than {@link MAX_VISIBLE_SHAPES} candidates survive culling.
 * Injectable so tests can drain frames deterministically (S0-UI-3 decision 2).
 */
export type FrameScheduler = (task: () => void) => void;

/** Production scheduler: `requestAnimationFrame` when available, a macrotask otherwise. */
function defaultFrameScheduler(task: () => void): void {
  const host = globalThis as unknown as {
    requestAnimationFrame?: (callback: () => void) => number;
    setTimeout?: (callback: () => void, delay: number) => unknown;
  };
  if (host.requestAnimationFrame !== undefined) {
    host.requestAnimationFrame(task);
    return;
  }
  if (host.setTimeout !== undefined) {
    host.setTimeout(task, 0);
    return;
  }
  // No host scheduler (strict Node test env): drain synchronously, still bounded by the cap.
  task();
}

/** Injectable edges of Konva. Production uses {@link DEFAULT_DEPS}; tests inject fakes. */
/** A drawable leaf plus everything needed to flatten it onto the Konva layer. */
interface SceneCandidate extends CullCandidate<SceneNode> {
  readonly layerId: string;
  readonly world: Matrix;
  readonly opacity: number;
}

/** Small document-unit expansion so a node on the viewport edge does not pop while panning. */
const CULL_MARGIN = 16;

export interface KonvaBackendDependencies {
  readonly resolveHost: (hostElementId: string) => KonvaHost | null;
  readonly createStage: (host: KonvaHost, width: number, height: number) => StageLike;
  readonly createLayer: () => LayerLike;
  readonly createShape: (node: SceneNode, attrs: KonvaShapeAttributes) => ShapeLike;
  /** Optional; defaults to `requestAnimationFrame`. Only used above 5000 visible candidates. */
  readonly frameScheduler?: FrameScheduler;
}

/** The one place that knows which Konva shape class represents each document node kind. */
export const DEFAULT_DEPS: KonvaBackendDependencies = {
  resolveHost: resolveHostById,
  createStage: (host, width, height) => new RUNTIME.Stage({ container: host, width, height }),
  createLayer: () => new RUNTIME.Layer(),
  createShape: (node, attrs) => {
    const config = konvaConfig(attrs);
    switch (node.kind) {
      case "path":
        return new RUNTIME.Path({ ...config, data: node.d, fillRule: node.fillRule });
      case "rect":
        return new RUNTIME.Rect({
          ...config,
          width: node.width,
          height: node.height,
          cornerRadius: Math.min(node.cornerRadius, Math.min(node.width, node.height) / 2),
        });
      case "ellipse":
        return new RUNTIME.Ellipse({ ...config, radiusX: node.radiusX, radiusY: node.radiusY });
      case "line":
        return new RUNTIME.Line({ ...config, points: [node.x, node.y, node.x2, node.y2] });
      case "text":
        return new RUNTIME.Text({
          ...config,
          text: node.text,
          fontFamily: node.fontFamily,
          fontSize: node.fontSize,
          fontStyle:
            `${node.italic ? "italic" : ""} ${node.fontWeight >= 600 ? "bold" : ""}`.trim(),
          align: node.align,
        });
      case "image":
        // Asset bytes are resolved by the service layer; S0-5.2 draws a labelled placeholder.
        return new RUNTIME.Rect({
          ...config,
          fill: "transparent",
          stroke: "#888888",
          strokeWidth: 1,
          dash: [4, 2],
          width: node.width,
          height: node.height,
          name: `${attrs.name}:asset:${node.assetId}`,
        });
      case "component":
        return new RUNTIME.Rect({
          ...config,
          fill: "transparent",
          stroke: "#888888",
          strokeWidth: 1,
          dash: [4, 2],
          width: node.width,
          height: node.height,
          name: `${attrs.name}:component:${node.componentId}`,
        });
      case "group":
      case "svg":
        throw new RendererCapabilityError("drawing a container node as a shape");
    }
  },
  frameScheduler: defaultFrameScheduler,
};

/** Read the style facets of a node without duplicating the node union in a second type. */
function styleFacets(
  node: SceneNode,
): Pick<KonvaShapeAttributes, "fill" | "stroke" | "strokeWidth" | "lineCap" | "lineJoin" | "dash"> {
  const rich = node as SceneNode & {
    readonly fill?: string;
    readonly stroke?: {
      readonly paint: string;
      readonly width: number;
      readonly linecap: "butt" | "round" | "square";
      readonly linejoin: "miter" | "round" | "bevel";
      readonly dashArray: readonly number[];
    } | null;
  };
  return {
    fill: rich.fill ?? null,
    stroke: rich.stroke?.paint ?? null,
    strokeWidth: rich.stroke?.width ?? null,
    lineCap: rich.stroke?.linecap ?? null,
    lineJoin: rich.stroke?.linejoin ?? null,
    dash: rich.stroke?.dashArray ?? null,
  };
}

/** Convert one already-flattened world matrix into Konva's flat node attributes. */
function flatAttributes(node: SceneNode, world: Matrix, opacity: number): KonvaShapeAttributes {
  const parts = decompose(world);
  return {
    id: node.id,
    name: `${node.kind}:${node.id}`,
    x: parts.translate[0],
    y: parts.translate[1],
    rotation: parts.rotate * RAD_TO_DEG,
    scaleX: parts.scale[0],
    scaleY: parts.scale[1],
    skewX: parts.skew[0],
    opacity,
    visible: node.visible,
    listening: !node.locked,
    ...styleFacets(node),
  };
}

/** Apply a replacement world matrix from a patch, still flat — never via a nested group. */
function applyFlatMatrix(shape: ShapeLike, world: Matrix): void {
  const parts = decompose(world);
  shape.setAttrs({
    x: parts.translate[0],
    y: parts.translate[1],
    rotation: parts.rotate * RAD_TO_DEG,
    scaleX: parts.scale[0],
    scaleY: parts.scale[1],
    skewX: parts.skew[0],
    skewY: 0,
  });
}

function distanceToRect(
  point: { readonly x: number; readonly y: number },
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
}

function decodeDataUrl(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const atob = (globalThis as unknown as { atob?: (input: string) => string }).atob;
  if (comma < 0 || atob === undefined) {
    throw new RendererCapabilityError("raster export in this environment");
  }
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Konva-backed implementation of the drawing-library-free `RendererBackend` contract. */
export class KonvaBackend implements RendererBackend {
  public readonly capabilities: RendererCapabilities = {
    supportsText: true,
    // Asset bytes are owned by the service layer; S0-5.2 draws a labelled placeholder instead.
    supportsImages: false,
    supportsGradients: false,
    supportsRasterExport: true,
    offMainThread: false,
  };

  private readonly deps: KonvaBackendDependencies;
  private stage: StageLike | null = null;
  private layer: LayerLike | null = null;
  private mounted = false;
  private readonly shapes = new Map<NodeId, ShapeLike>();
  private readonly shapeToNode = new Map<ShapeLike, NodeId>();
  private readonly nodeToLayer = new Map<NodeId, string>();
  private readonly paintOrder: ShapeLike[] = [];
  private lastViewport: Viewport | null = null;
  private lastOptions: RenderOptions | undefined;
  private readonly frameScheduler: FrameScheduler;
  /** Invalidates pending chunked shape creation when a newer render starts. */
  private cullGeneration = 0;

  private constructor(dependencies: KonvaBackendDependencies) {
    this.deps = dependencies;
    this.frameScheduler = dependencies.frameScheduler ?? defaultFrameScheduler;
  }

  /** Production constructor: no arguments, so no library type can reach a caller's signature. */
  public static create(): KonvaBackend {
    return new KonvaBackend(DEFAULT_DEPS);
  }

  /** Test-only construction seam. Not exported from the package index (ADR 0011). */
  public static withDependencies(dependencies: KonvaBackendDependencies): KonvaBackend {
    return new KonvaBackend(dependencies);
  }

  public mount(hostElementId: string): void {
    if (this.mounted) throw new RendererAlreadyMountedError();
    if (hostElementId.length === 0) throw new RendererHostNotFoundError(hostElementId);
    const host = this.deps.resolveHost(hostElementId);
    if (host === null) throw new RendererHostNotFoundError(hostElementId);

    const stage = this.deps.createStage(
      host,
      positiveSize(host.clientWidth, FALLBACK_WIDTH),
      positiveSize(host.clientHeight, FALLBACK_HEIGHT),
    );
    const layer = this.deps.createLayer();
    stage.add(layer);
    this.stage = stage;
    this.layer = layer;
    this.mounted = true;
  }

  public unmount(): void {
    this.cullGeneration += 1;
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    stage.destroy();
    this.stage = null;
    this.layer = null;
    this.mounted = false;
    this.lastViewport = null;
    this.lastOptions = undefined;
    this.shapes.clear();
    this.shapeToNode.clear();
    this.nodeToLayer.clear();
    this.paintOrder.length = 0;
  }

  public render(doc: DocumentModel, viewport: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    this.lastViewport = viewport;
    this.lastOptions = options;
    this.syncDocument(doc, viewport, options);
  }

  public patch(doc: DocumentModel, patches: readonly NodePatch[]): void {
    this.assertMounted();
    let needsFullSync = false;

    for (const patch of patches) {
      const shape = this.shapes.get(patch.nodeId);
      const node = doc.nodes[patch.nodeId];
      if (shape === undefined || node === undefined) {
        // A patch to a group or to a node added since the last render cannot be expressed as one
        // shape update; rebuilding keeps the document model the single source of truth.
        needsFullSync = true;
        continue;
      }
      if (patch.transform !== undefined) applyFlatMatrix(shape, patch.transform);
      if (patch.opacity !== undefined)
        shape.setAttr("opacity", Math.max(0, Math.min(1, patch.opacity)));
      if (patch.visible !== undefined) shape.setAttr("visible", patch.visible);
      if (patch.locked !== undefined) shape.setAttr("listening", !patch.locked);
      if (patch.name !== undefined) shape.setAttr("name", patch.name);
      if (patch.fill !== undefined) shape.setAttr("fill", patch.fill);
      if (patch.d !== undefined && node.kind === "path") shape.setAttr("data", patch.d);
      if (patch.stroke !== undefined) {
        if (patch.stroke === null) {
          shape.setAttrs({ stroke: undefined, strokeWidth: undefined, dash: undefined });
        } else {
          shape.setAttrs({
            stroke: patch.stroke.paint,
            strokeWidth: patch.stroke.width,
            lineCap: patch.stroke.linecap,
            lineJoin: patch.stroke.linejoin,
            dash: [...patch.stroke.dashArray],
          });
        }
      }
    }

    if (needsFullSync && this.lastViewport !== null) {
      this.syncDocument(doc, this.lastViewport, this.lastOptions);
    }
  }

  public hitTest(
    _doc: DocumentModel,
    point: { readonly x: number; readonly y: number },
    tolerance: number,
  ): HitResult[] {
    this.assertMounted();
    const stage = this.stage;
    const layer = this.layer;
    const viewport = this.lastViewport;
    if (stage === null || layer === null || viewport === null) return [];

    const results: HitResult[] = [];
    const seen = new Set<NodeId>();
    const hit = stage.getIntersection(documentToScreenPoint(point, viewport));
    if (hit !== null) {
      const nodeId = this.shapeToNode.get(hit);
      if (nodeId !== undefined) {
        results.push({ nodeId, layerId: this.nodeToLayer.get(nodeId) ?? "", distance: 0 });
        seen.add(nodeId);
      }
    }

    if (tolerance > 0) {
      // `getIntersection` only sees the hit graph; a near miss still needs a distance test.
      for (let i = this.paintOrder.length - 1; i >= 0; i -= 1) {
        const shape = this.paintOrder[i];
        if (shape === undefined) continue;
        const nodeId = this.shapeToNode.get(shape);
        if (nodeId === undefined || seen.has(nodeId)) continue;
        const distance = distanceToRect(
          point,
          shape.getClientRect({ relativeTo: layer, skipStroke: true }),
        );
        if (distance <= tolerance) {
          results.push({ nodeId, layerId: this.nodeToLayer.get(nodeId) ?? "", distance });
        }
      }
    }
    return results;
  }

  public screenToDocument(
    point: { readonly x: number; readonly y: number },
    viewport: Viewport,
  ): { x: number; y: number } {
    return screenToDocumentPoint(point, viewport);
  }

  public documentToScreen(
    point: { readonly x: number; readonly y: number },
    viewport: Viewport,
  ): { x: number; y: number } {
    return documentToScreenPoint(point, viewport);
  }

  public toRaster(options: RasterOptions): Promise<Uint8Array> {
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    return Promise.resolve(decodeDataUrl(stage.toDataURL({ ...options })));
  }

  public export(options: ExportOptions): Promise<Uint8Array> {
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    if (options.format !== "png" && options.format !== "jpeg") {
      throw new RendererCapabilityError(`export to ${options.format}`);
    }
    if (options.background !== null) throw new RendererCapabilityError("export background");
    const area = options.area;
    const dataUrl = stage.toDataURL({
      mimeType: options.format === "png" ? "image/png" : "image/jpeg",
      quality: options.quality,
      pixelRatio: options.pixelRatio,
      ...(area === undefined ? {} : { x: area[0], y: area[1], width: area[2], height: area[3] }),
    });
    return Promise.resolve(decodeDataUrl(dataUrl));
  }

  /** Rebuild the whole scene from the document; used by `render` and by non-leaf patches. */
  private syncDocument(
    doc: DocumentModel,
    viewport: Viewport,
    options: RenderOptions | undefined,
  ): void {
    const layer = this.layer;
    if (layer === null) throw new RendererNotMountedError();

    layer.position({
      x: -viewport.origin.x * viewport.zoom,
      y: -viewport.origin.y * viewport.zoom,
    });
    layer.scale({ x: viewport.zoom, y: viewport.zoom });
    layer.destroyChildren();
    this.shapes.clear();
    this.shapeToNode.clear();
    this.nodeToLayer.clear();
    this.paintOrder.length = 0;

    const generation = ++this.cullGeneration;
    const candidates: SceneCandidate[] = [];
    const filter = options?.layerFilter ?? null;
    const visibleRect = visibleDocRect(viewport, CULL_MARGIN);
    for (const documentLayer of doc.layers) {
      if (!documentLayer.visible) continue;
      if (filter !== null && !filter.includes(documentLayer.id)) continue;
      this.collectCandidates(
        documentLayer.childIds,
        doc,
        documentLayer.id,
        documentLayer.transform,
        1,
        options,
        visibleRect,
        candidates,
      );
    }

    const visible = candidates.filter((candidate) => intersects(candidate.bounds, visibleRect));
    const exceeds = visible.length > MAX_VISIBLE_SHAPES;
    const centre = viewportCentre(viewport);
    const selected = exceeds
      ? nearestFirst(visible, centre.x, centre.y, MAX_VISIBLE_SHAPES)
      : visible;
    // Ranking is for selection only; shapes must be added in paint order for z-order + hit tests.
    const ordered = [...selected].sort((a, b) => a.order - b.order);
    this.scheduleShapes(ordered, generation, exceeds);
  }

  /** Depth-first in paint order; groups only propagate visibility, never a nested transform. */
  private collectCandidates(
    childIds: readonly NodeId[],
    doc: DocumentModel,
    layerId: string,
    layerTransform: Matrix,
    parentOpacity: number,
    options: RenderOptions | undefined,
    visibleRect: Bounds,
    out: SceneCandidate[],
  ): void {
    for (const id of childIds) {
      const node = doc.nodes[id];
      if (node === undefined) continue;
      if (!isNodeDrawable(node, options, parentOpacity > 0)) continue;
      const opacity = parentOpacity * node.opacity;
      if (isContainerNode(node)) {
        // Container nodes (`svg` root and `group`) propagate paint order and opacity but draw no
        // shape of their own. The `<svg>` viewport is the canvas (ADR 0012).
        // The svg root contributes its own resolved matrix exactly once; groups keep the parent
        // matrix because their children already store resolved coordinates (rule 3).
        const childTransform =
          node.kind === "svg" ? multiply(layerTransform, node.transform) : layerTransform;
        this.collectCandidates(
          node.childIds,
          doc,
          layerId,
          childTransform,
          opacity,
          options,
          visibleRect,
          out,
        );
        continue;
      }
      // Rule 3 + AC: one composed world matrix feeds both culling and the flat shape attributes.
      const world = composeWorldTransform([layerTransform, node.transform]);
      const bounds = nodeWorldBounds(node, world);
      if (!intersects(bounds, visibleRect)) continue;
      out.push({ node, order: out.length, bounds, layerId, world, opacity });
    }
  }

  /** Add one selected candidate as a flat shape; the only place that mutates the scene maps. */
  private addShape(candidate: SceneCandidate): void {
    const layer = this.layer;
    if (layer === null) throw new RendererNotMountedError();
    const { node, world, opacity, layerId } = candidate;
    const shape = this.deps.createShape(node, flatAttributes(node, world, opacity));
    layer.add(shape);
    this.shapes.set(node.id, shape);
    this.shapeToNode.set(shape, node.id);
    this.nodeToLayer.set(node.id, layerId);
    this.paintOrder.push(shape);
  }

  /**
   * Create shapes synchronously below the threshold; above it, drain in `SHAPES_PER_FRAME` chunks
   * through the injectable scheduler so no single frame blocks the UI thread (rule 8, decision 2).
   */
  private scheduleShapes(
    candidates: readonly SceneCandidate[],
    generation: number,
    exceeds: boolean,
  ): void {
    if (candidates.length === 0) return;
    if (!exceeds) {
      for (const candidate of candidates) this.addShape(candidate);
      return;
    }
    let index = 0;
    const pump = (): void => {
      if (generation !== this.cullGeneration) return;
      const end = Math.min(index + SHAPES_PER_FRAME, candidates.length);
      for (; index < end; index += 1) {
        const candidate = candidates[index];
        if (candidate !== undefined) this.addShape(candidate);
      }
      if (index < candidates.length) this.frameScheduler(pump);
    };
    pump();
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
```

## 4. 包接线（顶层导出）

### `packages/renderer/src/index.ts`

```ts
/**
 * @stackits/renderer
 *
 * The renderer abstraction (rule 2): the contract re-export, viewport geometry, a recording mock,
 * a headless backend, the Konva backend, and the kind-based factory.
 *
 * Allowed dependencies: `@stackits/shared-types` plus `konva`, whose import is confined to the one
 * file `src/konva-backend.ts` (ADR 0011) and enforced by `pnpm depcheck:arch` and the package-
 * surface test.
 *
 * Nothing exported from here may name a drawing library: `KonvaBackend.create()` takes no arguments
 * and the `Renderer` contract still speaks only in ids, matrices and `Uint8Array`.
 */

export * from "./renderer.js";
export * from "./errors.js";
export * from "./viewport.js";
export * from "./culling.js";
export * from "./headless-backend.js";
export * from "./default-renderer.js";
export * from "./mock-renderer.js";
export * from "./factory.js";
export { KonvaBackend } from "./konva-backend.js";
```

## 5. 单测（纯几何 + 后端分帧集成）

### `packages/renderer/test/culling.test.ts`

```ts
/**
 * Viewport culling — pure geometry and ranking (S0-UI-3).
 *
 * No drawing library, no DOM: every assertion is on numbers returned by `src/culling.ts`.
 * 防错自检 D is exercised explicitly: the numeric regex has no capture groups and a test fails if
 * both min/max stay at their sentinels (the classic "both empty so it passed" trap).
 */
import { describe, expect, it } from "vitest";

import type { NodeId, PathNode, RectNode, SceneNode, TextNode } from "@stackits/shared-types";
import { IDENTITY, fromTranslation } from "@stackits/shared-types";

import {
  EMPTY_BOUNDS,
  MAX_VISIBLE_SHAPES,
  SHAPES_PER_FRAME,
  distanceToBounds,
  intersects,
  nearestFirst,
  nodeLocalBounds,
  nodeWorldBounds,
  selectVisible,
  visibleDocRect,
  viewportCentre,
  type CullCandidate,
} from "../src/culling.js";

let seq = 0;
function id(): NodeId {
  seq += 1;
  return `node_cull_${String(seq)}` as NodeId;
}

function rect(overrides: Partial<RectNode> = {}): RectNode {
  return {
    id: id(),
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
}

function path(d: string): PathNode {
  return {
    id: id(),
    kind: "path",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    d,
    originalD: d,
    fill: "#000000",
    stroke: null,
    fillRule: "nonzero",
  };
}

function text(overrides: Partial<TextNode> = {}): TextNode {
  return {
    id: id(),
    kind: "text",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    text: "label",
    fontFamily: "sans-serif",
    fontSize: 12,
    fontWeight: 400,
    italic: false,
    align: "left",
    formula: null,
    fill: "#000000",
    ...overrides,
  };
}

const viewport = {
  width: 800,
  height: 600,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: 1,
};

describe("visibleDocRect — CSS-pixel contract (decision 3)", () => {
  it("uses the full size at zoom 1", () => {
    expect(visibleDocRect(viewport)).toEqual({ minX: 0, minY: 0, maxX: 800, maxY: 600 });
  });

  it("divides by zoom: 0.1 sees 10x the document width", () => {
    expect(visibleDocRect({ ...viewport, zoom: 0.1 })).toEqual({
      minX: 0,
      minY: 0,
      maxX: 8000,
      maxY: 6000,
    });
  });

  it("divides by zoom: 10 sees 1/10 of the document width", () => {
    expect(visibleDocRect({ ...viewport, zoom: 10 })).toEqual({
      minX: 0,
      minY: 0,
      maxX: 80,
      maxY: 60,
    });
  });

  it("anchors at origin and expands symmetrically with margin", () => {
    expect(visibleDocRect({ ...viewport, origin: { x: 100, y: 200 } }, 16)).toEqual({
      minX: 84,
      minY: 184,
      maxX: 916,
      maxY: 816,
    });
  });

  it("falls back to zoom 1 for a non-positive zoom", () => {
    expect(visibleDocRect({ ...viewport, zoom: 0 })).toEqual(
      visibleDocRect({ ...viewport, zoom: 1 }),
    );
  });

  it("centres the ranking reference in the visible document rectangle", () => {
    expect(viewportCentre({ ...viewport, origin: { x: 100, y: 200 } })).toEqual({ x: 500, y: 500 });
  });
});

describe("nodeLocalBounds — pure computation (decision 1)", () => {
  it("parses path numbers as x/y pairs — no capture-group trap", () => {
    const bounds = nodeLocalBounds(path("M10 20 L30 40"));
    // If the regex returned no matches, min/max would stay at ±Infinity and this would fail.
    expect(bounds).toEqual({ minX: 10, minY: 20, maxX: 30, maxY: 40 });
    expect(Number.isFinite(bounds.maxX)).toBe(true);
  });

  it("keeps negative coordinates and exponent notation", () => {
    expect(nodeLocalBounds(path("M-5 -10 L2e1 4"))).toEqual({
      minX: -5,
      minY: -10,
      maxX: 20,
      maxY: 4,
    });
  });

  it("returns EMPTY_BOUNDS for a path with no numbers", () => {
    expect(nodeLocalBounds(path("M Z"))).toEqual(EMPTY_BOUNDS);
  });

  it("estimates text width from character count with no DOM measurement", () => {
    expect(nodeLocalBounds(text({ text: "label", fontSize: 10 }))).toEqual({
      minX: 0,
      minY: 0,
      maxX: 30,
      maxY: 12,
    });
  });

  it("accounts for multi-line text and alignment", () => {
    expect(nodeLocalBounds(text({ text: "ab\ncdef", fontSize: 10, align: "center" }))).toEqual({
      minX: -12,
      minY: 0,
      maxX: 12,
      maxY: 24,
    });
  });

  it("uses rect/ellipse/line geometry without measuring", () => {
    expect(nodeLocalBounds(rect({ width: 4, height: 6 }))).toEqual({
      minX: 0,
      minY: 0,
      maxX: 4,
      maxY: 6,
    });
  });

  it("caches by node identity (lazy WeakMap, no LRU thrash)", () => {
    const node = path("M1 2 L3 4");
    const first = nodeLocalBounds(node);
    expect(nodeLocalBounds(node)).toBe(first); // same object, zero re-parse
  });
});

describe("nodeWorldBounds — flat composed matrix", () => {
  it("translates a rect box by the matrix", () => {
    expect(nodeWorldBounds(rect(), fromTranslation(5, 7))).toEqual({
      minX: 5,
      minY: 7,
      maxX: 15,
      maxY: 17,
    });
  });

  it("expands a rotated box conservatively — never under-estimates", () => {
    const rotated: [number, number, number, number, number, number] = [0, 1, -1, 0, 0, 0];
    const bounds = nodeWorldBounds(rect({ width: 10, height: 2 }), rotated);
    expect(bounds.minX).toBeLessThanOrEqual(-2);
    expect(bounds.maxX).toBeGreaterThanOrEqual(0);
    expect(bounds.maxY).toBeGreaterThanOrEqual(10);
  });
});

describe("intersects / distance / ranking", () => {
  it("detects overlap, disjointness and touching edges", () => {
    const a = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(intersects(a, { minX: 5, minY: 5, maxX: 15, maxY: 15 })).toBe(true);
    expect(intersects(a, { minX: 20, minY: 20, maxX: 30, maxY: 30 })).toBe(false);
    expect(intersects(a, { minX: 10, minY: 10, maxX: 12, maxY: 12 })).toBe(true);
  });

  it("returns zero distance inside a box and Euclidean distance outside", () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(distanceToBounds(box, 5, 5)).toBe(0);
    expect(distanceToBounds(box, 13, 14)).toBe(5);
  });

  it("ranks nearest-to-centre and breaks ties by paint order", () => {
    const candidates: CullCandidate<RectNode>[] = [
      { node: rect(), order: 0, bounds: { minX: 100, minY: 100, maxX: 110, maxY: 110 } },
      { node: rect(), order: 1, bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },
      { node: rect(), order: 2, bounds: { minX: 20, minY: 20, maxX: 30, maxY: 30 } },
    ];
    const selected = nearestFirst(candidates, 5, 5, 2);
    expect(selected.map((candidate) => candidate.order)).toEqual([1, 2]);
  });
});

describe("threshold truncation", () => {
  it("exports the agreed constants", () => {
    expect(MAX_VISIBLE_SHAPES).toBe(5000);
    expect(SHAPES_PER_FRAME).toBe(1000);
  });

  it("keeps only the nearest 5000 of 5001 visible candidates", () => {
    const candidates: CullCandidate<RectNode>[] = [];
    for (let i = 0; i <= MAX_VISIBLE_SHAPES; i += 1) {
      candidates.push({
        node: rect({ transform: fromTranslation(i, i) }),
        order: i,
        bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
      });
    }
    const visible = selectVisible(candidates, viewport);
    const selected = nearestFirst(visible, 0, 0, MAX_VISIBLE_SHAPES);
    expect(selected).toHaveLength(MAX_VISIBLE_SHAPES);
    expect(selected[0]?.order).toBe(0);
    expect(selected[MAX_VISIBLE_SHAPES - 1]?.order).toBe(MAX_VISIBLE_SHAPES - 1);
  });
});

describe("50k perf evidence", () => {
  it("computes 50,000 world AABBs in under 1 second (AC1)", () => {
    const nodes: SceneNode[] = [];
    for (let i = 0; i < 50_000; i += 1) {
      nodes.push(
        rect({ width: 2, height: 2, transform: fromTranslation(i % 1000, Math.floor(i / 1000)) }),
      );
    }
    const matrix = fromTranslation(3, 4);
    const start = performance.now();
    let sum = 0;
    for (const node of nodes) sum += nodeWorldBounds(node, matrix).maxX;
    const elapsed = performance.now() - start;
    expect(sum).toBeGreaterThan(0); // guard against dead-code elimination
    expect(elapsed).toBeLessThan(1000);
  });
});
```

### `packages/renderer/test/culling-backend.test.ts`

```ts
/**
 * Konva backend culling integration (S0-UI-3).
 *
 * The fakes below are intentionally minimal: this file only asserts *which* nodes become shapes
 * and *when* they are created. Drawing correctness stays covered by `konva-backend.test.ts`.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { DocumentModel, Layer, NodeId, RectNode, SceneNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

import { KonvaBackend } from "../src/konva-backend.js";
import type {
  KonvaBackendDependencies,
  KonvaShapeAttributes,
  LayerLike,
  ShapeLike,
  StageLike,
} from "../src/konva-backend.js";
import { MAX_VISIBLE_SHAPES, SHAPES_PER_FRAME } from "../src/culling.js";

let seq = 0;
const createdNodes = new Map<NodeId, SceneNode>();

beforeEach(() => {
  seq = 0;
  createdNodes.clear();
});

function rect(overrides: Partial<RectNode> = {}): RectNode {
  seq += 1;
  const node: RectNode = {
    id: `node_cullbe_${String(seq)}` as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
  createdNodes.set(node.id, node);
  return node;
}

function layer(children: readonly SceneNode[]): Layer {
  seq += 1;
  const id = `layer_cullbe_${String(seq)}` as NodeId;
  return {
    id,
    name: `Layer ${String(seq)}`,
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: children.map((child) => {
      createdNodes.set(child.id, { ...child, parentId: id });
      return child.id;
    }),
  };
}

function document(layers: readonly Layer[]): DocumentModel {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_cullbe",
    name: "Culling fixture",
    canvas: { width: 800, height: 600, background: null },
    layers,
    nodes: Object.fromEntries(createdNodes) as DocumentModel["nodes"],
    components: {},
    assets: {},
  };
}

const viewport = {
  width: 800,
  height: 600,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: 1,
};

class FakeShape implements ShapeLike {
  public readonly attrs: Record<string, unknown> = {};
  public setAttrs(config: Record<string, unknown>): void {
    Object.assign(this.attrs, config);
  }
  public setAttr(key: string, value: unknown): void {
    this.attrs[key] = value;
  }
  public opacity(value?: number): number | this {
    if (value === undefined) return 1;
    this.attrs.opacity = value;
    return this;
  }
  public visible(value?: boolean): boolean | this {
    if (value === undefined) return true;
    this.attrs.visible = value;
    return this;
  }
  public listening(value?: boolean): boolean | this {
    if (value === undefined) return true;
    this.attrs.listening = value;
    return this;
  }
  public name(value?: string): string | this {
    if (value === undefined) return "";
    this.attrs.name = value;
    return this;
  }
  public getClientRect(): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } {
    return { x: 0, y: 0, width: 10, height: 10 };
  }
  public destroy(): void {
    /* no-op */
  }
}

class FakeLayer implements LayerLike {
  public readonly ids: string[] = [];
  public add(shape: ShapeLike): void {
    this.ids.push(String((shape as FakeShape).attrs.id));
  }
  public destroyChildren(): void {
    this.ids.length = 0;
  }
  public destroy(): void {
    /* no-op */
  }
  public position(): void {
    /* no-op */
  }
  public scale(): void {
    /* no-op */
  }
}

class FakeStage implements StageLike {
  public add(): void {
    /* no-op */
  }
  public destroy(): void {
    /* no-op */
  }
  public getIntersection(): FakeShape | null {
    return null;
  }
  public toDataURL(): string {
    return "data:image/png;base64,AA==";
  }
}

interface Harness {
  readonly backend: KonvaBackend;
  readonly ids: string[];
}

function harness(frameScheduler?: (task: () => void) => void): Harness {
  const layer = new FakeLayer();
  const createdIds: string[] = [];
  const deps: KonvaBackendDependencies = {
    resolveHost: () => ({ clientWidth: 800, clientHeight: 600 }),
    createStage: () => new FakeStage(),
    createLayer: () => layer,
    createShape: (_node: SceneNode, attrs: KonvaShapeAttributes) => {
      createdIds.push(String(attrs.id));
      const shape = new FakeShape();
      shape.setAttrs({ ...attrs });
      return shape;
    },
    ...(frameScheduler === undefined ? {} : { frameScheduler }),
  };
  // This seam is test-only: `withDependencies` is not exported from the package index (ADR 0011).
  void createdIds;
  return {
    backend: KonvaBackend.withDependencies(deps),
    ids: layer.ids,
  };
}

describe("culling: visible set", () => {
  it("skips off-screen nodes but keeps on-screen ones", () => {
    const h = harness();
    h.backend.mount("host");
    const near = rect({ transform: fromTranslation(100, 100) });
    const far = rect({ transform: fromTranslation(5000, 5000) });
    h.backend.render(document([layer([near, far])]), viewport);
    expect(h.ids).toEqual([String(near.id)]);
  });

  it("re-culls on pan/zoom — a previously hidden node enters the scene", () => {
    const h = harness();
    h.backend.mount("host");
    const near = rect({ transform: fromTranslation(100, 100) });
    const far = rect({ transform: fromTranslation(5000, 5000) });
    const doc = document([layer([near, far])]);
    h.backend.render(doc, viewport);
    expect(h.ids).toEqual([String(near.id)]);
    h.backend.render(doc, { ...viewport, origin: { x: 4900, y: 4900 } });
    expect(h.ids).toEqual([String(far.id)]);
  });

  it("applies layer visibility and layerFilter before culling", () => {
    const h = harness();
    h.backend.mount("host");
    const a = rect({ transform: fromTranslation(10, 10) });
    const b = rect({ transform: fromTranslation(20, 20) });
    const doc = document([layer([a]), layer([b])]);
    h.backend.render(doc, viewport, { layerFilter: [doc.layers[0]!.id] });
    expect(h.ids).toEqual([String(a.id)]);
  });
});

describe("culling: threshold and frame scheduling", () => {
  it("truncates to 5000 shapes and keeps paint order", () => {
    const queue: Array<() => void> = [];
    const h = harness((task) => {
      queue.push(task);
    });
    h.backend.mount("host");
    const nodes: SceneNode[] = [];
    for (let i = 0; i < MAX_VISIBLE_SHAPES + 10; i += 1) {
      nodes.push(rect({ transform: fromTranslation(i % 700, Math.floor(i / 700) * 5) }));
    }
    h.backend.render(document([layer(nodes)]), viewport);
    while (queue.length > 0) queue.shift()?.();
    expect(h.ids).toHaveLength(MAX_VISIBLE_SHAPES);
    // Ranking selects by distance; drawing must still follow paint order (ascending node sequence).
    const seqs = h.ids.map((id) => Number(id.replace("node_cullbe_", "")));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it("drains 1000 shapes per injected frame above the threshold", () => {
    const queue: Array<() => void> = [];
    const h = harness((task) => {
      queue.push(task);
    });
    h.backend.mount("host");
    const nodes: SceneNode[] = [];
    for (let i = 0; i < MAX_VISIBLE_SHAPES + 10; i += 1) {
      nodes.push(rect({ transform: fromTranslation(i % 700, Math.floor(i / 700) * 5) }));
    }
    h.backend.render(document([layer(nodes)]), viewport);
    expect(h.ids).toHaveLength(SHAPES_PER_FRAME);
    expect(queue).toHaveLength(1);
    while (queue.length > 0) queue.shift()?.();
    expect(h.ids).toHaveLength(MAX_VISIBLE_SHAPES);
  });

  it("a newer render invalidates a pending chunk drain", () => {
    const queue: Array<() => void> = [];
    const h = harness((task) => {
      queue.push(task);
    });
    h.backend.mount("host");
    const nodes: SceneNode[] = [];
    for (let i = 0; i < MAX_VISIBLE_SHAPES + 10; i += 1) {
      nodes.push(rect({ transform: fromTranslation(i % 700, Math.floor(i / 700) * 5) }));
    }
    const doc = document([layer(nodes)]);
    h.backend.render(doc, viewport);
    queue.length = 0; // drop the old drain
    const single = rect({ transform: fromTranslation(20, 20) });
    h.backend.render(document([layer([single])]), viewport);
    expect(h.ids).toEqual([String(single.id)]);
  });
});
```

## 6. 设计记录

### `docs/adr/0014-viewport-culling.md`

```markdown
# ADR 0014 — 视口裁剪：纯计算约束与 CSS 像素坐标口径

- 状态：Accepted（S0-UI-3）
- 日期：2026-12-20
- 关联 Story：S0-UI-3（视口裁剪：纯 AABB + rAF 分帧）
- 编号说明：0014 为下一个可用编号（0013 之后），按序取用，无偏离。

## 背景

S0-5.2 的 Konva 后端在 `render()` 时把文档中所有可绘制节点都创建为 Konva Shape。B5（20 万节点）一次性建 Shape 会在单帧里做数万次图形对象分配，直接违反硬规则 8（大文件不得阻塞 UI 线程）。要为渲染加视口裁剪，必须先回答两个问题：

1. 裁剪判定用的包围盒从哪里来？如果借 DOM 的 `measureText` / Konva 的 `getClientRect` 去"量"节点，就等价于在渲染热路径里强制同步布局（Forced Layout）——浏览器会立即 flush 样式与布局，这正是要避免的阻塞源，而且把纯函数变成了依赖宿主状态的函数，无法在 Node 下单测。
2. `Viewport.width/height` 到底是屏幕像素还是文档单位？原契约 JSDoc 写的是 "Visible width in document units"，但 ADR 0007 与 `viewport.ts` 的换算里 `width/height` 实际是 CSS 像素、要除以 `zoom` 才是文档跨度。口径不一致会让裁剪在缩放时系统性失效：zoom=0.1 时若按"文档单位"直接用 width，可见矩形会被算小 10 倍，屏幕外的节点被误判为可见（或反之）。

## 决策

### 决策 1：包围盒只做纯计算，禁止任何 DOM 测量

- `packages/renderer/src/culling.ts` 的 `nodeLocalBounds(node)` / `nodeWorldBounds(node, world)` 是纯函数，输入只有文档模型与扁平矩阵，输出 AABB。
- `path`：`d` 属性用**无捕获组的**正则 `NUMBER_RE` 提取数字，按 (x,y) 成对取 min/max；控制点与弧参数也当作角点计入，得到保守（偏大）的包围盒——宁可多画一个边缘节点，不可漏画一个可见节点。
- `text`：宽度按 `字符数 × fontSize × 0.6`、高度按 `行数 × fontSize × 1.2` 估算，忽略字体来源与字形度量，同样偏保守。
- **禁止项**：`measureText`、`getClientRect`、任何触发 reflow/layout 的 API 都不出现在裁剪路径。理由：这类调用触发 Forced Layout，把本可并行的几何计算串成同步阻塞；且依赖宿主后无法在 Node 下用 5 万节点做性能证据。
- **缓存**：`nodeLocalBounds` 用 `WeakMap<SceneNode, Bounds>` 按节点对象惰性缓存。文档是不可变快照，平移/缩放复用同一批节点对象，`path`/`text` 的解析只付一次；`WeakMap` 随文档替换自动 GC 回收，比固定容量 LRU 更契合"快照不可变"的语义，也避免 LRU 抖动。最终效果：50,000 节点的 AABB 计算实测约 119ms（单测门禁 <1s），且首帧之后不再重算。

### 决策 2：可见文档矩形按 CSS 像素解释，必须除以 zoom

- `Viewport.width/height` 明确为 **CSS 像素（屏幕空间）**，不是文档单位。
- `visibleDocRect(viewport, margin)` 的数学契约：`zoom = viewport.zoom > 0 ? viewport.zoom : 1`；`halfWidth = (width / zoom) / 2`、`halfHeight = (height / zoom) / 2`；以 `origin + (halfWidth, halfHeight)` 为中心向两侧展开再加 `margin`。因此 zoom=0.1 时可见文档宽度是 `width/0.1 = 10×width`，zoom=10 时是 `1/10`。
- `packages/shared-types/src/renderer.ts` 的 `Viewport.width/height` JSDoc 已改写，明确写出 `width / zoom` 的换算式，删除 "document units" 的歧义措辞；`culling.ts` 顶部注释同步声明该口径。
- 该口径与 `viewport.ts` 的 `screenToDocumentPoint` / `documentToScreenPoint` 一致：裁剪与命中测试使用同一套坐标换算，缩放时不会出现"裁剪认定的可见区域"和"实际屏幕区域"错位。

## 备选与理由

- **用 `measureText` / `getClientRect` 求精确包围盒**：精度最高，但触发 Forced Layout 阻塞 UI（违反硬规则 8），且无法在 Node 单测 → 否决。
- **按原 JSDoc 的 "document units" 直接用 `width/height`**：改动最小，但缩放时裁剪系统性失效（zoom 越小可见区域算得越小），且与 `viewport.ts` 换算冲突 → 否决，改为除 zoom 并同步修 JSDoc。
- **固定容量 LRU 缓存包围盒**：可防内存增长，但文档快照不可变，`WeakMap` 已能随对象回收；LRU 还要处理 key 冲突与容量调参 → 否决，选 `WeakMap`。
- **对超过 5000 的候选同步全量建 Shape**：逻辑最简单，但 20 万节点会在单帧建数万 Shape，正是本 Story 要解决的问题 → 否决，改为超过阈值走可注入 `frameScheduler` 每帧 1000 个分帧（保留 ≤5000 的同步测试契约）。

## 后果

- 新增 `packages/renderer/src/culling.ts`：纯几何模块，不 import Konva、不 import DOM，可从 `@stackits/renderer` 顶层导出。
- `KonvaBackend.syncDocument` 改为先收集候选（每个叶子算一次扁平世界矩阵并做 AABB 相交判定），再按到视口中心的距离排序选最近的 ≤5000 个，最后按 paint order 重建 Shape；超过阈值时经 `frameScheduler` 分帧，`cullGeneration` 防止过期 drain 继续绘制。
- 依赖新增 `frameScheduler` 注入点，测试可确定性 drain 帧；生产默认 `requestAnimationFrame`（无宿主则 setTimeout/同步兜底）。
- 测试：`packages/renderer/test/culling.test.ts`（21 测试）与 `packages/renderer/test/culling-backend.test.ts`（6 测试），覆盖 CSS 像素口径、纯计算、捕获组、阈值截断、paint order、分帧与过期失效。
- 硬规则 2 保持：`Renderer`/`Viewport` 接口与 `culling.ts` 零 Konva 类型泄漏；`package-surface.test.ts` 继续守住唯一豁免文件。
```
