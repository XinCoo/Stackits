/**
 * `bench:parse-model` — measures the S0-6.2 hot path end to end: Rust streaming parse of the
 * real B5 fixture, followed by the sliced FlatAst → DocumentModel conversion in TypeScript.
 *
 * The gate this feeds is AC2's proxy: parsing plus building the 200 000-node model must stay
 * under five seconds. Both halves are measured together because the product promise is about
 * the whole "open a 50 MB SVG" experience, not about either language in isolation.
 *
 * This suite needs generated artifacts (the B5 file and the native parser) and built `dist/`
 * packages, so it reports a skip rather than failing on a fresh clone. AC1's node-count
 * assertion is checked here too: a drifted fixture fails with a precise message.
 *
 * @module benchmarks/runner/suites/parse-model
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUNNER_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(RUNNER_DIR, "..", "..", "..");
// Release profile is the shipping configuration: the debug parser is ~15x slower (5.3 s vs
// 0.35 s on B5) and would measure the build profile, not the product.
const PARSE_BENCH = join(REPO_ROOT, "target", "release", "parse-bench.exe");
const MANIFEST = join(REPO_ROOT, "benchmarks", "files", "manifest.json");
const AST_SCRATCH = join(REPO_ROOT, "benchmarks", "derived", "parse-model-ast.json");

/** Lazily import the built service layer; Node resolves its workspace deps from packages/services. */
async function loadCreatePipeline() {
  const url = new URL("../../../packages/services/dist/index.js", import.meta.url).href;
  const services = await import(url);
  if (typeof services.createPipelineFromBatches !== "function") {
    throw new Error("@stackits/services has no createPipelineFromBatches - run `pnpm -r build`");
  }
  return services.createPipelineFromBatches;
}

/**
 * Builds the single B5 `parse-model` suite descriptor, or an empty array when the generated
 * artifacts are not present.
 *
 * @param {{ iterations?: number }} options
 * @returns {Promise<Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => Promise<number>,
 * }>>}
 */
export async function describeParseModelSuites({ iterations = 3 } = {}) {
  const manifest = JSON.parse(await readFile(MANIFEST, "utf8"));
  const b5 = manifest.files.find((entry) => entry.id === "B5");
  if (b5 === undefined) throw new Error("benchmarks/files/manifest.json has no B5 entry");

  const svgPath = join(REPO_ROOT, "benchmarks", "files", b5.file);
  if (!existsSync(svgPath) || !existsSync(PARSE_BENCH)) return [];

  const createPipeline = await loadCreatePipeline();
  return [
    {
      name: "parse-model",
      fixture: basename(b5.file),
      unitCount: /** @type {number} */ (b5.nodes),
      unitLabel: "nodes",
      iterations,
      operation: async () => {
        // Redirect the child's stdout straight to a file descriptor. Piping a 70 MB AST through
        // execFile costs ~8.5 s on Windows and would swamp the parse+model number being measured.
        await mkdir(dirname(AST_SCRATCH), { recursive: true });
        const handle = await open(AST_SCRATCH, "w");
        let exitCode;
        try {
          const child = spawn(PARSE_BENCH, [`--file=${svgPath}`], {
            stdio: ["ignore", handle.fd, "ignore"],
          });
          [exitCode] = await once(child, "exit");
        } finally {
          await handle.close();
        }
        if (exitCode !== 0) throw new Error(`parse-bench exited with ${exitCode}`);

        const raw = await readFile(AST_SCRATCH, "utf8");
        await unlink(AST_SCRATCH);
        if (raw.charCodeAt(0) === 0xfeff) {
          throw new Error(
            "parser stdout carries a UTF-8 BOM; JSON.parse would reject it (AGENTS G)",
          );
        }
        const ast = JSON.parse(raw);
        const result = await createPipeline([ast]).run();
        if (result.totalNodes !== b5.nodes) {
          throw new Error(
            `B5 node drift: manifest=${b5.nodes}, pipeline=${result.totalNodes} (AC1 regression)`,
          );
        }
        return result.totalNodes;
      },
    },
  ];
}
