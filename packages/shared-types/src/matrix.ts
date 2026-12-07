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
