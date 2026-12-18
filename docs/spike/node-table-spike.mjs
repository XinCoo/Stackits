/**
 * S0-4.1b-1 — one-shot spike: can an immutable node table honour the flat
 * `Record<NodeId, SceneNode>` contract AND a single set in <5 ms at 200k nodes?
 *
 * Candidates:
 *   A. Bucketed immutable table: 512 internal buckets, set copies one bucket,
 *      then merges 512 bucket references into a fresh flat Record.
 *   A2. Naive spread of the flat Record: the current `commands.ts` baseline.
 *   B. immer `produce` on the flat Record (MIT dependency).
 *   C. Contract change to a bucketed `DocumentModel.nodes` type — described,
 *      not implemented (breaking change, documented in the spike report).
 *
 * Run: `node packages/core/spike/node-table-spike.mjs --materialise`
 *      (without the flag the contract-shaped Record is NOT materialised —
 *       materialising 200k keys dominates every measurement).
 */

import { produce } from "immer";
import { performance } from "node:perf_hooks";

const NODE_COUNT = 200_000;
const ITERATIONS = 100;
const BUCKET_COUNT = 512;
const WARMUP = 5;
const MATERIALISE = process.argv.includes("--materialise");

// ── fixtures ──────────────────────────────────────────────────────────────────

function makeNode(index) {
  return {
    id: `node_${index.toString(36).padStart(5, "0")}`,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: [1, 0, 0, 1, index, index],
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000",
    stroke: null,
  };
}

function makeFlatRecord(count) {
  const out = {};
  for (let i = 0; i < count; i += 1) {
    const node = makeNode(i);
    out[node.id] = node;
  }
  return out;
}

// ── candidate A: bucketed table ───────────────────────────────────────────────

function bucketIndex(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % BUCKET_COUNT;
}

function createBuckets(record) {
  const buckets = new Array(BUCKET_COUNT);
  for (let i = 0; i < BUCKET_COUNT; i += 1) buckets[i] = {};
  for (const [id, node] of Object.entries(record)) {
    buckets[bucketIndex(id)][id] = node;
  }
  return buckets;
}

// Set copies one bucket (avg 390 keys); the table itself never copies 200k keys.
function bucketedSet(buckets, id, node) {
  const index = bucketIndex(id);
  const nextBuckets = buckets.slice();
  nextBuckets[index] = { ...buckets[index], [id]: node };
  return nextBuckets;
}

function bucketedGet(buckets, id) {
  return buckets[bucketIndex(id)][id];
}

function bucketedMaterialize(buckets) {
  const out = {};
  for (let i = 0; i < BUCKET_COUNT; i += 1) Object.assign(out, buckets[i]);
  return out;
}

// ── statistics ────────────────────────────────────────────────────────────────

function summarize(name, samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (f) => sorted[Math.min(sorted.length - 1, Math.round(f * (sorted.length - 1)))] ?? 0;
  return {
    name,
    p50: at(0.5),
    p95: at(0.95),
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

function measure(name, iterations, operation) {
  for (let i = 0; i < WARMUP; i += 1) operation();
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const started = performance.now();
    operation();
    samples.push(performance.now() - started);
  }
  return summarize(name, samples);
}

function formatRow({ name, p50, p95, min, max }) {
  return `| ${name} | ${p50.toFixed(3)} | ${p95.toFixed(3)} | ${min.toFixed(3)} | ${max.toFixed(3)} |`;
}

// ── main ──────────────────────────────────────────────────────────────────────

const flat = makeFlatRecord(NODE_COUNT);
const buckets = createBuckets(flat);
const targetId = `node_${Math.floor(NODE_COUNT / 2)
  .toString(36)
  .padStart(5, "0")}`;
const replacement = { ...flat[targetId], transform: [2, 0, 0, 2, 0, 0] };

// ── candidate A3: bucketed table with a Proxy flat-Record view ───────────────
// The Proxy satisfies the `Readonly<Record<NodeId, SceneNode>>` contract without
// ever copying 200k keys: get/has are O(1), ownKeys is O(N) but only paid when a
// consumer explicitly enumerates keys (serialisation, validation).
function flatView(table) {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        if (typeof property !== "string") return undefined;
        return bucketedGet(table, property);
      },
      has: (_target, property) => {
        if (typeof property !== "string") return false;
        return bucketedGet(table, property) !== undefined;
      },
      ownKeys: () => {
        const keys = [];
        for (const bucket of table) for (const key of Object.keys(bucket)) keys.push(key);
        return keys;
      },
      getOwnPropertyDescriptor: (_target, property) => {
        if (typeof property !== "string") return undefined;
        const node = bucketedGet(table, property);
        return node === undefined
          ? undefined
          : { configurable: true, enumerable: true, writable: false, value: node };
      },
    },
  );
}

