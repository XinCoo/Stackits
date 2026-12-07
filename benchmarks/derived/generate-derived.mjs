#!/usr/bin/env node
/**
 * Converts B1–B5 SVG sources into DocumentModel JSON fixtures (M1 placeholder).
 *
 * Intended pipeline (M1): read `benchmarks/files/manifest.json`, feed each SVG through
 * `@stackits/services` → `parseSvg()` (Rust quick-xml over IPC/Worker, architecture rule 8),
 * then serialize the resulting `Document` (rule 1: the document model is the only truth) to
 * `benchmarks/derived/<id>.document.json`.
 *
 * M0 status: the service conversion does not exist yet. This file exists to fix the interface so
 * the benchmark pipeline can be wired in one edit when M1 lands. It deliberately fails loudly
 * rather than writing fake data that a later benchmark would quietly measure.
 *
 * Planned signature (M1):
 *   import { parseSvg } from "@stackits/services";
 *   parseSvg(svgText: string, options: ParseOptions): Promise<FlatAst>; // see shared-types/contracts
 *
 * Usage:
 *   node benchmarks/derived/generate-derived.mjs           # M0: prints TODO and exits 0
 *
 * @module benchmarks/derived/generate-derived
 */

import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DERIVED_DIR = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(DERIVED_DIR, "..", "files", "manifest.json");

/**
 * M1 integration point: converts one SVG source into a DocumentModel JSON value.
 *
 * @param {string} _svgSource Raw SVG text.
 * @param {object} _options ParseOptions from @stackits/shared-types/contracts.
 * @returns {Promise<object>} A serialized Document model.
 * @throws {Error} Always — M0 placeholder until the services conversion exists.
 */
export async function toDocumentModel(_svgSource, _options) {
  throw new Error(
    "generate-derived.mjs: M1 placeholder — @stackits/services parseSvg() is not available in M0. " +
      "Wire parseSvg(svg, ParseOptions) -> FlatAst -> Document here when the IPC layer lands.",
  );
}

/**
 * @returns {Promise<void>}
 */
export async function main() {
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
  const ids = manifest.files.map((/** @type {{ id: string }} */ entry) => entry.id).join(", ");
  process.stdout.write(
    `[bench:derived] M0 placeholder: ${ids} -> DocumentModel conversion is scheduled for M1 ` +
      `(toDocumentModel is intentionally not implemented).\n`,
  );
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    process.stderr.write(`[bench:derived] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
