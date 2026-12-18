/**
 * `.stackits` document serialisation and raw-frame helpers (S0-4.2, ADR 0008/0010).
 *
 * Two representations of the same document exist, deliberately:
 *
 * - `DocumentModel.nodes` is a runtime id-keyed table (optionally backed by the S0-4.1b buckets).
 * - `PersistedDocument.nodes` is a flat ARRAY (ADR 0008 Decision 4). Array order carries no meaning;
 *   paint order lives only in `Layer.childIds` / `GroupNode.childIds`.
 *
 * Keeping the persisted shape free of bucket layout means a future runtime change needs no schema
 * migration. `deserializeDocument` deliberately returns a plain-record-backed model (no `NODE_TABLE`
 * capability) — rule 1 says the model is the truth, the table is only an implementation detail.
 *
 * The byte-frame helpers below are pure and shared by the Worker (save) and the bridge (load) so
 * that both directions slice the same layout. Large byte payloads are transferred as `ArrayBuffer`
 * ownership, never JSON-encoded: see `packages/shared-types/src/contracts/project.ts` for the wire
 * contract and `docs/adr/0010-stackits-container.md` for the rationale.
 */

import type {
  AssetPayload,
  ByteRange,
  DocumentModel,
  Manifest,
  NodeId,
  ProjectFrameHeader,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, ProjectFrameHeaderSchema } from "@stackits/shared-types";

import { hydrateNodeTable, flattenNodeTable } from "./node-table.js";

/** Process-level error for a document that cannot be interpreted. Never used for content warnings. */
export class ProjectDocumentError extends Error {
  public constructor(
    public readonly code: "PROJECT_VERSION_UNSUPPORTED" | "PROJECT_CORRUPT",
    message: string,
  ) {
    super(message);
    this.name = "ProjectDocumentError";
  }
}

/** `document.json` payload: the on-disk shape of a document schema v2. */
export interface PersistedDocument extends Omit<DocumentModel, "nodes"> {
  nodes: SceneNode[];
}

/** Result of reading a document back: the model plus content-level diagnostics (rule H). */
export interface DeserializeResult {
  document: DocumentModel;
  /** Ids that were skipped (empty or duplicate); surfaced as warnings, not thrown. */
  skipped: string[];
}

/**
 * Convert the runtime model into its persisted shape.
 *
 * The returned object shares every node object with the input (no deep copy): cleanup undo relies
 * on structural sharing (rule 5), and a 200k-node deep copy would breach the UI budget. Only the
 * node CONTAINER is newly allocated.
 */
export function serializeDocument(document: DocumentModel): PersistedDocument {
  const flat = flattenNodeTable(document.nodes);
  return { ...document, nodes: Object.values(flat) };
}

/**
 * Rebuild a runtime model from `document.json`.
 *
 * A schema version this build cannot read is a hard failure with a stable code (rule 12); invalid
 * or duplicate node ids are content warnings and are dropped instead of aborting the load (rule H,
 * 防错自检 C).
 */
export function deserializeDocument(payload: PersistedDocument): DeserializeResult {
  if (payload.schemaVersion !== DOCUMENT_SCHEMA_VERSION) {
    throw new ProjectDocumentError(
      "PROJECT_VERSION_UNSUPPORTED",
      `document.json schemaVersion ${String(payload.schemaVersion)} is not supported (expected ${String(DOCUMENT_SCHEMA_VERSION)})`,
    );
  }

  const record: Record<NodeId, SceneNode> = {};
  const skipped: string[] = [];
  for (const node of payload.nodes) {
    if (node === null || typeof node !== "object" || typeof node.id !== "string") {
      skipped.push("<invalid>");
      continue;
    }
    if (node.id.length === 0) {
      skipped.push("<empty>");
      continue;
    }
    if (record[node.id] !== undefined) {
      skipped.push(node.id);
      continue;
    }
    record[node.id] = node;
  }

  const table = hydrateNodeTable(record);
  return {
    document: { ...payload, nodes: table.view },
    skipped,
  };
}

/** Build the small JSON header that describes a raw frame body. */
export function buildFrameHeader(
  manifest: Manifest,
  documentByteLength: number,
  assets: readonly AssetPayload[],
  originalSvgByteLength?: number,
): ProjectFrameHeader {
  let offset = documentByteLength;
  const ranges: ByteRange[] = assets.map((asset) => {
    const range: ByteRange = {
      id: asset.id,
      mimeType: asset.mimeType,
      offset,
      length: asset.bytes.byteLength,
    };
    offset += asset.bytes.byteLength;
    return range;
  });
  const originalSvg: ByteRange | undefined =
    originalSvgByteLength === undefined
      ? undefined
      : { id: "original.svg", mimeType: "image/svg+xml", offset, length: originalSvgByteLength };

  return {
    manifest,
    documentByteLength,
    assets: ranges,
    ...(originalSvg === undefined ? {} : { originalSvg }),
  };
}

/**
 * Concatenate a save request into one raw body.
 *
 * Fast path: with no assets and no original SVG the document bytes are returned BY REFERENCE — no
 * allocation and no copy, which is what keeps the 50 MB benchmark honest. The header still travels
 * in the save-frame prefix ({@link encodeSaveFrame}), so nothing is lost by skipping the frame here.
 */
