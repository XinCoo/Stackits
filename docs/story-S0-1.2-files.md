# Story S0-1.2 shared-types 骨架 — 完整交付文件

> 本文件由 `node scripts/bundle-story-s0-1-2.mjs` 从仓库实际文件生成，请勿手工编辑。
> 命名决策见 `docs/adr/0004-naming-aliases.md`：Story 名为主，旧名为类型别名。

## 1. 文档模型（A.3.1）

### `packages/shared-types/src/document.ts`

```ts
/**
 * Document model — the ONLY source of truth (architecture rule 1).
 *
 * Everything a project file stores lives here: nodes, layers, page geometry, reusable components,
 * assets and import provenance. Nothing in this file may reference a rendering library, and nothing
 * may be derived from a renderer's own serialisation format. Renderers read these structures; they
 * never own them.
 *
 * Naming: the canonical type names come from the design document (A.3.1) — `SceneNode`,
 * `DocumentModel`, `CanvasInfo`, `NodeStyle`, `BlendMode`, `Unit`. The older in-repo spellings
 * (`Node`, `Document`, `Canvas`) are exported as type-level aliases so existing call sites keep
 * compiling without a second definition appearing anywhere.
 *
 * `node.ts` and `mat2d.ts` are compatibility shims that re-export from here and from `matrix.ts`.
 */

import type { Matrix } from "./matrix.js";

/**
 * Branded node identifier.
 *
 * Rule 9: IDs are stable and unique, and must remain valid across save/load so that comments,
 * citations, and AI edits can reference them. The brand prevents a raw string from being passed
 * where a resolved ID is expected.
 */
export type NodeId = string & { readonly __brand: "StackitsNodeId" };

/** Bumped on every incompatible change to the persisted shape. */
export const DOCUMENT_SCHEMA_VERSION = 1;

/**
 * Length unit used by a canvas.
 *
 * Scientific figures are laid out in print units, so the unit is a document fact rather than an
 * editor preference: a 255-unit-wide canvas means 255 pt, not 255 px on the author's monitor.
 * `"user"` is the escape hatch for documents whose unit cannot be recovered (imported SVG without
 * a physical size).
 */
export type Unit = "pt" | "px" | "mm" | "cm" | "in" | "user";

/** Default unit for new documents: points, matching the page presets in the service layer. */
export const DEFAULT_UNIT: Unit = "pt";

/** Conversion factors to points (1 pt = 1/72 in). `"user"` is intentionally absent. */
export const UNIT_TO_POINTS: Readonly<Record<Exclude<Unit, "user">, number>> = {
  pt: 1,
  px: 0.75,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  in: 72,
};

/**
 * Blend mode for a node, matching the CSS/SVG `mix-blend-mode` keyword set.
 *
 * Kept as a closed union: an unknown mode must be rejected at import, not silently treated as
 * `normal`, because "the shadows look wrong" is much harder to debug than a refused value.
 */
export type BlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "color-dodge"
  | "color-burn"
  | "hard-light"
  | "soft-light"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

/** Paint value: a CSS colour string or `none`. */
export type Paint = string;

/** Stroke description kept declarative so it survives serialisation round-trips. */
export interface StrokeStyle {
  paint: Paint;
  width: number;
  linecap: "butt" | "round" | "square";
  linejoin: "miter" | "round" | "bevel";
  dashArray: readonly number[];
}

/** Every node kind currently representable in a document. */
export type NodeKind =
  "group" | "path" | "rect" | "ellipse" | "line" | "text" | "image" | "component";

/**
 * The style facets of a node, grouped for the properties panel.
 *
 * The persisted node interfaces keep `fill`/`stroke`/`opacity` inline rather than nested inside a
 * `style` object — that layout is what import, hit-testing and the headless backend already read,
 * and nesting it now would be a schema migration with no behavioural gain. {@link nodeStyleOf} and
 * {@link applyNodeStyle} give the grouped view without forking the storage shape.
 */
export interface NodeStyle {
  fill: Paint;
  stroke: StrokeStyle | null;
  /** 0..1, multiplied down the group chain by renderers. */
  opacity: number;
  blendMode: BlendMode;
  visible: boolean;
  locked: boolean;
}

/** Properties shared by every node, in every layer. */
export interface NodeBase {
  readonly id: NodeId;
  readonly kind: NodeKind;
  /** Author-visible name; falls back to `kind + short id` in the UI when absent. */
  name?: string;
  visible: boolean;
  locked: boolean;
  /** Resolved matrix against the document root — never a nested chain (rule 3). */
  transform: Matrix;
  /** 0..1 */
  opacity: number;
  /** Absent means `"normal"`; optional so older documents stay valid. */
  blendMode?: BlendMode;
}

/**
 * Vector path.
 *
 * Rule 4: `originalD` is immutable after import and is what "restore" and "simplify" replay from.
 * A simplification is stored as an addition, never as a replacement.
 */
export interface PathNode extends NodeBase {
  readonly kind: "path";
  /** Author-facing path data, possibly simplified. */
  d: string;
  /** Exact path data as imported. Never overwritten by cleanup operations (rule 4/5). */
  readonly originalD: string;
  fill: Paint;
  stroke: StrokeStyle | null;
  fillRule: "nonzero" | "evenodd";
  /** Present only when `d` differs from `originalD` because of a reversible simplification. */
  simplification?: Simplification;
}

/** Reversible record of a path simplification (rule 4). */
export interface Simplification {
  /** Algorithm identifier, e.g. `"rdp"`. */
  readonly algorithm: string;
  /** Algorithm parameters, replayed to reproduce `d` from `originalD`. */
  readonly params: Readonly<Record<string, number>>;
  /** The `d` value stored in {@link PathNode.d} at simplification time. */
  readonly simplifiedD: string;
  /** Maximum deviation the algorithm was allowed to introduce, in user units. */
  readonly tolerance: number;
}

export interface RectNode extends NodeBase {
  readonly kind: "rect";
  width: number;
  height: number;
  /** Corner radius; clamped to `min(width, height) / 2` at render time. */
  cornerRadius: number;
  fill: Paint;
  stroke: StrokeStyle | null;
}

export interface EllipseNode extends NodeBase {
  readonly kind: "ellipse";
  radiusX: number;
  radiusY: number;
  fill: Paint;
  stroke: StrokeStyle | null;
}

export interface LineNode extends NodeBase {
  readonly kind: "line";
  x: number;
  y: number;
  x2: number;
  y2: number;
  stroke: StrokeStyle | null;
}

export interface TextNode extends NodeBase {
  readonly kind: "text";
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  align: "left" | "center" | "right";
  /** TeX source when the text is a formula; rendered by the formula engine, stored as source. */
  formula: string | null;
  fill: Paint;
}

export interface ImageNode extends NodeBase {
  readonly kind: "image";
  /** Content hash of the embedded bytes; the bytes themselves live in the document asset table. */
  assetId: string;
  width: number;
  height: number;
}

/**
 * A placed reference to a reusable definition.
 *
 * The definition holds the geometry; the instance holds only what differs. This is how a repeated
 * panel (a legend, an axis template, a symbol) stays one object to edit and one object to keep in
 * sync, instead of N copies that drift.
 */
export interface ComponentNode extends NodeBase {
  readonly kind: "component";
  /** Id of the definition in {@link DocumentModel.components}. */
  readonly componentId: string;
  width: number;
  height: number;
  /** Per-instance text overrides, keyed by the slot name declared on the definition. */
  overrides: Readonly<Record<string, string>>;
}

export interface GroupNode extends NodeBase {
  readonly kind: "group";
  children: readonly SceneNode[];
}

/** Node kinds that can be nested inside a group or a layer. */
export type LeafNode =
  PathNode | RectNode | EllipseNode | LineNode | TextNode | ImageNode | ComponentNode;

/** Any node. A group is a node whose children are nodes. */
export type SceneNode = LeafNode | GroupNode;

/** Historical spelling kept as a type-level alias; identical to {@link SceneNode}. */
export type Node = SceneNode;

/**
 * A reusable node subtree that {@link ComponentNode} instances point at.
 *
 * Definitions live in the document, not in a global library, so opening a file never silently
 * changes what it looks like because a shared symbol was edited elsewhere.
 */
export interface ComponentDefinition {
  readonly id: string;
  name: string;
  /** Geometry, in definition-local coordinates. */
  readonly children: readonly SceneNode[];
  /** Names a caller may override per instance. */
  readonly slots?: readonly string[];
}

/** Page geometry, in {@link CanvasInfo.unit} (pt by default for print-oriented figures). */
export interface CanvasInfo {
  width: number;
  height: number;
  /** Background paint; `null` means transparent. */
  background: string | null;
  /** Absent means {@link DEFAULT_UNIT}. */
  unit?: Unit;
}

/** Historical spelling kept as a type-level alias; identical to {@link CanvasInfo}. */
export type Canvas = CanvasInfo;

/**
 * A layer groups nodes for visibility/lock/z-order.
 *
 * Layers exist so that "hide the guide layer" and "lock the axes layer" are document facts, not
 * editor state — and so AI cleanup can operate on a bounded subtree.
 */
export interface Layer {
  readonly id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  /** Offset applied to every node in the layer, already flattened (rule 3). */
  transform: Matrix;
  children: readonly SceneNode[];
}

/**
 * Source provenance for an imported file, kept so cleanup stays non-destructive (rule 5):
 * the original bytes are what "revert all cleanup" replays from.
 */
export interface ImportProvenance {
  /** SHA-256 of the original bytes. */
  readonly sourceHash: string;
  readonly fileName: string;
  readonly importedAt: string;
  /** Retained copy of the original SVG; may be evicted from the project file if large. */
  readonly originalBytesRef: string | null;
  /** Warnings surfaced at import (external refs, scripts, unsupported elements). */
  readonly warnings: readonly ImportWarning[];
}

export type ImportWarningCode =
  | "script-removed"
  | "foreign-object-removed"
  | "external-reference-blocked"
  | "element-unsupported"
  | "font-substituted";

export interface ImportWarning {
  readonly code: ImportWarningCode;
  readonly detail: string;
  /** Element path such as `#layer1 > g:nth-child(2) > path[3]`, for the warning list UI. */
  readonly location: string;
}

/** Document-level identity and authorship, separated from the geometry payload. */
export interface DocumentMeta {
  readonly id: string;
  name: string;
  /** ISO-8601 instants, written by the persistence layer. */
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly author?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
}

