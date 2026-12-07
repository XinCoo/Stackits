/**
 * Document construction — the only place a `Document` is created from scratch.
 *
 * Keeping construction in one function means the schema version, default layer, and coordinate
 * conventions cannot drift between "new document", "import", and "duplicate".
 */

import type { Canvas, Document, Layer } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";
import { mintId } from "@stackits/core";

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
 * Create an empty document with one layer.
 *
 * @throws RangeError when a custom canvas is non-positive or not finite.
 */
export function createDocument(input: CreateDocumentInput): Document {
  const preset = input.preset ?? "single-column";
  const canvas = input.canvas ?? (preset === "custom" ? null : PAGE_PRESETS[preset]);

  if (canvas === null || canvas === undefined) {
    throw new RangeError("A custom page preset requires an explicit canvas");
  }
  assertPositive(canvas.width, "canvas.width");
  assertPositive(canvas.height, "canvas.height");

  const layer: Layer = {
    id: mintId("layer"),
    name: "Layer 1",
    visible: true,
    locked: false,
    transform: IDENTITY,
    children: [],
  };

  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: mintId("doc"),
    name: input.name,
    canvas,
    layers: [layer],
    // No reusable definitions or assets yet; both are required so every document states them
    // explicitly rather than relying on a reader's default.
    components: {},
    assets: {},
  };
}

function assertPositive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${field} must be a positive finite number, received ${String(value)}`);
  }
}
