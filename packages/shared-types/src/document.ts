/**
 * Document / layer model.
 *
 * Persistence contract: the document is the project file. It is versioned by
 * {@link DOCUMENT_SCHEMA_VERSION} and migrated explicitly; it is never derived from a
 * renderer snapshot.
 */

import type { Mat2D } from "./mat2d.js";
import type { Node } from "./node.js";

/** Bumped on every incompatible change to the persisted shape. */
export const DOCUMENT_SCHEMA_VERSION = 1;

/** Page geometry, in user units (pt by default for print-oriented figures). */
export interface Canvas {
  width: number;
  height: number;
  /** Background paint; `null` means transparent. */
  background: string | null;
}

/**
 * A layer groups nodes for visibility/lock/z-order.
 *
 * Layers exist so that "hide the guide layer" and "lock the axes layer" are document facts,
 * not editor state — and so AI cleanup can operate on a bounded subtree.
 */
export interface Layer {
  readonly id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  /** Offset applied to every node in the layer, already flattened (rule 3). */
  transform: Mat2D;
  children: readonly Node[];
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

/** The whole project document. */
export interface Document {
  readonly schemaVersion: typeof DOCUMENT_SCHEMA_VERSION;
  readonly id: string;
  name: string;
  canvas: Canvas;
  layers: readonly Layer[];
  /** Imported assets, keyed by content hash (`assetId` on {@link import("./node.js").ImageNode}). */
  assets: Readonly<Record<string, AssetEntry>>;
  provenance?: ImportProvenance;
}

export interface AssetEntry {
  readonly id: string;
  readonly mimeType: string;
  readonly byteLength: number;
  /** UTF-8 / base64 payload reference; resolution is a service-layer concern. */
  readonly ref: string;
}