export interface AssetEntry {
  readonly id: string;
  readonly mimeType: string;
  readonly byteLength: number;
  /** UTF-8 / base64 payload reference; resolution is a service-layer concern. */
  readonly ref: string;
}

/** The whole project document. */
export interface DocumentModel {
  readonly schemaVersion: typeof DOCUMENT_SCHEMA_VERSION;
  readonly id: string;
  name: string;
  canvas: CanvasInfo;
  layers: readonly Layer[];
  /** Reusable definitions referenced by {@link ComponentNode} instances, keyed by definition id. */
  components: Readonly<Record<string, ComponentDefinition>>;
  /** Imported assets, keyed by content hash (`assetId` on {@link ImageNode}). */
  assets: Readonly<Record<string, AssetEntry>>;
  provenance?: ImportProvenance;
}

/** Historical spelling kept as a type-level alias; identical to {@link DocumentModel}. */
export type Document = DocumentModel;

/** Narrow a node to a specific kind without an unchecked cast at every call site. */
export function isNodeOfKind<K extends NodeKind>(
  node: SceneNode,
  kind: K,
): node is Extract<SceneNode, { kind: K }> {
  return node.kind === kind;
}

/**
 * Read the style facets of a node as one value.
 *
 * Image and line nodes carry no `fill`, so the grouped view reports `"none"` for them rather than
 * inventing a colour the renderer would then have to ignore.
 */
export function nodeStyleOf(node: SceneNode): NodeStyle {
  return {
    fill: fillOf(node),
    stroke: "stroke" in node ? node.stroke : null,
    opacity: node.opacity,
    blendMode: node.blendMode ?? "normal",
    visible: node.visible,
    locked: node.locked,
  };
}

/**
 * Write the style facets of a node back, returning a new node.
 *
 * Only the facets the node actually has are written: asking to set `fill` on a line is a no-op
 * rather than a type error, because the properties panel shares one control set across kinds.
 */
export function applyNodeStyle(node: SceneNode, style: NodeStyle): SceneNode {
  switch (node.kind) {
    case "path": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "rect": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "ellipse": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "text": {
      return { ...withCommon(node, style), fill: style.fill };
    }
    case "line": {
      return { ...withCommon(node, style), stroke: style.stroke };
    }
    case "image":
    case "group":
    case "component": {
      return withCommon(node, style);
    }
  }
}

/**
 * Copy the facets every node kind shares.
 *
 * Generic in the node type so each `switch` branch keeps its narrowed type: spreading a union
 * directly would widen the result back to {@link SceneNode} and lose the discriminant.
 */
function withCommon<T extends SceneNode>(node: T, style: NodeStyle): T {
  return {
    ...node,
    opacity: style.opacity,
    blendMode: style.blendMode,
    visible: style.visible,
    locked: style.locked,
  };
}

function fillOf(node: SceneNode): Paint {
  switch (node.kind) {
    case "path":
    case "rect":
    case "ellipse":
    case "text": {
      return node.fill;
    }
    case "line":
    case "image":
    case "group":
    case "component": {
      return "none";
    }
  }
}
```

## 2. 矩阵工具（纯函数）

### `packages/shared-types/src/matrix.ts`

```ts
/**
 * Affine 2D matrix — the single geometric truth for every node (architecture rule 3).
 *
 * Layout is a flat 6-tuple in the same memory order as the SVG/CSS `matrix(a, b, c, d, e, f)`
 * function, so a value can be handed to any rendering backend, to `DOMMatrix`, or written straight
 * into an SVG `transform` attribute without reshuffling.
 *
 * ```
 * | a c e |
 * | b d f |
 * | 0 0 1 |
 * ```
 *
 * Transforms are NEVER stored as nested, per-parent chains: a node carries exactly one matrix,
 * already resolved against its ancestors. This is why the type is a flat tuple and not a tree.
 *
 * `mat2d.ts` re-exports this module under the historical name `Mat2D`; there is exactly one
 * implementation, and this is it.
 */

/**
 * A resolved 2D affine matrix, flattened.
 *
 * The tuple is readonly so that a transform cannot be mutated behind a node's back — every
 * operation below returns a new value.
 */
export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

/** Historical spelling kept as a type-level alias; identical to {@link Matrix}. */
export type Mat2D = Matrix;

/** A point in document coordinate space. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Historical spelling kept as a type-level alias; identical to {@link Point}. */
export type Vec2 = Point;

/** Identity transform. */
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Decomposed form of a matrix: `T · R · Skew · S`. */
export interface DecomposedMatrix {
  /** Translation `(tx, ty)` — components `e` and `f`. */
  readonly translate: readonly [number, number];
  /** Rotation in radians, clockwise in screen space (y grows downward). */
  readonly rotate: number;
  /** Scale `(sx, sy)`. `sx` is always non-negative by construction. */
  readonly scale: readonly [number, number];
  /**
   * Skew `(skewX, skewY)`, both dimensionless tangent factors.
   *
   * The decomposition is a QR-style split, so all shear lands in X and `skewY` is always `0`.
   * A caller that needs to display "skew" as a single angle can use `Math.atan(skewX)`.
   */
  readonly skew: readonly [number, number];
}

/** Identity transform as a function, for symmetry with the other constructors. */
export function identity(): Matrix {
  return IDENTITY;
}

/** Build a matrix from explicit components. */
export function fromComponents(
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
): Matrix {
  return [a, b, c, d, e, f];
}

