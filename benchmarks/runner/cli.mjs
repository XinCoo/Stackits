#!/usr/bin/env node
/**
 * Benchmark runner CLI.
 *
 * Usage:
 *   node benchmarks/runner/cli.mjs gen      # write fixtures into benchmarks/derived
 *   node benchmarks/runner/cli.mjs parse    # measure SVG parsing, record parse.json
 *   node benchmarks/runner/cli.mjs parse-model # measure B5 parse + model build, record parse-model.json
 *   node benchmarks/runner/cli.mjs render   # measure draw-call emission, record render.json
 *   node benchmarks/runner/cli.mjs render-live # real Chromium Canvas 2D, record render-bench.json
 *   node benchmarks/runner/cli.mjs render-live:pixi # same page, PixiJS WebGL, separate report
 *   node benchmarks/runner/cli.mjs patch    # measure a single node edit, record patch.json
 *   node benchmarks/runner/cli.mjs project   # measure a .stackits save→load cycle, record project.json
 *   node benchmarks/runner/cli.mjs gate     # evaluate recorded results against budgets
 *   node benchmarks/runner/cli.mjs all      # ... -> render-live -> gate
 *
 * Every subcommand exits non-zero on failure, so `pnpm bench:gate` is usable in CI as-is.
 *
 * The runner intentionally depends on nothing outside Node's standard library: it must run on a
 * fresh clone before `pnpm install`, and it must not drag a licensed benchmark suite into a
 * buyout-priced product (architecture rule 10).
 *
 * @module benchmarks/runner/cli
 */

import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runSuite, writeReport } from "./harness.mjs";
import { DEFAULT_NODE_COUNTS, FILE_NAMES } from "./shared.mjs";
import { runGate } from "./suites/gate.mjs";
import { generateFixtures } from "./suites/gen.mjs";
import { describeParseSuites } from "./suites/parse.mjs";
import { describeParseModelSuites } from "./suites/parse-model.mjs";
import { describePatchBaseline, describePatchSuites } from "./suites/patch.mjs";
import { describeProjectSuites } from "./suites/project.mjs";
import { describeRenderSuites } from "./suites/render.mjs";

import { describeCommandSuites } from "./suites/command.mjs";
const RUNNER_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(RUNNER_DIR, "..", "..");
const DERIVED_DIR = join(REPO_ROOT, "benchmarks", "derived");

/**
 * @param {string} message
 */
function log(message) {
  process.stdout.write(`[bench] ${message}\n`);
}

/**
 * Parses `--nodes=1000,20000` and `--iterations=3` style flags.
 *
 * @param {readonly string[]} argv
 * @returns {{ nodeCounts: readonly number[], iterations: number | undefined, includeKonva: boolean }}
 */
function parseFlags(argv) {
  /** @type {readonly number[]} */
  let nodeCounts = DEFAULT_NODE_COUNTS;
  /** @type {number | undefined} */
  let iterations;
  /** @type {boolean} */
  let includeKonva = false;

  for (const arg of argv) {
    if (arg.startsWith("--nodes=")) {
      const parts = arg.slice("--nodes=".length).split(",");
      const parsed = parts.map((part) => Number.parseInt(part.trim(), 10));
      // Every part must be a positive integer. Filtering bad parts out instead would silently
      // benchmark fewer fixtures than the caller asked for: `pnpm` on Windows collapses
      // `--nodes=1000,20000` into one token, and dropping the remainder turned a two-fixture run
      // into a one-fixture run whose later `parse` failed on a missing file.
      if (parsed.some((value) => !Number.isInteger(value) || value <= 0)) {
        throw new RangeError(`--nodes must list positive integers, received "${arg}"`);
      }
      nodeCounts = parsed;
    } else if (arg.startsWith("--iterations=")) {
      const parsed = Number.parseInt(arg.slice("--iterations=".length), 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new RangeError(`--iterations must be a positive integer, received "${arg}"`);
      }
      iterations = parsed;
    } else if (arg === "--konva") {
      // Boolean flag: bare form enables the Konva control suite in the gate.
      includeKonva = true;
    } else if (arg.startsWith("--konva=")) {
      // `--key=value` form (防错自检 E): only true/false are valid; empty/missing value throws.
      const value = arg.slice("--konva=".length);
      if (value === "true") includeKonva = true;
      else if (value === "false") includeKonva = false;
      else throw new RangeError(`--konva must be true or false, received "${arg}"`);
    } else {
      throw new RangeError(`unknown flag "${arg}"`);
    }
  }

  return { nodeCounts, iterations, includeKonva };
}

