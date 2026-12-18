# Story S0-4.1b 分桶节点表实装 交付文件

> 本文件由 `node scripts/bundle-story-s0-4-1b.mjs` 从仓库实际文件生成，请勿手工编辑。
> 分层顺序：公共能力符号 → core 分桶表 → 命令快路径 → 遍历 → 性能证据 → 单测 → ADR 0008/0009 + 调研留档。
> 公共契约 `Readonly<Record<NodeId, SceneNode>>` 零改动（ADR 0009）：桶是性能实现细节，不进入契约与落盘格式。

## 1. 公共契约：能力符号与 NodeTable 接口

### `packages/shared-types/src/document.ts`

```ts
/**
 * Document model — the ONLY source of truth (architecture rule 1).
 *
 * Everything a project file stores lives here: nodes, layers, page geometry, reusable components,
 * assets and import provenance. Nothing in this file may reference a rendering library, and nothing
 * may be derived from a renderer's own serialisation format. Renderers read these structures; they
 * never own them.
 *
 * Naming: the canonical type names come from the design document (A.3.1) — `SceneNode`,
 * `DocumentModel`, `CanvasInfo`, `NodeStyle`, `BlendMode`, `Unit`. The older in-repo spellings
 * (`Node`, `Document`, `Canvas`) are exported as type-level aliases so existing call sites keep
 * compiling without a second definition appearing anywhere.
 *
 * `node.ts` and `mat2d.ts` are compatibility shims that re-export from here and from `matrix.ts`.
 *
 * ## Flat storage (schemaVersion 2, ADR 0008)
 *
 * Nodes form ONE table keyed by id (`DocumentModel.nodes`), and every parent stores child ids in
 * paint order (`Layer.childIds`, `GroupNode.childIds`). The model never nests node objects.
 *
 * Why: a 200k-node document is the design target. A nested tree makes "find one node" a full walk
 * and makes an edit copy every ancestor; a flat table makes lookup O(1) and an edit touch one entry.
 * Measured during the S0-4.1a investigation: naive spread-table `add` at 200k nodes was 158 ms (31x
 * the 5 ms gate) while a 512-bucket table was 0.11 ms — so the flat table is only viable bucketed
 * (ADR 0008).
 *
 * The table layout is a *type-level* contract only. `@stackits/core` backs it with a 512-bucket hash
 * table at runtime (S0-4.1b); buckets are an implementation detail and never reach a file. On disk
 * (`.stackits` -> `document.json`) `nodes` is written as a flat ARRAY of nodes -- not an object and
 * not buckets -- so a document's byte layout does not depend on our in-memory hashing. The reader
 * and writer for that format belong to S0-4.2; this file only fixes the shape.
 *
 * `zIndex` is not a field: a node's paint order is its index inside its parent's `childIds`, which
 * makes "reorder" one array move instead of a renumbering pass over every sibling.
 *
 * Schema v1 (nested `children`) is REJECTED rather than migrated: v1 was never released, so a
 * migrator would be dead code with a permanent compatibility surface. A reader must surface
 * `PROJECT_VERSION_UNSUPPORTED` instead.
 */

import type { Matrix } from "./matrix.js";

/**
 * Branded node identifier.
 *
 * Rule 9: IDs are stable and unique, and must remain valid across save/load so that comments,
 * citations, and AI edits can reference them. The brand prevents a raw string from being passed
 * where a resolved ID is expected.
 */
export type NodeId = string & { readonly __brand: "StackitsNodeId" };

/**
 * Bumped on every incompatible change to the persisted shape.
 *
 * v2 (S0-4.1a, ADR 0008): nodes are a flat id-keyed table and parents hold `childIds`.
 */
export const DOCUMENT_SCHEMA_VERSION = 2;

/**
 * Length unit used by a canvas.
 *
 * Scientific figures are laid out in print units, so the unit is a document fact rather than an
 * editor preference: a 255-unit-wide canvas means 255 pt, not 255 px on the author's monitor.
 * `"user"` is the escape hatch for documents whose unit cannot be recovered (imported SVG without
 * a physical size).
 */
export type Unit = "pt" | "px" | "mm" | "cm" | "in" | "user";

/** Default unit for new documents: points, matching the page presets in the service layer. */
export const DEFAULT_UNIT: Unit = "pt";

/** Conversion factors to points (1 pt = 1/72 in). `"user"` is intentionally absent. */
export const UNIT_TO_POINTS: Readonly<Record<Exclude<Unit, "user">, number>> = {
  pt: 1,
  px: 0.75,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  in: 72,
};

/**
 * Blend mode for a node, matching the CSS/SVG `mix-blend-mode` keyword set.
 *
 * Kept as a closed union: an unknown mode must be rejected at import, not silently treated as
 * `normal`, because "the shadows look wrong" is much harder to debug than a refused value.
 */
export type BlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "color-dodge"
  | "color-burn"
  | "hard-light"
  | "soft-light"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

/** Paint value: a CSS colour string or `none`. */
export type Paint = string;

/** Stroke description kept declarative so it survives serialisation round-trips. */
export interface StrokeStyle {
  paint: Paint;
  width: number;
  linecap: "butt" | "round" | "square";
  linejoin: "miter" | "round" | "bevel";
  dashArray: readonly number[];
}

/** Every node kind currently representable in a document. */
export type NodeKind =
  "group" | "path" | "rect" | "ellipse" | "line" | "text" | "image" | "component";

/**
 * The style facets of a node, grouped for the properties panel.
 *
 * The persisted node interfaces keep `fill`/`stroke`/`opacity` inline rather than nested inside a
 * `style` object — that layout is what import, hit-testing and the headless backend already read,
 * and nesting it now would be a schema migration with no behavioural gain. {@link nodeStyleOf} and
 * {@link applyNodeStyle} give the grouped view without forking the storage shape.
 */
export interface NodeStyle {
  fill: Paint;
  stroke: StrokeStyle | null;
  /** 0..1, multiplied down the group chain by renderers. */
  opacity: number;
  blendMode: BlendMode;
  visible: boolean;
  locked: boolean;
}

/** Properties shared by every node, in every layer. */
export interface NodeBase {
  readonly id: NodeId;
  readonly kind: NodeKind;
  /**
   * Id of the parent group, or `null` when the node is a direct child of a layer.
   *
   * Stored rather than derived so that "where does this node live" is O(1) instead of a search
   * through every `childIds` list on every hit test. `parentId` and the parent's `childIds` must
   * agree; `validateDocument` (S0-4.1) reports a disagreement as its own validation issue rather
   * than assuming they match.
   */
  readonly parentId: NodeId | null;
  /** Author-visible name; falls back to `kind + short id` in the UI when absent. */
  name?: string;
  visible: boolean;
  locked: boolean;
  /** Resolved matrix against the document root — never a nested chain (rule 3). */
  transform: Matrix;
  /** 0..1 */
  opacity: number;
  /** Absent means `"normal"`; optional so older documents stay valid. */
  blendMode?: BlendMode;
}

/**
 * Vector path.
 *
 * Rule 4: `originalD` is immutable after import and is what "restore" and "simplify" replay from.
 * A simplification is stored as an addition, never as a replacement.
 */
export interface PathNode extends NodeBase {
  readonly kind: "path";
  /** Author-facing path data, possibly simplified. */
  d: string;
  /** Exact path data as imported. Never overwritten by cleanup operations (rule 4/5). */
  readonly originalD: string;
  fill: Paint;
  stroke: StrokeStyle | null;
  fillRule: "nonzero" | "evenodd";
  /** Present only when `d` differs from `originalD` because of a reversible simplification. */
  simplification?: Simplification;
}

/** Reversible record of a path simplification (rule 4). */
export interface Simplification {
  /** Algorithm identifier, e.g. `"rdp"`. */
  readonly algorithm: string;
  /** Algorithm parameters, replayed to reproduce `d` from `originalD`. */
  readonly params: Readonly<Record<string, number>>;
  /** The `d` value stored in {@link PathNode.d} at simplification time. */
  readonly simplifiedD: string;
  /** Maximum deviation the algorithm was allowed to introduce, in user units. */
  readonly tolerance: number;
}

export interface RectNode extends NodeBase {
  readonly kind: "rect";
  width: number;
  height: number;
  /** Corner radius; clamped to `min(width, height) / 2` at render time. */
  cornerRadius: number;
  fill: Paint;
  stroke: StrokeStyle | null;
}

export interface EllipseNode extends NodeBase {
  readonly kind: "ellipse";
  radiusX: number;
  radiusY: number;
  fill: Paint;
  stroke: StrokeStyle | null;
}

export interface LineNode extends NodeBase {
  readonly kind: "line";
  x: number;
  y: number;
  x2: number;
  y2: number;
  stroke: StrokeStyle | null;
}

export interface TextNode extends NodeBase {
  readonly kind: "text";
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  align: "left" | "center" | "right";
  /** TeX source when the text is a formula; rendered by the formula engine, stored as source. */
  formula: string | null;
  fill: Paint;
}

export interface ImageNode extends NodeBase {
  readonly kind: "image";
  /** Content hash of the embedded bytes; the bytes themselves live in the document asset table. */
  assetId: string;
  width: number;
  height: number;
}

/**
 * A placed reference to a reusable definition.
 *
 * The definition holds the geometry; the instance holds only what differs. This is how a repeated
 * panel (a legend, an axis template, a symbol) stays one object to edit and one object to keep in
 * sync, instead of N copies that drift.
 */
export interface ComponentNode extends NodeBase {
  readonly kind: "component";
  /** Id of the definition in {@link DocumentModel.components}. */
  readonly componentId: string;
  width: number;
  height: number;
  /** Per-instance text overrides, keyed by the slot name declared on the definition. */
  overrides: Readonly<Record<string, string>>;
}

export interface GroupNode extends NodeBase {
  readonly kind: "group";
  /**
   * Child node ids in paint order: index 0 is painted first, so it is at the bottom.
   *
   * The children themselves live in the document's node table, not here (file header). An empty
   * `childIds` is legal and keeps its position in its own parent's order.
   */
  childIds: readonly NodeId[];
}

/** Node kinds that can be nested inside a group or a layer. */
export type LeafNode =
  PathNode | RectNode | EllipseNode | LineNode | TextNode | ImageNode | ComponentNode;

/** Any node. A group is a node whose children are nodes. */
export type SceneNode = LeafNode | GroupNode;

/** Historical spelling kept as a type-level alias; identical to {@link SceneNode}. */
export type Node = SceneNode;

/**
 * A reusable node subtree that {@link ComponentNode} instances point at.
 *
 * Definitions live in the document, not in a global library, so opening a file never silently
 * changes what it looks like because a shared symbol was edited elsewhere.
 */
export interface ComponentDefinition {
  readonly id: string;
  name: string;
  /**
   * Ids of the definition's top-level nodes, in paint order.
   *
   * Definition bodies live in the document's node table like every other node, so a shared symbol
   * and a placed instance share one editing model. A definition root has `parentId === null`, and
   * the reachability walk starts from both `Layer.childIds` and these roots.
   */
  readonly rootIds: readonly NodeId[];
  /** Names a caller may override per instance. */
  readonly slots?: readonly string[];
}

/** Page geometry, in {@link CanvasInfo.unit} (pt by default for print-oriented figures). */
export interface CanvasInfo {
  width: number;
  height: number;
  /** Background paint; `null` means transparent. */
  background: string | null;
  /** Absent means {@link DEFAULT_UNIT}. */
  unit?: Unit;
}

/** Historical spelling kept as a type-level alias; identical to {@link CanvasInfo}. */
export type Canvas = CanvasInfo;

/**
 * A layer groups nodes for visibility/lock/z-order.
 *
 * Layers exist so that "hide the guide layer" and "lock the axes layer" are document facts, not
 * editor state — and so AI cleanup can operate on a bounded subtree.
 */
export interface Layer {
  readonly id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  /** Offset applied to every node in the layer, already flattened (rule 3). */
  transform: Matrix;
  /**
   * Node ids directly in this layer, in paint order (index 0 is painted first).
   *
   * Layer membership is expressed here and nowhere else: a layer-owned node has
   * `parentId === null`, because a layer is a container, not a node.
   */
  childIds: readonly NodeId[];
}

/**
 * Source provenance for an imported file, kept so cleanup stays non-destructive (rule 5):
 * the original bytes are what "revert all cleanup" replays from.
 */
export interface ImportProvenance {
  /** SHA-256 of the original bytes. */
  readonly sourceHash: string;
  readonly fileName: string;
  readonly importedAt: string;
  /** Retained copy of the original SVG; may be evicted from the project file if large. */
  readonly originalBytesRef: string | null;
  /** Warnings surfaced at import (external refs, scripts, unsupported elements). */
  readonly warnings: readonly ImportWarning[];
}

export type ImportWarningCode =
  | "script-removed"
  | "foreign-object-removed"
  | "external-reference-blocked"
  | "element-unsupported"
  | "font-substituted";

export interface ImportWarning {
  readonly code: ImportWarningCode;
  readonly detail: string;
  /** Element path such as `#layer1 > g:nth-child(2) > path[3]`, for the warning list UI. */
  readonly location: string;
}

/** Document-level identity and authorship, separated from the geometry payload. */
export interface DocumentMeta {
  readonly id: string;
  name: string;
  /** ISO-8601 instants, written by the persistence layer. */
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly author?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
}