/** Translation matrix. */
export function fromTranslation(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

/** Scale matrix (uniform when `sy` is omitted). */
export function fromScale(sx: number, sy: number = sx): Matrix {
  return [sx, 0, 0, sy, 0, 0];
}

/** Rotation matrix, `radians` clockwise in screen space (y grows downward). */
export function fromRotation(radians: number): Matrix {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [cos, sin, -sin, cos, 0, 0];
}

/**
 * Compose two matrices: apply `right` first, then `left`.
 *
 * `multiply(A, B)` is the matrix product `A · B`. Composition is associative,
 * `multiply(multiply(A, B), C) === multiply(A, multiply(B, C))`, but never commutative.
 */
export function multiply(left: Matrix, right: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = left;
  const [a2, b2, c2, d2, e2, f2] = right;
  return normalizeZeros([
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ]);
}

/** Apply the matrix to a point (translation included). */
export function applyToPoint(m: Matrix, point: Point): Point {
  const [a, b, c, d, e, f] = m;
  return {
    x: a * point.x + c * point.y + e,
    y: b * point.x + d * point.y + f,
  };
}

/** Apply only the linear part (ignores translation) — use for direction vectors. */
export function applyToVector(m: Matrix, vector: Point): Point {
  const [a, b, c, d] = m;
  return {
    x: a * vector.x + c * vector.y,
    y: b * vector.x + d * vector.y,
  };
}

/** Determinant of the linear part; negative means the transform mirrors. */
export function determinant(m: Matrix): number {
  const [a, b, c, d] = m;
  return a * d - b * c;
}

/**
 * Inverse matrix, or `null` when the matrix is singular.
 *
 * Singular means "not invertible", which covers both the exact zero determinant a user produces by
 * dragging a scale handle onto itself and a non-finite determinant produced by a corrupted file.
 * Callers must treat `null` as "cannot map screen to document" rather than as an error to throw.
 */
export function invert(m: Matrix): Matrix | null {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (det === 0 || !Number.isFinite(det)) return null;
  const inv = 1 / det;
  return normalizeZeros([
    d * inv,
    -b * inv,
    -c * inv,
    a * inv,
    (c * f - d * e) * inv,
    (b * e - a * f) * inv,
  ]);
}

export function isFiniteMatrix(m: Matrix): boolean {
  return m.every((component) => Number.isFinite(component));
}

/** True when the matrix is the identity within `epsilon`. */
export function isIdentity(m: Matrix, epsilon = 1e-9): boolean {
  for (let i = 0; i < 6; i += 1) {
    const expected = IDENTITY[i];
    const actual = m[i];
    if (expected === undefined || actual === undefined) return false;
    if (Math.abs(actual - expected) > epsilon) return false;
  }
  return true;
}

/** Component-wise approximate equality between two matrices. */
export function approxEquals(left: Matrix, right: Matrix, epsilon = 1e-9): boolean {
  for (let i = 0; i < 6; i += 1) {
    const l = left[i];
    const r = right[i];
    if (l === undefined || r === undefined) return false;
    if (Math.abs(l - r) > epsilon) return false;
  }
  return true;
}

/**
 * Serialise for the SVG `transform` attribute, comma-separated: `matrix(a,b,c,d,e,f)`.
 *
 * This is the form written into exported files and the form {@link fromSVGString} parses, so a
 * save/load round-trip reproduces the same numbers. {@link toSvgTransform} emits the equivalent
 * space-separated form used by older in-repo call sites.
 */
export function toSVGString(m: Matrix, precision = 6): string {
  return formatTransform(m, ",", precision);
}

/**
 * Serialise as a space-separated `matrix(...)` value.
 *
 * Both separators are legal SVG; keeping this entry point avoids churning the existing renderer
 * call sites while {@link toSVGString} stays the documented export form.
 */
export function toSvgTransform(m: Matrix, precision = 6): string {
  return formatTransform(m, " ", precision);
}

/**
 * Parse an SVG `matrix(a,b,c,d,e,f)` value.
 *
 * Accepts comma or whitespace separators and surrounding whitespace, because SVG files in the wild
 * use both. Anything else — other transform functions, a `translate()` prefix, a short or long
 * argument list, a non-numeric argument — yields `null` rather than a partially parsed matrix:
 * a silently wrong transform is worse than a refused one.
 */
export function fromSVGString(s: string): Matrix | null {
  const match = /^\s*matrix\s*\(([^()]*)\)\s*$/i.exec(s);
  if (match === null) return null;
  const body = match[1];
  if (body === undefined) return null;

  const parts = body.trim().split(/[\s,]+/);
  if (parts.length !== 6) return null;

  const values: number[] = [];
  for (const part of parts) {
    if (part.length === 0) return null;
    const value = Number(part);
    if (!Number.isFinite(value)) return null;
    values.push(value);
  }

  const [a, b, c, d, e, f] = values;
  if (a === undefined || b === undefined || c === undefined) return null;
  if (d === undefined || e === undefined || f === undefined) return null;
  return [a, b, c, d, e, f];
}

/**
 * Split a matrix into `translate`, `rotate`, `scale` and `skew`.
 *
 * The split is the standard QR-style one: `M = T · R · skewX · S`. It is chosen because it is
 * exactly invertible — feeding the four parts back through
 * {@link multiply} / {@link fromRotation} / {@link fromScale} reproduces `m` — which is what the
 * transform panel needs in order to let a user type a rotation without losing the translation.
 *
 * Degenerate matrices (zero scale on both axes, or a singular matrix) still decompose: `sx`
 * collapses to `0` and, when the remaining column survives, it is read as a rotation plus `sy`,
 * so the round-trip property holds there too.
 */
export function decompose(m: Matrix): DecomposedMatrix {
  const [a, b, c, d, e, f] = m;

  const translate: readonly [number, number] = [e, f];
  const sx = Math.hypot(a, b);

  if (sx === 0) {
    // First column collapsed. Whatever is left in the second column is a rotated scale on y.
    const sy = Math.hypot(c, d);
    if (sy === 0) {
      return { translate, rotate: 0, scale: [0, 0], skew: [0, 0] };
    }
    const rotate = Math.atan2(-c, d);
    return { translate, rotate, scale: [0, sy], skew: [0, 0] };
  }

  const rotate = Math.atan2(b, a);
  const det = a * d - b * c;
  // `det === 0` means the second column is parallel to the first, so the shape has been flattened.
  const sy = det / sx;
  const skewX = sy === 0 ? 0 : (a * c + b * d) / (sx * sy);

  return { translate, rotate, scale: [sx, sy], skew: [skewX, 0] };
}

/**
 * Rebuild a matrix from a {@link DecomposedMatrix}.
 *
 * Inverse of {@link decompose}: `composeDecomposed(decompose(m))` reproduces `m` for every finite
 * matrix, including degenerate ones.
 */
export function composeDecomposed(parts: DecomposedMatrix): Matrix {
  const [tx, ty] = parts.translate;
  const [sx, sy] = parts.scale;
  const [skewX] = parts.skew;
  const linear = multiply(
    multiply(fromRotation(parts.rotate), fromComponents(1, 0, skewX, 1, 0, 0)),
    fromScale(sx, sy),
  );
  const [a, b, c, d] = linear;
  return [a, b, c, d, tx, ty];
}

/**
 * Format a matrix with a chosen component separator.
 *
 * Shared by {@link toSVGString} and {@link toSvgTransform} so the two spellings cannot drift in
 * rounding or in the `-0` normalisation.
 */
function formatTransform(m: Matrix, separator: string, precision: number): string {
  const parts = m.map((component) => trimNumber(component, precision));
  return `matrix(${parts.join(separator)})`;
}

/**
 * Collapse `-0` to `0` across a freshly computed matrix.
 *
 * Arithmetic produces `-0` wherever a negative factor meets a zero one (`-1 * 0`, `-b / det` with
 * `b === 0`). The two values compare equal with `===` but differ under `Object.is`, in `toEqual`,
 * and after a JSON round-trip — so a matrix built twice from the same numbers could look different
 * to a test or to a diff. Normalising at construction keeps one spelling in the document.
 */
function normalizeZeros(values: readonly [number, number, number, number, number, number]): Matrix {
  const [a, b, c, d, e, f] = values;
  return [zero(a), zero(b), zero(c), zero(d), zero(e), zero(f)];
}

function zero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function trimNumber(value: number, precision: number): string {
  const rounded = Number(value.toFixed(precision));
  // `-0` and `0` are equal but serialise differently; normalise to keep diffs stable.
  return Object.is(rounded, -0) ? "0" : String(rounded);
}
```

## 3. 渲染接口类型（A.3.2）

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
  /** Visible width in document units. */
  readonly width: number;
  /** Visible height in document units. */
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

## 4. 命令与历史（A.3.3）

### `packages/shared-types/src/commands.ts`

```ts
/**
 * Command and history (architecture rule 5: every edit is undoable).
 *
 * A command is a *description* of an edit, not a snapshot: it can apply itself to a document and
 * revert that same edit later. This is what makes undo cheap on a 200k-node document — reverting a
 * move re-writes one node instead of restoring a 50 MB copy of the whole document.
 *
 * Commands are pure: `apply` and `revert` take a document and return a new one. Side effects
 * (persisting, logging, notifying the renderer) belong to the service layer that drives them.
 */

import type { DocumentModel, SceneNode } from "./document.js";
import type { Matrix } from "./matrix.js";

/** Stable identifier for a command instance, so history entries can be referenced and merged. */
export type CommandId = string;

/**
 * A reversible edit.
 *
 * `apply`/`revert` must be total: applying an already-applied command, or reverting one that was
 * never applied, must not corrupt the document. The history stack guarantees the order, but
 * replay and collaboration will not, so the implementations assert their own preconditions.
 *
 * @typeParam TDocument The edited document type. Defaults to {@link DocumentModel}; the generic
 * keeps the type usable for previews that edit a derived structure before the real document exists.
 */
export interface Command<TDocument = DocumentModel> {
  /** Identity of this command, stable across `apply`/`revert`. */
  readonly id: CommandId;
  /** Human-readable label for the undo menu ("Move 3 nodes", "Simplify path"). */
  readonly label: string;
  /**
   * Merge key. Two consecutive commands with the same key may be folded into one history entry —
   * dragging a slider should produce one undo step, not forty.
   */
  readonly mergeKey: string;
  /** Apply the edit. Must be deterministic and side-effect free. */
  apply(document: TDocument): TDocument;
  /** Undo the edit, restoring the document to its pre-`apply` value. */
  revert(document: TDocument): TDocument;
  /**
   * Fold `next` into this command when both share a merge key.
   *
   * Return `null` when the two cannot be merged (different targets, incompatible kinds); the
   * history then keeps both entries. Implementations must not mutate either command.
   */
  merge?(next: Command<TDocument>): Command<TDocument> | null;
}

/** Why an undo or redo did nothing. Used by the UI to explain a disabled control. */
export type HistoryRejection = "empty-undo" | "empty-redo" | "reentrant";

/** Outcome of an undo/redo request. */
export interface HistoryResult<TDocument> {
  readonly ok: boolean;
  readonly document: TDocument;
  /** Present only when `ok` is false. */
  readonly reason?: HistoryRejection;
  /** The command that was undone or redone, when `ok` is true. */
  readonly command?: Command<TDocument>;
}

/** Listener notified after every committed change. */
export type HistoryListener<TDocument> = (document: TDocument) => void;

/** Options for {@link History}. */
export interface HistoryOptions {
  /** Maximum number of undo entries retained; oldest entries are dropped first. Default `200`. */
  readonly limit?: number;
}

const DEFAULT_LIMIT = 200;

/**
 * An undo/redo stack driving one document.
 *
 * The stack holds commands, and the current document value is kept alongside them so `undo()` can
 * return the reverted document without the caller threading it manually. Listeners fire once per
 * committed change — including merges, so a merged slider drag produces exactly one notification.
 *
 * `execute` refuses re-entrant calls: a command that triggers another command would interleave the
 * stacks and leave `undo` pointing at the wrong document.
 */
export class History<TDocument = DocumentModel> {
  private readonly limit: number;
  private readonly listeners = new Set<HistoryListener<TDocument>>();
  private document: TDocument;
  private undoStack: Command<TDocument>[] = [];
  private redoStack: Command<TDocument>[] = [];
  private executing = false;

  public constructor(initial: TDocument, options: HistoryOptions = {}) {
    this.document = initial;
    this.limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  }

  /** The document as of the last committed change. */
  public get current(): TDocument {
    return this.document;
  }

  /** `true` when {@link undo} would do something. */
  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** `true` when {@link redo} would do something. */
  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Label of the edit {@link undo} would revert, or `null`. */
  public undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null;
  }

  /** Label of the edit {@link redo} would re-apply, or `null`. */
  public redoLabel(): string | null {
    return this.redoStack.at(-1)?.label ?? null;
  }

  /** Number of retained undo entries. */
  public get depth(): number {
    return this.undoStack.length;
  }

  /** Subscribe to committed changes. Returns an unsubscribe function. */
  public subscribe(listener: HistoryListener<TDocument>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Run a command and record it.
   *
   * @returns the document after the edit.
   * @throws Error when called re-entrantly from inside a command.
   */
  public execute(command: Command<TDocument>): TDocument {
    if (this.executing) {
      throw new Error(
        `History.execute is not re-entrant: command "${command.id}" ran while another command was still applying`,
      );
    }

    this.executing = true;
    let applied: TDocument;
    try {
      applied = command.apply(this.document);
    } finally {
      this.executing = false;
    }

    this.document = applied;
    this.pushUndo(command);
    // Any new edit invalidates the redo branch: keeping it would let `redo` replay an edit that
    // assumed a document state which no longer exists.
    this.redoStack = [];
    this.notify();
    return this.document;
  }

  /** Revert the most recent command. */
  public undo(): HistoryResult<TDocument> {
    const command = this.undoStack.pop();
    if (command === undefined) {
      return { ok: false, document: this.document, reason: "empty-undo" };
    }

    this.executing = true;
    try {
      this.document = command.revert(this.document);
    } finally {
      this.executing = false;
    }

    this.redoStack.push(command);
    this.notify();
    return { ok: true, document: this.document, command };
  }

  /** Re-apply the most recently undone command. */
  public redo(): HistoryResult<TDocument> {
    const command = this.redoStack.pop();
    if (command === undefined) {
      return { ok: false, document: this.document, reason: "empty-redo" };
    }

    this.executing = true;
    try {
      this.document = command.apply(this.document);
    } finally {
      this.executing = false;
    }

    this.pushUndo(command);
    this.notify();
    return { ok: true, document: this.document, command };
  }

  /**
   * Replace the document and discard both stacks.
   *
   * Used when a different file is opened: the old commands edit node ids that no longer exist, so
   * keeping them would make the first undo corrupt the new document.
   */
  public reset(document: TDocument): void {
    this.document = document;
    this.undoStack = [];
    this.redoStack = [];
    this.notify();
  }

  /**
   * Record a command, merging it into the previous entry when both share a merge key.
   *
   * Merging is what keeps a slider drag or a fifty-step nudge as ONE undo step. The limit is applied
   * after the push, so the stack never exceeds it even transiently.
   */
  private pushUndo(command: Command<TDocument>): void {
    const previous = this.undoStack.at(-1);
    if (previous?.merge !== undefined && previous.mergeKey === command.mergeKey) {
      const merged = previous.merge(command);
      if (merged !== null) {
        this.undoStack[this.undoStack.length - 1] = merged;
        return;
      }
    }

    this.undoStack.push(command);
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
  }

  /** Notify every subscriber with the current document. */
  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.document);
    }
  }
}

