/**
 * Store composition (S0-3.1).
 *
 * `createEditorStores` is the single place the three stores are constructed and wired. Components
 * receive the bundle through a React context; nothing else may construct a store, which is what makes
 * "there is exactly one document" true by construction rather than by convention.
 *
 * ## The wiring contract
 *
 * Three stores, two directions of flow:
 *  - an **edit** goes `history.execute → docStore.applyEdit`;
 *  - an **undo/redo** goes the same way, with the document coming back from the history;
 *  - an **open** goes `history.reset` *then* `docStore.setDoc` — order matters, see below.
 *
 * Both directions live in {@link EditorStores} methods (`applyCommand`, `undo`, `redo`, `open`, `close`)
 * so a component cannot call `historyStore.execute` and forget to update the document. The individual
 * stores stay exported for read-only subscription — that is the point of splitting them — but only the
 * bundle's methods mutate.
 *
 * ## Why opening resets history *before* the document is published
 *
 * A subscriber to `docStore` re-renders the canvas as soon as `setDoc` lands. If `history.reset` ran
 * after, a keystroke in that window would execute a command against the *new* document on the *old*
 * stack, and the first undo afterwards would revert a node id from the previous file. Resetting first
 * closes the window: the store briefly reports "no history, old document", which no user can observe
 * because no render happens in between.
 */

import type { StoreApi } from "zustand/vanilla";

import type { Command, DocumentModel } from "@stackits/shared-types";

import { createAppStore } from "./app-store.js";
import type { AppStore, AppStoreHandle, CreateAppStoreOptions } from "./app-store.js";
import { createDocumentStore } from "./document-store.js";
import type { DocumentStore } from "./document-store.js";
import { createHistoryStore } from "./history-store.js";
import type { HistoryStore } from "./history-store.js";

/** The three stores plus the operations that span more than one of them. */
export interface EditorStores {
  /** Theme, pane widths, viewport, current path. */
  readonly app: StoreApi<AppStore>;
  /** The document (rule 1's single truth). */
  readonly doc: StoreApi<DocumentStore>;
  /** Undo/redo stack and its derived labels. */
  readonly history: StoreApi<HistoryStore>;
  /**
   * Open a document: attach it to the history, then publish it.
   *
   * @param document - The document to open.
   * @param sourcePath - Where it came from, or `null` for a new one.
   */
  open(document: DocumentModel, sourcePath?: string | null): void;
  /** Close the current document, returning the shell to its empty state. */
  close(): void;
  /**
   * Apply a command, updating both the history and the document.
   *
   * @param command - The command to apply.
   * @returns The document after the edit, or `null` when nothing is open.
   */
  applyCommand(command: Command<DocumentModel>): DocumentModel | null;
  /**
   * Undo the last edit.
   *
   * @returns The document after the revert, or `null` when there was nothing to undo.
   */
  undo(): DocumentModel | null;
  /**
   * Redo the last undone edit.
   *
   * @returns The document after the re-application, or `null` when there was nothing to redo.
   */
  redo(): DocumentModel | null;
  /** Detach persistence from the app store (used by the shell's unmount path). */
  dispose(): void;
}

/** Options for {@link createEditorStores}. */
export interface CreateEditorStoresOptions extends CreateAppStoreOptions {
  /** Document to open immediately, if the shell already has one (a file argument, a restore). */
  readonly initialDocument?: DocumentModel | null;
  /** Source path for {@link CreateEditorStoresOptions.initialDocument}. */
  readonly initialSourcePath?: string | null;
}

/**
 * Construct and wire the three stores.
 *
 * @param options - Storage and optional initial document.
 * @returns The bundle; `open` is already called when `initialDocument` is given.
 */
export function createEditorStores(options: CreateEditorStoresOptions = {}): EditorStores {
  const appHandle: AppStoreHandle = createAppStore(options);
  const doc = createDocumentStore();
  const history = createHistoryStore();

  const stores: EditorStores = {
    app: appHandle.store,
    doc,
    history,

    open: (document: DocumentModel, sourcePath: string | null = null): void => {
      // History first — see the module comment for the window this closes.
      history.getState().reset(document);
      doc.getState().setDoc(document, sourcePath);
    },

    close: (): void => {
      history.getState().reset(null);
      doc.getState().clear();
    },

    applyCommand: (command: Command<DocumentModel>): DocumentModel | null => {
      const next = history.getState().execute(command);
      if (next === null) return null;
      doc.getState().applyEdit(next);
      return next;
    },

    undo: (): DocumentModel | null => {
      const next = history.getState().undo();
      if (next === null) return null;
      // `applyEdit`, not `setDoc`: undo leaves the document dirty, because the saved bytes no longer
      // match — undoing back to the saved state is still an unsaved change unless the user redoes
      // exactly the saved content, and pretending otherwise loses edits on the next close.
      doc.getState().applyEdit(next);
      return next;
    },

    redo: (): DocumentModel | null => {
      const next = history.getState().redo();
      if (next === null) return null;
      doc.getState().applyEdit(next);
      return next;
    },

    dispose: (): void => {
      appHandle.dispose();
    },
  };

  if (options.initialDocument !== undefined && options.initialDocument !== null) {
    stores.open(options.initialDocument, options.initialSourcePath ?? null);
  }

  return stores;
}
