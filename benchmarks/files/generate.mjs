#!/usr/bin/env node
/**
 * Deterministic generator for the B1–B5 benchmark file set (Story S0-7.1).
 *
 * All five files are synthetic. Every byte is derived from a fixed seed, so a clean checkout can
 * regenerate identical inputs without downloading third-party artwork — no copyright risk, and a
 * performance regression is attributable to the code rather than to a moving fixture.
 *
 * Size targeting: each target declares a node count (exact) and an approximate byte size. The
 * structural/drawable elements are generated first; any remaining bytes are distributed as a
 * `data-pad` attribute over the drawable nodes. This keeps the requested node count exact while
 * hitting the size target within a few bytes, and the padding is real attribute text that the SVG
 * parser must scan (not a cheat comment). All output is valid SVG 1.1 and browser-safe.
 *
 * Usage:
 *   node benchmarks/files/generate.mjs                        # regenerate B1–B5
 *   node benchmarks/files/generate.mjs --target=B5            # one file
 *   node benchmarks/files/generate.mjs --nodes=1000           # override node count for all files
 *   node benchmarks/files/generate.mjs --seed=42              # override the PRNG seed
 *
 * @module benchmarks/files/generate
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {"B1" | "B2" | "B3" | "B4" | "B5"} BenchmarkId */
/** @typedef {{ id: BenchmarkId, file: string, nodes: number, bytes: number, shape: string, seed: number }} Target */

const FILES_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SEED = 0x5f3a1c;

/**
 * Default targets. B1/B3/B4 are explicitly synthetic (see README.md): no redistributable original
 * was bundled, so the generator stands in for the named real-world shape.
 * @type {readonly Target[]}
 */
export const TARGETS = Object.freeze([
  {
    id: "B1",
    file: "B1-matplotlib-multipanel.svg",
    nodes: 50_000,
    bytes: 5 * 1024 * 1024,
    shape: "panels",
    seed: 0x1a2b3c,
  },
  {
    id: "B2",
    file: "B2-ai-path-explosion.svg",
    nodes: 150_000,
    bytes: 30 * 1024 * 1024,
    shape: "paths",
    seed: 0x2b3c4d,
  },
  {
    id: "B3",
    file: "B3-inkscape-deep-nesting.svg",
    nodes: 80_000,
    bytes: 10 * 1024 * 1024,
    shape: "nested",
    seed: 0x3c4d5e,
  },
  {
    id: "B4",
    file: "B4-katex-formulas.svg",
    nodes: 1_000,
    bytes: 2 * 1024 * 1024,
    shape: "formulas",
    seed: 0x4d5e6f,
  },
  {
    id: "B5",
    file: "B5-extreme-50mb.svg",
    nodes: 200_000,
    bytes: 50 * 1024 * 1024,
    shape: "mixed",
    seed: 0x5e6f7a,
  },
]);

/**
 * Mulberry32 seeded PRNG — zero dependencies, byte-identical across runs.
 *
 * @param {number} seed
 * @returns {() => number} Uniform generator in [0, 1).
 */
