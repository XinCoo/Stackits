/**
 * Core-facing History adapter (S1-1.2, D1-A/D2-A).
 *
 * The generic undo/redo engine stays in `@stackits/shared-types` (AGENTS.md: generic tools are
 * allowed there, and moving it would break existing consumers). Core re-exports it and adds a
 * single `push` alias for the draft API, keeping `execute`/`undo(): HistoryResult`/`canUndo()`
 * unchanged so the UI store and existing tests need no edits.
 *
 * @module core/history
 */
import { History as SharedHistory } from "@stackits/shared-types";
import type { Command, DocumentModel } from "@stackits/shared-types";

export { History as SharedHistory } from "@stackits/shared-types";
export type {
  CommandId,
  Command,
  HistoryRejection,
  HistoryResult,
  HistoryListener,
  HistoryOptions,
} from "@stackits/shared-types";

export class History<TDocument = DocumentModel> extends SharedHistory<TDocument> {
  /** Semantic alias for {@link SharedHistory.execute}, matching the S1-1.2 draft API. */
  public push(command: Command<TDocument>): TDocument {
    return this.execute(command);
  }
}
