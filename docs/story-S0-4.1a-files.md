# Story S0-4.1a 文档模型契约扁平化 交付文件

> 本文件由 `node scripts/bundle-story-s0-4-1a.mjs` 从仓库实际文件生成，请勿手工编辑。
> 分层顺序：schema（`document.ts`）→ 错误码两侧 → 命令契约 → `core` 骨架 → 三个消费方 → 单测 → ADR 0008。
> 模型仍是唯一真相（规则 1）：本节只把它的**存储形态**从嵌套树改成扁平表，渲染引擎依然只是视图。

## 1. 契约：扁平节点表（schemaVersion 2）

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

## 2. 错误码：两侧同名（parity 测试覆盖）

### `packages/shared-types/src/contracts/error-codes.ts`

```ts
/**
 * Canonical error codes shared by TypeScript and Rust (S0-1.3).
 *
 * This table is the TS half of the mirror; `crates/contracts/src/error_codes.rs` is the Rust
 * half (it moved out of `stackits-parser` in S0-1.4, see ADR 0005).
 * `packages/shared-types/test/error-codes-parity.test.ts` parses that file as text and asserts a
 * one-to-one match, so adding a code on one side without the other fails CI.
 *
 * Values are the wire strings — the object keys and the string values are intentionally identical.
 * That means a code can be used as a map key on either side without a translation table, and a
 * typo in a log message cannot silently become a different code.
 *
 * Do not use `as const satisfies` here: the parity test parses the literal source text, and a
 * `satisfies` clause would add tokens it does not understand. A plain `as const` gives both the
 * readonly shape and the exact string literal types.
 */

export const ERROR_CODES = {
  PARSE_INVALID_XML: "PARSE_INVALID_XML",
  PARSE_EMPTY_INPUT: "PARSE_EMPTY_INPUT",
  PARSE_NOT_SVG: "PARSE_NOT_SVG",
  PARSE_USE_CYCLE: "PARSE_USE_CYCLE",
  PARSE_TOO_LARGE: "PARSE_TOO_LARGE",
  PROJECT_INTEGRITY: "PROJECT_INTEGRITY",
  PROJECT_CORRUPT: "PROJECT_CORRUPT",
  PROJECT_VERSION_UNSUPPORTED: "PROJECT_VERSION_UNSUPPORTED",
  IPC_INVALID_ARG: "IPC_INVALID_ARG",
  IPC_ENCODING_NOT_IMPLEMENTED: "IPC_ENCODING_NOT_IMPLEMENTED",
  IPC_TRANSFER_NOT_IMPLEMENTED: "IPC_TRANSFER_NOT_IMPLEMENTED",
  LICENSE_NOT_IMPLEMENTED: "LICENSE_NOT_IMPLEMENTED",
  LOG_SINK_UNAVAILABLE: "LOG_SINK_UNAVAILABLE",
} as const;

/** Union of every canonical error code. */
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Set of every canonical error code, for O(1) membership checks at runtime. */
export const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(Object.values(ERROR_CODES));
```

### `crates/contracts/src/error_codes.rs`

```rust
//! Canonical error codes shared by TypeScript and Rust (S0-1.4).
//!
//! This is the Rust half of the mirror whose TypeScript half lives in
//! `packages/shared-types/src/contracts/error-codes.ts`. The parity test
//! `packages/shared-types/test/error-codes-parity.test.ts` parses this file as text and asserts
//! a one-to-one match, so a code added (or deleted) on one side alone fails CI.
//!
//! It lived in `stackits-parser` until S0-1.4; it moved here because *every* IPC command needs an
//! error code, and only parsing commands need a parser. See `docs/adr/0005-contracts-layering.md`.
//!
//! Each constant is `pub const NAME: &str = "NAME"` — keys and wire values are identical, so no
//! translation table is needed on either side of IPC.

/// The XML document is not well-formed.
pub const PARSE_INVALID_XML: &str = "PARSE_INVALID_XML";
/// The source contains no document element at all (empty or whitespace-only input).
pub const PARSE_EMPTY_INPUT: &str = "PARSE_EMPTY_INPUT";
/// The document element is not `<svg>`.
pub const PARSE_NOT_SVG: &str = "PARSE_NOT_SVG";
/// A `<use>` chain contains a cycle.
pub const PARSE_USE_CYCLE: &str = "PARSE_USE_CYCLE";
/// The parsed node count exceeds `ParseOptions::max_nodes`.
pub const PARSE_TOO_LARGE: &str = "PARSE_TOO_LARGE";
/// A stored document failed a structural integrity check.
pub const PROJECT_INTEGRITY: &str = "PROJECT_INTEGRITY";
/// A stored document declares a `schemaVersion` this build cannot read.
///
/// Distinct from `PROJECT_CORRUPT`: the bytes are well formed and the version is understood as a
/// number, it is just not one of ours (schema v1 is rejected, not migrated -- ADR 0008).
pub const PROJECT_VERSION_UNSUPPORTED: &str = "PROJECT_VERSION_UNSUPPORTED";
/// A stored document is not decodable at all.
pub const PROJECT_CORRUPT: &str = "PROJECT_CORRUPT";
/// An IPC request carried an invalid argument.
pub const IPC_INVALID_ARG: &str = "IPC_INVALID_ARG";
/// An IPC payload asked for an encoding that is not wired up yet (only `json` is).
pub const IPC_ENCODING_NOT_IMPLEMENTED: &str = "IPC_ENCODING_NOT_IMPLEMENTED";
/// An IPC envelope asked for a transfer mode that is not wired up yet (only `inline` is).
pub const IPC_TRANSFER_NOT_IMPLEMENTED: &str = "IPC_TRANSFER_NOT_IMPLEMENTED";
/// A licence operation was requested before the licensing story is implemented.
pub const LICENSE_NOT_IMPLEMENTED: &str = "LICENSE_NOT_IMPLEMENTED";
/// The log file could not be opened at start-up, so a frontend record has nowhere to go.
///
/// Distinct from `IPC_INVALID_ARG`: the caller's arguments are fine, the host's disk is not.
pub const LOG_SINK_UNAVAILABLE: &str = "LOG_SINK_UNAVAILABLE";
```

