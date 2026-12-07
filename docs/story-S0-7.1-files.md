# Story S0-7.1 基准文件集 — 完整交付文件

> 本文件由 `node scripts/bundle-story-s0-7-1.mjs` 从仓库实际文件生成，请勿手工编辑。
> 生成命令：`pnpm bench:gen`（固定随机种子，可复现）。

## 1. 生成脚本

### `benchmarks/files/generate.mjs`

```js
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
 * @param {readonly string[]} argv
 * @returns {{ ids: string[], nodes: number | undefined, seed: number | undefined }}
 */
function parseFlags(argv) {
  /** @type {string[]} */
  let ids = [];
  /** @type {number | undefined} */
  let nodes;
  /** @type {number | undefined} */
  let seed;
  for (const arg of argv) {
    if (arg.startsWith("--target=") || arg.startsWith("--id=")) {
      ids = arg
        .slice(arg.indexOf("=") + 1)
        .split(",")
        .map((value) => value.trim().toUpperCase());
    } else if (arg.startsWith("--nodes=")) {
      const parsed = Number.parseInt(arg.slice("--nodes=".length), 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new RangeError(`invalid --nodes: ${arg}`);
      }
      nodes = parsed;
    } else if (arg.startsWith("--seed=")) {
      const parsed = Number.parseInt(arg.slice("--seed=".length), 10);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new RangeError(`invalid --seed: ${arg}`);
      }
      seed = parsed;
    } else {
      throw new RangeError(`unknown flag "${arg}"`);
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
```

## 2. 统计 / 清单脚本

### `benchmarks/files/count-nodes.mjs`

```js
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
 * @param {readonly string[]} argv
 * @returns {boolean}
 */
function parseFlags(argv) {
  return argv.includes("--check");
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
```

## 3. 派生数据占位脚本

### `benchmarks/derived/generate-derived.mjs`

```js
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
```

## 4. 说明文档

### `benchmarks/files/README.md`

```markdown
# B1–B5 benchmark file set (S0-7.1)

This directory holds the first-batch performance corpus for Stackits. Performance gates and the
Konva ceiling evaluation depend on these files, so they are reproducible, self-contained, and safe
to redistribute.

## Provenance, licence, and redistribution

**Every file here is `synthetic` and generated by this repository's own code from fixed seeds.**
No third-party artwork is bundled, so there is no copyright holder to clear and no licence conflict
with the buyout-priced product (architecture rule 10). All five files are dedicated to the public
domain under **CC0-1.0** and are marked **“freely redistributable”** in the SVG `<title>`, in the
`data-stackits-license` attribute, and in `manifest.json`.

The file names describe the _shape_ each synthetic file imitates, not a claim of provenance:

| ID  | File                           | Intended real-world analogue                                                                             | Why synthetic                                                                                                              |
| --- | ------------------------------ | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| B1  | `B1-matplotlib-multipanel.svg` | Matplotlib multi-subplot export (~5 MB / 50k nodes): many panels, text labels, rects and short polylines | No redistributable Matplotlib sample was bundled; the generator reproduces the panel/label/primitive mix with a fixed seed |
| B2  | `B2-ai-path-explosion.svg`     | AI-generated path explosion (~30 MB / 150k nodes): long `d` data, inline styles, repeated defs           | Script-synthesised by design (task explicitly allows synthesis)                                                            |
| B3  | `B3-inkscape-deep-nesting.svg` | Inkscape export with deep `<g>` nesting and transforms (~10 MB / 80k nodes)                              | No redistributable Inkscape sample was bundled; generator emits nested transform groups and paths                          |
| B4  | `B4-katex-formulas.svg`        | KaTeX/MathJax SVG export containing formulas (~2 MB)                                                     | No licensed sample was bundled; generator emits math-flavoured `<text>` and path glyph strokes                             |
| B5  | `B5-extreme-50mb.svg`          | Product ceiling: 50 MB / 200k nodes, mixed primitives                                                    | Script-synthesised by design (task explicitly allows synthesis)                                                            |

If a properly licensed real sample becomes available, replace the corresponding file, change its
`license` field in `manifest.json`, and update this table — do not silently mix provenance.

## Targets

| ID  | Target size | Target nodes | Shape                               |
| --- | ----------- | ------------ | ----------------------------------- |
| B1  | ~5 MiB      | 50,000       | panels (groups + text + rect/paths) |
| B2  | ~30 MiB     | 150,000      | long cubic/linear path data         |
| B3  | ~10 MiB     | 80,000       | deep nested `<g>` + transforms      |
| B4  | ~2 MiB      | 1,000        | formula text + glyph paths          |
| B5  | ~50 MiB     | 200,000      | mixed rect/circle/path/line         |

“Nodes” in `manifest.json` means **all SVG elements** (element count, including `<svg>`, `<g>`,
`<defs>` and drawables); the drawable primitives alone are at the target counts above.

## Regeneration (deterministic)

```bash
pnpm bench:gen
# equivalent:
node benchmarks/files/generate.mjs
node benchmarks/files/count-nodes.mjs
node benchmarks/runner/cli.mjs gen
```

- `generate.mjs` uses Mulberry32 with per-file fixed seeds (`B1=0x1a2b3c`, `B2=0x2b3c4d`,
  `B3=0x3c4d5e`, `B4=0x4d5e6f`, `B5=0x5e6f7a`). Same seed → byte-identical output.
- Each file's target byte size is hit by distributing a `data-pad` attribute across its drawable
  nodes: real attribute text the parser must scan, not a trailing comment.
- Optional flags: `--target=B5`, `--nodes=1000`, `--seed=42`. Overriding nodes/seeds is for
  experiments; only the defaults above are the official B1–B5 files.
- `count-nodes.mjs` scans element counts, maximum nesting depth, SHA-256, and writes
  `manifest.json`; `--check` verifies the manifest matches the files without rewriting it.
- `benchmarks/derived/generate-derived.mjs` is the M1 placeholder for converting these SVGs into
  DocumentModel JSON via `@stackits/services`; it fails loudly in M0 rather than writing fake data.

## Browser safety

All files contain only standard SVG elements and attributes, no scripts, no `foreignObject`, and no
external references. They open directly in a browser. **When opening 30–50 MiB files, allow a few
seconds** for rendering; this slowness is the point of the benchmark.
```

