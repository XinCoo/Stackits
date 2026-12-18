/**
 * Command and history (architecture rule 5: every edit is undoable).
 *
 * A command is a *description* of an edit, not a snapshot: it can apply itself to a document and
 * revert that same edit later. This is what makes undo cheap on a 200k-node document — reverting a
 * move re-writes one node instead of restoring a 50 MB copy of the whole document.
 *
 * Commands are pure: `apply` and `revert` take a document and return a new one. Side effects
 * (persisting, logging, notifying the renderer) belong to the service layer that drives them.
 */

import type { DocumentModel, NodeId } from "./document.js";
import { readNodeTable } from "./document.js";
import type { Matrix } from "./matrix.js";

/** Stable identifier for a command instance, so history entries can be referenced and merged. */
export type CommandId = string;

/**
 * A reversible edit.
 *
 * `apply`/`revert` must be total: applying an already-applied command, or reverting one that was
 * never applied, must not corrupt the document. The history stack guarantees the order, but
 * replay and collaboration will not, so the implementations assert their own preconditions.
 *
 * @typeParam TDocument The edited document type. Defaults to {@link DocumentModel}; the generic
 * keeps the type usable for previews that edit a derived structure before the real document exists.
 */
export interface Command<TDocument = DocumentModel> {
  /** Identity of this command, stable across `apply`/`revert`. */
  readonly id: CommandId;
  /** Human-readable label for the undo menu ("Move 3 nodes", "Simplify path"). */
  readonly label: string;
  /**
   * Merge key. Two consecutive commands with the same key may be folded into one history entry —
   * dragging a slider should produce one undo step, not forty.
   */
  readonly mergeKey: string;
  /** Apply the edit. Must be deterministic and side-effect free. */
  apply(document: TDocument): TDocument;
  /** Undo the edit, restoring the document to its pre-`apply` value. */
  revert(document: TDocument): TDocument;
  /**
   * Fold `next` into this command when both share a merge key.
   *
   * Return `null` when the two cannot be merged (different targets, incompatible kinds); the
   * history then keeps both entries. Implementations must not mutate either command.
   */
  merge?(next: Command<TDocument>): Command<TDocument> | null;
}

/** Why an undo or redo did nothing. Used by the UI to explain a disabled control. */
export type HistoryRejection = "empty-undo" | "empty-redo" | "reentrant";

/** Outcome of an undo/redo request. */
export interface HistoryResult<TDocument> {
  readonly ok: boolean;
  readonly document: TDocument;
  /** Present only when `ok` is false. */
  readonly reason?: HistoryRejection;
  /** The command that was undone or redone, when `ok` is true. */
  readonly command?: Command<TDocument>;
}

/** Listener notified after every committed change. */
export type HistoryListener<TDocument> = (document: TDocument) => void;

/** Options for {@link History}. */
export interface HistoryOptions {
  /** Maximum number of undo entries retained; oldest entries are dropped first. Default `200`. */
  readonly limit?: number;
}

const DEFAULT_LIMIT = 200;

/**
 * An undo/redo stack driving one document.
 *
 * The stack holds commands, and the current document value is kept alongside them so `undo()` can
 * return the reverted document without the caller threading it manually. Listeners fire once per
 * committed change — including merges, so a merged slider drag produces exactly one notification.
 *
 * `execute` refuses re-entrant calls: a command that triggers another command would interleave the
 * stacks and leave `undo` pointing at the wrong document.
 */
export class History<TDocument = DocumentModel> {
  private readonly limit: number;
  private readonly listeners = new Set<HistoryListener<TDocument>>();
  private document: TDocument;
  private undoStack: Command<TDocument>[] = [];
  private redoStack: Command<TDocument>[] = [];
  private executing = false;

  public constructor(initial: TDocument, options: HistoryOptions = {}) {
    this.document = initial;
    this.limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  }

  /** The document as of the last committed change. */
  public get current(): TDocument {
    return this.document;
  }

