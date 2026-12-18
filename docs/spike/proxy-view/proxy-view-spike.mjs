/**
 * S0-4.1b-1b — supplementary A3 spike: full cost/compatibility profile of the
 * 512-bucket immutable table behind a Proxy-backed flat-Record view.
 *
 * The first spike (S0-4.1b-1) proved the write path (set 0.12 ms). This spike
 * answers the five preconditions in the user's conditional approval:
 *   1. Object.keys / values / entries / for...in traversal at 200k nodes
 *      (>10 ms => a bucket-walking forEachNode API is mandatory);
 *   2. structuredClone(proxy) behaviour and existing call-site inventory;
 *   3. Vitest `toEqual` on two 200k-node documents (>1 s => prohibition);
 *   4. JSON.stringify(doc) cost (S0-4.2 input, non-blocking);
 *   5. Evidence for the prohibition list written into ADR 0008 / JSDoc.
 *
 * Run from the repo root: `node packages/core/spike/proxy-view/proxy-view-spike.mjs`
 * One-shot experiment, not production code, not a build input.
 */

import { performance } from "node:perf_hooks";
import { expect } from "vitest";

const NODE_COUNT = 200_000;
const BUCKET_COUNT = 512;
const WARMUP = 3;
const ITERATIONS = 100;

// ── fixtures (programmatic; no JSON input so serialisation isn't contaminated) ─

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

// ── candidate A3: 512 buckets + Proxy flat-Record view ────────────────────────

function bucketIndex(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(hash) % BUCKET_COUNT;
}

function createBuckets(record) {
  const buckets = new Array(BUCKET_COUNT);
  for (let i = 0; i < BUCKET_COUNT; i += 1) buckets[i] = {};
  for (const [id, node] of Object.entries(record)) buckets[bucketIndex(id)][id] = node;
  return buckets;
}

function bucketedSet(buckets, id, node) {
  const index = bucketIndex(id);
  const next = buckets.slice();
  next[index] = { ...buckets[index], [id]: node };
  return next;
}

function bucketedGet(buckets, id) {
  return buckets[bucketIndex(id)][id];
}

/**
 * The Proxy view. Every trap's semantics are listed in the report:
 *  - get/has/deleteProperty: O(1), routed to exactly one bucket;
 *  - ownKeys/getOwnPropertyDescriptor: O(N), only paid on enumeration;
 *  - set: throws TypeError — the view is Readonly by contract; the trap exists
 *    only to keep all six traps explicit and is never used by callers.
 */
function makeProxyView(buckets) {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        if (typeof property !== "string") return undefined;
        return bucketedGet(buckets, property);
      },
      has: (_target, property) => {
        if (typeof property !== "string") return false;
        return bucketedGet(buckets, property) !== undefined;
      },
      ownKeys: () => {
        const keys = [];
        for (const bucket of buckets) for (const key of Object.keys(bucket)) keys.push(key);
        return keys;
      },
      getOwnPropertyDescriptor: (_target, property) => {
        if (typeof property !== "string") return undefined;
        const node = bucketedGet(buckets, property);
        return node === undefined
          ? undefined
          : { configurable: true, enumerable: true, writable: false, value: node };
      },
      deleteProperty: (_target, property) => {
        if (typeof property !== "string") return true;
        const index = bucketIndex(property);
        if (!(property in buckets[index])) return true;
        const next = { ...buckets[index] };
        delete next[property];
        buckets[index] = next;
        return true;
      },
      set: () => {
        throw new TypeError("node table view is readonly");
      },
    },
  );
}

/** Bucket-walking enumeration: O(N) but avoids the Proxy trap overhead. */
function forEachNode(buckets, visit) {
  for (const bucket of buckets) {
    for (const key of Object.keys(bucket)) visit(key, bucket[key]);
  }
}

/** Same walk without allocating a key array per bucket. */
function forEachNodeNoKeys(buckets, visit) {
  for (const bucket of buckets) {
    for (const key in bucket) visit(key, bucket[key]);
  }
}

// ── measurement harness ───────────────────────────────────────────────────────

function summarize(name, samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (fraction) =>
    sorted[Math.min(sorted.length - 1, Math.round(fraction * (sorted.length - 1)))] ?? 0;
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
    const start = performance.now();
    operation();
    samples.push(performance.now() - start);
  }
  return summarize(name, samples);
}

function formatRow({ name, p50, p95, min, max }) {
  return `| ${name} | ${p50.toFixed(3)} | ${p95.toFixed(3)} | ${min.toFixed(3)} | ${max.toFixed(3)} |`;
}