export interface AssetEntry {
  readonly id: string;
  readonly mimeType: string;
  readonly byteLength: number;
  /** UTF-8 / base64 payload reference; resolution is a service-layer concern. */
  readonly ref: string;
}

/** The whole project document. */
export interface DocumentModel {
  readonly schemaVersion: typeof DOCUMENT_SCHEMA_VERSION;
  readonly id: string;
  name: string;
  canvas: CanvasInfo;
  layers: readonly Layer[];
  /**
   * Every node in the document, keyed by id (file header, ADR 0008).
   *
   * The `Record` is the *contract*: lookups by id, no ordering guarantee. A reader must not assume
   * insertion order matches paint order -- `childIds` is the only ordering truth.
   */
  readonly nodes: Readonly<Record<NodeId, SceneNode>>;
  /** Reusable definitions referenced by {@link ComponentNode} instances, keyed by definition id. */
  components: Readonly<Record<string, ComponentDefinition>>;
  /** Imported assets, keyed by content hash (`assetId` on {@link ImageNode}). */
  assets: Readonly<Record<string, AssetEntry>>;
  provenance?: ImportProvenance;
}

/** Historical spelling kept as a type-level alias; identical to {@link DocumentModel}. */
export type Document = DocumentModel;

/**
 * Capability key carried by a core-built node table (S0-4.1b, ADR 0008/0009).
 *
 * `DocumentModel.nodes` stays a plain `Readonly<Record<NodeId, SceneNode>>` in the contract — buckets
 * are an implementation detail of `@stackits/core` and never enter this package's public types or the
 * persisted format. A table built by `createNodeTable` additionally answers to this symbol, letting
 * contract-only modules such as `commands.ts` take an O(1) write path without depending on `core`.
 *
 * `Symbol.for` is deliberate: the key must be identical across package copies (and across a future
 * WASM boundary), not a fresh per-module symbol.
 */
export const NODE_TABLE: unique symbol = Symbol.for("stackits.nodeTable");

/**
 * The runtime node-table capability, expressed without exposing its bucket layout.
 *
 * Consumers that only read `nodes[id]` can keep doing so through {@link NodeTable.view}. Writers use
 * {@link NodeTable.withNode} / {@link NodeTable.withoutNode}, which return a NEW table — the original
 * stays valid, which is what makes undo cheap (rule 5).
 */
export interface NodeTable {
  readonly size: number;
  /** Read-only, plain-object-shaped view; safe for every existing `nodes[id]` reader. */
  readonly view: Readonly<Record<NodeId, SceneNode>>;
  get(id: NodeId): SceneNode | undefined;
  has(id: NodeId): boolean;
  withNode(id: NodeId, node: SceneNode): NodeTable;
  withoutNode(id: NodeId): NodeTable;
  forEach(visit: (id: NodeId, node: SceneNode) => void): void;
}

/**
 * Read the runtime table capability from a `nodes` value.
 *
 * @returns The table when `nodes` was built by `@stackits/core`, otherwise `null`. Callers MUST keep
 *          the plain-record fallback: a document reconstructed from disk (S0-4.2) has no capability.
 */
export function readNodeTable(nodes: Readonly<Record<NodeId, SceneNode>>): NodeTable | null {
  const candidate = (nodes as Partial<Record<symbol, NodeTable>>)[NODE_TABLE];
  return candidate ?? null;
}

/** Narrow a node to a specific kind without an unchecked cast at every call site. */
export function isNodeOfKind<K extends NodeKind>(
  node: SceneNode,
  kind: K,
): node is Extract<SceneNode, { kind: K }> {
  return node.kind === kind;
}

/**
 * Read the style facets of a node as one value.
 *
 * Image and line nodes carry no `fill`, so the grouped view reports `"none"` for them rather than
 * inventing a colour the renderer would then have to ignore.
 */
export function nodeStyleOf(node: SceneNode): NodeStyle {
  return {
    fill: fillOf(node),
    stroke: "stroke" in node ? node.stroke : null,
    opacity: node.opacity,
    blendMode: node.blendMode ?? "normal",
    visible: node.visible,
    locked: node.locked,
  };
}

/**
 * Write the style facets of a node back, returning a new node.
 *
 * Only the facets the node actually has are written: asking to set `fill` on a line is a no-op
 * rather than a type error, because the properties panel shares one control set across kinds.
 */
export function applyNodeStyle(node: SceneNode, style: NodeStyle): SceneNode {
  switch (node.kind) {
    case "path": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "rect": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "ellipse": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "text": {
      return { ...withCommon(node, style), fill: style.fill };
    }
    case "line": {
      return { ...withCommon(node, style), stroke: style.stroke };
    }
    case "image":
    case "group":
    case "component": {
      return withCommon(node, style);
    }
  }
}

/**
 * Copy the facets every node kind shares.
 *
 * Generic in the node type so each `switch` branch keeps its narrowed type: spreading a union
 * directly would widen the result back to {@link SceneNode} and lose the discriminant.
 */
function withCommon<T extends SceneNode>(node: T, style: NodeStyle): T {
  return {
    ...node,
    opacity: style.opacity,
    blendMode: style.blendMode,
    visible: style.visible,
    locked: style.locked,
  };
}

function fillOf(node: SceneNode): Paint {
  switch (node.kind) {
    case "path":
    case "rect":
    case "ellipse":
    case "text": {
      return node.fill;
    }
    case "line":
    case "image":
    case "group":
    case "component": {
      return "none";
    }
  }
}
```

## 2. core：512 桶不可变表与只读代理视图

### `packages/core/src/model/node-table.ts`

```ts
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

/** The single empty table every new document starts from. */
export function createEmptyNodeTable(): NodeTable {
  return createNodeTable({});
}
```

### `packages/core/src/model/create-empty-document.ts`

```ts
/**
 * Construction of an empty document — the model's only "new file" primitive.
 *
 * This lives in `@stackits/core` (not in the service layer) because an empty document is a *model*
 * fact: it is the schema's own definition of "nothing yet". The service layer keeps the policy
 * (page presets, names, shell defaults) and calls this for the skeleton, so
 * `services.createDocument` cannot drift from the schema when the schema moves. S0-4.1a moved the
 * skeleton here for exactly that reason: schema v1 -> v2 changed the shape of an empty document and
 * there were two places building one.
 *
 * ## What "empty" means in schema v2
 *
 * One layer ("Layer 1") with an empty `childIds`, and an empty node table. The layer exists even
 * though nothing is in it, because the editor has no concept of a document without a layer: dropping
 * the first node needs a layer to drop it into, and creating one lazily would make "the document has
 * one layer" true only sometimes.
 *
 * ## Why the canvas is validated here
 *
 * A document whose canvas is `NaN` wide renders as a blank window with no error anywhere. The check
 * is deliberately a `RangeError` naming the field (`canvas.width`), not a `Diagnostic`: a call that
 * can never describe a page is a programming error, not a document-content problem (rule H).
 */

import type { CanvasInfo, DocumentModel, Layer } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

import { mintId } from "../ids.js";
import { createEmptyNodeTable } from "./node-table.js";

/** Optional identity for a new document; every field has a documented default. */
export interface CreateEmptyDocumentOptions {
  /**
   * Author-visible document name. Defaults to `"Untitled"`.
   *
   * A blank name is rejected rather than silently replaced, because the UI shows this value as the
   * window title and an empty one looks like a failed load.
   */
  readonly name?: string;
}

/**
 * Create an empty, schema-v2 document: one layer, no nodes.
 *
 * @param canvas - Page geometry. `width` and `height` must be finite and positive.
 * @param options - Optional document identity.
 * @returns A document with `schemaVersion: 2`, one layer named `"Layer 1"`, and an empty node table
 *          whose `view` still compares equal to `{}` for plain-record readers.
 * @throws RangeError when a canvas dimension is not a positive finite number, or the name is blank.
 */
export function createEmptyDocument(
  canvas: CanvasInfo,
  options: CreateEmptyDocumentOptions = {},
): DocumentModel {
  assertPositive(canvas.width, "canvas.width");
  assertPositive(canvas.height, "canvas.height");

  const name = options.name ?? "Untitled";
  if (name.trim().length === 0) {
    throw new RangeError("document name must not be blank");
  }

  const layer: Layer = {
    id: mintId("layer"),
    name: "Layer 1",
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: [],
  };

  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: mintId("doc"),
    name,
    // Copied verbatim rather than rebuilt: a canvas the caller supplied must come back identical,
    // optional `unit` included. Normalising it here would silently change `createDocument`'s return
    // value (callers compare the canvas they passed in), and "absent means `DEFAULT_UNIT`" is already
    // the type's documented rule — the writer is where a concrete unit gets stamped.
    canvas: { ...canvas },
    layers: [layer],
    nodes: createEmptyNodeTable().view,
    // No reusable definitions or assets yet; both are required so every document states them
    // explicitly rather than relying on a reader's default.
    components: {},
    assets: {},
  };
}

/**
 * Reject a number that cannot describe a page.
 *
 * @param value - The number to check.
 * @param field - Dotted field name, used in the message so the caller can find the argument.
 */
export function assertPositive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${field} must be a positive finite number, received ${String(value)}`);
  }
}
```

### `packages/core/src/index.ts`

```ts
/**
 * @stackits/core
 *
 * The document model's operations: identity, traversal, and (later) structural editing.
 * Pure functions only — no renderer, no DOM, no I/O.
 *
 * Architecture rule: this package must NOT depend on `@stackits/renderer`, and does not.
 */

export * from "./ids.js";
export * from "./model/create-empty-document.js";
export * from "./model/node-table.js";
export * from "./shortcuts.js";
export * from "./traversal.js";
```

## 3. 命令快路径：表命中走 O(1)，普通 Record 回退

### `packages/shared-types/src/commands.ts`

