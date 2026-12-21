/** @module benchmarks/runner/suites/render-live.test */
import { describe, expect, it } from "vitest";

import { buildReport, percentile, summarizeFrames } from "./render-live.mjs";

describe("render-live pure stats", () => {
  it("returns 0 for an empty sample set", () => {
    expect(percentile([], 0.95)).toBe(0);
    expect(summarizeFrames([])).toEqual({ p50: 0, p95: 0, mean: 0, min: 0, max: 0 });
  });

  it("rejects an out-of-range percentile instead of silently clamping", () => {
    expect(() => percentile([1, 2, 3], 1.5)).toThrow(RangeError);
    expect(() => percentile([1, 2, 3], -0.1)).toThrow(RangeError);
  });

  it("uses nearest-rank so the p95 of 20 samples picks the 19th ordered value", () => {
    const samples = Array.from({ length: 20 }, (_, index) => index + 1);
    // Math.round(0.95 * 19) = 18 -> sorted[18] = 19.
    expect(percentile(samples, 0.95)).toBe(19);
  });

  it("summarises frames with the shared harness", () => {
    expect(summarizeFrames([10, 20, 30])).toEqual({
      p50: 20,
      p95: 30,
      mean: 20,
      min: 10,
      max: 30,
    });
  });

  it("emits four distinct fixtures with the expected unit labels", () => {
    const results = buildReport({
      firstFrameMs: [100],
      frameMs: [20, 20],
      patchMs: [1],
      peakBytes: 123456,
      nodeCount: 200000,
      recordedAt: "2026-12-20T00:00:00.000Z",
    });
    expect(results).toHaveLength(4);
    expect(results.map((row) => row.fixture)).toEqual([
      "fixture-200000-first-frame",
      "fixture-200000-steady-frame",
      "fixture-200000-patch",
      "fixture-200000-peak-memory",
    ]);
    expect(results.map((row) => row.unitLabel)).toEqual([
      "ms/first-frame",
      "ms/frame",
      "ms/patch",
      "bytes/peak-heap",
    ]);
    expect(results.every((row) => row.name === "render-live")).toBe(true);
    expect(results.every((row) => row.unitCount === 200000)).toBe(true);
  });

  it("stores the heap peak in a named field, not in latencyMs", () => {
    const [, , , memory] = buildReport({ peakBytes: 987654321 });
    expect(memory.peakMemoryBytes).toBe(987654321);
    expect(memory.latencyMs).toEqual({ p50: 0, p95: 0, mean: 0, min: 0, max: 0 });
  });

  it("names Pixi fixtures and the Pixi suite so both engines are compared with one budget", () => {
    const results = buildReport({
      firstFrameMs: [100],
      frameMs: [20, 20],
      patchMs: [1],
      peakBytes: 123456,
      nodeCount: 200000,
      engine: "pixi",
    });
    expect(results.map((row) => row.fixture)).toEqual([
      "fixture-200000-pixi-first-frame",
      "fixture-200000-pixi-steady-frame",
      "fixture-200000-pixi-patch",
      "fixture-200000-pixi-peak-memory",
    ]);
    expect(results.every((row) => row.name === "render-live-pixi")).toBe(true);
  });

  it("survives a JSON round-trip (gate reads the written file)", () => {
    const results = buildReport({
      firstFrameMs: [123.4567],
      frameMs: [16, 33],
      patchMs: [2, 3],
      peakBytes: 500000000,
    });
    const parsed = JSON.parse(JSON.stringify({ name: "render-live", results }));
    expect(parsed.results[0].latencyMs.p95).toBe(123.457);
    expect(parsed.results[3].peakMemoryBytes).toBe(500000000);
  });
});
