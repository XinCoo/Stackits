/**
 * S0-6.2: FlatAst → DocumentModel mapping, structural diagnostics, slicing and host wiring.
 *
 * The injected batch source is what makes these assertions cheap: no webview, no Tauri runtime,
 * no SVG file. `parse_command.rs` on the Rust side proves the host command's real dispatcher path;
 * together they cover both halves of the boundary without duplicating the parser.
 */

import { describe, expect, it } from "vitest";

import {
  ERROR_CODES,
  type FlatAst,
  type FlatNode,
  type ParseSvgResponse,
} from "@stackits/shared-types";
import { deserializeDocument, serializeDocument } from "@stackits/core";
import {
  createHostParseSource,
  createPipelineFromBatches,
  DEFAULT_SLICE_SIZE,
  flattenTransform,
  ParsePipeline,
  resetIpcTransport,
  setIpcTransport,
  wireIdToNodeId,
} from "@stackits/services";

/** Build a FlatNode with every contract field present; overrides are explicit. */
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

/** A minimal SVG tree: root → rect + path. */
function sampleAst(): FlatAst {
  return {
    nodes: [
      node(
        1,
        "svg",
        -1,
        [
          ["id", "figure"],
          ["width", "200"],
          ["height", "100"],
          ["viewBox", "0 0 200 100"],
          ["preserveAspectRatio", "xMidYMid meet"],
          ["transform", "translate(10,20)"],
        ],
        [2, 3, 4],
      ),
      node(2, "rect", 1, [
        ["id", "panel"],
        ["x", "5"],
        ["width", "40"],
        ["height", "20"],
        ["fill", "#fff"],
        ["stroke", "#000"],
        ["stroke-width", "2"],
      ]),
      node(
        3,
        "text",
        1,
        [
          ["font-size", "14"],
          ["text-anchor", "middle"],
        ],
        [],
        "label",
      ),
      node(4, "path", 1, [
        ["d", "M0 0 L10 10"],
        ["fill-rule", "evenodd"],
      ]),
    ],
    rootIds: [1],
    diagnostics: [],
    security: { stripped: [], warnings: [] },
  };
}