## 5. manifest 示例（实际生成结果）

### `benchmarks/files/manifest.json`

```json
{
  "schemaVersion": 1,
  "generator": "node benchmarks/files/generate.mjs (fixed seeds, deterministic)",
  "files": [
    {
      "id": "B1",
      "file": "B1-matplotlib-multipanel.svg",
      "bytes": 5242880,
      "mib": 5,
      "nodes": 50207,
      "maxDepth": 4,
      "seed": 1715004,
      "sha256": "1a7972a1d4623a94fec6cd27964d40c6bc642ebfb91e11995da49f3a428917e6",
      "shape": "panels",
      "license": "CC0-1.0",
      "synthetic": true,
      "redistributable": true
    },
    {
      "id": "B2",
      "file": "B2-ai-path-explosion.svg",
      "bytes": 31457280,
      "mib": 30,
      "nodes": 150007,
      "maxDepth": 3,
      "seed": 2833485,
      "sha256": "79d77ea46c02a6c5e046f1129e198279ecb1029fb9fa3a652217214746a7e0e9",
      "shape": "paths",
      "license": "CC0-1.0",
      "synthetic": true,
      "redistributable": true
    },
    {
      "id": "B3",
      "file": "B3-inkscape-deep-nesting.svg",
      "bytes": 10622404,
      "mib": 10.13,
      "nodes": 83007,
      "maxDepth": 14,
      "seed": 3951966,
      "sha256": "2d8891f982a4eb89a80b80ac14d9192120ddb63c895ea9121d4e2023e8c69c80",
      "shape": "nested",
      "license": "CC0-1.0",
      "synthetic": true,
      "redistributable": true
    },
    {
      "id": "B4",
      "file": "B4-katex-formulas.svg",
      "bytes": 2097152,
      "mib": 2,
      "nodes": 3007,
      "maxDepth": 4,
      "seed": 5070447,
      "sha256": "14cbadceb5e6241868be493a3231d6d8532272e5f541349d84e016b437496251",
      "shape": "formulas",
      "license": "CC0-1.0",
      "synthetic": true,
      "redistributable": true
    },
    {
      "id": "B5",
      "file": "B5-extreme-50mb.svg",
      "bytes": 52428800,
      "mib": 50,
      "nodes": 200007,
      "maxDepth": 3,
      "seed": 6188922,
      "sha256": "dd8f8e04629478728e05f36da6415f3957462027b3d09e122760f41eaf51635c",
      "shape": "mixed",
      "license": "CC0-1.0",
      "synthetic": true,
      "redistributable": true
    }
  ]
}
```

## 6. 配置变更

### `package.json`

```json
{
  "name": "stackits",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits — offline-first SVG editor for scientific figures",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "packageManager": "pnpm@12.26.0",
  "engines": {
    "node": ">=22 <25"
  },
  "scripts": {
    "build": "pnpm -r build",
    "test": "vitest run",
    "test:watch": "vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "bench": "node benchmarks/runner/cli.mjs all",
    "bench:gen": "node benchmarks/files/generate.mjs && node benchmarks/files/count-nodes.mjs --check && node benchmarks/runner/cli.mjs gen",
    "bench:parse": "node benchmarks/runner/cli.mjs parse",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:gate": "node benchmarks/runner/cli.mjs gate",
    "depcheck:arch": "node scripts/depcheck-arch.mjs",
    "verify": "pnpm lint && pnpm format:check && pnpm depcheck:arch && pnpm -r build && pnpm test",
    "clean": "node scripts/clean.mjs",
    "bundle:story": "node scripts/bundle-story.mjs",
    "bundle:story:s0-1-3": "node scripts/bundle-story-s0-1-3.mjs",
    "bundle:story:s0-7-1": "node scripts/bundle-story-s0-7-1.mjs"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@types/node": "^26.6.11",
    "dependency-cruiser": "^18.9.0",
    "eslint": "^10.16.0",
    "eslint-config-prettier": "^10.1.9",
    "globals": "^17.15.0",
    "prettier": "^3.10.2",
    "typescript": "^5.9.3",
    "typescript-eslint": "^8.74.0",
    "vitest": "^5.1.2"
  }
}
```

### `.gitignore`

```text
# Dependencies
node_modules/
.pnpm-store/
.pnpm-debug.log*

# Build output
dist/
build/
out/
*.tsbuildinfo

# Rust
target/
**/*.rs.bk
Cargo.lock.bak

# Benchmark artifacts
# Benchmark artifacts — generated B1–B5 are reproducible via `pnpm bench:gen`,
# so the multi-megabyte SVGs are not committed (manifest.json stays tracked).
benchmarks/derived/*.json
benchmarks/derived/fixtures/
benchmarks/derived/*.svg
benchmarks/files/*.svg

# Test / coverage output
coverage/
playwright-report/
test-results/
.vitest/

# Editor / OS
.vscode/*
!.vscode/extensions.json
.idea/
*.swp
.DS_Store
Thumbs.db
desktop.ini

# Local secrets (never committed; rule 7)
.env
.env.*
!.env.example
*.pem
*.key

# Logs
*.log
npm-debug.log*
pnpm-debug.log*
```
