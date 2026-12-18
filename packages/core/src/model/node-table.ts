/**
 * The runtime backing store for `DocumentModel.nodes` (S0-4.1b, ADR 0008/0009).
 *
 * ## Why buckets
 *
 * A flat table makes lookup O(1), but a naive immutable update spreads all N keys. The S0-4.1a
 * investigation measured 158 ms for a single `add` on 200k nodes — 31x the 5 ms UI gate. Hashing
 * each id into one of 512 buckets makes a write copy only that bucket (~N/390 keys at 200k), which
 * is constant with respect to the document as a whole and stays well inside the gate.
 *
 * ## What is and is not public
 *
 * Buckets are an implementation detail: the contract in `@stackits/shared-types` exposes only
 * `NodeTable` (size/view/get/has/withNode/withoutNode/forEach) and the `NODE_TABLE` capability symbol.
 * Nothing here changes the persisted shape — S0-4.2 will write `nodes` as a flat ARRAY, never as
 * buckets. This module is therefore allowed to evolve its layout without a schema migration.
 *
 * ## Immutability
 *
 * `withNode`/`withoutNode` return a NEW table; the old one remains valid (rule 5, cheap undo). The
 * `view` is a read-only Proxy so an accidental `doc.nodes[id] = ...` fails loudly instead of silently
 * corrupting a bucket shared with an older document state. Reads of `view[id]`, `Object.keys(view)`,
 * `for...in`, and `JSON.stringify(view)` all behave like a plain record.
 */

import type { NodeId, NodeTable, SceneNode } from "@stackits/shared-types";
import { NODE_TABLE } from "@stackits/shared-types";

/** Number of hash buckets. Fixed at 512 (ADR 0008); independent of document size. */
export const BUCKET_COUNT = 512;

type Bucket = Record<NodeId, SceneNode>;

/**
 * Map a node id to one of the {@link BUCKET_COUNT} buckets.
 *
 * A 31-multiplication polynomial hash with `Math.imul` for exact 32-bit arithmetic. The modulo is
 * taken before `Math.abs` so the result is always in `[0, 511]` even for the minimum int32.
 * Deterministic across runs so a document rebuilt from the same ids lands in the same buckets.
 */
export function bucketIndex(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash % BUCKET_COUNT);
}

class BucketedNodeTable implements NodeTable {
  public readonly size: number;
  public readonly view: Readonly<Record<NodeId, SceneNode>>;

  public constructor(
    private readonly buckets: readonly Bucket[],
    size: number,
  ) {
    this.size = size;
    this.view = createView(this);
  }

  public get(id: NodeId): SceneNode | undefined {
    return this.buckets[bucketIndex(id)]?.[id];
  }

  public has(id: NodeId): boolean {
    return this.buckets[bucketIndex(id)]?.[id] !== undefined;
  }

  public withNode(id: NodeId, node: SceneNode): NodeTable {
    const index = bucketIndex(id);
    const bucket = this.buckets[index] ?? {};
    const existed = bucket[id] !== undefined;
    const nextBucket: Bucket = { ...bucket, [id]: node };
    // The outer array has a fixed 512 entries — copying its references is O(1) in document size.
    const nextBuckets = this.buckets.slice();
    nextBuckets[index] = nextBucket;
    return new BucketedNodeTable(nextBuckets, existed ? this.size : this.size + 1);
  }

  public withoutNode(id: NodeId): NodeTable {
    const index = bucketIndex(id);
    const bucket = this.buckets[index];
    if (bucket === undefined || bucket[id] === undefined) return this;
    const nextBucket: Bucket = { ...bucket };
    delete nextBucket[id];
    const nextBuckets = this.buckets.slice();
    nextBuckets[index] = nextBucket;
    return new BucketedNodeTable(nextBuckets, this.size - 1);
  }

  public forEach(visit: (id: NodeId, node: SceneNode) => void): void {
    for (const bucket of this.buckets) {
      for (const id of Object.keys(bucket) as NodeId[]) {
        const node = bucket[id];
        if (node !== undefined) visit(id, node);
      }
    }
  }
}

/**
 * Build a read-only, plain-object-shaped view over a table.
 *
 * The `NODE_TABLE` symbol is answered from the `get`/`has` traps but deliberately omitted from
 * `ownKeys`, so `Object.keys`, `JSON.stringify` and structural equality only see node ids. A write
 * attempt throws instead of mutating a bucket that an older document state still references.
 */