```ts
/**
 * Command and history (architecture rule 5: every edit is undoable).
 *
 * A command is a *description* of an edit, not a snapshot: it can apply itself to a document and
 * revert that same edit later. This is what makes undo cheap on a 200k-node document — reverting a
 * move re-writes one node instead of restoring a 50 MB copy of the whole document.
 *
 * Commands are pure: `apply` and `revert` take a document and return a new one. Side effects
 * (persisting, logging, notifying the renderer) belong to the service layer that drives them.
 */

import type { DocumentModel, NodeId } from "./document.js";
import { readNodeTable } from "./document.js";
import type { Matrix } from "./matrix.js";

/** Stable identifier for a command instance, so history entries can be referenced and merged. */
export type CommandId = string;

/**
 * A reversible edit.
 *
 * `apply`/`revert` must be total: applying an already-applied command, or reverting one that was
 * never applied, must not corrupt the document. The history stack guarantees the order, but
 * replay and collaboration will not, so the implementations assert their own preconditions.
 *
 * @typeParam TDocument The edited document type. Defaults to {@link DocumentModel}; the generic
 * keeps the type usable for previews that edit a derived structure before the real document exists.
 */
export interface Command<TDocument = DocumentModel> {
  /** Identity of this command, stable across `apply`/`revert`. */
  readonly id: CommandId;
  /** Human-readable label for the undo menu ("Move 3 nodes", "Simplify path"). */
  readonly label: string;
  /**
   * Merge key. Two consecutive commands with the same key may be folded into one history entry —
   * dragging a slider should produce one undo step, not forty.
   */
  readonly mergeKey: string;
  /** Apply the edit. Must be deterministic and side-effect free. */
  apply(document: TDocument): TDocument;
  /** Undo the edit, restoring the document to its pre-`apply` value. */
  revert(document: TDocument): TDocument;
  /**
   * Fold `next` into this command when both share a merge key.
   *
   * Return `null` when the two cannot be merged (different targets, incompatible kinds); the
   * history then keeps both entries. Implementations must not mutate either command.
   */
  merge?(next: Command<TDocument>): Command<TDocument> | null;
}

/** Why an undo or redo did nothing. Used by the UI to explain a disabled control. */
export type HistoryRejection = "empty-undo" | "empty-redo" | "reentrant";

/** Outcome of an undo/redo request. */
export interface HistoryResult<TDocument> {
  readonly ok: boolean;
  readonly document: TDocument;
  /** Present only when `ok` is false. */
  readonly reason?: HistoryRejection;
  /** The command that was undone or redone, when `ok` is true. */
  readonly command?: Command<TDocument>;
}

/** Listener notified after every committed change. */
export type HistoryListener<TDocument> = (document: TDocument) => void;

/** Options for {@link History}. */
export interface HistoryOptions {
  /** Maximum number of undo entries retained; oldest entries are dropped first. Default `200`. */
  readonly limit?: number;
}

const DEFAULT_LIMIT = 200;

/**
 * An undo/redo stack driving one document.
 *
 * The stack holds commands, and the current document value is kept alongside them so `undo()` can
 * return the reverted document without the caller threading it manually. Listeners fire once per
 * committed change — including merges, so a merged slider drag produces exactly one notification.
 *
 * `execute` refuses re-entrant calls: a command that triggers another command would interleave the
 * stacks and leave `undo` pointing at the wrong document.
 */
export class History<TDocument = DocumentModel> {
  private readonly limit: number;
  private readonly listeners = new Set<HistoryListener<TDocument>>();
  private document: TDocument;
  private undoStack: Command<TDocument>[] = [];
  private redoStack: Command<TDocument>[] = [];
  private executing = false;

  public constructor(initial: TDocument, options: HistoryOptions = {}) {
    this.document = initial;
    this.limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  }

  /** The document as of the last committed change. */
  public get current(): TDocument {
    return this.document;
  }

  /** `true` when {@link undo} would do something. */
  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** `true` when {@link redo} would do something. */
  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Label of the edit {@link undo} would revert, or `null`. */
  public undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null;
  }

  /** Label of the edit {@link redo} would re-apply, or `null`. */
  public redoLabel(): string | null {
    return this.redoStack.at(-1)?.label ?? null;
  }

  /** Number of retained undo entries. */
  public get depth(): number {
    return this.undoStack.length;
  }

  /** Subscribe to committed changes. Returns an unsubscribe function. */
  public subscribe(listener: HistoryListener<TDocument>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Run a command and record it.
   *
   * @returns the document after the edit.
   * @throws Error when called re-entrantly from inside a command.
   */
  public execute(command: Command<TDocument>): TDocument {
    if (this.executing) {
      throw new Error(
        `History.execute is not re-entrant: command "${command.id}" ran while another command was still applying`,
      );
    }

    this.executing = true;
    let applied: TDocument;
    try {
      applied = command.apply(this.document);
    } finally {
      this.executing = false;
    }

    this.document = applied;
    this.pushUndo(command);
    // Any new edit invalidates the redo branch: keeping it would let `redo` replay an edit that
    // assumed a document state which no longer exists.
    this.redoStack = [];
    this.notify();
    return this.document;
  }

  /** Revert the most recent command. */
  public undo(): HistoryResult<TDocument> {
    const command = this.undoStack.pop();
    if (command === undefined) {
      return { ok: false, document: this.document, reason: "empty-undo" };
    }

    this.executing = true;
    try {
      this.document = command.revert(this.document);
    } finally {
      this.executing = false;
    }

    this.redoStack.push(command);
    this.notify();
    return { ok: true, document: this.document, command };
  }

  /** Re-apply the most recently undone command. */
  public redo(): HistoryResult<TDocument> {
    const command = this.redoStack.pop();
    if (command === undefined) {
      return { ok: false, document: this.document, reason: "empty-redo" };
    }

    this.executing = true;
    try {
      this.document = command.apply(this.document);
    } finally {
      this.executing = false;
    }

    this.pushUndo(command);
    this.notify();
    return { ok: true, document: this.document, command };
  }

  /**
   * Replace the document and discard both stacks.
   *
   * Used when a different file is opened: the old commands edit node ids that no longer exist, so
   * keeping them would make the first undo corrupt the new document.
   */
  public reset(document: TDocument): void {
    this.document = document;
    this.undoStack = [];
    this.redoStack = [];
    this.notify();
  }

  /**
   * Record a command, merging it into the previous entry when both share a merge key.
   *
   * Merging is what keeps a slider drag or a fifty-step nudge as ONE undo step. The limit is applied
   * after the push, so the stack never exceeds it even transiently.
   */
  private pushUndo(command: Command<TDocument>): void {
    const previous = this.undoStack.at(-1);
    if (previous?.merge !== undefined && previous.mergeKey === command.mergeKey) {
      const merged = previous.merge(command);
      if (merged !== null) {
        this.undoStack[this.undoStack.length - 1] = merged;
        return;
      }
    }

    this.undoStack.push(command);
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
  }

  /** Notify every subscriber with the current document. */
  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.document);
    }
  }
}

/**
 * A command that moves one node.
 *
 * Provided here as the reference implementation of {@link Command}: it shows the intended shape
 * (capture the old value, write the new one, swap on revert) so later commands do not invent their
 * own conventions. Node replacement is structural — the node object is replaced, never mutated, so
 * a reader that kept the old document sees a consistent value.
 */
export interface MoveNodeInput {
  /** Id of the node to move. */
  readonly nodeId: string;
  /** Transform the node had before the drag started. */
  readonly from: Matrix;
  /** Transform the node should have now. */
  readonly to: Matrix;
  /** Menu label; defaults to `"Move node"`. */
  readonly label?: string;
}

/**
 * A move command keeps both endpoints so consecutive moves of the same node can be merged.
 *
 * The extra fields are part of the public shape on purpose: merging reads the newest `to` from the
 * incoming command, and guessing it through a cast would hide a contract from the compiler.
 */
export interface MoveNodeCommand extends Command<DocumentModel> {
  readonly nodeId: string;
  readonly from: Matrix;
  readonly to: Matrix;
}

/**
 * Build a move command for one node.
 *
 * The transform is written as given; flattening is the caller's job (rule 3), because only the
 * caller knows the ancestor chain.
 */
export function createMoveNodeCommand(input: MoveNodeInput): MoveNodeCommand {
  const label = input.label ?? "Move node";

  // One node table entry is replaced; no ancestor is copied, and no sibling list is touched. When the
  // document was built by `@stackits/core`, its table copies one 512th of the keys (S0-4.1b, ADR
  // 0009); a document reconstructed from disk is a plain record and falls back to a full spread.
  // Substituting an unknown id is a no-op rather than an error: a command may outlive the node it
  // targets (redo after a delete that was undone in another order), and `commands` never invent
  // nodes.
  const replaceTransform = (document: DocumentModel, transform: Matrix): DocumentModel => {
    // `MoveNodeInput.nodeId` stays a plain string: it is a UI-facing input, and forcing callers to
    // brand every literal before calling would be noise. The table itself is keyed by `NodeId`, so the
    // single conversion lives here, at the boundary where a string becomes a lookup.
    const key = input.nodeId as NodeId;
    const previous = document.nodes[key];
    if (previous === undefined) return document;
    const table = readNodeTable(document.nodes);
    if (table !== null) {
      return { ...document, nodes: table.withNode(key, { ...previous, transform }).view };
    }
    return {
      ...document,
      nodes: { ...document.nodes, [key]: { ...previous, transform } },
    };
  };
  return {
    id: `move:${input.nodeId}`,
    label,
    mergeKey: `move:${input.nodeId}`,
    nodeId: input.nodeId,
    from: input.from,
    to: input.to,
    apply: (document) => replaceTransform(document, input.to),
    revert: (document) => replaceTransform(document, input.from),
    merge: (next) => {
      // A second move of the same node folds into this one: keep the original `from` and take the
      // newest `to`, so a drag of fifty steps is one undo. A different target cannot merge — the
      // `id` mismatch is what tells the two apart.
      if (!isMoveNodeCommand(next) || next.nodeId !== input.nodeId) return null;
      return createMoveNodeCommand({ ...input, to: next.to, label });
    },
  };
}

/**
 * Structural check so merging never trusts a cast.
 *
 * Exported because "a drag merges into one undo step" is part of what callers rely on, and a test
 * needs to read the merged endpoints without casting the result.
 */
export function isMoveNodeCommand(command: Command<DocumentModel>): command is MoveNodeCommand {
  return "nodeId" in command && "to" in command && "from" in command;
}
```

## 4. 遍历：免物化键的 forEach 与 O(1) 计数

### `packages/core/src/traversal.ts`

```ts
/**
 * Pure traversal helpers over the flattened document graph.
 *
 * Everything here is a pure function: it never mutates the document and never touches the DOM.
 * Services and the UI build their read models on top of these primitives.
 *
 * ## Why this is a graph walk, not a tree recursion
 *
 * Since schema v2 (ADR 0008) nodes live in ONE table (`DocumentModel.nodes`) and each parent holds
 * the ids of its children in paint order (`Layer.childIds`, `GroupNode.childIds`). Traversal is
 * therefore "follow ids through a table", which is what makes it iterative and cheap: no node
 * objects are copied, and a 200k-node file is a 200k-entry loop.
 *
 * Two consequences are load-bearing:
 *
 * - A missing id is *skipped*, never thrown on. Readers meet half-written and hostile files; a walk
 *   that throws would turn one dangling reference into "the editor cannot open this". Reporting is
 *   `validateDocument`'s job, not the traversal's.
 * - A cycle is cut by a visited set. `childIds` is authored data, so a corrupt file can reach a node
 *   twice; without the guard the walk would never terminate. Cutting at the second visit is the same
 *   answer the renderer needs (paint each node once).
 */

import type { Document, Layer, Mat2D, Node, NodeId, SceneNode } from "@stackits/shared-types";
import { multiply, readNodeTable } from "@stackits/shared-types";

/** A node together with the context needed to address it. */
export interface NodeHit {
  readonly node: Node;
  readonly layerId: string;
  /** Ancestor ids from the layer root down to (but excluding) `node`. */
  readonly ancestors: readonly NodeId[];
  /** Depth inside the layer: 0 for a direct child of the layer. */
  readonly depth: number;
  /** Matrix composed from the layer transform and every ancestor group. */
  readonly worldTransform: Mat2D;
}

/** A plain id-keyed node lookup; the runtime `NodeTable` capability is named in shared-types. */
export type NodeLookup = Readonly<Record<NodeId, SceneNode>>;

/**
 * Visit every stored node exactly once, without enumerating a plain-record copy.
 *
 * When `doc.nodes` is a core-built table this walks its buckets directly (no `ownKeys` on the
 * read-only Proxy, which would be O(N) per call). A document reconstructed from disk has no table
 * capability, so it falls back to `Object.entries` on the plain record.
 */
export function forEachDocumentNode(
  doc: Document,
  visit: (id: NodeId, node: SceneNode) => void,
): void {
  const table = readNodeTable(doc.nodes);
  if (table !== null) {
    table.forEach(visit);
    return;
  }
  for (const [id, node] of Object.entries(doc.nodes) as Array<[NodeId, SceneNode]>) {
    visit(id, node);
  }
}

/**
 * Depth-first walk over every node in the document, in paint order.
 *
 * Iterative rather than recursive: a 200k-node file can produce a chain deep enough to overflow the
 * JS stack, and rule 8 forbids anything that can stall the UI. Layer order is document order, so the
 * generator's output is exactly the order a renderer paints in.
 */
export function* walkNodes(doc: Document): Generator<NodeHit> {
  for (const layer of doc.layers) {
    yield* walkLayer(layer, doc.nodes);
  }
}

/**
 * Depth-first walk over a single layer's nodes.
 *
 * @param layer - The layer whose `childIds` seed the walk.
 * @param nodes - The document's node table; ids absent from it are skipped.
 */
export function* walkLayer(layer: Layer, nodes: NodeLookup): Generator<NodeHit> {
  const stack: Array<{
    readonly node: SceneNode;
    readonly ancestors: readonly NodeId[];
    readonly depth: number;
    readonly parentTransform: Mat2D;
  }> = [];

  // Push backwards so the first child is visited first: the stack is LIFO, and paint order is the
  // order the user sees.
  for (let index = layer.childIds.length - 1; index >= 0; index -= 1) {
    const id = layer.childIds[index];
    if (id === undefined) continue;
    const node = nodes[id];
    if (node === undefined) continue;
    stack.push({ node, ancestors: [], depth: 0, parentTransform: layer.transform });
  }

  const visited = new Set<string>();

  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    const { node, ancestors, depth, parentTransform } = entry;

    // A corrupt file can list one node under two parents, or under itself. Painting it once is both
    // what the renderer needs and what stops this loop from running forever.
    if (visited.has(node.id)) continue;
    visited.add(node.id);

    const worldTransform = multiply(parentTransform, node.transform);
    yield { node, layerId: layer.id, ancestors, depth, worldTransform };

    if (node.kind === "group") {
      const childAncestors = [...ancestors, node.id];
      for (let index = node.childIds.length - 1; index >= 0; index -= 1) {
        const childId = node.childIds[index];
        if (childId === undefined) continue;
        const child = nodes[childId];
        if (child === undefined) continue;
        stack.push({
          node: child,
          ancestors: childAncestors,
          depth: depth + 1,
          parentTransform: worldTransform,
        });
      }
    }
  }
}

/**
 * Find one node by id, or `null`.
 *
 * O(1): the table is exactly what the flat model buys. The hit still carries the world transform,
 * which is why this composes rather than returning a bare node.
 */
export function findNode(doc: Document, id: NodeId): NodeHit | null {
  if (doc.nodes[id] === undefined) return null;
  for (const hit of walkNodes(doc)) {
    if (hit.node.id === id) return hit;
  }
  return null;
}

/** Count nodes without materialising an array — safe on 200k-node documents. */
export function countNodes(doc: Document): number {
  let total = 0;
  for (const _ of walkNodes(doc)) total += 1;
  return total;
}

/**
 * Count the entries in the node table, reachable or not.
 *
 * `countNodes` walks the graph and therefore only sees what a `childIds` chain reaches; this sees
 * everything stored. The two disagreeing is a defect (an orphaned node), which is why both exist.
 */
export function countStoredNodes(doc: Document): number {
  const table = readNodeTable(doc.nodes);
  return table === null ? Object.keys(doc.nodes).length : table.size;
}

/** Collect every reachable id in the document; used by the uniqueness invariant check. */
export function collectNodeIds(doc: Document): NodeId[] {
  const ids: NodeId[] = [];
  for (const hit of walkNodes(doc)) ids.push(hit.node.id);
  return ids;
}

/**
 * Rule 9 invariant: ids are unique across the whole document, layers included.
 *
 * @returns The duplicated ids, empty when the document is valid.
 */
export function findDuplicateIds(doc: Document): NodeId[] {
  const seen = new Set<string>();
  const duplicates = new Set<NodeId>();

  for (const layer of doc.layers) {
    if (seen.has(layer.id)) duplicates.add(layer.id as NodeId);
    seen.add(layer.id);
  }

  // The table's keys cannot repeat, so a duplicate here can only mean a stored node whose key and
  // whose `id` field disagree — which is why both are checked. `forEachDocumentNode` keeps this
  // O(N) over buckets instead of materialising an entries array through the Proxy's `ownKeys`.
  forEachDocumentNode(doc, (key, node) => {
    if (key !== node.id) duplicates.add(node.id);
    if (seen.has(node.id)) duplicates.add(node.id);
    seen.add(node.id);
  });

  return [...duplicates];
}
```

