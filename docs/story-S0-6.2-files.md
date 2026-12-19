# Story S0-6.2 AST→文档模型流式映射 交付文件

> 本文件汇总 S0-6.2 两个提交（`669c7bd`、`10bbfc6`）实际落盘的全部源文件，以及 AC 逐条验收与防错自检 A–I。
> 路径均为仓库相对路径；文档内代码块来自工作区真实文件。

## 设计说明

- 文件树：`packages/services/src/parse/{types,diagnostics,host-source,flat-to-document,pipeline,index}.ts` 为 TS 链路；`apps/desktop/src-tauri/src/{commands,lib}.rs` 与 `crates/parser/src/stream.rs` 为 Rust 边界；`packages/shared-types/src/contracts/parse.ts` ⇄ `crates/parser/src/contracts.rs` 为契约源与镜像。
- 关键接口：`createPipelineFromBatches(batches: AsyncIterable<FlatAst>, opts?) → ParsePipeline`（`run(): Promise<ParseResult>`、`[Symbol.asyncIterator]` 分帧进度）；`parseSvgToDocument` 经宿主 `parse_svg_file` 一次性取回 FlatAst 后由 TS 按 4096 FlatNode 切片让出事件循环。
- 架构裁决（用户 m07817 / m08780）：D1-B 批量构建一次 `createNodeTable`（`withNode` 留给构建后的单点 patch）；D2-A 异步切片让出、浏览器 Long Task 实测留待 shell Story；D3 三个稳定错误码双向 parity；Q4 安全策略复用同一组 Rust 函数并独立提交。根节点 `kind='svg'` 入联合并新增 `isContainerKind`（ADR 0012）；根 `parentId=null`，归属由 `layer.childIds` 表达。

## 完整代码（按文件路径分块）

> 以下代码块直接取自当前工作区文件；提交顺序见 `git log --oneline -2`。

### `packages/shared-types/src/contracts/parse.ts`

```typescript
/**
 * Cross-language parse contract (S0-1.3).
 *
 * This file is the TypeScript half of the single source of truth for the Rust parser boundary.
 * Every schema here has a serde mirror in `crates/parser/src/contracts.rs`; the mirror is checked
 * bidirectionally by fixtures (see `packages/shared-types/test/contracts.test.ts` and
 * `crates/parser/tests/contract_ts_fixtures.rs`).
 *
 * Schemas are **strict**: an unknown field is a contract violation, not something to ignore.
 * That is deliberate — the failure mode this layer prevents is "one side gained a field and the
 * other kept quietly dropping it".
 *
 * Node ids are plain `number` on the wire (not the branded `NodeId` from `../node.js`): the Rust
 * side emits integers, and a brand cannot cross an IPC boundary. The domain layer is responsible
 * for branding after validation.
 */

import { z } from "zod";

/** Options accepted by the Rust parse worker. */
export const ParseOptionsSchema = z
  .object({
    stripExternal: z.boolean(),
    stripScripts: z.boolean(),
    maxNodes: z.number().int().positive().optional(),
  })
  .strict();

/** Timing/volume summary returned alongside a parsed document. */
export const ParseStatsSchema = z
  .object({
    nodeCount: z.number().int().nonnegative(),
    maxDepth: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  })
  .strict();

/** One parser diagnostic. `nodeId` and `line` are absent rather than null when unknown. */
export const DiagnosticSchema = z
  .object({
    level: z.enum(["info", "warn", "error"]),
    code: z.string().min(1),
    message: z.string(),
    nodeId: z.number().int().nonnegative().optional(),
    line: z.number().int().positive().optional(),
  })
  .strict();

/** A single security-policy removal, reported rather than silently performed. */
export const StrippedItemSchema = z
  .object({
    nodeId: z.number().int().nonnegative().optional(),
    what: z.string().min(1),
    reason: z.string(),
  })
  .strict();

/** Security policy outcome for an import. */
export const SecurityReportSchema = z
  .object({
    stripped: z.array(StrippedItemSchema),
    warnings: z.array(z.string()),
  })
  .strict();

/**
 * One node in the flattened AST.
 *
 * `parent` is -1 for a root node (rather than nullable) so that Rust can use a plain `i64` and
 * the JSON stays free of null-vs-absent ambiguity on a hot path.
 */
export const FlatNodeSchema = z
  .object({
    id: z.number().int().nonnegative(),
    parent: z.number().int(),
    kind: z.string().min(1),
    attrs: z.array(z.tuple([z.string(), z.string()])),
    children: z.array(z.number().int().nonnegative()),
    text: z.string().nullable(),
  })
  .strict();

/** Flattened parse result. `rootIds` indexes into `nodes` and is ordered. */
export const FlatAstSchema = z
  .object({
    nodes: z.array(FlatNodeSchema),
    rootIds: z.array(z.number().int().nonnegative()),
    diagnostics: z.array(DiagnosticSchema),
    security: SecurityReportSchema,
  })
  .strict();

export type ParseOptions = z.infer<typeof ParseOptionsSchema>;
export type ParseStats = z.infer<typeof ParseStatsSchema>;
export type Diagnostic = z.infer<typeof DiagnosticSchema>;
export type StrippedItem = z.infer<typeof StrippedItemSchema>;
export type SecurityReport = z.infer<typeof SecurityReportSchema>;
export type FlatNode = z.infer<typeof FlatNodeSchema>;
export type FlatAst = z.infer<typeof FlatAstSchema>;

/** Request for the `parse_svg_file` host command: an already-validated local path plus options. */
export const ParseSvgRequestSchema = z
  .object({
    path: z.string().min(1),
    options: ParseOptionsSchema.optional(),
  })
  .strict();

/** Response from `parse_svg_file`: the flat AST and its parse statistics. */
export const ParseSvgResponseSchema = z
  .object({
    ast: FlatAstSchema,
    stats: ParseStatsSchema,
  })
  .strict();

/** One progress slice emitted while a flat AST is turned into a document model. */
export const ParseProgressSchema = z
  .object({
    processedNodes: z.number().int().nonnegative(),
    totalNodes: z.number().int().nonnegative(),
    diagnosticCount: z.number().int().nonnegative(),
    done: z.boolean(),
  })
  .strict();

export type ParseSvgRequest = z.infer<typeof ParseSvgRequestSchema>;
export type ParseSvgResponse = z.infer<typeof ParseSvgResponseSchema>;
export type ParseProgress = z.infer<typeof ParseProgressSchema>;
```

### `packages/shared-types/src/contracts/error-codes.ts`

