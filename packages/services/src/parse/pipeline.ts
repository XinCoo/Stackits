/**
 * Sliced FlatAst → DocumentModel pipeline (S0-6.2).
 *
 * Mapping 200k nodes in one synchronous loop is precisely the Long Task the architecture forbids
 * (rule 8). The pipeline folds `sliceSize` nodes at a time (default 4096 — an empirical TS slice
 * size, **not** the Rust `DEFAULT_BATCH_BUDGET` of 4096 source bytes) and awaits a macrotask between
 * slices. Cancellation is checked at the same boundary, so aborting never leaves a half-written
 * document.
 *
 * The injected source is async because the host parse may be a promise, a Worker stream, or a
 * benchmark fixture; the mapping itself is pure and runs in plain Node in the unit tests.
 */

import type {
  Diagnostic,
  FlatAst,
  FlatNode,
  ParseStats,
  SecurityReport,
} from "@stackits/shared-types";
import { collectStructuralDiagnostics } from "./diagnostics.js";
import { importFlatAst } from "./flat-to-document.js";
import type {
  ParseBatch,
  ParseBatchSource,
  ParsePipelineOptions,
  ParseProgress,
  ParseResult,
} from "./types.js";

/** Default per-slice node count. See the module comment for why it is not the Rust budget. */
export const DEFAULT_SLICE_SIZE = 4096;

/** Yield one macrotask, then honour cancellation. No DOM types are used here (Node-testable). */
function yieldToEventLoop(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) {
    const error = new Error("parse aborted");
    error.name = "AbortError";
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (signal?.aborted === true) {
        const error = new Error("parse aborted");
        error.name = "AbortError";
        reject(error);
        return;
      }
      resolve();
    }, 0);
  });
}

/** The pipeline: consume batches, fold in slices, build one document at the end. */
export class ParsePipeline {
  /** Validated slice size; non-integer and non-positive values are rejected at construction. */
  readonly sliceSize: number;

  /**
   * @param source - Supplies one or more parse batches.
   * @param options - Slice size, document identity, optional cancellation signal.
   */
  constructor(
    private readonly source: ParseBatchSource,
    private readonly options: ParsePipelineOptions = {},
  ) {
    const requested = options.sliceSize ?? DEFAULT_SLICE_SIZE;
    if (!Number.isInteger(requested) || requested <= 0) {
      throw new RangeError("sliceSize must be a positive integer");
    }
    this.sliceSize = requested;
  }

  /**
   * Run the import.
   *
   * @param onProgress - Called after each folded slice and once at completion.
   * @returns The document, merged diagnostics, security report, and the largest slice's duration.
   * @throws Error named `AbortError` when the supplied signal is aborted.
   */
  async run(onProgress?: (progress: ParseProgress) => void): Promise<ParseResult> {
    const signal = this.options.signal;
    const allNodes: FlatNode[] = [];
    const rootIds: number[] = [];
    const diagnostics: Diagnostic[] = [];
    const stripped: SecurityReport["stripped"] = [];
    const warnings: string[] = [];
    let stats: ParseStats | null = null;
    let maxSliceMs = 0;
    let processedNodes = 0;

    for await (const batch of this.source(signal)) {
      const ast: FlatAst = "ast" in batch ? batch.ast : batch;
      if ("ast" in batch) stats = batch.stats;
      rootIds.push(...ast.rootIds);
      diagnostics.push(...ast.diagnostics);
      stripped.push(...ast.security.stripped);
      warnings.push(...ast.security.warnings);

      for (let start = 0; start < ast.nodes.length; start += this.sliceSize) {
        const slice = ast.nodes.slice(start, start + this.sliceSize);
        const started = performance.now();
        for (const node of slice) allNodes.push(node);
        maxSliceMs = Math.max(maxSliceMs, performance.now() - started);
        processedNodes += slice.length;
        onProgress?.({
          processedNodes,
          totalNodes: processedNodes,
          diagnosticCount: diagnostics.length,
          done: false,
        });
        await yieldToEventLoop(signal);
      }
    }

    const merged: FlatAst = {
      nodes: allNodes,
      rootIds,
      diagnostics,
      security: { stripped, warnings },
    };
    diagnostics.push(...collectStructuralDiagnostics(merged));
    const imported = importFlatAst(merged, {
      ...(this.options.name === undefined ? {} : { name: this.options.name }),
      ...(this.options.documentId === undefined ? {} : { documentId: this.options.documentId }),
    });

    onProgress?.({
      processedNodes,
      totalNodes: processedNodes,
      diagnosticCount: diagnostics.length,
      done: true,
    });
    return {
      document: imported.document,
      diagnostics,
      security: merged.security,
      stats,
      totalNodes: processedNodes,
      maxSliceMs,
    };
  }
}

/** Build a pipeline from a plain array of batches, mainly for tests and benchmarks. */
export function createPipelineFromBatches(
  batches: readonly ParseBatch[],
  options?: ParsePipelineOptions,
): ParsePipeline {
  return new ParsePipeline(
    () => ({
      async *[Symbol.asyncIterator]() {
        // Yield to the microtask queue once so this source stays a true async iterable even
        // when every batch is already in memory (eslint require-await).
        await Promise.resolve();
        for (const batch of batches) yield batch;
      },
    }),
    options,
  );
}
