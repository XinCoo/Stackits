/**
 * `.stackits` container contract (S0-4.2).
 *
 * The 50 MB document never crosses IPC as a JSON string. A Web Worker builds the UTF-8 bytes of
 * `document.json`, transfers the `ArrayBuffer` to the main thread, and the main thread passes it
 * to Tauri as the WHOLE raw invoke payload (`invoke(cmd, new Uint8Array(buf))`). Passing `{ bytes }`
 * instead would make `@tauri-apps/api` JSON-encode it into a number array — many copies and a
 * guaranteed long task — so metadata travels inside the same byte payload as a
 * `[u32 LE metaLen][UTF-8 JSON meta][body]` prefix ({@link SaveFrameMetaSchema}). HTTP headers
 * cannot carry a non-ASCII Windows path, which is why they are deliberately not used here.
 *
 * Frame layout (both directions):
 *
 * ```
 * [ document.json bytes ][ asset bytes... ][ original.svg bytes ]
 * ```
 *
 * `ProjectFrameHeader.documentByteLength` and each `ByteRange` offset (relative to the start of
 * the frame body) are the only way to slice it. On the Rust → JS return path the same body is
 * prefixed with a 4-byte little-endian header length plus the JSON-encoded header (also on the
 * save path, where the header is wrapped in `SaveFrameMeta`), and returned as
 * `tauri::ipc::Response::new(Vec<u8>)` (resolves to an `ArrayBuffer` on the frontend).
 *
 * All four JSON-serializable shapes here have serde mirrors in `crates/contracts/src/lib.rs`;
 * `deny_unknown_fields` on both sides is what makes a camelCase drift fail instead of silently
 * defaulting (防错自检 A).
 */

import { z } from "zod";

/** `manifest.json` — container-level metadata, distinct from the document's `schemaVersion`. */
export const ManifestSchema = z
  .object({
    /** Container format version. Independent of `document.json.schemaVersion` (currently 2). */
    formatVersion: z.literal(1),
    /** Stable id of the contained document; must match `document.json.id`. */
    documentId: z.string().min(1),
    /** ISO-8601 creation timestamp. */
    createdAt: z.string().min(1),
    /** Semver of the writer, for diagnostics only — never used to branch (rule 12). */
    appVersion: z.string().min(1),
    /** Number of binary assets stored under `assets/`. */
    assetCount: z.number().int().nonnegative(),
  })
  .strict();

/** Wire type of {@link ManifestSchema}. */
export type Manifest = z.infer<typeof ManifestSchema>;

/** A byte range in a raw frame body. Offsets are relative to the start of that body. */
export const ByteRangeSchema = z
  .object({
    id: z.string().min(1),
    mimeType: z.string().min(1),
    offset: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
  })
  .strict();

/** Wire type of {@link ByteRangeSchema}. */
export type ByteRange = z.infer<typeof ByteRangeSchema>;

/**
 * How to slice a raw frame body. Wrapped in {@link SaveFrameMetaSchema} on save, and prepended
 * directly to the returned `ArrayBuffer` on load.
 */
export const ProjectFrameHeaderSchema = z
  .object({
    manifest: ManifestSchema,
    documentByteLength: z.number().int().nonnegative(),
    assets: z.array(ByteRangeSchema),
    /** Optional embedded original SVG (`original.svg`); absent when the document had none. */
    originalSvg: ByteRangeSchema.optional(),
  })
  .strict();

/** Wire type of {@link ProjectFrameHeaderSchema}. */
export type ProjectFrameHeader = z.infer<typeof ProjectFrameHeaderSchema>;

/** One binary asset carried in a save request before it is sliced into a frame body. */
export const AssetPayloadSchema = z
  .object({
    id: z.string().min(1),
    mimeType: z.string().min(1),
    bytes: z.instanceof(Uint8Array),
  })
  .strict();

/** Wire type of {@link AssetPayloadSchema}. */
export type AssetPayload = z.infer<typeof AssetPayloadSchema>;

/** TS-facing save request. Decomposed into a raw body + header before crossing IPC. */
export const SaveStackitsRequestSchema = z
  .object({
    path: z.string().min(1),
    header: ProjectFrameHeaderSchema,
    document: z.instanceof(Uint8Array),
    assets: z.array(AssetPayloadSchema),
    originalSvg: z.instanceof(Uint8Array).optional(),
  })
  .strict();

/** Wire type of {@link SaveStackitsRequestSchema}. */
export type SaveStackitsRequest = z.infer<typeof SaveStackitsRequestSchema>;

/** TS-facing load response. The worker decodes it from the returned `ArrayBuffer`. */
export const LoadStackitsResponseSchema = z
  .object({
    header: ProjectFrameHeaderSchema,
    document: z.instanceof(Uint8Array),
    assets: z.array(AssetPayloadSchema),
    originalSvg: z.instanceof(Uint8Array).optional(),
  })
  .strict();

/** Wire type of {@link LoadStackitsResponseSchema}. */
export type LoadStackitsResponse = z.infer<typeof LoadStackitsResponseSchema>;

/**
 * Metadata prefix of a raw save payload: `[u32 LE metaLen][UTF-8 JSON meta][body]`.
 *
 * Keeping the path here (rather than in an HTTP header) is what lets a Chinese Windows path reach
 * Rust unchanged — browser `Headers` are restricted to the ByteString character set.
 */
export const SaveFrameMetaSchema = z
  .object({
    path: z.string().min(1),
    header: ProjectFrameHeaderSchema,
  })
  .strict();

/** Wire type of {@link SaveFrameMetaSchema}. */
export type SaveFrameMeta = z.infer<typeof SaveFrameMetaSchema>;

/** IPC command names, validated by the transport as snake_case (防错自检 A). */
export const PROJECT_IO_COMMANDS = Object.freeze({
  save: "save_stackits_file",
  load: "load_stackits_file",
} as const);
