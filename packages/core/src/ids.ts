/**
 * Stable identifier minting (architecture rule 9).
 *
 * IDs must survive save/load and must never be reused, so the generator is monotonic within a
 * session and carries a random component across sessions. The format is
 * `<prefix>_<base36 time><counter>_<random>` — sortable, collision-resistant without a
 * central authority, and safe in SVG `id` attributes and project-file keys.
 *
 * `crypto.randomUUID` is deliberately not used: it is unavailable in some worker contexts and
 * produces IDs that sort randomly, which hurts diff-stability of saved documents.
 */

import type { NodeId } from "@stackits/shared-types";

/** Prefixes used by different ID namespaces, kept disjoint so IDs are self-describing. */
export type IdPrefix = "doc" | "layer" | "node" | "asset";

let counter = 0;

/**
 * Mint a new identifier.
 *
 * @param prefix Namespace of the identifier, e.g. `"node"`.
 * @returns A stable, unique identifier branded as a {@link NodeId}.
 */
export function mintId(prefix: IdPrefix): NodeId {
  counter += 1;
  const time = Date.now().toString(36);
  const seq = counter.toString(36).padStart(4, "0");
  const random = randomSuffix(10);
  return `${prefix}_${time}${seq}_${random}` as NodeId;
}

/** Extract the namespace prefix of an ID, or `null` when it was not minted here. */
export function idPrefix(id: string): IdPrefix | null {
  const separator = id.indexOf("_");
  if (separator <= 0) return null;
  const prefix = id.slice(0, separator);
  return prefix === "doc" || prefix === "layer" || prefix === "node" || prefix === "asset"
    ? prefix
    : null;
}

/**
 * Reset the monotonic counter. Test-only: production code must never call this, because doing so
 * would make ID reuse possible within a live session.
 */
export function resetIdCounterForTests(): void {
  counter = 0;
}

function randomSuffix(length: number): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const index = Math.floor(Math.random() * alphabet.length);
    const char = alphabet[index] ?? "0";
    out += char;
  }
  return out;
}