// ── main ──────────────────────────────────────────────────────────────────────

const flat = makeFlatRecord(NODE_COUNT);
const buckets = createBuckets(flat);
const view = makeProxyView(buckets);
const targetId = `node_${Math.floor(NODE_COUNT / 2)
  .toString(36)
  .padStart(5, "0")}`;
const replacement = { ...flat[targetId], transform: [2, 0, 0, 2, 0, 0] };

const results = [];
results.push(
  measure("set: bucket copy + proxy construct", ITERATIONS, () =>
    makeProxyView(bucketedSet(buckets, targetId, replacement)),
  ),
);
results.push(measure("get via proxy view", ITERATIONS, () => view[targetId]));
results.push(measure("get via plain flat Record", ITERATIONS, () => flat[targetId]));
results.push(measure("in via proxy view", ITERATIONS, () => targetId in view));
results.push(measure("Object.keys(proxy view) [200k]", 5, () => Object.keys(view)));
results.push(measure("Object.values(proxy view) [200k]", 5, () => Object.values(view)));
results.push(measure("Object.entries(proxy view) [200k]", 5, () => Object.entries(view)));
results.push(
  measure("for...in proxy view [200k]", 5, () => {
    for (const key in view) {
      if (key.length === 0) throw new Error("empty key");
    }
  }),
);
results.push(measure("forEachNode(buckets) [200k]", 5, () => forEachNode(buckets, () => {})));
results.push(
  measure("forEachNode no-key-array [200k]", 5, () => forEachNodeNoKeys(buckets, () => {})),
);
results.push(measure("CONTROL Object.keys(flat Record) [200k]", 5, () => Object.keys(flat)));
results.push(
  measure("CONTROL for...in flat Record [200k]", 5, () => {
    for (const key in flat) {
      if (key.length === 0) throw new Error("empty key");
    }
  }),
);
results.push(
  measure("CONTROL forEachNode + counting visit [200k]", 5, () => {
    let count = 0;
    forEachNode(buckets, () => {
      count += 1;
    });
    if (count !== NODE_COUNT) throw new Error("wrong count");
  }),
);
results.push(measure("JSON.stringify(proxy view) [200k]", 3, () => JSON.stringify(view)));
results.push(measure("JSON.stringify(flat Record) [200k]", 3, () => JSON.stringify(flat)));

console.log(
  `nodes=${NODE_COUNT} buckets=${BUCKET_COUNT} iterations=${ITERATIONS} warmup=${WARMUP}`,
);
console.log("| operation | p50 ms | p95 ms | min ms | max ms |");
console.log("| --- | --- | --- | --- | --- |");
for (const result of results) console.log(formatRow(result));

// structuredClone cannot clone a Proxy — record the exact failure.
let cloneResult = "cloned (unexpected)";
try {
  structuredClone(view);
} catch (error) {
  cloneResult = `THROWS: ${error.name}: ${error.message}`;
}
console.log(`\nstructuredClone(proxy view): ${cloneResult}`);

// Vitest toEqual on two 200k-node documents (deep equality of the docs).
const docA = {
  schemaVersion: 2,
  id: "doc_1",
  name: "A",
  canvas: {},
  layers: [],
  nodes: view,
  components: {},
  assets: {},
};
const docB = {
  schemaVersion: 2,
  id: "doc_1",
  name: "A",
  canvas: {},
  layers: [],
  nodes: makeProxyView(createBuckets(flat)),
  components: {},
  assets: {},
};
const equalStart = performance.now();
expect(docA).toEqual(docB);
const equalMs = performance.now() - equalStart;
console.log(`toEqual(two 200k-node docs): ${equalMs.toFixed(3)} ms`);

// A negative control: different node must fail. Also proves toEqual really walks
// the Proxy (rather than short-circuiting because both views are empty).
const differentFlat = makeFlatRecord(NODE_COUNT);
differentFlat[targetId] = replacement;
const docC = { ...docB, nodes: makeProxyView(createBuckets(differentFlat)) };
let mismatchDetected = false;
try {
  expect(docA).toEqual(docC);
} catch {
  mismatchDetected = true;
}
console.log(
  `toEqual detects a single changed node at 200k: ${mismatchDetected ? "YES" : "NO (PROXY IS BROKEN)"}`,
);

console.log("\nExit:", mismatchDetected ? "proxy view passes functional control" : "FAILURE");
