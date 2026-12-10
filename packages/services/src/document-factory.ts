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