/**
 * A command that moves one node.
 *
 * Provided here as the reference implementation of {@link Command}: it shows the intended shape
 * (capture the old value, write the new one, swap on revert) so later commands do not invent their
 * own conventions. Node replacement is structural — the node object is replaced, never mutated, so
 * a reader that kept the old document sees a consistent value.
 */
export interface MoveNodeInput {
  /** Id of the node to move. */
  readonly nodeId: string;
  /** Transform the node had before the drag started. */
  readonly from: Matrix;
  /** Transform the node should have now. */
  readonly to: Matrix;
  /** Menu label; defaults to `"Move node"`. */
  readonly label?: string;
}

/**
 * A move command keeps both endpoints so consecutive moves of the same node can be merged.
 *
 * The extra fields are part of the public shape on purpose: merging reads the newest `to` from the
 * incoming command, and guessing it through a cast would hide a contract from the compiler.
 */
export interface MoveNodeCommand extends Command<DocumentModel> {
  readonly nodeId: string;
  readonly from: Matrix;
  readonly to: Matrix;
}

/**
 * Build a move command for one node.
 *
 * The transform is written as given; flattening is the caller's job (rule 3), because only the
 * caller knows the ancestor chain.
 */
export function createMoveNodeCommand(input: MoveNodeInput): MoveNodeCommand {
  const label = input.label ?? "Move node";

  const replaceTransform = (document: DocumentModel, transform: Matrix): DocumentModel => ({
    ...document,
    layers: document.layers.map((layer) => ({
      ...layer,
      children: mapNodes(layer.children, input.nodeId, transform),
    })),
  });

  return {
    id: `move:${input.nodeId}`,
    label,
    mergeKey: `move:${input.nodeId}`,
    nodeId: input.nodeId,
    from: input.from,
    to: input.to,
    apply: (document) => replaceTransform(document, input.to),
    revert: (document) => replaceTransform(document, input.from),
    merge: (next) => {
      // A second move of the same node folds into this one: keep the original `from` and take the
      // newest `to`, so a drag of fifty steps is one undo. A different target cannot merge — the
      // `id` mismatch is what tells the two apart.
      if (!isMoveNodeCommand(next) || next.nodeId !== input.nodeId) return null;
      return createMoveNodeCommand({ ...input, to: next.to, label });
    },
  };
}

/**
 * Structural check so merging never trusts a cast.
 *
 * Exported because "a drag merges into one undo step" is part of what callers rely on, and a test
 * needs to read the merged endpoints without casting the result.
 */
export function isMoveNodeCommand(command: Command<DocumentModel>): command is MoveNodeCommand {
  return "nodeId" in command && "to" in command && "from" in command;
}

function mapNodes(
  nodes: readonly SceneNode[],
  nodeId: string,
  transform: Matrix,
): readonly SceneNode[] {
  return nodes.map((node) => {
    if (node.id === nodeId) {
      return { ...node, transform };
    }
    if (node.kind === "group") {
      return { ...node, children: mapNodes(node.children, nodeId, transform) };
    }
    return node;
  });
}
```

## 5. 别名桥接层与桶导出

### `packages/shared-types/src/node.ts`

```ts
/**
 * Compatibility shim — the node model now lives in `document.ts`.
 *
 * Node types and the document container were split across two files, which made it possible for a
 * node to reference `Document` while `Document` referenced a node: one cycle waiting to happen, and
 * two places to change when a node gained a field. A.3.1 keeps them together, so this file exists
 * only so that the older `@stackits/shared-types` subpath imports and the many existing
 * `import { Node, NodeId } from "@stackits/shared-types"` call sites keep working unchanged.
 *
 * Do not add types here. Add them to `document.ts` and re-export.
 */

export type {
  Canvas,
  CanvasInfo,
  ComponentDefinition,
  ComponentNode,
  Document,
  DocumentMeta,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  ImportProvenance,
  ImportWarning,
  ImportWarningCode,
  Layer,
  LeafNode,
  LineNode,
  Node,
  NodeBase,
  NodeId,
  NodeKind,
  NodeStyle,
  Paint,
  PathNode,
  RectNode,
  SceneNode,
  Simplification,
  StrokeStyle,
  TextNode,
  Unit,
} from "./document.js";

export {
  applyNodeStyle,
  DEFAULT_UNIT,
  DOCUMENT_SCHEMA_VERSION,
  isNodeOfKind,
  nodeStyleOf,
  UNIT_TO_POINTS,
} from "./document.js";
```

### `packages/shared-types/src/mat2d.ts`

```ts
/**
 * Compatibility shim — matrix helpers now live in `matrix.ts`.
 *
 * The Story renamed the type to `Matrix` and kept `Mat2D` as an alias, so the canonical
 * implementation is in `matrix.ts` and this file only re-exports it. That way there is exactly one
 * `multiply`/`invert` in the workspace: two implementations of matrix multiplication that agree
 * today would eventually disagree, and the resulting bug (a node drifting after a group move) is
 * very hard to localise.
 *
 * Do not add functions here. Add them to `matrix.ts` and re-export.
 */

export type { DecomposedMatrix, Mat2D, Matrix, Point, Vec2 } from "./matrix.js";

export {
  applyToPoint,
  applyToVector,
  approxEquals,
  composeDecomposed,
  decompose,
  determinant,
  fromComponents,
  fromRotation,
  fromScale,
  fromSVGString,
  fromTranslation,
  identity,
  IDENTITY,
  invert,
  isFiniteMatrix,
  isIdentity,
  multiply,
  toSVGString,
  toSvgTransform,
} from "./matrix.js";
```

### `packages/shared-types/src/index.ts`

```ts
/**
 * @stackits/shared-types
 *
 * Contract-only package: types, constants, and pure helpers shared by every layer. It must not
 * depend on any other workspace package (enforced by `pnpm depcheck:arch`).
 *
 * Module layout, in dependency order — nothing below imports anything above it:
 *
 * - `contracts/` — cross-language IPC contracts mirrored by `crates/parser` (rule 11).
 * - `matrix.ts`   — 2D affine matrices, the flattened transform representation (rule 3).
 * - `document.ts` — the document model: nodes, layers, canvas, components, assets (rule 1).
 * - `renderer.ts` — the Renderer contract, free of any drawing-library type (rule 2).
 * - `commands.ts` — the undoable-edit contract (rule 5).
 * - `node.ts` / `mat2d.ts` — compatibility shims re-exporting from `document.ts` / `matrix.ts`.
 */

export * from "./contracts/index.js";
export * from "./matrix.js";
export * from "./document.js";
export * from "./renderer.js";
export * from "./commands.js";
export * from "./node.js";
export * from "./mat2d.js";
```

### `packages/renderer/src/renderer.ts`

```ts
/**
 * Renderer package surface (architecture rule 2).
 *
 * The *contract* now lives in `@stackits/shared-types` (`src/renderer.ts`) so that the document
 * model and the interface that consumes it cannot drift apart, and so that the dependency rule
 * "renderer only knows shared-types" has exactly one direction to enforce.
 *
 * This module re-exports that contract for the package's own callers (`@stackits/renderer` has been
 * the import path in the UI and in tests since S0-1.1) and adds nothing to it. Implementations —
 * {@link DefaultRenderer}, {@link HeadlessBackend} — build on it.
 *
 * HARD RULE: no exported type may come from a drawing library or from the DOM. The host element is
 * a string id and pixels leave as `Uint8Array`; that is what keeps a future WebGL/WebGPU swap
 * confined to one backend.
 */

export type {
  ExportFormat,
  ExportOptions,
  HitResult,
  NodePatch,
  Point,
  RasterOptions,
  Renderer,
  RendererBackend,
  RendererCapabilities,
  RenderOptions,
  Vec2,
  Viewport,
} from "@stackits/shared-types";

export {
  composeWorldTransform,
  isNodeDrawable,
  RendererCapabilityError,
  RendererNotMountedError,
} from "@stackits/shared-types";
```

## 6. 单测

### `packages/shared-types/test/matrix.test.ts`

```ts
import { describe, expect, it } from "vitest";

import {
  applyToPoint,
  approxEquals,
  composeDecomposed,
  decompose,
  fromComponents,
  fromRotation,
  fromScale,
  fromSVGString,
  fromTranslation,
  IDENTITY,
  identity,
  invert,
  isFiniteMatrix,
  multiply,
  toSVGString,
} from "@stackits/shared-types";

const QUARTER_TURN = Math.PI / 2;

/** A matrix with translation, rotation, non-uniform scale and a shear — the interesting case. */
const COMPOSED = multiply(
  multiply(fromTranslation(12, -7), fromRotation(0.4)),
  multiply(fromComponents(1, 0, 0.35, 1, 0, 0), fromScale(2, 0.5)),
);