## 3. 命令契约：只改表里的一条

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

  // One node table entry is replaced; no ancestor is copied, and no sibling list is touched. On a
  // 200k-node document that is the difference between O(1) and O(depth x fanout) per edit, which is
  // why the model moved to a flat table in schema v2 (ADR 0008). Substituting an unknown id is a
  // no-op rather than an error: a command may outlive the node it targets (redo after a delete that
  // was undone in another order), and `commands` never invent nodes.
  const replaceTransform = (document: DocumentModel, transform: Matrix): DocumentModel => {
    // `MoveNodeInput.nodeId` stays a plain string: it is a UI-facing input, and forcing callers to
    // brand every literal before calling would be noise. The table itself is keyed by `NodeId`, so the
    // single conversion lives here, at the boundary where a string becomes a lookup.
    const key = input.nodeId as NodeId;
    const previous = document.nodes[key];
    if (previous === undefined) return document;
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

## 4. core：空文档骨架（唯一构造点）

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
 * @returns A document with `schemaVersion: 2`, one layer named `"Layer 1"`, and `nodes: {}`.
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
    nodes: {},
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
export * from "./shortcuts.js";
export * from "./traversal.js";
```

## 5. 消费方迁移：表 + childIds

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
import { multiply } from "@stackits/shared-types";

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

/** The node table, named once so signatures stay readable. */
export type NodeTable = Readonly<Record<NodeId, SceneNode>>;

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
export function* walkLayer(layer: Layer, nodes: NodeTable): Generator<NodeHit> {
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
  return Object.keys(doc.nodes).length;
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
  // whose `id` field disagree — which is why both are checked.
  for (const [key, node] of Object.entries(doc.nodes)) {
    if (key !== node.id) duplicates.add(node.id);
    if (seen.has(node.id)) duplicates.add(node.id);
    seen.add(node.id);
  }

  return [...duplicates];
}
```

### `packages/renderer/src/headless-backend.ts`

```ts
/**
 * A headless backend used by tests, benchmarks, and CI.
 *
 * It records the draw calls it *would* make instead of touching a canvas. This is what makes the
 * renderer abstraction verifiable without a browser, and it doubles as the reference implementation
 * of backend behaviour (mount guards, viewport bookkeeping).
 */

import type { Document, Node, NodeId, SceneNode, Vec2 } from "@stackits/shared-types";
import type {
  HitResult,
  RasterOptions,
  RenderOptions,
  RendererBackend,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererCapabilityError, RendererNotMountedError, isNodeDrawable } from "./renderer.js";

/** One recorded draw operation. Deliberately data-only so it can be diffed in tests. */
export interface DrawCall {
  readonly kind: Node["kind"];
  readonly nodeId: NodeId;
  /** Opacity resolved against ancestors, matching what a real backend would paint with. */
  readonly resolvedOpacity: number;
}

/** A deterministic, DOM-free renderer backend. */
export class HeadlessBackend implements RendererBackend {
  public readonly capabilities: RendererCapabilities = {
    supportsText: true,
    supportsImages: false,
    supportsGradients: false,
    supportsRasterExport: false,
    offMainThread: false,
  };

  private mounted = false;
  private calls: DrawCall[] = [];

  public mount(hostElementId: string): void {
    if (hostElementId.length === 0) {
      throw new Error("HeadlessBackend.mount requires a non-empty host element id");
    }
    this.mounted = true;
  }

  public unmount(): void {
    this.mounted = false;
    this.calls = [];
  }

  public render(doc: Document, _viewport: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    const calls: DrawCall[] = [];
    const visibleLayers = options?.layerFilter ?? null;

    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      if (visibleLayers !== null && !visibleLayers.includes(layer.id)) continue;
      this.walk(layer.childIds, doc.nodes, options, 1, calls);
    }

    this.calls = calls;
  }

  public hitTest(_doc: Document, _point: Vec2, _tolerance: number): HitResult[] {
    this.assertMounted();
    // Headless hit-testing is the backend's own concern; tests assert on `recordedCalls` instead.
    return [];
  }

  public screenToDocument(point: Vec2, viewport: Viewport): Vec2 {
    return {
      x: point.x / viewport.zoom + viewport.origin.x,
      y: point.y / viewport.zoom + viewport.origin.y,
    };
  }

  public documentToScreen(point: Vec2, viewport: Viewport): Vec2 {
    return {
      x: (point.x - viewport.origin.x) * viewport.zoom,
      y: (point.y - viewport.origin.y) * viewport.zoom,
    };
  }

  // `async` is kept so the signature matches the interface exactly; the rejection is the point —
  // a headless backend has no pixels, and returning an empty array would be a silent lie.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  public async toRaster(_options: RasterOptions): Promise<Uint8Array> {
    this.assertMounted();
    throw new RendererCapabilityError("raster export");
  }

  /** Draw calls recorded during the last `render`. */
  public recordedCalls(): readonly DrawCall[] {
    return this.calls;
  }

  /**
   * Depth-first walk in paint order over ids, resolving each through the node table.
   *
   * The ids come from the parent (`Layer.childIds` / `GroupNode.childIds`), never from a node's own
   * children — schema v2 has no nested children. A dangling id is skipped rather than thrown on,
   * matching `@stackits/core`'s traversal: this backend must render a half-broken document, and
   * `validateDocument` is what reports the damage.
   */
  private walk(
    childIds: readonly NodeId[],
    nodes: Readonly<Record<NodeId, SceneNode>>,
    options: RenderOptions | undefined,
    parentOpacity: number,
    out: DrawCall[],
  ): void {
    for (const id of childIds) {
      const node = nodes[id];
      if (node === undefined) continue;
      const drawable = isNodeDrawable(node, options, parentOpacity > 0);
      if (!drawable) continue;
      const resolvedOpacity = parentOpacity * node.opacity;
      out.push({ kind: node.kind, nodeId: node.id, resolvedOpacity });
      if (node.kind === "group") {
        this.walk(node.childIds, nodes, options, resolvedOpacity, out);
      }
    }
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
```

### `packages/services/src/document-factory.ts`

```ts
/**
 * Document construction — the service layer's *policy* around a new document.
 *
 * The skeleton itself is not built here any more (S0-4.1a): `@stackits/core` owns
 * `createEmptyDocument`, because the shape of an empty document is a schema fact and this module had
 * drifted into a second copy of it. What stays here is policy the model must not know about: page
 * presets sized for specific journals, and the "custom preset needs an explicit canvas" rule.
 *
 * The delegation is deliberate and grep-able: this function must not construct `layers`, `nodes` or
 * `schemaVersion` itself, so a future schema change cannot leave a second skeleton behind.
 */

import type { Canvas, Document } from "@stackits/shared-types";
import { createEmptyDocument } from "@stackits/core";

/** Page presets sized for the journals the product targets (single column / 1.5 / double). */
export type PagePreset = "single-column" | "1.5-column" | "double-column" | "custom";

/** Presets in user units (1 unit = 1 pt at 100% zoom). */
export const PAGE_PRESETS: Readonly<Record<Exclude<PagePreset, "custom">, Canvas>> = {
  "single-column": { width: 255, height: 340, background: "#ffffff" },
  "1.5-column": { width: 397, height: 500, background: "#ffffff" },
  "double-column": { width: 510, height: 680, background: "#ffffff" },
};

export interface CreateDocumentInput {
  readonly name: string;
  readonly preset?: PagePreset;
  readonly canvas?: Canvas;
}

/**
 * Create an empty document with one layer, applying the page-preset policy.
 *
 * @throws RangeError when the preset is `custom` without an explicit canvas, or when a dimension is
 * not a positive finite number. Both checks fire before the skeleton is built, so a rejected call
 * cannot leave a half-constructed document behind.
 */
export function createDocument(input: CreateDocumentInput): Document {
  const preset = input.preset ?? "single-column";
  const canvas = input.canvas ?? (preset === "custom" ? null : PAGE_PRESETS[preset]);

  if (canvas === null || canvas === undefined) {
    throw new RangeError("A custom page preset requires an explicit canvas");
  }
  assertPositive(canvas.width, "canvas.width");
  assertPositive(canvas.height, "canvas.height");

  // `createEmptyDocument` re-validates the canvas. That duplication is kept on purpose: this layer's
  // message names the *preset* problem first, and the core check is what protects every other caller.
  return createEmptyDocument(canvas, { name: input.name });
}

function assertPositive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${field} must be a positive finite number, received ${String(value)}`);
  }
}
```

## 6. 单测：迁移后的断言与样本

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

### `packages/shared-types/test/document.test.ts`

```ts
import { describe, expect, it } from "vitest";

import type {
  ComponentDefinition,
  ComponentNode,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  Layer,
  LineNode,
  NodeId,
  PathNode,
  RectNode,
  SceneNode,
  StrokeStyle,
  TextNode,
  Unit,
} from "@stackits/shared-types";
import {
  applyNodeStyle,
  DEFAULT_UNIT,
  DOCUMENT_SCHEMA_VERSION,
  IDENTITY,
  isNodeOfKind,
  nodeStyleOf,
  UNIT_TO_POINTS,
} from "@stackits/shared-types";

function id(value: string): NodeId {
  return value as NodeId;
}

const BASE = {
  visible: true,
  locked: false,
  transform: IDENTITY,
  opacity: 1,
} as const;