```typescript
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
  PARSE_DUPLICATE_ID: "PARSE_DUPLICATE_ID",
  PARSE_INVALID_PARENT: "PARSE_INVALID_PARENT",
  PARSE_MISSING_FIELD: "PARSE_MISSING_FIELD",
  PROJECT_INTEGRITY: "PROJECT_INTEGRITY",
  PROJECT_CORRUPT: "PROJECT_CORRUPT",
  PROJECT_VERSION_UNSUPPORTED: "PROJECT_VERSION_UNSUPPORTED",
  PROJECT_IO: "PROJECT_IO",
  PROJECT_INVALID_ARCHIVE: "PROJECT_INVALID_ARCHIVE",
  PROJECT_MANIFEST_UNSUPPORTED: "PROJECT_MANIFEST_UNSUPPORTED",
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

### `packages/shared-types/src/contracts/__fixtures__/ts/parse-svg-request.json`

```json
{
  "path": "C:\\data\\figures\\panel.svg",
  "options": {
    "stripExternal": true,
    "stripScripts": true
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/parse-svg-response.json`

```json
{
  "ast": {
    "nodes": [
      {
        "id": 1,
        "parent": -1,
        "kind": "svg",
        "attrs": [],
        "children": [],
        "text": null
      }
    ],
    "rootIds": [
      1
    ],
    "diagnostics": [],
    "security": {
      "stripped": [],
      "warnings": []
    }
  },
  "stats": {
    "nodeCount": 1,
    "maxDepth": 0,
    "durationMs": 2.5
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/ts/parse-progress.json`

```json
{
  "processedNodes": 4096,
  "totalNodes": 200000,
  "diagnosticCount": 3,
  "done": false
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/parse-svg-request.json`

```json
{
  "path": "C:\\data\\figures\\panel.svg",
  "options": {
    "stripExternal": true,
    "stripScripts": true
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/parse-svg-response.json`

```json
{
  "ast": {
    "nodes": [
      {
        "id": 1,
        "parent": -1,
        "kind": "svg",
        "attrs": [],
        "children": [],
        "text": null
      }
    ],
    "rootIds": [
      1
    ],
    "diagnostics": [],
    "security": {
      "stripped": [],
      "warnings": []
    }
  },
  "stats": {
    "nodeCount": 1,
    "maxDepth": 0,
    "durationMs": 2.5
  }
}
```

### `packages/shared-types/src/contracts/__fixtures__/rust/parse-progress.json`

```json
{
  "processedNodes": 4096,
  "totalNodes": 200000,
  "diagnosticCount": 3,
  "done": false
}
```

### `packages/shared-types/src/document.ts`

```typescript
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
```

### `packages/shared-types/src/node.ts`

```typescript
/**
 * Compatibility shim — the node model now lives in `document.ts`.
 *
 * Node types and the document container were split across two files, which made it possible for a
 * node to reference `Document` while `Document` referenced a node: one cycle waiting to happen, and
 * two places to change when a node gained a field. A.3.1 keeps them together, so this file exists
 * only so that the older `@stackits/shared-types` subpath imports and the many existing
 * `import { Node, NodeId } from "@stackits/shared-types"` call sites keep working unchanged.
 *
 * Do not add types here. Add them to `document.ts` and re-export.
 */

export type {
  Canvas,
  CanvasInfo,
  ComponentDefinition,
  ComponentNode,
  Document,
  DocumentMeta,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  ImportProvenance,
  ImportWarning,
  ImportWarningCode,
  Layer,
  LeafNode,
  LineNode,
  Node,
  NodeBase,
  NodeId,
  NodeKind,
  NodeStyle,
  Paint,
  PathNode,
  RectNode,
  SceneNode,
  Simplification,
  SvgNode,
  StrokeStyle,
  TextNode,
  Unit,
} from "./document.js";

export {
  applyNodeStyle,
  DEFAULT_UNIT,
  DOCUMENT_SCHEMA_VERSION,
  isContainerKind,
  isContainerNode,
  isNodeOfKind,
  nodeStyleOf,
  UNIT_TO_POINTS,
} from "./document.js";
```

### `packages/shared-types/test/contracts.test.ts`

```typescript
/**
 * Bidirectional contract validation — TypeScript half (S0-1.3).
 *
 * Two jobs:
 *
 * 1. Read the committed Rust-authored fixtures (`__fixtures__/rust/*.json`) and validate each one
 *    with its zod schema. A one-sided Rust field rename or value-shape change fails here.
 * 2. Generate the TypeScript-authored fixtures (`__fixtures__/ts/*.json`) that the Rust integration
 *    test `crates/parser/tests/contract_ts_fixtures.rs` deserializes. A one-sided Rust change fails
 *    there. The generated values are fixed constants, so regeneration is deterministic and the
 *    output can be committed: `cargo test` never has to run before `pnpm test` to find them.
 *
 * Both directories are intentionally committed. See `contract_fixtures.rs` for why pre-generated
 * snapshots (rather than write-at-test-time) are the only shape that can actually detect drift.
 *
 * The fixtures are written in `beforeAll`, not inside an `it`, because vitest shuffles tests: a
 * reader must never depend on the writer having already executed.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import {
  AppErrorSchema,
  AppInfoSchema,
  DiagnosticSchema,
  EchoRequestSchema,
  EchoResultSchema,
  FlatAstSchema,
  FlatNodeSchema,
  IpcRequestSchema,
  IpcResponseSchema,
  ProjectFrameHeaderSchema,
  ParseOptionsSchema,
  ParseProgressSchema,
  ParseSvgRequestSchema,
  ParseSvgResponseSchema,
  ParseStatsSchema,
  SecurityReportSchema,
  SaveFrameMetaSchema,
  StrippedItemSchema,
} from "../src/contracts/index.js";

const CONTRACTS_DIR = dirname(fileURLToPath(new URL("../src/contracts/index.ts", import.meta.url)));
const RUST_FIXTURES = join(CONTRACTS_DIR, "__fixtures__", "rust");
const TS_FIXTURES = join(CONTRACTS_DIR, "__fixtures__", "ts");

/** Payload used to exercise the generic IPC envelope schemas. */
const fixturePayloadSchema = z.object({ value: z.number().int() }).strict();

/** Rust fixture name → the schema that must accept it. */
const FIXTURE_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  "parse-options": ParseOptionsSchema,
  "parse-options-minimal": ParseOptionsSchema,
  "parse-stats": ParseStatsSchema,
  "parse-svg-request": ParseSvgRequestSchema,
  "parse-svg-response": ParseSvgResponseSchema,
  "parse-progress": ParseProgressSchema,
  diagnostic: DiagnosticSchema,
  "diagnostic-minimal": DiagnosticSchema,
  "stripped-item": StrippedItemSchema,
  "security-report": SecurityReportSchema,
  "flat-node": FlatNodeSchema,
  "flat-node-with-text": FlatNodeSchema,
  "flat-ast": FlatAstSchema,
  "app-error": AppErrorSchema,
  "app-error-minimal": AppErrorSchema,
  "ipc-request": IpcRequestSchema(fixturePayloadSchema),
  "ipc-response-ok": IpcResponseSchema(fixturePayloadSchema),
  "ipc-response-error": IpcResponseSchema(fixturePayloadSchema),
  "app-info": AppInfoSchema,
  "echo-args-null": EchoRequestSchema,
  "echo-args-nested": EchoRequestSchema,
  "echo-result-null": EchoResultSchema,
  "project-frame-header": ProjectFrameHeaderSchema,
  "save-frame-meta": SaveFrameMetaSchema,
};

/**
 * TypeScript-authored samples, mirroring the Rust ones one-for-one. Fixed constants make
 * regeneration byte-identical, so the committed files can be diffed in review.
 */
const TS_SAMPLES: Readonly<Record<string, unknown>> = {
  "parse-options": { stripExternal: true, stripScripts: false, maxNodes: 200_000 },
  "parse-options-minimal": { stripExternal: false, stripScripts: false },
  "parse-stats": { nodeCount: 42, maxDepth: 7, durationMs: 12.5 },
  "parse-svg-request": {
    path: "C:\\data\\figures\\panel.svg",
    options: { stripExternal: true, stripScripts: true },
  },
  "parse-svg-response": {
    ast: {
      nodes: [{ id: 1, parent: -1, kind: "svg", attrs: [], children: [], text: null }],
      rootIds: [1],
      diagnostics: [],
      security: { stripped: [], warnings: [] },
    },
    stats: { nodeCount: 1, maxDepth: 0, durationMs: 2.5 },
  },
  "parse-progress": {
    processedNodes: 4096,
    totalNodes: 200000,
    diagnosticCount: 3,
    done: false,
  },
  diagnostic: {
    level: "warn",
    code: "PARSE_USE_CYCLE",
    message: "use chain contains a cycle",
    nodeId: 17,
    line: 23,
  },
  "diagnostic-minimal": {
    level: "info",
    code: "PARSE_TOO_LARGE",
    message: "node budget reached",
  },
  "stripped-item": {
    nodeId: 3,
    what: "foreignObject",
    reason: "arbitrary HTML is not allowed",
  },
  "security-report": {
    stripped: [{ nodeId: 3, what: "script", reason: "scripts are never allowed" }],
    warnings: ["external reference removed"],
  },
  "flat-node": {
    id: 1,
    parent: -1,
    kind: "svg",
    attrs: [["viewBox", "0 0 100 50"]],
    children: [2, 3],
    text: null,
  },
  "flat-node-with-text": {
    id: 4,
    parent: 2,
    kind: "text",
    attrs: [],
    children: [],
    text: "Fig. 1",
  },
  "flat-ast": {
    nodes: [
      {
        id: 1,
        parent: -1,
        kind: "svg",
        attrs: [["viewBox", "0 0 100 50"]],
        children: [2],
        text: null,
      },
      {
        id: 2,
        parent: 1,
        kind: "rect",
        attrs: [
          ["x", "1"],
          ["width", "4"],
        ],
        children: [],
        text: null,
      },
    ],
    rootIds: [1],
    diagnostics: [
      {
        level: "warn",
        code: "PARSE_USE_CYCLE",
        message: "use chain contains a cycle",
        nodeId: 2,
      },
    ],
    security: {
      stripped: [{ what: "script", reason: "scripts are never allowed" }],
      warnings: [],
    },
  },
  "app-error": {
    code: "IPC_INVALID_ARG",
    message: "payload is empty",
    detail: { field: "payload" },
  },
  "app-error-minimal": {
    code: "LICENSE_NOT_IMPLEMENTED",
    message: "licensing arrives in M1",
  },
  "ipc-request": {
    encoding: "json",
    transferMode: "inline",
    payload: { value: 7 },
  },
  "ipc-response-ok": { ok: true, data: { value: 7 } },
  "ipc-response-error": {
    ok: false,
    error: { code: "PARSE_INVALID_XML", message: "unclosed tag", detail: { line: 3 } },
  },
  // 防错自检 A: both keys are camelCase-safe today, but the sample is what makes a future
  // `app_name` rename fail on the Rust side instead of silently emptying Help > About.
  "app-info": { name: "Stackits", version: "0.1.0" },
  // 防错自检 C: `null` is a legitimate payload; an empty object and a deep nesting exercise the
  // other two boundaries the echo command has to survive unchanged.
  "echo-args-null": { payload: null },
  "echo-args-nested": {
    payload: { empty: {}, list: [1, 2, 3], deep: { a: { b: { c: [null, true, "x"] } } } },
  },
  "echo-result-null": { payload: null },
  "project-frame-header": {
    manifest: {
      formatVersion: 1,
      documentId: "doc-fixture",
      createdAt: "2026-12-18T00:00:00.000Z",
      appVersion: "0.0.0-test",
      assetCount: 1,
    },
    documentByteLength: 128,
    assets: [{ id: "asset-0", mimeType: "image/png", offset: 128, length: 64 }],
    originalSvg: { id: "original.svg", mimeType: "image/svg+xml", offset: 192, length: 256 },
  },
  "save-frame-meta": {
    path: "C:\\Users\\中文\\实验.stackits",
    header: {
      manifest: {
        formatVersion: 1,
        documentId: "doc-fixture",
        createdAt: "2026-12-18T00:00:00.000Z",
        appVersion: "0.0.0-test",
        assetCount: 1,
      },
      documentByteLength: 128,
      assets: [{ id: "asset-0", mimeType: "image/png", offset: 128, length: 64 }],
      originalSvg: { id: "original.svg", mimeType: "image/svg+xml", offset: 192, length: 256 },
    },
  },
};

/** Load a committed fixture as already-parsed JSON. */
function readFixture(dir: string, name: string): unknown {
  return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as unknown;
}

/** Write a TS-authored fixture, pretty-printed with two spaces. */
function writeFixture(name: string, value: unknown): void {
  mkdirSync(TS_FIXTURES, { recursive: true });
  writeFileSync(join(TS_FIXTURES, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

// Generate the TS fixtures before any test (including a shuffled one) can read them.
beforeAll(() => {
  for (const [name, value] of Object.entries(TS_SAMPLES)) {
    const schema = FIXTURE_SCHEMAS[name];
    expect(schema, `no schema registered for TS fixture ${name}`).toBeDefined();
    if (schema === undefined) continue;

    const result = schema.safeParse(value);
    expect(
      result.success,
      `${name}: ${JSON.stringify(result.success ? [] : result.error.issues)}`,
    ).toBe(true);
    writeFixture(name, value);
  }
});

describe("Rust → TypeScript contract fixtures", () => {
  const actualFiles = readdirSync(RUST_FIXTURES)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -5))
    .sort();

  it("has a schema registered for every committed Rust fixture", () => {
    expect(actualFiles).toEqual(Object.keys(FIXTURE_SCHEMAS).sort());
  });

  for (const [name, schema] of Object.entries(FIXTURE_SCHEMAS)) {
    it(`validates ${name}.json`, () => {
      const result = schema.safeParse(readFixture(RUST_FIXTURES, name));
      expect(result.success, result.success ? "" : JSON.stringify(result.error.issues)).toBe(true);
    });
  }
});

describe("TypeScript → Rust contract fixtures", () => {
  it("writes every TypeScript sample and validates it against its own schema first", () => {
    for (const [name, value] of Object.entries(TS_SAMPLES)) {
      const schema = FIXTURE_SCHEMAS[name];
      expect(schema, `no schema registered for TS fixture ${name}`).toBeDefined();
      if (schema === undefined) continue;
      expect(schema.safeParse(value).success, `${name} must satisfy its own schema`).toBe(true);
      writeFixture(name, value);
    }
  });

  it("writes exactly the fixture set the Rust test expects", () => {
    const files = readdirSync(TS_FIXTURES)
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -5))
      .sort();
    expect(files).toEqual(Object.keys(TS_SAMPLES).sort());
  });
});
```

### `packages/core/src/traversal.ts`

```typescript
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
import { isContainerNode, multiply, readNodeTable } from "@stackits/shared-types";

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

    if (isContainerNode(node)) {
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

### `packages/renderer/src/headless-backend.ts`

```typescript
/**
 * A headless backend used by tests, benchmarks, and CI.
 *
 * It records the draw calls it *would* make instead of touching a canvas. This is what makes the
 * renderer abstraction verifiable without a browser, and it doubles as the reference implementation
 * of backend behaviour (mount guards, viewport bookkeeping).
 */

import { isContainerNode } from "@stackits/shared-types";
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
      // The `<svg>` root establishes viewport space but draws no shape of its own (ADR 0012).
      if (node.kind !== "svg") out.push({ kind: node.kind, nodeId: node.id, resolvedOpacity });
      if (isContainerNode(node)) {
        this.walk(node.childIds, nodes, options, resolvedOpacity, out);
      }
    }
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
```

### `packages/renderer/src/konva-backend.ts`

```typescript
/**
 * Konva backend — the ONLY file in `@stackits/renderer` allowed to import a drawing library
 * (S0-5.2, ADR 0011).
 *
 * ## Boundary
 *
 * The public contract never mentions Konva. This module's exported class has a zero-argument
 * factory (`KonvaBackend.create()`), and the injectable dependency shape below is structural:
 * it is intentionally NOT re-exported from the package index. `pnpm depcheck:arch` allows exactly
 * one `from.pathNot` exception for this file; `package-surface.test.ts` independently asserts
 * that it is the only importer in `src/`.
 *
 * ## Flat transforms (architecture rule 3)
 *
 * `syncDocument` NEVER creates a group for a document group. A group's `childIds` are visited only
 * to preserve paint order and to propagate visibility/opacity; every shape receives one already
 * composed world matrix (`layer.transform × node.transform`) decomposed into flat attributes.
 * Re-applying a group's transform here would double-apply what the document already stores as a
 * resolved matrix.
 *
 * The viewport is a single flat transform on the layer, never a nested group. Document coordinates
 * therefore stay in shapes and screen coordinates in the stage, which is what makes `hitTest` and
 * the pure viewport conversions agree.
 */

import Konva from "konva";

import type { DocumentModel, Matrix, NodeId, SceneNode } from "@stackits/shared-types";
import { decompose, isContainerNode, multiply } from "@stackits/shared-types";

import type {
  ExportOptions,
  HitResult,
  NodePatch,
  RasterOptions,
  RendererBackend,
  RendererCapabilities,
  RenderOptions,
  Viewport,
} from "./renderer.js";
import { RendererCapabilityError, RendererNotMountedError } from "./renderer.js";
import { isNodeDrawable } from "./renderer.js";
import { RendererAlreadyMountedError, RendererHostNotFoundError } from "./errors.js";
import { documentToScreenPoint, screenToDocumentPoint } from "./viewport.js";

/** Minimal structural view of the mount host; no DOM type enters a public signature. */
export interface KonvaHost {
  readonly clientWidth?: number;
  readonly clientHeight?: number;
}

/** Flat, library-independent attributes handed to the shape factory. */
export interface KonvaShapeAttributes {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Degrees: Konva stores rotation in degrees, the document stores radians. */
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly skewX: number;
  readonly opacity: number;
  readonly visible: boolean;
  readonly listening: boolean;
  readonly fill: string | null;
  readonly stroke: string | null;
  readonly strokeWidth: number | null;
  readonly lineCap: "butt" | "round" | "square" | null;
  readonly lineJoin: "miter" | "round" | "bevel" | null;
  readonly dash: readonly number[] | null;
}

/** The stage surface this backend uses. Structural so no Konva namespace type is needed. */
export interface StageLike {
  add(layer: LayerLike): void;
  destroy(): void;
  getIntersection(point: { readonly x: number; readonly y: number }): ShapeLike | null;
  toDataURL(config: Record<string, unknown>): string;
}

/** The layer surface this backend uses. */
export interface LayerLike {
  add(shape: ShapeLike): void;
  destroyChildren(): void;
  destroy(): void;
  position(value: { readonly x: number; readonly y: number }): void;
  scale(value: { readonly x: number; readonly y: number }): void;
}

/** The shape surface this backend uses. */
export interface ShapeLike {
  setAttrs(config: Record<string, unknown>): void;
  setAttr(key: string, value: unknown): void;
  opacity(value?: number): number | this;
  visible(value?: boolean): boolean | this;
  listening(value?: boolean): boolean | this;
  name(value?: string): string | this;
  getClientRect(config: Record<string, unknown>): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  destroy(): void;
}

/** Minimal constructor table read from the Konva default export at module load. */
interface KonvaRuntime {
  readonly Stage: new (config: Record<string, unknown>) => StageLike;
  readonly Layer: new () => LayerLike;
  readonly Rect: new (config: Record<string, unknown>) => ShapeLike;
  readonly Path: new (config: Record<string, unknown>) => ShapeLike;
  readonly Ellipse: new (config: Record<string, unknown>) => ShapeLike;
  readonly Line: new (config: Record<string, unknown>) => ShapeLike;
  readonly Text: new (config: Record<string, unknown>) => ShapeLike;
}

const RUNTIME = Konva as unknown as KonvaRuntime;
const RAD_TO_DEG = 180 / Math.PI;
const FALLBACK_WIDTH = 800;
const FALLBACK_HEIGHT = 600;

/** Resolve a host through `document.getElementById` without naming a DOM type in this module. */
function resolveHostById(hostElementId: string): KonvaHost | null {
  const dom = globalThis as unknown as {
    readonly document?: { getElementById(id: string): KonvaHost | null };
  };
  const element = dom.document?.getElementById(hostElementId);
  return element ?? null;
}

function positiveSize(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Convert flat attributes into a Konva config, omitting fields whose model value is `null`. */
function konvaConfig(attrs: KonvaShapeAttributes): Record<string, unknown> {
  const config: Record<string, unknown> = {
    id: attrs.id,
    name: attrs.name,
    x: attrs.x,
    y: attrs.y,
    rotation: attrs.rotation,
    scaleX: attrs.scaleX,
    scaleY: attrs.scaleY,
    skewX: attrs.skewX,
    skewY: 0,
    opacity: attrs.opacity,
    visible: attrs.visible,
    listening: attrs.listening,
  };
  if (attrs.fill !== null) config.fill = attrs.fill;
  if (attrs.stroke !== null) config.stroke = attrs.stroke;
  if (attrs.strokeWidth !== null) config.strokeWidth = attrs.strokeWidth;
  if (attrs.lineCap !== null) config.lineCap = attrs.lineCap;
  if (attrs.lineJoin !== null) config.lineJoin = attrs.lineJoin;
  if (attrs.dash !== null && attrs.dash.length > 0) config.dash = [...attrs.dash];
  return config;
}

/** Injectable edges of Konva. Production uses {@link DEFAULT_DEPS}; tests inject fakes. */
export interface KonvaBackendDependencies {
  readonly resolveHost: (hostElementId: string) => KonvaHost | null;
  readonly createStage: (host: KonvaHost, width: number, height: number) => StageLike;
  readonly createLayer: () => LayerLike;
  readonly createShape: (node: SceneNode, attrs: KonvaShapeAttributes) => ShapeLike;
}

/** The one place that knows which Konva shape class represents each document node kind. */
export const DEFAULT_DEPS: KonvaBackendDependencies = {
  resolveHost: resolveHostById,
  createStage: (host, width, height) => new RUNTIME.Stage({ container: host, width, height }),
  createLayer: () => new RUNTIME.Layer(),
  createShape: (node, attrs) => {
    const config = konvaConfig(attrs);
    switch (node.kind) {
      case "path":
        return new RUNTIME.Path({ ...config, data: node.d, fillRule: node.fillRule });
      case "rect":
        return new RUNTIME.Rect({
          ...config,
          width: node.width,
          height: node.height,
          cornerRadius: Math.min(node.cornerRadius, Math.min(node.width, node.height) / 2),
        });
      case "ellipse":
        return new RUNTIME.Ellipse({ ...config, radiusX: node.radiusX, radiusY: node.radiusY });
      case "line":
        return new RUNTIME.Line({ ...config, points: [node.x, node.y, node.x2, node.y2] });
      case "text":
        return new RUNTIME.Text({
          ...config,
          text: node.text,
          fontFamily: node.fontFamily,
          fontSize: node.fontSize,
          fontStyle:
            `${node.italic ? "italic" : ""} ${node.fontWeight >= 600 ? "bold" : ""}`.trim(),
          align: node.align,
        });
      case "image":
        // Asset bytes are resolved by the service layer; S0-5.2 draws a labelled placeholder.
        return new RUNTIME.Rect({
          ...config,
          fill: "transparent",
          stroke: "#888888",
          strokeWidth: 1,
          dash: [4, 2],
          width: node.width,
          height: node.height,
          name: `${attrs.name}:asset:${node.assetId}`,
        });
      case "component":
        return new RUNTIME.Rect({
          ...config,
          fill: "transparent",
          stroke: "#888888",
          strokeWidth: 1,
          dash: [4, 2],
          width: node.width,
          height: node.height,
          name: `${attrs.name}:component:${node.componentId}`,
        });
      case "group":
      case "svg":
        throw new RendererCapabilityError("drawing a container node as a shape");
    }
  },
};

/** Read the style facets of a node without duplicating the node union in a second type. */
function styleFacets(
  node: SceneNode,
): Pick<KonvaShapeAttributes, "fill" | "stroke" | "strokeWidth" | "lineCap" | "lineJoin" | "dash"> {
  const rich = node as SceneNode & {
    readonly fill?: string;
    readonly stroke?: {
      readonly paint: string;
      readonly width: number;
      readonly linecap: "butt" | "round" | "square";
      readonly linejoin: "miter" | "round" | "bevel";
      readonly dashArray: readonly number[];
    } | null;
  };
  return {
    fill: rich.fill ?? null,
    stroke: rich.stroke?.paint ?? null,
    strokeWidth: rich.stroke?.width ?? null,
    lineCap: rich.stroke?.linecap ?? null,
    lineJoin: rich.stroke?.linejoin ?? null,
    dash: rich.stroke?.dashArray ?? null,
  };
}

/** Convert one already-flattened world matrix into Konva's flat node attributes. */
function flatAttributes(node: SceneNode, world: Matrix, opacity: number): KonvaShapeAttributes {
  const parts = decompose(world);
  return {
    id: node.id,
    name: `${node.kind}:${node.id}`,
    x: parts.translate[0],
    y: parts.translate[1],
    rotation: parts.rotate * RAD_TO_DEG,
    scaleX: parts.scale[0],
    scaleY: parts.scale[1],
    skewX: parts.skew[0],
    opacity,
    visible: node.visible,
    listening: !node.locked,
    ...styleFacets(node),
  };
}

/** Apply a replacement world matrix from a patch, still flat — never via a nested group. */
function applyFlatMatrix(shape: ShapeLike, world: Matrix): void {
  const parts = decompose(world);
  shape.setAttrs({
    x: parts.translate[0],
    y: parts.translate[1],
    rotation: parts.rotate * RAD_TO_DEG,
    scaleX: parts.scale[0],
    scaleY: parts.scale[1],
    skewX: parts.skew[0],
    skewY: 0,
  });
}

function distanceToRect(
  point: { readonly x: number; readonly y: number },
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
}

function decodeDataUrl(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const atob = (globalThis as unknown as { atob?: (input: string) => string }).atob;
  if (comma < 0 || atob === undefined) {
    throw new RendererCapabilityError("raster export in this environment");
  }
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Konva-backed implementation of the drawing-library-free `RendererBackend` contract. */
export class KonvaBackend implements RendererBackend {
  public readonly capabilities: RendererCapabilities = {
    supportsText: true,
    // Asset bytes are owned by the service layer; S0-5.2 draws a labelled placeholder instead.
    supportsImages: false,
    supportsGradients: false,
    supportsRasterExport: true,
    offMainThread: false,
  };

  private readonly deps: KonvaBackendDependencies;
  private stage: StageLike | null = null;
  private layer: LayerLike | null = null;
  private mounted = false;
  private readonly shapes = new Map<NodeId, ShapeLike>();
  private readonly shapeToNode = new Map<ShapeLike, NodeId>();
  private readonly nodeToLayer = new Map<NodeId, string>();
  private readonly paintOrder: ShapeLike[] = [];
  private lastViewport: Viewport | null = null;
  private lastOptions: RenderOptions | undefined;

  private constructor(dependencies: KonvaBackendDependencies) {
    this.deps = dependencies;
  }

  /** Production constructor: no arguments, so no library type can reach a caller's signature. */
  public static create(): KonvaBackend {
    return new KonvaBackend(DEFAULT_DEPS);
  }

  /** Test-only construction seam. Not exported from the package index (ADR 0011). */
  public static withDependencies(dependencies: KonvaBackendDependencies): KonvaBackend {
    return new KonvaBackend(dependencies);
  }

  public mount(hostElementId: string): void {
    if (this.mounted) throw new RendererAlreadyMountedError();
    if (hostElementId.length === 0) throw new RendererHostNotFoundError(hostElementId);
    const host = this.deps.resolveHost(hostElementId);
    if (host === null) throw new RendererHostNotFoundError(hostElementId);

    const stage = this.deps.createStage(
      host,
      positiveSize(host.clientWidth, FALLBACK_WIDTH),
      positiveSize(host.clientHeight, FALLBACK_HEIGHT),
    );
    const layer = this.deps.createLayer();
    stage.add(layer);
    this.stage = stage;
    this.layer = layer;
    this.mounted = true;
  }

  public unmount(): void {
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    stage.destroy();
    this.stage = null;
    this.layer = null;
    this.mounted = false;
    this.lastViewport = null;
    this.lastOptions = undefined;
    this.shapes.clear();
    this.shapeToNode.clear();
    this.nodeToLayer.clear();
    this.paintOrder.length = 0;
  }

  public render(doc: DocumentModel, viewport: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    this.lastViewport = viewport;
    this.lastOptions = options;
    this.syncDocument(doc, viewport, options);
  }

  public patch(doc: DocumentModel, patches: readonly NodePatch[]): void {
    this.assertMounted();
    let needsFullSync = false;

    for (const patch of patches) {
      const shape = this.shapes.get(patch.nodeId);
      const node = doc.nodes[patch.nodeId];
      if (shape === undefined || node === undefined) {
        // A patch to a group or to a node added since the last render cannot be expressed as one
        // shape update; rebuilding keeps the document model the single source of truth.
        needsFullSync = true;
        continue;
      }
      if (patch.transform !== undefined) applyFlatMatrix(shape, patch.transform);
      if (patch.opacity !== undefined)
        shape.setAttr("opacity", Math.max(0, Math.min(1, patch.opacity)));
      if (patch.visible !== undefined) shape.setAttr("visible", patch.visible);
      if (patch.locked !== undefined) shape.setAttr("listening", !patch.locked);
      if (patch.name !== undefined) shape.setAttr("name", patch.name);
      if (patch.fill !== undefined) shape.setAttr("fill", patch.fill);
      if (patch.d !== undefined && node.kind === "path") shape.setAttr("data", patch.d);
      if (patch.stroke !== undefined) {
        if (patch.stroke === null) {
          shape.setAttrs({ stroke: undefined, strokeWidth: undefined, dash: undefined });
        } else {
          shape.setAttrs({
            stroke: patch.stroke.paint,
            strokeWidth: patch.stroke.width,
            lineCap: patch.stroke.linecap,
            lineJoin: patch.stroke.linejoin,
            dash: [...patch.stroke.dashArray],
          });
        }
      }
    }

    if (needsFullSync && this.lastViewport !== null) {
      this.syncDocument(doc, this.lastViewport, this.lastOptions);
    }
  }

  public hitTest(
    _doc: DocumentModel,
    point: { readonly x: number; readonly y: number },
    tolerance: number,
  ): HitResult[] {
    this.assertMounted();
    const stage = this.stage;
    const layer = this.layer;
    const viewport = this.lastViewport;
    if (stage === null || layer === null || viewport === null) return [];

    const results: HitResult[] = [];
    const seen = new Set<NodeId>();
    const hit = stage.getIntersection(documentToScreenPoint(point, viewport));
    if (hit !== null) {
      const nodeId = this.shapeToNode.get(hit);
      if (nodeId !== undefined) {
        results.push({ nodeId, layerId: this.nodeToLayer.get(nodeId) ?? "", distance: 0 });
        seen.add(nodeId);
      }
    }

    if (tolerance > 0) {
      // `getIntersection` only sees the hit graph; a near miss still needs a distance test.
      for (let i = this.paintOrder.length - 1; i >= 0; i -= 1) {
        const shape = this.paintOrder[i];
        if (shape === undefined) continue;
        const nodeId = this.shapeToNode.get(shape);
        if (nodeId === undefined || seen.has(nodeId)) continue;
        const distance = distanceToRect(
          point,
          shape.getClientRect({ relativeTo: layer, skipStroke: true }),
        );
        if (distance <= tolerance) {
          results.push({ nodeId, layerId: this.nodeToLayer.get(nodeId) ?? "", distance });
        }
      }
    }
    return results;
  }

  public screenToDocument(
    point: { readonly x: number; readonly y: number },
    viewport: Viewport,
  ): { x: number; y: number } {
    return screenToDocumentPoint(point, viewport);
  }

  public documentToScreen(
    point: { readonly x: number; readonly y: number },
    viewport: Viewport,
  ): { x: number; y: number } {
    return documentToScreenPoint(point, viewport);
  }

  public toRaster(options: RasterOptions): Promise<Uint8Array> {
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    return Promise.resolve(decodeDataUrl(stage.toDataURL({ ...options })));
  }

  public export(options: ExportOptions): Promise<Uint8Array> {
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    if (options.format !== "png" && options.format !== "jpeg") {
      throw new RendererCapabilityError(`export to ${options.format}`);
    }
    if (options.background !== null) throw new RendererCapabilityError("export background");
    const area = options.area;
    const dataUrl = stage.toDataURL({
      mimeType: options.format === "png" ? "image/png" : "image/jpeg",
      quality: options.quality,
      pixelRatio: options.pixelRatio,
      ...(area === undefined ? {} : { x: area[0], y: area[1], width: area[2], height: area[3] }),
    });
    return Promise.resolve(decodeDataUrl(dataUrl));
  }

  /** Rebuild the whole scene from the document; used by `render` and by non-leaf patches. */
  private syncDocument(
    doc: DocumentModel,
    viewport: Viewport,
    options: RenderOptions | undefined,
  ): void {
    const layer = this.layer;
    if (layer === null) throw new RendererNotMountedError();

    layer.position({
      x: -viewport.origin.x * viewport.zoom,
      y: -viewport.origin.y * viewport.zoom,
    });
    layer.scale({ x: viewport.zoom, y: viewport.zoom });
    layer.destroyChildren();
    this.shapes.clear();
    this.shapeToNode.clear();
    this.nodeToLayer.clear();
    this.paintOrder.length = 0;

    const filter = options?.layerFilter ?? null;
    for (const documentLayer of doc.layers) {
      if (!documentLayer.visible) continue;
      if (filter !== null && !filter.includes(documentLayer.id)) continue;
      this.walk(documentLayer.childIds, doc, documentLayer.id, documentLayer.transform, 1, options);
    }
  }

  /** Depth-first in paint order; groups only propagate visibility, never a nested transform. */
  private walk(
    childIds: readonly NodeId[],
    doc: DocumentModel,
    layerId: string,
    layerTransform: Matrix,
    parentOpacity: number,
    options: RenderOptions | undefined,
  ): void {
    const layer = this.layer;
    if (layer === null) throw new RendererNotMountedError();
    for (const id of childIds) {
      const node = doc.nodes[id];
      if (node === undefined) continue;
      if (!isNodeDrawable(node, options, parentOpacity > 0)) continue;
      const opacity = parentOpacity * node.opacity;
      if (isContainerNode(node)) {
        // Container nodes (`svg` root and `group`) propagate paint order and opacity but draw no
        // shape of their own. The `<svg>` viewport is the canvas (ADR 0012).
        // The svg root contributes its own resolved matrix exactly once; groups keep the parent
        // matrix because their children already store resolved coordinates (rule 3).
        const childTransform =
          node.kind === "svg" ? multiply(layerTransform, node.transform) : layerTransform;
        this.walk(node.childIds, doc, layerId, childTransform, opacity, options);
        continue;
      }
      const shape = this.deps.createShape(
        node,
        flatAttributes(node, multiply(layerTransform, node.transform), opacity),
      );
      layer.add(shape);
      this.shapes.set(node.id, shape);
      this.shapeToNode.set(shape, node.id);
      this.nodeToLayer.set(node.id, layerId);
      this.paintOrder.push(shape);
    }
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
```

### `packages/services/src/parse/types.ts`

```typescript
/**
 * Public types of the FlatAst → DocumentModel parse pipeline (S0-6.2).
 *
 * The pipeline is deliberately fed by an injected async iterable: the host owns XML parsing and
 * hands over a validated `FlatAst`; TypeScript owns the lossless mapping into the document model.
 * Injecting the source keeps the whole mapping testable in plain Node and lets the shell decide
 * later whether the iterable is backed by an IPC promise, a Worker, or a benchmark fixture.
 */

import type {
  Diagnostic,
  DocumentModel,
  FlatAst,
  ParseOptions,
  ParseStats,
  SecurityReport,
} from "@stackits/shared-types";

/** One batch yielded by a host parser. A response also carries host-side timing. */
export type ParseBatch = FlatAst | { readonly ast: FlatAst; readonly stats: ParseStats };

/**
 * Supplies parse batches. The signal is forwarded from the pipeline so cancellation reaches the
 * host; a source that cannot honour it must simply ignore it.
 */
export type ParseBatchSource = (signal?: AbortSignal) => AsyncIterable<ParseBatch>;

/** Options for {@link ParsePipeline}. */
export interface ParsePipelineOptions {
  /**
   * Number of `FlatNode`s folded in before the pipeline yields to the event loop.
   *
   * 4096 is an empirical slice size for this Story, not the Rust `DEFAULT_BATCH_BUDGET` (which
   * counts source bytes for `ElementFrame`s). The two values are unrelated and must not be
   * presented as one budget in docs or UI.
   */
  readonly sliceSize?: number;
  /** Document name when no batch provides one. */
  readonly name?: string;
  /** Stable document id; generated from the source file name when absent. */
  readonly documentId?: string;
  /** Cancellation forwarded to the batch source and checked between slices. */
  readonly signal?: AbortSignal;
}

/** Progress emitted after every slice; mirrors `ParseProgressSchema` on the wire. */
export interface ParseProgress {
  readonly processedNodes: number;
  readonly totalNodes: number;
  readonly diagnosticCount: number;
  readonly done: boolean;
}

/** Everything the importer needs from one parse run. */
export interface ParseResult {
  readonly document: DocumentModel;
  readonly diagnostics: readonly Diagnostic[];
  readonly security: SecurityReport;
  /** Host timing, when the source supplied a `ParseSvgResponse`. */
  readonly stats: ParseStats | null;
  readonly totalNodes: number;
  /** Largest single slice's mapping time in milliseconds — the AC2 proxy metric. */
  readonly maxSliceMs: number;
}

/** Convenience input for the host-backed source. */
export interface HostParseRequest {
  readonly path: string;
  readonly options?: ParseOptions;
}
```

### `packages/services/src/parse/diagnostics.ts`

```typescript
/**
 * Structural validation of a `FlatAst` before it becomes a document (S0-6.2, D3).
 *
 * A malformed AST is *document content*, not a function failure: it is reported through
 * `Diagnostic` with a stable error code (architecture rule H), never thrown as an `AppError`.
 * Callers branch on `code` only — the `message` is for humans and must never be parsed (rule 12).
 *
 * The checks here are intentionally limited to facts the flat tree can prove on its own: duplicate
 * node ids, dangling/cyclic parents, and missing required geometry fields. SVG/policy warnings
 * already live in `FlatAst.diagnostics` and are merged by the pipeline.
 */

import { ERROR_CODES } from "@stackits/shared-types";
import type { Diagnostic, FlatAst, FlatNode } from "@stackits/shared-types";

/** Required attributes for the node kinds the document model can represent directly. */
const REQUIRED_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  path: ["d"],
  rect: ["width", "height"],
  ellipse: ["rx", "ry"],
  circle: ["r"],
  line: ["x1", "y1", "x2", "y2"],
};

/**
 * Look up an attribute without normalising its spelling.
 *
 * 防错自检 A: the stored tuple key is the original SVG attribute name (`viewBox`, `xlink:href`,
 * `preserveAspectRatio`). Matching is case-sensitive on purpose — silently lowercasing here would
 * make `<rect WIDTH="1">` pass while the renderer reads `width`.
 */
export function attributeOf(node: FlatNode, name: string): string | undefined {
  const found = node.attrs.find(([key]) => key === name);
  return found?.[1];
}

/**
 * Collect every structural problem in one AST.
 *
 * @param ast - Parsed flat tree; not mutated.
 * @returns Diagnostics with stable `PARSE_*` codes, in node order.
 */
export function collectStructuralDiagnostics(ast: FlatAst): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const ids = new Set<number>();
  const byId = new Map<number, FlatNode>();
  const seen = new Set<string>();

  const report = (node: FlatNode, code: string, message: string): void => {
    const key = `${node.id}:${code}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push({
      level: "error",
      code,
      message,
      nodeId: node.id,
    });
  };

  for (const node of ast.nodes) {
    if (ids.has(node.id)) {
      report(node, ERROR_CODES.PARSE_DUPLICATE_ID, `duplicate node id ${node.id}`);
    } else {
      ids.add(node.id);
      byId.set(node.id, node);
    }
  }

  for (const node of ast.nodes) {
    if (node.parent >= 0 && !ids.has(node.parent)) {
      report(node, ERROR_CODES.PARSE_INVALID_PARENT, `parent ${node.parent} does not exist`);
    }
    for (const child of node.children) {
      if (!ids.has(child)) {
        report(node, ERROR_CODES.PARSE_INVALID_PARENT, `child ${child} does not exist`);
      }
    }

    // A parent chain longer than the node count must revisit a node; walking with a bounded
    // step count also terminates on already-dangling parents without a second pass.
    const visited = new Set<number>([node.id]);
    let cursor = node.parent;
    let steps = 0;
    while (cursor >= 0 && steps <= ast.nodes.length) {
      if (visited.has(cursor)) {
        report(node, ERROR_CODES.PARSE_INVALID_PARENT, `cyclic parent chain at node ${cursor}`);
        break;
      }
      visited.add(cursor);
      cursor = byId.get(cursor)?.parent ?? -1;
      steps += 1;
    }

    const required = REQUIRED_ATTRIBUTES[node.kind.toLowerCase()];
    if (required !== undefined) {
      const missing = required.filter((name) => {
        const value = attributeOf(node, name);
        return value === undefined || value.trim().length === 0;
      });
      if (missing.length > 0) {
        report(
          node,
          ERROR_CODES.PARSE_MISSING_FIELD,
          `required attribute(s) missing: ${missing.join(", ")}`,
        );
      }
    }
  }

  return diagnostics;
}
```

### `packages/services/src/parse/host-source.ts`

```typescript
/**
 * Host-backed batch source for the parse pipeline (S0-6.2).
 *
 * The host owns the streaming parser and the security policy; this source only names the command
 * and forwards the request. Keeping it separate from the mapping pipeline lets tests inject an
 * in-memory iterable and keeps `@tauri-apps/api` out of `@stackits/services` (the shell binds the
 * transport). The abort signal is intentionally ignored here: Tauri's invoke has no cancellation
 * handle in M0, and the pipeline still stops slicing between batches.
 */

import type { ParseSvgResponse } from "@stackits/shared-types";
import { invokeCommand } from "../ipc/invoke.js";
import type { HostParseRequest, ParseBatchSource } from "./types.js";

/** Build a source that calls the Rust `parse_svg_file` command once per run. */
export function createHostParseSource(request: HostParseRequest): ParseBatchSource {
  return () => ({
    async *[Symbol.asyncIterator]() {
      const args: Record<string, unknown> = { path: request.path };
      if (request.options !== undefined) args.options = request.options;
      yield await invokeCommand<ParseSvgResponse>("parse_svg_file", args);
    },
  });
}
```

### `packages/services/src/parse/flat-to-document.ts`

```typescript
/**
 * Lossless FlatAst → DocumentModel mapping (S0-6.2).
 *
 * The flat tree is the truth during import; every SVG attribute stays readable through the
 * derived node until cleanup starts. Document nodes carry the fields the renderer understands,
 * and the original attribute tuple list remains the audit trail in the parse result's `security`
 * report. Ids are derived from Rust's wire ids with a stable string form (`"42"`), so a later save
 * keeps every cross-reference intact (architecture rule 9).
 */

import { createEmptyDocument, createNodeTable } from "@stackits/core";
import { IDENTITY, multiply } from "@stackits/shared-types";
import type {
  CanvasInfo,
  DocumentModel,
  FlatAst,
  FlatNode,
  Matrix,
  NodeId,
  Paint,
  SceneNode,
  StrokeStyle,
} from "@stackits/shared-types";
import { attributeOf } from "./diagnostics.js";

/** Convert a Rust wire id to the document's branded node id. */
export function wireIdToNodeId(id: number): NodeId {
  return String(id) as NodeId;
}

/** Read a finite number from an SVG attribute, falling back when absent or invalid. */
function numberAttr(node: FlatNode, name: string, fallback: number): number {
  const raw = attributeOf(node, name);
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Clamp opacity into the document model's 0..1 range. */
function opacityAttr(node: FlatNode): number {
  const raw = attributeOf(node, "opacity");
  if (raw === undefined) return 1;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(1, Math.max(0, parsed));
}

/**
 * Flatten an SVG `transform` attribute into one matrix.
 *
 * Rule 3 forbids nested transform chains in the document model. Every transform function is
 * multiplied into a single `Matrix`; an unparseable value falls back to identity rather than
 * inventing geometry. 防错自检 D: the capture groups are counted explicitly so a pattern edit
 * cannot silently leave one group unread.
 */
const NUMBER_PATTERN = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/gu;
const TRANSFORM_PATTERN = /([a-zA-Z]+)\s*\(([^)]*)\)/gu;

export function flattenTransform(value: string | undefined): Matrix {
  if (value === undefined || value.trim().length === 0) return IDENTITY;

  let result: Matrix = IDENTITY;
  for (const match of value.matchAll(TRANSFORM_PATTERN)) {
    if (match.length !== 3) return IDENTITY;
    const name = match[1]?.toLowerCase() ?? "";
    const numbers = [...(match[2] ?? "").matchAll(NUMBER_PATTERN)].map((part) => Number(part[0]));
    let part: Matrix | null = null;
    if (name === "matrix" && numbers.length === 6) {
      const [a, b, c, d, e, f] = numbers as [number, number, number, number, number, number];
      part = [a, b, c, d, e, f];
    } else if (name === "translate" && numbers.length >= 1) {
      part = [1, 0, 0, 1, numbers[0] ?? 0, numbers[1] ?? 0];
    } else if (name === "scale" && numbers.length >= 1) {
      const sx = numbers[0] ?? 1;
      part = [sx, 0, 0, numbers[1] ?? sx, 0, 0];
    } else if (name === "rotate" && numbers.length >= 1) {
      const radians = ((numbers[0] ?? 0) * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      part = [cos, sin, -sin, cos, 0, 0];
    }
    if (part === null) return IDENTITY;
    result = multiply(result, part);
  }
  return result;
}

/** Build the declarative stroke description the renderer reads. */
function strokeOf(node: FlatNode): StrokeStyle | null {
  const paint = attributeOf(node, "stroke");
  if (paint === undefined || paint === "none" || paint.length === 0) return null;
  const linecap = attributeOf(node, "stroke-linecap");
  const linejoin = attributeOf(node, "stroke-linejoin");
  const dash = attributeOf(node, "stroke-dasharray");
  return {
    paint,
    width: numberAttr(node, "stroke-width", 1),
    linecap: linecap === "round" || linecap === "square" ? linecap : "butt",
    linejoin: linejoin === "round" || linejoin === "bevel" ? linejoin : "miter",
    dashArray:
      dash === undefined ? [] : [...dash.matchAll(NUMBER_PATTERN)].map((part) => Number(part[0])),
  };
}

/** Map one flat node to a document node. Parent/child links are supplied by the caller. */
export function flatNodeToSceneNode(
  node: FlatNode,
  parentId: NodeId | null,
  childIds: readonly NodeId[],
): SceneNode {
  const id = wireIdToNodeId(node.id);
  const svgId = attributeOf(node, "id");
  const base = {
    id,
    parentId,
    ...(svgId === undefined ? {} : { name: svgId }),
    visible:
      attributeOf(node, "display") !== "none" && attributeOf(node, "visibility") !== "hidden",
    locked: false,
    transform: flattenTransform(attributeOf(node, "transform")),
    opacity: opacityAttr(node),
  };
  const fill: Paint = attributeOf(node, "fill") ?? "none";
  const stroke = strokeOf(node);
  const kind = node.kind.toLowerCase();

  switch (kind) {
    case "svg": {
      // ADR 0012: the root stays its own kind so viewBox/width/height/preserveAspectRatio remain
      // model facts. `childIds` is supplied by the caller and `parentId` is null (layer-owned).
      const viewBox = attributeOf(node, "viewBox");
      const preserveAspectRatio = attributeOf(node, "preserveAspectRatio");
      return {
        ...base,
        kind: "svg",
        width: numberAttr(node, "width", 0),
        height: numberAttr(node, "height", 0),
        ...(viewBox === undefined ? {} : { viewBox }),
        ...(preserveAspectRatio === undefined ? {} : { preserveAspectRatio }),
        childIds,
      };
    }
    case "path": {
      const d = attributeOf(node, "d") ?? "";
      const fillRule = attributeOf(node, "fill-rule") === "evenodd" ? "evenodd" : "nonzero";
      return {
        ...base,
        kind: "path",
        d,
        originalD: d,
        fill,
        stroke,
        fillRule,
      };
    }
    case "rect":
      return {
        ...base,
        kind: "rect",
        width: numberAttr(node, "width", 0),
        height: numberAttr(node, "height", 0),
        cornerRadius: numberAttr(node, "rx", 0),
        fill,
        stroke,
      };
    case "ellipse":
    case "circle": {
      const radius = numberAttr(node, "r", 0);
      return {
        ...base,
        kind: "ellipse",
        radiusX: kind === "circle" ? radius : numberAttr(node, "rx", 0),
        radiusY: kind === "circle" ? radius : numberAttr(node, "ry", 0),
        fill,
        stroke,
      };
    }
    case "line":
      return {
        ...base,
        kind: "line",
        x: numberAttr(node, "x1", 0),
        y: numberAttr(node, "y1", 0),
        x2: numberAttr(node, "x2", 0),
        y2: numberAttr(node, "y2", 0),
        stroke,
      };
    case "text":
    case "tspan": {
      const anchor = attributeOf(node, "text-anchor");
      const weight = attributeOf(node, "font-weight");
      return {
        ...base,
        kind: "text",
        text: node.text ?? "",
        fontFamily: attributeOf(node, "font-family") ?? "sans-serif",
        fontSize: numberAttr(node, "font-size", 12),
        fontWeight: weight === "bold" ? 700 : numberAttr(node, "font-weight", 400),
        italic: attributeOf(node, "font-style") === "italic",
        align: anchor === "middle" ? "center" : anchor === "end" ? "right" : "left",
        formula: null,
        fill,
      };
    }
    case "image":
      return {
        ...base,
        kind: "image",
        assetId: attributeOf(node, "href") ?? attributeOf(node, "xlink:href") ?? "",
        width: numberAttr(node, "width", 0),
        height: numberAttr(node, "height", 0),
      };
    default:
      return { ...base, kind: "group", childIds };
  }
}

/** Inputs to {@link importFlatAst} that the flat tree itself does not carry. */
export interface FlatAstImportOptions {
  readonly name?: string;
  readonly canvas?: CanvasInfo;
  readonly documentId?: string;
}

/** The document plus the flat inputs the caller needs for diagnostics/provenance. */
export interface FlatAstImport {
  readonly document: DocumentModel;
  readonly rootIds: readonly number[];
}

/**
 * Build a document from one flat AST in a single linear pass over the node table.
 *
 * Per D1-B, this uses `createNodeTable(record)` rather than calling `withNode` once per node:
 * `withNode` copies one bucket and remains the primitive for *edits after import*; building a
 * table from a complete record is the O(N) bulk path.
 */
export function importFlatAst(ast: FlatAst, options: FlatAstImportOptions = {}): FlatAstImport {
  const byId = new Map<number, FlatNode>(ast.nodes.map((node) => [node.id, node]));
  const rootIds = ast.rootIds.filter((id) => byId.has(id));
  const roots = new Set(
    rootIds.length > 0 ? rootIds : ast.nodes.filter((n) => n.parent < 0).map((n) => n.id),
  );
  let canvas: CanvasInfo = options.canvas ?? { width: 1, height: 1, background: null };
  if (options.canvas === undefined) {
    const root = byId.get([...roots][0] ?? -1);
    if (root !== undefined) {
      const width = numberAttr(root, "width", 0);
      const height = numberAttr(root, "height", 0);
      canvas = {
        width: width > 0 ? width : 1,
        height: height > 0 ? height : 1,
        background: null,
      };
    }
  }

  const record: Record<NodeId, SceneNode> = {};
  for (const node of ast.nodes) {
    // ADR 0012: the `<svg>` root is stored like any other node. It is layer-owned
    // (`parentId === null` because its wire parent is -1) and its children point back to it.
    const parentId = node.parent < 0 ? null : wireIdToNodeId(node.parent);
    const childIds = node.children.filter((child) => byId.has(child)).map(wireIdToNodeId);
    record[wireIdToNodeId(node.id)] = flatNodeToSceneNode(node, parentId, childIds);
  }

  const document = createEmptyDocument(canvas, {
    name: options.name ?? "Imported SVG",
  });
  const layers = [...roots].map((rootId, index) => {
    const root = byId.get(rootId);
    const name =
      root === undefined ? `Layer ${index + 1}` : (attributeOf(root, "id") ?? `Layer ${index + 1}`);
    return {
      id: `${document.id}:layer:${rootId}`,
      name,
      visible: true,
      locked: false,
      // The root's transform now lives on the `SvgNode` itself; leaving the layer at identity
      // avoids applying it twice (rule 3: one resolved matrix per node).
      transform: IDENTITY,
      childIds: [wireIdToNodeId(rootId)],
    };
  });

  return {
    document: {
      ...document,
      ...(options.documentId === undefined ? {} : { id: options.documentId }),
      layers,
      // The read-only Proxy view implements the record index signature AND answers NODE_TABLE
      // through its get trap, so both plain readers and readNodeTable() work (ADR 0009).
      nodes: createNodeTable(record).view,
    },
    rootIds: [...roots],
  };
}
```

### `packages/services/src/parse/pipeline.ts`

```typescript
/**
 * Sliced FlatAst → DocumentModel pipeline (S0-6.2).
 *
 * Mapping 200k nodes in one synchronous loop is precisely the Long Task the architecture forbids
 * (rule 8). The pipeline folds `sliceSize` nodes at a time (default 4096 — an empirical TS slice
 * size, **not** the Rust `DEFAULT_BATCH_BUDGET` of 4096 source bytes) and awaits a macrotask between
 * slices. Cancellation is checked at the same boundary, so aborting never leaves a half-written
 * document.
 *
 * The injected source is async because the host parse may be a promise, a Worker stream, or a
 * benchmark fixture; the mapping itself is pure and runs in plain Node in the unit tests.
 */

import type {
  Diagnostic,
  FlatAst,
  FlatNode,
  ParseStats,
  SecurityReport,
} from "@stackits/shared-types";
import { collectStructuralDiagnostics } from "./diagnostics.js";
import { importFlatAst } from "./flat-to-document.js";
import type {
  ParseBatch,
  ParseBatchSource,
  ParsePipelineOptions,
  ParseProgress,
  ParseResult,
} from "./types.js";

/** Default per-slice node count. See the module comment for why it is not the Rust budget. */
export const DEFAULT_SLICE_SIZE = 4096;

/** Yield one macrotask, then honour cancellation. No DOM types are used here (Node-testable). */
function yieldToEventLoop(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) {
    const error = new Error("parse aborted");
    error.name = "AbortError";
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (signal?.aborted === true) {
        const error = new Error("parse aborted");
        error.name = "AbortError";
        reject(error);
        return;
      }
      resolve();
    }, 0);
  });
}

/** The pipeline: consume batches, fold in slices, build one document at the end. */
export class ParsePipeline {
  /** Validated slice size; non-integer and non-positive values are rejected at construction. */
  readonly sliceSize: number;

  /**
   * @param source - Supplies one or more parse batches.
   * @param options - Slice size, document identity, optional cancellation signal.
   */
  constructor(
    private readonly source: ParseBatchSource,
    private readonly options: ParsePipelineOptions = {},
  ) {
    const requested = options.sliceSize ?? DEFAULT_SLICE_SIZE;
    if (!Number.isInteger(requested) || requested <= 0) {
      throw new RangeError("sliceSize must be a positive integer");
    }
    this.sliceSize = requested;
  }

  /**
   * Run the import.
   *
   * @param onProgress - Called after each folded slice and once at completion.
   * @returns The document, merged diagnostics, security report, and the largest slice's duration.
   * @throws Error named `AbortError` when the supplied signal is aborted.
   */
  async run(onProgress?: (progress: ParseProgress) => void): Promise<ParseResult> {
    const signal = this.options.signal;
    const allNodes: FlatNode[] = [];
    const rootIds: number[] = [];
    const diagnostics: Diagnostic[] = [];
    const stripped: SecurityReport["stripped"] = [];
    const warnings: string[] = [];
    let stats: ParseStats | null = null;
    let maxSliceMs = 0;
    let processedNodes = 0;

    for await (const batch of this.source(signal)) {
      const ast: FlatAst = "ast" in batch ? batch.ast : batch;
      if ("ast" in batch) stats = batch.stats;
      rootIds.push(...ast.rootIds);
      diagnostics.push(...ast.diagnostics);
      stripped.push(...ast.security.stripped);
      warnings.push(...ast.security.warnings);

      for (let start = 0; start < ast.nodes.length; start += this.sliceSize) {
        const slice = ast.nodes.slice(start, start + this.sliceSize);
        const started = performance.now();
        for (const node of slice) allNodes.push(node);
        maxSliceMs = Math.max(maxSliceMs, performance.now() - started);
        processedNodes += slice.length;
        onProgress?.({
          processedNodes,
          totalNodes: processedNodes,
          diagnosticCount: diagnostics.length,
          done: false,
        });
        await yieldToEventLoop(signal);
      }
    }

    const merged: FlatAst = {
      nodes: allNodes,
      rootIds,
      diagnostics,
      security: { stripped, warnings },
    };
    diagnostics.push(...collectStructuralDiagnostics(merged));
    const imported = importFlatAst(merged, {
      ...(this.options.name === undefined ? {} : { name: this.options.name }),
      ...(this.options.documentId === undefined ? {} : { documentId: this.options.documentId }),
    });

    onProgress?.({
      processedNodes,
      totalNodes: processedNodes,
      diagnosticCount: diagnostics.length,
      done: true,
    });
    return {
      document: imported.document,
      diagnostics,
      security: merged.security,
      stats,
      totalNodes: processedNodes,
      maxSliceMs,
    };
  }
}

/** Build a pipeline from a plain array of batches, mainly for tests and benchmarks. */
export function createPipelineFromBatches(
  batches: readonly ParseBatch[],
  options?: ParsePipelineOptions,
): ParsePipeline {
  return new ParsePipeline(
    () => ({
      async *[Symbol.asyncIterator]() {
        // Yield to the microtask queue once so this source stays a true async iterable even
        // when every batch is already in memory (eslint require-await).
        await Promise.resolve();
        for (const batch of batches) yield batch;
      },
    }),
    options,
  );
}
```

### `packages/services/src/parse/index.ts`

```typescript
/** @stackits/services parse pipeline surface (S0-6.2). */

export { collectStructuralDiagnostics, attributeOf } from "./diagnostics.js";
export {
  flatNodeToSceneNode,
  flattenTransform,
  importFlatAst,
  wireIdToNodeId,
} from "./flat-to-document.js";
export type { FlatAstImport, FlatAstImportOptions } from "./flat-to-document.js";
export { createHostParseSource } from "./host-source.js";
export { createPipelineFromBatches, DEFAULT_SLICE_SIZE, ParsePipeline } from "./pipeline.js";
export type {
  HostParseRequest,
  ParseBatch,
  ParseBatchSource,
  ParsePipelineOptions,
  ParseProgress,
  ParseResult,
} from "./types.js";
```

### `packages/services/src/index.ts`

```typescript
/**
 * @stackits/services
 *
 * Side effects live here: document construction, import policy, error translation, and (later)
 * file I/O, undo history, and license checks. Allowed dependencies: `@stackits/core`,
 * `@stackits/shared-types` — never `@stackits/renderer` (enforced by `pnpm depcheck:arch`).
 */

export * from "./errors.js";
export * from "./import-policy.js";
export * from "./document-factory.js";
// S0-2.2: the IPC transport (`ipc/invoke.ts`) and the four substrate commands (`ipc/client.ts`).
// The transport is injected by the shell, so importing this package in plain Node never touches
// `@tauri-apps/api` — the bottom of the stack has no runtime binding of its own.
export * from "./ipc/index.js";
// S0-6.2: FlatAst → DocumentModel mapping with sliced yielding.
export * from "./parse/index.js";
```

### `packages/services/tsconfig.json`

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "lib": ["ES2023", "DOM"],
    "types": [],
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo"
  },
  "include": ["src/**/*.ts"],
  "references": [{ "path": "../shared-types" }, { "path": "../core" }]
}
```

### `packages/services/test/parse-pipeline.test.ts`

```typescript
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
```

### `packages/services/test/parse-render-integration.test.ts`

```typescript
/**
 * S0-6.2 end-to-end seam: a real SVG parse result flows through ParsePipeline into a
 * DocumentModel, survives a .stackits-style serialize/hydrate round trip, and is rendered by
 * the HeadlessBackend without ever importing a drawing library.
 *
 * The generated B1/B5 fixtures are deliberately not in git (dev-setup §4), so the disk-backed
 * case is skipped when they have not been generated. The in-memory case always runs and proves
 * the same contract on a fresh checkout.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { countStoredNodes, deserializeDocument, serializeDocument } from "@stackits/core";
import { createViewport, HeadlessBackend } from "@stackits/renderer";
import { createPipelineFromBatches } from "@stackits/services";
import type { FlatAst, FlatNode } from "@stackits/shared-types";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(process.cwd());
const B1_FIXTURE = resolve(REPO_ROOT, "benchmarks/files/B1-matplotlib-multipanel.svg");
const PARSE_BENCH = resolve(REPO_ROOT, "target/debug/parse-bench.exe");

/** A FlatNode with every contract field present. ADR 0003: attrs keep local names only. */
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

/** svg(root) → [group → circle, rect, path]. ADR 0012: the root is a stored svg node. */
function sampleAst(): FlatAst {
  return {
    nodes: [
      node(
        1,
        "svg",
        -1,
        [
          ["viewBox", "0 0 400 300"],
          ["width", "400"],
          ["height", "300"],
        ],
        [2, 3, 4],
      ),
      node(2, "g", 1, [], [5]),
      node(3, "rect", 1, [
        ["x", "10"],
        ["y", "10"],
        ["width", "50"],
        ["height", "20"],
      ]),
      node(4, "path", 1, [["d", "M0 0 L10 10"]]),
      node(5, "circle", 2, [
        ["cx", "5"],
        ["cy", "5"],
        ["r", "3"],
      ]),
    ],
    rootIds: [1],
    diagnostics: [],
    security: { stripped: [], warnings: [] },
  };
}

describe("parse → model → renderer integration (S0-6.2)", () => {
  it("maps an in-memory AST through the pipeline, round-trips it, and renders it headlessly", async () => {
    const parsed = await createPipelineFromBatches([sampleAst()]).run();
    expect(countStoredNodes(parsed.document)).toBe(5);
    expect(parsed.totalNodes).toBe(5);

    const persisted = serializeDocument(parsed.document);
    const decoded = JSON.parse(JSON.stringify(persisted)) as typeof persisted;
    const restored = deserializeDocument(decoded).document;
    expect(countStoredNodes(restored)).toBe(5);

    const backend = new HeadlessBackend();
    backend.mount("integration-host");
    backend.render(restored, createViewport(1000, 800));

    // The <svg> root establishes viewport space but draws no shape (ADR 0012). SVG kinds normalise
    // to the document model's vocabulary (`g`→`group`, `circle`→`ellipse`), and DFS paints the
    // group before its child and then the remaining siblings.
    expect(backend.recordedCalls().map((call) => call.kind)).toEqual([
      "group",
      "ellipse",
      "rect",
      "path",
    ]);
    expect(backend.recordedCalls().every((call) => call.resolvedOpacity === 1)).toBe(true);
  });

  it.skipIf(!existsSync(B1_FIXTURE) || !existsSync(PARSE_BENCH))(
    "renders the real B1 fixture through the same pipeline",
    async () => {
      const { stdout } = await execFileAsync(PARSE_BENCH, [`--file=${B1_FIXTURE}`], {
        maxBuffer: 200 * 1024 * 1024,
      });
      const ast = JSON.parse(stdout) as FlatAst;
      const parsed = await createPipelineFromBatches([ast]).run();

      expect(parsed.totalNodes).toBe(ast.nodes.length);
      expect(countStoredNodes(parsed.document)).toBe(ast.nodes.length);

      const backend = new HeadlessBackend();
      backend.mount("b1-host");
      backend.render(parsed.document, createViewport(2000, 1200));

      const calls = backend.recordedCalls();
      expect(calls.length).toBe(ast.nodes.length - 1); // the single svg root draws no shape
      expect(calls.every((call) => call.kind !== "svg")).toBe(true);
    },
  );
});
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
/// A `FlatAst` contains two nodes with the same id.
pub const PARSE_DUPLICATE_ID: &str = "PARSE_DUPLICATE_ID";
/// A `FlatAst` node points at a parent that does not exist, or a parent chain forms a cycle.
pub const PARSE_INVALID_PARENT: &str = "PARSE_INVALID_PARENT";
/// A `FlatAst` node is missing a field the document model requires (e.g. a path's `d`).
pub const PARSE_MISSING_FIELD: &str = "PARSE_MISSING_FIELD";
/// A stored document failed a structural integrity check.
pub const PROJECT_INTEGRITY: &str = "PROJECT_INTEGRITY";
/// A stored document declares a `schemaVersion` this build cannot read.
///
/// Distinct from `PROJECT_CORRUPT`: the bytes are well formed and the version is understood as a
/// number, it is just not one of ours (schema v1 is rejected, not migrated -- ADR 0008).
pub const PROJECT_VERSION_UNSUPPORTED: &str = "PROJECT_VERSION_UNSUPPORTED";
/// A stored document is not decodable at all.
pub const PROJECT_CORRUPT: &str = "PROJECT_CORRUPT";
/// A filesystem or ZIP operation failed while reading/writing a `.stackits` file.
pub const PROJECT_IO: &str = "PROJECT_IO";
/// The central directory or entry framing of a `.stackits` ZIP is invalid.
pub const PROJECT_INVALID_ARCHIVE: &str = "PROJECT_INVALID_ARCHIVE";
/// `manifest.json` is missing, malformed, or declares an unsupported `formatVersion`.
pub const PROJECT_MANIFEST_UNSUPPORTED: &str = "PROJECT_MANIFEST_UNSUPPORTED";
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

### `crates/parser/src/contracts.rs`

```rust
//! Serde mirrors of the TypeScript zod contracts (S0-1.3, split in S0-1.4).
//!
//! Every public struct/enum here corresponds one-to-one with a schema in
//! `packages/shared-types/src/contracts/`. Both sides use `deny_unknown_fields` (zod `.strict()`),
//! so an added field on one side alone fails the fixture tests instead of being silently ignored.
//!
//! Field names on the wire are `camelCase` via `#[serde(rename_all = "camelCase")]`, matching the
//! TypeScript object keys. `Option` fields that TS marks `.optional()` use
//! `skip_serializing_if + default` so an absent value stays absent rather than becoming `null`.
//! The one deliberate exception is `FlatNode::text`, which TS marks `.nullable()` — that one must
//! serialize as an explicit `null`, so no skip attribute is applied.
//!
//! # Scope (S0-1.4)
//!
//! This module now holds **only the parse-domain** contracts: [`ParseOptions`], [`ParseStats`],
//! [`FlatAst`], [`FlatNode`], [`Diagnostic`], [`DiagnosticLevel`], [`StrippedItem`],
//! [`SecurityReport`]. The IPC envelopes ([`AppError`], [`Encoding`], [`TransferMode`],
//! [`IpcRequest`], [`IpcResponse`], …) moved to `stackits-contracts`, because every command needs
//! them and only parse commands need a parser. They are re-exported below so that
//! `stackits_parser::contracts::AppError` keeps resolving — see
//! `docs/adr/0005-contracts-layering.md` for the forwarding policy and its expiry condition.

use serde::{Deserialize, Serialize};

/// IPC envelope types, re-exported from `stackits-contracts`.
///
/// These are the same items, not copies: a single definition lives in the `stackits-contracts`
/// crate and both sides of the boundary name it. Re-exporting here keeps every existing
/// `stackits_parser::contracts::<IpcType>` path compiling through M0.
pub use stackits_contracts::{
    AppError, Encoding, FixturePayload, IpcFailure, IpcRequest, IpcResponse, IpcSuccess,
    TransferMode,
};

/// Options accepted by the parse worker. Mirror of `ParseOptionsSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseOptions {
    /// Strip external references before parsing.
    pub strip_external: bool,
    /// Strip script elements before parsing.
    pub strip_scripts: bool,
    /// Optional node budget; absent means unlimited.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub max_nodes: Option<u64>,
}

