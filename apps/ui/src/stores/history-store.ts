/**
 * History store (S0-3.1).
 *
 * Owns the undo/redo stack and the labels the toolbar buttons show. S0-3.2 fills in the editing
 * commands; this story's job is that the *store* exists with the right shape and that a rejected undo
 * is a normal answer rather than a throw.
 *
 * ## Why the stack is a `History` instance and not a plain array
 *
 * `@stackits/shared-types` already ships the real `History` (retention limit, `mergeKey` folding so a
 * drag is one undo, and a re-entrancy guard). It is contract code — the shape a command implements is
 * part of the document model's contract — so a stub array here would be a second, weaker
 * implementation that S0-3.2 has to delete. This store therefore *hosts* a `History` and derives the
 * observable snapshot from it (see {@link snapshotHistory}).
 *
 * ## Why the snapshot is copied into state
 *
 * `History` answers `canUndo()` / `undoLabel()` by method call, not by changing a value, so a Zustand
 * selector reading `history.canUndo()` would never see a change. The store copies those answers into
 * `snapshot` after every mutation. One consequence worth stating: the snapshot is derived state, and
 * the only writer is this file.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import type { Command, DocumentModel, History } from "@stackits/shared-types";
import { History as HistoryImpl } from "@stackits/shared-types";

/** Undo/redo availability and labels, derived from the history stack. */
export interface HistorySnapshot {
  /** `true` when {@link HistoryStoreActions.undo} would do something. */
  readonly canUndo: boolean;
  /** `true` when {@link HistoryStoreActions.redo} would do something. */
  readonly canRedo: boolean;
  /** Label of the edit undo would revert, or `null`. */
  readonly undoLabel: string | null;
  /** Label of the edit redo would re-apply, or `null`. */
  readonly redoLabel: string | null;
  /** Retained undo entries. */
  readonly depth: number;
}

/** Everything the history store holds. */
export interface HistoryStoreState {
  /** Derived availability; replaced after every mutation. */
  readonly snapshot: HistorySnapshot;
  /** `true` when a document is attached, i.e. when {@link HistoryStoreActions.execute} can succeed. */
  readonly ready: boolean;
}

/** Actions on the history store. */
export interface HistoryStoreActions {
  /**
   * Attach a document, discarding both stacks.
   *
   * Accepts `null` to detach (the shell closed the file); afterwards `execute` answers `false`
   * instead of throwing, because "nothing is open" is a state the UI can reach by pressing a key.
   *
   * @param doc - The document to track, or `null` to detach.
   */
  reset(doc: DocumentModel | null): void;
  /**
   * Apply a command and return the resulting document.
   *
   * @param command - The command to apply.
   * @returns The document after the edit, or `null` when no document is attached.
   */
  execute(command: Command<DocumentModel>): DocumentModel | null;
  /** @returns The document after the revert, or `null` when nothing was undone. */
  undo(): DocumentModel | null;
  /** @returns The document after the re-application, or `null` when nothing was redone. */
  redo(): DocumentModel | null;
}

/** The store's full shape. */
export type HistoryStore = HistoryStoreState & HistoryStoreActions;

/** Snapshot of a detached store. */
const DETACHED: HistorySnapshot = {
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
  depth: 0,
};

/**
 * Read a history object's derived state.
 *
 * @param history - The history to read.
 * @returns Its availability and labels.
 */
export function snapshotHistory(history: History<DocumentModel>): HistorySnapshot {
  return {
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
    undoLabel: history.undoLabel(),
    redoLabel: history.redoLabel(),
    depth: history.depth,
  };
}

/**
 * Create an empty history store.
 *
 * @returns A store with no document attached; `reset` attaches one.
 */
export function createHistoryStore(): StoreApi<HistoryStore> {
  // The `History` instance is a closure variable, not state: it is mutable bookkeeping, and putting a
  // mutable object in state would make every `subscribe` comparison depend on its identity, which
  // never changes. What changes — and what the UI needs — is the snapshot below.
  let history: History<DocumentModel> | null = null;

  return createStore<HistoryStore>()((set) => ({
    snapshot: DETACHED,
    ready: false,

    reset: (doc: DocumentModel | null): void => {
      if (doc === null) {
        history = null;
        set({ snapshot: DETACHED, ready: false });
        return;
      }
      // A new instance rather than `History.reset` on the old one: the old commands edit node ids
      // that no longer exist, and reusing the instance would keep those ids reachable through a redo
      // path for as long as a component holds the store.
      history = new HistoryImpl<DocumentModel>(doc);
      set({ snapshot: snapshotHistory(history), ready: true });
    },

    execute: (command: Command<DocumentModel>): DocumentModel | null => {
      if (history === null) return null;
      const next = history.execute(command);
      set({ snapshot: snapshotHistory(history) });
      return next;
    },

    undo: (): DocumentModel | null => {
      if (history === null) return null;
      const result = history.undo();
      // Refresh even on rejection: the object is the source of the labels, and assuming they did not
      // change is an assumption this store does not need to make.
      set({ snapshot: snapshotHistory(history) });
      return result.ok ? result.document : null;
    },

    redo: (): DocumentModel | null => {
      if (history === null) return null;
      const result = history.redo();
      set({ snapshot: snapshotHistory(history) });
      return result.ok ? result.document : null;
    },
  }));
}
