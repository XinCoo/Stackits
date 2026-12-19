/**
 * S0-6.2 end-to-end seam: a real SVG parse result flows through ParsePipeline into a
 * DocumentModel, survives a .stackits-style serialize/hydrate round trip, and is rendered by
 * the HeadlessBackend without ever importing a drawing library.
 *
 * The generated B1/B5 fixtures are deliberately not in git (dev-setup §4), so the disk-backed
 * case is skipped when they have not been generated. The in-memory case always runs and proves
 * the same contract on a fresh checkout.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { countStoredNodes, deserializeDocument, serializeDocument } from "@stackits/core";
import { createViewport, HeadlessBackend } from "@stackits/renderer";
import { createPipelineFromBatches } from "@stackits/services";
import type { FlatAst, FlatNode } from "@stackits/shared-types";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(process.cwd());
const B1_FIXTURE = resolve(REPO_ROOT, "benchmarks/files/B1-matplotlib-multipanel.svg");
const PARSE_BENCH = resolve(REPO_ROOT, "target/debug/parse-bench.exe");

/** A FlatNode with every contract field present. ADR 0003: attrs keep local names only. */
function node(
  id: number,
  kind: string,
  parent: number,
  attrs: readonly (readonly [string, string])[] = [],
  children: readonly number[] = [],
  text: string | null = null,
): FlatNode {
  return {
    id,
    kind,
    parent,
    attrs: attrs.map((pair) => [pair[0], pair[1]]),
    children: [...children],
    text,
  };
}

/** svg(root) → [group → circle, rect, path]. ADR 0012: the root is a stored svg node. */
function sampleAst(): FlatAst {
  return {
    nodes: [
      node(
        1,
        "svg",
        -1,
        [
          ["viewBox", "0 0 400 300"],
          ["width", "400"],
          ["height", "300"],
        ],
        [2, 3, 4],
      ),
      node(2, "g", 1, [], [5]),
      node(3, "rect", 1, [
        ["x", "10"],
        ["y", "10"],
        ["width", "50"],
        ["height", "20"],
      ]),
      node(4, "path", 1, [["d", "M0 0 L10 10"]]),
      node(5, "circle", 2, [
        ["cx", "5"],
        ["cy", "5"],
        ["r", "3"],
      ]),
    ],
    rootIds: [1],
    diagnostics: [],
    security: { stripped: [], warnings: [] },
  };
}

describe("parse → model → renderer integration (S0-6.2)", () => {
  it("maps an in-memory AST through the pipeline, round-trips it, and renders it headlessly", async () => {
    const parsed = await createPipelineFromBatches([sampleAst()]).run();
    expect(countStoredNodes(parsed.document)).toBe(5);
    expect(parsed.totalNodes).toBe(5);

    const persisted = serializeDocument(parsed.document);
    const decoded = JSON.parse(JSON.stringify(persisted)) as typeof persisted;
    const restored = deserializeDocument(decoded).document;
    expect(countStoredNodes(restored)).toBe(5);

    const backend = new HeadlessBackend();
    backend.mount("integration-host");
    backend.render(restored, createViewport(1000, 800));

    // The <svg> root establishes viewport space but draws no shape (ADR 0012). SVG kinds normalise
    // to the document model's vocabulary (`g`→`group`, `circle`→`ellipse`), and DFS paints the
    // group before its child and then the remaining siblings.
    expect(backend.recordedCalls().map((call) => call.kind)).toEqual([
      "group",
      "ellipse",
      "rect",
      "path",
    ]);
    expect(backend.recordedCalls().every((call) => call.resolvedOpacity === 1)).toBe(true);
  });

  it.skipIf(!existsSync(B1_FIXTURE) || !existsSync(PARSE_BENCH))(
    "renders the real B1 fixture through the same pipeline",
    async () => {
      const { stdout } = await execFileAsync(PARSE_BENCH, [`--file=${B1_FIXTURE}`], {
        maxBuffer: 200 * 1024 * 1024,
      });
      const ast = JSON.parse(stdout) as FlatAst;
      const parsed = await createPipelineFromBatches([ast]).run();

      expect(parsed.totalNodes).toBe(ast.nodes.length);
      expect(countStoredNodes(parsed.document)).toBe(ast.nodes.length);

      const backend = new HeadlessBackend();
      backend.mount("b1-host");
      backend.render(parsed.document, createViewport(2000, 1200));

      const calls = backend.recordedCalls();
      expect(calls.length).toBe(ast.nodes.length - 1); // the single svg root draws no shape
      expect(calls.every((call) => call.kind !== "svg")).toBe(true);
    },
  );
});
