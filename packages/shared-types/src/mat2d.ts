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