export function encodeFrameBytes(
  header: ProjectFrameHeader,
  document: Uint8Array,
  assets: readonly AssetPayload[],
  originalSvg?: Uint8Array,
): Uint8Array {
  if (header.documentByteLength !== document.byteLength) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      `frame header says ${String(header.documentByteLength)} document bytes, got ${String(document.byteLength)}`,
    );
  }
  if (header.assets.length !== assets.length) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      `frame header says ${String(header.assets.length)} assets, got ${String(assets.length)}`,
    );
  }
  for (let index = 0; index < assets.length; index += 1) {
    const range = header.assets[index];
    const asset = assets[index];
    if (range === undefined || asset === undefined) continue;
    if (range.id !== asset.id || range.length !== asset.bytes.byteLength) {
      throw new ProjectDocumentError(
        "PROJECT_CORRUPT",
        `asset range ${String(index)} disagrees with payload`,
      );
    }
  }

  if (assets.length === 0 && originalSvg === undefined) return document;

  const total =
    document.byteLength +
    assets.reduce((sum, asset) => sum + asset.bytes.byteLength, 0) +
    (originalSvg?.byteLength ?? 0);
  const body = new Uint8Array(total);
  let cursor = 0;
  body.set(document, cursor);
  cursor += document.byteLength;
  for (const asset of assets) {
    body.set(asset.bytes, cursor);
    cursor += asset.bytes.byteLength;
  }
  if (originalSvg !== undefined) body.set(originalSvg, cursor);
  return body;
}

/**
 * Slice a Rust-produced `[u32 LE header length][JSON header][body]` buffer.
 *
 * Every returned `Uint8Array` is a VIEW onto the original `ArrayBuffer` — no copies. This is the
 * load-side counterpart of the Worker's transfer: ownership moved once, then all slices are free.
 */
export function decodeFrameBuffer(buffer: ArrayBuffer): {
  header: ProjectFrameHeader;
  document: Uint8Array;
  assets: AssetPayload[];
  originalSvg?: Uint8Array;
} {
  if (buffer.byteLength < 4) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      "frame buffer shorter than its length prefix",
    );
  }
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  if (headerLength === 0 || 4 + headerLength > buffer.byteLength) {
    throw new ProjectDocumentError("PROJECT_CORRUPT", "frame header length is out of range");
  }
  const json = new TextDecoder("utf-8").decode(new Uint8Array(buffer, 4, headerLength));
  const header = ProjectFrameHeaderSchema.parse(JSON.parse(json));
  const bodyStart = 4 + headerLength;
  const bodyEnd = buffer.byteLength - bodyStart;
  if (header.documentByteLength > bodyEnd) {
    throw new ProjectDocumentError("PROJECT_CORRUPT", "documentByteLength exceeds frame body");
  }

  const document = new Uint8Array(buffer, bodyStart, header.documentByteLength);
  const assets: AssetPayload[] = header.assets.map((range) => {
    if (range.offset + range.length > bodyEnd) {
      throw new ProjectDocumentError(
        "PROJECT_CORRUPT",
        `asset range ${range.id} exceeds frame body`,
      );
    }
    return {
      id: range.id,
      mimeType: range.mimeType,
      bytes: new Uint8Array(buffer, bodyStart + range.offset, range.length),
    };
  });
  const originalSvgRange = header.originalSvg;
  if (
    originalSvgRange !== undefined &&
    originalSvgRange.offset + originalSvgRange.length > bodyEnd
  ) {
    throw new ProjectDocumentError("PROJECT_CORRUPT", "original.svg range exceeds frame body");
  }

  return {
    header,
    document,
    assets,
    ...(originalSvgRange === undefined
      ? {}
      : {
          originalSvg: new Uint8Array(
            buffer,
            bodyStart + originalSvgRange.offset,
            originalSvgRange.length,
          ),
        }),
  };
}

/**
 * Build the complete raw payload sent to `save_stackits_file`.
 *
 * Layout: `[u32 LE metaLen][UTF-8 JSON SaveFrameMeta][document][assets][original.svg]`. The four
 * byte prefix and JSON mirror `project_io::decode_save_meta` in the Rust host; both sides use the
 * same framing so neither has to parse the other's message text (rule 12).
 *
 * @param request - Path, frame header and body from the caller.
 * @returns One contiguous byte buffer ready for `invokeRawCommand`.
 */
export function encodeSaveFrame(request: {
  readonly path: string;
  readonly header: ProjectFrameHeader;
  readonly document: Uint8Array;
  readonly assets: readonly AssetPayload[];
  readonly originalSvg?: Uint8Array;
}): Uint8Array {
  const body = encodeFrameBytes(
    request.header,
    request.document,
    request.assets,
    request.originalSvg,
  );
  const meta = {
    path: request.path,
    header: request.header,
  };
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  if (metaBytes.byteLength > 0xffff_ffff) {
    throw new ProjectDocumentError(
      "PROJECT_CORRUPT",
      "save metadata exceeds the u32 length prefix",
    );
  }
  const prefix = new Uint8Array(4);
  new DataView(prefix.buffer).setUint32(0, metaBytes.byteLength, true);
  const out = new Uint8Array(prefix.byteLength + metaBytes.byteLength + body.byteLength);
  out.set(prefix, 0);
  out.set(metaBytes, prefix.byteLength);
  out.set(body, prefix.byteLength + metaBytes.byteLength);
  return out;
}

/** UTF-8 encode a persisted document. The caller owns the returned buffer and may transfer it. */
export function encodeDocument(document: PersistedDocument): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(document));
}

/** Decode a `document.json` byte slice (never parses a message — rule 12). */
export function decodeDocument(bytes: Uint8Array): PersistedDocument {
  return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as PersistedDocument;
}