describe("FlatAst → DocumentModel", () => {
  it("keeps ids, parents, geometry and the original path data", async () => {
    const result = await createPipelineFromBatches([sampleAst()], { sliceSize: 1 }).run();
    const document = result.document;

    expect(DEFAULT_SLICE_SIZE).toBe(4096);
    expect(document.layers).toHaveLength(1);
    // ADR 0012: the `<svg>` root is the sole layer child; its own node holds the viewport and
    // the transform that used to live on the layer.
    expect(document.layers[0]?.childIds).toEqual(["1"]);
    expect(document.layers[0]?.transform).toEqual([1, 0, 0, 1, 0, 0]);
    expect(document.canvas).toMatchObject({ width: 200, height: 100 });

    const svg = document.nodes[wireIdToNodeId(1)];
    expect(svg?.kind).toBe("svg");
    expect(svg?.parentId).toBeNull();
    expect(svg?.transform).toEqual([1, 0, 0, 1, 10, 20]);
    if (svg?.kind === "svg") {
      expect(svg.viewBox).toBe("0 0 200 100");
      expect(svg.preserveAspectRatio).toBe("xMidYMid meet");
      expect(svg.width).toBe(200);
      expect(svg.height).toBe(100);
      expect(svg.childIds).toEqual(["2", "3", "4"]);
    }

    const rect = document.nodes[wireIdToNodeId(2)];
    expect(rect?.kind).toBe("rect");
    expect(rect?.name).toBe("panel");
    expect(rect?.parentId).toBe("1");
    expect(rect).toMatchObject({ width: 40, height: 20, fill: "#fff" });
    if (rect?.kind === "rect") expect(rect.stroke?.width).toBe(2);

    const path = document.nodes[wireIdToNodeId(4)];
    if (path?.kind !== "path") throw new Error("expected a path node");
    expect(path.d).toBe("M0 0 L10 10");
    expect(path.originalD).toBe(path.d);
    expect(path.fillRule).toBe("evenodd");

    const text = document.nodes[wireIdToNodeId(3)];
    if (text?.kind !== "text") throw new Error("expected a text node");
    expect(text.text).toBe("label");
    expect(text.align).toBe("center");
    expect(text.fontSize).toBe(14);
    expect(result.security.stripped).toEqual([]);
  });

  it("flattens a transform chain into one matrix and rejects unknown functions", () => {
    expect(flattenTransform("translate(10,20) scale(2)")).toEqual([2, 0, 0, 2, 10, 20]);
    expect(flattenTransform("matrix(1 0 0 1 3 4)")).toEqual([1, 0, 0, 1, 3, 4]);
    expect(flattenTransform("nonsense(1)")).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("reports duplicate ids, dangling parents and missing fields with stable codes", async () => {
    const broken: FlatAst = {
      nodes: [
        node(1, "svg", -1, [], [2, 3]),
        node(2, "path", 99, [["d", ""]]),
        node(2, "rect", 1, [["height", "5"]]),
        node(3, "circle", 1, []),
      ],
      rootIds: [1],
      diagnostics: [],
      security: { stripped: [], warnings: [] },
    };
    const result = await createPipelineFromBatches([broken]).run();
    const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
    expect(codes).toContain(ERROR_CODES.PARSE_DUPLICATE_ID);
    expect(codes).toContain(ERROR_CODES.PARSE_INVALID_PARENT);
    expect(codes).toContain(ERROR_CODES.PARSE_MISSING_FIELD);
    expect(new Set(codes).size).toBe(3);
  });

  it("keeps Rust diagnostics and security reports instead of re-deriving them", async () => {
    const ast = sampleAst();
    ast.diagnostics.push({ level: "warn", code: "SVG_UNSAFE_EXTERNAL_REFERENCE", message: "x" });
    ast.security.stripped.push({ nodeId: 4, what: "script", reason: "forbidden-element" });
    ast.security.warnings.push("script removed");
    const result = await createPipelineFromBatches([ast]).run();
    expect(result.diagnostics.some((d) => d.code === "SVG_UNSAFE_EXTERNAL_REFERENCE")).toBe(true);
    expect(result.security.stripped[0]?.what).toBe("script");
    expect(result.security.warnings).toContain("script removed");
  });

  it("round-trips the svg root through serialize → hydrate without losing viewport data", async () => {
    const parsed = await createPipelineFromBatches([sampleAst()]).run();
    const persisted = serializeDocument(parsed.document);
    // JSON is the on-disk encoding of document.json (S0-4.2); a real round trip goes through it.
    const decoded = JSON.parse(JSON.stringify(persisted)) as typeof persisted;
    const restored = deserializeDocument(decoded).document;

    const root = restored.nodes[wireIdToNodeId(1)];
    expect(root?.kind).toBe("svg");
    if (root?.kind !== "svg") throw new Error("expected the root to stay an svg node");
    expect(root.parentId).toBeNull();
    expect(root.viewBox).toBe("0 0 200 100");
    expect(root.preserveAspectRatio).toBe("xMidYMid meet");
    expect(root.width).toBe(200);
    expect(root.height).toBe(100);
    expect(root.childIds).toEqual(["2", "3", "4"]);
    expect(restored.layers[0]?.childIds).toEqual(["1"]);
  });
});

describe("sliced yielding", () => {
  it("emits one progress event per slice plus a final done event", async () => {
    const many = Array.from({ length: 9000 }, (_, index) =>
      node(index + 1, "rect", -1, [
        ["width", "1"],
        ["height", "1"],
      ]),
    );
    const progress: { processedNodes: number; done: boolean }[] = [];
    const result = await new ParsePipeline(
      () => ({
        async *[Symbol.asyncIterator]() {
          yield {
            nodes: many,
            rootIds: [],
            diagnostics: [],
            security: { stripped: [], warnings: [] },
          };
        },
      }),
      { sliceSize: 4096 },
    ).run((event) => progress.push({ processedNodes: event.processedNodes, done: event.done }));

    expect(progress.filter((event) => !event.done).map((event) => event.processedNodes)).toEqual([
      4096, 8192, 9000,
    ]);
    expect(progress.at(-1)).toEqual({ processedNodes: 9000, done: true });
    expect(result.totalNodes).toBe(9000);
    expect(result.maxSliceMs).toBeLessThan(50);
  });

  it("stops between slices when aborted", async () => {
    const controller = new AbortController();
    const batches = [sampleAst()];
    const pipeline = createPipelineFromBatches(batches, {
      sliceSize: 1,
      signal: controller.signal,
    });
    await expect(
      pipeline.run((event) => {
        if (!event.done) controller.abort();
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects an invalid slice size at construction", () => {
    expect(() => createPipelineFromBatches([], { sliceSize: 0 })).toThrow(RangeError);
  });
});

describe("host-backed source", () => {
  it("calls parse_svg_file with snake_case args and returns host stats", async () => {
    const seen: { command: string; args: Readonly<Record<string, unknown>> }[] = [];
    setIpcTransport(async (command, args) => {
      seen.push({ command, args });
      return {
        ast: sampleAst(),
        stats: { nodeCount: 4, maxDepth: 1, durationMs: 1.25 },
      } satisfies ParseSvgResponse;
    });
    try {
      const source = createHostParseSource({
        path: "C:\\figures\\panel.svg",
        options: { stripScripts: true, stripExternal: false },
      })();
      const result = await new ParsePipeline(() => source).run();
      expect(seen[0]?.command).toBe("parse_svg_file");
      expect(seen[0]?.args).toEqual({
        path: "C:\\figures\\panel.svg",
        options: { stripScripts: true, stripExternal: false },
      });
      expect(result.stats).toEqual({ nodeCount: 4, maxDepth: 1, durationMs: 1.25 });
    } finally {
      resetIpcTransport();
    }
  });
});
