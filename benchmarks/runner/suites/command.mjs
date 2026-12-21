/**
 * `bench:command` — measures one apply+revert cycle of each core editing command at 200 000 nodes.
 *
 * This is the performance evidence for S1-1.2: the four command factories (set-node-props,
 * add-node, remove-node, move-node) must each stay inside the 5 ms single-edit gate at the product
 * ceiling. `packages/core/test/commands.test.ts` proves the shipped TS factories are correct; this
 * suite measures the cost of the same operations.
 *
 * The algorithm is re-stated in plain JavaScript rather than importing `@stackits/core`: the
 * benchmark runner must work from a clean checkout before `pnpm -r build` (same constraint as
 * `patch.mjs`). The bucket helpers are imported from `patch.mjs` so the write path is byte-identical
 * to the shipped node table.
 *
 * @module benchmarks/runner/suites/command
 */

import { buildFlatRecord, bucketIndex, createBuckets, createView, withNode } from "./patch.mjs";
import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

/**
 * Copy-on-write removal from the 512-bucket table: clone the outer array, drop one id from its
 * bucket. Mirrors `withoutNode` in `packages/core/src/model/node-table.ts`.
 *
 * @param {Array<Record<string, any>>} buckets
 * @param {string} id
 * @returns {Array<Record<string, any>>}
 */
function withoutNode(buckets, id) {
  const index = bucketIndex(id);
  const next = buckets.slice();
  const bucket = { ...(next[index] ?? {}) };
  delete bucket[id];
  next[index] = bucket;
  return next;
}

/**
 * Insert `id` into a child-id array, de-duplicating and clamping the index. Mirrors
 * `insertChildId` in `packages/core/src/commands/_internal.ts`.
 *
 * @param {readonly string[]} childIds
 * @param {string} id
 * @param {number | undefined} index
 * @returns {string[]}
 */
function insertChildId(childIds, id, index) {
  const next = childIds.filter((child) => child !== id);
  const at = index === undefined ? next.length : Math.max(0, Math.min(index, next.length));
  next.splice(at, 0, id);
  return next;
}

/**
 * Remove `id` from a child-id array. Mirrors `removeChildId` in `_internal.ts`.
 *
 * @param {readonly string[]} childIds
 * @param {string} id
 * @returns {string[]}
 */
function removeChildId(childIds, id) {
  return childIds.filter((child) => child !== id);
}

/**
 * Maximum direct children of one container in the fixture. A real 200 000-node SVG distributes
 * nodes across many groups; no single container holds 200 000 direct children. Bounding this to
 * 512 keeps the paint-order (childIds) work O(1) in document size so the measurement isolates the
 * NodeTable O(1) write that AC4 is about. `insertChildId`/`removeChildId` are O(parent children).
 */
const MAX_PARENT_CHILDREN = 512;

/**
 * Build one synthetic command fixture: a flat node table in 512 buckets plus a bounded parent
 * container (≤ 512 direct children) that owns the target node — the realistic shape for a large
 * SVG, where nodes hang off many small groups rather than one giant layer.
 *
 * @param {number} nodes
 * @returns {{ buckets: Array<Record<string, any>>, parentChildIds: string[], targetId: string }}
 */
function buildFixture(nodes) {
  const flat = buildFlatRecord(nodes);
  const buckets = createBuckets(flat);
  const ids = Object.keys(flat);
  // The target's parent owns a bounded slice of sibling ids; the target sits at its midpoint.
  const parentChildIds = ids.slice(0, Math.min(MAX_PARENT_CHILDREN, ids.length));
  const targetId = parentChildIds[Math.floor(parentChildIds.length / 2)];
  if (targetId === undefined) {
    throw new Error(`fixture has no node at the requested size ${nodes}`);
  }
  return { buckets, parentChildIds, targetId };
}

/**
 * The four command cycles. Each returns a fresh document snapshot after apply+revert so the
 * measurement includes both halves of an undo step (the story's AC1 is about round-trip cost).
 *
 * @param {ReturnType<typeof buildFixture>} fixture
 * @returns {Record<"set-node-props" | "add-node" | "remove-node" | "move-node", () => unknown>}
 */
function commandCycles(fixture) {
  const { buckets, parentChildIds, targetId } = fixture;
  const original = buckets[bucketIndex(targetId)]?.[targetId];
  if (original === undefined) throw new Error(`fixture has no node ${targetId}`);

  const addedId = "__bench_added__";
  const addedNode = { id: addedId, transform: [1, 0, 0, 1, 0, 0] };

  return {
    "set-node-props": () => {
      const patched = { ...original, opacity: 0.5 };
      const applied = withNode(buckets, targetId, patched);
      // Both halves of the undo step: apply the patch, then restore the original node.
      const restored = withNode(applied, targetId, original);
      return createView(restored);
    },
    "add-node": () => {
      const withChild = insertChildId(parentChildIds, addedId, undefined);
      const applied = withNode(buckets, addedId, addedNode);
      const reverted = withoutNode(applied, addedId);
      return createView(reverted) && withChild.length === parentChildIds.length + 1;
    },
    "remove-node": () => {
      const without = removeChildId(parentChildIds, targetId);
      const applied = withoutNode(buckets, targetId);
      const reverted = withNode(applied, targetId, original);
      return createView(reverted) && without.length === parentChildIds.length - 1;
    },
    "move-node": () => {
      const moved = { ...original, transform: [2, 0, 0, 2, 0, 0] };
      const without = removeChildId(parentChildIds, targetId);
      const withChild = insertChildId(without, targetId, 3);
      const applied = withNode(buckets, targetId, moved);
      const reverted = withNode(applied, targetId, original);
      return createView(reverted) && withChild.length === parentChildIds.length;
    },
  };
}

/**
 * Build the `command` suite descriptors: one per command type per fixture size.
 *
 * @param {{ nodeCounts?: readonly number[], iterations?: number }} [options]
 * @returns {Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => unknown,
 * }>}
 */
export function describeCommandSuites({ nodeCounts = DEFAULT_NODE_COUNTS, iterations = 20 } = {}) {
  /** @type {Array<{
   *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
   *   operation: () => unknown,
   * }>}
   */
  const descriptors = [];
  for (const nodes of nodeCounts) {
    const cycles = commandCycles(buildFixture(nodes));
    for (const [command, operation] of Object.entries(cycles)) {
      descriptors.push({
        name: "command",
        fixture: `fixture-${nodes}-${command}.svg`,
        unitCount: nodes,
        unitLabel: "edits",
        iterations,
        operation,
      });
    }
  }
  return descriptors;
}