## 5. 性能证据：patch 基准 CLI / 预算（报告由 pnpm bench:patch 生成，见 ADR 0008 与 docs/spike/README.md）

### `benchmarks/runner/suites/patch.mjs`

```js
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
```

### `benchmarks/runner/shared.mjs`

```js
/**
 * Shared constants and tiny helpers for the benchmark runner.
 *
 * Kept separate from `harness.mjs` so that suites can import the file-name map without pulling in
 * the measurement code (and so a suite never has to restate a file name that the gate also owns).
 *
 * @module benchmarks/runner/shared
 */

/**
 * Canonical derived-artifact file names, keyed by suite name.
 *
 * `bench:gate` reads exactly these files; renaming one here renames it everywhere.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const FILE_NAMES = Object.freeze({
  gen: "gen.json",
  parse: "parse.json",
  render: "render.json",
  patch: "patch-bench.json",
  gate: "gate.json",
});

/** Suite names the runner knows how to execute. */
export const SUITE_NAMES = Object.freeze(
  /** @type {const} */ (["gen", "parse", "render", "patch", "gate"]),
);

/**
 * Rounds a millisecond value to one third of a decimal place worth of noise (3 decimals).
 *
 * @param {number} value
 * @returns {number}
 */
export function roundMs(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * 1000) / 1000;
}

/**
 * Current timestamp as an ISO-8601 string.
 *
 * @returns {string}
 */
export function now() {
  return new Date().toISOString();
}

/**
 * Default fixture node counts, largest last so a partial run still exercises the big file.
 *
 * The 200 000 entry is the product ceiling from the story brief: if it regresses, the gate should
 * fail on the most representative input rather than on a toy one.
 *
 * @type {readonly number[]}
 */
export const DEFAULT_NODE_COUNTS = Object.freeze([1000, 20000, 200000]);
```

### `benchmarks/runner/cli.mjs`

```js
#!/usr/bin/env node
/**
 * Benchmark runner CLI.
 *
 * Usage:
 *   node benchmarks/runner/cli.mjs gen      # write fixtures into benchmarks/derived
 *   node benchmarks/runner/cli.mjs parse    # measure SVG parsing, record parse.json
 *   node benchmarks/runner/cli.mjs render   # measure draw-call emission, record render.json
 *   node benchmarks/runner/cli.mjs patch    # measure a single node edit, record patch.json
 *   node benchmarks/runner/cli.mjs gate     # evaluate recorded results against budgets
 *   node benchmarks/runner/cli.mjs all      # gen -> parse -> render -> patch -> gate
 *
 * Every subcommand exits non-zero on failure, so `pnpm bench:gate` is usable in CI as-is.
 *
 * The runner intentionally depends on nothing outside Node's standard library: it must run on a
 * fresh clone before `pnpm install`, and it must not drag a licensed benchmark suite into a
 * buyout-priced product (architecture rule 10).
 *
 * @module benchmarks/runner/cli
 */

import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runSuite, writeReport } from "./harness.mjs";
import { DEFAULT_NODE_COUNTS, FILE_NAMES } from "./shared.mjs";
import { runGate } from "./suites/gate.mjs";
import { generateFixtures } from "./suites/gen.mjs";
import { describeParseSuites } from "./suites/parse.mjs";
import { describePatchBaseline, describePatchSuites } from "./suites/patch.mjs";
import { describeRenderSuites } from "./suites/render.mjs";

const RUNNER_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(RUNNER_DIR, "..", "..");
const DERIVED_DIR = join(REPO_ROOT, "benchmarks", "derived");

/**
 * @param {string} message
 */
function log(message) {
  process.stdout.write(`[bench] ${message}\n`);
}

/**
 * Parses `--nodes=1000,20000` and `--iterations=3` style flags.
 *
 * @param {readonly string[]} argv
 * @returns {{ nodeCounts: readonly number[], iterations: number | undefined }}
 */
function parseFlags(argv) {
  /** @type {readonly number[]} */
  let nodeCounts = DEFAULT_NODE_COUNTS;
  /** @type {number | undefined} */
  let iterations;

  for (const arg of argv) {
    if (arg.startsWith("--nodes=")) {
      const parts = arg.slice("--nodes=".length).split(",");
      const parsed = parts.map((part) => Number.parseInt(part.trim(), 10));
      // Every part must be a positive integer. Filtering bad parts out instead would silently
      // benchmark fewer fixtures than the caller asked for: `pnpm` on Windows collapses
      // `--nodes=1000,20000` into one token, and dropping the remainder turned a two-fixture run
      // into a one-fixture run whose later `parse` failed on a missing file.
      if (parsed.some((value) => !Number.isInteger(value) || value <= 0)) {
        throw new RangeError(`--nodes must list positive integers, received "${arg}"`);
      }
      nodeCounts = parsed;
    } else if (arg.startsWith("--iterations=")) {
      const parsed = Number.parseInt(arg.slice("--iterations=".length), 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new RangeError(`--iterations must be a positive integer, received "${arg}"`);
      }
      iterations = parsed;
    } else {
      throw new RangeError(`unknown flag "${arg}"`);
    }
  }

  return { nodeCounts, iterations };
}

/**
 * @param {readonly number[]} nodeCounts
 * @returns {Promise<void>}
 */
async function commandGen(nodeCounts) {
  await mkdir(DERIVED_DIR, { recursive: true });
  const written = await generateFixtures({ derivedDir: DERIVED_DIR, nodeCounts, log });
  await writeReport(
    DERIVED_DIR,
    "gen",
    written.map((entry) => ({
      name: "gen",
      fixture: `fixture-${entry.nodes}.svg`,
      iterations: 1,
      unitCount: entry.nodes,
      unitLabel: "elements",
      latencyMs: { p50: 0, p95: 0, mean: 0, min: 0, max: 0 },
      throughputPerSecond: 0,
      recordedAt: new Date().toISOString(),
    })),
  );
  log(`wrote ${written.length} fixture file(s) and ${FILE_NAMES.gen}`);
}

/**
 * @param {"parse" | "render" | "patch"} suiteName
 * @param {{ nodeCounts: readonly number[], iterations: number | undefined }} flags
 * @returns {Promise<void>}
 */
async function commandMeasure(suiteName, flags) {
  const descriptors =
    suiteName === "parse"
      ? await describeParseSuites({
          derivedDir: DERIVED_DIR,
          nodeCounts: flags.nodeCounts,
          iterations: flags.iterations ?? 3,
        })
      : suiteName === "render"
        ? describeRenderSuites({
            nodeCounts: flags.nodeCounts,
            iterations: flags.iterations ?? 5,
          })
        : [
            ...describePatchSuites({
              nodeCounts: flags.nodeCounts,
              iterations: flags.iterations ?? 20,
            }),
            describePatchBaseline(
              flags.nodeCounts[flags.nodeCounts.length - 1] ?? 200000,
              flags.iterations ?? 20,
            ),
          ];

  /** @type {import("./harness.mjs").SuiteResult[]} */
  const results = [];
  for (const descriptor of descriptors) {
    const result = await runSuite(descriptor);
    results.push(result);
    log(
      `${result.name} ${result.fixture}: p50=${result.latencyMs.p50}ms ` +
        `p95=${result.latencyMs.p95}ms throughput=${result.throughputPerSecond}/${result.unitLabel}/s`,
    );
  }

  const target = await writeReport(DERIVED_DIR, suiteName, results);
  log(`recorded ${results.length} result(s) -> ${target}`);
}

/**
 * Evaluates recorded results and prints one line per check.
 *
 * @returns {Promise<number>} Process exit code.
 */
async function commandGate() {
  const { checks, skippedSuites, unbudgeted, failed, passed } = await runGate({
    derivedDir: DERIVED_DIR,
  });

  for (const suite of skippedSuites) {
    log(`skip suite ${suite}: no recorded result (run \`pnpm bench:${suite}\` first)`);
  }
  for (const entry of unbudgeted) {
    log(`skip ${entry}: no budget defined for this fixture size`);
  }
  for (const check of checks) {
    const verdict = check.passed ? "ok  " : "FAIL";
    const suffix = check.note === undefined ? "" : ` (${check.note})`;
    log(
      `${verdict} ${check.suite}/${check.fixture} ${check.metric}=${check.actual} ` +
        `budget=${check.budget}${suffix}`,
    );
  }

  if (checks.length === 0) {
    log("gate: no budgeted results recorded yet - nothing to enforce");
    return 0;
  }
  log(`gate: ${passed} passed, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

/**
 * Entry point.
 *
 * @param {readonly string[]} argv `process.argv.slice(2)`.
 * @returns {Promise<number>} Process exit code.
 */
export async function main(argv) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  switch (command) {
    case "gen":
      await commandGen(flags.nodeCounts);
      return 0;
    case "parse":
      await commandMeasure("parse", flags);
      return 0;
    case "render":
      await commandMeasure("render", flags);
      return 0;
    case "patch":
      await commandMeasure("patch", flags);
      return 0;
    case "gate":
      return commandGate();
    case "all":
      await commandGen(flags.nodeCounts);
      await commandMeasure("parse", flags);
      await commandMeasure("render", flags);
      await commandMeasure("patch", flags);
      return commandGate();
    case undefined:
      log(
        "usage: node benchmarks/runner/cli.mjs <gen|parse|render|patch|gate|all> [--nodes=...] [--iterations=...]",
      );
      return 1;
    default:
      log(`unknown command "${command}"`);
      return 1;
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(
        `[bench] failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
```

### `benchmarks/runner/suites/gate.mjs`

```js
/**
 * `bench:gate` — turns recorded benchmark results into pass/fail.
 *
 * The gate is deliberately separate from the suites: a suite records what happened, the gate
 * decides whether that is acceptable. Keeping them apart means a slow machine can re-record
 * (`pnpm bench:gen`) without silently loosening the budget for everyone.
 *
 * Budgets are p95 latency per fixture size rather than absolute totals, because the product
 * promise is interactive responsiveness ("200 000 nodes must stay editable"), not aggregate
 * throughput.
 *
 * @module benchmarks/runner/suites/gate
 */

import { readReport } from "../harness.mjs";

/**
 * @typedef {{ p50: number, p95: number, mean: number, min: number, max: number }} LatencyStats
 * @typedef {{
 *   name: string, fixture: string, iterations: number, unitCount: number, unitLabel: string,
 *   latencyMs: LatencyStats, throughputPerSecond: number, recordedAt: string,
 * }} SuiteResult
 * @typedef {{ suite: string, fixture: string, metric: string, actual: number, budget: number, passed: boolean, note?: string }} GateCheck
 */

/**
 * Budget table: `suite -> fixture -> metric -> ceiling`.
 *
 * Numbers are ceilings with headroom for CI noise; they are not targets. A regression that pushes
 * past them is a real signal, and a pass does not mean the code is fast — only that it has not
 * become decisively slower.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>}
 */
export const BUDGETS = Object.freeze({
  parse: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 25 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 250 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 2500 }),
  }),
  render: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 10 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 120 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 1200 }),
  }),
  // A single node edit must stay inside one 60 fps frame (~16 ms) and comfortably under the
  // story's 5 ms gate, even at the 200 000-node ceiling. The bucket table writes O(1) buckets
  // regardless of document size, so the same tight budget applies to every fixture.
  patch: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 5 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 5 }),
  }),
});

/**
 * Reads a dot-path metric such as `latencyMs.p95` from a suite result.
 *
 * @param {SuiteResult} result
 * @param {string} metric
 * @returns {number | null} Null when the metric does not exist (treated as a configuration error).
 */
export function readMetric(result, metric) {
  const parts = metric.split(".");
  /** @type {unknown} */
  let cursor = result;
  for (const part of parts) {
    if (typeof cursor !== "object" || cursor === null || !(part in cursor)) {
      return null;
    }
    cursor = /** @type {Record<string, unknown>} */ (cursor)[part];
  }
  return typeof cursor === "number" ? cursor : null;
}

/**
 * Evaluates one recorded suite result against the budget table.
 *
 * Returns `null` when there is no budget for this suite/fixture pair. That is a skip, not a
 * failure: fixtures are selectable (`--nodes=...`), so running the benchmark on an ad-hoc size is
 * legitimate and must not red the gate. It is *not* silent - the caller reports each skip.
 *
 * A suite that *has* a budget table but whose metric is missing from the recorded file is a genuine
 * failure: it means the result file was hand-edited or truncated.
 *
 * @param {SuiteResult} result
 * @returns {GateCheck[] | null} Null when this suite/fixture pair is unbudgeted.
 */
