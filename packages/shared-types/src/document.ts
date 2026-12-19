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

/**
 * Every node kind currently representable in a document.
 *
 * `"svg"` is the imported root element (ADR 0012): it carries viewport geometry (`viewBox`,
 * `width`, `height`, `preserveAspectRatio`) rather than acting as a plain `"group"`. It is a
 * container, so `isContainerKind` treats it like `"group"` for traversal and recursion.
 */
export type NodeKind =
  "svg" | "group" | "path" | "rect" | "ellipse" | "line" | "text" | "image" | "component";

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

/**
 * The imported `<svg>` root, kept as its own kind so its viewport attributes stay model facts.
 *
 * ADR 0012: reusing `"group"` for the root would force every viewport consumer to reverse-lookup an
 * original kind — a shadow truth that breaks architecture rule 1. The root is layer-owned, so
 * `parentId === null` like every other direct child of a layer (see {@link Layer.childIds}).
 * Renderers consume `viewBox`/`width`/`height` to establish document space but draw no shape of
 * their own; children are painted normally through `childIds`.
 */
export interface SvgNode extends NodeBase {
  readonly kind: "svg";
  /** Raw `viewBox` attribute (source case preserved, ADR 0006); absent when the SVG omitted it. */
  viewBox?: string;
  width: number;
  height: number;
  /** Raw `preserveAspectRatio` attribute; absent when the SVG omitted it. */
  preserveAspectRatio?: string;
  /** Child node ids in paint order, same contract as {@link GroupNode.childIds}. */
  childIds: readonly NodeId[];
}

/** Node kinds that can be nested inside a group or a layer. */
export type LeafNode =
  PathNode | RectNode | EllipseNode | LineNode | TextNode | ImageNode | ComponentNode;

/** Any node. A group (or the svg root) is a node whose children are nodes. */
export type SceneNode = LeafNode | GroupNode | SvgNode;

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
   * The imported `<svg>` root is such a node (ADR 0012): it is listed here with `parentId === null`
   * and holds the SVG viewport attributes on a `SvgNode`, so it obeys the same invariant as every
   * other layer-owned node.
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
 * Whether a node kind is a container whose `childIds` must be walked recursively.
 *
 * Lives in `shared-types` so every consumer (`core` traversal and both renderers) shares one
 * definition. Adding a container kind (e.g. `<defs>`, `<symbol>`) is a single-line extension here
 * plus its `SceneNode` variant — ADR 0012 records this as the intended extension point.
 */
export function isContainerKind(kind: NodeKind): boolean {
  return kind === "svg" || kind === "group";
}

/**
 * Narrow a node to one whose `childIds` must be walked. Delegates to {@link isContainerKind} so
 * the set of container kinds has a single definition for both the boolean and narrowing forms.
 */
export function isContainerNode(node: SceneNode): node is GroupNode | SvgNode {
  return isContainerKind(node.kind);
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
    case "svg":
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
    case "svg":
    case "component": {
      return "none";
    }
  }
}