/**
 * @param {readonly number[]} nodeCounts
 * @returns {Promise<void>}
 */
async function commandGen(nodeCounts) {
  await mkdir(DERIVED_DIR, { recursive: true });
  const written = await generateFixtures({ derivedDir: DERIVED_DIR, nodeCounts, log });
  await writeReport(
    DERIVED_DIR,
    "gen",
    written.map((entry) => ({
      name: "gen",
      fixture: `fixture-${entry.nodes}.svg`,
      iterations: 1,
      unitCount: entry.nodes,
      unitLabel: "elements",
      latencyMs: { p50: 0, p95: 0, mean: 0, min: 0, max: 0 },
      throughputPerSecond: 0,
      recordedAt: new Date().toISOString(),
    })),
  );
  log(`wrote ${written.length} fixture file(s) and ${FILE_NAMES.gen}`);
}

/**
 * @param {"parse" | "render" | "patch" | "project" | "command"} suiteName
 * @param {{ nodeCounts: readonly number[], iterations: number | undefined }} flags
 * @returns {Promise<void>}
 */
async function commandMeasure(suiteName, flags) {
  const descriptors =
    suiteName === "parse"
      ? await describeParseSuites({
          derivedDir: DERIVED_DIR,
          nodeCounts: flags.nodeCounts,
          iterations: flags.iterations ?? 3,
        })
      : suiteName === "project"
        ? describeProjectSuites({
            derivedDir: DERIVED_DIR,
            nodeCounts: flags.nodeCounts,
            iterations: flags.iterations ?? 3,
          })
        : suiteName === "command"
          ? describeCommandSuites({
              nodeCounts: flags.nodeCounts,
              iterations: flags.iterations ?? 20,
            })
          : suiteName === "render"
            ? describeRenderSuites({
                nodeCounts: flags.nodeCounts,
                iterations: flags.iterations ?? 5,
              })
            : [
                ...describePatchSuites({
                  nodeCounts: flags.nodeCounts,
                  iterations: flags.iterations ?? 20,
                }),
                describePatchBaseline(
                  flags.nodeCounts[flags.nodeCounts.length - 1] ?? 200000,
                  flags.iterations ?? 20,
                ),
              ];

  /** @type {import("./harness.mjs").SuiteResult[]} */
  const results = [];
  for (const descriptor of descriptors) {
    const result = await runSuite(descriptor);
    results.push(result);
    log(
      `${result.name} ${result.fixture}: p50=${result.latencyMs.p50}ms ` +
        `p95=${result.latencyMs.p95}ms throughput=${result.throughputPerSecond}/${result.unitLabel}/s`,
    );
  }

  const target = await writeReport(DERIVED_DIR, suiteName, results);
  log(`recorded ${results.length} result(s) -> ${target}`);
}

/**
 * parse-model needs generated B5 + the native parser + built dist; missing artifacts skip cleanly.
 *
 * @param {{ nodeCounts: readonly number[], iterations: number | undefined }} flags
 * @returns {Promise<void>}
 */
async function commandParseModel(flags) {
  const descriptors = await describeParseModelSuites({ iterations: flags.iterations ?? 3 });
  if (descriptors.length === 0) {
    log("skip parse-model: B5 fixture, native parser or built dist is missing");
    return;
  }

  /** @type {import("./harness.mjs").SuiteResult[]} */
  const results = [];
  for (const descriptor of descriptors) {
    const result = await runSuite(descriptor);
    results.push(result);
    log(
      `${result.name} ${result.fixture}: p50=${result.latencyMs.p50}ms p95=${result.latencyMs.p95}ms ` +
        `throughput=${result.throughputPerSecond}/${result.unitLabel}/s`,
    );
  }
  const target = await writeReport(DERIVED_DIR, "parse-model", results);
  log(`recorded ${results.length} result(s) -> ${target}`);
}

/**
 * Evaluates recorded results and prints one line per check.
 *
 * @returns {Promise<number>} Process exit code.
 */