export function createRandom(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Locale-independent fixed-point formatting.
 *
 * @param {number} value
 * @param {number} digits
 * @returns {string}
 */
function fixed(value, digits) {
  return value.toFixed(digits);
}

/**
 * Short deterministic path string; longer variants are built by concatenation where a shape
 * calls for complex paths (B2). Kept small as the base so size targeting is predictable.
 *
 * @param {number} index
 * @param {() => number} random
 * @param {number} segments
 * @returns {string}
 */
function pathData(index, random, segments) {
  const count = segments + (index % 3);
  const commands = [`M${fixed(random() * 1200, 2)} ${fixed(random() * 900, 2)}`];
  for (let i = 0; i < count; i += 1) {
    commands.push(`L${fixed(random() * 1200, 2)} ${fixed(random() * 900, 2)}`);
  }
  return `${commands.join(" ")} Z`;
}

/**
 * Renders one drawable node. Every returned string ends with `/>` so padding can be injected.
 *
 * @param {Target} target
 * @param {number} index
 * @param {() => number} random
 * @returns {string}
 */
function renderNode(target, index, random) {
  const x = fixed(random() * 1500, 2);
  const y = fixed(random() * 1100, 2);
  const size = fixed(2 + random() * 30, 2);
  const fill = `#${((index * 2654435761) >>> 8).toString(16).padStart(6, "0").slice(0, 6)}`;

  switch (target.shape) {
    case "paths":
      return `<path id="n${index}" d="${pathData(index, random, 6)}" fill="none" stroke="${fill}" stroke-width="0.5"/>`;
    case "panels":
      if (index % 500 === 0) {
        return `<g id="panel-${index}" transform="translate(${x} ${y})"><text x="0" y="-4" font-size="9">Panel ${index / 500 + 1}</text><path id="n${index}" d="${pathData(index, random, 2)}" fill="${fill}"/></g>`;
      }
      return `<rect id="n${index}" x="${x}" y="${y}" width="${size}" height="${size}" fill="${fill}"/>`;
    case "nested":
      return `<path id="n${index}" d="${pathData(index, random, 1)}" fill="none" stroke="${fill}" stroke-width="0.5"/>`;
    case "formulas":
      return `<g id="eq-${index}" transform="translate(${x} ${y})"><text x="0" y="0" font-family="serif" font-style="italic">E=mc&#178; + &#8721;&#8208;(x_i + y_i) &#8804; &#8730;2</text><path id="n${index}" d="M0 4 L${size} 4" stroke="${fill}"/></g>`;
    case "mixed":
      switch (index % 4) {
        case 0:
          return `<rect id="n${index}" x="${x}" y="${y}" width="${size}" height="${size}" fill="${fill}" stroke="#111827" stroke-width="0.4"/>`;
        case 1:
          return `<circle id="n${index}" cx="${x}" cy="${y}" r="${fixed(Number(size) / 2, 2)}" fill="none" stroke="${fill}" stroke-width="0.6"/>`;
        case 2:
          return `<path id="n${index}" d="${pathData(index, random, 4)}" fill="none" stroke="${fill}" stroke-width="0.5"/>`;
        default:
          return `<line id="n${index}" x1="${x}" y1="${y}" x2="${fixed(Number(x) + Number(size), 2)}" y2="${fixed(Number(y) + Number(size), 2)}" stroke="${fill}" stroke-width="0.4"/>`;
      }
    default:
      throw new Error(`unknown shape "${target.shape}"`);
  }
}

/**
 * Injects a `data-pad` attribute before the self-closing slash of a node element.
 *
 * @param {string} node
 * @param {number} length
 * @returns {string}
 */
function padNode(node, length) {
  if (length <= 0) {
    return node;
  }
  let insertAt = node.indexOf(">");
  if (insertAt < 0) {
    return node;
  }
  if (node[insertAt - 1] === "/") {
    insertAt -= 1;
  }
  return `${node.slice(0, insertAt)} data-pad="${"p".repeat(length)}"${node.slice(insertAt)}`;
}

/**
 * Builds a complete, deterministic SVG document for a target.
 *
 * @param {Target} target
 * @param {number | undefined} nodeCountOverride
 * @param {number | undefined} seedOverride
 * @returns {string}
 */
export function buildSvg(target, nodeCountOverride, seedOverride) {
  const nodeCount = nodeCountOverride ?? target.nodes;
  const seed = seedOverride ?? target.seed;
  const random = createRandom(seed);
  const prefix = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1600mm" height="1200mm" viewBox="0 0 1600 1200" data-stackits-benchmark="${target.id}" data-stackits-seed="${seed}" data-stackits-license="CC0-1.0 synthetic">`,
    `  <title>Stackits ${target.id} benchmark — synthetic, freely redistributable (CC0-1.0)</title>`,
    '  <defs><linearGradient id="grad"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#000000"/></linearGradient></defs>',
    '  <g id="layer-main" transform="matrix(1 0 0 1 0 0)">',
  ].join("\n");
  const suffix = ["  </g>", "</svg>", ""].join("\n");

  /** @type {string[]} */
  const nodes = [];
  /** @type {string[]} */
  const padIndices = [];
  for (let i = 0; i < nodeCount; i += 1) {
    if (target.shape === "nested" && i % 200 === 0) {
      const depth = 3 + ((i / 200) % 10);
      for (let d = 0; d < depth; d += 1) {
        nodes.push(
          `<g id="nest-${i}-${d}" transform="translate(${d} ${d}) rotate(${(i + d) % 360})">`,
        );
      }
    }
    nodes.push(renderNode(target, i, random));
    padIndices.push(String(nodes.length - 1));
    if (target.shape === "nested" && i % 200 === 0) {
      const depth = 3 + ((i / 200) % 10);
      for (let d = 0; d < depth; d += 1) {
        nodes.push("</g>");
      }
    }
  }

  const base = `${prefix}\n${nodes.join("\n")}\n${suffix}`;
  const deficit = target.bytes - Buffer.byteLength(base, "utf8");
  if (deficit > 0 && padIndices.length > 0) {
    const perNode = Math.floor(deficit / padIndices.length);
    // ` data-pad=""` costs 12 bytes; the payload chars fill the rest.
    const payload = Math.max(0, perNode - 12);
    const remainder = deficit - perNode * padIndices.length;
    for (let i = 0; i < padIndices.length; i += 1) {
      const nodeIndex = Number(padIndices[i]);
      const node = nodes[nodeIndex];
      if (node !== undefined) {
        nodes[nodeIndex] = padNode(node, payload + (i < remainder ? 1 : 0));
      }
    }
  }
  return `${prefix}\n${nodes.join("\n")}\n${suffix}`;
}