export function evaluateResult(result) {
  const fixtureBudgets = BUDGETS[result.name]?.[result.fixture];
  if (fixtureBudgets === undefined) {
    return null;
  }
  /** @type {GateCheck[]} */
  const checks = [];
  for (const [metric, budget] of Object.entries(fixtureBudgets)) {
    const actual = readMetric(result, metric);
    if (actual === null) {
      checks.push({
        suite: result.name,
        fixture: result.fixture,
        metric,
        actual: 0,
        budget,
        passed: false,
        note: `metric "${metric}" is missing from the recorded result`,
      });
      continue;
    }
    checks.push({
      suite: result.name,
      fixture: result.fixture,
      metric,
      actual,
      budget,
      passed: actual <= budget,
    });
  }
  return checks;
}

/**
 * Evaluates every recorded suite in `derivedDir`.
 *
 * Two kinds of absence are reported separately, and neither is a failure:
 *
 * - the suite never ran (whole file missing) -> `skippedSuites`
 * - the suite ran but this fixture has no budget -> `unbudgeted`, since `--nodes=` makes ad-hoc
 *   sizes a normal thing to measure
 *
 * A gate that reds on "nothing measured yet" trains people to ignore it, which is worse than a
 * gate that says exactly what it did not check.
 *
 * @param {{ derivedDir: string, suites?: readonly string[] }} options
 * @returns {Promise<{
 *   checks: GateCheck[],
 *   skippedSuites: string[],
 *   unbudgeted: string[],
 *   failed: number,
 *   passed: number,
 * }>}
 */
export async function runGate({ derivedDir, suites = ["parse", "render", "patch"] }) {
  /** @type {GateCheck[]} */
  const checks = [];
  /** @type {string[]} */
  const skippedSuites = [];
  /** @type {string[]} */
  const unbudgeted = [];

  for (const suite of suites) {
    const report = await readReport(derivedDir, suite);
    if (report === null || report.results.length === 0) {
      skippedSuites.push(suite);
      continue;
    }
    for (const result of report.results) {
      const evaluated = evaluateResult(result);
      if (evaluated === null) {
        unbudgeted.push(`${result.name}/${result.fixture}`);
        continue;
      }
      checks.push(...evaluated);
    }
  }

  const failed = checks.filter((check) => !check.passed).length;
  return { checks, skippedSuites, unbudgeted, failed, passed: checks.length - failed };
}
```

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
    "test:web": "vitest run --config vitest.web.config.ts",
    "test:all": "pnpm test && pnpm test:web",
    "typecheck:test": "tsc -p tsconfig.test.json --noEmit",
    "test:watch": "vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "bench": "node benchmarks/runner/cli.mjs all",
    "bench:gen": "node benchmarks/files/generate.mjs && node benchmarks/files/count-nodes.mjs --check && node benchmarks/runner/cli.mjs gen",
    "bench:parse": "node benchmarks/runner/cli.mjs parse",
    "bench:parse:native": "cargo bench -p stackits-parser --bench parse-svg-bench",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:patch": "node benchmarks/runner/cli.mjs patch",
    "bench:gate": "node benchmarks/runner/cli.mjs gate",
    "depcheck:arch": "node scripts/depcheck-arch.mjs",
    "verify": "pnpm lint && pnpm format:check && pnpm depcheck:arch && pnpm -r build && pnpm typecheck:test && pnpm typecheck:web && pnpm test && pnpm test:web",
    "clean": "node scripts/clean.mjs",
    "bundle:story": "node scripts/bundle-story.mjs",
    "bundle:story:s0-1-2": "node scripts/bundle-story-s0-1-2.mjs",
    "bundle:story:s0-1-3": "node scripts/bundle-story-s0-1-3.mjs",
    "bundle:story:s0-2-1": "node scripts/bundle-story-s0-2-1.mjs",
    "bundle:story:s0-7-1": "node scripts/bundle-story-s0-7-1.mjs",
    "bundle:story:s0-1-4": "node scripts/bundle-story-s0-1-4.mjs",
    "bundle:story:s0-3-1": "node scripts/bundle-story-s0-3-1.mjs",
    "bundle:story:s0-6-1": "node scripts/bundle-story-s0-6-1.mjs",
    "bundle:story:s0-5-1": "node scripts/bundle-story-s0-5-1.mjs",
    "bundle:story:s0-4-1a": "node scripts/bundle-story-s0-4-1a.mjs",
    "bundle:story:s0-4-1b": "node scripts/bundle-story-s0-4-1b.mjs",
    "typecheck:web": "pnpm --filter @stackits/ui typecheck:web"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/node": "^26.6.11",
    "@vitejs/plugin-react": "^5.2.0",
    "dependency-cruiser": "^18.9.0",
    "eslint": "^10.16.0",
    "eslint-config-prettier": "^10.1.9",
    "globals": "^17.15.0",
    "jsdom": "^27.4.0",
    "prettier": "^3.10.2",
    "typescript": "^5.9.3",
    "typescript-eslint": "^8.74.0",
    "vitest": "^5.1.2"
  }
}
```

## 6. 单测：表语义、快路径与双路径遍历

### `packages/core/test/node-table.test.ts`

```ts
import { describe, expect, it } from "vitest";

import type { CanvasInfo, NodeId, RectNode, SceneNode } from "@stackits/shared-types";
import {
  createMoveNodeCommand,
  IDENTITY,
  NODE_TABLE,
  readNodeTable,
  fromTranslation,
} from "@stackits/shared-types";

import { createEmptyDocument } from "../src/model/create-empty-document.js";
import {
  BUCKET_COUNT,
  bucketIndex,
  createEmptyNodeTable,
  createNodeTable,
} from "../src/model/node-table.js";
import { countStoredNodes, forEachDocumentNode } from "../src/traversal.js";

const CANVAS: CanvasInfo = { width: 800, height: 600, background: null };
const emptyDoc = () => createEmptyDocument(CANVAS);

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

describe("node-table/bucketIndex", () => {
  it("maps every id into the bucket range deterministically", () => {
    for (let i = 0; i < 2000; i += 1) {
      const id = `node_${i.toString(36)}`;
      const index = bucketIndex(id);
      expect(Number.isInteger(index)).toBe(true);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(BUCKET_COUNT);
      expect(bucketIndex(id)).toBe(index);
    }
  });

  it("distributes ids across many buckets (no degenerate hash)", () => {
    const used = new Set<number>();
    for (let i = 0; i < 20000; i += 1) used.add(bucketIndex(`node_${i}`));
    expect(used.size).toBeGreaterThan(BUCKET_COUNT * 0.9);
  });
});

describe("node-table/createNodeTable", () => {
  it("exposes a flat view equal to the source record", () => {
    const a = rect("a");
    const b = rect("b");
    const record: Record<NodeId, SceneNode> = { [a.id]: a, [b.id]: b };
    const table = createNodeTable(record);
    expect(table.size).toBe(2);
    expect(table.view[a.id]).toBe(a);
    expect(table.view[b.id]).toBe(b);
    expect(table.has(a.id)).toBe(true);
    expect(table.has("missing" as NodeId)).toBe(false);
    expect(table.get("missing" as NodeId)).toBeUndefined();
    expect(Object.keys(table.view).sort()).toEqual(["a", "b"]);
  });

  it("the view serialises like a plain record, without leaking the capability symbol", () => {
    const table = createNodeTable({ [rect("a").id]: rect("a") });
    expect(JSON.parse(JSON.stringify(table.view))).toEqual({
      a: expect.objectContaining({ id: "a", kind: "rect" }),
    });
    expect(Object.getOwnPropertySymbols(table.view)).toEqual([]);
  });

  it("an empty table's view is structurally equal to {}", () => {
    expect(createEmptyNodeTable().view).toEqual({});
    expect(emptyDoc().nodes).toEqual({});
  });
});

describe("node-table/immutability", () => {
  it("withNode returns a new table and leaves the original valid", () => {
    const a = rect("a");
    const original = createNodeTable({ [a.id]: a });
    const next = original.withNode(a.id, { ...a, opacity: 0.5 });

    expect(next).not.toBe(original);
    expect(original.size).toBe(1);
    expect(next.size).toBe(1);
    expect(original.get(a.id)?.opacity).toBe(1);
    expect(next.get(a.id)?.opacity).toBe(0.5);
    expect(original.view[a.id]?.opacity).toBe(1);
  });

  it("withNode on a new id increments size; withoutNode on a missing id is a no-op", () => {
    const original = createEmptyNodeTable();
    const withA = original.withNode("a" as NodeId, rect("a"));
    expect(withA.size).toBe(1);
    expect(original.size).toBe(0);
    expect(withA.withoutNode("missing" as NodeId)).toBe(withA);
    const removed = withA.withoutNode("a" as NodeId);
    expect(removed.size).toBe(0);
    expect(removed.get("a" as NodeId)).toBeUndefined();
  });

  it("the view rejects writes instead of silently corrupting a shared bucket", () => {
    const table = createNodeTable({ [rect("a").id]: rect("a") });
    expect(() => {
      // Intentionally exercise the runtime guard; the contract types the view as Readonly.
      (table.view as Record<string, SceneNode>)["a"] = rect("a");
    }).toThrow(TypeError);
    expect(() => {
      delete (table.view as Record<string, SceneNode>)["a"];
    }).toThrow(TypeError);
  });

  it("forEach visits every stored node exactly once", () => {
    const nodes = Array.from({ length: 5000 }, (_, i) => rect(`n${i}`));
    const record: Record<NodeId, SceneNode> = {};
    for (const node of nodes) record[node.id] = node;
    const seen: string[] = [];
    createNodeTable(record).forEach((id, node) => {
      seen.push(id);
      expect(node.id).toBe(id);
    });
    expect(seen.sort()).toEqual(nodes.map((n) => n.id).sort());
  });
});

describe("node-table/capability detection", () => {
  it("readNodeTable finds the capability on a table view and returns null for a plain record", () => {
    const table = createNodeTable({ [rect("a").id]: rect("a") });
    expect(readNodeTable(table.view)).toBe(table);
    expect(readNodeTable({ [rect("b").id]: rect("b") })).toBeNull();
    expect(readNodeTable(emptyDoc().nodes)).not.toBeNull();
    expect(NODE_TABLE in table.view).toBe(true);
    expect(NODE_TABLE in { [rect("b").id]: rect("b") }).toBe(false);
  });
});

describe("node-table/moveNode fast path", () => {
  it("rewrites through the table without touching siblings, for both table and plain records", () => {
    const a = rect("a");
    const b = rect("b");
    const record: Record<NodeId, SceneNode> = { [a.id]: a, [b.id]: b };
    const command = createMoveNodeCommand({
      nodeId: "a",
      from: IDENTITY,
      to: fromTranslation(25, -10),
    });

    const fromTable = command.apply({
      ...emptyDoc(),
      nodes: createNodeTable(record).view,
    });
    expect(fromTable.nodes[a.id]?.transform).toEqual(fromTranslation(25, -10));
    expect(readNodeTable(fromTable.nodes)).not.toBeNull();
    expect(fromTable.nodes[b.id]).toBe(b);

    const fromPlain = command.apply({ ...emptyDoc(), nodes: record });
    expect(fromPlain.nodes[a.id]?.transform).toEqual(fromTranslation(25, -10));
    expect(readNodeTable(fromPlain.nodes)).toBeNull();
    expect(fromPlain.nodes[b.id]).toBe(b);
  });
});

describe("node-table/traversal", () => {
  it("countStoredNodes is O(1) on a table-backed document and correct on a plain record", () => {
    const nodes = Array.from({ length: 3000 }, (_, i) => rect(`n${i}`));
    const record: Record<NodeId, SceneNode> = {};
    for (const node of nodes) record[node.id] = node;
    const table = createNodeTable(record);
    const doc = { ...emptyDoc(), nodes: table.view };
    expect(countStoredNodes(doc)).toBe(3000);
    expect(countStoredNodes({ ...doc, nodes: record })).toBe(3000);
  });

  it("forEachDocumentNode walks a table without materialising keys, and falls back on plain records", () => {
    const a = rect("a");
    const b = rect("b");
    const record: Record<NodeId, SceneNode> = { [a.id]: a, [b.id]: b };
    const table = createNodeTable(record);
    const doc = { ...emptyDoc(), nodes: table.view };
    const seenTable: string[] = [];
    forEachDocumentNode(doc, (id) => seenTable.push(id));
    expect(seenTable.sort()).toEqual(["a", "b"]);

    const seenPlain: string[] = [];
    forEachDocumentNode({ ...doc, nodes: record }, (id) => seenPlain.push(id));
    expect(seenPlain.sort()).toEqual(["a", "b"]);
  });
});
```

### `packages/core/test/create-empty-document.test.ts`