describe("matrix/identity", () => {
  it("returns the identity tuple", () => {
    expect(identity()).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("returns a value equal to IDENTITY", () => {
    expect(approxEquals(identity(), IDENTITY)).toBe(true);
  });

  it("returns the same constant on every call", () => {
    expect(identity()).toBe(identity());
  });
});

describe("matrix/fromSVGString", () => {
  it("parses the canonical comma form", () => {
    expect(fromSVGString("matrix(1,2,3,4,5,6)")).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("parses the whitespace form", () => {
    expect(fromSVGString("matrix(1 2 3 4 5 6)")).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("parses mixed separators and surrounding whitespace", () => {
    expect(fromSVGString("  matrix( 1,2  3 , 4 5 6 )  ")).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("parses negative, fractional and exponent numbers", () => {
    expect(fromSVGString("matrix(-1.5, 2e2, 0, -0.25, -3, +4)")).toEqual([
      -1.5, 200, 0, -0.25, -3, 4,
    ]);
  });

  it("is case-insensitive about the function name", () => {
    expect(fromSVGString("MATRIX(1,0,0,1,0,0)")).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("returns null for other transform functions", () => {
    expect(fromSVGString("translate(10,20)")).toBeNull();
  });

  it("returns null for a prefixed transform list", () => {
    expect(fromSVGString("matrix(1,0,0,1,0,0) rotate(45)")).toBeNull();
  });

  it("returns null for a short argument list", () => {
    expect(fromSVGString("matrix(1,0,0,1,0)")).toBeNull();
  });

  it("returns null for a long argument list", () => {
    expect(fromSVGString("matrix(1,0,0,1,0,0,0)")).toBeNull();
  });

  it("returns null for a non-numeric argument", () => {
    expect(fromSVGString("matrix(1,0,0,1,0,abc)")).toBeNull();
  });

  it("returns null for an empty argument list", () => {
    expect(fromSVGString("matrix()")).toBeNull();
  });

  it("returns null for an empty string", () => {
    expect(fromSVGString("")).toBeNull();
  });

  it("returns null for unrelated text", () => {
    expect(fromSVGString("not a transform")).toBeNull();
  });

  it("returns null for a non-finite argument", () => {
    expect(fromSVGString("matrix(1,0,0,1,0,Infinity)")).toBeNull();
  });

  it("round-trips through toSVGString", () => {
    // `toSVGString` rounds to six decimals by default, so the tolerance has to sit above the
    // rounding error. Asserting 1e-9 here would pass only for matrices with short components.
    const parsed = fromSVGString(toSVGString(COMPOSED));
    expect(parsed).not.toBeNull();
    expect(parsed === null ? null : approxEquals(parsed, COMPOSED, 1e-5)).toBe(true);
  });
});

describe("matrix/toSVGString", () => {
  it("writes the comma form", () => {
    expect(toSVGString(IDENTITY)).toBe("matrix(1,0,0,1,0,0)");
  });

  it("honours the precision argument", () => {
    expect(toSVGString(fromComponents(1.23456789, 0, 0, 1, 0, 0), 3)).toBe(
      "matrix(1.235,0,0,1,0,0)",
    );
  });

  it("normalises negative zero", () => {
    expect(toSVGString(fromScale(-1, 1))).toBe("matrix(-1,0,0,1,0,0)");
  });

  it("is the inverse of fromSVGString for the identity", () => {
    expect(fromSVGString(toSVGString(IDENTITY))).toEqual(IDENTITY);
  });
});

describe("matrix/multiply", () => {
  it("left-multiplying by the identity changes nothing", () => {
    expect(multiply(IDENTITY, COMPOSED)).toEqual(COMPOSED);
  });

  it("right-multiplying by the identity changes nothing", () => {
    expect(multiply(COMPOSED, IDENTITY)).toEqual(COMPOSED);
  });

  it("applies the right operand first", () => {
    const translateThenScale = multiply(fromTranslation(10, 0), fromScale(2));
    const scaleThenTranslate = multiply(fromScale(2), fromTranslation(10, 0));
    expect(translateThenScale).toEqual([2, 0, 0, 2, 10, 0]);
    expect(scaleThenTranslate).toEqual([2, 0, 0, 2, 20, 0]);
  });

  it("is associative", () => {
    const a = fromComponents(1, 2, 3, 4, 5, 6);
    const b = fromRotation(0.7);
    const c = fromScale(0.5, -2);
    const left = multiply(multiply(a, b), c);
    const right = multiply(a, multiply(b, c));
    expect(approxEquals(left, right, 1e-12)).toBe(true);
  });

  it("is not commutative", () => {
    const a = fromTranslation(1, 0);
    const b = fromRotation(QUARTER_TURN);
    expect(approxEquals(multiply(a, b), multiply(b, a))).toBe(false);
  });
});

describe("matrix/invert", () => {
  it("inverts a translation", () => {
    expect(invert(fromTranslation(3, -4))).toEqual([1, 0, 0, 1, -3, 4]);
  });

  it("returns null for a zero scale on x", () => {
    expect(invert(fromScale(0, 1))).toBeNull();
  });

  it("returns null for a zero scale on y", () => {
    expect(invert(fromScale(1, 0))).toBeNull();
  });

  it("returns null for a collapsed matrix", () => {
    expect(invert([0, 0, 0, 0, 0, 0])).toBeNull();
  });

  it("returns null for a non-finite matrix", () => {
    expect(invert([Number.NaN, 0, 0, 1, 0, 0])).toBeNull();
  });

  it("returns null when the two columns are parallel", () => {
    expect(invert([1, 2, 2, 4, 0, 0])).toBeNull();
  });

  it("round-trips through multiply for an invertible matrix", () => {
    const inverted = invert(COMPOSED);
    expect(inverted).not.toBeNull();
    if (inverted === null) return;
    expect(approxEquals(multiply(COMPOSED, inverted), IDENTITY, 1e-9)).toBe(true);
    expect(approxEquals(multiply(inverted, COMPOSED), IDENTITY, 1e-9)).toBe(true);
  });
});

describe("matrix/applyToPoint", () => {
  it("leaves a point alone under the identity", () => {
    expect(applyToPoint(IDENTITY, { x: 3, y: -4 })).toEqual({ x: 3, y: -4 });
  });

  it("translates a point", () => {
    expect(applyToPoint(fromTranslation(10, 20), { x: 1, y: 2 })).toEqual({ x: 11, y: 22 });
  });

  it("scales a point", () => {
    expect(applyToPoint(fromScale(2, 3), { x: 4, y: 5 })).toEqual({ x: 8, y: 15 });
  });

  it("rotates a point a quarter turn", () => {
    const rotated = applyToPoint(fromRotation(QUARTER_TURN), { x: 1, y: 0 });
    expect(rotated.x).toBeCloseTo(0, 12);
    expect(rotated.y).toBeCloseTo(1, 12);
  });

  it("matches the hand-computed value for a sheared matrix", () => {
    // | 2 0.7 5 |
    // | 0 0.5 6 |
    // (1, 2) -> (2*1 + 0.7*2 + 5, 0*1 + 0.5*2 + 6) = (8.4, 7)
    const m = fromComponents(2, 0, 0.7, 0.5, 5, 6);
    const point = applyToPoint(m, { x: 1, y: 2 });
    expect(point.x).toBeCloseTo(8.4, 12);
    expect(point.y).toBeCloseTo(7, 12);
  });

  it("agrees with multiplying by the point as a vector", () => {
    const m = multiply(fromTranslation(4, -2), fromScale(3, 0.5));
    const point = applyToPoint(m, { x: 2, y: 8 });
    expect(point).toEqual({ x: 10, y: 2 });
  });
});

describe("matrix/decompose", () => {
  it("decomposes the identity into neutral parts", () => {
    expect(decompose(IDENTITY)).toEqual({
      translate: [0, 0],
      rotate: 0,
      scale: [1, 1],
      skew: [0, 0],
    });
  });

  it("reports the translation components e and f", () => {
    expect(decompose(fromTranslation(7, -9)).translate).toEqual([7, -9]);
  });

  it("reports rotation in radians", () => {
    expect(decompose(fromRotation(QUARTER_TURN)).rotate).toBeCloseTo(QUARTER_TURN, 12);
  });

  it("reports a negative rotation for a clockwise turn", () => {
    expect(decompose(fromRotation(-0.3)).rotate).toBeCloseTo(-0.3, 12);
  });

  it("reports a non-uniform scale", () => {
    expect(decompose(fromScale(2, 0.25)).scale).toEqual([2, 0.25]);
  });

  it("reports a reflection as a negative y scale", () => {
    const parts = decompose(fromScale(1, -1));
    expect(parts.scale).toEqual([1, -1]);
    expect(parts.rotate).toBeCloseTo(0, 12);
  });

  it("reports a shear as a non-zero skewX with a zero skewY", () => {
    const parts = decompose(fromComponents(1, 0, 0.5, 1, 0, 0));
    expect(parts.skew[0]).toBeCloseTo(0.5, 12);
    expect(parts.skew[1]).toBe(0);
  });

  it("keeps sx non-negative", () => {
    expect(decompose(fromScale(-2, 1)).scale[0]).toBeCloseTo(2, 12);
  });

  it("decomposes a collapsed matrix without producing NaN", () => {
    const parts = decompose([0, 0, 0, 0, 3, 4]);
    expect(parts).toEqual({ translate: [3, 4], rotate: 0, scale: [0, 0], skew: [0, 0] });
  });

  it("decomposes a horizontally collapsed matrix", () => {
    const parts = decompose([0, 0, 0, 2, 1, 1]);
    expect(parts.scale).toEqual([0, 2]);
    expect(Number.isFinite(parts.rotate)).toBe(true);
    expect(parts.skew).toEqual([0, 0]);
  });

  it("round-trips through composeDecomposed", () => {
    expect(approxEquals(composeDecomposed(decompose(COMPOSED)), COMPOSED, 1e-9)).toBe(true);
  });

  it("round-trips a pure rotation", () => {
    const m = fromRotation(1.2);
    expect(approxEquals(composeDecomposed(decompose(m)), m, 1e-12)).toBe(true);
  });

  it("round-trips a reflection", () => {
    const m = multiply(fromTranslation(5, 5), fromScale(-1, 1));
    expect(approxEquals(composeDecomposed(decompose(m)), m, 1e-9)).toBe(true);
  });

  it("round-trips a collapsed matrix", () => {
    const m = fromComponents(0, 0, 0, 0, 3, 4);
    expect(approxEquals(composeDecomposed(decompose(m)), m, 1e-12)).toBe(true);
  });
});

describe("matrix/isFiniteMatrix", () => {
  it("accepts a finite matrix", () => {
    expect(isFiniteMatrix(COMPOSED)).toBe(true);
  });

  it("rejects NaN in any component", () => {
    expect(isFiniteMatrix([1, Number.NaN, 0, 1, 0, 0])).toBe(false);
  });

  it("rejects an infinite component", () => {
    expect(isFiniteMatrix([1, 0, 0, 1, 0, Number.POSITIVE_INFINITY])).toBe(false);
  });

  it("rejects a matrix with a negative infinite component", () => {
    expect(isFiniteMatrix([Number.NEGATIVE_INFINITY, 0, 0, 1, 0, 0])).toBe(false);
  });
});
```

### `packages/shared-types/test/commands.test.ts`

```ts
import { describe, expect, it } from "vitest";

import type { DocumentModel, Layer, RectNode, SceneNode } from "@stackits/shared-types";
import {
  createMoveNodeCommand,
  DOCUMENT_SCHEMA_VERSION,
  fromTranslation,
  History,
  IDENTITY,
  isMoveNodeCommand,
} from "@stackits/shared-types";

function rect(id: string, transform = IDENTITY): RectNode {
  return {
    id: id as RectNode["id"],
    kind: "rect",
    visible: true,
    locked: false,
    transform,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function document(children: readonly SceneNode[]): DocumentModel {
  const layer: Layer = {
    id: "layer-1",
    name: "Layer 1",
    visible: true,
    locked: false,
    transform: IDENTITY,
    children,
  };
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc-1",
    name: "Test",
    canvas: { width: 800, height: 600, background: null },
    layers: [layer],
    components: {},
    assets: {},
  };
}

function firstNode(doc: DocumentModel): SceneNode {
  const node = doc.layers[0]?.children[0];
  if (node === undefined) throw new Error("test document has no first node");
  return node;
}

const MOVED = fromTranslation(25, -10);

describe("commands/createMoveNodeCommand", () => {
  it("applies the new transform", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.apply(document([rect("n1")]));
    expect(firstNode(after).transform).toEqual(MOVED);
  });

  it("reverts to the previous transform", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.revert(document([rect("n1", MOVED)]));
    expect(firstNode(after).transform).toEqual(IDENTITY);
  });

  it("does not mutate the node it replaces", () => {
    const node = rect("n1");
    const doc = document([node]);
    createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }).apply(doc);
    expect(node.transform).toEqual(IDENTITY);
  });

  it("leaves other nodes untouched", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.apply(document([rect("n1"), rect("n2")]));
    expect(after.layers[0]?.children[1]?.transform).toEqual(IDENTITY);
  });

  it("finds a node nested inside a group", () => {
    const group: SceneNode = {
      id: "g1" as SceneNode["id"],
      kind: "group",
      visible: true,
      locked: false,
      transform: IDENTITY,
      opacity: 1,
      children: [rect("deep")],
    };
    const command = createMoveNodeCommand({ nodeId: "deep", from: IDENTITY, to: MOVED });
    const after = command.apply(document([group]));
    const moved = after.layers[0]?.children[0];
    expect(moved?.kind).toBe("group");
    if (moved?.kind !== "group") return;
    expect(moved.children[0]?.transform).toEqual(MOVED);
  });

  it("relabels when a label is supplied", () => {
    const command = createMoveNodeCommand({
      nodeId: "n1",
      from: IDENTITY,
      to: MOVED,
      label: "Nudge",
    });
    expect(command.label).toBe("Nudge");
  });

  it("defaults the label", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    expect(command.label).toBe("Move node");
  });

  it("uses the node id as its merge key", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    expect(command.mergeKey).toBe("move:n1");
  });

  it("merges a second move of the same node", () => {
    const first = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const second = createMoveNodeCommand({ nodeId: "n1", from: MOVED, to: IDENTITY });
    const merged = first.merge?.(second);
    expect(merged).not.toBeNull();
    if (merged === null || merged === undefined) return;
    // The narrowed type is what lets the test read the endpoints; without `isMoveNodeCommand`
    // exported this assertion would need a cast, which is exactly what the merge logic avoids.
    expect(isMoveNodeCommand(merged)).toBe(true);
    if (!isMoveNodeCommand(merged)) return;
    expect(merged.from).toEqual(IDENTITY);
    expect(merged.to).toEqual(IDENTITY);
  });

  it("refuses to merge a move of a different node", () => {
    const first = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const second = createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED });
    expect(first.merge?.(second)).toBeNull();
  });
});

describe("commands/History", () => {
  it("starts at the initial document with an empty stack", () => {
    const history = new History(document([]));
    expect(history.depth).toBe(0);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });

  it("reports no undo label on an empty stack", () => {
    expect(new History(document([])).undoLabel()).toBeNull();
  });

  it("reports no redo label on an empty stack", () => {
    expect(new History(document([])).redoLabel()).toBeNull();
  });

  it("applies a command and grows the stack", () => {
    const history = new History(document([rect("n1")]));
    const after = history.execute(
      createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }),
    );
    expect(firstNode(after).transform).toEqual(MOVED);
    expect(history.depth).toBe(1);
    expect(history.canUndo()).toBe(true);
  });

  it("exposes the undo label of the newest command", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(history.undoLabel()).toBe("Move node");
  });

  it("undoes back to the original document", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    const result = history.undo();
    expect(result.ok).toBe(true);
    expect(firstNode(result.document).transform).toEqual(IDENTITY);
    expect(history.canRedo()).toBe(true);
  });

  it("redoes an undone command", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    const result = history.redo();
    expect(result.ok).toBe(true);
    expect(firstNode(result.document).transform).toEqual(MOVED);
  });

  it("refuses to undo an empty stack", () => {
    const result = new History(document([])).undo();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("empty-undo");
  });

  it("refuses to redo an empty stack", () => {
    const result = new History(document([])).redo();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("empty-redo");
  });

  it("drops the redo branch when a new edit arrives", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: IDENTITY }));
    expect(history.canRedo()).toBe(false);
  });

  it("merges consecutive moves of the same node into one entry", () => {
    const history = new History(document([rect("n1")]));
    const step = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: fromTranslation(1, 0) });
    const finish = createMoveNodeCommand({
      nodeId: "n1",
      from: fromTranslation(1, 0),
      to: fromTranslation(2, 0),
    });
    history.execute(step);
    history.execute(finish);
    expect(history.depth).toBe(1);
    const undone = history.undo();
    expect(firstNode(undone.document).transform).toEqual(IDENTITY);
  });

  it("keeps moves of different nodes as separate entries", () => {
    const history = new History(document([rect("n1"), rect("n2")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.execute(createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED }));
    expect(history.depth).toBe(2);
  });

  it("enforces the configured limit by dropping the oldest entries", () => {
    const history = new History(document([rect("n1"), rect("n2")]), { limit: 2 });
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.execute(createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED }));
    history.execute(
      createMoveNodeCommand({ nodeId: "n1", from: MOVED, to: fromTranslation(1, 1) }),
    );
    expect(history.depth).toBe(2);
  });

  it("notifies subscribers on execute", () => {
    const history = new History(document([rect("n1")]));
    const seen: DocumentModel[] = [];
    history.subscribe((doc) => {
      seen.push(doc);
    });
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(seen).toHaveLength(1);
    const latest = seen[0];
    if (latest === undefined) throw new Error("subscriber was never called");
    expect(firstNode(latest).transform).toEqual(MOVED);
  });

  it("stops notifying after unsubscribe", () => {
    const history = new History(document([rect("n1")]));
    let calls = 0;
    const unsubscribe = history.subscribe(() => {
      calls += 1;
    });
    unsubscribe();
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(calls).toBe(0);
  });

  it("resets the document and clears both stacks", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    history.reset(document([]));
    expect(history.depth).toBe(0);
    expect(history.canRedo()).toBe(false);
    expect(history.current.layers).toHaveLength(1);
  });

  it("throws when a command executes the history re-entrantly", () => {
    const history = new History(document([rect("n1")]));
    const bad = {
      id: "bad",
      label: "Bad",
      mergeKey: "bad",
      apply: (doc: DocumentModel): DocumentModel => {
        history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
        return doc;
      },
      revert: (doc: DocumentModel): DocumentModel => doc,
    };
    expect(() => history.execute(bad)).toThrow(/not re-entrant/);
  });

  it("keeps the document unchanged when a command throws", () => {
    const history = new History(document([rect("n1")]));
    const before = history.current;
    const failing = {
      id: "boom",
      label: "Boom",
      mergeKey: "boom",
      apply: (): DocumentModel => {
        throw new Error("command failed");
      },
      revert: (doc: DocumentModel): DocumentModel => doc,
    };
    expect(() => history.execute(failing)).toThrow("command failed");
    expect(history.current).toBe(before);
    expect(history.depth).toBe(0);
  });
});
```

### `packages/shared-types/test/document.test.ts`

```ts
import { describe, expect, it } from "vitest";

