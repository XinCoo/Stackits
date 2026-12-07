/**
 * Affine 2D matrix — the single geometric truth for every node.
 *
 * Layout is a flat 6-tuple in the same memory order as the CSS/SVG `matrix(a, b, c, d, e, f)`
 * function, so it can be handed to Konva, Canvas2D, `DOMMatrix`, or written straight into an SVG
 * `transform` attribute without reshuffling.
 *
 * ```
 * | a c e |
 * | b d f |
 * | 0 0 1 |
 * ```
 *
 * Architectural rule (S0 / ADR-0001): transforms are NEVER stored as nested, per-parent chains.
 * A node carries exactly one matrix, already resolved against its parent chain. This removes the
 * ambiguity that makes nested-transform documents unrepresentable-but-drawable.
 */

/** A resolved 2D affine matrix, flattened. */
export type Mat2D = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

/** A point in the document coordinate space. */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/** Identity transform. */
export const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

/** Build a matrix from explicit components. */
export function fromComponents(
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
): Mat2D {
  return [a, b, c, d, e, f];
}

/** Translation matrix. */
export function fromTranslation(tx: number, ty: number): Mat2D {
  return [1, 0, 0, 1, tx, ty];
}

/** Scale matrix (uniform when `sy` is omitted). */
export function fromScale(sx: number, sy: number = sx): Mat2D {
  return [sx, 0, 0, sy, 0, 0];
}

/** Rotation matrix, `radians` clockwise in screen space (y grows downward). */
export function fromRotation(radians: number): Mat2D {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [cos, sin, -sin, cos, 0, 0];
}

/**
 * Compose two matrices: apply `right` first, then `left`.
 * `multiply(A, B)` is the matrix product `A · B`.
 */
export function multiply(left: Mat2D, right: Mat2D): Mat2D {
  const [a1, b1, c1, d1, e1, f1] = left;
  const [a2, b2, c2, d2, e2, f2] = right;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** Apply the matrix to a point. */
export function applyToPoint(m: Mat2D, point: Vec2): Vec2 {
  const [a, b, c, d, e, f] = m;
  return {
    x: a * point.x + c * point.y + e,
    y: b * point.x + d * point.y + f,
  };
}

/** Apply only the linear part (ignores translation) — use for direction vectors. */
export function applyToVector(m: Mat2D, vector: Vec2): Vec2 {
  const [a, b, c, d] = m;
  return {
    x: a * vector.x + c * vector.y,
    y: b * vector.x + d * vector.y,
  };
}

/** Determinant of the linear part; negative means the transform mirrors. */
export function determinant(m: Mat2D): number {
  const [a, b, c, d] = m;
  return a * d - b * c;
}

/**
 * Inverse matrix, or `null` when the matrix is singular
 * (e.g. a scale of 0 that a user can produce by dragging a handle onto itself).
 */
export function invert(m: Mat2D): Mat2D | null {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (det === 0 || !Number.isFinite(det)) return null;
  const inv = 1 / det;
  return [d * inv, -b * inv, -c * inv, a * inv, (c * f - d * e) * inv, (b * e - a * f) * inv];
}

/** True when every component is finite (guards against NaN leaking into the document). */
export function isFiniteMatrix(m: Mat2D): boolean {
  return m.every((component) => Number.isFinite(component));
}

/** True when the matrix is the identity within `epsilon`. */
export function isIdentity(m: Mat2D, epsilon = 1e-9): boolean {
  for (let i = 0; i < 6; i += 1) {
    const expected = IDENTITY[i];
    const actual = m[i];
    if (expected === undefined || actual === undefined) return false;
    if (Math.abs(actual - expected) > epsilon) return false;
  }
  return true;
}

/** Component-wise approximate equality between two matrices. */
export function approxEquals(left: Mat2D, right: Mat2D, epsilon = 1e-9): boolean {
  for (let i = 0; i < 6; i += 1) {
    const l = left[i];
    const r = right[i];
    if (l === undefined || r === undefined) return false;
    if (Math.abs(l - r) > epsilon) return false;
  }
  return true;
}

/** Serialise for the SVG `transform` attribute. */
export function toSvgTransform(m: Mat2D, precision = 6): string {
  const parts = m.map((component) => trimNumber(component, precision));
  return `matrix(${parts.join(" ")})`;
}

function trimNumber(value: number, precision: number): string {
  const rounded = Number(value.toFixed(precision));
  // `-0` and `0` are equal but serialise differently; normalise to keep diffs stable.
  return Object.is(rounded, -0) ? "0" : String(rounded);
}
