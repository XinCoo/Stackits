/**
 * `bench:render` — measures the cost of a full document walk and draw-call emission.
 *
 * The operation mirrors what `HeadlessBackend` does (walk layers, resolve inherited opacity, emit
 * one draw call per visible node) without importing the TypeScript package: benchmarks must be
 * runnable from a clean checkout before `pnpm -r build`, and a benchmark that only works after a
 * build cannot gate a build.
 *
 * @module benchmarks/runner/suites/render
 */

import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

/**
 * @typedef {{ kind: string, opacity: number, children?: BakedNode[] }} BakedNode
 * @typedef {{ children: BakedNode[] }} BakedLayer
 * @typedef {{ layers: BakedLayer[] }} BakedDocument
 */

/**
 * Builds a synthetic document graph matching the fixture generator's output shape.
 *
 * @param {number} nodes
 * @returns {BakedDocument}
 */
export function buildDocumentGraph(nodes) {
  /** @type {BakedNode[]} */
  const children = new Array(nodes);
  const kinds = ["rect", "ellipse", "path", "line"];
  for (let i = 0; i < nodes; i += 1) {
    children[i] = { kind: kinds[i % 4] ?? "rect", opacity: 1 };
  }
  return { layers: [{ children }] };
}

/**
 * Reference draw-call emitter.
 *
 * Returned count is intentionally not asserted inside the timed loop: allocating the result array
 * is part of the measured work, but inspecting every call would measure the harness, not the app.
 *
 * @param {BakedDocument} document
 * @returns {number} Number of draw calls emitted.
 */
export function emitDrawCalls(document) {
  let emitted = 0;
  for (const layer of document.layers) {
    for (const node of layer.children) {
      if (node.opacity <= 0) {
        continue;
      }
      emitted += 1;
      if (node.children !== undefined) {
        emitted += node.children.length;
      }
    }
  }
  return emitted;
}

/**
 * Builds the `render` suite descriptors.
 *
 * @param {{ nodeCounts?: readonly number[], iterations?: number }} [options]
 * @returns {Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => unknown,
 * }>}
 */
export function describeRenderSuites({ nodeCounts = DEFAULT_NODE_COUNTS, iterations = 5 } = {}) {
  return nodeCounts.map((nodes) => {
    const document = buildDocumentGraph(nodes);
    return {
      name: "render",
      fixture: `fixture-${nodes}.svg`,
      unitCount: nodes,
      unitLabel: "draw-calls",
      iterations,
      operation: () => emitDrawCalls(document),
    };
  });
}
