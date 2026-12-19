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
