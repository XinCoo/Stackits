/**
 * `bench:gate` — turns recorded benchmark results into pass/fail.
 *
 * The gate is deliberately separate from the suites: a suite records what happened, the gate
 * decides whether that is acceptable. Keeping them apart means a slow machine can re-record
 * (`pnpm bench:gen`) without silently loosening the budget for everyone.
 *
 * Budgets are p95 latency per fixture size rather than absolute totals, because the product
 * promise is interactive responsiveness ("200 000 nodes must stay editable"), not aggregate
 * throughput.
 *
 * @module benchmarks/runner/suites/gate
 */

import { readReport } from "../harness.mjs";

/**
 * @typedef {{ p50: number, p95: number, mean: number, min: number, max: number }} LatencyStats
 * @typedef {{
 *   name: string, fixture: string, iterations: number, unitCount: number, unitLabel: string,
 *   latencyMs: LatencyStats, throughputPerSecond: number, recordedAt: string,
 *   peakMemoryBytes?: number,
 * }} SuiteResult
 * @typedef {{ suite: string, fixture: string, metric: string, actual: number, budget: number, passed: boolean, note?: string }} GateCheck
 */

/**
 * Budget table: `suite -> fixture -> metric -> ceiling`.
 *
 * Numbers are ceilings with headroom for CI noise; they are not targets. A regression that pushes
 * past them is a real signal, and a pass does not mean the code is fast — only that it has not
 * become decisively slower.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>}
 */
export const BUDGETS = Object.freeze({
  parse: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 25 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 250 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 2500 }),
  }),
  // AC2 proxy: Rust parse + TS model build for the real 50 MB / 200 000-node B5 fixture.
  "parse-model": Object.freeze({
    "B5-extreme-50mb.svg": Object.freeze({ "latencyMs.p95": 5000 }),
  }),
  render: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 10 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 120 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 1200 }),
  }),
  // A single node edit must stay inside one 60 fps frame (~16 ms) and comfortably under the
  // story's 5 ms gate, even at the 200 000-node ceiling. The bucket table writes O(1) buckets
  // regardless of document size, so the same tight budget applies to every fixture.
  patch: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 5 }),
  }),
  // S1-1.2: each core editing command (set-node-props / add-node / remove-node / move-node)
  // must complete an apply+revert cycle inside the 5 ms single-edit gate at every fixture size.
  // Kept in the same budget table but evaluated by a dedicated `command:gate` subcommand so the
  // known Konva steady-frame miss in `bench:gate` cannot mask a command regression.
  command: Object.freeze({
    "fixture-1000-set-node-props.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-1000-add-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-1000-remove-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-1000-move-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-20000-set-node-props.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-20000-add-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-20000-remove-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-20000-move-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000-set-node-props.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000-add-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000-remove-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000-move-node.svg": Object.freeze({ "latencyMs.p95": 5 }),
  }),
  // AC2: one full .stackits save+load cycle at the 200 000-node / 50 MB ceiling must stay ≤ 5 s.
  // Smaller fixtures share the ceiling: the promise is about the large-file case, not micro speed.
  project: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
  }),
  // S0-7.2 real-Chromium render gate (Konva, the pre-S1-1.3 default engine). Four distinct fixtures
  // carry four distinct metrics so the gate's dot-path reader stays unchanged. 1 GiB is the story's
  // AC4 ceiling (1 GiB, not 1 MB). Kept in the budget table as the Konva control and measured by
  // `bench:render-live` / `bench:all`, but NOT part of the default gate since S1-1.3 switched the
  // default engine to Pixi — a switch of default engine, not a retirement of the data.
  // Pass `includeKonva: true` (CLI `--konva`) to enforce these ceilings again.
  "render-live": Object.freeze({
    "fixture-200000-first-frame": Object.freeze({ "latencyMs.p95": 1000 }),
    "fixture-200000-steady-frame": Object.freeze({ "latencyMs.p95": 33 }),
    "fixture-200000-patch": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000-peak-memory": Object.freeze({ peakMemoryBytes: 1024 * 1024 * 1024 }),
  }),
  // S1-1.1: identical ceilings for the Pixi spike so the comparison is apples-to-apples with the
  // optimised Konva baseline above. A miss here is the signal to try the LeaferJS control.
  "render-live-pixi": Object.freeze({
    "fixture-200000-pixi-first-frame": Object.freeze({ "latencyMs.p95": 1000 }),
    "fixture-200000-pixi-steady-frame": Object.freeze({ "latencyMs.p95": 33 }),
    "fixture-200000-pixi-patch": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000-pixi-peak-memory": Object.freeze({ peakMemoryBytes: 1024 * 1024 * 1024 }),
  }),
});