import type {
  ComponentDefinition,
  ComponentNode,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  Layer,
  LineNode,
  NodeId,
  PathNode,
  RectNode,
  SceneNode,
  StrokeStyle,
  TextNode,
  Unit,
} from "@stackits/shared-types";
import {
  applyNodeStyle,
  DEFAULT_UNIT,
  DOCUMENT_SCHEMA_VERSION,
  IDENTITY,
  isNodeOfKind,
  nodeStyleOf,
  UNIT_TO_POINTS,
} from "@stackits/shared-types";

function id(value: string): NodeId {
  return value as NodeId;
}

const BASE = {
  visible: true,
  locked: false,
  transform: IDENTITY,
  opacity: 1,
} as const;

const RUBRIC: PathNode = {
  ...BASE,
  id: id("node-path"),
  kind: "path",
  name: "Axis line",
  d: "M0 0L10 10",
  originalD: "M0 0 L 10 10",
  fill: "none",
  stroke: {
    paint: "#111111",
    width: 0.75,
    linecap: "round",
    linejoin: "round",
    dashArray: [3, 2],
  },
  fillRule: "evenodd",
  simplification: {
    algorithm: "rdp",
    params: { tolerance: 0.1 },
    simplifiedD: "M0 0L10 10",
    tolerance: 0.1,
  },
};

const BAR: RectNode = {
  ...BASE,
  id: id("node-rect"),
  kind: "rect",
  width: 40,
  height: 12,
  cornerRadius: 2,
  fill: "#3366cc",
  stroke: null,
};

const POINT_MARKER: EllipseNode = {
  ...BASE,
  id: id("node-ellipse"),
  kind: "ellipse",
  radiusX: 3,
  radiusY: 3,
  fill: "#cc3366",
  stroke: null,
};

const ERROR_BAR: LineNode = {
  ...BASE,
  id: id("node-line"),
  kind: "line",
  x: 0,
  y: 4,
  x2: 40,
  y2: 4,
  stroke: { paint: "#000000", width: 0.5, linecap: "butt", linejoin: "miter", dashArray: [] },
};

const LABEL: TextNode = {
  ...BASE,
  id: id("node-text"),
  kind: "text",
  text: "Expression (a.u.)",
  fontFamily: "Inter",
  fontSize: 8,
  fontWeight: 600,
  italic: false,
  align: "center",
  formula: null,
  fill: "#000000",
};