  /** `true` when {@link undo} would do something. */
  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** `true` when {@link redo} would do something. */
  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Label of the edit {@link undo} would revert, or `null`. */
  public undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null;
  }

  /** Label of the edit {@link redo} would re-apply, or `null`. */
  public redoLabel(): string | null {
    return this.redoStack.at(-1)?.label ?? null;
  }

  /** Number of retained undo entries. */
  public get depth(): number {
    return this.undoStack.length;
  }

  /** Subscribe to committed changes. Returns an unsubscribe function. */
  public subscribe(listener: HistoryListener<TDocument>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Run a command and record it.
   *
   * @returns the document after the edit.
   * @throws Error when called re-entrantly from inside a command.
   */
  public execute(command: Command<TDocument>): TDocument {
    if (this.executing) {
      throw new Error(
        `History.execute is not re-entrant: command "${command.id}" ran while another command was still applying`,
      );
    }

    this.executing = true;
    let applied: TDocument;
    try {
      applied = command.apply(this.document);
    } finally {
      this.executing = false;
    }

    this.document = applied;
    this.pushUndo(command);
    // Any new edit invalidates the redo branch: keeping it would let `redo` replay an edit that
    // assumed a document state which no longer exists.
    this.redoStack = [];
    this.notify();
    return this.document;
  }

  /** Revert the most recent command. */
  public undo(): HistoryResult<TDocument> {
    const command = this.undoStack.pop();
    if (command === undefined) {
      return { ok: false, document: this.document, reason: "empty-undo" };
    }

    this.executing = true;
    try {
      this.document = command.revert(this.document);
    } finally {
      this.executing = false;
    }

    this.redoStack.push(command);
    this.notify();
    return { ok: true, document: this.document, command };
  }

  /** Re-apply the most recently undone command. */
  public redo(): HistoryResult<TDocument> {
    const command = this.redoStack.pop();
    if (command === undefined) {
      return { ok: false, document: this.document, reason: "empty-redo" };
    }

    this.executing = true;
    try {
      this.document = command.apply(this.document);
    } finally {
      this.executing = false;
    }

    this.pushUndo(command);
    this.notify();
    return { ok: true, document: this.document, command };
  }

  /**
   * Replace the document and discard both stacks.
   *
   * Used when a different file is opened: the old commands edit node ids that no longer exist, so
   * keeping them would make the first undo corrupt the new document.
   */
  public reset(document: TDocument): void {
    this.document = document;
    this.undoStack = [];
    this.redoStack = [];
    this.notify();
  }

  /**
   * Record a command, merging it into the previous entry when both share a merge key.
   *
   * Merging is what keeps a slider drag or a fifty-step nudge as ONE undo step. The limit is applied
   * after the push, so the stack never exceeds it even transiently.
   */
  private pushUndo(command: Command<TDocument>): void {
    const previous = this.undoStack.at(-1);
    if (previous?.merge !== undefined && previous.mergeKey === command.mergeKey) {
      const merged = previous.merge(command);
      if (merged !== null) {
        this.undoStack[this.undoStack.length - 1] = merged;
        return;
      }
    }

    this.undoStack.push(command);
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
  }

  /** Notify every subscriber with the current document. */
  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.document);
    }
  }
}

/**
 * A command that moves one node.
 *
 * Provided here as the reference implementation of {@link Command}: it shows the intended shape
 * (capture the old value, write the new one, swap on revert) so later commands do not invent their
 * own conventions. Node replacement is structural — the node object is replaced, never mutated, so
 * a reader that kept the old document sees a consistent value.
 */
export interface MoveNodeInput {
  /** Id of the node to move. */
  readonly nodeId: string;
  /** Transform the node had before the drag started. */
  readonly from: Matrix;
  /** Transform the node should have now. */
  readonly to: Matrix;
  /** Menu label; defaults to `"Move node"`. */
  readonly label?: string;
}

/**
 * A move command keeps both endpoints so consecutive moves of the same node can be merged.
 *
 * The extra fields are part of the public shape on purpose: merging reads the newest `to` from the
 * incoming command, and guessing it through a cast would hide a contract from the compiler.
 */
export interface MoveNodeCommand extends Command<DocumentModel> {
  readonly nodeId: string;
  readonly from: Matrix;
  readonly to: Matrix;
}

/**
 * Build a move command for one node.
 *
 * The transform is written as given; flattening is the caller's job (rule 3), because only the
 * caller knows the ancestor chain.
 */
export function createMoveNodeCommand(input: MoveNodeInput): MoveNodeCommand {
  const label = input.label ?? "Move node";

  // One node table entry is replaced; no ancestor is copied, and no sibling list is touched. When the
  // document was built by `@stackits/core`, its table copies one 512th of the keys (S0-4.1b, ADR
  // 0009); a document reconstructed from disk is a plain record and falls back to a full spread.
  // Substituting an unknown id is a no-op rather than an error: a command may outlive the node it
  // targets (redo after a delete that was undone in another order), and `commands` never invent
  // nodes.
  const replaceTransform = (document: DocumentModel, transform: Matrix): DocumentModel => {
    // `MoveNodeInput.nodeId` stays a plain string: it is a UI-facing input, and forcing callers to
    // brand every literal before calling would be noise. The table itself is keyed by `NodeId`, so the
    // single conversion lives here, at the boundary where a string becomes a lookup.
    const key = input.nodeId as NodeId;
    const previous = document.nodes[key];
    if (previous === undefined) return document;
    const table = readNodeTable(document.nodes);
    if (table !== null) {
      return { ...document, nodes: table.withNode(key, { ...previous, transform }).view };
    }
    return {
      ...document,
      nodes: { ...document.nodes, [key]: { ...previous, transform } },
    };
  };
  return {
    id: `move:${input.nodeId}`,
    label,
    mergeKey: `move:${input.nodeId}`,
    nodeId: input.nodeId,
    from: input.from,
    to: input.to,
    apply: (document) => replaceTransform(document, input.to),
    revert: (document) => replaceTransform(document, input.from),
    merge: (next) => {
      // A second move of the same node folds into this one: keep the original `from` and take the
      // newest `to`, so a drag of fifty steps is one undo. A different target cannot merge — the
      // `id` mismatch is what tells the two apart.
      if (!isMoveNodeCommand(next) || next.nodeId !== input.nodeId) return null;
      return createMoveNodeCommand({ ...input, to: next.to, label });
    },
  };
}

/**
 * Structural check so merging never trusts a cast.
 *
 * Exported because "a drag merges into one undo step" is part of what callers rely on, and a test
 * needs to read the merged endpoints without casting the result.
 */
export function isMoveNodeCommand(command: Command<DocumentModel>): command is MoveNodeCommand {
  return "nodeId" in command && "to" in command && "from" in command;
}
