/**
 * Minimal benchmark harness: repeats a measured operation, keeps the raw samples, and reports
 * percentile latency plus throughput.
 *
 * Deliberately not a benchmarking framework: the gates that consume these numbers (bench:gate)
 * need a stable, boring JSON shape, and a dependency-free harness is one less thing to audit for
 * licence compliance (architecture rule 10).
 *
 * @module benchmarks/runner/harness
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";

import { FILE_NAMES, now, roundMs } from "./shared.mjs";

/**
 * @typedef {{ p50: number, p95: number, mean: number, min: number, max: number }} LatencyStats
 * @typedef {{
 *   name: string,
 *   fixture: string,
 *   iterations: number,
 *   unitCount: number,
 *   unitLabel: string,
 *   latencyMs: LatencyStats,
 *   throughputPerSecond: number,
 *   recordedAt: string,
 * }} SuiteResult
 * @typedef {{
 *   name: string,
 *   recordedAt: string,
 *   results: SuiteResult[],
 * }} SuiteReport
 */

/**
 * Computes order statistics from raw millisecond samples.
 *
 * @param {readonly number[]} samples
 * @returns {LatencyStats}
 */
export function summarize(samples) {
  if (samples.length === 0) {
    return { p50: 0, p95: 0, mean: 0, min: 0, max: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  /**
   * @param {number} fraction
   * @returns {number}
   */
  const at = (fraction) => {
    const index = Math.min(
      sorted.length - 1,
      Math.max(0, Math.round(fraction * (sorted.length - 1))),
    );
    return sorted[index] ?? 0;
  };
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    p50: roundMs(at(0.5)),
    p95: roundMs(at(0.95)),
    mean: roundMs(total / sorted.length),
    min: roundMs(sorted[0] ?? 0),
    max: roundMs(sorted[sorted.length - 1] ?? 0),
  };
}

/**
 * Runs `operation` `iterations` times and measures each call in isolation.
 *
 * One warm-up pass runs first and is discarded: the first call pays for JIT compilation and
 * module-level caches, and including it makes small iteration counts wildly noisy.
 *
 * @template T
 * @param {{
 *   name: string,
 *   fixture: string,
 *   unitCount: number,
 *   unitLabel: string,
 *   iterations: number,
 *   operation: () => T | Promise<T>,
 * }} spec
 * @returns {Promise<SuiteResult>}
 */
export async function runSuite(spec) {
  const { name, fixture, unitCount, unitLabel, iterations, operation } = spec;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError(`iterations must be a positive integer, received ${iterations}`);
  }

  await operation();

  /** @type {number[]} */
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const started = performance.now();
    await operation();
    samples.push(performance.now() - started);
  }

  const totalMs = samples.reduce((sum, value) => sum + value, 0);
  const seconds = totalMs / 1000;
  const throughputPerSecond = seconds > 0 ? Math.round((unitCount * samples.length) / seconds) : 0;

  return {
    name,
    fixture,
    iterations,
    unitCount,
    unitLabel,
    latencyMs: summarize(samples),
    throughputPerSecond,
    recordedAt: now(),
  };
}

/**
 * Resolves the on-disk file for a suite name.
 *
 * @param {string} derivedDir
 * @param {string} name
 * @returns {string}
 */
function reportPath(derivedDir, name) {
  const fileName = FILE_NAMES[name] ?? `${name}.json`;
  return join(derivedDir, fileName);
}

/**
 * Writes every result of one suite to its single derived JSON file.
 *
 * One file per suite (holding an array) rather than one file per fixture: the gate can then tell
 * "suite never ran" (file missing) apart from "suite ran on fewer fixtures" (array shorter than
 * expected), which is the distinction that catches a silently narrowed benchmark.
 *
 * @param {string} derivedDir
 * @param {string} name
 * @param {readonly SuiteResult[]} results
 * @returns {Promise<string>} The written path.
 */
export async function writeReport(derivedDir, name, results) {
  const target = reportPath(derivedDir, name);
  await mkdir(dirname(target), { recursive: true });
  /** @type {SuiteReport} */
  const report = { name, recordedAt: now(), results: [...results] };
  await writeFile(target, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return target;
}

/**
 * Reads a previously recorded suite report.
 *
 * @param {string} derivedDir
 * @param {string} name Suite name, e.g. `"parse"`.
 * @returns {Promise<SuiteReport | null>} Null when the suite has not been recorded yet.
 */
export async function readReport(derivedDir, name) {
  try {
    const raw = await readFile(reportPath(derivedDir, name), "utf8");
    const parsed = /** @type {unknown} */ (JSON.parse(raw));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("results" in parsed) ||
      !Array.isArray(/** @type {Record<string, unknown>} */ (parsed).results)
    ) {
      throw new Error(`derived file for suite "${name}" does not look like a suite report`);
    }
    return /** @type {SuiteReport} */ (parsed);
  } catch (error) {
    if (error instanceof Error && /** @type {{ code?: string }} */ (error).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