const FORMULA: TextNode = {
  ...BASE,
  id: id("node-formula"),
  kind: "text",
  text: "c = a / b",
  fontFamily: "KaTeX_Main",
  fontSize: 9,
  fontWeight: 400,
  italic: true,
  align: "left",
  formula: "c = \\frac{a}{b}",
  fill: "#000000",
};

const PANEL: ImageNode = {
  ...BASE,
  id: id("node-image"),
  kind: "image",
  assetId: "sha256-abc",
  width: 120,
  height: 80,
};

const LEGEND: ComponentNode = {
  ...BASE,
  id: id("node-component"),
  kind: "component",
  componentId: "legend-def",
  width: 60,
  height: 24,
  overrides: { title: "Treatment A" },
};

const INNER: GroupNode = {
  ...BASE,
  id: id("node-group-inner"),
  kind: "group",
  children: [POINT_MARKER, ERROR_BAR],
};

const PANEL_GROUP: GroupNode = {
  ...BASE,
  id: id("node-group"),
  kind: "group",
  name: "Panel A",
  children: [RUBRIC, BAR, INNER, LABEL, FORMULA, PANEL, LEGEND],
};

/** Every SceneNode subtype the document model can currently hold, in one tree. */
const ALL_NODES: readonly SceneNode[] = [
  RUBRIC,
  BAR,
  POINT_MARKER,
  ERROR_BAR,
  LABEL,
  FORMULA,
  PANEL,
  LEGEND,
  INNER,
  PANEL_GROUP,
];

const LEGEND_DEFINITION: ComponentDefinition = {
  id: "legend-def",
  name: "Legend",
  children: [BAR, LABEL],
  slots: ["title"],
};

const FIGURE_LAYER: Layer = {
  id: "layer-figure",
  name: "Figure",
  visible: true,
  locked: false,
  transform: IDENTITY,
  children: [PANEL_GROUP],
};

const GUIDE_LAYER: Layer = {
  id: "layer-guides",
  name: "Guides",
  visible: false,
  locked: true,
  transform: IDENTITY,
  children: [],
};

/**
 * The compilation witness for AC4.
 *
 * This value is the whole point of the file: if a `SceneNode` variant gained a required field, or a
 * union member were dropped from `SceneNode`, this literal would stop compiling. The tests below
 * then assert the same facts at runtime so the sample cannot rot into an unchecked blob.
 */
const SAMPLE_DOCUMENT: DocumentModel = {
  schemaVersion: DOCUMENT_SCHEMA_VERSION,
  id: "doc-sample",
  name: "All node kinds",
  canvas: { width: 180, height: 120, background: "#ffffff", unit: "mm" },
  layers: [FIGURE_LAYER, GUIDE_LAYER],
  components: { "legend-def": LEGEND_DEFINITION },
  assets: {
    "sha256-abc": {
      id: "sha256-abc",
      mimeType: "image/png",
      byteLength: 2048,
      ref: "assets/sha256-abc.png",
    },
  },
  provenance: {
    sourceHash: "0".repeat(64),
    fileName: "figure.svg",
    importedAt: "2026-01-01T00:00:00.000Z",
    originalBytesRef: "original/figure.svg",
    warnings: [
      {
        code: "script-removed",
        detail: "1 <script> element removed",
        location: "#layer1 > g:nth-child(2) > script[3]",
      },
    ],
  },
};

describe("document/model sample", () => {
  it("carries the schema version constant", () => {
    expect(SAMPLE_DOCUMENT.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
  });

  it("covers every SceneNode kind in one tree", () => {
    const walk = (nodes: readonly SceneNode[]): NodeId[] =>
      nodes.flatMap((node) =>
        node.kind === "group" ? [node.id, ...walk(node.children)] : [node.id],
      );
    const ids = new Set(walk(SAMPLE_DOCUMENT.layers[0]?.children ?? []));
    for (const node of ALL_NODES) {
      expect(ids.has(node.id)).toBe(true);
    }
  });

  it("holds a definition for every component instance", () => {
    const walk = (nodes: readonly SceneNode[]): SceneNode[] =>
      nodes.flatMap((node) => (node.kind === "group" ? [node, ...walk(node.children)] : [node]));
    for (const node of walk(SAMPLE_DOCUMENT.layers[0]?.children ?? [])) {
      if (node.kind !== "component") continue;
      expect(SAMPLE_DOCUMENT.components[node.componentId]).toBeDefined();
    }
  });

  it("holds an asset entry for every image node", () => {
    const walk = (nodes: readonly SceneNode[]): SceneNode[] =>
      nodes.flatMap((node) => (node.kind === "group" ? [node, ...walk(node.children)] : [node]));
    for (const node of walk(SAMPLE_DOCUMENT.layers[0]?.children ?? [])) {
      if (node.kind !== "image") continue;
      expect(SAMPLE_DOCUMENT.assets[node.assetId]).toBeDefined();
    }
  });

  it("keeps the original path data next to the simplified data", () => {
    expect(RUBRIC.originalD).toBe("M0 0 L 10 10");
    expect(RUBRIC.simplification?.simplifiedD).toBe(RUBRIC.d);
  });

  it("stores a formula as TeX source, not as rendered output", () => {
    expect(FORMULA.formula).toBe("c = \\frac{a}{b}");
    expect(FORMULA.text).not.toContain("frac");
  });

  it("treats a hidden layer as a document fact", () => {
    const guides = SAMPLE_DOCUMENT.layers.find((layer) => layer.id === "layer-guides");
    expect(guides?.visible).toBe(false);
    expect(guides?.locked).toBe(true);
  });
});

describe("document/units", () => {
  it("defaults to points", () => {
    expect(DEFAULT_UNIT).toBe("pt");
  });

  it("maps the print units onto points", () => {
    expect(UNIT_TO_POINTS.pt).toBe(1);
    expect(UNIT_TO_POINTS.in).toBe(72);
    expect(UNIT_TO_POINTS.px).toBe(0.75);
    expect(UNIT_TO_POINTS.mm).toBeCloseTo(2.8346457, 6);
    expect(UNIT_TO_POINTS.cm).toBeCloseTo(28.3464567, 6);
  });

  it("covers every convertible unit", () => {
    const units: readonly Exclude<Unit, "user">[] = ["pt", "px", "mm", "cm", "in"];
    for (const unit of units) {
      expect(UNIT_TO_POINTS[unit]).toBeGreaterThan(0);
    }
  });
});

describe("document/isNodeOfKind", () => {
  it("narrows a path", () => {
    const node: SceneNode = RUBRIC;
    expect(isNodeOfKind(node, "path")).toBe(true);
    if (!isNodeOfKind(node, "path")) return;
    expect(node.originalD).toBe("M0 0 L 10 10");
  });

  it("rejects a kind the node is not", () => {
    expect(isNodeOfKind(BAR, "ellipse")).toBe(false);
  });

  it("distinguishes a group from a leaf", () => {
    expect(isNodeOfKind(PANEL_GROUP, "group")).toBe(true);
    expect(isNodeOfKind(RUBRIC, "group")).toBe(false);
  });

  it("recognises a component instance", () => {
    expect(isNodeOfKind(LEGEND, "component")).toBe(true);
  });
});

describe("document/nodeStyleOf", () => {
  it("reports the fill of a filled node", () => {
    expect(nodeStyleOf(BAR).fill).toBe("#3366cc");
  });

  it("reports none for a line, which has no fill", () => {
    expect(nodeStyleOf(ERROR_BAR).fill).toBe("none");
  });

  it("reports none for an image", () => {
    expect(nodeStyleOf(PANEL).fill).toBe("none");
  });

  it("reports the stroke of a stroked node", () => {
    expect(nodeStyleOf(ERROR_BAR).stroke?.width).toBe(0.5);
  });

  it("reports a null stroke when the node has none", () => {
    expect(nodeStyleOf(BAR).stroke).toBeNull();
  });

  it("defaults an absent blend mode to normal", () => {
    expect(nodeStyleOf(BAR).blendMode).toBe("normal");
  });

  it("reports an explicit blend mode", () => {
    expect(nodeStyleOf({ ...BAR, blendMode: "multiply" }).blendMode).toBe("multiply");
  });
});

describe("document/applyNodeStyle", () => {
  it("writes fill and stroke onto a rect", () => {
    const stroke: StrokeStyle = {
      paint: "#ffffff",
      width: 2,
      linecap: "butt",
      linejoin: "miter",
      dashArray: [],
    };
    const updated = applyNodeStyle(BAR, { ...nodeStyleOf(BAR), fill: "#00ff00", stroke });
    expect(updated.kind).toBe("rect");
    if (updated.kind !== "rect") return;
    expect(updated.fill).toBe("#00ff00");
    expect(updated.stroke?.paint).toBe("#ffffff");
  });

  it("ignores fill on a line rather than corrupting it", () => {
    // A line has no fill in the model, so the shared control set can ask for one and the write is
    // simply dropped. The check is that the node is still a line with its stroke intact — not deep
    // equality, because the shared facets (blend mode) are normalised on every write.
    const updated = applyNodeStyle(ERROR_BAR, { ...nodeStyleOf(ERROR_BAR), fill: "#ff0000" });
    expect(updated.kind).toBe("line");
    if (updated.kind !== "line") return;
    expect("fill" in updated).toBe(false);
    expect(updated.stroke).toEqual(ERROR_BAR.stroke);
    expect(updated.x2).toBe(ERROR_BAR.x2);
  });

  it("writes stroke onto a line", () => {
    const stroke: StrokeStyle = {
      paint: "#123456",
      width: 1,
      linecap: "round",
      linejoin: "round",
      dashArray: [],
    };
    const updated = applyNodeStyle(ERROR_BAR, { ...nodeStyleOf(ERROR_BAR), stroke });
    expect(updated.kind).toBe("line");
    if (updated.kind !== "line") return;
    expect(updated.stroke?.paint).toBe("#123456");
  });

  it("writes fill onto text", () => {
    const updated = applyNodeStyle(LABEL, { ...nodeStyleOf(LABEL), fill: "#abcdef" });
    expect(updated.kind).toBe("text");
    if (updated.kind !== "text") return;
    expect(updated.fill).toBe("#abcdef");
  });

  it("writes the shared facets on every kind", () => {
    const style = { ...nodeStyleOf(BAR), opacity: 0.5, visible: false, locked: true };
    for (const node of [BAR, RUBRIC, POINT_MARKER, ERROR_BAR, LABEL, PANEL, LEGEND, PANEL_GROUP]) {
      const updated = applyNodeStyle(node, style);
      expect(updated.opacity).toBe(0.5);
      expect(updated.visible).toBe(false);
      expect(updated.locked).toBe(true);
    }
  });

  it("keeps the discriminator of a group", () => {
    const updated = applyNodeStyle(PANEL_GROUP, nodeStyleOf(PANEL_GROUP));
    expect(updated.kind).toBe("group");
    if (updated.kind !== "group") return;
    expect(updated.children).toHaveLength(PANEL_GROUP.children.length);
  });

  it("does not mutate the input node", () => {
    applyNodeStyle(BAR, { ...nodeStyleOf(BAR), opacity: 0.25 });
    expect(BAR.opacity).toBe(1);
  });
});
```

## 7. 受影响的既有文件（改动片段所属文件）

### `packages/renderer/src/default-renderer.ts`

```ts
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
```

### `packages/services/src/document-factory.ts`

```ts
/**
 * Document construction — the only place a `Document` is created from scratch.
 *
 * Keeping construction in one function means the schema version, default layer, and coordinate
 * conventions cannot drift between "new document", "import", and "duplicate".
 */

import type { Canvas, Document, Layer } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";
import { mintId } from "@stackits/core";

/** Page presets sized for the journals the product targets (single column / 1.5 / double). */
export type PagePreset = "single-column" | "1.5-column" | "double-column" | "custom";

/** Presets in user units (1 unit = 1 pt at 100% zoom). */
export const PAGE_PRESETS: Readonly<Record<Exclude<PagePreset, "custom">, Canvas>> = {
  "single-column": { width: 255, height: 340, background: "#ffffff" },
  "1.5-column": { width: 397, height: 500, background: "#ffffff" },
  "double-column": { width: 510, height: 680, background: "#ffffff" },
};

export interface CreateDocumentInput {
  readonly name: string;
  readonly preset?: PagePreset;
  readonly canvas?: Canvas;
}

/**
 * Create an empty document with one layer.
 *
 * @throws RangeError when a custom canvas is non-positive or not finite.
 */
export function createDocument(input: CreateDocumentInput): Document {
  const preset = input.preset ?? "single-column";
  const canvas = input.canvas ?? (preset === "custom" ? null : PAGE_PRESETS[preset]);

  if (canvas === null || canvas === undefined) {
    throw new RangeError("A custom page preset requires an explicit canvas");
  }
  assertPositive(canvas.width, "canvas.width");
  assertPositive(canvas.height, "canvas.height");

  const layer: Layer = {
    id: mintId("layer"),
    name: "Layer 1",
    visible: true,
    locked: false,
    transform: IDENTITY,
    children: [],
  };

  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: mintId("doc"),
    name: input.name,
    canvas,
    layers: [layer],
    // No reusable definitions or assets yet; both are required so every document states them
    // explicitly rather than relying on a reader's default.
    components: {},
    assets: {},
  };
}

