/**
 * Document store (S0-3.1).
 *
 * Holds *the* document — one immutable value, replaced wholesale on every edit. Rule 1 says the
 * document model is the only truth; this store is the one place the shell keeps a reference to it, so
 * "the canvas shows something the document does not contain" is a bug with exactly one file to look
 * in.
 *
 * ## Why the undo stack is not in here
 *
 * Two pieces of state, two owners: the document is *data*, the history stack is *editing policy*
 * (`mergeKey` folding, the retention limit, the re-entrancy guard). Keeping the stack in a separate
 * store means a re-render of the document does not depend on the stack's shape, and — the practical
 * reason — S0-3.2 can extend the history store without touching the type every component subscribes
 * to. `createEditorStores` wires the two together once, so callers never have to remember to.
 *
 * ## `doc` starts as `null`
 *
 * `null` means "nothing open yet", which is different from "an open, empty document". The shell
 * renders the canvas placeholder for the first and the canvas host for the second, and collapsing the
 * two would make an empty window indistinguishable from a failed load.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import type { DocumentModel } from "@stackits/shared-types";

/** Everything the document store holds. */
export interface DocumentStoreState {
  /** The document, or `null` before anything is opened. */
  readonly doc: DocumentModel | null;
  /** Path the document was loaded from; `null` for a document that has never been saved. */
  readonly sourcePath: string | null;
  /** `true` when the document changed since the last successful save. */
  readonly dirty: boolean;
}

/** Actions on the document store. */
export interface DocumentStoreActions {
  /** Replace the document, clearing {@link DocumentStoreState.dirty}. Used when opening a file. */
  setDoc(doc: DocumentModel, sourcePath?: string | null): void;
  /**
   * Replace the document without touching `dirty` or `sourcePath`.
   *
   * This is the path an *edit* takes: the history store has already applied a command, and the
   * document it produced is not yet on disk.
   *
   * @param doc - The document after the edit.
   */
  applyEdit(doc: DocumentModel): void;
  /** Record a new source path (save-as), leaving `dirty` false. */
  setSourcePath(path: string | null): void;
  /** Drop the document; the shell returns to the empty placeholder. */
  clear(): void;
  /** Mark the document saved. */
  markClean(): void;
}

/** The store's full shape. */
export type DocumentStore = DocumentStoreState & DocumentStoreActions;

/**
 * Create an empty document store.
 *
 * @returns A store whose `doc` is `null` until {@link DocumentStoreActions.setDoc} is called.
 */
export function createDocumentStore(): StoreApi<DocumentStore> {
  return createStore<DocumentStore>()((set, get) => ({
    doc: null,
    sourcePath: null,
    dirty: false,

    setDoc: (doc: DocumentModel, sourcePath: string | null = null): void => {
      set({ doc, sourcePath, dirty: false });
    },

    applyEdit: (doc: DocumentModel): void => {
      set({ doc, dirty: true });
    },

    setSourcePath: (path: string | null): void => {
      set({ sourcePath: path });
    },

    clear: (): void => {
      set({ doc: null, sourcePath: null, dirty: false });
    },

    markClean: (): void => {
      // Returning early when already clean keeps `subscribe` subscribers from firing on a save that
      // changed nothing, which would otherwise repaint every panel after each no-op save.
      if (!get().dirty) return;
      set({ dirty: false });
    },
  }));
}