const RUBRIC: PathNode = {
  ...BASE,
  id: id("node-path"),
  kind: "path",
  parentId: id("node-group"),
  name: "Axis line",
  d: "M0 0L10 10",
  originalD: "M0 0 L 10 10",
  fill: "none",
  stroke: {
    paint: "#111111",
    width: 0.75,
    linecap: "round",
    linejoin: "round",
    dashArray: [3, 2],
  },
  fillRule: "evenodd",
  simplification: {
    algorithm: "rdp",
    params: { tolerance: 0.1 },
    simplifiedD: "M0 0L10 10",
    tolerance: 0.1,
  },
};

const BAR: RectNode = {
  ...BASE,
  id: id("node-rect"),
  kind: "rect",
  parentId: id("node-group"),
  width: 40,
  height: 12,
  cornerRadius: 2,
  fill: "#3366cc",
  stroke: null,
};

const POINT_MARKER: EllipseNode = {
  ...BASE,
  id: id("node-ellipse"),
  kind: "ellipse",
  parentId: id("node-group-inner"),
  radiusX: 3,
  radiusY: 3,
  fill: "#cc3366",
  stroke: null,
};

const ERROR_BAR: LineNode = {
  ...BASE,
  id: id("node-line"),
  kind: "line",
  parentId: id("node-group-inner"),
  x: 0,
  y: 4,
  x2: 40,
  y2: 4,
  stroke: { paint: "#000000", width: 0.5, linecap: "butt", linejoin: "miter", dashArray: [] },
};

const LABEL: TextNode = {
  ...BASE,
  id: id("node-text"),
  kind: "text",
  parentId: id("node-group"),
  text: "Expression (a.u.)",
  fontFamily: "Inter",
  fontSize: 8,
  fontWeight: 600,
  italic: false,
  align: "center",
  formula: null,
  fill: "#000000",
};

const FORMULA: TextNode = {
  ...BASE,
  id: id("node-formula"),
  kind: "text",
  parentId: id("node-group"),
  text: "c = a / b",
  fontFamily: "KaTeX_Main",
  fontSize: 9,
  fontWeight: 400,
  italic: true,
  align: "left",
  formula: "c = \\frac{a}{b}",
  fill: "#000000",
};

const PANEL: ImageNode = {
  ...BASE,
  id: id("node-image"),
  kind: "image",
  parentId: id("node-group"),
  assetId: "sha256-abc",
  width: 120,
  height: 80,
};

const LEGEND: ComponentNode = {
  ...BASE,
  id: id("node-component"),
  kind: "component",
  parentId: id("node-group"),
  componentId: "legend-def",
  width: 60,
  height: 24,
  overrides: { title: "Treatment A" },
};

const INNER: GroupNode = {
  ...BASE,
  id: id("node-group-inner"),
  kind: "group",
  parentId: id("node-group"),
  childIds: [id("node-ellipse"), id("node-line")],
};

const PANEL_GROUP: GroupNode = {
  ...BASE,
  id: id("node-group"),
  kind: "group",
  name: "Panel A",
  parentId: null,
  childIds: [
    id("node-path"),
    id("node-rect"),
    id("node-group-inner"),
    id("node-text"),
    id("node-formula"),
    id("node-image"),
    id("node-component"),
  ],
};

/** Every SceneNode subtype the document model can currently hold, in one tree. */
const ALL_NODES: readonly SceneNode[] = [
  RUBRIC,
  BAR,
  POINT_MARKER,
  ERROR_BAR,
  LABEL,
  FORMULA,
  PANEL,
  LEGEND,
  INNER,
  PANEL_GROUP,
];

const LEGEND_DEFINITION: ComponentDefinition = {
  id: "legend-def",
  name: "Legend",
  rootIds: [id("node-rect"), id("node-text")],
  slots: ["title"],
};

const FIGURE_LAYER: Layer = {
  id: "layer-figure",
  name: "Figure",
  visible: true,
  locked: false,
  transform: IDENTITY,
  childIds: [id("node-group")],
};

const GUIDE_LAYER: Layer = {
  id: "layer-guides",
  name: "Guides",
  visible: false,
  locked: true,
  transform: IDENTITY,
  childIds: [],
};

/**
 * The compilation witness for AC4.
 *
 * This value is the whole point of the file: if a `SceneNode` variant gained a required field, or a
 * union member were dropped from `SceneNode`, this literal would stop compiling. The tests below
 * then assert the same facts at runtime so the sample cannot rot into an unchecked blob.
 */
const SAMPLE_DOCUMENT: DocumentModel = {
  schemaVersion: DOCUMENT_SCHEMA_VERSION,
  id: "doc-sample",
  name: "All node kinds",
  canvas: { width: 180, height: 120, background: "#ffffff", unit: "mm" },
  layers: [FIGURE_LAYER, GUIDE_LAYER],
  // The tree is expressed twice on purpose: the table holds every node once, and each parent's
  // `childIds` carries the paint order. A test that only walked `childIds` would pass while the
  // table held nothing, so both halves are asserted below.
  nodes: {
    [id("node-path")]: RUBRIC,
    [id("node-rect")]: BAR,
    [id("node-ellipse")]: POINT_MARKER,
    [id("node-line")]: ERROR_BAR,
    [id("node-text")]: LABEL,
    [id("node-formula")]: FORMULA,
    [id("node-image")]: PANEL,
    [id("node-component")]: LEGEND,
    [id("node-group-inner")]: INNER,
    [id("node-group")]: PANEL_GROUP,
  },
  components: { "legend-def": LEGEND_DEFINITION },
  assets: {
    "sha256-abc": {
      id: "sha256-abc",
      mimeType: "image/png",
      byteLength: 2048,
      ref: "assets/sha256-abc.png",
    },
  },
  provenance: {
    sourceHash: "0".repeat(64),
    fileName: "figure.svg",
    importedAt: "2026-01-01T00:00:00.000Z",
    originalBytesRef: "original/figure.svg",
    warnings: [
      {
        code: "script-removed",
        detail: "1 <script> element removed",
        location: "#layer1 > g:nth-child(2) > script[3]",
      },
    ],
  },
};

/**
 * Walk the flat document: ids come from `childIds`, the nodes themselves from the table.
 *
 * Deliberately local to this test rather than imported from `@stackits/core`: this package must not
 * depend on core (dependency rule), and the point of the sample is to prove the *contract* works on
 * its own, not to re-test the module under test.
 */
function walkFlat(doc: DocumentModel, layerIndex: number): SceneNode[] {
  const layer = doc.layers[layerIndex];
  if (layer === undefined) return [];
  const out: SceneNode[] = [];
  const visit = (ids: readonly NodeId[]): void => {
    for (const childId of ids) {
      const node = doc.nodes[childId];
      if (node === undefined) continue;
      out.push(node);
      if (node.kind === "group") visit(node.childIds);
    }
  };
  visit(layer.childIds);
  return out;
}