async function commandGate(includeKonva) {
  const { checks, skippedSuites, unbudgeted, failed, passed } = await runGate({
    derivedDir: DERIVED_DIR,
    includeKonva,
  });

  for (const suite of skippedSuites) {
    log(`skip suite ${suite}: no recorded result (run \`pnpm bench:${suite}\` first)`);
  }
  for (const entry of unbudgeted) {
    log(`skip ${entry}: no budget defined for this fixture size`);
  }
  for (const check of checks) {
    const verdict = check.passed ? "ok  " : "FAIL";
    const suffix = check.note === undefined ? "" : ` (${check.note})`;
    log(
      `${verdict} ${check.suite}/${check.fixture} ${check.metric}=${check.actual} ` +
        `budget=${check.budget}${suffix}`,
    );
  }

  if (checks.length === 0) {
    log("gate: no budgeted results recorded yet - nothing to enforce");
    return 0;
  }
  log(`gate: ${passed} passed, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

/**
 * Evaluates only the command suite. Kept separate from `bench:gate` so the known Konva
 * steady-frame miss cannot mask a command regression (S1-1.2 decision D4-A).
 *
 * @returns {Promise<number>} Process exit code.
 */
async function commandGateOnly() {
  const { checks, skippedSuites, unbudgeted, failed, passed } = await runGate({
    derivedDir: DERIVED_DIR,
    suites: ["command"],
  });

  for (const suite of skippedSuites) {
    log(`skip suite ${suite}: no recorded result (run \`pnpm bench:command\` first)`);
  }
  for (const entry of unbudgeted) {
    log(`skip ${entry}: no budget defined for this fixture size`);
  }
  for (const check of checks) {
    const verdict = check.passed ? "ok  " : "FAIL";
    const suffix = check.note === undefined ? "" : ` (${check.note})`;
    log(
      `${verdict} ${check.suite}/${check.fixture} ${check.metric}=${check.actual} ` +
        `budget=${check.budget}${suffix}`,
    );
  }

  if (checks.length === 0) {
    log("command gate: no budgeted results recorded yet - nothing to enforce");
    return 0;
  }
  log(`command gate: ${passed} passed, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

/**
 * Entry point.
 *
 * @param {readonly string[]} argv `process.argv.slice(2)`.
 * @returns {Promise<number>} Process exit code.
 */
export async function main(argv) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  switch (command) {
    case "gen":
      await commandGen(flags.nodeCounts);
      return 0;
    case "parse":
      await commandMeasure("parse", flags);
      return 0;
    case "parse-model":
      await commandParseModel(flags);
      return 0;
    case "render":
      await commandMeasure("render", flags);
      return 0;
    case "patch":
      await commandMeasure("patch", flags);
      return 0;
    case "command":
      await commandMeasure("command", flags);
      return 0;
    case "project":
      await commandMeasure("project", flags);
      return 0;
    case "render-live": {
      // Dynamic import keeps `pnpm bench:gate` runnable on a fresh clone before pnpm install;
      // only this subcommand pulls in Vite/Playwright.
      const { runRenderLive } = await import("./suites/render-live.mjs");
      await runRenderLive({ derivedDir: DERIVED_DIR, log });
      return 0;
    }
    case "render-live:pixi": {
      const { runRenderLive } = await import("./suites/render-live.mjs");
      await runRenderLive({ derivedDir: DERIVED_DIR, log, engine: "pixi" });
      return 0;
    }
    case "gate":
      return commandGate(flags.includeKonva);
    case "command:gate":
      return commandGateOnly();
    case "all": {
      await commandGen(flags.nodeCounts);
      await commandMeasure("parse", flags);
      await commandParseModel(flags);
      await commandMeasure("render", flags);
      await commandMeasure("patch", flags);
      await commandMeasure("project", flags);
      const { runRenderLive } = await import("./suites/render-live.mjs");
      await runRenderLive({ derivedDir: DERIVED_DIR, log });
      // `all` still measures the Konva control suite above, but the gate enforces the default
      // engine set (Pixi); pass --konva explicitly to gate the Konva control too.
      return commandGate(flags.includeKonva);
    }
    case undefined:
      log(
        "usage: node benchmarks/runner/cli.mjs <gen|parse|parse-model|render|patch|command|project|render-live|render-live:pixi|gate|all> [--nodes=...] [--iterations=...]",
      );
      return 1;
    default:
      log(`unknown command "${command}"`);
      return 1;
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(
        `[bench] failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
