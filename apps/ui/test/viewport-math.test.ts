/** Pure viewport arithmetic (S0-UI-1). */
import { describe, expect, it } from "vitest";

import {
  clampPan,
  clampScale,
  fromRendererViewport,
  panBy,
  toRendererViewport,
  zoomAt,
  zoomAtPoint,
} from "@stackits/ui";

describe("viewport math", () => {
  it("keeps the document pixel under the cursor fixed while zooming", () => {
    const before = { x: 20, y: 10, scale: 1 };
    const after = zoomAtPoint(before, 100, 50, 2);
    expect(after.scale).toBe(2);
    // screenToDoc before: (100-20)/1 = 80; after: (100-x)/2 = 80 -> x = -60
    expect(after.x).toBe(-60);
    expect((100 - after.x) / after.scale).toBe((100 - before.x) / before.scale);
  });

  it("clamps zoom at both limits and ignores bad input", () => {
    expect(clampScale(1000)).toBe(32);
    expect(clampScale(0.0001)).toBe(0.05);
    expect(clampScale(Number.NaN)).toBe(1);
    const atLimit = zoomAt({ x: 0, y: 0, scale: 32 }, 10, 10, -120, 1.2);
    expect(atLimit.scale).toBe(32);
    expect(zoomAt({ x: 0, y: 0, scale: 1 }, 10, 10, Number.NaN, 1.2)).toEqual({
      x: 0,
      y: 0,
      scale: 1,
    });
  });

  it("pans by screen deltas and rebounds inside the document", () => {
    expect(panBy({ x: 5, y: 6, scale: 1 }, 10, -4)).toEqual({ x: 15, y: 2, scale: 1 });
    const clamped = clampPan(
      { x: -1000, y: 900, scale: 1 },
      { width: 800, height: 600 },
      { width: 500, height: 400 },
      24,
    );
    expect(clamped.x).toBe(-476);
    expect(clamped.y).toBe(576);
  });

  it("round-trips shell and renderer cameras", () => {
    const shell = { x: -40, y: 25, scale: 2 };
    const renderer = toRendererViewport(shell, { width: 800, height: 600 });
    expect(renderer.origin).toEqual({ x: 20, y: -12.5 });
    expect(renderer.zoom).toBe(2);
    expect(fromRendererViewport(renderer)).toEqual(shell);
  });

  it("uses a 1x1 fallback for an unmeasured canvas", () => {
    const renderer = toRendererViewport({ x: 0, y: 0, scale: 1 }, { width: 0, height: 0 });
    expect(renderer.width).toBe(1);
    expect(renderer.height).toBe(1);
  });
});