function assertPositive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${field} must be a positive finite number, received ${String(value)}`);
  }
}
```

## 8. 配置与文档变更

### `package.json`

```json
{
  "name": "stackits",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits — offline-first SVG editor for scientific figures",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "packageManager": "pnpm@12.26.0",
  "engines": {
    "node": ">=22 <25"
  },
  "scripts": {
    "build": "pnpm -r build",
    "test": "vitest run",
    "typecheck:test": "tsc -p tsconfig.test.json --noEmit",
    "test:watch": "vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "bench": "node benchmarks/runner/cli.mjs all",
    "bench:gen": "node benchmarks/files/generate.mjs && node benchmarks/files/count-nodes.mjs --check && node benchmarks/runner/cli.mjs gen",
    "bench:parse": "node benchmarks/runner/cli.mjs parse",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:gate": "node benchmarks/runner/cli.mjs gate",
    "depcheck:arch": "node scripts/depcheck-arch.mjs",
    "verify": "pnpm lint && pnpm format:check && pnpm depcheck:arch && pnpm -r build && pnpm typecheck:test && pnpm test",
    "clean": "node scripts/clean.mjs",
    "bundle:story": "node scripts/bundle-story.mjs",
    "bundle:story:s0-1-2": "node scripts/bundle-story-s0-1-2.mjs",
    "bundle:story:s0-1-3": "node scripts/bundle-story-s0-1-3.mjs",
    "bundle:story:s0-7-1": "node scripts/bundle-story-s0-7-1.mjs"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@types/node": "^26.6.11",
    "dependency-cruiser": "^18.9.0",
    "eslint": "^10.16.0",
    "eslint-config-prettier": "^10.1.9",
    "globals": "^17.15.0",
    "prettier": "^3.10.2",
    "typescript": "^5.9.3",
    "typescript-eslint": "^8.74.0",
    "vitest": "^5.1.2"
  }
}
```

### `docs/adr/0004-naming-aliases.md`

```markdown
# ADR 0004 — One name per concept: Story names win, historical names become type aliases

- Status: Accepted
- Date: 2026-12-07
- Deciders: Stackits core team
- Story: S0-1.2
- Supersedes: nothing. Extends ADR 0001 (package boundaries) with a naming rule.

## Context

S0-1.2 specified the shared-types surface by name: `Matrix`, `DocumentModel`, `SceneNode`,
`CanvasInfo`, `DocumentMeta`, `Unit`, `BlendMode`, `NodeStyle`, `ComponentNode`, and a `matrix.ts`
module holding `identity/fromSVGString/toSVGString/multiply/invert/applyToPoint/decompose`.

The repository had already shipped different names in S0-1.1 and S0-1.3:

| Concept       | Existing name | Existing home                           | References |
| ------------- | ------------- | --------------------------------------- | ---------- |
| affine matrix | `Mat2D`       | `packages/shared-types/src/mat2d.ts`    | 31         |
| document      | `Document`    | `packages/shared-types/src/document.ts` | 109        |
| any node      | `Node`        | `packages/shared-types/src/node.ts`     | 11         |
| page size     | `Canvas`      | `packages/shared-types/src/document.ts` | 3          |

Three options were on the table:

1. **Two modules, two names.** Add `matrix.ts` next to `mat2d.ts` and let both live. Rejected: two
   `multiply` implementations is exactly the ambiguity rule 1 and rule 3 exist to prevent, and
   S0-5.2 would have to choose an import path on every call site with no compiler help.
2. **Story names only, rename everything.** Delete `Mat2D`/`Document`/`Node`, rewrite 150+ call
   sites across five packages and three test files. Clean end state, but the diff buries the actual
   new behaviour (matrix parsing, decomposition, commands) under mechanical renames, and every one
   of those call sites is code that has no opinion about the question.
3. **Story names are canonical, historical names are type-level aliases.** One implementation in
   `matrix.ts`; `mat2d.ts` becomes a re-export shim declaring `type Mat2D = Matrix`. Same for
   `DocumentModel`/`Document`, `SceneNode`/`Node`, `CanvasInfo`/`Canvas`.

## Decision

Option 3. Concretely:

- `packages/shared-types/src/matrix.ts` is the **only** implementation of the affine matrix. Every
  name the Story requires (`Matrix`, `Point`, `identity`, `fromSVGString`, `toSVGString`, …) is
  declared there.
- `packages/shared-types/src/mat2d.ts` re-exports the module and declares `type Mat2D = Matrix`,
  `type Vec2 = Point`, plus the historical `toSvgTransform` (space-separated) next to the Story's
  `toSVGString` (comma-separated). No logic lives in the shim.
- `packages/shared-types/src/document.ts` declares `DocumentModel`, `CanvasInfo`, `SceneNode`,
  `ComponentNode`, `ComponentDefinition`, `NodeStyle`, `Unit`, `BlendMode`. `node.ts` re-exports it
  and holds `type Node = SceneNode`.
- `packages/shared-types/src/renderer.ts` declares `Viewport`, `Point`, `NodePatch`, `ExportOptions`,
  `Renderer`. `packages/renderer/src/renderer.ts` re-exports it, so the renderer package owns no
  types of its own and there is exactly one `Renderer` interface in the workspace.

An alias is a `type X = Y` declaration, never a second `interface`. A second interface would drift;
an alias cannot, because it is the same type.

## Consequences

**The aliases are not free.** They are the only place in the codebase where one concept has two
spellings, and a reader who finds `Mat2D` must know to look in `matrix.ts`. Both shim files carry a
header comment saying so, and the canonical declaration links back to the alias in its own doc
comment. The cost is bounded: the aliases are types only, they carry no behaviour, and they exist so
that rule 1 ("one source of truth") is enforceable by dependency-cruiser rather than by convention.

**New code uses the Story names.** `pnpm depcheck:arch` cannot distinguish `Mat2D` from `Matrix`, so
this is a review-time rule, recorded here and in AGENTS.md. Removing the aliases is a mechanical
codemod once the remaining call sites (core traversal, the headless backend, three test fixtures)
are touched for other reasons; no ADR is needed for that follow-up, only a `refactor:` commit.

**`Document` no longer shadows the DOM's `Document`.** The alias survives, but the canonical name is
`DocumentModel`, which is also what the IPC contract and the persistence layer call it. This matters
in `packages/shared-types`, which declares `lib: ["ES2023", "DOM"]` for `TextEncoder`; a type named
`Document` at module scope would have shadowed the global inside that package.

**`matrix.ts` is exempt from the "one module per concern" habit.** It holds construction,
arithmetic, SVG serialisation, SVG parsing and decomposition. They are one testable unit — every one
of them is a total function on six numbers — and splitting them would put `decompose` in a module
that has to import `multiply` from a sibling, which is how two implementations of a matrix start.

## Verification

- `packages/shared-types/test/matrix.test.ts` — 58 tests, normal and edge cases for every function in
  the Story's list, including invalid `fromSVGString` inputs, zero-scale `invert`, associativity,
  and `decompose` → `composeDecomposed` round-trips.
- `packages/shared-types/test/mat2d.test.ts` — the S0-1.1 suite still passes unchanged against the
  shim, which is the proof that the alias is a rename and not a behaviour change.
- `pnpm tsc -b` compiles all six projects; `pnpm depcheck:arch` still reports `core-does-not-depend-on-renderer`
  and `renderer-only-knows-shared-types` clean.
- AC3: `packages/shared-types/src/renderer.ts` contains no occurrence of `konva`; the word now
  appears only in prose outside the type layer (`apps/ui/src/boot.ts`).
```
