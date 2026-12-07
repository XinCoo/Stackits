#!/usr/bin/env node
/**
 * `pnpm depcheck:arch` — enforce the Stackits package layering.
 *
 * Rules live in `.dependency-cruiser.cjs` (see the comments there for the intent behind each one).
 * This wrapper adds three things the bare `depcruise` CLI does not:
 *
 *  1. A readable pass/fail banner with a per-rule violation count, so a red build says *which*
 *     boundary was crossed without digging through reporter output.
 *  2. An explicit check that every workspace package was actually seen by the analyser. A rule
 *     that silently matches nothing is worse than no rule: it looks like enforcement while
 *     enforcing nothing.
 *  3. A non-zero exit code on any `error`-severity rule, plus a warning-only path for advisory
 *     rules.
 *
 * Usage: node scripts/depcheck-arch.mjs [--verbose] [path...]
 *
 * @module scripts/depcheck-arch
 */

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { cruise, format } from "dependency-cruiser";

const require = createRequire(import.meta.url);
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Directories that must exist and be analysable for the layering rules to mean anything. */
const EXPECTED_WORKSPACE_PACKAGES = [
  "packages/shared-types",
  "packages/core",
  "packages/renderer",
  "packages/services",
  "apps/ui",
  "apps/desktop",
];

/**
 * Reads the rule set from `.dependency-cruiser.cjs`.
 *
 * @returns {{ cruiseOptions: Record<string, unknown>, forbidden: object[], allowed: object[] }}
 */
function loadRuleSet() {
  const configPath = join(REPO_ROOT, ".dependency-cruiser.cjs");
  const config = require(configPath);
  return {
    cruiseOptions: config.options ?? {},
    forbidden: config.forbidden ?? [],
    allowed: config.allowed ?? [],
  };
}

/**
 * @param {string[]} args Raw CLI arguments.
 * @returns {{ verbose: boolean, paths: string[] }}
 */
function parseArgs(args) {
  const parsed = { verbose: false, paths: [] };
  for (const arg of args) {
    if (arg === "--verbose" || arg === "-v") {
      parsed.verbose = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    parsed.paths.push(arg);
  }
  return parsed;
}

/**
 * Confirms every workspace package contributed at least one module to the cruise result.
 *
 * @param {{ source: string }[]} modules Modules from the cruise result.
 * @returns {string[]} Package directories that produced no modules (empty when all were seen).
 */
function findUnanalysedPackages(modules) {
  const seen = modules.map((module) => module.source.replaceAll("\\", "/"));
  return EXPECTED_WORKSPACE_PACKAGES.filter(
    (packagePath) => !seen.some((source) => source.startsWith(`${packagePath}/`)),
  );
}

/**
 * @param {{ rule: { name: string, severity: string } }[]} violations
 * @returns {Map<string, { count: number, severity: string }>} Violation counts keyed by rule name.
 */
function groupByRule(violations) {
  const grouped = new Map();
  for (const violation of violations) {
    const existing = grouped.get(violation.rule.name);
    if (existing) {
      existing.count += 1;
      continue;
    }
    grouped.set(violation.rule.name, { count: 1, severity: violation.rule.severity });
  }
  return grouped;
}

async function main() {
  const { verbose, paths } = parseArgs(process.argv.slice(2));
  const { cruiseOptions, forbidden, allowed } = loadRuleSet();
  const targets = paths.length > 0 ? paths : ["packages", "apps"];

  // `outputType: "json"` keeps the result machine-readable: dependency-cruiser 18 returns the
  // report as a JSON *string* on `output`, not as an object. Parsing here lets this script count
  // violations per rule and decide the exit code itself, while `format()` still renders the
  // human-readable report when something fails.
  const { output } = await cruise(
    targets,
    {
      ...cruiseOptions,
      baseDir: REPO_ROOT,
      ruleSet: { forbidden, allowed },
      outputType: "json",
      validate: true,
    },
    {},
    {},
  );

  const cruiseResult = JSON.parse(output);
  const modules = cruiseResult.modules;

  const unanalysed = findUnanalysedPackages(modules);
  if (unanalysed.length > 0) {
    console.error(
      [
        "",
        "dependency-cruiser did not analyse these workspace packages:",
        ...unanalysed.map((packagePath) => `  - ${packagePath}`),
        "",
        "The architecture rules could not be evaluated against them, so a green result would be",
        "meaningless. Check that the directory has source files and is not excluded by the config.",
        "",
      ].join("\n"),
    );
    process.exit(1);
  }

  const violations = cruiseResult.summary.violations ?? [];
  const errors = violations.filter((violation) => violation.rule.severity === "error");
  const warnings = violations.filter((violation) => violation.rule.severity === "warn");

  if (verbose || violations.length > 0) {
    const rendered = await format(cruiseResult, { outputType: "err" });
    process.stdout.write(`${String(rendered.output).trimEnd()}\n`);
  }

  console.log("");
  console.log(`Architecture check: ${modules.length} modules cruised in ${targets.join(", ")}`);

  const grouped = groupByRule(violations);
  if (grouped.size === 0) {
    console.log(`  no rule violations across ${forbidden.length} rules`);
  } else {
    for (const [name, info] of [...grouped].sort((left, right) =>
      left[0].localeCompare(right[0]),
    )) {
      const marker = info.severity === "error" ? "FAIL" : "warn";
      console.log(`  ${marker} ${name} (${info.count})`);
    }
  }

  if (errors.length > 0) {
    console.error(`\nArchitecture check FAILED with ${errors.length} error(s).`);
    process.exit(1);
  }
  if (warnings.length > 0) {
    console.log(`\nArchitecture check passed with ${warnings.length} warning(s).`);
    return;
  }
  console.log("\nArchitecture check passed.");
}

await main();
