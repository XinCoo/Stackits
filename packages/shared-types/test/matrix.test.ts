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