/**
 * Parses `--target=`, `--nodes=`, `--seed=` flags.
 *
 * Both `--flag=value` and `--flag value` are accepted (defect-prevention check E): pnpm on Windows
 * and shell wrappers are not consistent about which form survives tokenisation, so accepting only
 * one form turns a typo into a run against settings nobody asked for. Anything that is not a
 * recognised flag, and any flag whose value is missing or empty, throws.
 *
 * @param {readonly string[]} argv
 * @returns {{ ids: string[], nodes: number | undefined, seed: number | undefined }}
 */
function parseFlags(argv) {
  /** @type {Map<string, string>} */
  const raw = new Map();

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (!arg.startsWith("--")) {
      throw new RangeError(`unexpected argument "${arg}" (expected --flag=value or --flag value)`);
    }

    const separator = arg.indexOf("=");
    /** @type {string} */
    let key;
    /** @type {string} */
    let value;
    if (separator >= 0) {
      key = arg.slice(2, separator);
      value = arg.slice(separator + 1);
    } else {
      key = arg.slice(2);
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new RangeError(
          `--${key} requires a value (use --${key}=<value> or --${key} <value>)`,
        );
      }
      value = next;
      index += 1;
    }

    if (value === "") {
      throw new RangeError(`--${key} requires a non-empty value`);
    }
    raw.set(key, value);
  }

  /** @type {string[]} */
  let ids = [];
  /** @type {number | undefined} */
  let nodes;
  /** @type {number | undefined} */
  let seed;

  for (const [key, value] of raw) {
    if (key === "target" || key === "id") {
      ids = value
        .split(",")
        .map((item) => item.trim().toUpperCase())
        .filter((item) => item !== "");
      if (ids.length === 0) {
        throw new RangeError(`--${key} must name at least one target id`);
      }
    } else if (key === "nodes") {
      const parsed = Number.parseInt(value, 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new RangeError(`invalid --nodes: ${value}`);
      }
      nodes = parsed;
    } else if (key === "seed") {
      const parsed = Number.parseInt(value, 10);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new RangeError(`invalid --seed: ${value}`);
      }
      seed = parsed;
    } else {
      throw new RangeError(`unknown flag "--${key}"`);
    }
  }

  return { ids, nodes, seed };
}

/**
 * @param {readonly string[]} argv
 * @returns {Promise<void>}
 */
export async function main(argv = []) {
  const flags = parseFlags(argv);
  const selected =
    flags.ids.length === 0 ? TARGETS : TARGETS.filter((target) => flags.ids.includes(target.id));
  if (selected.length === 0) {
    throw new RangeError(`no targets matched ${flags.ids.join(", ")}`);
  }
  await mkdir(FILES_DIR, { recursive: true });
  for (const target of selected) {
    const svg = buildSvg(target, flags.nodes, flags.seed ?? DEFAULT_SEED);
    const path = join(FILES_DIR, target.file);
    await writeFile(path, svg, "utf8");
    const mib = (Buffer.byteLength(svg, "utf8") / (1024 * 1024)).toFixed(2);
    process.stdout.write(
      `[bench:files] ${target.id} ${target.file}: ${target.nodes} nodes, ${mib} MiB\n`,
    );
  }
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