function createView(table: BucketedNodeTable): Readonly<Record<NodeId, SceneNode>> {
  const target: Record<NodeId, SceneNode> = {};
  return new Proxy(target, {
    get(_target, property): SceneNode | NodeTable | undefined {
      if (property === NODE_TABLE) return table;
      if (typeof property !== "string") return undefined;
      return table.get(property as NodeId);
    },
    has(_target, property): boolean {
      if (property === NODE_TABLE) return true;
      if (typeof property !== "string") return false;
      return table.has(property as NodeId);
    },
    ownKeys(): string[] {
      const ids: string[] = [];
      table.forEach((id) => {
        ids.push(id);
      });
      return ids;
    },
    getOwnPropertyDescriptor(_target, property): PropertyDescriptor | undefined {
      if (typeof property !== "string") return undefined;
      const node = table.get(property as NodeId);
      if (node === undefined) return undefined;
      return { value: node, enumerable: true, configurable: true, writable: false };
    },
    set(): boolean {
      throw new TypeError("node table view is read-only; use withNode/withoutNode");
    },
    deleteProperty(): boolean {
      throw new TypeError("node table view is read-only; use withNode/withoutNode");
    },
  });
}

/** Build a table from a plain id-keyed record, in one pass. */
export function createNodeTable(record: Readonly<Record<NodeId, SceneNode>>): NodeTable {
  const buckets: Bucket[] = Array.from({ length: BUCKET_COUNT }, () => ({}));
  let size = 0;
  for (const id of Object.keys(record) as NodeId[]) {
    const node = record[id];
    if (node === undefined) continue;
    const bucket = buckets[bucketIndex(id)];
    if (bucket === undefined) continue;
    bucket[id] = node;
    size += 1;
  }
  return new BucketedNodeTable(buckets, size);
}

/**
 * Rebuild a 512-bucket table and its read-only Proxy view from a persisted node record (S0-4.2).
 *
 * Named separately from {@link createNodeTable} so the persistence path reads as the inverse of
 * {@link flattenNodeTable}: round-trip tests pair the two explicitly, and ADR 0009's "Proxy view is
 * restored" acceptance criterion has a single function to point at.
 *
 * @param payload - Plain id-keyed nodes read from `document.json`.
 * @returns A table with O(1) `get`/`withNode` and a read-only Proxy view.
 */
export function hydrateNodeTable(payload: Readonly<Record<NodeId, SceneNode>>): NodeTable {
  return createNodeTable(payload);
}

/** The single empty table every new document starts from. */
export function createEmptyNodeTable(): NodeTable {
  return createNodeTable({});
}

/**
 * Materialise a plain, id-keyed record from any `DocumentModel.nodes` value.
 *
 * An S0-4.1b table's `view` is a Proxy whose target is empty; `Object.keys(view)` works but the
 * object itself is not structured-cloneable (ADR 0009). `document.json` therefore stores a flat
 * array of nodes, not this record — the record is an in-memory interchange shape only.
 */
export function flattenNodeTable(
  nodes: Readonly<Record<NodeId, SceneNode>>,
): Record<NodeId, SceneNode> {
  const table = (nodes as { [NODE_TABLE]?: NodeTable })[NODE_TABLE];
  if (table !== undefined) {
    const flat: Record<NodeId, SceneNode> = {};
    table.forEach((id, node) => {
      flat[id] = node;
    });
    return flat;
  }
  return { ...nodes };
}

/**
 * Rebuild a runtime node table from persisted nodes, skipping invalid ids (防错自检 C).
 *
 * A missing/empty id, or a key that disagrees with `node.id`, is a document-content problem: it is
 * collected in `skipped` and the rest of the document still loads. Returning a `Result` here would
 * violate rule H — diagnostics belong in `FlatAst.diagnostics`/the load report, not exceptions.
 */
export function hydrateNodeTableWithDiagnostics(nodes: Readonly<Record<NodeId, SceneNode>>): {
  table: NodeTable;
  skipped: string[];
} {
  const accepted: Record<NodeId, SceneNode> = {};
  const skipped: string[] = [];
  for (const id of Object.keys(nodes) as NodeId[]) {
    const node = nodes[id];
    if (node === undefined) continue;
    if (id.length === 0 || node.id !== id) {
      skipped.push(id.length === 0 ? "<empty>" : id);
      continue;
    }
    accepted[id] = node;
  }
  return { table: createNodeTable(accepted), skipped };
}