const results = [];

results.push(
  measure("A bucketed set (one bucket)", ITERATIONS, () =>
    bucketedSet(buckets, targetId, replacement),
  ),
);
results.push(measure("A bucketed get", ITERATIONS, () => bucketedGet(buckets, targetId)));
const view = flatView(buckets);
results.push(measure("A3 proxy-view get", ITERATIONS, () => view[targetId]));
results.push(
  measure("A3 proxy-view construction (per set)", ITERATIONS, () =>
    flatView(bucketedSet(buckets, targetId, replacement)),
  ),
);
results.push(
  measure("A2 naive flat spread set (baseline)", ITERATIONS, () => ({
    ...flat,
    [targetId]: replacement,
  })),
);
results.push(measure("A2 flat get", ITERATIONS, () => flat[targetId]));
results.push(
  measure("B immer produce set", ITERATIONS, () =>
    produce(flat, (draft) => {
      draft[targetId].transform = [2, 0, 0, 2, 0, 0];
    }),
  ),
);
results.push(measure("B flat get", ITERATIONS, () => flat[targetId]));

// Enumeration / serialisation are separate from the per-write gate; measure once.
results.push(measure("A3 proxy-view Object.keys (200k)", 5, () => Object.keys(view)));
results.push(measure("A3 proxy-view JSON.stringify (200k)", 3, () => JSON.stringify(view)));

// Materialisation is opt-in: with --materialise it must be measured separately,
// because copying 200k keys dominates and hides the set cost being compared.
if (MATERIALISE) {
  results.push(
    measure("A bucketed set + materialise flat Record", ITERATIONS, () =>
      bucketedMaterialize(bucketedSet(buckets, targetId, replacement)),
    ),
  );
}

console.log(
  `nodes=${NODE_COUNT} iterations=${ITERATIONS} buckets=${BUCKET_COUNT} materialise=${MATERIALISE}`,
);
console.log("| candidate | p50 ms | p95 ms | min ms | max ms |");
console.log("| --- | --- | --- | --- | --- |");
for (const result of results) console.log(formatRow(result));

const aMaterialized = bucketedMaterialize(buckets);
const aJson = JSON.stringify(aMaterialized);
const bDraft = produce(flat, (draft) => {
  draft[targetId].transform = [2, 0, 0, 2, 0, 0];
});
const bJson = JSON.stringify(bDraft);
const heapMb = (bytes) => (bytes / (1024 * 1024)).toFixed(1);
console.log(
  `\nJSON bytes: A(materialised flat)=${aJson.length} (${heapMb(aJson.length)} MiB)` +
    ` B(immer flat)=${bJson.length} (${heapMb(bJson.length)} MiB)` +
    ` A3(proxy view)=${JSON.stringify(view).length} (${heapMb(JSON.stringify(view).length)} MiB)`,
);
console.log(
  "\nC (contract change): not implemented — breaks shared-types DocumentModel.nodes, core traversal,",
  "renderer headless backend, commands.ts, UI store, persisted files and every fixture; needs schema v3.",
);