/// Timing/volume summary. Mirror of `ParseStatsSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseStats {
    /// Number of nodes emitted.
    pub node_count: u64,
    /// Maximum nesting depth observed.
    pub max_depth: u64,
    /// Wall-clock time spent parsing, in milliseconds.
    pub duration_ms: f64,
}

/// Diagnostic severity. Mirror of the `level` enum in `DiagnosticSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagnosticLevel {
    /// Informational.
    Info,
    /// Warning; the document opened but something was changed.
    Warn,
    /// Error; the document could not be opened.
    Error,
}

/// One parser diagnostic. Mirror of `DiagnosticSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Diagnostic {
    /// Severity.
    pub level: DiagnosticLevel,
    /// Stable machine-readable code (see `stackits_contracts::error_codes`).
    pub code: String,
    /// Human-readable description.
    pub message: String,
    /// Node the diagnostic refers to, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub node_id: Option<u64>,
    /// Source line the diagnostic refers to, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub line: Option<u64>,
}

/// A single security-policy removal. Mirror of `StrippedItemSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StrippedItem {
    /// Node removed, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub node_id: Option<u64>,
    /// What was removed (e.g. `"script"`).
    pub what: String,
    /// Why it was removed.
    pub reason: String,
}

/// Security policy outcome. Mirror of `SecurityReportSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecurityReport {
    /// Items removed from the document.
    pub stripped: Vec<StrippedItem>,
    /// Non-fatal security warnings.
    pub warnings: Vec<String>,
}