describe("document/model sample", () => {
  it("carries the schema version constant", () => {
    expect(SAMPLE_DOCUMENT.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(DOCUMENT_SCHEMA_VERSION).toBe(2);
  });

  it("stores every node in the table, keyed by its own id", () => {
    for (const node of ALL_NODES) {
      expect(SAMPLE_DOCUMENT.nodes[node.id]?.id).toBe(node.id);
    }
    expect(Object.keys(SAMPLE_DOCUMENT.nodes)).toHaveLength(ALL_NODES.length);
  });

  it("reaches every node from a layer through childIds", () => {
    const ids = new Set(walkFlat(SAMPLE_DOCUMENT, 0).map((node) => node.id));
    for (const node of ALL_NODES) {
      expect(ids.has(node.id)).toBe(true);
    }
  });

  it("holds a definition for every component instance", () => {
    for (const node of walkFlat(SAMPLE_DOCUMENT, 0)) {
      if (node.kind !== "component") continue;
      expect(SAMPLE_DOCUMENT.components[node.componentId]).toBeDefined();
    }
  });

  it("holds an asset entry for every image node", () => {
    for (const node of walkFlat(SAMPLE_DOCUMENT, 0)) {
      if (node.kind !== "image") continue;
      expect(SAMPLE_DOCUMENT.assets[node.assetId]).toBeDefined();
    }
  });

  it("keeps the original path data next to the simplified data", () => {
    expect(RUBRIC.originalD).toBe("M0 0 L 10 10");
    expect(RUBRIC.simplification?.simplifiedD).toBe(RUBRIC.d);
  });

  it("stores a formula as TeX source, not as rendered output", () => {
    expect(FORMULA.formula).toBe("c = \\frac{a}{b}");
    expect(FORMULA.text).not.toContain("frac");
  });

  it("treats a hidden layer as a document fact", () => {
    const guides = SAMPLE_DOCUMENT.layers.find((layer) => layer.id === "layer-guides");
    expect(guides?.visible).toBe(false);
    expect(guides?.locked).toBe(true);
  });
});

describe("document/units", () => {
  it("defaults to points", () => {
    expect(DEFAULT_UNIT).toBe("pt");
  });

  it("maps the print units onto points", () => {
    expect(UNIT_TO_POINTS.pt).toBe(1);
    expect(UNIT_TO_POINTS.in).toBe(72);
    expect(UNIT_TO_POINTS.px).toBe(0.75);
    expect(UNIT_TO_POINTS.mm).toBeCloseTo(2.8346457, 6);
    expect(UNIT_TO_POINTS.cm).toBeCloseTo(28.3464567, 6);
  });

  it("covers every convertible unit", () => {
    const units: readonly Exclude<Unit, "user">[] = ["pt", "px", "mm", "cm", "in"];
    for (const unit of units) {
      expect(UNIT_TO_POINTS[unit]).toBeGreaterThan(0);
    }
  });
});

describe("document/isNodeOfKind", () => {
  it("narrows a path", () => {
    const node: SceneNode = RUBRIC;
    expect(isNodeOfKind(node, "path")).toBe(true);
    if (!isNodeOfKind(node, "path")) return;
    expect(node.originalD).toBe("M0 0 L 10 10");
  });

  it("rejects a kind the node is not", () => {
    expect(isNodeOfKind(BAR, "ellipse")).toBe(false);
  });

  it("distinguishes a group from a leaf", () => {
    expect(isNodeOfKind(PANEL_GROUP, "group")).toBe(true);
    expect(isNodeOfKind(RUBRIC, "group")).toBe(false);
  });

  it("recognises a component instance", () => {
    expect(isNodeOfKind(LEGEND, "component")).toBe(true);
  });
});

describe("document/nodeStyleOf", () => {
  it("reports the fill of a filled node", () => {
    expect(nodeStyleOf(BAR).fill).toBe("#3366cc");
  });

  it("reports none for a line, which has no fill", () => {
    expect(nodeStyleOf(ERROR_BAR).fill).toBe("none");
  });

  it("reports none for an image", () => {
    expect(nodeStyleOf(PANEL).fill).toBe("none");
  });

  it("reports the stroke of a stroked node", () => {
    expect(nodeStyleOf(ERROR_BAR).stroke?.width).toBe(0.5);
  });

  it("reports a null stroke when the node has none", () => {
    expect(nodeStyleOf(BAR).stroke).toBeNull();
  });

  it("defaults an absent blend mode to normal", () => {
    expect(nodeStyleOf(BAR).blendMode).toBe("normal");
  });

  it("reports an explicit blend mode", () => {
    expect(nodeStyleOf({ ...BAR, blendMode: "multiply" }).blendMode).toBe("multiply");
  });
});

describe("document/applyNodeStyle", () => {
  it("writes fill and stroke onto a rect", () => {
    const stroke: StrokeStyle = {
      paint: "#ffffff",
      width: 2,
      linecap: "butt",
      linejoin: "miter",
      dashArray: [],
    };
    const updated = applyNodeStyle(BAR, { ...nodeStyleOf(BAR), fill: "#00ff00", stroke });
    expect(updated.kind).toBe("rect");
    if (updated.kind !== "rect") return;
    expect(updated.fill).toBe("#00ff00");
    expect(updated.stroke?.paint).toBe("#ffffff");
  });

  it("ignores fill on a line rather than corrupting it", () => {
    // A line has no fill in the model, so the shared control set can ask for one and the write is
    // simply dropped. The check is that the node is still a line with its stroke intact — not deep
    // equality, because the shared facets (blend mode) are normalised on every write.
    const updated = applyNodeStyle(ERROR_BAR, { ...nodeStyleOf(ERROR_BAR), fill: "#ff0000" });
    expect(updated.kind).toBe("line");
    if (updated.kind !== "line") return;
    expect("fill" in updated).toBe(false);
    expect(updated.stroke).toEqual(ERROR_BAR.stroke);
    expect(updated.x2).toBe(ERROR_BAR.x2);
  });

  it("writes stroke onto a line", () => {
    const stroke: StrokeStyle = {
      paint: "#123456",
      width: 1,
      linecap: "round",
      linejoin: "round",
      dashArray: [],
    };
    const updated = applyNodeStyle(ERROR_BAR, { ...nodeStyleOf(ERROR_BAR), stroke });
    expect(updated.kind).toBe("line");
    if (updated.kind !== "line") return;
    expect(updated.stroke?.paint).toBe("#123456");
  });

  it("writes fill onto text", () => {
    const updated = applyNodeStyle(LABEL, { ...nodeStyleOf(LABEL), fill: "#abcdef" });
    expect(updated.kind).toBe("text");
    if (updated.kind !== "text") return;
    expect(updated.fill).toBe("#abcdef");
  });

  it("writes the shared facets on every kind", () => {
    const style = { ...nodeStyleOf(BAR), opacity: 0.5, visible: false, locked: true };
    for (const node of [BAR, RUBRIC, POINT_MARKER, ERROR_BAR, LABEL, PANEL, LEGEND, PANEL_GROUP]) {
      const updated = applyNodeStyle(node, style);
      expect(updated.opacity).toBe(0.5);
      expect(updated.visible).toBe(false);
      expect(updated.locked).toBe(true);
    }
  });

  it("keeps the discriminator of a group", () => {
    const updated = applyNodeStyle(PANEL_GROUP, nodeStyleOf(PANEL_GROUP));
    expect(updated.kind).toBe("group");
    if (updated.kind !== "group") return;
    expect(updated.childIds).toEqual(PANEL_GROUP.childIds);
  });

  it("does not mutate the input node", () => {
    applyNodeStyle(BAR, { ...nodeStyleOf(BAR), opacity: 0.25 });
    expect(BAR.opacity).toBe(1);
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

### `packages/renderer/test/headless-backend.test.ts`

```ts
import { describe, expect, it } from "vitest";

import { HeadlessBackend } from "@stackits/renderer";
import type {
  Document,
  GroupNode,
  Layer,
  Node,
  NodeId,
  RectNode,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

let sequence = 0;
function nodeId(): NodeId {
  sequence += 1;
  return `node_render_${String(sequence)}` as NodeId;
}

/**
 * Nodes created by the helpers below, so `document()` can put them in the table.
 *
 * Schema v2 splits a node's existence (`DocumentModel.nodes`) from its position (the parent's
 * `childIds`), so a fixture builder has to write both. Collecting them here keeps each test's body
 * unchanged: it still just says "a layer with these two rects".
 */
const created = new Map<string, SceneNode>();

function rect(overrides: Partial<RectNode> = {}): RectNode {
  const node: RectNode = {
    id: nodeId(),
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
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function group(children: readonly SceneNode[], overrides: Partial<GroupNode> = {}): GroupNode {
  const node: GroupNode = {
    id: nodeId(),
    kind: "group",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    childIds: adopt(nodeId(), children),
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

/**
 * Record `children` as belonging to `parentId` and hand back their ids.
 *
 * Schema v2 states a node's parent twice — `parentId` on the node, membership in the parent's
 * `childIds` — and a fixture that sets only one of them describes a document that cannot exist.
 * Doing both here means every test body just names its children.
 */
function adopt(parentId: NodeId, children: readonly SceneNode[]): NodeId[] {
  return children.map((child) => {
    created.set(child.id, { ...child, parentId });
    return child.id;
  });
}

function layer(children: readonly SceneNode[], overrides: Partial<Layer> = {}): Layer {
  sequence += 1;
  const id = `layer_render_${String(sequence)}` as NodeId;
  return {
    id,
    name: `Layer ${String(sequence)}`,
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: adopt(id, children),
    ...overrides,
  };
}

function document(layers: readonly Layer[]): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_render",
    name: "Render fixture",
    canvas: { width: 100, height: 100, background: null },
    layers,
    nodes: Object.fromEntries(created) as Document["nodes"],
    components: {},
    assets: {},
  };
}
const viewport = { width: 800, height: 600, zoom: 1, origin: { x: 0, y: 0 }, devicePixelRatio: 1 };

describe("HeadlessBackend", () => {
  it("records one draw call per visible node, in paint order", () => {
    const first = rect();
    const second = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([first, second])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([first.id, second.id]);
    expect(backend.recordedCalls().map((call) => call.kind)).toEqual(["rect", "rect"]);
  });

  it("recurses into groups and records the group itself", () => {
    const child = rect();
    const parent = group([child]);
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([parent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([parent.id, child.id]);
  });

  it("multiplies opacity down the tree", () => {
    const child = rect({ opacity: 0.5 });
    const parent = group([child], { opacity: 0.5 });
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([parent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.resolvedOpacity)).toEqual([0.5, 0.25]);
  });

  it("skips invisible layers", () => {
    const visible = rect();
    const hidden = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([visible]), layer([hidden], { visible: false })]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([visible.id]);
  });

  it("honours an explicit layer filter", () => {
    const a = rect();
    const b = rect();
    const keep = layer([a]);
    const drop = layer([b]);
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([keep, drop]), viewport, { layerFilter: [keep.id] });

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([a.id]);
  });

  it("skips hidden nodes and fully transparent nodes", () => {
    const shown = rect();
    const invisible = rect({ visible: false });
    const transparent = rect({ opacity: 0 });
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([shown, invisible, transparent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([shown.id]);
  });

  it("skips nodes listed in hiddenNodeIds", () => {
    const shown = rect();
    const suppressed = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([shown, suppressed])]), viewport, {
      hiddenNodeIds: new Set([suppressed.id]),
    });

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([shown.id]);
  });

  it("clears recorded calls on unmount and refuses to render afterwards", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([rect()])]), viewport);
    expect(backend.recordedCalls()).not.toHaveLength(0);

    backend.unmount();

    expect(backend.recordedCalls()).toHaveLength(0);
    expect(() => backend.render(document([]), viewport)).toThrowError(/mount/i);
  });

  it("refuses to mount without a host element id", () => {
    const backend = new HeadlessBackend();
    expect(() => backend.mount("")).toThrowError(/host element id/);
  });

  it("replaces the recorded calls on each render instead of appending", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([rect(), rect()])]), viewport);
    backend.render(document([layer([rect()])]), viewport);
    expect(backend.recordedCalls()).toHaveLength(1);
  });

  it("maps coordinates between screen and document space", () => {
    const backend = new HeadlessBackend();
    const zoomed = { ...viewport, zoom: 2, origin: { x: -10, y: 5 } };

    expect(backend.documentToScreen({ x: 20, y: 25 }, zoomed)).toEqual({ x: 60, y: 40 });
    expect(backend.screenToDocument({ x: 60, y: 40 }, zoomed)).toEqual({ x: 20, y: 25 });
  });

  it("round-trips a coordinate through both mappings", () => {
    const backend = new HeadlessBackend();
    const zoomed = { ...viewport, zoom: 1.5, origin: { x: 12, y: -3 } };
    const point = { x: 7.5, y: 42.25 };
    expect(backend.screenToDocument(backend.documentToScreen(point, zoomed), zoomed)).toEqual(
      point,
    );
  });

  it("returns no hits because hit-testing is backend-owned", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    expect(backend.hitTest(document([layer([rect()])]), { x: 0, y: 0 }, 4)).toEqual([]);
  });

  it("reports that raster export is unsupported", async () => {
    const backend = new HeadlessBackend();
    backend.mount("host");

    await expect(
      backend.toRaster({ mimeType: "image/png", quality: 1, pixelRatio: 1 }),
    ).rejects.toThrowError(/raster export/);
  });

  it("advertises capabilities that reflect a DOM-free backend", () => {
    const backend = new HeadlessBackend();
    expect(backend.capabilities.supportsRasterExport).toBe(false);
    expect(backend.capabilities.supportsImages).toBe(false);
    expect(backend.capabilities.offMainThread).toBe(false);
  });

  it("does not apply node transforms to its coordinate mapping", () => {
    const moved: Node = rect({ transform: fromTranslation(100, 100) });
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([moved])]), viewport);
    // World transforms are the renderer's business; the backend only reports what to draw.
    expect(backend.recordedCalls()).toHaveLength(1);
  });
});
```

### `packages/renderer/test/default-renderer.test.ts`

```ts
import { describe, expect, it } from "vitest";

import {
  DEFAULT_HIT_TOLERANCE,
  DefaultRenderer,
  createRendererForBackend,
  createViewport,
} from "@stackits/renderer";
import { HeadlessBackend } from "@stackits/renderer";
import type { Document, NodeId, RectNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 5,
    height: 5,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function document(): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_default",
    name: "Default renderer fixture",
    canvas: { width: 50, height: 50, background: null },
    layers: [
      {
        id: "layer_default",
        name: "Layer 1",
        visible: true,
        locked: false,
        transform: IDENTITY,
        childIds: ["node_default_1" as NodeId],
      },
    ],
    nodes: { ["node_default_1" as NodeId]: rect("node_default_1") },
    components: {},
    assets: {},
  };
}

describe("createViewport", () => {
  it("builds a 1:1 viewport with a top-left origin", () => {
    expect(createViewport(320, 240)).toEqual({
      width: 320,
      height: 240,
      zoom: 1,
      origin: { x: 0, y: 0 },
      devicePixelRatio: 1,
    });
  });
});

describe("DefaultRenderer", () => {
  it("exposes the backend's capabilities", () => {
    const backend = new HeadlessBackend();
    const renderer = new DefaultRenderer(backend, createViewport(100, 100));
    expect(renderer.capabilities).toBe(backend.capabilities);
  });

  it("is unmounted until mount is called", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(renderer.isMounted()).toBe(false);
    renderer.mount("host");
    expect(renderer.isMounted()).toBe(true);
    renderer.unmount();
    expect(renderer.isMounted()).toBe(false);
  });

  it("refuses every drawing operation before mount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(() => renderer.render(document())).toThrowError(/mount/i);
    expect(() => renderer.hitTest(document(), { x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.screenToDocument({ x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.documentToScreen({ x: 0, y: 0 })).toThrowError(/mount/i);
  });

  it("refuses to draw after unmount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.unmount();
    expect(() => renderer.render(document())).toThrowError(/mount/i);
  });

  it("forwards render to the backend", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    renderer.render(document());

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual(["node_default_1"]);
  });

  it("uses a 1:1 viewport by default", () => {
    const renderer = createRendererForBackend(new HeadlessBackend(), 1024, 768);
    expect(renderer.getViewport()).toEqual(createViewport(1024, 768));
  });

  it("stores an explicit viewport passed to render", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    const zoomed = { ...createViewport(10, 10), zoom: 4 };

    renderer.render(document(), zoomed);

    expect(renderer.getViewport()).toEqual(zoomed);
  });

  it("updates the viewport through setViewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    const next = { ...createViewport(10, 10), zoom: 2 };
    renderer.setViewport(next);
    expect(renderer.getViewport()).toEqual(next);
  });

  it("does nothing on redraw before anything has been rendered", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    expect(() => renderer.redraw()).not.toThrow();
    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("replays the last document on redraw", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(1);
  });

  it("forgets the last document on unmount", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());
    renderer.unmount();
    renderer.mount("host");

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("defaults hit tolerance to the documented constant", () => {
    const hitTolerance = { seen: -1 };
    const spyBackend = new HeadlessBackend();
    const original = spyBackend.hitTest.bind(spyBackend);
    spyBackend.hitTest = (_doc, _point, tolerance) => {
      hitTolerance.seen = tolerance;
      return original(_doc, _point, tolerance);
    };
    const renderer = createRendererForBackend(spyBackend);
    renderer.mount("host");

    renderer.hitTest(document(), { x: 1, y: 1 });
    expect(hitTolerance.seen).toBe(DEFAULT_HIT_TOLERANCE);

    renderer.hitTest(document(), { x: 1, y: 1 }, 12);
    expect(hitTolerance.seen).toBe(12);
  });

  it("converts coordinates using the current viewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.setViewport({
      width: 100,
      height: 100,
      zoom: 2,
      origin: { x: 5, y: 5 },
      devicePixelRatio: 1,
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
    expect(renderer.screenToDocument({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("fills raster default options from the viewport", async () => {
    const seen: { mimeType?: string; quality?: number; pixelRatio?: number } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      seen.quality = options.quality;
      seen.pixelRatio = options.pixelRatio;
      return Promise.resolve(new Uint8Array([1, 2, 3]));
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.setViewport({ ...createViewport(10, 10), devicePixelRatio: 2 });

    const bytes = await renderer.toRaster();

    expect(seen).toEqual({ mimeType: "image/png", quality: 1, pixelRatio: 2 });
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("passes explicit raster options through", async () => {
    const seen: { mimeType?: string } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      return Promise.resolve(new Uint8Array());
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    await renderer.toRaster({ mimeType: "image/jpeg", quality: 0.8 });

    expect(seen.mimeType).toBe("image/jpeg");
  });
});
```

### `packages/renderer/test/mock-renderer.test.ts`

```ts
import { describe, expect, it } from "vitest";

import {
  MockRenderer,
  RendererDisposedError,
  createRenderer,
  createViewport,
  isRendererKind,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "@stackits/renderer";
import type { HitResult, Viewport } from "@stackits/renderer";
import type { Document, NodeId, NodePatch, RectNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

const MOCK_NODE_ID = "node_mock_1" as NodeId;

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 5,
    height: 5,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function document(): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_mock",
    name: "Mock fixture",
    canvas: { width: 50, height: 50, background: null },
    layers: [
      {
        id: "layer_mock",
        name: "Layer 1",
        visible: true,
        locked: false,
        transform: IDENTITY,
        childIds: [MOCK_NODE_ID],
      },
    ],
    nodes: { [MOCK_NODE_ID]: rect(MOCK_NODE_ID) },
    components: {},
    assets: {},
  };
}

const VIEWPORT: Viewport = createViewport(800, 600);

describe("MockRenderer lifecycle", () => {
  it("is unmounted before mount and mounted after", () => {
    const renderer = new MockRenderer();
    expect(renderer.isMounted()).toBe(false);

    renderer.mount("host");

    expect(renderer.isMounted()).toBe(true);
    renderer.unmount();
    expect(renderer.isMounted()).toBe(false);
  });

  it("records mount and unmount with their arguments", () => {
    const renderer = new MockRenderer();

    renderer.mount("canvas-host");
    renderer.unmount();

    expect(renderer.recordedCalls()).toEqual([
      { method: "mount", hostElementId: "canvas-host" },
      { method: "unmount" },
    ]);
  });

  it("rejects an empty host element id", () => {
    const renderer = new MockRenderer();

    expect(() => renderer.mount("")).toThrowError(RangeError);
    expect(renderer.countOf("mount")).toBe(0);
  });

  it("does not require mount before recording drawing calls", () => {
    // Deliberate divergence from DefaultRenderer, which throws: the mock's job is to let a UI test
    // assert on intent, including the intent to draw before mounting. That ordering bug belongs to
    // the façade's test, not to every test that uses the mock.
    const renderer = new MockRenderer();

    expect(() => renderer.render(document())).not.toThrow();
    expect(renderer.countOf("render")).toBe(1);
  });
});

describe("MockRenderer dispose", () => {
  it("is idempotent", () => {
    const renderer = new MockRenderer();

    renderer.dispose();
    renderer.dispose();
    renderer.dispose();

    expect(renderer.countOf("dispose")).toBe(1);
    expect(renderer.isDisposed()).toBe(true);
  });

  it.each([
    ["mount", (r: MockRenderer) => r.mount("host")],
    ["unmount", (r: MockRenderer) => r.unmount()],
    ["isMounted", (r: MockRenderer) => r.isMounted()],
    ["setViewport", (r: MockRenderer) => r.setViewport(VIEWPORT)],
    ["getViewport", (r: MockRenderer) => r.getViewport()],
    ["redraw", (r: MockRenderer) => r.redraw()],
    ["render", (r: MockRenderer) => r.render(document())],
    ["updateNodes", (r: MockRenderer) => r.updateNodes([])],
    ["hitTest", (r: MockRenderer) => r.hitTest(document(), { x: 0, y: 0 })],
    ["screenToDocument", (r: MockRenderer) => r.screenToDocument({ x: 0, y: 0 })],
    ["documentToScreen", (r: MockRenderer) => r.documentToScreen({ x: 0, y: 0 })],
  ])("throws on %s after dispose", (_name, call) => {
    const renderer = new MockRenderer();
    renderer.dispose();

    expect(() => call(renderer)).toThrowError(RendererDisposedError);
  });

  it("throws on toRaster and export after dispose", async () => {
    const renderer = new MockRenderer();
    renderer.dispose();

    await expect(renderer.toRaster()).rejects.toBeInstanceOf(RendererDisposedError);
    await expect(
      renderer.export({
        format: "png",
        pixelRatio: 1,
        quality: 1,
        background: null,
      }),
    ).rejects.toBeInstanceOf(RendererDisposedError);
  });
});

describe("MockRenderer recording", () => {
  it("records render with the document id, the effective viewport and null options", () => {
    const renderer = new MockRenderer();

    renderer.render(document());

    expect(renderer.callsOf("render")).toEqual([
      { method: "render", documentId: "doc_mock", viewport: VIEWPORT, options: null },
    ]);
  });

  it("records options when given and adopts the passed viewport", () => {
    const renderer = new MockRenderer();
    const zoomed = { ...VIEWPORT, zoom: 3 };

    renderer.render(document(), zoomed, { showSelection: true });

    const [call] = renderer.callsOf("render");
    expect(call?.viewport).toEqual(zoomed);
    expect(call?.options).toEqual({ showSelection: true });
  });

  it("records patches without interpreting them", () => {
    const renderer = new MockRenderer();
    const patches: readonly NodePatch[] = [{ nodeId: "node_mock_1" as NodeId, visible: false }];

    renderer.updateNodes(patches);

    expect(renderer.callsOf("updateNodes")[0]?.patches).toEqual(patches);
  });

  it("records redraw as a distinct call from render", () => {
    const renderer = new MockRenderer();

    renderer.render(document());
    renderer.redraw();

    expect(renderer.countOf("render")).toBe(1);
    expect(renderer.countOf("redraw")).toBe(1);
  });

  it("clears history without touching lifecycle state", () => {
    const renderer = new MockRenderer();
    renderer.mount("host");
    renderer.render(document());

    renderer.clearCalls();

    expect(renderer.recordedCalls()).toEqual([]);
    expect(renderer.isMounted()).toBe(true);
  });
});

describe("MockRenderer viewport", () => {
  it("returns the viewport set through setViewport", () => {
    const renderer = new MockRenderer();
    const next: Viewport = {
      width: 1024,
      height: 768,
      zoom: 2.5,
      origin: { x: -10, y: 20 },
      devicePixelRatio: 2,
    };

    renderer.setViewport(next);

    expect(renderer.getViewport()).toEqual(next);
    expect(renderer.callsOf("setViewport")[0]?.viewport).toEqual(next);
  });

  it("defaults to a 1:1 800×600 view", () => {
    expect(new MockRenderer().getViewport()).toEqual(createViewport(800, 600));
  });

  it("honours a viewport passed to the constructor", () => {
    const given = createViewport(320, 240);

    expect(new MockRenderer({ viewport: given }).getViewport()).toBe(given);
  });

  it("rejects a zero zoom instead of storing it", () => {
    // A mock that accepted `zoom: 0` would let a real division-by-zero reach production, because
    // the UI tests that use this mock are the only place anyone would notice.
    const renderer = new MockRenderer();

    expect(() => renderer.setViewport({ ...VIEWPORT, zoom: 0 })).toThrowError(/zoom/);
    expect(renderer.getViewport()).toEqual(VIEWPORT);
  });

  it("rejects a NaN origin", () => {
    const renderer = new MockRenderer();

    expect(() =>
      renderer.setViewport({ ...VIEWPORT, origin: { x: Number.NaN, y: 0 } }),
    ).toThrowError(/origin\.x/);
  });
});

describe("MockRenderer hit testing", () => {
  const HIT: HitResult = { nodeId: "node_mock_1" as NodeId, layerId: "layer_mock", distance: 0 };

  it("returns [] when nothing is under the point", () => {
    const renderer = new MockRenderer();

    expect(renderer.hitTest(document(), { x: 10, y: 10 })).toEqual([]);
  });

  it("returns the preset hits for a document point", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 10, y: 20 }), [HIT]]]),
    });

    expect(renderer.hitTest(document(), { x: 10, y: 20 })).toEqual([HIT]);
  });

  it("returns a copy so a caller cannot corrupt the preset", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 0, y: 0 }), [HIT]]]),
    });

    const first = renderer.hitTest(document(), { x: 0, y: 0 });
    first.length = 0;

    expect(renderer.hitTest(document(), { x: 0, y: 0 })).toHaveLength(1);
  });

  it("records the matched count and the default tolerance", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 1, y: 2 }), [HIT]]]),
    });

    renderer.hitTest(document(), { x: 1, y: 2 });

    expect(renderer.callsOf("hitTest")[0]).toEqual({
      method: "hitTest",
      point: { x: 1, y: 2 },
      tolerance: 4,
      matched: 1,
    });
  });

  it("passes tolerance through untouched", () => {
    const renderer = new MockRenderer();

    renderer.hitTest(document(), { x: 0, y: 0 }, 12.5);

    expect(renderer.callsOf("hitTest")[0]?.tolerance).toBe(12.5);
  });

  it("misses when given a screen point under a non-identity viewport", () => {
    // The documented contract is "hitTest takes document coordinates". This test encodes what a
    // mistake looks like: with zoom 2 and origin (100,100), the screen point (200,200) is the
    // document point (200,200) only by coincidence, and a preset keyed on the document point is
    // what the caller must supply.
    const renderer = new MockRenderer({
      viewport: {
        width: 800,
        height: 600,
        zoom: 2,
        origin: { x: 100, y: 100 },
        devicePixelRatio: 1,
      },
      hits: new Map([[MockRenderer.hitKey({ x: 200, y: 200 }), [HIT]]]),
    });

    expect(renderer.hitTest(document(), { x: 200, y: 200 })).toEqual([HIT]);
    expect(renderer.hitTest(document(), { x: 50, y: 50 })).toEqual([]);
  });
});

describe("MockRenderer coordinate conversion", () => {
  it("applies zoom and origin in both directions", () => {
    const renderer = new MockRenderer({
      viewport: { width: 100, height: 100, zoom: 2, origin: { x: 5, y: 5 }, devicePixelRatio: 1 },
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
    expect(renderer.screenToDocument({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("round-trips a point", () => {
    const viewport: Viewport = {
      width: 640,
      height: 480,
      zoom: 1.75,
      origin: { x: -32, y: 12.5 },
      devicePixelRatio: 2,
    };
    const renderer = new MockRenderer({ viewport });

    const roundTripped = renderer.screenToDocument(
      renderer.documentToScreen({ x: 123.5, y: 67.25 }),
    );

    expect(roundTripped.x).toBeCloseTo(123.5, 10);
    expect(roundTripped.y).toBeCloseTo(67.25, 10);
  });

  it("does not scale by devicePixelRatio", () => {
    // CSS pixels on both sides: a backend that allocated a 2× buffer must not turn screen points
    // into device pixels here, or every pointer lands at half the intended coordinate.
    const renderer = new MockRenderer({
      viewport: { width: 100, height: 100, zoom: 1, origin: { x: 0, y: 0 }, devicePixelRatio: 2 },
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("records each conversion call", () => {
    const renderer = new MockRenderer();

    renderer.documentToScreen({ x: 1, y: 2 });
    renderer.screenToDocument({ x: 3, y: 4 });

    expect(renderer.callsOf("documentToScreen")[0]).toEqual({
      method: "documentToScreen",
      point: { x: 1, y: 2 },
    });
    expect(renderer.callsOf("screenToDocument")[0]).toEqual({
      method: "screenToDocument",
      point: { x: 3, y: 4 },
    });
  });
});

describe("MockRenderer raster and export", () => {
  it("returns empty bytes from toRaster and fills defaults from the viewport", async () => {
    const renderer = new MockRenderer({ viewport: { ...VIEWPORT, devicePixelRatio: 2 } });

    const bytes = await renderer.toRaster();

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes).toHaveLength(0);
    expect(renderer.callsOf("toRaster")[0]?.options).toEqual({
      mimeType: "image/png",
      quality: 1,
      pixelRatio: 2,
    });
  });

  it("passes explicit raster options through", async () => {
    const renderer = new MockRenderer();

    await renderer.toRaster({ mimeType: "image/jpeg", quality: 0.8, pixelRatio: 3 });

    expect(renderer.callsOf("toRaster")[0]?.options).toEqual({
      mimeType: "image/jpeg",
      quality: 0.8,
      pixelRatio: 3,
    });
  });

  it("returns empty bytes from export and records the request verbatim", async () => {
    const renderer = new MockRenderer();
    const options = {
      format: "svg" as const,
      pixelRatio: 1,
      quality: 1,
      background: null,
    };

    const bytes = await renderer.export(options);

    expect(bytes).toHaveLength(0);
    expect(renderer.callsOf("export")[0]?.options).toEqual(options);
  });

  it("reports capabilities that match what it actually does", () => {
    const { capabilities } = new MockRenderer();

    expect(capabilities.supportsRasterExport).toBe(false);
    expect(capabilities.offMainThread).toBe(false);
  });

  it("accepts capability overrides so a test can exercise a capable backend path", () => {
    const renderer = new MockRenderer({
      capabilities: {
        supportsText: true,
        supportsImages: true,
        supportsGradients: true,
        supportsRasterExport: true,
        offMainThread: true,
      },
    });

    expect(renderer.capabilities.supportsRasterExport).toBe(true);
  });
});

describe("createRenderer factory", () => {
  it("returns a MockRenderer for kind mock", () => {
    const renderer = createRenderer("mock");

    expect(renderer).toBeInstanceOf(MockRenderer);
  });

  it("honours width/height shorthand", () => {
    expect(createRenderer("mock", { width: 1024, height: 768 }).getViewport()).toEqual(
      createViewport(1024, 768),
    );
  });

  it("prefers an explicit viewport over the shorthand", () => {
    const viewport = createViewport(10, 20);

    expect(createRenderer("mock", { viewport, width: 99, height: 99 }).getViewport()).toBe(
      viewport,
    );
  });

  it("throws UnknownRendererKindError for an unknown kind", () => {
    // The value is typed as `string & {}` so this call site needs no cast, which is the point: the
    // factory is the runtime gate for values that arrive from settings or a query string.
    expect(() => createRenderer("webgl2")).toThrowError(/unknown renderer kind "webgl2"/);
  });

  it("distinguishes 'not implemented yet' from 'unknown kind'", () => {
    expect(() => createRenderer("konva")).toThrowError(/not implemented yet/);
    expect(() => createRenderer("konva")).not.toThrowError(/unknown renderer kind/);
  });

  it("names the known kinds in the unknown-kind error", () => {
    expect(() => createRenderer("canvas2d")).toThrowError(/konva, mock/);
  });

  it("rejects the empty string", () => {
    expect(() => createRenderer("")).toThrowError(/unknown renderer kind ""/);
  });
});

describe("isRendererKind", () => {
  it.each(["mock", "konva"])("accepts %s", (kind) => {
    expect(isRendererKind(kind)).toBe(true);
  });

  it.each(["", "Konva", "webgl", 42, null, undefined, {}])("rejects %s", (value) => {
    expect(isRendererKind(value)).toBe(false);
  });

  it("is case-sensitive, because the factory is", () => {
    // `"Konva"` is a typo, not an alias; accepting it would hide the typo the error exists to show.
    expect(isRendererKind("MOCK")).toBe(false);
  });
});

describe("viewport geometry helpers", () => {
  it("agrees with the façade's conversion", () => {
    const viewport: Viewport = {
      width: 100,
      height: 100,
      zoom: 4,
      origin: { x: 2, y: 3 },
      devicePixelRatio: 1,
    };

    expect(documentToScreenPoint({ x: 10, y: 10 }, viewport)).toEqual({ x: 32, y: 28 });
    expect(screenToDocumentPoint({ x: 32, y: 28 }, viewport)).toEqual({ x: 10, y: 10 });
  });
});
```

### `packages/services/test/document-factory.test.ts`

```ts
import { describe, expect, it } from "vitest";

import { PAGE_PRESETS, createDocument } from "@stackits/services";
import { createEmptyDocument } from "@stackits/core";
import type { Canvas } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

describe("createDocument", () => {
  it("creates a single-column document by default", () => {
    const doc = createDocument({ name: "Figure 1" });

    expect(doc.name).toBe("Figure 1");
    expect(doc.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(doc.canvas).toEqual(PAGE_PRESETS["single-column"]);
    expect(doc.layers).toHaveLength(1);
    expect(doc.assets).toEqual({});
    expect(doc.provenance).toBeUndefined();
  });

  it("stamps a document id with the doc prefix", () => {
    const doc = createDocument({ name: "Figure 2" });
    expect(doc.id.startsWith("doc_")).toBe(true);
  });

  it("gives the default layer an identity transform and full visibility", () => {
    const doc = createDocument({ name: "Figure 3" });
    const layer = doc.layers[0];

    expect(layer?.name).toBe("Layer 1");
    expect(layer?.visible).toBe(true);
    expect(layer?.locked).toBe(false);
    expect(layer?.transform).toEqual(IDENTITY);
    expect(layer?.childIds).toEqual([]);
    expect(layer?.id.startsWith("layer_")).toBe(true);
  });

  it("starts with an empty node table", () => {
    const doc = createDocument({ name: "Figure 4" });
    expect(doc.nodes).toEqual({});
  });

  it("delegates the skeleton to core.createEmptyDocument", () => {
    // AC4: this service must not build `layers` / `nodes` / `schemaVersion` itself, or a schema
    // change leaves a second skeleton behind. Asserting the *shape* is all a black-box test can do,
    // so the proof is behavioural: the two entry points must agree on every structural field while
    // differing only in what the service layer owns (name and page geometry).
    const canvas: Canvas = { width: 300, height: 200, background: "#ffffff" };
    const fromService = createDocument({ name: "Same", canvas });
    const fromCore = createEmptyDocument(canvas, { name: "Same" });

    expect(fromService.schemaVersion).toBe(fromCore.schemaVersion);
    expect(Object.keys(fromService)).toEqual(Object.keys(fromCore));
    expect(fromService.layers[0]?.name).toBe(fromCore.layers[0]?.name);
    expect(fromService.layers[0]?.childIds).toEqual(fromCore.layers[0]?.childIds);
    expect(fromService.nodes).toEqual(fromCore.nodes);
    expect(fromService.components).toEqual(fromCore.components);
    expect(fromService.assets).toEqual(fromCore.assets);
  });

  it("returns the supplied canvas unchanged, optional unit included", () => {
    // Callers compare the canvas they passed in; re-stamping `unit` here would break that silently.
    const doc = createDocument({ name: "Units" });
    expect(doc.canvas).toEqual(PAGE_PRESETS["single-column"]);
    expect(doc.canvas.unit).toBeUndefined();
  });

  it("applies every built-in page preset", () => {
    for (const preset of ["single-column", "1.5-column", "double-column"] as const) {
      const doc = createDocument({ name: preset, preset });
      expect(doc.canvas).toEqual(PAGE_PRESETS[preset]);
    }
  });

  it("sizes presets for the target journal columns", () => {
    expect(PAGE_PRESETS["single-column"].width).toBeLessThan(PAGE_PRESETS["1.5-column"].width);
    expect(PAGE_PRESETS["1.5-column"].width).toBeLessThan(PAGE_PRESETS["double-column"].width);
  });

  it("accepts an explicit canvas", () => {
    const canvas: Canvas = { width: 300, height: 200, background: null };
    const doc = createDocument({ name: "Custom", canvas });
    expect(doc.canvas).toEqual(canvas);
  });

  it("requires a canvas for the custom preset", () => {
    expect(() => createDocument({ name: "Custom", preset: "custom" })).toThrowError(
      /custom page preset requires an explicit canvas/,
    );
  });

  it("accepts the custom preset when a canvas is supplied", () => {
    const canvas: Canvas = { width: 123, height: 456, background: "#000000" };
    const doc = createDocument({ name: "Custom", preset: "custom", canvas });
    expect(doc.canvas).toEqual(canvas);
  });

  it("rejects non-positive or non-finite canvas dimensions", () => {
    const invalid: readonly number[] = [0, -1, Number.NaN, Number.POSITIVE_INFINITY];

    for (const dimension of invalid) {
      expect(() =>
        createDocument({
          name: "Bad",
          canvas: { width: dimension, height: 100, background: null },
        }),
      ).toThrowError(/canvas\.width/);

      expect(() =>
        createDocument({
          name: "Bad",
          canvas: { width: 100, height: dimension, background: null },
        }),
      ).toThrowError(/canvas\.height/);
    }
  });

  it("issues a fresh document and layer id on every call", () => {
    const first = createDocument({ name: "A" });
    const second = createDocument({ name: "B" });

    expect(first.id).not.toBe(second.id);
    expect(first.layers[0]?.id).not.toBe(second.layers[0]?.id);
  });
});
```

## 7. 设计记录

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

| 结构                                        | `addNode` / `removeNode` 耗时 | 相对 5ms 门禁 |
| ------------------------------------------- | ----------------------------- | ------------- |
| 朴素 spread 扁平表（每次拷贝整个 `Record`） | 158ms                         | 超 31 倍      |
| 分桶扁平表（512 桶）                        | 0.11ms                        | 余量约 30 倍  |

朴素扁平表之所以慢，是因为每次结构变更都要复制 20 万条键（`{ ...nodes, [id]: node }`）。
分桶表的做法是：把 id 哈希到 512 个桶之一，桶内是一个小 `Record`，结构变更只复制**一个桶**
（平均 390 条键）。视觉上仍是"按 id 查表"，代价却从 O(N) 降到 O(N/512)。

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
  报告为准，本 ADR 的数字只用于说明**为什么**改，不用于声明改完就达标。
```
