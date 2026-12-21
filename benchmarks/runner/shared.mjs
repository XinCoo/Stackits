/**
 * Shared constants and tiny helpers for the benchmark runner.
 *
 * Kept separate from `harness.mjs` so that suites can import the file-name map without pulling in
 * the measurement code (and so a suite never has to restate a file name that the gate also owns).
 *
 * @module benchmarks/runner/shared
 */

/**
 * Canonical derived-artifact file names, keyed by suite name.
 *
 * `bench:gate` reads exactly these files; renaming one here renames it everywhere.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const FILE_NAMES = Object.freeze({
  gen: "gen.json",
  parse: "parse.json",
  "parse-model": "parse-model.json",
  render: "render.json",
  patch: "patch-bench.json",
  command: "command-bench.json",
  "render-live": "render-bench.json",
  "render-live-pixi": "render-bench-pixi.json",
  gate: "gate.json",
});

/** Suite names the runner knows how to execute. */
export const SUITE_NAMES = Object.freeze(
  /** @type {const} */ (["gen", "parse", "render", "patch", "command", "gate"]),
);

/**
 * Rounds a millisecond value to one third of a decimal place worth of noise (3 decimals).
 *
 * @param {number} value
 * @returns {number}
 */
export function roundMs(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * 1000) / 1000;
}

/**
 * Current timestamp as an ISO-8601 string.
 *
 * @returns {string}
 */
export function now() {
  return new Date().toISOString();
}

/**
 * Default fixture node counts, largest last so a partial run still exercises the big file.
 *
 * The 200 000 entry is the product ceiling from the story brief: if it regresses, the gate should
 * fail on the most representative input rather than on a toy one.
 *
 * @type {readonly number[]}
 */
export const DEFAULT_NODE_COUNTS = Object.freeze([1000, 20000, 200000]);