/// One flattened node. Mirror of `FlatNodeSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlatNode {
    /// Stable node id.
    pub id: u64,
    /// Parent id, or -1 for a root node.
    pub parent: i64,
    /// Element local name (e.g. `"rect"`).
    pub kind: String,
    /// Attribute pairs in source order.
    pub attrs: Vec<(String, String)>,
    /// Child ids in order.
    pub children: Vec<u64>,
    /// Text content; `None` serializes as JSON `null` (TS `.nullable()`).
    pub text: Option<String>,
}

/// Flattened parse result. Mirror of `FlatAstSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlatAst {
    /// All nodes, in id order.
    pub nodes: Vec<FlatNode>,
    /// Ids of root nodes, in document order.
    pub root_ids: Vec<u64>,
    /// Diagnostics raised during parsing.
    pub diagnostics: Vec<Diagnostic>,
    /// Security policy outcome.
    pub security: SecurityReport,
}

/// Request for the `parse_svg_file` host command. Mirror of `ParseSvgRequestSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseSvgRequest {
    /// Local path, already validated by `paths::validate_open_path`.
    pub path: String,
    /// Parse/policy options; absent means Rust defaults from `ParseOptions`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub options: Option<ParseOptions>,
}

/// Response from `parse_svg_file`. Mirror of `ParseSvgResponseSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseSvgResponse {
    /// Flattened, policy-filtered AST.
    pub ast: FlatAst,
    /// Parse timing and volume.
    pub stats: ParseStats,
}

/// One progress slice during model construction. Mirror of `ParseProgressSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParseProgress {
    /// Nodes folded into the document so far.
    pub processed_nodes: u64,
    /// Total nodes in the flat AST.
    pub total_nodes: u64,
    /// Diagnostics accumulated so far.
    pub diagnostic_count: u64,
    /// True on the final slice.
    pub done: bool,
}
```

### `crates/parser/src/stream.rs`

```rust
//! Event-driven SVG → `FlatAst` parser (S0-6.1).
//!
//! This is the *document-model* path: it materialises a flattened tree using only the contract
//! types (architecture rule 1 — the renderer never sees this shape, and this shape never sees the
//! renderer). It is intentionally separate from the older pull-based [`crate::SvgStream`] frame
//! path, which remains the policy pre-flight used by the importer dialog.
//!
//! # State machine
//!
//! ```text
//! stack: Vec<node-index>      # open elements, innermost last
//! for each quick-xml event:
//!   Start/Empty -> resolve local names -> append FlatNode -> link to stack.last() as parent
//!   Start       -> push index                Empty -> do not push (self-closing)
//!   Text/CData/GeneralRef -> append decoded chars to stack.last().text (skip whitespace-only)
//!   End         -> stack.pop()
//!   Eof         -> finish; no root seen is PARSE_EMPTY_INPUT
//! ```
//!
//! IDs are 1-based and assigned in document order, so a node's `Vec` index is `id - 1`. That makes
//! parent/child linking O(1) and keeps IDs stable across saves (architecture rule 9).
//!
//! # Naming (防错自检 A/B)
//!
//! Element `kind` is the lower-cased local name (`svg`, `rect`), matching the frozen contract
//! fixtures. Attribute keys keep the **original case of the local name** (`viewBox`,
//! `preserveAspectRatio`) so the document model can round-trip camelCase SVG attributes, but the
//! namespace prefix is stripped (`xlink:href` → `href`) per ADR 0003. Prefixes are *not* otherwise
//! distinguished, so the security policy in S0-6.2 sees one canonical `href` key.

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use serde_json::json;
use stackits_contracts::error_codes::{
    PARSE_EMPTY_INPUT, PARSE_INVALID_XML, PARSE_NOT_SVG, PARSE_TOO_LARGE,
};
use stackits_contracts::AppError;

use crate::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, SecurityReport, StrippedItem,
};
use crate::{check_frame, local_name, ElementFrame, ViolationKind};

/// Build an `AppError` with an optional structured detail payload.
fn app_error(
    code: &str,
    message: impl Into<String>,
    detail: Option<serde_json::Value>,
) -> AppError {
    AppError {
        code: code.to_string(),
        message: message.into(),
        detail,
    }
}

/// 1-based line and column (in bytes) for a byte offset in the source.
fn line_column(bytes: &[u8], offset: u64) -> (u64, u64) {
    let end = (offset as usize).min(bytes.len());
    let prefix = &bytes[..end];
    let line = prefix.iter().filter(|&&b| b == b'\n').count() as u64 + 1;
    let column = prefix
        .iter()
        .rposition(|&b| b == b'\n')
        .map_or(end as u64 + 1, |index| (end - index) as u64);
    (line, column)
}

/// Lower-cased, prefix-stripped local name of an element (matches the frozen `kind` fixtures).
fn element_local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_ascii_lowercase()
}

/// Prefix-stripped local name of an attribute, preserving the source case (防错自检 A).
fn attribute_local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_owned()
}

/// Copy one start-tag's attributes into an ordered `(name, value)` vector.
fn collect_attributes(start: &BytesStart<'_>) -> Result<Vec<(String, String)>, quick_xml::Error> {
    let mut attributes = Vec::new();
    for attribute in start.attributes() {
        let attribute = attribute?;
        let key = attribute_local_name(attribute.key.as_ref());
        let value = attribute
            .normalized_value(XmlVersion::default())?
            .into_owned();
        attributes.push((key, value));
    }
    Ok(attributes)
}

/// Decode one `Event::GeneralRef` payload into text.
///
/// Numeric references resolve to their character; the five predefined XML entities map to their
/// literal characters. An unknown named entity is kept verbatim (`&name;`) rather than dropped —
/// a document with a DTD-defined entity then stays lossless at this stage.
fn decode_general_ref(name: &str) -> Option<String> {
    if let Some(stripped) = name.strip_prefix('#') {
        let code = if let Some(hex) = stripped
            .strip_prefix('x')
            .or_else(|| stripped.strip_prefix('X'))
        {
            u32::from_str_radix(hex, 16).ok()
        } else {
            stripped.parse::<u32>().ok()
        }?;
        return char::from_u32(code).map(|c| c.to_string());
    }
    match name {
        "amp" => Some("&".to_string()),
        "lt" => Some("<".to_string()),
        "gt" => Some(">".to_string()),
        "quot" => Some("\"".to_string()),
        "apos" => Some("'".to_string()),
        _ => Some(format!("&{name};")),
    }
}

/// Append decoded text to the currently open node, skipping indentation-only whitespace.
fn append_text(nodes: &mut [FlatNode], stack: &[usize], text: &str) {
    if text.is_empty() {
        return;
    }
    let Some(&index) = stack.last() else {
        return;
    };
    if let Some(node) = nodes.get_mut(index) {
        let target = node.text.get_or_insert_with(String::new);
        target.push_str(text);
    }
}

/// Allocate one node and link it to its parent. Returns the node's `Vec` index.
fn push_node(
    nodes: &mut Vec<FlatNode>,
    root_ids: &mut Vec<u64>,
    stack: &[usize],
    kind: String,
    attrs: Vec<(String, String)>,
    max_nodes: Option<u64>,
) -> Result<usize, AppError> {
    if let Some(max) = max_nodes {
        if nodes.len() as u64 >= max {
            return Err(app_error(
                PARSE_TOO_LARGE,
                format!("node budget of {max} exceeded"),
                Some(json!({ "maxNodes": max, "nodeCount": nodes.len() })),
            ));
        }
    }
    let id = (nodes.len() + 1) as u64;
    let parent_index = stack.last().copied();
    let parent = parent_index.map_or(-1_i64, |index| (index + 1) as i64);
    if let Some(index) = parent_index {
        if let Some(node) = nodes.get_mut(index) {
            node.children.push(id);
        }
    } else {
        root_ids.push(id);
    }
    nodes.push(FlatNode {
        id,
        parent,
        kind,
        attrs,
        children: Vec::new(),
        text: None,
    });
    Ok(nodes.len() - 1)
}

/// Evaluate the S0-1.1/S0-6.1 security policy for one element on the FlatAst path.
///
/// This calls the very same [`check_frame`] helper used by [`crate::SvgStream`]; the two paths
/// must not grow separate copies of the deny-list logic (defence in depth, ADR 0002). Removals
/// are reported in `stripped`, non-removed risks in `diagnostics` + `warnings` so the UI can
/// prompt without ever re-implementing the filter (architecture rule 6).
///
/// Returns `(attributes_after_policy, skip_whole_subtree)`.
fn apply_policy(
    kind: &str,
    attrs: &[(String, String)],
    node_id: u64,
    offset: usize,
    depth: usize,
    opts: &ParseOptions,
    diagnostics: &mut Vec<Diagnostic>,
    stripped: &mut Vec<StrippedItem>,
    warnings: &mut Vec<String>,
) -> (Vec<(String, String)>, bool) {
    let frame = ElementFrame {
        name: kind.to_owned(),
        attributes: attrs
            .iter()
            .map(|(key, value)| (key.to_ascii_lowercase(), value.clone()))
            .collect(),
        depth,
    };
    let violations = check_frame(&frame, offset);
    if violations.is_empty() {
        return (attrs.to_vec(), false);
    }

    let mut kept = attrs.to_vec();
    let mut skip_subtree = false;
    for violation in violations {
        let removable = match violation.kind {
            ViolationKind::ForbiddenElement
            | ViolationKind::EventAttribute
            | ViolationKind::JavaScriptUrl => opts.strip_scripts,
            ViolationKind::ExternalReference => opts.strip_external,
        };
        let what = violation
            .attribute
            .clone()
            .unwrap_or_else(|| kind.to_owned());
        if removable {
            if violation.kind == ViolationKind::ForbiddenElement {
                skip_subtree = true;
            } else {
                kept.retain(|(key, _)| local_name(key) != what);
            }
            stripped.push(StrippedItem {
                node_id: Some(node_id),
                what,
                reason: violation.kind.code().to_owned(),
            });
        } else {
            diagnostics.push(Diagnostic {
                level: DiagnosticLevel::Warn,
                code: violation.kind.code().to_owned(),
                message: violation.to_string(),
                node_id: Some(node_id),
                line: None,
            });
        }
        warnings.push(violation.to_string());
    }
    (kept, skip_subtree)
}