```ts
import { describe, expect, it } from "vitest";

import { createEmptyDocument } from "@stackits/core";
import type { CanvasInfo } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

const CANVAS: CanvasInfo = { width: 180, height: 120, background: "#ffffff" };

describe("createEmptyDocument", () => {
  it("stamps the current schema version", () => {
    expect(createEmptyDocument(CANVAS).schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    // Pinned separately: if someone bumps DOCUMENT_SCHEMA_VERSION without an ADR, this line is where
    // the migration debate happens rather than silently in a fixture.
    expect(DOCUMENT_SCHEMA_VERSION).toBe(2);
  });

  it("creates exactly one visible, unlocked layer named Layer 1", () => {
    const doc = createEmptyDocument(CANVAS);

    expect(doc.layers).toHaveLength(1);
    const layer = doc.layers[0];
    expect(layer?.name).toBe("Layer 1");
    expect(layer?.visible).toBe(true);
    expect(layer?.locked).toBe(false);
    expect(layer?.transform).toEqual(IDENTITY);
    expect(layer?.childIds).toEqual([]);
  });

  it("starts with an empty node table rather than a missing one", () => {
    const doc = createEmptyDocument(CANVAS);

    // `{}` and `undefined` behave alike in a lookup but not in a JSON round-trip, and the writer
    // (S0-4.2) serialises `nodes` as an array — so an absent table would be a second code path.
    expect(doc.nodes).toEqual({});
    expect(doc.components).toEqual({});
    expect(doc.assets).toEqual({});
  });

  it("mints distinct document and layer ids on every call", () => {
    const first = createEmptyDocument(CANVAS);
    const second = createEmptyDocument(CANVAS);

    expect(first.id).not.toBe(second.id);
    expect(first.layers[0]?.id).not.toBe(second.layers[0]?.id);
    expect(first.id.startsWith("doc_")).toBe(true);
    expect(first.layers[0]?.id.startsWith("layer_")).toBe(true);
  });

  it("accepts a name and defaults to Untitled", () => {
    expect(createEmptyDocument(CANVAS).name).toBe("Untitled");
    expect(createEmptyDocument(CANVAS, { name: "Figure 2" }).name).toBe("Figure 2");
  });

  it("copies the canvas so later mutation of the argument cannot reach the document", () => {
    const canvas: CanvasInfo = { ...CANVAS };
    const doc = createEmptyDocument(canvas);
    canvas.width = 999;

    expect(doc.canvas.width).toBe(180);
    expect(doc.canvas).not.toBe(canvas);
  });

  it("keeps an absent unit absent instead of inventing one", () => {
    // 防错自检 C: a missing optional value must not be silently filled in. "Absent means the default
    // unit" is a documented rule of `CanvasInfo`; the writer stamps the concrete unit, not this
    // skeleton — filling it here would make `createDocument` return a canvas the caller never passed.
    expect(createEmptyDocument(CANVAS).canvas.unit).toBeUndefined();
    expect(createEmptyDocument({ ...CANVAS, unit: "mm" }).canvas.unit).toBe("mm");
  });

  it("rejects a non-positive or non-finite canvas size", () => {
    // 防错自检 C: zero, negative, NaN and Infinity are each a distinct way to be wrong, and all four
    // must fail loudly here rather than produce a document no renderer can lay out.
    const cases: readonly { readonly label: string; readonly canvas: CanvasInfo }[] = [
      { label: "zero width", canvas: { ...CANVAS, width: 0 } },
      { label: "negative width", canvas: { ...CANVAS, width: -10 } },
      { label: "NaN width", canvas: { ...CANVAS, width: Number.NaN } },
      { label: "Infinite height", canvas: { ...CANVAS, height: Number.POSITIVE_INFINITY } },
      { label: "negative height", canvas: { ...CANVAS, height: -1 } },
    ];

    for (const { label, canvas } of cases) {
      expect(() => createEmptyDocument(canvas), label).toThrowError(/canvas\.(width|height)/);
    }
  });

  it("rejects a blank name instead of storing whitespace", () => {
    expect(() => createEmptyDocument(CANVAS, { name: "" })).toThrowError(/blank/);
    expect(() => createEmptyDocument(CANVAS, { name: "   " })).toThrowError(/blank/);
  });
});
```

### `packages/core/test/traversal.test.ts`

```ts
import { describe, expect, it } from "vitest";

import {
  collectNodeIds,
  countNodes,
  countStoredNodes,
  findDuplicateIds,
  findNode,
  walkLayer,
  walkNodes,
} from "@stackits/core";
import type {
  Document,
  GroupNode,
  Layer,
  Mat2D,
  NodeId,
  RectNode,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

/**
 * Fixture builder for the flat model.
 *
 * Schema v2 has no nested children, so a fixture has to say two things separately: which parent a
 * node belongs to (`parentId`) and the order inside that parent (`childIds`). Doing that by hand in
 * every test is where a wrong fixture silently becomes a wrong assertion, so both halves are written
 * here from one call: `attach` records the id in the parent's `childIds` array and the node carries
 * the matching `parentId`. `build()` then puts everything in the table.
 *
 * The `childIds` arrays are mutated after the node is created. That is deliberate — the field is
 * `readonly` for consumers, and this builder is the one place that stands in for an editor that has
 * already appended the id.
 */
class Fixture {
  private readonly nodes: Record<string, SceneNode> = {};
  private readonly childIdsByParent = new Map<string, NodeId[]>();
  private sequence = 0;

  public rect(parentId: NodeId | null, transform: Mat2D = IDENTITY): RectNode {
    const node: RectNode = {
      id: this.nextId("rect"),
      kind: "rect",
      parentId,
      visible: true,
      locked: false,
      transform,
      opacity: 1,
      width: 10,
      height: 10,
      cornerRadius: 0,
      fill: "#000000",
      stroke: null,
    };
    return this.store(node);
  }

  public group(parentId: NodeId | null, transform: Mat2D = IDENTITY): GroupNode {
    const id = this.nextId("group");
    const node: GroupNode = {
      id,
      kind: "group",
      parentId,
      visible: true,
      locked: false,
      transform,
      opacity: 1,
      childIds: [],
    };
    this.store(node);
    this.childIdsByParent.set(id, []);
    return node;
  }

  /** Append an already-built node to a group's paint order. */
  public attach(parent: GroupNode, child: SceneNode): void {
    this.push(parent.id, child.id);
  }

  public layer(children: readonly SceneNode[] = [], transform: Mat2D = IDENTITY): Layer {
    const id = this.nextId("layer");
    this.childIdsByParent.set(id, []);
    for (const child of children) this.push(id, child.id);
    return {
      id,
      name: `Layer ${String(this.sequence)}`,
      visible: true,
      locked: false,
      transform,
      childIds: this.childIdsByParent.get(id) ?? [],
    };
  }

  /** Replace a group's `childIds` with the ids collected so far, then return it read-only. */
  public seal(): void {
    for (const [parentId, ids] of this.childIdsByParent) {
      const node = this.nodes[parentId];
      if (node === undefined || node.kind !== "group") continue;
      (node as { childIds: readonly NodeId[] }).childIds = ids;
    }
  }

  public document(layers: readonly Layer[]): Document {
    this.seal();
    return {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      id: "doc_fixture",
      name: "Fixture",
      canvas: { width: 100, height: 100, background: null },
      layers,
      nodes: this.nodes,
      components: {},
      assets: {},
    };
  }

  /** Put a node in the table without attaching it anywhere (an orphan). */
  public store<T extends SceneNode>(node: T): T {
    this.nodes[node.id] = node;
    return node;
  }

  private push(parentId: string, childId: NodeId): void {
    const ids = this.childIdsByParent.get(parentId);
    if (ids === undefined) throw new Error(`fixture parent ${parentId} is not a container`);
    ids.push(childId);
  }

  private nextId(kind: string): NodeId {
    this.sequence += 1;
    return `node_${kind}_${String(this.sequence)}` as NodeId;
  }
}

describe("traversal", () => {
  it("walks nodes depth-first in paint order", () => {
    const fixture = new Fixture();
    const first = fixture.rect(null);
    const second = fixture.rect(null);
    const doc = fixture.document([fixture.layer([first, second])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([first.id, second.id]);
  });

  it("visits a group before its children, and children in order", () => {
    const fixture = new Fixture();
    const childA = fixture.rect(null);
    const childB = fixture.rect(null);
    const parent = fixture.group(null);
    fixture.attach(parent, childA);
    fixture.attach(parent, childB);
    const tail = fixture.rect(null);
    const doc = fixture.document([fixture.layer([parent, tail])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([
      parent.id,
      childA.id,
      childB.id,
      tail.id,
    ]);
  });

  it("reports depth and ancestor chain", () => {
    const fixture = new Fixture();
    const inner = fixture.rect(null);
    const middle = fixture.group(null);
    const outer = fixture.group(null);
    fixture.attach(middle, inner);
    fixture.attach(outer, middle);
    const doc = fixture.document([fixture.layer([outer])]);

    const byId = new Map([...walkNodes(doc)].map((hit) => [hit.node.id as string, hit]));

    expect(byId.get(outer.id)?.depth).toBe(0);
    expect(byId.get(middle.id)?.depth).toBe(1);
    expect(byId.get(inner.id)?.depth).toBe(2);
    expect(byId.get(inner.id)?.ancestors).toEqual([outer.id, middle.id]);
  });

  it("composes layer and group transforms into a flattened world transform", () => {
    const fixture = new Fixture();
    const leaf = fixture.rect(null, fromTranslation(1, 0));
    const parent = fixture.group(null, fromTranslation(0, 2));
    fixture.attach(parent, leaf);
    const doc = fixture.document([fixture.layer([parent], fromTranslation(10, 0))]);

    const hit = findNode(doc, leaf.id);
    expect(hit).not.toBeNull();
    // Layer shifts +10 x, group shifts +2 y, leaf shifts +1 x.
    expect(hit?.worldTransform).toEqual([1, 0, 0, 1, 11, 2]);
    expect(hit?.layerId).toBe(doc.layers[0]?.id);
  });

  it("keeps the world transform equal to the node transform for a bare layer", () => {
    const fixture = new Fixture();
    const leaf = fixture.rect(null, fromTranslation(3, 4));
    const doc = fixture.document([fixture.layer([leaf])]);
    expect(findNode(doc, leaf.id)?.worldTransform).toEqual([1, 0, 0, 1, 3, 4]);
  });

  it("walks a single layer without touching the rest of the document", () => {
    const fixture = new Fixture();
    const included = fixture.rect(null);
    const excluded = fixture.rect(null);
    const target = fixture.layer([included]);
    const doc = fixture.document([target, fixture.layer([excluded])]);

    expect([...walkLayer(target, doc.nodes)].map((hit) => hit.node.id)).toEqual([included.id]);
    expect(countNodes(doc)).toBe(2);
  });

  it("returns null when the id is absent", () => {
    const fixture = new Fixture();
    const doc = fixture.document([fixture.layer([fixture.rect(null)])]);
    expect(findNode(doc, "node_missing" as NodeId)).toBeNull();
  });

  it("handles an empty document without throwing", () => {
    const fixture = new Fixture();
    const doc = fixture.document([]);
    expect([...walkNodes(doc)]).toEqual([]);
    expect(countNodes(doc)).toBe(0);
    expect(collectNodeIds(doc)).toEqual([]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("collects every node id once, including group ids", () => {
    const fixture = new Fixture();
    const a = fixture.rect(null);
    const b = fixture.rect(null);
    const parent = fixture.group(null);
    fixture.attach(parent, a);
    fixture.attach(parent, b);
    const doc = fixture.document([fixture.layer([parent])]);
    expect(collectNodeIds(doc)).toEqual([parent.id, a.id, b.id]);
    expect(new Set(collectNodeIds(doc)).size).toBe(3);
  });

  it("skips a childIds entry with no node in the table", () => {
    // A dangling reference is what a half-written file looks like. The walk must survive it: one
    // broken id may not cost the user the whole document.
    const fixture = new Fixture();
    const parent = fixture.group(null);
    const present = fixture.rect(parent.id);
    fixture.attach(parent, present);
    (parent as { childIds: readonly NodeId[] }).childIds = ["node_ghost" as NodeId, present.id];
    const doc = fixture.document([fixture.layer([parent])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([parent.id, present.id]);
  });

  it("visits a node once when a corrupt file puts it under two parents", () => {
    const fixture = new Fixture();
    const shared = fixture.rect(null);
    const left = fixture.group(null);
    const right = fixture.group(null);
    fixture.attach(left, shared);
    fixture.attach(right, shared);
    const doc = fixture.document([fixture.layer([left, right])]);

    expect(collectNodeIds(doc).filter((id) => id === shared.id)).toHaveLength(1);
  });

  it("stops on a cycle instead of looping forever", () => {
    // Hand-built on purpose: the builder cannot create this, and no other test would catch a missing
    // visited-set guard because every well-formed document terminates on its own.
    const fixture = new Fixture();
    const outer = fixture.group(null);
    const inner = fixture.group(outer.id);
    fixture.attach(outer, inner);
    (outer as { childIds: readonly NodeId[] }).childIds = [inner.id];
    (inner as { childIds: readonly NodeId[] }).childIds = [outer.id];
    const doc = fixture.document([fixture.layer([outer])]);

    expect(collectNodeIds(doc)).toEqual([outer.id, inner.id]);
  });

  it("counts stored nodes separately from reachable ones", () => {
    const fixture = new Fixture();
    const attached = fixture.rect(null);
    const orphan = fixture.rect(null);
    fixture.store(orphan);
    const doc = fixture.document([fixture.layer([attached])]);

    expect(countNodes(doc)).toBe(1);
    expect(countStoredNodes(doc)).toBe(2);
  });

  it("detects duplicated node references and duplicated layer ids", () => {
    const fixture = new Fixture();
    const duplicated = fixture.rect(null);
    const sharedLayer = fixture.layer([duplicated]);
    (sharedLayer as { childIds: readonly NodeId[] }).childIds = [duplicated.id, duplicated.id];
    const doc = fixture.document([sharedLayer, sharedLayer]);

    const duplicates = findDuplicateIds(doc);
    // The node id is listed once under two ids only if the layer repeats; the table cannot repeat a
    // key, so this asserts the *layer* duplication, which is what a copy-paste bug produces.
    expect(duplicates).toContain(sharedLayer.id as unknown as NodeId);
  });

  it("detects a table entry whose key disagrees with the node id", () => {
    const fixture = new Fixture();
    const node = fixture.rect(null);
    const doc = fixture.document([fixture.layer([node])]);
    const mismatched: Document = {
      ...doc,
      // The shape a bad writer produces: the key is one id, `node.id` another. Only this check can
      // see it, because the table itself has no way to express "two entries, one id".
      nodes: { ["node_alias" as NodeId]: node },
    };

    expect(findDuplicateIds(mismatched)).toContain(node.id);
  });

  it("reports no duplicates for a well-formed document", () => {
    const fixture = new Fixture();
    const parent = fixture.group(null);
    fixture.attach(parent, fixture.rect(parent.id));
    fixture.attach(parent, fixture.rect(parent.id));
    const doc = fixture.document([fixture.layer([parent])]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("survives a deeply nested chain without overflowing the stack", () => {
    const fixture = new Fixture();
    let node: SceneNode = fixture.rect(null);
    for (let depth = 0; depth < 2000; depth += 1) {
      const parent = fixture.group(null);
      fixture.attach(parent, node);
      node = parent;
    }
    const doc = fixture.document([fixture.layer([node])]);
    expect(countNodes(doc)).toBe(2001);
  });
});
```

