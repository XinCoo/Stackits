/** @module benchmarks/runner/suites/gate.test */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { evaluateResult, readMetric, runGate } from "./gate.mjs";
import { buildReport } from "./render-live.mjs";
import { writeReport } from "../harness.mjs";

const WITHIN_BUDGET = {
  firstFrameMs: [700, 750, 720, 760, 740],
  frameMs: Array.from({ length: 30 }, () => 20),
  patchMs: Array.from({ length: 20 }, () => 2),
  peakBytes: 500 * 1024 * 1024,
};

describe("gate over-budget interception", () => {
  it("passes a realistic within-budget report", () => {
    for (const result of buildReport(WITHIN_BUDGET)) {
      const checks = evaluateResult(result);
      expect(checks).not.toBeNull();
      expect(checks.every((check) => check.passed)).toBe(true);
    }
  });

  it("fails a first frame slower than 1000 ms", () => {
    const [firstFrame] = buildReport({ ...WITHIN_BUDGET, firstFrameMs: [1500] });
    const checks = evaluateResult(firstFrame);
    expect(checks?.some((check) => !check.passed && check.metric === "latencyMs.p95")).toBe(true);
  });

  it("fails a steady frame slower than 33 ms", () => {
    const [, steadyFrame] = buildReport({
      ...WITHIN_BUDGET,
      frameMs: Array.from({ length: 30 }, () => 50),
    });
    const checks = evaluateResult(steadyFrame);
    expect(checks?.some((check) => !check.passed && check.metric === "latencyMs.p95")).toBe(true);
  });

  it("fails a patch slower than 5 ms", () => {
    const [, , patch] = buildReport({ ...WITHIN_BUDGET, patchMs: [12] });
    const checks = evaluateResult(patch);
    expect(checks?.some((check) => !check.passed && check.metric === "latencyMs.p95")).toBe(true);
  });

  it("fails a heap peak above 1 GiB via a named metric path", () => {
    const [, , , memory] = buildReport({ ...WITHIN_BUDGET, peakBytes: 2 * 1024 * 1024 * 1024 });
    const checks = evaluateResult(memory);
    expect(checks).toEqual([
      expect.objectContaining({
        metric: "peakMemoryBytes",
        budget: 1024 * 1024 * 1024,
        passed: false,
      }),
    ]);
  });

  it("reads an arbitrary dot path from a suite result", () => {
    const [, , , memory] = buildReport({ peakBytes: 42 });
    expect(readMetric(memory, "peakMemoryBytes")).toBe(42);
    expect(readMetric(memory, "latencyMs.p95")).toBe(0);
    expect(readMetric(memory, "does.not.exist")).toBeNull();
  });

  it("runGate reports the failing count when reading a written report", async () => {
    const derivedDir = await mkdtemp(join(tmpdir(), "stackits-render-gate-"));
    try {
      await writeReport(
        derivedDir,
        "render-live",
        buildReport({ ...WITHIN_BUDGET, firstFrameMs: [2000] }),
      );
      const summary = await runGate({ derivedDir, suites: ["render-live"] });
      expect(summary.failed).toBe(1);
      expect(summary.passed).toBe(3);
      expect(summary.checks.find((check) => !check.passed)?.fixture).toBe(
        "fixture-200000-first-frame",
      );
    } finally {
      await rm(derivedDir, { recursive: true, force: true });
    }
  });

  it("applies the same budgets to the Pixi spike suite", async () => {
    const derivedDir = await mkdtemp(join(tmpdir(), "stackits-pixi-gate-"));
    try {
      await writeReport(
        derivedDir,
        "render-live-pixi",
        buildReport({ ...WITHIN_BUDGET, engine: "pixi" }),
      );
      const summary = await runGate({ derivedDir, suites: ["render-live-pixi"] });
      expect(summary.failed).toBe(0);
      expect(summary.passed).toBe(4);
      expect(summary.checks[0]?.fixture).toBe("fixture-200000-pixi-first-frame");
    } finally {
      await rm(derivedDir, { recursive: true, force: true });
    }
  });

  it("excludes Konva from the default gate and includes it only on request", async () => {
    const derivedDir = await mkdtemp(join(tmpdir(), "stackits-engine-gate-"));
    try {
      // A Konva report that would FAIL its budget: the default gate must not
      // read it at all, while includeKonva must surface the failure.
      await writeReport(
        derivedDir,
        "render-live",
        buildReport({ ...WITHIN_BUDGET, firstFrameMs: [2000] }),
      );
      await writeReport(
        derivedDir,
        "render-live-pixi",
        buildReport({ ...WITHIN_BUDGET, engine: "pixi" }),
      );

      const defaultSummary = await runGate({ derivedDir });
      expect(defaultSummary.skippedSuites).not.toContain("render-live-pixi");
      expect(defaultSummary.checks.every((check) => check.suite !== "render-live")).toBe(true);
      expect(defaultSummary.failed).toBe(0);

      const withKonva = await runGate({ derivedDir, includeKonva: true });
      expect(withKonva.skippedSuites).not.toContain("render-live");
      expect(withKonva.checks.some((check) => check.suite === "render-live" && !check.passed)).toBe(
        true,
      );
      expect(withKonva.failed).toBe(1);
    } finally {
      await rm(derivedDir, { recursive: true, force: true });
    }
  });
});