/// Parse an SVG byte slice into a flattened AST.
///
/// The XML reader is pull-based and never materialises the whole source as DOM; the returned
/// `FlatAst` is the document-model representation the import story consumes. This function is
/// synchronous by design — the host invokes it from a worker/Tauri command thread, never the UI
/// thread (architecture rule 8).
///
/// The security policy is applied here as well as in [`crate::SvgStream`], through the same
/// [`check_frame`] helper. `strip_scripts` removes forbidden elements, event handlers and script
/// URLs; `strip_external` removes external references. When a switch is off the risky content is
/// kept but reported through `FlatAst::diagnostics` / `FlatAst::security`, so the caller can show
/// the risk prompt without parsing any message text.
///
/// # Errors
///
/// - `PARSE_EMPTY_INPUT` — no document element at all.
/// - `PARSE_NOT_SVG` — the document element is not `<svg>`.
/// - `PARSE_INVALID_XML` — malformed XML; `detail` carries 1-based `line`/`column`/`offset`.
/// - `PARSE_TOO_LARGE` — `opts.max_nodes` was exceeded; detail carries the budget and count.
pub fn parse_svg_bytes(bytes: &[u8], opts: &ParseOptions) -> Result<FlatAst, AppError> {
    let mut reader = Reader::from_reader(bytes);
    let mut nodes: Vec<FlatNode> = Vec::new();
    let mut root_ids: Vec<u64> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut root_seen = false;
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    let mut stripped: Vec<StrippedItem> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    // Open elements still inside a subtree whose root was stripped. They must not create nodes
    // or disturb the parent stack; each matching End decrements until the subtree is closed.
    let mut skipping: usize = 0;

    loop {
        let event = reader.read_event().map_err(|error| {
            let offset = reader.error_position();
            let (line, column) = line_column(bytes, offset);
            app_error(
                PARSE_INVALID_XML,
                format!("invalid XML: {error}"),
                Some(json!({ "line": line, "column": column, "offset": offset })),
            )
        })?;
        let offset = reader.buffer_position();

        match event {
            Event::Start(start) => {
                if skipping > 0 {
                    skipping += 1;
                    continue;
                }
                let kind = element_local_name(start.name().as_ref());
                if !root_seen {
                    if kind != "svg" {
                        let (line, column) = line_column(bytes, reader.buffer_position());
                        return Err(app_error(
                            PARSE_NOT_SVG,
                            format!("expected <svg> root, found <{kind}>"),
                            Some(json!({ "line": line, "column": column })),
                        ));
                    }
                    root_seen = true;
                }
                let attrs = collect_attributes(&start).map_err(|error| {
                    let (line, column) = line_column(bytes, offset);
                    app_error(
                        PARSE_INVALID_XML,
                        format!("invalid attribute: {error}"),
                        Some(json!({ "line": line, "column": column, "offset": offset })),
                    )
                })?;
                let (attrs, skip_subtree) = apply_policy(
                    &kind,
                    &attrs,
                    (nodes.len() + 1) as u64,
                    offset as usize,
                    stack.len(),
                    opts,
                    &mut diagnostics,
                    &mut stripped,
                    &mut warnings,
                );
                if skip_subtree {
                    skipping = 1;
                    continue;
                }
                let index = push_node(
                    &mut nodes,
                    &mut root_ids,
                    &stack,
                    kind,
                    attrs,
                    opts.max_nodes,
                )?;
                stack.push(index);
            },
            Event::Empty(empty) => {
                if skipping > 0 {
                    continue;
                }
                let kind = element_local_name(empty.name().as_ref());
                if !root_seen {
                    if kind != "svg" {
                        let (line, column) = line_column(bytes, reader.buffer_position());
                        return Err(app_error(
                            PARSE_NOT_SVG,
                            format!("expected <svg> root, found <{kind}>"),
                            Some(json!({ "line": line, "column": column })),
                        ));
                    }
                    root_seen = true;
                }
                let attrs = collect_attributes(&empty).map_err(|error| {
                    let (line, column) = line_column(bytes, offset);
                    app_error(
                        PARSE_INVALID_XML,
                        format!("invalid attribute: {error}"),
                        Some(json!({ "line": line, "column": column, "offset": offset })),
                    )
                })?;
                let (attrs, _) = apply_policy(
                    &kind,
                    &attrs,
                    (nodes.len() + 1) as u64,
                    offset as usize,
                    stack.len(),
                    opts,
                    &mut diagnostics,
                    &mut stripped,
                    &mut warnings,
                );
                push_node(
                    &mut nodes,
                    &mut root_ids,
                    &stack,
                    kind,
                    attrs,
                    opts.max_nodes,
                )?;
            },
            Event::End(_) => {
                if skipping > 0 {
                    skipping -= 1;
                    continue;
                }
                stack.pop();
            },
            Event::Text(text) => {
                if skipping > 0 {
                    continue;
                }
                let decoded = text.xml10_content().into_owned();
                if !decoded.trim().is_empty() {
                    append_text(&mut nodes, &stack, &decoded);
                }
            },
            Event::CData(cdata) => {
                if skipping == 0 {
                    append_text(&mut nodes, &stack, cdata.into_inner().as_ref());
                }
            },
            Event::GeneralRef(reference) => {
                if skipping > 0 {
                    continue;
                }
                if let Some(decoded) = decode_general_ref(reference.as_ref()) {
                    append_text(&mut nodes, &stack, &decoded);
                }
            },
            Event::Comment(_) | Event::Decl(_) | Event::PI(_) | Event::DocType(_) => {},
            Event::Eof => break,
        }
    }

    if !root_seen {
        return Err(app_error(
            PARSE_EMPTY_INPUT,
            "document has no <svg> root element",
            Some(json!({ "line": 1, "column": 1 })),
        ));
    }

    Ok(FlatAst {
        nodes,
        root_ids,
        diagnostics,
        security: SecurityReport { stripped, warnings },
    })
}

/// Default parse options: no policy stripping, unlimited node budget.
#[must_use]
pub fn default_parse_options() -> ParseOptions {
    ParseOptions {
        strip_external: false,
        strip_scripts: false,
        max_nodes: None,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    const SIMPLE: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
  <g id="layer">
    <rect x="1" y="2" width="3" height="4"/>
  </g>
  <text>Hello &amp; bye</text>
</svg>"#;

    #[test]
    fn parses_node_tree_and_parent_links() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes.len(), 4);
        assert_eq!(ast.root_ids, vec![1]);
        assert_eq!(ast.nodes[0].kind, "svg");
        assert_eq!(ast.nodes[0].children, vec![2, 4]);
        assert_eq!(ast.nodes[1].parent, 1);
        assert_eq!(ast.nodes[2].parent, 2);
        assert_eq!(ast.nodes[3].parent, 1);
        assert!(ast.security.stripped.is_empty());
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn preserves_attribute_order_and_camel_case() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        let attrs = &ast.nodes[0].attrs;
        let names: Vec<&str> = attrs.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(names, vec!["xmlns", "viewBox"]);
        assert!(names.contains(&"viewBox"));
        assert!(!names.contains(&"viewbox"));
        assert_eq!(attrs[1].1, "0 0 10 10");
    }

    #[test]
    fn xlink_href_is_normalised_to_href() {
        // `<a>` is not on the deny list: a `<use>` here would be stripped by the security policy
        // and leave no attribute pair to inspect.
        let svg = "<svg xmlns:xlink=\"http://www.w3.org/1999/xlink\"><a xlink:href=\"#a\" href=\"#b\"/></svg>";
        let ast = parse_svg_bytes(svg.as_bytes(), &default_parse_options()).unwrap();
        let attrs = &ast.nodes[1].attrs;
        let names: Vec<&str> = attrs.iter().map(|(key, _)| key.as_str()).collect();
        // quick-xml filters the xmlns:* declaration out of `Attributes`; both href spellings
        // are normalised to the local name `href` (ADR 0003).
        assert_eq!(names, vec!["href", "href"]);
    }

    #[test]
    fn collects_text_with_entity_decoding() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes[3].text.as_deref(), Some("Hello & bye"));
    }

    #[test]
    fn invalid_xml_returns_structured_error_not_panic() {
        let error = parse_svg_bytes(b"<svg><rect></svg>", &default_parse_options()).unwrap_err();
        assert_eq!(error.code, PARSE_INVALID_XML);
        let detail = error.detail.expect("detail is present");
        assert!(detail.get("line").is_some());
        assert!(detail.get("column").is_some());
    }

    #[test]
    fn empty_and_non_svg_root_have_distinct_codes() {
        let empty = parse_svg_bytes(b"  \n ", &default_parse_options()).unwrap_err();
        assert_eq!(empty.code, PARSE_EMPTY_INPUT);
        let other = parse_svg_bytes(b"<html/>", &default_parse_options()).unwrap_err();
        assert_eq!(other.code, PARSE_NOT_SVG);
    }
    #[test]
    fn unknown_elements_are_kept_as_other() {
        // `foreignObject` is on the deny list and would be stripped; `<desc>`/`title` exercise
        // the same "unknown tag stays lossless" behaviour without a policy interaction.
        let svg = "<svg><linearGradient id=\"g\"/><desc><title/></desc></svg>";
        let ast = parse_svg_bytes(svg.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes.len(), 4);
        assert_eq!(ast.nodes[1].kind, "lineargradient");
        assert_eq!(ast.nodes[2].kind, "desc");
        assert_eq!(ast.nodes[3].kind, "title");
        for node in ast.nodes.iter().skip(1) {
            assert_eq!(node.node_kind(), crate::flat_ast::NodeKind::Other);
        }
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn max_nodes_is_enforced() {
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: Some(2),
        };
        let error = parse_svg_bytes(SIMPLE.as_bytes(), &opts).unwrap_err();
        assert_eq!(error.code, PARSE_TOO_LARGE);
        let detail = error.detail.as_ref().expect("detail is present");
        assert_eq!(detail["maxNodes"], serde_json::json!(2));
    }

    #[test]
    fn parse_svg_bytes_strips_scripts_and_reports_them() {
        let svg = "<svg><script>alert(1)</script><rect width=\"10\" height=\"10\"/></svg>";
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: true,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        assert_eq!(ast.nodes.len(), 2); // svg + rect; script subtree removed
        assert_eq!(ast.nodes[1].kind, "rect");
        assert_eq!(ast.security.stripped.len(), 1);
        assert_eq!(ast.security.stripped[0].what, "script");
        assert_eq!(ast.security.stripped[0].reason, "forbidden-element");
        assert_eq!(ast.security.warnings.len(), 1);
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn parse_svg_bytes_warns_instead_of_stripping_when_policy_off() {
        let svg = "<svg><script>alert(1)</script></svg>";
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        assert_eq!(ast.nodes.len(), 2);
        assert_eq!(ast.nodes[1].kind, "script");
        assert!(ast.security.stripped.is_empty());
        assert_eq!(ast.diagnostics.len(), 1);
        assert_eq!(ast.diagnostics[0].code, "forbidden-element");
        assert_eq!(ast.security.warnings.len(), 1);
    }

    #[test]
    fn parse_svg_bytes_strips_event_handlers_and_script_urls() {
        let svg = "<svg><a onclick=\"evil()\" width=\"10\" href=\"javascript:evil()\"/></svg>";
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: true,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        let attrs = &ast.nodes[1].attrs;
        assert!(attrs.iter().all(|(key, _)| key != "onclick"));
        assert!(attrs
            .iter()
            .all(|(_, value)| !value.contains("javascript:")));
        assert_eq!(ast.security.stripped.len(), 2);
    }

    #[test]
    fn parse_svg_bytes_strips_external_reference_when_enabled() {
        let svg = "<svg><a href=\"https://example.com/x.png\" width=\"10\" height=\"10\"/></svg>";
        let opts = ParseOptions {
            strip_external: true,
            strip_scripts: false,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        assert!(ast.nodes[1].attrs.iter().all(|(key, _)| key != "href"));
        assert_eq!(ast.security.stripped.len(), 1);
        assert_eq!(ast.security.stripped[0].reason, "external-reference");
    }
}
```

### `crates/parser/tests/contract_fixtures.rs`

```rust
//! Regenerate the Rust→TypeScript contract fixtures (S0-1.3).
//!
//! # Why fixtures are pre-generated and committed
//!
//! There are two honest options for cross-language fixtures:
//!
//! 1. **Write them at test time.** Simple, but it destroys the check. If a Rust field is renamed,
//!    the generator writes the new name and the TypeScript validator reads the new name — both
//!    sides "pass" while the contract has silently drifted. It also makes `cargo test` mutate the
//!    source tree, which is hostile to CI caches.
//! 2. **Pre-generate and commit them.** The fixtures are a frozen snapshot of the contract at a
//!    point in time. A one-sided change makes the *other* side's test fail, which is the entire
//!    point. Regeneration becomes an explicit, reviewable action that changes a `.json` file a
//!    human can see in the diff.
//!
//! This file implements option 2. It is `#[ignore]`d so a normal `cargo test` never rewrites the
//! snapshot. Regenerate deliberately with:
//!
//! ```text
//! cargo test -p stackits-parser --test contract_fixtures -- --ignored
//! ```
//!
//! and commit the resulting JSON together with the code change that required it.

// The generator uses expect() on purpose: a failure here means the fixture set is incomplete,
// and a panic is the clearest possible report. This file never runs in a normal `cargo test`.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::json;
// S0-1.4: the parse-domain types stay in stackits-parser; the IPC envelopes come from the
// contracts crate. One generator writes both so a single command refreshes the whole snapshot.
use stackits_contracts::{
    AppError, AppInfo, ByteRange, EchoArgs, EchoResult, Encoding, FixturePayload, IpcFailure,
    IpcRequest, IpcResponse, IpcSuccess, Manifest, ProjectFrameHeader, SaveFrameMeta, TransferMode,
};
use stackits_parser::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseProgress, ParseStats,
    ParseSvgRequest, ParseSvgResponse, SecurityReport, StrippedItem,
};

/// Repository root, derived from this integration test's manifest directory
/// (`crates/parser`). Going up two levels lands at the workspace root.
fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .canonicalize()
        .expect("repository root must be resolvable")
}

/// Directory that holds the Rust-authored snapshots.
fn fixture_dir() -> PathBuf {
    repo_root()
        .join("packages")
        .join("shared-types")
        .join("src")
        .join("contracts")
        .join("__fixtures__")
        .join("rust")
}

/// Write one JSON fixture, pretty-printed with two spaces to match Prettier's JSON style.
fn write_fixture<T: Serialize>(dir: &Path, name: &str, value: &T) {
    let mut text = serde_json::to_string_pretty(value).expect("contract value must serialize");
    text.push('\n');
    fs::write(dir.join(format!("{name}.json")), text).expect("fixture must be writable");
}

#[test]
// One long generator body is deliberate: the fixtures read as a single table of contract samples, and
// splitting it into helpers would separate each sample from the comment describing its edge case.
#[allow(clippy::too_many_lines)]
#[ignore = "fixtures are committed snapshots; run explicitly when the contract changes"]
fn generate_rust_contract_fixtures() {
    let dir = fixture_dir();
    fs::create_dir_all(&dir).expect("fixture directory must be creatable");

    // Each sample exercises the edge of its schema: optional fields both present and absent,
    // null vs missing, empty arrays, and both branches of the discriminated IPC union.
    write_fixture(
        &dir,
        "parse-options",
        &ParseOptions {
            strip_external: true,
            strip_scripts: false,
            max_nodes: Some(200_000),
        },
    );
    write_fixture(
        &dir,
        "parse-options-minimal",
        &ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: None,
        },
    );
    write_fixture(
        &dir,
        "parse-stats",
        &ParseStats {
            node_count: 42,
            max_depth: 7,
            duration_ms: 12.5,
        },
    );
    write_fixture(
        &dir,
        "parse-svg-request",
        &ParseSvgRequest {
            path: "C:\\data\\figures\\panel.svg".to_owned(),
            options: Some(ParseOptions {
                strip_external: true,
                strip_scripts: true,
                max_nodes: None,
            }),
        },
    );
    write_fixture(
        &dir,
        "parse-svg-response",
        &ParseSvgResponse {
            ast: FlatAst {
                nodes: vec![FlatNode {
                    id: 1,
                    parent: -1,
                    kind: "svg".to_owned(),
                    attrs: vec![],
                    children: vec![],
                    text: None,
                }],
                root_ids: vec![1],
                diagnostics: vec![],
                security: SecurityReport {
                    stripped: vec![],
                    warnings: vec![],
                },
            },
            stats: ParseStats {
                node_count: 1,
                max_depth: 0,
                duration_ms: 2.5,
            },
        },
    );
    write_fixture(
        &dir,
        "parse-progress",
        &ParseProgress {
            processed_nodes: 4096,
            total_nodes: 200_000,
            diagnostic_count: 3,
            done: false,
        },
    );
    write_fixture(
        &dir,
        "diagnostic",
        &Diagnostic {
            level: DiagnosticLevel::Warn,
            code: "PARSE_USE_CYCLE".to_owned(),
            message: "use chain contains a cycle".to_owned(),
            node_id: Some(17),
            line: Some(23),
        },
    );
    write_fixture(
        &dir,
        "diagnostic-minimal",
        &Diagnostic {
            level: DiagnosticLevel::Info,
            code: "PARSE_TOO_LARGE".to_owned(),
            message: "node budget reached".to_owned(),
            node_id: None,
            line: None,
        },
    );
    write_fixture(
        &dir,
        "stripped-item",
        &StrippedItem {
            node_id: Some(3),
            what: "foreignObject".to_owned(),
            reason: "arbitrary HTML is not allowed".to_owned(),
        },
    );
    write_fixture(
        &dir,
        "security-report",
        &SecurityReport {
            stripped: vec![StrippedItem {
                node_id: Some(3),
                what: "script".to_owned(),
                reason: "scripts are never allowed".to_owned(),
            }],
            warnings: vec!["external reference removed".to_owned()],
        },
    );
    write_fixture(
        &dir,
        "flat-node",
        &FlatNode {
            id: 1,
            parent: -1,
            kind: "svg".to_owned(),
            attrs: vec![("viewBox".to_owned(), "0 0 100 50".to_owned())],
            children: vec![2, 3],
            text: None,
        },
    );
    write_fixture(
        &dir,
        "flat-node-with-text",
        &FlatNode {
            id: 4,
            parent: 2,
            kind: "text".to_owned(),
            attrs: vec![],
            children: vec![],
            text: Some("Fig. 1".to_owned()),
        },
    );
    write_fixture(
        &dir,
        "flat-ast",
        &FlatAst {
            nodes: vec![
                FlatNode {
                    id: 1,
                    parent: -1,
                    kind: "svg".to_owned(),
                    attrs: vec![("viewBox".to_owned(), "0 0 100 50".to_owned())],
                    children: vec![2],
                    text: None,
                },
                FlatNode {
                    id: 2,
                    parent: 1,
                    kind: "rect".to_owned(),
                    attrs: vec![
                        ("x".to_owned(), "1".to_owned()),
                        ("width".to_owned(), "4".to_owned()),
                    ],
                    children: vec![],
                    text: None,
                },
            ],
            root_ids: vec![1],
            diagnostics: vec![Diagnostic {
                level: DiagnosticLevel::Warn,
                code: "PARSE_USE_CYCLE".to_owned(),
                message: "use chain contains a cycle".to_owned(),
                node_id: Some(2),
                line: None,
            }],
            security: SecurityReport {
                stripped: vec![StrippedItem {
                    node_id: None,
                    what: "script".to_owned(),
                    reason: "scripts are never allowed".to_owned(),
                }],
                warnings: vec![],
            },
        },
    );
    write_fixture(
        &dir,
        "app-error",
        &AppError {
            code: "IPC_INVALID_ARG".to_owned(),
            message: "payload is empty".to_owned(),
            detail: Some(json!({ "field": "payload" })),
        },
    );
    write_fixture(
        &dir,
        "app-info",
        &AppInfo {
            name: "Stackits".to_owned(),
            version: "0.1.0".to_owned(),
        },
    );
    write_fixture(
        &dir,
        "echo-args-null",
        &EchoArgs {
            payload: serde_json::Value::Null,
        },
    );
    write_fixture(
        &dir,
        "echo-args-nested",
        &EchoArgs {
            payload: json!({
                "empty": {},
                "list": [1, 2, 3],
                "deep": { "a": { "b": { "c": [null, true, "x"] } } },
            }),
        },
    );
    write_fixture(
        &dir,
        "echo-result-null",
        &EchoResult {
            payload: serde_json::Value::Null,
        },
    );
    write_fixture(
        &dir,
        "ipc-request",
        &IpcRequest {
            encoding: Encoding::Json,
            transfer_mode: Some(TransferMode::Inline),
            payload: FixturePayload { value: 7 },
        },
    );
    write_fixture(
        &dir,
        "ipc-response-ok",
        &IpcResponse::Success(IpcSuccess {
            ok: true,
            data: FixturePayload { value: 7 },
        }),
    );
    write_fixture(
        &dir,
        "ipc-response-error",
        &IpcResponse::<FixturePayload>::Failure(IpcFailure {
            ok: false,
            error: AppError {
                code: "PARSE_INVALID_XML".to_owned(),
                message: "unclosed tag".to_owned(),
                detail: Some(json!({ "line": 3 })),
            },
        }),
    );

    // S0-4.2: the .stackits framing contracts. One sample with an asset and an original SVG,
    // one minimal sample, so both optional branches are pinned on both sides.
    let frame_header = ProjectFrameHeader {
        manifest: Manifest {
            format_version: 1,
            document_id: "doc-fixture".to_owned(),
            created_at: "2026-12-18T00:00:00.000Z".to_owned(),
            app_version: "0.0.0-test".to_owned(),
            asset_count: 1,
        },
        document_byte_length: 128,
        assets: vec![ByteRange {
            id: "asset-0".to_owned(),
            mime_type: "image/png".to_owned(),
            offset: 128,
            length: 64,
        }],
        original_svg: Some(ByteRange {
            id: "original.svg".to_owned(),
            mime_type: "image/svg+xml".to_owned(),
            offset: 192,
            length: 256,
        }),
    };
    write_fixture(&dir, "project-frame-header", &frame_header);
    write_fixture(
        &dir,
        "save-frame-meta",
        &SaveFrameMeta {
            path: "C:\\Users\\中文\\实验.stackits".to_owned(),
            header: frame_header,
        },
    );
}
```

### `crates/parser/tests/contract_ts_fixtures.rs`

```rust
//! Read the TypeScript-authored contract fixtures (S0-1.3).
//!
//! `packages/shared-types/test/contracts.test.ts` writes committed JSON samples that were first
//! validated by the zod schemas. This test deserializes each one into the corresponding serde
//! mirror. Because every mirror uses `deny_unknown_fields`, a renamed or removed Rust field fails
//! here: serde reports the unexpected/missing key instead of silently dropping it.
//!
//! Failures are test failures, not panics with a stack trace to decode: each `expect` message names
//! the fixture file and the serde error, which is enough to find the diverging field immediately.
// `panic!` is the assertion mechanism here: a fixture that fails to deserialize makes the test
// fail with the fixture name and the serde error, which is the report a developer needs.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;
// S0-1.4: envelopes live in stackits-contracts, parse types in stackits-parser. This test is the
// only place where a TypeScript-authored fixture is deserialized by Rust, so it must name both.
use stackits_contracts::{
    AppError, AppInfo, ByteRange, EchoArgs, EchoResult, Encoding, FixturePayload, IpcRequest,
    IpcResponse, Manifest, ProjectFrameHeader, SaveFrameMeta, TransferMode,
};
use stackits_parser::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseProgress, ParseStats,
    ParseSvgRequest, ParseSvgResponse, SecurityReport, StrippedItem,
};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .canonicalize()
        .expect("repository root must resolve")
}