### `packages/shared-types/test/commands.test.ts`

```ts
import { describe, expect, it } from "vitest";

import type { DocumentModel, Layer, RectNode, SceneNode } from "@stackits/shared-types";
import {
  createMoveNodeCommand,
  DOCUMENT_SCHEMA_VERSION,
  fromTranslation,
  History,
  IDENTITY,
  isMoveNodeCommand,
} from "@stackits/shared-types";

function rect(id: string, transform = IDENTITY, parentId: string | null = null): RectNode {
  return {
    id: id as RectNode["id"],
    kind: "rect",
    parentId: parentId as RectNode["id"] | null,
    visible: true,
    locked: false,
    transform,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

/**
 * Build a schema-v2 document from nodes in paint order.
 *
 * The table and the layer's `childIds` are derived from the same array, so a test can never
 * accidentally describe a node that exists but is unreachable, or a reference to a node that does
 * not exist (that shape is covered by `validateDocument`'s own tests, not here).
 */
function document(nodes: readonly SceneNode[]): DocumentModel {
  const table: Record<string, SceneNode> = {};
  for (const node of nodes) table[node.id] = node;

  const layer: Layer = {
    id: "layer-1",
    name: "Layer 1",
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: nodes.filter((node) => node.parentId === null).map((node) => node.id),
  };
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc-1",
    name: "Test",
    canvas: { width: 800, height: 600, background: null },
    layers: [layer],
    nodes: table as DocumentModel["nodes"],
    components: {},
    assets: {},
  };
}

/** Resolve a node by id, failing loudly: a silently missing node would make a test vacuously pass. */
function nodeById(doc: DocumentModel, id: string): SceneNode {
  const node = doc.nodes[id as SceneNode["id"]];
  if (node === undefined) throw new Error(`test document has no node ${id}`);
  return node;
}

/** The first node a renderer would paint in layer 0. */
function firstNode(doc: DocumentModel): SceneNode {
  const layer = doc.layers[0];
  if (layer === undefined) throw new Error("test document has no layer");
  const firstId = layer.childIds[0];
  if (firstId === undefined) throw new Error("test layer is empty");
  return nodeById(doc, firstId);
}

const MOVED = fromTranslation(25, -10);

describe("commands/createMoveNodeCommand", () => {
  it("applies the new transform", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.apply(document([rect("n1")]));
    expect(firstNode(after).transform).toEqual(MOVED);
  });

  it("reverts to the previous transform", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.revert(document([rect("n1", MOVED)]));
    expect(firstNode(after).transform).toEqual(IDENTITY);
  });

  it("does not mutate the node it replaces", () => {
    const node = rect("n1");
    const doc = document([node]);
    createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }).apply(doc);
    expect(node.transform).toEqual(IDENTITY);
  });

  it("leaves other nodes untouched", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const after = command.apply(document([rect("n1"), rect("n2")]));
    expect(nodeById(after, "n2").transform).toEqual(IDENTITY);
  });

  it("finds a node nested inside a group", () => {
    const group: SceneNode = {
      id: "g1" as SceneNode["id"],
      kind: "group",
      parentId: null,
      visible: true,
      locked: false,
      transform: IDENTITY,
      opacity: 1,
      childIds: ["deep" as SceneNode["id"]],
    };
    const command = createMoveNodeCommand({ nodeId: "deep", from: IDENTITY, to: MOVED });
    const after = command.apply(document([group, rect("deep", IDENTITY, "g1")]));
    const container = firstNode(after);
    expect(container.kind).toBe("group");
    // A group's children are reached through the table, exactly as a renderer reaches them: this is
    // the regression guard for "the table has the node but the lookup still goes through a tree".
    expect(nodeById(after, "deep").transform).toEqual(MOVED);
  });

  it("relabels when a label is supplied", () => {
    const command = createMoveNodeCommand({
      nodeId: "n1",
      from: IDENTITY,
      to: MOVED,
      label: "Nudge",
    });
    expect(command.label).toBe("Nudge");
  });

  it("defaults the label", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    expect(command.label).toBe("Move node");
  });

  it("uses the node id as its merge key", () => {
    const command = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    expect(command.mergeKey).toBe("move:n1");
  });

  it("merges a second move of the same node", () => {
    const first = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const second = createMoveNodeCommand({ nodeId: "n1", from: MOVED, to: IDENTITY });
    const merged = first.merge?.(second);
    expect(merged).not.toBeNull();
    if (merged === null || merged === undefined) return;
    // The narrowed type is what lets the test read the endpoints; without `isMoveNodeCommand`
    // exported this assertion would need a cast, which is exactly what the merge logic avoids.
    expect(isMoveNodeCommand(merged)).toBe(true);
    if (!isMoveNodeCommand(merged)) return;
    expect(merged.from).toEqual(IDENTITY);
    expect(merged.to).toEqual(IDENTITY);
  });

  it("refuses to merge a move of a different node", () => {
    const first = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED });
    const second = createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED });
    expect(first.merge?.(second)).toBeNull();
  });
});

describe("commands/History", () => {
  it("starts at the initial document with an empty stack", () => {
    const history = new History(document([]));
    expect(history.depth).toBe(0);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });

  it("reports no undo label on an empty stack", () => {
    expect(new History(document([])).undoLabel()).toBeNull();
  });

  it("reports no redo label on an empty stack", () => {
    expect(new History(document([])).redoLabel()).toBeNull();
  });

  it("applies a command and grows the stack", () => {
    const history = new History(document([rect("n1")]));
    const after = history.execute(
      createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }),
    );
    expect(firstNode(after).transform).toEqual(MOVED);
    expect(history.depth).toBe(1);
    expect(history.canUndo()).toBe(true);
  });

  it("exposes the undo label of the newest command", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(history.undoLabel()).toBe("Move node");
  });

  it("undoes back to the original document", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    const result = history.undo();
    expect(result.ok).toBe(true);
    expect(firstNode(result.document).transform).toEqual(IDENTITY);
    expect(history.canRedo()).toBe(true);
  });

  it("redoes an undone command", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    const result = history.redo();
    expect(result.ok).toBe(true);
    expect(firstNode(result.document).transform).toEqual(MOVED);
  });

  it("refuses to undo an empty stack", () => {
    const result = new History(document([])).undo();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("empty-undo");
  });

  it("refuses to redo an empty stack", () => {
    const result = new History(document([])).redo();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("empty-redo");
  });

  it("drops the redo branch when a new edit arrives", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: IDENTITY }));
    expect(history.canRedo()).toBe(false);
  });

  it("merges consecutive moves of the same node into one entry", () => {
    const history = new History(document([rect("n1")]));
    const step = createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: fromTranslation(1, 0) });
    const finish = createMoveNodeCommand({
      nodeId: "n1",
      from: fromTranslation(1, 0),
      to: fromTranslation(2, 0),
    });
    history.execute(step);
    history.execute(finish);
    expect(history.depth).toBe(1);
    const undone = history.undo();
    expect(firstNode(undone.document).transform).toEqual(IDENTITY);
  });

  it("keeps moves of different nodes as separate entries", () => {
    const history = new History(document([rect("n1"), rect("n2")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.execute(createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED }));
    expect(history.depth).toBe(2);
  });

  it("enforces the configured limit by dropping the oldest entries", () => {
    const history = new History(document([rect("n1"), rect("n2")]), { limit: 2 });
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.execute(createMoveNodeCommand({ nodeId: "n2", from: IDENTITY, to: MOVED }));
    history.execute(
      createMoveNodeCommand({ nodeId: "n1", from: MOVED, to: fromTranslation(1, 1) }),
    );
    expect(history.depth).toBe(2);
  });

  it("notifies subscribers on execute", () => {
    const history = new History(document([rect("n1")]));
    const seen: DocumentModel[] = [];
    history.subscribe((doc) => {
      seen.push(doc);
    });
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(seen).toHaveLength(1);
    const latest = seen[0];
    if (latest === undefined) throw new Error("subscriber was never called");
    expect(firstNode(latest).transform).toEqual(MOVED);
  });

  it("stops notifying after unsubscribe", () => {
    const history = new History(document([rect("n1")]));
    let calls = 0;
    const unsubscribe = history.subscribe(() => {
      calls += 1;
    });
    unsubscribe();
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    expect(calls).toBe(0);
  });

  it("resets the document and clears both stacks", () => {
    const history = new History(document([rect("n1")]));
    history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
    history.undo();
    history.reset(document([]));
    expect(history.depth).toBe(0);
    expect(history.canRedo()).toBe(false);
    expect(history.current.layers).toHaveLength(1);
  });

  it("throws when a command executes the history re-entrantly", () => {
    const history = new History(document([rect("n1")]));
    const bad = {
      id: "bad",
      label: "Bad",
      mergeKey: "bad",
      apply: (doc: DocumentModel): DocumentModel => {
        history.execute(createMoveNodeCommand({ nodeId: "n1", from: IDENTITY, to: MOVED }));
        return doc;
      },
      revert: (doc: DocumentModel): DocumentModel => doc,
    };
    expect(() => history.execute(bad)).toThrow(/not re-entrant/);
  });

  it("keeps the document unchanged when a command throws", () => {
    const history = new History(document([rect("n1")]));
    const before = history.current;
    const failing = {
      id: "boom",
      label: "Boom",
      mergeKey: "boom",
      apply: (): DocumentModel => {
        throw new Error("command failed");
      },
      revert: (doc: DocumentModel): DocumentModel => doc,
    };
    expect(() => history.execute(failing)).toThrow("command failed");
    expect(history.current).toBe(before);
    expect(history.depth).toBe(0);
  });
});
```

## 7. 设计记录与调研留档

### `docs/adr/0008-flat-node-table.md`

