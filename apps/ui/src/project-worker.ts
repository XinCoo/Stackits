/**
 * Pure save-side encoder, shared by the Web Worker and by Node tests (S0-4.2).
 *
 * `JSON.stringify` of a 200k-node document is a long task: it must run in a Worker, never on the UI
 * thread (hard rule 8). Keeping the *logic* here and only the `self` plumbing in
 * `apps/ui/web/project.worker.ts` means the same bytes can be asserted in a normal Vitest test —
 * the browser adapter is a five-line shell, not a second implementation that can drift.
 *
 * The worker never sees a `DocumentModel` Proxy view: the main thread first calls
 * `serializeDocument` (ADR 0009 notes Proxy views are not transferable), then transfers the plain
 * `PersistedDocument` into this function.
 */

import {
  buildFrameHeader,
  encodeDocument,
  encodeSaveFrame,
  type PersistedDocument,
} from "@stackits/core";
import type { AssetPayload, Manifest } from "@stackits/shared-types";

/** One request the worker understands. Discriminated so a future decode request can be added. */
export interface ProjectEncodeRequest {
  readonly kind: "encode";
  /** Absolute destination path from the save dialog. Must stay a string (non-ASCII Windows paths). */
  readonly path: string;
  /** Plain persisted document, already flattened by `serializeDocument` on the main thread. */
  readonly document: PersistedDocument;
  /** Container metadata; `assetCount` is recomputed here from `assets` (防错自检 D). */
  readonly manifest: Manifest;
  /** Binary assets to append after `document.json`. */
  readonly assets: readonly AssetPayload[];
  /** Raw SVG retained verbatim for non-destructive cleanup (rule 5). */
  readonly originalSvg?: Uint8Array;
}

/** Response of an encode request. `bytes` is the sole transferable; no JSON envelope is sent back. */
export interface ProjectEncodeResponse {
  readonly kind: "encoded";
  readonly bytes: Uint8Array;
}

/**
 * Encode a persisted document into the raw save payload.
 *
 * @param request - Encode request with document, manifest and assets.
 * @returns The framed bytes: `[u32 LE metaLen][UTF-8 JSON meta][document][assets][original.svg]`.
 * @throws Error when the request kind is unknown — never silently ignores a field (防错自检 E).
 */
export function handleProjectEncodeRequest(request: ProjectEncodeRequest): ProjectEncodeResponse {
  if (request.kind !== "encode") {
    throw new Error(`unknown project worker request kind: ${String(request.kind)}`);
  }

  const documentBytes = encodeDocument(request.document);
  const originalSvg = request.originalSvg;
  const header = buildFrameHeader(
    { ...request.manifest, assetCount: request.assets.length },
    documentBytes.byteLength,
    request.assets,
    originalSvg?.byteLength,
  );
  const bytes = encodeSaveFrame({
    path: request.path,
    header,
    document: documentBytes,
    assets: request.assets,
    ...(originalSvg === undefined ? {} : { originalSvg }),
  });
  return { kind: "encoded", bytes };
}

/** Minimal worker handle the shell has to provide; the Node test path uses the pure function. */
export interface ProjectWorkerHandle {
  encode(request: ProjectEncodeRequest): Promise<ProjectEncodeResponse>;
}

let workerFactory: (() => ProjectWorkerHandle) | null = null;

/** Bind the browser `Worker` factory. Called once from the web composition root (S0-4.2). */
export function setProjectWorkerFactory(factory: (() => ProjectWorkerHandle) | null): void {
  workerFactory = factory;
}

/**
 * Encode in a Worker when one is bound, otherwise inline.
 *
 * The inline branch is for Node tests and the plain-browser fallback only: the 200k-node save path
 * always binds a Worker in the desktop shell (hard rule 8).
 */
export async function encodeInWorker(
  request: ProjectEncodeRequest,
): Promise<ProjectEncodeResponse> {
  const factory = workerFactory;
  if (factory === null) return handleProjectEncodeRequest(request);
  return factory().encode(request);
}
