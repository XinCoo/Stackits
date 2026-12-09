/**
 * Cross-language IPC envelope contract (S0-1.3).
 *
 * `IpcRequest<T>` and `IpcResponse<T>` live here so both the Tauri command layer and the Rust host
 * can agree on the envelope before either knows the payload. The payload is deliberately generic:
 * each command supplies its own zod schema and Rust serde struct, and the encoding layer
 * (`./encoding.ts`) treats the payload as opaque validated bytes.
 *
 * `detail` in `AppError` is `unknown` on purpose. It is diagnostic data (a parser offset, a path,
 * a backend message) that must not be trusted or shaped until the receiving side narrows it.
 * This is the only place in the contracts where `unknown` appears; there are no `any`s.
 */

import { z } from "zod";

/** Wire encodings. Only `json` is implemented in this story. */
export const EncodingSchema = z.enum(["json", "msgpack", "bincode"]);

/** How a payload crosses the boundary: inline in one message, or in numbered chunks. */
export const TransferModeSchema = z.enum(["inline", "chunked"]);

/** Structured error returned by Rust to the UI. */
export const AppErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string(),
    detail: z.unknown().optional(),
  })
  .strict();

/**
 * Static host metadata returned by `getAppInfo`. Mirrors `AppInfo` in `stackits-contracts`.
 *
 * Both fields are already `camelCase`-safe, but the schema is `.strict()` anyway: a Rust-side
 * rename would otherwise be dropped silently by the deserialiser instead of failing (防错自检 A).
 */
export const AppInfoSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
  })
  .strict();

/** Argument of `echoEncoded`, mirroring `EchoArgs` in Rust. */
export const EchoRequestSchema = z
  .object({
    payload: z.unknown(),
  })
  .strict();

/** Result of `echo` and `echoEncoded`, mirroring `EchoResult` in Rust. */
export const EchoResultSchema = z
  .object({
    payload: z.unknown(),
  })
  .strict();

/** Envelope sent from TypeScript to Rust. */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- inferred Zod generics cannot be spelled under exactOptionalPropertyTypes without reaching into zod internals
export const IpcRequestSchema = <T extends z.ZodType>(payload: T) =>
  z
    .object({
      encoding: EncodingSchema,
      transferMode: TransferModeSchema.optional(),
      payload,
    })
    .strict();

/** Envelope returned from Rust to TypeScript. */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- inferred Zod generics cannot be spelled under exactOptionalPropertyTypes without reaching into zod internals
export const IpcResponseSchema = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data }).strict(),
    z.object({ ok: z.literal(false), error: AppErrorSchema }).strict(),
  ]);

export type Encoding = z.infer<typeof EncodingSchema>;
export type TransferMode = z.infer<typeof TransferModeSchema>;
export type AppError = z.infer<typeof AppErrorSchema>;
export type AppInfo = z.infer<typeof AppInfoSchema>;
export type EchoRequest = z.infer<typeof EchoRequestSchema>;
export type EchoResult = z.infer<typeof EchoResultSchema>;

export interface IpcRequest<T> {
  readonly encoding: Encoding;
  readonly transferMode?: TransferMode | undefined;
  readonly payload: T;
}

export type IpcResponse<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: AppError };