/**
 * Reads a dot-path metric such as `latencyMs.p95` from a suite result.
 *
 * @param {SuiteResult} result
 * @param {string} metric
 * @returns {number | null} Null when the metric does not exist (treated as a configuration error).
 */
export function readMetric(result, metric) {
  const parts = metric.split(".");
  /** @type {unknown} */
  let cursor = result;
  for (const part of parts) {
    if (typeof cursor !== "object" || cursor === null || !(part in cursor)) {
      return null;
    }
    cursor = /** @type {Record<string, unknown>} */ (cursor)[part];
  }
  return typeof cursor === "number" ? cursor : null;
}

/**
 * Evaluates one recorded suite result against the budget table.
 *
 * Returns `null` when there is no budget for this suite/fixture pair. That is a skip, not a
 * failure: fixtures are selectable (`--nodes=...`), so running the benchmark on an ad-hoc size is
 * legitimate and must not red the gate. It is *not* silent - the caller reports each skip.
 *
 * A suite that *has* a budget table but whose metric is missing from the recorded file is a genuine
 * failure: it means the result file was hand-edited or truncated.
 *
 * @param {SuiteResult} result
 * @returns {GateCheck[] | null} Null when this suite/fixture pair is unbudgeted.
 */
export function evaluateResult(result) {
  const fixtureBudgets = BUDGETS[result.name]?.[result.fixture];
  if (fixtureBudgets === undefined) {
    return null;
  }
  /** @type {GateCheck[]} */
  const checks = [];
  for (const [metric, budget] of Object.entries(fixtureBudgets)) {
    const actual = readMetric(result, metric);
    if (actual === null) {
      checks.push({
        suite: result.name,
        fixture: result.fixture,
        metric,
        actual: 0,
        budget,
        passed: false,
        note: `metric "${metric}" is missing from the recorded result`,
      });
      continue;
    }
    checks.push({
      suite: result.name,
      fixture: result.fixture,
      metric,
      actual,
      budget,
      passed: actual <= budget,
    });
  }
  return checks;
}

/**
 * Evaluates every recorded suite in `derivedDir`.
 *
 * Two kinds of absence are reported separately, and neither is a failure:
 *
 * - the suite never ran (whole file missing) -> `skippedSuites`
 * - the suite ran but this fixture has no budget -> `unbudgeted`, since `--nodes=` makes ad-hoc
 *   sizes a normal thing to measure
 *
 * A gate that reds on "nothing measured yet" trains people to ignore it, which is worse than a
 * gate that says exactly what it did not check.
 *
 * @param {{ derivedDir: string, suites?: readonly string[], includeKonva?: boolean }} options
 * @returns {Promise<{
 *   checks: GateCheck[],
 *   skippedSuites: string[],
 *   unbudgeted: string[],
 *   failed: number,
 *   passed: number,
 * }>}
 */
export async function runGate({ derivedDir, suites, includeKonva = false }) {
  /** @type {GateCheck[]} */
  const checks = [];
  /** @type {string[]} */
  const skippedSuites = [];
  /** @type {string[]} */
  const unbudgeted = [];

  // S1-1.3: Konva is no longer the default engine; `render-live` is excluded from the default
  // gate (the known 93.5 ms steady-frame miss is a documented M0 gap, not a new regression).
  // A caller-supplied `suites` list is authoritative; includeKonva only augments the default set.
  const effectiveSuites = suites ?? [
    "parse",
    "parse-model",
    "render",
    "patch",
    "project",
    ...(includeKonva ? ["render-live"] : []),
    "render-live-pixi",
  ];

  for (const suite of effectiveSuites) {
    const report = await readReport(derivedDir, suite);
    if (report === null || report.results.length === 0) {
      skippedSuites.push(suite);
      continue;
    }
    for (const result of report.results) {
      const evaluated = evaluateResult(result);
      if (evaluated === null) {
        unbudgeted.push(`${result.name}/${result.fixture}`);
        continue;
      }
      checks.push(...evaluated);
    }
  }

  const failed = checks.filter((check) => !check.passed).length;
  return { checks, skippedSuites, unbudgeted, failed, passed: checks.length - failed };
}
