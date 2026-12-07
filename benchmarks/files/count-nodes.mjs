#!/usr/bin/env node
/**
 * Measures every generated benchmark SVG and writes `benchmarks/files/manifest.json`.
 *
 * "nodes" means SVG *elements* (the same unit the Rust quick-xml parser emits), so it includes
 * `<svg>`, `<defs>`, `<g>` wrappers and drawable primitives. `maxDepth` counts from the root
 * `<svg>` element as depth 1. The scanner also detects unbalanced tags and fails the command,
 * which is a cheap well-formedness smoke test before the browser check.
 *
 * Usage:
 *   node benchmarks/files/count-nodes.mjs            # scan B1–B5, write manifest.json
 *   node benchmarks/files/count-nodes.mjs --check     # verify existing manifest, write nothing
 *
 * @module benchmarks/files/count-nodes
 */

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TARGETS } from "./generate.mjs";

const FILES_DIR = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(FILES_DIR, "manifest.json");
const SCHEMA_VERSION = 1;

/**
 * Measures one SVG document.
 *
 * @param {string} svg UTF-8 decoded SVG source.
 * @returns {{ nodes: number, maxDepth: number }}
 */
export function measureSvg(svg) {
  const tag = /<\/?([A-Za-z][A-Za-z0-9:._-]*)[^>]*>/g;
  /** @type {string[]} */
  const open = [];
  let nodes = 0;
  let maxDepth = 0;
  let match;

  while ((match = tag.exec(svg)) !== null) {
    const whole = match[0];
    const name = match[1];
    if (whole.startsWith("<?") || whole.startsWith("<!")) {
      continue;
    }
    if (whole.startsWith("</")) {
      const expected = open.pop();
      if (expected !== name) {
        throw new Error(`unbalanced closing tag </${name}>; expected </${expected ?? "nothing"}>`);
      }
      continue;
    }
    nodes += 1;
    if (whole.endsWith("/>")) {
      continue;
    }
    open.push(name ?? "");
    maxDepth = Math.max(maxDepth, open.length);
  }

  if (open.length > 0) {
    throw new Error(`unclosed elements at end of document: ${open.join(", ")}`);
  }
  return { nodes, maxDepth };
}

/**
 * Parses the single `--check` flag.
 *
 * Unknown arguments throw rather than being ignored (defect-prevention check E): a mistyped
 * `--chek` that was silently dropped would rewrite `manifest.json` while the caller believed they
 * had asked only for verification.
 *
 * @param {readonly string[]} argv
 * @returns {boolean}
 */
function parseFlags(argv) {
  /** @type {boolean} */
  let check = false;
  for (const arg of argv) {
    if (arg !== "--check") {
      throw new RangeError(`unexpected argument "${arg}" (only --check is supported)`);
    }
    check = true;
  }
  return check;
}

/**
 * Builds the manifest from the files on disk.
 *
 * @returns {Promise<{ schemaVersion: number, generator: string, files: readonly object[] }>}
 */
export async function buildManifest() {
  /** @type {object[]} */
  const files = [];
  for (const target of TARGETS) {
    const path = join(FILES_DIR, target.file);
    const buffer = await readFile(path);
    const svg = buffer.toString("utf8");
    const measured = measureSvg(svg);
    files.push({
      id: target.id,
      file: target.file,
      bytes: buffer.byteLength,
      mib: Number((buffer.byteLength / (1024 * 1024)).toFixed(2)),
      nodes: measured.nodes,
      maxDepth: measured.maxDepth,
      seed: target.seed,
      sha256: createHash("sha256").update(buffer).digest("hex"),
      shape: target.shape,
      license: "CC0-1.0",
      synthetic: true,
      redistributable: true,
    });
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    generator: "node benchmarks/files/generate.mjs (fixed seeds, deterministic)",
    files,
  };
}

/**
 * @param {readonly string[]} argv
 * @returns {Promise<void>}
 */
export async function main(argv = []) {
  const checkOnly = parseFlags(argv);
  const manifest = await buildManifest();
  if (checkOnly) {
    const existing = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
    if (JSON.stringify(existing) !== JSON.stringify(manifest)) {
      throw new Error("manifest.json is stale — rerun `node benchmarks/files/count-nodes.mjs`");
    }
    process.stdout.write("[bench:files] manifest.json is current\n");
    return;
  }
  await writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  for (const entry of manifest.files) {
    process.stdout.write(
      `[bench:files] ${entry.id}: ${entry.nodes} elements, ${entry.bytes} bytes, depth ${entry.maxDepth}\n`,
    );
  }
  process.stdout.write(`[bench:files] wrote ${MANIFEST_PATH}\n`);
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(
      `[bench:files] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