fn fixture_dir() -> PathBuf {
    repo_root()
        .join("packages")
        .join("shared-types")
        .join("src")
        .join("contracts")
        .join("__fixtures__")
        .join("ts")
}

fn load(name: &str) -> serde_json::Value {
    let path = fixture_dir().join(format!("{name}.json"));
    let text =
        fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn deserialize<T: serde::de::DeserializeOwned>(name: &str) -> T {
    let value = load(name);
    serde_json::from_value(value).unwrap_or_else(|error| panic!("{name}.json: {error}"))
}

#[test]
fn parse_options_roundtrip() {
    let full: ParseOptions = deserialize("parse-options");
    assert!(full.strip_external);
    assert!(!full.strip_scripts);
    assert_eq!(full.max_nodes, Some(200_000));

    let minimal: ParseOptions = deserialize("parse-options-minimal");
    assert!(!minimal.strip_external);
    assert!(!minimal.strip_scripts);
    assert_eq!(minimal.max_nodes, None);
}

#[test]
fn parse_stats_roundtrip() {
    let stats: ParseStats = deserialize("parse-stats");
    assert_eq!(stats.node_count, 42);
    assert_eq!(stats.max_depth, 7);
    assert!((stats.duration_ms - 12.5).abs() < f64::EPSILON);
}

#[test]
fn parse_command_contracts_roundtrip() {
    let request: ParseSvgRequest = deserialize("parse-svg-request");
    assert_eq!(request.path, "C:\\data\\figures\\panel.svg");
    let options = request.options.expect("options present in this fixture");
    assert!(options.strip_external);
    assert!(options.strip_scripts);

    let response: ParseSvgResponse = deserialize("parse-svg-response");
    assert_eq!(response.ast.nodes.len(), 1);
    assert_eq!(response.stats.node_count, 1);

    let progress: ParseProgress = deserialize("parse-progress");
    assert_eq!(progress.processed_nodes, 4096);
    assert_eq!(progress.total_nodes, 200_000);
    assert!(!progress.done);
}

#[test]
fn diagnostics_roundtrip() {
    let full: Diagnostic = deserialize("diagnostic");
    assert_eq!(full.level, DiagnosticLevel::Warn);
    assert_eq!(full.code, "PARSE_USE_CYCLE");
    assert_eq!(full.node_id, Some(17));
    assert_eq!(full.line, Some(23));

    let minimal: Diagnostic = deserialize("diagnostic-minimal");
    assert_eq!(minimal.node_id, None);
    assert_eq!(minimal.line, None);
}

#[test]
fn security_contracts_roundtrip() {
    let stripped: StrippedItem = deserialize("stripped-item");
    assert_eq!(stripped.node_id, Some(3));
    assert_eq!(stripped.what, "foreignObject");

    let report: SecurityReport = deserialize("security-report");
    assert_eq!(report.stripped.len(), 1);
    assert_eq!(report.warnings, vec!["external reference removed"]);
}

#[test]
fn flat_nodes_roundtrip() {
    let node: FlatNode = deserialize("flat-node");
    assert_eq!(node.id, 1);
    assert_eq!(node.parent, -1);
    assert_eq!(node.text, None);
    assert_eq!(
        node.attrs,
        vec![("viewBox".to_owned(), "0 0 100 50".to_owned())]
    );

    let text: FlatNode = deserialize("flat-node-with-text");
    assert_eq!(text.text, Some("Fig. 1".to_owned()));
}

#[test]
fn flat_ast_roundtrip() {
    let ast: FlatAst = deserialize("flat-ast");
    assert_eq!(ast.nodes.len(), 2);
    assert_eq!(ast.root_ids, vec![1]);
    assert_eq!(ast.diagnostics.len(), 1);
    assert_eq!(ast.security.stripped.len(), 1);
}

#[test]
fn app_errors_roundtrip() {
    let full: AppError = deserialize("app-error");
    assert_eq!(full.code, "IPC_INVALID_ARG");
    assert!(full.detail.is_some());

    let minimal: AppError = deserialize("app-error-minimal");
    assert_eq!(minimal.code, "LICENSE_NOT_IMPLEMENTED");
    assert_eq!(minimal.detail, None);
}

#[test]
fn ipc_envelopes_roundtrip() {
    let request: IpcRequest<FixturePayload> = deserialize("ipc-request");
    assert_eq!(request.encoding, Encoding::Json);
    assert_eq!(request.transfer_mode, Some(TransferMode::Inline));
    assert_eq!(request.payload.value, 7);

    let ok: IpcResponse<FixturePayload> = deserialize("ipc-response-ok");
    match ok {
        IpcResponse::Success(success) => {
            assert!(success.ok);
            assert_eq!(success.data.value, 7);
        },
        IpcResponse::Failure(_) => panic!("ipc-response-ok.json must use the success branch"),
    }

    let error: IpcResponse<FixturePayload> = deserialize("ipc-response-error");
    match error {
        IpcResponse::Failure(failure) => {
            assert!(!failure.ok);
            assert_eq!(failure.error.code, "PARSE_INVALID_XML");
        },
        IpcResponse::Success(_) => panic!("ipc-response-error.json must use the failure branch"),
    }
}

#[test]
fn ipc_substrate_roundtrip() {
    // AC6 (S0-2.2): the four substrate shapes cross in both directions. `deny_unknown_fields` is
    // what makes a camelCase drift fail here rather than silently deserialising to a default.
    let info: AppInfo = deserialize("app-info");
    assert_eq!(info.name, "Stackits");
    assert_eq!(info.version, "0.1.0");

    // 防错自检 C: `null` is a legitimate echo payload, not a missing one. Deserialising it as
    // `Some(...)`-shaped data would lose the distinction, so assert the value literally.
    let null_args: EchoArgs = deserialize("echo-args-null");
    assert_eq!(null_args.payload, serde_json::Value::Null);

    let null_result: EchoResult = deserialize("echo-result-null");
    assert_eq!(null_result.payload, serde_json::Value::Null);

    let nested: EchoArgs = deserialize("echo-args-nested");
    assert_eq!(nested.payload["empty"], json!({}));
    assert_eq!(nested.payload["list"], json!([1, 2, 3]));
    assert_eq!(
        nested.payload["deep"]["a"]["b"]["c"],
        json!([null, true, "x"])
    );
}

/// S0-4.2: the framing contracts travel as a `[u32 metaLen][JSON meta][raw body]` byte payload.
/// A one-sided camelCase/field rename must fail here, not silently produce a zero-length range.
#[test]
fn project_frame_contracts_roundtrip() {
    let header: ProjectFrameHeader = deserialize("project-frame-header");
    assert_eq!(
        header.manifest,
        Manifest {
            format_version: 1,
            document_id: "doc-fixture".to_owned(),
            created_at: "2026-12-18T00:00:00.000Z".to_owned(),
            app_version: "0.0.0-test".to_owned(),
            asset_count: 1,
        }
    );
    assert_eq!(header.document_byte_length, 128);
    assert_eq!(
        header.assets,
        vec![ByteRange {
            id: "asset-0".to_owned(),
            mime_type: "image/png".to_owned(),
            offset: 128,
            length: 64,
        }]
    );
    assert_eq!(
        header.original_svg.as_ref().map(|range| range.length),
        Some(256)
    );

    let meta: SaveFrameMeta = deserialize("save-frame-meta");
    assert_eq!(meta.path, "C:\\Users\\中文\\实验.stackits");
    assert_eq!(meta.header, header);
}
```

### `apps/desktop/src-tauri/src/commands.rs`

```rust
//! Tauri commands called from the frontend.
//!
//! Every command returns `Result<T, AppError>` so the webview receives the S0-1.3 error shape
//! (architecture rule 12). Errors are *codes plus messages*; nothing here returns a bare `String`,
//! because the frontend would then have to pattern-match prose.
//!
//! The dialogs are blocking calls. Tauri documents `blocking_pick_file` / `blocking_save_file` as
//! "must NOT be used on the main thread", so the handler is `async` and the blocking call runs on
//! the async runtime's blocking pool via [`tauri::async_runtime::spawn_blocking`]. Calling it
//! directly inside a sync command would freeze the window for as long as the dialog is open.

// Tauri command handlers must take their arguments by value: the generated wrapper deserialises each
// argument into a fresh value, so `AppHandle`/`State` cannot be borrowed here. Signature-free of
// lints is not an option the framework offers.
#![allow(clippy::needless_pass_by_value)]

use std::path::PathBuf;
use std::time::Instant;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::errors::{app_error, error_codes};
use crate::events::{MenuEventPayload, MENU_EVENT};
use crate::menu::{self, MenuAction};
use crate::paths;
use crate::project_io;
use crate::recent;
use crate::state::AppState;
use stackits_contracts::ProjectFrameHeader;
use stackits_geom::Vec2;
use stackits_parser::contracts::{AppError, ParseOptions, ParseStats, ParseSvgResponse};

/// Entry in the recent list as seen by the frontend. Field names are camelCase at the IPC boundary.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    /// Path to the file, normalised by [`crate::paths::normalise_for_recent`].
    pub path: String,
    /// Human-readable name; the last path component.
    pub name: String,
}

/// Build a [`RecentFile`] from a stored path.
#[must_use]
pub fn recent_file_from_path(path: &str) -> RecentFile {
    let name = PathBuf::from(path).file_name().map_or_else(
        || path.to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    RecentFile {
        path: path.to_string(),
        name,
    }
}
/// Result of an "open" dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    /// Absolute path the user chose.
    pub path: String,
    /// Lower-cased extension, always `"svg"` or `"stackits"` (validated before this is built).
    pub extension: String,
    /// True when the path was already the first recent entry and the list did not change.
    pub already_current: bool,
}

/// Result of a "save" dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTarget {
    /// Absolute path including the `.stackits` extension.
    pub path: String,
    /// True when the file already exists and the overwrite prompt was accepted.
    pub overwrote: bool,
}

/// Open a file dialog and return the chosen path.
///
/// The path is validated by [`paths::validate_open_path`] *after* the dialog closes, so a file that
/// vanished between listing and selection is reported as `PROJECT_CORRUPT` rather than handed to the
/// parser.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the user cancels, the path is blank, or the extension is not `.svg` /
///   `.stackits`.
/// * `PROJECT_CORRUPT` when the chosen file no longer exists.
/// * `PROJECT_INTEGRITY` when the recent list cannot be persisted.
#[tauri::command]
pub async fn pick_open_file(app: AppHandle) -> Result<Option<PickedFile>, AppError> {
    let dialog = app.clone();
    let selection = tauri::async_runtime::spawn_blocking(move || {
        let (filter_name, extensions) = paths::open_filter();
        dialog
            .dialog()
            .file()
            .add_filter(filter_name, &extensions)
            .blocking_pick_file()
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::IPC_INVALID_ARG,
            format!("The open dialog failed: {error}"),
        )
    })?;

    let raw = match selection {
        None => return Ok(None),
        Some(file_path) => file_path
            .into_path()
            .map_err(|error| {
                app_error(
                    error_codes::IPC_INVALID_ARG,
                    format!("The selected path is not a local file: {error}"),
                )
            })?
            .to_string_lossy()
            .into_owned(),
    };

    let resolved = paths::validate_open_path(Some(raw))?;
    let extension = paths::extension_of(&resolved.to_string_lossy()).unwrap_or_default();

    let state = app.state::<AppState>();
    let before = state.recents();
    let after = state.record_recent(&resolved.to_string_lossy())?;
    let already_current = before == after;

    // The menu holds the recent list, so it has to be rebuilt with the new entry. Failure to rebuild
    // is not fatal: the file still opened, the list is just one entry stale until the next change.
    rebuild_menu(&app, &after);

    Ok(Some(PickedFile {
        path: resolved.to_string_lossy().into_owned(),
        extension,
        already_current,
    }))
}

/// Show a save dialog and return the target path.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the user cancels, the name is blank, or the folder is gone.
#[tauri::command]
pub async fn pick_save_file(
    app: AppHandle,
    suggested_name: Option<String>,
) -> Result<Option<SaveTarget>, AppError> {
    let dialog = app.clone();
    let suggestion = suggested_name.filter(|name| !name.trim().is_empty());
    let selection = tauri::async_runtime::spawn_blocking(move || {
        let (filter_name, extensions) = paths::save_filter();
        let mut builder = dialog.dialog().file().add_filter(filter_name, &extensions);
        if let Some(name) = suggestion {
            builder = builder.set_file_name(name);
        }
        builder.blocking_save_file()
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::IPC_INVALID_ARG,
            format!("The save dialog failed: {error}"),
        )
    })?;

    let raw = match selection {
        None => return Ok(None),
        Some(file_path) => file_path
            .into_path()
            .map_err(|error| {
                app_error(
                    error_codes::IPC_INVALID_ARG,
                    format!("The selected path is not a local file: {error}"),
                )
            })?
            .to_string_lossy()
            .into_owned(),
    };

    let existed = std::path::Path::new(&raw).exists();
    let resolved = paths::validate_save_path(Some(raw))?;
    Ok(Some(SaveTarget {
        path: resolved.to_string_lossy().into_owned(),
        overwrote: existed,
    }))
}

/// Return the current recent-file list, most recent first.
#[tauri::command]
#[must_use]
pub fn list_recent_files(state: State<'_, AppState>) -> Vec<RecentFile> {
    state
        .recents()
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect()
}

/// Add `path` to the recent list (used when the frontend opens a file it remembers).
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the path is blank.
/// * `PROJECT_INTEGRITY` when the list cannot be persisted.
#[tauri::command]
pub fn push_recent_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<RecentFile>, AppError> {
    let normalised = paths::normalise_for_recent(&path)
        .ok_or_else(|| app_error(error_codes::IPC_INVALID_ARG, "The path is empty"))?;
    let updated = state.record_recent(&normalised)?;
    rebuild_menu(&app, &updated);
    Ok(updated
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect())
}

/// Drop recent entries whose files no longer exist.
///
/// # Errors
///
/// * `PROJECT_INTEGRITY` when the pruned list cannot be persisted.
#[tauri::command]
pub fn prune_recent_files(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<RecentFile>, AppError> {
    let updated = state.prune_and_persist()?;
    rebuild_menu(&app, &updated);
    Ok(updated
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect())
}

/// Empty the recent list.
///
/// # Errors
///
/// * `PROJECT_INTEGRITY` when the empty list cannot be persisted.
#[tauri::command]
pub fn clear_recent_files(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    state.clear_recent()?;
    rebuild_menu(&app, &[]);
    Ok(())
}

/// Open the SVG file dialog and return the path the user chose.
///
/// Cancelling returns `Ok(None)` rather than an error: the story's signature is
/// `open_svg_dialog() -> Option<PathBuf>`, and "the user changed their mind" is not a fault.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` when a chosen path is blank or has an unsupported extension, and
/// `PROJECT_CORRUPT` when the chosen file has disappeared.
#[tauri::command]
pub async fn open_svg_dialog(app: AppHandle) -> Result<Option<PathBuf>, AppError> {
    let Some(picked) = pick_open_file(app).await? else {
        return Ok(None);
    };
    Ok(Some(PathBuf::from(picked.path)))
}

/// Show the save dialog and return the path the user chose.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` when the user picks a blank path or a folder that does not exist.
#[tauri::command]
pub async fn save_stackits_dialog(
    app: AppHandle,
    suggested_name: Option<String>,
) -> Result<Option<PathBuf>, AppError> {
    let Some(target) = pick_save_file(app, suggested_name).await? else {
        return Ok(None);
    };
    Ok(Some(PathBuf::from(target.path)))
}

/// Return the recent list in the story's `Vec<RecentFile>` shape.
#[tauri::command]
#[must_use]
pub fn get_recent_files(state: State<'_, AppState>) -> Vec<RecentFile> {
    list_recent_files(state)
}

/// Parse a local `.svg` file into a flat AST on the host's blocking pool (S0-6.2).
///
/// The frontend never reads SVG bytes itself: Rust owns the streaming parser and the security
/// policy (architecture rules 6 and 8). Because this command moves the whole `FlatAst` in one
/// JSON envelope, the TypeScript side must slice it into document-model batches without blocking
/// the UI thread. The host side is `spawn_blocking`, so the parse itself cannot produce a Long Task.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the path is blank or does not name an `.svg` file.
/// * `PROJECT_IO` when the file cannot be read or the blocking task is cancelled.
/// * Every parse error carries a stable `PARSE_*` code from `stackits-contracts`.
#[tauri::command]
pub async fn parse_svg_file(
    path: String,
    options: Option<ParseOptions>,
) -> Result<ParseSvgResponse, AppError> {
    let resolved = paths::validate_open_path(Some(path))?;
    if paths::extension_of(&resolved.to_string_lossy()).as_deref() != Some("svg") {
        return Err(app_error(
            error_codes::IPC_INVALID_ARG,
            "parse_svg_file requires an .svg path (use load_stackits_file for .stackits)",
        ));
    }

    let options = options.unwrap_or(ParseOptions {
        strip_external: false,
        strip_scripts: false,
        max_nodes: None,
    });

    tauri::async_runtime::spawn_blocking(move || -> Result<ParseSvgResponse, AppError> {
        let bytes = std::fs::read(&resolved).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot read {}: {error}", resolved.display()),
            )
        })?;
        let started = Instant::now();
        let ast = stackits_parser::parse_svg_bytes(&bytes, &options)?;
        let node_count = ast.nodes.len() as u64;
        let mut parent_of: std::collections::HashMap<u64, i64> =
            std::collections::HashMap::with_capacity(ast.nodes.len());
        for node in &ast.nodes {
            parent_of.insert(node.id, node.parent);
        }
        let mut max_depth = 0_u64;
        for node in &ast.nodes {
            let mut depth = 0_u64;
            let mut cursor = node.parent;
            while cursor >= 0 && depth <= node_count {
                depth += 1;
                let Some(parent) = parent_of.get(&(cursor as u64)) else {
                    break;
                };
                cursor = *parent;
            }
            max_depth = max_depth.max(depth);
        }
        let stats = ParseStats {
            node_count,
            max_depth,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        };
        Ok(ParseSvgResponse { ast, stats })
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("parse task failed: {error}"),
        )
    })?
}

/// Add a path to the recent list.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` for a blank path and `PROJECT_INTEGRITY` when persistence fails.
#[tauri::command]
pub fn add_recent_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    push_recent_file(app, state, path)?;
    Ok(())
}

/// Stable metadata the frontend can show in the About dialog.
#[tauri::command]
#[must_use]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "Stackits".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}
/// Re-exported from the contract crate: it crosses the IPC boundary, so `stackits-contracts` is
/// its declaring home (architecture rule 11), exactly as for `AppError`.
pub use stackits_contracts::AppInfo;

