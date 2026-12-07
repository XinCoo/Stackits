/**
 * Document node model — the ONLY source of truth (architecture rule 1).
 *
 * Nothing here may reference a rendering library. A project file stores these structures;
 * renderers read them. Serialisation of this model is versioned via {@link DOCUMENT_SCHEMA_VERSION},
 * never via a renderer's own snapshot format.
 */

import type { Mat2D } from "./mat2d.js";

/**
 * Branded node identifier.
 *
 * Rule 9: IDs are stable and unique, and must remain valid across save/load so that comments,
 * citations, and AI edits can reference them. The brand prevents raw strings from being passed
 * where a resolved ID is expected.
 */
export type NodeId = string & { readonly __brand: "StackitsNodeId" };

/** Every node kind currently representable in a document. */
export type NodeKind = "group" | "path" | "rect" | "ellipse" | "line" | "text" | "image";

/** Properties shared by every node, in every layer. */
export interface NodeBase {
  readonly id: NodeId;
  readonly kind: NodeKind;
  /** Author-visible name; falls back to `kind + short id` in the UI when absent. */
  name?: string;
  visible: boolean;
  locked: boolean;
  /** Resolved matrix against the document root — never a nested chain (rule 3). */
  transform: Mat2D;
  /** 0..1 */
  opacity: number;
}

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

/** Node kinds that can be nested inside a group. */
export type LeafNode = PathNode | RectNode | EllipseNode | LineNode | TextNode | ImageNode;

/** Any node. A group is a node whose children are nodes. */
export type Node = LeafNode | GroupNode;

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
  /** TeX source when the text is a formula; rendered by KaTeX, stored as source (never as HTML). */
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

export interface GroupNode extends NodeBase {
  readonly kind: "group";
  children: readonly Node[];
}

/** Narrow a node to a specific kind without an unchecked cast at every call site. */
export function isNodeOfKind<K extends NodeKind>(
  node: Node,
  kind: K,
): node is Extract<Node, { kind: K }> {
  return node.kind === kind;
}
