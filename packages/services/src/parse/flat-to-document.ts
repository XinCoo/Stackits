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