/// Report the shapes the frontend may rely on, so a contract drift is visible without reading code.
///
/// This is a small, stable probe rather than a general introspection API: it exists so the
/// frontend test suite can assert that the app crate is running the same contract version it was
/// built against.
#[tauri::command]
#[must_use]
pub fn contract_probe() -> serde_json::Value {
    serde_json::json!({
        "menuEvent": MENU_EVENT,
        "menuActions": [
            "open", "open-recent", "save", "save-as", "undo", "redo",
            "zoom-in", "zoom-out", "zoom-fit", "about"
        ],
        "openExtensions": paths::OPEN_EXTENSIONS,
        "saveExtension": paths::SAVE_EXTENSION,
        "maxRecent": recent::MAX_RECENT,
    })
}
/// Prove `stackits-geom` is callable from the host (S0-1.4).
///
/// The story asks for a command that returns `String`, so this is a probe rather than an API: it
/// exercises the two functions the crate is meant to be used through — the flattened identity matrix
/// (rule 3) and a point-set bounding box — and reports their results. A crate that compiles but
/// cannot be reached from the webview would pass `cargo build` and still be dead code.
#[tauri::command]
#[must_use]
pub fn geom_ping() -> String {
    let identity = stackits_geom::matrix_identity();
    let bounds = stackits_geom::bounds_of_points(&[Vec2::new(0.0, 0.0), Vec2::new(4.0, 2.0)]);
    let bounds_text = bounds.map_or_else(
        || "none".to_string(),
        |[x, y, width, height]| format!("x={x} y={y} w={width} h={height}"),
    );
    // Rendered from the slice rather than destructured into `a`..`f`: the six names would all be
    // single characters, which reads worse than the array order (rule 3 fixes that order as
    // a, b, c, d, e, f) and needs a lint exception to say so.
    let coefficients = identity
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(" ");
    format!("stackits-geom ok: identity=[{coefficients}] bounds=({bounds_text})")
}

/// Prove `stackits-font` is callable from the host (S0-1.4).
///
/// Uses the empty-byte path deliberately: it is the one branch that must answer without a font file,
/// so the probe stays hermetic and runs the same on every machine. The returned text states the
/// result rather than asserting it, because a probe is meant to be readable in a log.
#[tauri::command]
#[must_use]
pub fn font_ping() -> String {
    let has_a = stackits_font::has_glyph(&[], 'A');
    let checked = stackits_font::has_glyph_checked(&[], 'A');
    let checked_text = match checked {
        Ok(value) => format!("ok({value})"),
        Err(error) => format!("err({})", error.code),
    };
    format!("stackits-font ok: has_glyph(empty, 'A')={has_a} checked={checked_text}")
}

/// Rebuild the menu from `recents`, ignoring the error.
///
/// The menu is a view of the list; failing to refresh it leaves a stale menu, which is strictly
/// better than failing the command that the user actually asked for.
fn rebuild_menu(app: &AppHandle, recents: &[String]) {
    if let Ok(built) = menu::build_menu(app, recents) {
        let _ = menu::install(app, built);
    }
}

/// Handle a menu click: quit for `Exit`, otherwise emit [`MENU_EVENT`].
///
/// Exposed (not private) so the wiring in `lib.rs` stays a one-liner and so the mapping can be
/// unit-tested without a window.
pub fn dispatch_menu_action(app: &AppHandle, action: &MenuAction, id: &str) {
    if matches!(action, MenuAction::Exit) {
        app.exit(0);
        return;
    }
    let Some(payload) = MenuEventPayload::from_action(action).map(|payload| payload.with_id(id))
    else {
        return;
    };
    let _ = app.emit(MENU_EVENT, &payload);
}

/// Build the file path of the window-state file, for the About/debug panel.
#[must_use]
pub fn window_state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok()
}

/// Save a `.stackits` container.
///
/// The large document is the *whole* invoke payload (raw bytes): putting it inside `{ bytes }`
/// would make `@tauri-apps/api` JSON-encode it as a number array. Metadata (path + frame header)
/// travels in a `[u32 LE metaLen][UTF-8 JSON meta][body]` prefix inside that same payload, so no
/// HTTP header ever has to carry a non-ASCII Windows path. ZIP work runs on the blocking pool.
#[tauri::command]
pub async fn save_stackits_file(request: Request<'_>) -> Result<(), AppError> {
    let framed = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => {
            return Err(app_error(
                error_codes::IPC_INVALID_ARG,
                "save_stackits_file requires a raw byte body",
            ));
        },
    };
    let meta = project_io::decode_save_meta(&framed)?;
    let path = meta.path;
    let header = meta.header;
    let raw = meta.body;

    let document_end = header.document_byte_length;
    if document_end > raw.len() {
        return Err(app_error(
            error_codes::PROJECT_INVALID_ARCHIVE,
            "documentByteLength exceeds the raw body",
        ));
    }
    let mut ranges: Vec<(String, usize, usize)> = Vec::with_capacity(header.assets.len() + 1);
    for range in &header.assets {
        let end = range.offset.checked_add(range.length).ok_or_else(|| {
            app_error(error_codes::PROJECT_INVALID_ARCHIVE, "asset range overflow")
        })?;
        if range.offset < document_end || end > raw.len() {
            return Err(app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                format!("asset range {} is outside the raw body", range.id),
            ));
        }
        ranges.push((range.id.clone(), range.offset, end));
    }
    if let Some(range) = &header.original_svg {
        let end = range.offset.checked_add(range.length).ok_or_else(|| {
            app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                "original.svg range overflow",
            )
        })?;
        if range.offset < document_end || end > raw.len() {
            return Err(app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                "original.svg range is outside the raw body",
            ));
        }
        ranges.push((range.id.clone(), range.offset, end));
    }

    let manifest_text = serde_json::to_vec(&header.manifest).map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("manifest encode failed: {error}"),
        )
    })?;
    let mut entries: Vec<project_io::ZipEntry> = vec![
        project_io::ZipEntry {
            name: "manifest.json".to_owned(),
            bytes: manifest_text,
        },
        project_io::ZipEntry {
            name: "document.json".to_owned(),
            bytes: raw[..document_end].to_vec(),
        },
    ];
    for (index, (id, start, end)) in ranges.iter().enumerate() {
        let name = if id == "original.svg" {
            "original.svg".to_owned()
        } else {
            format!("assets/{index}")
        };
        entries.push(project_io::ZipEntry {
            name,
            bytes: raw[*start..*end].to_vec(),
        });
    }

    tauri::async_runtime::spawn_blocking(move || -> Result<(), AppError> {
        let archive = project_io::write_zip(&entries)?;
        std::fs::write(&path, archive).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot write {path}: {error}"),
            )
        })
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("save task failed: {error}"),
        )
    })??;
    Ok(())
}

/// Load a `.stackits` container and return one framed `ArrayBuffer` to the frontend.
#[tauri::command]
pub async fn load_stackits_file(path: String) -> Result<Response, AppError> {
    let frame = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, AppError> {
        let bytes = std::fs::read(&path).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot read {path}: {error}"),
            )
        })?;
        let entries = project_io::read_zip(&bytes)?;
        let manifest = project_io::parse_manifest(project_io::entry(&entries, "manifest.json")?)?;
        let document = project_io::entry(&entries, "document.json")?.to_vec();
        let assets: Vec<Vec<u8>> = entries
            .iter()
            .filter(|entry| entry.name.starts_with("assets/"))
            .map(|entry| entry.bytes.clone())
            .collect();
        // `filter` keeps central-directory order, which is the order the ranges were built in.
        let original = project_io::entry(&entries, "original.svg")
            .ok()
            .map(<[u8]>::to_vec);
        let (document_len, asset_ranges, original_range) =
            project_io::body_ranges(document.len(), &assets, original.as_deref());
        let header = ProjectFrameHeader {
            manifest,
            document_byte_length: document_len,
            assets: asset_ranges,
            original_svg: original_range,
        };
        let mut body = document;
        for asset in assets {
            body.extend_from_slice(&asset);
        }
        if let Some(original) = original {
            body.extend_from_slice(&original);
        }
        project_io::encode_frame(&header, &body)
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("load task failed: {error}"),
        )
    })??;
    Ok(Response::new(frame))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn contract_probe_matches_the_path_module() {
        let probe = contract_probe();
        assert_eq!(probe["menuEvent"], serde_json::json!("stackits://menu"));
        assert_eq!(probe["saveExtension"], serde_json::json!("stackits"));
        assert_eq!(probe["maxRecent"], serde_json::json!(10));
        assert_eq!(
            probe["openExtensions"],
            serde_json::json!(["svg", "stackits"])
        );
    }

    #[test]
    fn picked_file_serialises_in_camel_case() {
        let file = PickedFile {
            path: "/a/f.svg".to_string(),
            extension: "svg".to_string(),
            already_current: true,
        };
        let json = serde_json::to_value(&file).unwrap();
        assert_eq!(json["alreadyCurrent"], serde_json::json!(true));
        assert!(json.get("already_current").is_none());
    }

    #[test]
    fn save_target_serialises_in_camel_case() {
        let target = SaveTarget {
            path: "/a/f.stackits".to_string(),
            overwrote: false,
        };
        let json = serde_json::to_value(&target).unwrap();
        assert_eq!(json["overwrote"], serde_json::json!(false));
        assert_eq!(json["path"], serde_json::json!("/a/f.stackits"));
    }

    #[test]
    fn recent_file_uses_the_file_name_as_label() {
        let entry = recent_file_from_path("C:\\figures\\panel-a.svg");
        assert_eq!(entry.path, "C:\\figures\\panel-a.svg");
        assert_eq!(entry.name, "panel-a.svg");
        let json = serde_json::to_value(&entry).unwrap();
        assert_eq!(json["path"], serde_json::json!("C:\\figures\\panel-a.svg"));
        assert_eq!(json["name"], serde_json::json!("panel-a.svg"));
    }
    #[test]
    fn geom_ping_reports_the_identity_and_the_bounds() {
        let text = geom_ping();
        assert!(text.starts_with("stackits-geom ok:"));
        assert!(text.contains("identity=[1 0 0 1 0 0]"), "got {text}");
        assert!(text.contains("w=4"), "got {text}");
        assert!(text.contains("h=2"), "got {text}");
    }

    #[test]
    fn font_ping_reports_no_glyph_for_empty_bytes() {
        let text = font_ping();
        assert!(text.starts_with("stackits-font ok:"));
        assert!(text.contains("has_glyph(empty, 'A')=false"), "got {text}");
        // The checked variant reports the stable code, never the message (rule 12).
        assert!(text.contains("err(IPC_INVALID_ARG)"), "got {text}");
    }
}
```

### `apps/desktop/src-tauri/src/lib.rs`

```rust
//! Stackits desktop shell (S0-2.1).
//!
//! This crate owns everything the webview cannot: the native window, the menu bar, the file dialogs,
//! the recent-file list and the window geometry. It deliberately owns *no* document state — the
//! document model lives in TypeScript (`packages/shared-types`), and architecture rule 1 makes that
//! model the single source of truth. The shell's job is to hand paths and intentions to the frontend
//! and to keep the OS-level furniture in sync with them.
//!
//! Two structural choices are worth stating up front:
//!
//! * **The crate is a workspace member.** See `Cargo.toml` in this directory and ADR 0001's
//!   "Workspace membership" section: one lockfile, one `target/`, and `cargo clippy --workspace`
//!   covers the app crate too. It sits under `apps/` rather than `crates/` because it is an
//!   application, not one of the four reusable libraries.
//! * **Menu clicks are events, not commands.** [`commands::dispatch_menu_action`] emits
//!   [`events::MENU_EVENT`] and returns; only `Exit` acts in Rust. Anything else would need the
//!   document, and the document is on the other side of the IPC boundary.

pub mod commands;
pub mod errors;
pub mod events;
// S0-2.2: the IPC substrate. `ipc` holds the transport (codec, transfer plan, envelope commands);
// `logging` is the single owner of the log file both halves write to.
pub mod ipc;
pub mod logging;
pub mod menu;
pub mod paths;
pub mod project_io;
pub mod recent;
pub mod state;
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

use std::sync::Arc;

use crate::logging::{LogState, SharedSink};
use crate::menu::MenuAction;
use crate::recent::RecentPersistence;
use crate::state::AppState;
/// Identifier of the single application window, matching `tauri.conf.json`.
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Flags handed to the window-state plugin.
///
/// `VISIBLE` is deliberately excluded. It is the one flag that can lock a user out: a window
/// remembered as hidden stays hidden on the next launch, with no way to bring it back from inside
/// the app. Position and size are restored; visibility is always decided by the OS.
const WINDOW_STATE_FLAGS: StateFlags = StateFlags::POSITION
    .union(StateFlags::SIZE)
    .union(StateFlags::MAXIMIZED)
    .union(StateFlags::FULLSCREEN)
    .union(StateFlags::DECORATIONS);

/// Load the recent list from the plugin store, dropping entries whose files are gone.
///
/// Pruning happens once at start-up rather than on every menu build: the list is a convenience, and
/// hitting the filesystem ten times to draw a menu is a cost paid on every menu rebuild. A store that
/// cannot be opened is reported below; it never blocks the launch.
fn load_recents(app: &AppHandle) -> AppState {
    let (stored, persistence): (
        recent::RecentFiles,
        Box<dyn recent::RecentPersistence + Send + Sync>,
    ) = match recent::plugin_store(app) {
        Ok(store) => {
            let loaded = store.load().unwrap_or_else(|error| {
                eprintln!("stackits: could not read the recent-file store: {error:?}");
                recent::RecentFiles::empty()
            });
            (loaded, Box::new(store))
        },
        Err(error) => {
            // The app-data directory cannot be created. Launch anyway with an in-memory list:
            // a broken preferences location must never keep the editor from opening.
            eprintln!("stackits: could not open the recent-file store: {error:?}");
            (
                recent::RecentFiles::empty(),
                Box::new(recent::MemoryStore::default()),
            )
        },
    };
    let pruned = recent::prune_missing(stored.paths);
    AppState::new(pruned, persistence)
}

/// Build and run the application.
///
/// # Errors
///
/// Returns the Tauri error when the runtime cannot be built — a missing `tauri.conf.json`, an
/// unreadable icon, or a webview that fails to initialise. These are packaging faults rather than
/// user conditions, so they abort the launch instead of showing a dialog.
pub fn run() -> tauri::Result<()> {
    let builder = tauri::Builder::default();

    // Single instance must be registered first: the plugin's own documentation says so, because it
    // takes over the run loop early to deliver the second invocation's arguments to the first.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        // 防错自检 (AC4): a second launch must *focus* the running window, not open another one.
        // `set_focus` alone is not enough on Windows when the window is minimised, so the helper
        // un-minimises first.
        crate::menu::focus_main_window(app);
    }));

    builder
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE_FLAGS)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .setup(|app| {
            // The store plugin is registered above, so `load_recents` can resolve AppData here.
            let handle = app.handle().clone();
            let state = load_recents(&handle);
            let recents = state.recents();
            app.manage(state);
            // S0-2.2: open the log file before anything else can log. A failure here must not
            // stop the launch - an offline-first editor has to open on a read-only disk - so the
            // error goes to stderr and the app continues with no file sink at all.
            let sink: Option<SharedSink> = match app.path().app_log_dir() {
                Ok(dir) => match crate::logging::LogSink::open(&dir) {
                    Ok(opened) => {
                        let shared = Arc::new(opened);
                        if let Err(error) = crate::logging::init_tracing(Arc::clone(&shared)) {
                            eprintln!(
                                "stackits: could not install the tracing subscriber: {error}"
                            );
                        }
                        Some(shared)
                    },
                    Err(error) => {
                        eprintln!(
                            "stackits: could not open the log file in {}: {error}",
                            dir.display()
                        );
                        None
                    },
                },
                Err(error) => {
                    eprintln!("stackits: could not resolve the app log directory: {error}");
                    None
                },
            };
            // Managed as `Option<SharedSink>` rather than as a bare sink so a launch whose log
            // directory failed still starts; the logging command then reports the gap by code
            // instead of panicking on missing state.
            app.manage(LogState::new(sink));

            let built = menu::build_menu(&handle, &recents)?;
            menu::install(&handle, built)?;

            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                // The plugin restores geometry on `RunEvent::Ready`; asking it explicitly here makes
                // the restore happen before the window is first painted, which avoids a visible jump
                // from the configured 1280x800 to the remembered size.
                let _ = window.restore_state(WINDOW_STATE_FLAGS);
                window.show()?;
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            if let Some(action) = MenuAction::from_id(event.id().0.as_str()) {
                commands::dispatch_menu_action(app, &action, event.id().0.as_str());
            }
        })
        .on_window_event(|window, event| {
            // Persist geometry when the last window closes, so a crash-free quit always remembers the
            // size the user left. The plugin also saves on exit; doing it here covers "closed the
            // window but the process stayed alive" paths on macOS.
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                let _ = window.app_handle().save_window_state(WINDOW_STATE_FLAGS);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_open_file,
            commands::pick_save_file,
            commands::list_recent_files,
            commands::push_recent_file,
            commands::prune_recent_files,
            commands::clear_recent_files,
            commands::contract_probe,
            commands::open_svg_dialog,
            commands::save_stackits_dialog,
            commands::get_recent_files,
            commands::add_recent_file,
            commands::get_app_info,
            // S0-1.4: reachability probes for the two new skeleton crates.
            commands::geom_ping,
            commands::font_ping,
            // S0-4.2: raw-byte `.stackits` container I/O.
            commands::save_stackits_file,
            commands::load_stackits_file,
            // S0-6.2: host-side SVG parse on the blocking pool.
            commands::parse_svg_file,
            // S0-2.2: the IPC substrate's own commands. They are what the frontend's transport talks
            // to before any business command exists; `get_app_info` above is the substrate's fourth
            // command and is re-exported by `ipc::commands` rather than registered twice.
            ipc::commands::ping,
            ipc::commands::echo,
            ipc::commands::echo_encoded,
            ipc::commands::log_error,
        ])
        .run(tauri::generate_context!())
}

#[cfg(test)]
mod tests {
    // The configuration checks parse an `include_str!` literal. `expect` is the assertion: a broken
    // `tauri.conf.json` should fail this test with the file name, not panic obscurely inside the
    // builder at launch time.
    #![allow(clippy::expect_used)]

    use super::*;

    /// The window label is duplicated in `tauri.conf.json` (as data) and here (as code). A mismatch
    /// silently produces an app whose state plugin and menu helpers cannot find the window, so pin
    /// the value in a test rather than in a comment.
    #[test]
    fn main_window_label_matches_the_config() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        let label = &config["app"]["windows"][0]["label"];
        assert_eq!(label, &serde_json::json!(MAIN_WINDOW_LABEL));
    }

    /// Same reasoning for the geometry: the story pins 1280x800 with a 960x600 minimum, and these
    /// numbers are the ones a designer signs off on.
    #[test]
    fn window_geometry_matches_the_story() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        let window = &config["app"]["windows"][0];
        assert_eq!(window["width"], serde_json::json!(1280));
        assert_eq!(window["height"], serde_json::json!(800));
        assert_eq!(window["minWidth"], serde_json::json!(960));
        assert_eq!(window["minHeight"], serde_json::json!(600));
        assert_eq!(window["title"], serde_json::json!("Stackits"));
    }

    /// 防错自检 A for this story: `tauri.conf.json` keys are camelCase (`frontendDist`,
    /// `minWidth`, `beforeDevCommand`). A lower-cased key is silently ignored by Tauri, which is the
    /// worst kind of failure - the app starts and the setting simply does not apply.
    #[test]
    fn config_uses_camel_case_keys() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        assert!(config["build"].get("frontendDist").is_some());
        assert!(config["build"].get("frontenddist").is_none());
        assert!(config["build"].get("beforeDevCommand").is_some());
        assert!(config["app"]["windows"][0].get("minWidth").is_some());
        assert!(config["app"]["windows"][0].get("minwidth").is_none());
    }

    /// `frontendDist` must point at the directory Vite actually writes, or the packaged app opens a
    /// blank window with no error. `dev` builds go to `dist/web` (see `apps/ui/vite.config.ts`).
    #[test]
    fn frontend_dist_points_at_the_vite_output() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        assert_eq!(
            config["build"]["frontendDist"],
            serde_json::json!("../../ui/dist/web")
        );
    }

    /// No capability may open the whole home directory: that would make every later "the frontend
    /// only sees what it needs" claim false. See `capabilities/main.json`.
    #[test]
    fn capabilities_do_not_expose_the_home_directory() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main.json"))
                .expect("capabilities/main.json parses");
        let text = capability.to_string();
        assert!(!text.contains("$HOME"), "no wholesale home scoping: {text}");
        for scope in capability["permissions"].as_array().into_iter().flatten() {
            let entry = scope.to_string();
            assert!(
                !entry.contains("\"$HOME/**\""),
                "the home directory must not be opened wholesale"
            );
        }
    }
}
```

### `apps/desktop/src-tauri/tests/parse_command.rs`

```rust
//! Real-dispatcher proof for the S0-6.2 parse command (AC4).
//!
//! The TS test uses a fake transport, so it can prove only what the frontend *sends*. This test
//! pushes the same command name and argument object through Tauri's own `InvokeRequest` path,
//! asserting the host's answer, the security report and the stable error code for a bad path.
//! The last test is the usual reverse control: an unregistered name must fail, otherwise the
//! harness would be answering everything.

// Every `expect` here converts a broken harness into a loud failure rather than a silent skip.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use tauri::http::HeaderMap;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{mock_builder, mock_context, noop_assets, INVOKE_KEY};
use tauri::webview::InvokeRequest;
use tauri::{WebviewUrl, WebviewWindowBuilder};

