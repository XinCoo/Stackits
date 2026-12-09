/**
 * Text for the top bar's file slot.
 *
 * The shell shows one string there and it has three possible sources, in a fixed order: the path the
 * document was loaded from (what the user recognises), the document's own name (a new file that has
 * never been saved), and the literal placeholder. Keeping the precedence in one function means the
 * top bar, the status bar and any future title binding cannot disagree about which one wins.
 *
 * The empty-name case is deliberate: `DocumentModel.name` is a plain string, and a document built by
 * an importer that forgot to set it would otherwise render an invisible title.
 */

import type { DocumentModel } from "@stackits/shared-types";

/**
 * Placeholder shown before any file is opened.
 *
 * A constant rather than a magic literal because the web test asserts on it, and an assertion that
 * hard-codes the string it also renders can pass while both are wrong.
 */
export const UNTITLED_LABEL = "Untitled";

/**
 * Text for the top bar's file slot.
 *
 * @param sourcePath - Path the document came from, if it has one.
 * @param doc - The open document, or `null` before anything is opened.
 * @returns The path, the document's name, or {@link UNTITLED_LABEL}.
 */
export function documentLabel(sourcePath: string | null, doc: DocumentModel | null): string {
  if (sourcePath !== null) return sourcePath;
  if (doc !== null && doc.name.length > 0) return doc.name;
  return UNTITLED_LABEL;
}
