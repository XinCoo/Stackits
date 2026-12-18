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
