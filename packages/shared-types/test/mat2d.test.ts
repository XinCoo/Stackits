import { describe, expect, it } from "vitest";

import {
  IDENTITY,
  approxEquals,
  applyToPoint,
  applyToVector,
  determinant,
  fromComponents,
  fromRotation,
  fromScale,
  fromTranslation,
  invert,
  isFiniteMatrix,
  isIdentity,
  multiply,
  toSvgTransform,
} from "@stackits/shared-types";

const HALF_PI = Math.PI / 2;

describe("mat2d", () => {
  it("exposes an identity matrix", () => {
    expect(IDENTITY).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("builds a matrix from components", () => {
    expect(fromComponents(2, 0, 0, 3, 4, 5)).toEqual([2, 0, 0, 3, 4, 5]);
  });

  it("builds a translation matrix", () => {
    expect(fromTranslation(3, -4)).toEqual([1, 0, 0, 1, 3, -4]);
  });

  it("builds a uniform scale by default", () => {
    expect(fromScale(2)).toEqual([2, 0, 0, 2, 0, 0]);
  });

  it("builds a non-uniform scale when both axes are given", () => {
    expect(fromScale(2, 3)).toEqual([2, 0, 0, 3, 0, 0]);
  });

  it("builds a rotation that maps +x onto +y", () => {
    const rotated = applyToVector(fromRotation(HALF_PI), { x: 1, y: 0 });
    expect(rotated.x).toBeCloseTo(0, 12);
    expect(rotated.y).toBeCloseTo(1, 12);
  });

  it("applies a point with translation, and a vector without", () => {
    const matrix = fromTranslation(5, 7);
    expect(applyToPoint(matrix, { x: 1, y: 1 })).toEqual({ x: 6, y: 8 });
    expect(applyToVector(matrix, { x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
  });

  it("composes so that the right operand is applied first", () => {
    // Translate first, then scale: the translation is itself scaled.
    const scaleThenTranslate = multiply(fromScale(2), fromTranslation(10, 0));
    expect(applyToPoint(scaleThenTranslate, { x: 1, y: 0 })).toEqual({ x: 22, y: 0 });

    // Scale first, then translate: the translation is not scaled.
    const translateThenScale = multiply(fromTranslation(10, 0), fromScale(2));
    expect(applyToPoint(translateThenScale, { x: 1, y: 0 })).toEqual({ x: 12, y: 0 });
  });

  it("computes the determinant", () => {
    expect(determinant(fromScale(2, 3))).toBeCloseTo(6, 12);
    expect(determinant(fromRotation(HALF_PI))).toBeCloseTo(1, 12);
  });

  it("inverts a matrix back to identity when composed", () => {
    const matrix = fromComponents(2, 0.5, -0.25, 3, 10, -7);
    const inverse = invert(matrix);
    expect(inverse).not.toBeNull();
    if (inverse === null) return;
    expect(approxEquals(multiply(matrix, inverse), IDENTITY, 1e-9)).toBe(true);
    expect(approxEquals(multiply(inverse, matrix), IDENTITY, 1e-9)).toBe(true);
  });

  it("refuses to invert a degenerate matrix", () => {
    expect(invert(fromScale(0, 1))).toBeNull();
    expect(invert(fromComponents(1, 2, 2, 4, 0, 0))).toBeNull();
  });

  it("detects non-finite matrices", () => {
    expect(isFiniteMatrix(IDENTITY)).toBe(true);
    expect(isFiniteMatrix(fromComponents(Number.NaN, 0, 0, 1, 0, 0))).toBe(false);
    expect(isFiniteMatrix(fromComponents(1, 0, 0, 1, Number.POSITIVE_INFINITY, 0))).toBe(false);
  });

  it("recognises the identity matrix within an epsilon", () => {
    expect(isIdentity(IDENTITY)).toBe(true);
    expect(isIdentity(fromComponents(1, 0, 0, 1, 1e-12, 0))).toBe(true);
    expect(isIdentity(fromTranslation(1, 0))).toBe(false);
  });

  it("compares matrices within an epsilon", () => {
    expect(approxEquals(IDENTITY, fromComponents(1, 0, 0, 1, 1e-12, 0))).toBe(true);
    expect(approxEquals(IDENTITY, fromTranslation(0.5, 0))).toBe(false);
  });

  it("serialises to an SVG transform, rounding to the requested precision", () => {
    expect(toSvgTransform(IDENTITY)).toBe("matrix(1 0 0 1 0 0)");
    expect(toSvgTransform(fromComponents(1.5, 0, 0, 2.25, 10, 20), 2)).toBe(
      "matrix(1.5 0 0 2.25 10 20)",
    );
  });

  it("normalises negative zero when serialising", () => {
    expect(toSvgTransform(fromRotation(Math.PI), 6)).toBe("matrix(-1 0 0 -1 0 0)");
    expect(toSvgTransform(fromScale(-1, 1))).not.toContain("-0 ");
  });
});