```markdown
# ADR 0008 — 文档模型改为分桶扁平表（schemaVersion 2）

- **Status:** Accepted (S0-4.1a)
- **Supersedes:** S0-1.2 的嵌套树模型（`GroupNode.children` / `Layer.children`）。
  **Relates to:** ADR 0001（monorepo 边界）、ADR 0005（契约分层）、ADR 0006（`FlatNode.kind` 保持 String）。
- **编号说明：** Story 指定的编号是 0008，未被占用，按原编号入库，无偏离。

## Context

V0.1 §7.1 的设计是扁平 `nodes` 表，但 S0-1.2 实装成了嵌套树：`GroupNode.children: SceneNode[]`、
`Layer.children: SceneNode[]`，节点只存在于其父节点的数组里。这条路线在 S0-4.1 前置调研中被实测否决。

S0-4.1 前置调研的实测数据（20 万节点，同一台机器、同一 Node 进程）：

| 结构                                        | `addNode` / `removeNode` 耗时          | 相对 5ms 门禁 |
| ------------------------------------------- | -------------------------------------- | ------------- |
| 朴素 spread 扁平表（每次拷贝整个 `Record`） | 158ms                                  | 超 31 倍      |
| 分桶扁平表（512 桶）                        | 0.11ms（**调研快速原型数据，非实装**） | 余量约 30 倍  |

> **测量口径修订（S0-4.1b 新增）**：表中 0.11ms 来自 S0-4.1 前置调研的快速原型，不是入库实现的数据。S0-4.1b 实装后必须重跑 20 万节点实测，结果写入 `benchmarks/derived/patch-bench.json`，届时以实装数据为准；在实测落盘前，本 ADR 不声明"改完就达标"。
> 朴素扁平表之所以慢，是因为每次结构变更都要复制 20 万条键（`{ ...nodes, [id]: node }`）。
> 分桶表的做法是：把 id 哈希到 512 个桶之一，桶内是一个小 `Record`，结构变更只复制**一个桶**
> （平均 390 条键）。视觉上仍是"按 id 查表"，代价却从 O(N) 降到 O(N/512)。

嵌套树还有第二个问题：任一祖先的 `children` 变化都会让该 subtree 的所有引用失效，
命令系统的"只改一处"（`packages/shared-types/src/commands.ts` 的 `createMoveNodeCommand`）
在树上做不到——它必须重建整条祖先链。

## Decision

1. **`DocumentModel.nodes` 是扁平表**：`Readonly<Record<NodeId, SceneNode>>`，每个节点恰好出现一次，
   以自身 id 为键。类型层允许 `Record`，**实现层**由 `packages/core` 提供 512 桶分桶表（S0-4.1b）。
   桶结构不进入持久化格式，也不出现在任何公共类型里——它是一个性能实现细节，不是契约。

2. **`children` 删除，改为 `childIds`。** `GroupNode` 与 `Layer` 都持有 `childIds: readonly NodeId[]`。
   顺序即 zIndex：`childIds` 的下标就是绘制次序，不再有独立的 `zIndex` 字段。这消除了
   "数组顺序与 zIndex 不一致"这一类无法表示的错误状态。

3. **`SceneNode.parentId: NodeId | null`。** 父关系在两个方向都写：节点自己有 `parentId`，
   父节点的 `childIds` 里有它的 id。冗余是刻意的——向上走一步是 O(1)，不用扫描整张表。
   代价是两处可能不一致，因此 `validateDocument`（S0-4.1）必须把"`parentId` 与 `childIds` 不符"
   报成结构化错误，而不是假设它们一致。

4. **落盘时摊平为数组**（S0-4.2 实现）：`.stackits` 的 `document.json` 里 `nodes` 是
   `SceneNode[]`，不是 `Record`、更不是桶。理由：JSON 的数组顺序无关紧要，而 `Record` 的键集合
   会让"哪些桶存在"变成格式的一部分——那正是第 1 条要避免的。读取时按 `id` 重建表，绘制顺序
   完全由 `childIds` 决定，与数组顺序无关。

5. **`schemaVersion` 从 1 升到 2，拒绝而非迁移。** M0 期间没有任何已发布的
   `.stackits` 文件，写迁移代码等于为不存在的用户数据写分支，且这段分支永远无法被真实数据验证。
   读到 `schemaVersion !== 2` 时返回稳定错误码 `PROJECT_VERSION_UNSUPPORTED`
   （TS `packages/shared-types/src/contracts/error-codes.ts` ⇄ Rust `crates/contracts/src/error_codes.rs`），
   由 UI 提示"此文件由更新的版本创建"。真需要迁移时再开 Story 补，届时会有一份真实的 v1 样本可测。

6. **`SceneNode` 这个类型名不改**（不加 `FlatSceneNode` 别名）。Story 允许"重命名或新增"，
   但重命名会让 6 个消费方与 6 个测试文件的改动静默扩大，且 `SceneNode` 在"扁平表"语境下
   依然是准确的（它就是场景里的一个节点，只是不再拥有孩子数组）。新增别名只会留下两个名字。

## 与 V0.1 §7.1 的差异

| V0.1 §7.1 说法                     | 实际落地                             | 理由                                            |
| ---------------------------------- | ------------------------------------ | ----------------------------------------------- |
| 扁平 `nodes` 表                    | 扁平 `nodes` 表 + 512 桶实现         | 一致；补上实现层                                |
| `children` 表达层级                | `childIds` + `parentId` 双向         | 树无法只改一处，且顺序与 zIndex 可自相矛盾      |
| `zIndex` 字段                      | 无独立字段，`childIds` 下标即 zIndex | 消除不可表示的错误状态                          |
| `styleVars` / `meta.formatVersion` | 不引入                               | V0.1 超前设计，M0 无消费方；`meta` 包装保持现状 |
| 落盘为扁平 `nodes`                 | 落盘为 `SceneNode[]` 数组            | 见 Decision 第 4 条                             |

## Consequences

- `packages/core/src/model/create-empty-document.ts` 是唯一的空文档骨架；`packages/services/src/document-factory.ts`
  委托它，不再自己拼 `layers`/`nodes`/`schemaVersion`，否则 schema 一变就会留下两个骨架。
- `packages/core/src/traversal.ts`、`packages/renderer/src/headless-backend.ts`、`packages/shared-types/src/commands.ts`
  全部改为经 `doc.nodes[id]` 取节点、经 `childIds` 定顺序。遍历必须容错：`childIds` 里指向不存在的 id
  时跳过而非抛错（否则一个坏引用会让整个文件打不开），环必须被访问集截断。
- `validateDocument`（S0-4.1）承担冗余一致性检查：重复 id、`parentId` 缺失、`childIds` 与 `parentId`
  不符、环、`layerOrder` 与 `layers` 不符、transform 非有限数。
- 20 万节点下的门禁数据来自 S0-4.1 前置调研；分桶表的实测需在 S0-4.1b 重跑并以 `benchmarks/derived/`
  报告（目标文件 `benchmarks/derived/patch-bench.json`）为准，本 ADR 的数字只用于说明**为什么**改，不用于声明改完就达标。

## S0-4.1b 实装与实测结论（2026-12-18）

ADR 0008 的分桶表在 S0-4.1b 落地为 `packages/core/src/model/node-table.ts`：512 桶、`Math.imul` 31 多项式哈希、
写时只复制一个桶、对外暴露的结构可枚举只读 Proxy 视图（`doc.nodes[id]` 读取不变）。`createEmptyDocument`
创建的空文档即持有该表；既有纯 `Record` 文档经 `readNodeTable` 返回 `null` 后走原路径，兼容不破。

实测（`pnpm bench:patch`，同一台机器，20 次迭代，报告 `benchmarks/derived/patch-bench.json`；两次运行区间）：

| 实现                              | 20 万节点单次编辑 p50 | p95            | 相对 5ms 门禁   |
| --------------------------------- | --------------------- | -------------- | --------------- |
| 分桶表（实装，含 Proxy 视图构建） | 0.095–0.12 ms         | 0.114–0.134 ms | 余量约 35–40 倍 |
| 朴素 spread 基线（同进程对照）    | 152.5–217.9 ms        | 172.3–243.5 ms | 超 30–48 倍     |

`bench:gate` 对 1000 / 20000 / 200000 三档均设 `latencyMs.p95` ≤ 5ms 预算，实测全部通过；基线仅作对照，不设预算。
至此 ADR 0008 的"0.11ms 为调研数据、实装需重跑"口径已闭合，数据以 `benchmarks/derived/patch-bench.json` 为准。
```

### `docs/adr/0009-node-table-capability-view.md`

```markdown
# ADR 0009 — 分桶表以能力符号 + 只读代理视图接入，公共契约不变

- **Status:** Accepted (S0-4.1b)
- **Relates to:** ADR 0008（扁平节点表）、ADR 0004（类型别名桥）、ADR 0005（契约分层）。
- **编号说明：** 0009 为下一个可用编号，按序取用，无偏离。

## Context

ADR 0008 决定实现层用 512 桶表把单次编辑从 O(N) 降到 O(N/512)，但公共类型
`DocumentModel.nodes: Readonly<Record<NodeId, SceneNode>>`（`packages/shared-types/src/document.ts`）
在 S0-1.2 / S0-4.1a 已被 6 个包与 6 个测试文件消费。若把公共类型改成 `Map` 或自定义 `NodeTable`
类，就得同时改全部消费方、跨语言契约（`contracts`）与持久化格式，违反"桶是性能实现细节，不是契约"。

需要一个既能让命令层 O(1) 写入、又让现有 `doc.nodes[id]` / `Object.keys(doc.nodes)` /
`structuredClone` 之外的读取语义保持不变的接入方式。

## Decision

1. **能力符号而非 `instanceof`**：`packages/shared-types/src/document.ts` 导出
   `NODE_TABLE: unique symbol`（`Symbol.for("stackits.nodeTable")`）与 `readNodeTable(nodes): NodeTable | null`。
   命令层先探测该符号，命中则走 `table.withNode(...).view`，否则回退朴素 `Record` 路径。
   理由：`Symbol.for` 跨包实例稳定，`unique symbol` 不需要 `instanceof` 的类身份，纯 `Record`
   文档不会伪装成表；回退路径保证未迁移的消费方与测试夹具继续可用。

2. **只读代理视图**：`NodeTable.view` 是一个 `Proxy`：
   - `get`/`has` 按 `bucketIndex(property)` 直接定位桶，读为 O(1)；
   - `ownKeys`/`getOwnPropertyDescriptor` 枚举全部桶的键，每个节点描述符
     `{ enumerable: true, writable: false, configurable: true }`；
   - `set`/`deleteProperty` 抛 `TypeError`，防止通过共享视图静默破坏桶；
   - `NODE_TABLE` 符号键由 `get` 返回表对象本身，供能力探测；
   - `toJSON` 由 `ownKeys` 与描述符自然摊平为普通 `Record`，序列化不泄漏符号。

3. **写时复制粒度是桶**：`withNode`/`withoutNode` 用 `buckets.slice()` 复制 512 个引用，
   仅复制被改的一个桶（平均 390 键），不复制其余 511 桶，也不复制整张 20 万键的表。
   新表返回新视图，旧表保持可用（不可变语义，与命令系统 `apply`/`revert` 一致）。

4. **不引入 `Map` 到公共类型**：`Map` 的 `get`/`set` 语义与现有 `doc.nodes[id]` 不兼容，
   且 `JSON.stringify(Map)` 产出 `{}`，会破坏落盘与调试输出。代理视图在这一点上是唯一
   既保持 `Record` 读取形状、又保持 O(1) 查找的选择。

## Consequences

- 公共类型零改动：S0-4.1a 的契约、`apps/ui` 的 store、`renderer` 的 headless backend 均无需修改。
- 性能证据：`benchmarks/derived/patch-bench.json`（`pnpm bench:patch` 生成），20 万节点单次编辑
  p50 0.095–0.12ms / p95 0.114–0.134ms（两次运行区间），朴素 spread 基线 p50 152.5–217.9ms /
  p95 172.3–243.5ms；`bench:gate` 三档夹具 p95 ≤ 5ms 全绿。
- 已知取舍：代理视图不可被 `structuredClone` 克隆（会抛 `DataCloneError`），故 IPC 传输必须
  先经 S0-4.2 的落盘摊平（数组）；落盘前不得直接把 `doc.nodes` 送入结构化克隆通道。
- `countStoredNodes` / `forEachDocumentNode`（`packages/core/src/traversal.ts`）优先走表能力，
  后者避免 `Object.keys` 在 20 万键上的分配；普通 `Record` 走回退分支。
```

### `docs/spike/README.md`

```markdown
# S0-4.1b 前置调研脚本（一次性实验，非生产代码）

这两个脚本回答"能否在保持 `DocumentModel.nodes: Readonly<Record<NodeId, SceneNode>>` 公共契约不变的前提下，
把 20 万节点的单次编辑压到 5ms 门禁内"。结论写入 ADR 0008 / 0009；脚本留档以便复核测量口径。

## 文件

- `node-table-spike.mjs`：候选 A（512 桶不可变表）、A2（朴素 spread 基线）、A3（桶表 + Proxy 扁平视图）、
  B（immer `produce`）、C（改公共契约为 `Map`，仅描述未实装）的写入/读取基准；`--materialise` 可单独测
  "桶表摊平回 200k 键 Record"的代价（默认不摊平，否则摊平成本会掩盖要比较的写入成本）。
- `proxy-view/proxy-view-spike.mjs`：A3 的兼容性剖面 —— 200k 键的 `keys`/`values`/`entries`/`for...in`
  遍历成本、`structuredClone(proxy)` 行为、Vitest `toEqual` 对两份 20 万节点文档的可用性与灵敏度、
  `JSON.stringify(doc)` 成本。

## 运行

需先在仓库根执行 `pnpm install`（`node-table-spike.mjs` import `immer`，`proxy-view-spike.mjs` import `vitest`）。
从仓库根运行：

```
node docs/spike/node-table-spike.mjs
node docs/spike/proxy-view/proxy-view-spike.mjs
```

## 已得出结论

1. 朴素 spread 在 20 万节点上单次写入约 158ms（超 5ms 门禁约 31 倍）；分桶表单次写入约 0.12ms。
2. Proxy 扁平视图满足 `Readonly<Record<...>>` 读取形状：`doc.nodes[id]` 为 O(1)，`get`/`has` 走桶，
   `ownKeys` 摊平全部桶；`JSON.stringify` 得到普通对象，不泄漏 `NODE_TABLE` 符号。
3. `structuredClone(proxy)` 抛 `DataCloneError` → 落盘/传输前必须经 S0-4.2 的 `SceneNode[]` 摊平，
   禁止直接把 `doc.nodes` 送入结构化克隆通道（ADR 0009 Consequences）。
4. Vitest `toEqual` 对两份 20 万节点文档可用，且能检出单个节点的差异；但仅用于测试夹具，
   不作为热路径。
5. 由此选择 A3 实装（ADR 0009）：能力符号 `NODE_TABLE` 探测 + 只读 Proxy 视图 + 写时复制单桶，
   公共类型与持久化格式零改动；immer 因新增运行时依赖且无数量级优势未采用；`Map` 契约变更未采用。

## 入库后的权威性能数据

`benchmarks/derived/patch-bench.json`（由 `pnpm bench:patch` 生成，`pnpm bench:gate` 校验；该文件按仓库
策略 gitignored，数字同时记入 ADR 0008/0009）：两次实跑的 20 万节点单次编辑 p50 0.095–0.12ms /
p95 0.114–0.134ms，同进程朴素 spread 基线 p50 152.5–217.9ms / p95 172.3–243.5ms；
三档夹具的 p95 ≤ 5ms 门禁全部通过。实际入库实现见 `packages/core/src/model/node-table.ts`。
```

### `docs/spike/node-table-spike.mjs`

```js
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
```

### `docs/spike/proxy-view/proxy-view-spike.mjs`

```js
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
```
