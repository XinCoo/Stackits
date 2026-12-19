/**
 * Public types of the FlatAst → DocumentModel parse pipeline (S0-6.2).
 *
 * The pipeline is deliberately fed by an injected async iterable: the host owns XML parsing and
 * hands over a validated `FlatAst`; TypeScript owns the lossless mapping into the document model.
 * Injecting the source keeps the whole mapping testable in plain Node and lets the shell decide
 * later whether the iterable is backed by an IPC promise, a Worker, or a benchmark fixture.
 */

import type {
  Diagnostic,
  DocumentModel,
  FlatAst,
  ParseOptions,
  ParseStats,
  SecurityReport,
} from "@stackits/shared-types";

/** One batch yielded by a host parser. A response also carries host-side timing. */
export type ParseBatch = FlatAst | { readonly ast: FlatAst; readonly stats: ParseStats };

/**
 * Supplies parse batches. The signal is forwarded from the pipeline so cancellation reaches the
 * host; a source that cannot honour it must simply ignore it.
 */
export type ParseBatchSource = (signal?: AbortSignal) => AsyncIterable<ParseBatch>;

/** Options for {@link ParsePipeline}. */
export interface ParsePipelineOptions {
  /**
   * Number of `FlatNode`s folded in before the pipeline yields to the event loop.
   *
   * 4096 is an empirical slice size for this Story, not the Rust `DEFAULT_BATCH_BUDGET` (which
   * counts source bytes for `ElementFrame`s). The two values are unrelated and must not be
   * presented as one budget in docs or UI.
   */
  readonly sliceSize?: number;
  /** Document name when no batch provides one. */
  readonly name?: string;
  /** Stable document id; generated from the source file name when absent. */
  readonly documentId?: string;
  /** Cancellation forwarded to the batch source and checked between slices. */
  readonly signal?: AbortSignal;
}

/** Progress emitted after every slice; mirrors `ParseProgressSchema` on the wire. */
export interface ParseProgress {
  readonly processedNodes: number;
  readonly totalNodes: number;
  readonly diagnosticCount: number;
  readonly done: boolean;
}

/** Everything the importer needs from one parse run. */
export interface ParseResult {
  readonly document: DocumentModel;
  readonly diagnostics: readonly Diagnostic[];
  readonly security: SecurityReport;
  /** Host timing, when the source supplied a `ParseSvgResponse`. */
  readonly stats: ParseStats | null;
  readonly totalNodes: number;
  /** Largest single slice's mapping time in milliseconds — the AC2 proxy metric. */
  readonly maxSliceMs: number;
}

/** Convenience input for the host-backed source. */
export interface HostParseRequest {
  readonly path: string;
  readonly options?: ParseOptions;
}
