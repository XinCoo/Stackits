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
