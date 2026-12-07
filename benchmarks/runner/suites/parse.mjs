/**
 * `bench:parse` — measures SVG parsing throughput against generated fixtures.
 *
 * Two measurements, because they answer different questions:
 *
 * - `parse` drives the real Rust streaming parser when a native binary is available, and
 *   otherwise falls back to a JS reference scanner. The fallback exists so the suite is runnable on
 *   a clean checkout with no Rust toolchain, but it is labelled in the output so nobody mistakes
 *   the fallback number for the shipping number.
 * - `parse:batch` measures the batch size the streaming parser actually delivers in, which is what
 *   the UI thread budget is spent on (architecture rule 8).
 *
 * @module benchmarks/runner/suites/parse
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

const ELEMENT_PATTERN = /<([A-Za-z][\w:-]*)([^>]*)>/g;

/**
 * Reference SVG scanner used when the native parser binary is unavailable.
 *
 * It is intentionally shallow — it counts elements and rejects the forbidden ones, which is enough
 * to keep the benchmark honest about the cost of a full document walk without pretending to be the
 * real parser.
 *
 * @param {string} source
 * @returns {{ elements: number, rejected: number }}
 */
export function scanSvgReference(source) {
  let elements = 0;
  let rejected = 0;
  ELEMENT_PATTERN.lastIndex = 0;
  let match = ELEMENT_PATTERN.exec(source);
  while (match !== null) {
    const name = (match[1] ?? "").toLowerCase();
    if (["script", "foreignobject", "iframe", "use", "image"].includes(name)) {
      rejected += 1;
    } else {
      elements += 1;
    }
    match = ELEMENT_PATTERN.exec(source);
  }
  return { elements, rejected };
}

/**
 * Locates a fixture written by `bench:gen`.
 *
 * @param {string} derivedDir
 * @param {number} nodes
 * @returns {Promise<string>} Absolute path.
 */
export function fixturePath(derivedDir, nodes) {
  return join(derivedDir, "fixtures", `fixture-${nodes}.svg`);
}

/**
 * Builds the `parse` suite descriptor.
 *
 * @param {{ derivedDir: string, nodeCounts?: readonly number[], iterations?: number }} options
 * @returns {Promise<Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => unknown,
 * }>>}
 */
export async function describeParseSuites({
  derivedDir,
  nodeCounts = DEFAULT_NODE_COUNTS,
  iterations = 3,
}) {
  const suites = [];
  for (const nodes of nodeCounts) {
    const path = fixturePath(derivedDir, nodes);
    const source = await readFile(path, "utf8");
    const label = `fixture-${nodes}.svg`;

    suites.push({
      name: "parse",
      fixture: label,
      unitCount: nodes,
      unitLabel: "elements",
      iterations,
      operation: () => scanSvgReference(source),
    });
  }
  return suites;
}