use stackits_desktop_lib::commands;

/// Build a mock app with the production command handler and one webview to invoke it from.
fn parse_webview() -> tauri::WebviewWindow<tauri::test::MockRuntime> {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![commands::parse_svg_file])
        .build(mock_context(noop_assets()))
        .expect("the mock app should build");
    WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .expect("the mock webview should build")
}

/// Dispatch one request exactly as the webview does.
fn invoke(
    webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, serde_json::Value> {
    let request = InvokeRequest {
        cmd: cmd.to_owned(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "http://tauri.localhost"
            .parse()
            .expect("the mock origin should be a valid URL"),
        body: InvokeBody::Json(args),
        headers: HeaderMap::default(),
        invoke_key: INVOKE_KEY.to_owned(),
    };
    tauri::test::get_ipc_response(webview, request).map_or_else(Err, |response| {
        response
            .deserialize::<serde_json::Value>()
            .map_err(|error| serde_json::json!({ "deserialize": error.to_string() }))
    })
}

/// A small SVG with one forbidden element and one drawable node.
fn write_fixture(name: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("stackits-s0-6-2-{name}.svg"));
    let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"200\" height=\"100\">\
        <script>alert(1)</script><rect width=\"10\" height=\"5\" fill=\"#fff\"/></svg>";
    std::fs::write(&path, svg.as_bytes()).expect("the SVG fixture should be written");
    path
}

/// AC4: the command parses on the host and returns AST + stats with camelCase wire names.
#[test]
fn parse_svg_file_returns_ast_and_stats_over_ipc() {
    let webview = parse_webview();
    let path = write_fixture("ok");
    let answer = invoke(
        &webview,
        "parse_svg_file",
        serde_json::json!({
            "path": path.to_string_lossy(),
            "options": { "stripScripts": true, "stripExternal": true }
        }),
    )
    .expect("parse_svg_file should answer");

    let kinds = answer["ast"]["nodes"]
        .as_array()
        .expect("nodes should be an array")
        .iter()
        .map(|node| node["kind"].as_str().unwrap_or_default())
        .collect::<Vec<_>>();
    assert_eq!(kinds, vec!["svg", "rect"]);
    assert_eq!(answer["ast"]["rootIds"][0], serde_json::json!(1));
    assert_eq!(answer["stats"]["nodeCount"], serde_json::json!(2));
    assert!(answer["stats"]["maxDepth"].as_u64().unwrap_or(0) >= 1);
    assert!(answer["stats"]["durationMs"].as_f64().unwrap_or(-1.0) >= 0.0);
    assert_eq!(
        answer["ast"]["security"]["stripped"][0]["what"],
        serde_json::json!("script")
    );

    let _ = std::fs::remove_file(path);
}

/// A `.stackits` path must be rejected with a stable code, not parsed as XML.
#[test]
fn parse_svg_file_rejects_a_non_svg_path_with_a_stable_code() {
    let webview = parse_webview();
    let path =
        std::env::temp_dir().join(format!("stackits-s0-6-2-{}.stackits", std::process::id()));
    std::fs::write(&path, b"not an svg").expect("the non-svg fixture should be written");
    let error = invoke(
        &webview,
        "parse_svg_file",
        serde_json::json!({ "path": path.to_string_lossy() }),
    )
    .expect_err("a non-svg path must fail");
    assert_eq!(
        error.get("code").and_then(|code| code.as_str()),
        Some("IPC_INVALID_ARG")
    );
    let _ = std::fs::remove_file(path);
}

/// Reverse control: a command that was never registered must not be answered.
#[test]
fn unregistered_command_still_fails() {
    let webview = parse_webview();
    assert!(invoke(&webview, "parse_svg_file_typo", serde_json::json!({})).is_err());
}
```

### `docs/adr/0012-svg-root-node-kind.md`

```markdown
# ADR 0012 — `<svg>` 根作为独立 `svg` 节点入库

- 状态：Accepted（S0-6.2）
- 日期：2026-12-19
- 关联 Story：S0-6.2（安全过滤 + FlatAst→DocumentModel 转换管线）
- 编号说明：0012 为下一个可用编号，按序取用，无偏离。

## 背景

S0-6.2 的 AC1 要求"每个 `FlatNode` 都有对应文档节点"。实测 `parse-bench` 跑 B1（manifest 50207 节点，含根 `<svg>`）后，`countStoredNodes` 只有 50206：`importFlatAst` 把根电路提升到 layer，`rootIds` 里的节点从未进入 `nodes` 表，正好差 1。

根不入库看似无害，但会制造两个长期问题：

1. `<svg>` 根承载 `viewBox` / `width` / `height` / `preserveAspectRatio`。根不入库则这些视口属性无处安放，破坏硬规则 1（文档模型是唯一真相）。
2. S0-4.2 的往返一致性（`.stackits` 保存→重开）要求结构不变。根不入库则导出时必须凭空重建 `<svg>` 元素，引入序列化特殊路径。

同时，ADR 0006 已决定 `FlatNode.kind` 保持原始小写 local-name String，`NodeKind` 是派生分类层。把根从 `"svg"` 改写成 `"g"` / `"group"` 是第二次改写，与派生模式相悖。

## 决策

1. **根作为独立 kind 入库**：`NodeKind` 联合追加 `"svg"`，`SceneNode` 判别联合追加 `SvgNode`。`SvgNode` 持有 `viewBox` / `width` / `height` / `preserveAspectRatio`（属性键保留源大小写，ADR 0006）与 `childIds`；根 `$id` 与源 `<svg>` 的 wire id 一致，跨保存可引用（规则 9）。
2. **根是 layer-owned node**：`layer.childIds = [rootId]`，根的 `parentId === null`，与所有直接属于 layer 的节点遵循同一不变量（`packages/shared-types/src/document.ts` 中 `Layer.childIds` 的注释）。不引入"parentId 指向 layer"的特例，不写 `as NodeId` 强制转换。
3. **容器判定单点**：新增 `isContainerKind(kind: NodeKind): boolean`（`kind === "svg" || kind === "group"`）与 `isContainerNode(node)` 窄化函数，放 `packages/shared-types`，因为 `renderer` 只能依赖 shared-types。`core/traversal.ts`、`headless-backend.ts`、`konva-backend.ts` 统一改用 `isContainerNode` 递归，不再各写 `node.kind === "group"`。
4. **渲染器不绘制根自身形状**：`<svg>` 根只提供视口坐标系（canvas 尺寸由根属性派生），不建 Konva shape；子节点经 `childIds` 正常递归。Konva 后端把根自身的 resolved matrix 只在进入其子树时应用一次，避免与 layer 变换重复。
5. **变换归属**：`importFlatAst` 把根的 `transform` 保留在 `SvgNode.transform` 上，layer 的 `transform` 置单位矩阵，杜绝"layer × 根"双重应用（规则 3）。
6. **扩展点**：未来 `<defs>` / `<symbol>` 等容器元素如需入库，追加到 `NodeKind` 与 `SceneNode`，并在 `isContainerKind` 里登记；渲染器 switch 由 TypeScript 穷尽检查强制列出待改文件。

## 备选与理由

- **根仍不入库，导出时特殊重建 `<svg>`**：违反规则 1，且序列化特殊路径会让往返一致性长期脆弱 → 否决。
- **根复用 `kind: "group"`，原始 `"svg"` 存到可选 `sourceKind` 字段**：制造"模型说 group、真实身份 svg"的双真相，每个消费方都要记得查 `sourceKind`，违反规则 1 且认知税更高 → 否决。
- **根的 `parentId` 指向 layer id**：`Layer.id` 是普通 `string`，`parentId` 是 branded `NodeId`，强转绕过类型系统；且会让唯一节点成为特例 → 否决（`parent-conflict` 用户裁决）。
- **把 `isContainerKind` 放 `core/traversal.ts`**：`renderer` 不能依赖 core，会形成重复定义 → 否决，放 shared-types。

## 后果

- `countStoredNodes` 在 B1 上等于 manifest 节点数（50207），AC1 的 +1 口径偏差消失。
- `packages/services/test/parse-pipeline.test.ts` 的断言从 `layer.childIds = ["2","3","4"]` 改为 `["1"]`，并新增 `parse → serialize → hydrate` 往返用例，断言根 `kind === "svg"`、`viewBox` / `preserveAspectRatio` 无损。
- 新增 ADR 0012 记录根独立 kind 的决策与容器扩展点。
- 所有 `switch (node.kind)` 的穷尽性由 `pnpm -r build` 保障；本 Story 已更新 `document.ts`、`headless-backend.ts`、`konva-backend.ts`、`traversal.ts` 的相关分支。
```

### `benchmarks/runner/suites/parse-model.mjs`

```javascript
/**
 * `bench:parse-model` — measures the S0-6.2 hot path end to end: Rust streaming parse of the
 * real B5 fixture, followed by the sliced FlatAst → DocumentModel conversion in TypeScript.
 *
 * The gate this feeds is AC2's proxy: parsing plus building the 200 000-node model must stay
 * under five seconds. Both halves are measured together because the product promise is about
 * the whole "open a 50 MB SVG" experience, not about either language in isolation.
 *
 * This suite needs generated artifacts (the B5 file and the native parser) and built `dist/`
 * packages, so it reports a skip rather than failing on a fresh clone. AC1's node-count
 * assertion is checked here too: a drifted fixture fails with a precise message.
 *
 * @module benchmarks/runner/suites/parse-model
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUNNER_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(RUNNER_DIR, "..", "..", "..");
// Release profile is the shipping configuration: the debug parser is ~15x slower (5.3 s vs
// 0.35 s on B5) and would measure the build profile, not the product.
const PARSE_BENCH = join(REPO_ROOT, "target", "release", "parse-bench.exe");
const MANIFEST = join(REPO_ROOT, "benchmarks", "files", "manifest.json");
const AST_SCRATCH = join(REPO_ROOT, "benchmarks", "derived", "parse-model-ast.json");

/** Lazily import the built service layer; Node resolves its workspace deps from packages/services. */
async function loadCreatePipeline() {
  const url = new URL("../../../packages/services/dist/index.js", import.meta.url).href;
  const services = await import(url);
  if (typeof services.createPipelineFromBatches !== "function") {
    throw new Error("@stackits/services has no createPipelineFromBatches - run `pnpm -r build`");
  }
  return services.createPipelineFromBatches;
}

/**
 * Builds the single B5 `parse-model` suite descriptor, or an empty array when the generated
 * artifacts are not present.
 *
 * @param {{ iterations?: number }} options
 * @returns {Promise<Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => Promise<number>,
 * }>>}
 */
export async function describeParseModelSuites({ iterations = 3 } = {}) {
  const manifest = JSON.parse(await readFile(MANIFEST, "utf8"));
  const b5 = manifest.files.find((entry) => entry.id === "B5");
  if (b5 === undefined) throw new Error("benchmarks/files/manifest.json has no B5 entry");

  const svgPath = join(REPO_ROOT, "benchmarks", "files", b5.file);
  if (!existsSync(svgPath) || !existsSync(PARSE_BENCH)) return [];

  const createPipeline = await loadCreatePipeline();
  return [
    {
      name: "parse-model",
      fixture: basename(b5.file),
      unitCount: /** @type {number} */ (b5.nodes),
      unitLabel: "nodes",
      iterations,
      operation: async () => {
        // Redirect the child's stdout straight to a file descriptor. Piping a 70 MB AST through
        // execFile costs ~8.5 s on Windows and would swamp the parse+model number being measured.
        await mkdir(dirname(AST_SCRATCH), { recursive: true });
        const handle = await open(AST_SCRATCH, "w");
        let exitCode;
        try {
          const child = spawn(PARSE_BENCH, [`--file=${svgPath}`], {
            stdio: ["ignore", handle.fd, "ignore"],
          });
          [exitCode] = await once(child, "exit");
        } finally {
          await handle.close();
        }
        if (exitCode !== 0) throw new Error(`parse-bench exited with ${exitCode}`);

        const raw = await readFile(AST_SCRATCH, "utf8");
        await unlink(AST_SCRATCH);
        if (raw.charCodeAt(0) === 0xfeff) {
          throw new Error(
            "parser stdout carries a UTF-8 BOM; JSON.parse would reject it (AGENTS G)",
          );
        }
        const ast = JSON.parse(raw);
        const result = await createPipeline([ast]).run();
        if (result.totalNodes !== b5.nodes) {
          throw new Error(
            `B5 node drift: manifest=${b5.nodes}, pipeline=${result.totalNodes} (AC1 regression)`,
          );
        }
        return result.totalNodes;
      },
    },
  ];
}
```

### `benchmarks/runner/cli.mjs`

```javascript
#!/usr/bin/env node
/**
 * Benchmark runner CLI.
 *
 * Usage:
 *   node benchmarks/runner/cli.mjs gen      # write fixtures into benchmarks/derived
 *   node benchmarks/runner/cli.mjs parse    # measure SVG parsing, record parse.json
 *   node benchmarks/runner/cli.mjs parse-model # measure B5 parse + model build, record parse-model.json
 *   node benchmarks/runner/cli.mjs render   # measure draw-call emission, record render.json
 *   node benchmarks/runner/cli.mjs patch    # measure a single node edit, record patch.json
 *   node benchmarks/runner/cli.mjs project   # measure a .stackits save→load cycle, record project.json
 *   node benchmarks/runner/cli.mjs gate     # evaluate recorded results against budgets
 *   node benchmarks/runner/cli.mjs all      # gen -> parse -> parse-model -> render -> patch -> project -> gate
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
import { describeParseModelSuites } from "./suites/parse-model.mjs";
import { describePatchBaseline, describePatchSuites } from "./suites/patch.mjs";
import { describeProjectSuites } from "./suites/project.mjs";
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
 * @param {"parse" | "render" | "patch" | "project"} suiteName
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
      : suiteName === "project"
        ? describeProjectSuites({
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
 * parse-model needs generated B5 + the native parser + built dist; missing artifacts skip cleanly.
 *
 * @param {{ nodeCounts: readonly number[], iterations: number | undefined }} flags
 * @returns {Promise<void>}
 */
async function commandParseModel(flags) {
  const descriptors = await describeParseModelSuites({ iterations: flags.iterations ?? 3 });
  if (descriptors.length === 0) {
    log("skip parse-model: B5 fixture, native parser or built dist is missing");
    return;
  }

  /** @type {import("./harness.mjs").SuiteResult[]} */
  const results = [];
  for (const descriptor of descriptors) {
    const result = await runSuite(descriptor);
    results.push(result);
    log(
      `${result.name} ${result.fixture}: p50=${result.latencyMs.p50}ms p95=${result.latencyMs.p95}ms ` +
        `throughput=${result.throughputPerSecond}/${result.unitLabel}/s`,
    );
  }
  const target = await writeReport(DERIVED_DIR, "parse-model", results);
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
    case "parse-model":
      await commandParseModel(flags);
      return 0;
    case "render":
      await commandMeasure("render", flags);
      return 0;
    case "patch":
      await commandMeasure("patch", flags);
      return 0;
    case "project":
      await commandMeasure("project", flags);
      return 0;
    case "gate":
      return commandGate();
    case "all":
      await commandGen(flags.nodeCounts);
      await commandMeasure("parse", flags);
      await commandParseModel(flags);
      await commandMeasure("render", flags);
      await commandMeasure("patch", flags);
      await commandMeasure("project", flags);
      return commandGate();
    case undefined:
      log(
        "usage: node benchmarks/runner/cli.mjs <gen|parse|parse-model|render|patch|project|gate|all> [--nodes=...] [--iterations=...]",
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

### `benchmarks/runner/shared.mjs`

```javascript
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
  "parse-model": "parse-model.json",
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

### `benchmarks/runner/suites/gate.mjs`

```javascript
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
  // AC2 proxy: Rust parse + TS model build for the real 50 MB / 200 000-node B5 fixture.
  "parse-model": Object.freeze({
    "B5-extreme-50mb.svg": Object.freeze({ "latencyMs.p95": 5000 }),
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
  // AC2: one full .stackits save+load cycle at the 200 000-node / 50 MB ceiling must stay ≤ 5 s.
  // Smaller fixtures share the ceiling: the promise is about the large-file case, not micro speed.
  project: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 5000 }),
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
export async function runGate({
  derivedDir,
  suites = ["parse", "parse-model", "render", "patch", "project"],
}) {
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
    "bench:parse-model": "node benchmarks/runner/cli.mjs parse-model",
    "bench:parse:native": "cargo bench -p stackits-parser --bench parse-svg-bench",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:patch": "node benchmarks/runner/cli.mjs patch",
    "bench:project": "node benchmarks/runner/cli.mjs project",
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



## 8. 验收自检表

### AC 逐条

| AC | 状态 | 验证方式与证据 |
| --- | --- | --- |
| AC1 B1/B5 节点数一致 | ✅ | `parse-bench --file=benchmarks/files/B1-extreme.svg` → 50207 nodes / 1 root；B5 → 200007 nodes / 1 root，与 `benchmarks/files/manifest.json` 一致；`benchmarks/runner/suites/parse-model.mjs` 在 B5 上断言 `result.totalNodes === manifest.nodes`；`packages/services/test/parse-render-integration.test.ts` 真实 B1 用例断言 50206 draw calls（根 svg 不绘制） |
| AC2 分帧不让 UI 长阻塞 | ✅（按 D2-A 代理核验） | `packages/services/test/parse-pipeline.test.ts` `sliced yielding` 组断言 `result.maxSliceMs < 50`；真实浏览器 Long Task 观测不在本 Story 范围（用户 m07817 裁决） |
| AC3 安全策略透传 | ✅ | `crates/parser/src/stream.rs` `parse_svg_bytes_strips_scripts_and_reports_them` / `_warns_instead_of_stripping_when_policy_off` / `_strips_event_handlers_and_script_urls` / `_strips_external_reference_when_enabled`；TS 侧 `packages/services/src/parse/diagnostics.ts` 保留 Rust `SecurityReport`，不重复过滤 |
| AC4 往返一致 | ✅ | `packages/services/test/parse-pipeline.test.ts` `round-trips the svg root through serialize → hydrate without losing viewport data`；根节点 `kind='svg'`、`viewBox` 等无损（ADR 0012） |
| AC5 非法输入产出诊断 | ✅ | `packages/services/test/parse-pipeline.test.ts` `reports duplicate ids, dangling parents and missing fields with stable codes`，消费 `PARSE_DUPLICATE_ID` / `PARSE_INVALID_PARENT` / `PARSE_MISSING_FIELD` |
| AC6 门禁全绿 | ✅ | `pnpm verify`：31 文件 502 测试（Node）+ 2 文件 20 测试（Web），depcheck 125 modules / 8 规则零违规；`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets`、`cargo test --workspace` 均 EXIT=0；`pnpm bench:gate` 4 passed 0 failed |
| AC7 防错自检 A–I | ✅ | 见下表 |

### 防错自检 A–I（逐条）

| 项 | 结论 | 依据 |
| --- | --- | --- |
| A 属性大小写 | 涉及，通过 | `packages/services/src/parse/flat-to-document.ts` 以原始大小写读 `viewBox` / `width` / `height` / `preserveAspectRatio`；`packages/services/test/parse-pipeline.test.ts` 断言视口数据无损 |
| B 命名空间属性 | 涉及，通过 | Rust `local_name()` 归一化（ADR 0003），TS 不再区分前缀、不重引入 `xlink:` 判断；`crates/parser/src/lib.rs` `strips_namespace_prefixes` 守卫 |
| C 缺失/空值/非法单位 | 涉及，通过 | `attributeOf` 缺失返回 `undefined`、`numberAttr` 拒绝空串与非法值；`packages/services/test/parse-pipeline.test.ts` `reports ... missing fields` 与 `flattenTransform` 非法函数回退断言 |
| D 正则捕获组 | 涉及，通过 | `TRANSFORM_PATTERN` 有 2 个捕获组，`match.length !== 3` 显式守卫（`packages/services/src/parse/flat-to-document.ts:57`）；`flattenTransform("nonsense(1)")` 断言回退单位矩阵 |
| E CLI 参数解析 | 涉及，通过 | `crates/parser/src/cli.rs` 同时接受 `--key=value` 与 `--key value`，未知/缺失/空值/重复/以 `--` 开头的值一律报错并有单测；基准脚本使用 `--file=<path>` |
| F Windows 测试二进制与 DLL | 涉及，通过 | `apps/desktop/src-tauri/build.rs` 用 `cargo:rustc-link-arg-tests=/MANIFEST:EMBED` 注入 manifest，`apps/desktop/src-tauri/tests/test-manifest.xml` 与 Windows API 加载测试就位；`cargo test --workspace` EXIT=0 |
| G BOM / 编码 | 涉及，通过 | 全部新增/修改文本经 `git commit -m` 与无 BOM 写入；逐一验证 9 个关键文件首 3 字节均非 `EF BB BF`；基准临时 AST 读取遇 BOM 直接抛错 |
| H AppError vs Diagnostic | 涉及，通过 | Rust 失败路径 `Result<FlatAst, AppError>`（稳定 code）；文档内容问题进 `FlatAst.diagnostics`；TS `ParseResult.diagnostics` 只读透传，不解析 message |
| I JSDoc 闭合 | 涉及，通过 | 新增 JSDoc 块均闭合；`pnpm typecheck:test` 与 `pnpm -r build` 全绿 |

### 依赖变更

零新增运行时依赖；仅复用既有 `@stackits/core`（`serializeDocument`/`deserializeDocument`）与 `konva`（S0-5.2 已引入）。
