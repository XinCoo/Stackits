/**
 * `bench:patch` — measures the cost of a single node edit on the flat node table.
 *
 * This is the performance evidence for ADR 0008/0009 (S0-4.1b): at 200 000 nodes a single
 * `moveNode` must stay under the 5 ms UI gate. Two candidates are recorded:
 *
 * - `table`: write through the 512-bucket immutable table (one bucket copied, then a fresh flat
 *   read-only view constructed). This mirrors `packages/core/src/model/node-table.ts` exactly.
 * - `baseline`: the pre-S0-4.1b `commands.ts` write path — a naive spread of the whole flat record.
 *
 * The algorithm is re-stated here in plain JavaScript rather than importing `@stackits/core`:
 * benchmarks must run from a clean checkout before `pnpm -r build` (same constraint as `render.mjs`).
 * `packages/core/test/node-table.test.ts` proves the shipped TS implementation produces the same
 * bucket index for every id and the same view shape, so this measurement describes shipped code.
 *
 * @module benchmarks/runner/suites/patch
 */

import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

const BUCKET_COUNT = 512;

/**
 * @typedef {{ id: string, transform: readonly number[] }} PatchNode
 */

/**
 * Build a flat record of synthetic nodes keyed by stable ids.
 *
 * @param {number} nodes
 * @returns {Record<string, PatchNode>}
 */
export function buildFlatRecord(nodes) {
  /** @type {Record<string, PatchNode>} */
  const record = {};
  for (let i = 0; i < nodes; i += 1) {
    const id = `node_${i.toString(36).padStart(5, "0")}`;
    record[id] = { id, transform: [1, 0, 0, 1, i, i] };
  }
  return record;
}

/**
 * 31-multiplication polynomial hash, identical to `bucketIndex` in node-table.ts.
 *
 * @param {string} id
 * @returns {number}
 */
export function bucketIndex(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash % BUCKET_COUNT);
}

/**
 * One-pass bucket construction — never spreads a bucket per node.
 *
 * @param {Record<string, PatchNode>} record
 * @returns {Array<Record<string, PatchNode>>}
 */
export function createBuckets(record) {
  /** @type {Array<Record<string, PatchNode>>} */
  const buckets = Array.from({ length: BUCKET_COUNT }, () => ({}));
  for (const id of Object.keys(record)) {
    const node = record[id];
    if (node === undefined) continue;
    buckets[bucketIndex(id)][id] = node;
  }
  return buckets;
}

/**
 * Copy exactly one bucket; the outer 512-reference array is O(1) in document size.
 *
 * @param {Array<Record<string, PatchNode>>} buckets
 * @param {string} id
 * @param {PatchNode} node
 * @returns {Array<Record<string, PatchNode>>}
 */
export function withNode(buckets, id, node) {
  const index = bucketIndex(id);
  const next = buckets.slice();
  next[index] = { ...(next[index] ?? {}), [id]: node };
  return next;
}

/**
 * Build the read-only Proxy view exactly as the shipped table does.
 *
 * @param {Array<Record<string, PatchNode>>} buckets
 * @returns {Record<string, PatchNode>}
 */
export function createView(buckets) {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        if (typeof property !== "string") return undefined;
        return buckets[bucketIndex(property)]?.[property];
      },
      has: (_target, property) => {
        if (typeof property !== "string") return false;
        return buckets[bucketIndex(property)]?.[property] !== undefined;
      },
      ownKeys: () => {
        /** @type {string[]} */
        const keys = [];
        for (const bucket of buckets) keys.push(...Object.keys(bucket));
        return keys;
      },
      getOwnPropertyDescriptor: (_target, property) => {
        if (typeof property !== "string") return undefined;
        const node = buckets[bucketIndex(property)]?.[property];
        return node === undefined
          ? undefined
          : { configurable: true, enumerable: true, writable: false, value: node };
      },
    },
  );
}

/**
 * Build the `patch` suite descriptors.
 *
 * @param {{ nodeCounts?: readonly number[], iterations?: number }} [options]
 * @returns {Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => unknown,
 * }>}
 */
export function describePatchSuites({ nodeCounts = DEFAULT_NODE_COUNTS, iterations = 20 } = {}) {
  return nodeCounts.map((nodes) => {
    const flat = buildFlatRecord(nodes);
    const buckets = createBuckets(flat);
    const targetId = `node_${Math.floor(nodes / 2)
      .toString(36)
      .padStart(5, "0")}`;
    const target = flat[targetId];
    if (target === undefined) throw new Error(`fixture has no node ${targetId}`);
    const replacement = { ...target, transform: [2, 0, 0, 2, 0, 0] };
    return {
      name: "patch",
      fixture: `fixture-${nodes}.svg`,
      unitCount: nodes,
      unitLabel: "edits",
      iterations,
      operation: () => createView(withNode(buckets, targetId, replacement)),
    };
  });
}

/**
 * The pre-S0-4.1b baseline (flat spread), measured once for the largest fixture.
 *
 * @param {number} nodes
 * @param {number} iterations
 * @returns {{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => unknown,
 * }}
 */
export function describePatchBaseline(nodes, iterations) {
  const flat = buildFlatRecord(nodes);
  const targetId = `node_${Math.floor(nodes / 2)
    .toString(36)
    .padStart(5, "0")}`;
  return {
    name: "patch",
    fixture: `fixture-${nodes}-baseline.svg`,
    unitCount: nodes,
    unitLabel: "edits",
    iterations,
    operation: () => ({
      ...flat,
      [targetId]: { ...flat[targetId], transform: [2, 0, 0, 2, 0, 0] },
    }),
  };
}
