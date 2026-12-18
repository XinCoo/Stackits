/**
 * The typed IPC transport (S0-2.2).
 *
 * This module is the *bottom* of the frontend's IPC stack:
 *
 * ```
 * DebugPanel.tsx / App.tsx
 *        │  client.ts      (ping, echo, getAppInfo, logError — named methods)
 *        ▼
 *    invoke.ts           (validate arguments, normalise errors, forward)
 *        │  IpcTransport  (injected: the shell binds @tauri-apps/api here)
 *        ▼
 *  Rust `ipc::commands`
 * ```
 *
 * ## Why the transport is injected instead of imported
 *
 * `@stackits/services` is the side-effect layer, and it must stay runnable outside a webview: the
 * policy and document factories in this package are tested in plain Node, and the architecture
 * rules put the host binding in the shell (`apps/ui`), not in a service. Importing
 * `@tauri-apps/api` here would (a) put a browser-only dependency on every consumer of
 * `@stackits/services`, (b) require the package to declare the DOM lib it otherwise does not need,
 * and (c) make this file untestable without stubbing a module. So this module owns *what* is sent
 * and *how failures are shaped*, and `apps/ui/src/tauri-bridge.ts` owns *which runtime* sends it.
 *
 * The cost is one mutable module-level slot. It is written exactly once, at shell import time, and
 * `resetIpcTransport()` exists so tests can install a fake without leaking between cases.
 *
 * ## What is sent, and what is not
 *
 * Tauri commands are called by *name* with a flat argument object, and Tauri itself splits success
 * from failure (a command returning `Err` rejects the JavaScript promise). There is therefore no
 * `IpcResponse` envelope on the wire in M0. The envelope in
 * `@stackits/shared-types/src/contracts/ipc.ts` is the contract for the chunked transport and for
 * the fixtures that pin the shapes on both sides — it is not a second, competing wire format.
 *
 * Encoding and transfer mode are *command arguments*, not envelope fields, because that is how the
 * Rust side declares them: a command that supports an alternate codec takes an `encoding`
 * parameter (see `ipc::commands::echo_encoded`). This module forwards them verbatim, which is why
 * AC4/AC5 are answered by the host's stable error codes rather than by a frontend-side guess.
 */

import {
  ERROR_CODES,
  type AppError,
  type AppInfo,
  type Encoding,
  type TransferMode,
} from "@stackits/shared-types";

/**
 * Every encoding the wire contract knows about, in the order they appear in the schema.
 *
 * Runtime validation needs a list, not just a type: the frontend receives untrusted values at the
 * panel boundary, and `Encoding` alone cannot reject `"JSON"` or `""` (防错自检 C).
 */
export const ENCODINGS: readonly Encoding[] = ["json", "msgpack", "bincode"];

/** Every transfer mode the wire contract knows about. */
export const TRANSFER_MODES: readonly TransferMode[] = ["inline", "chunked"];

/**
 * A structured failure raised by this transport layer.
 *
 * `code` is the branchable part (architecture rule 12): callers switch on it and never parse
 * `message` or `detail`. Three origins produce one of these, and they are deliberately not
 * distinguished by type — the host's code is the only thing the caller needs:
 *
 * * the host rejected with an `AppError` (a stable code already),
 * * the host rejected with something unrecognised (a transport fault; reported as
 *   `IPC_INVALID_ARG`),
 * * this layer refused the call before sending it (also `IPC_INVALID_ARG`).
 */
export class AppIpcError extends Error {
  /** Stable error code from `ERROR_CODES`, safe to branch on. */
  readonly code: string;

  /**
   * Diagnostic payload, or `undefined` when the failure had none.
   *
   * `unknown` rather than a concrete shape: it is host- or runtime-supplied data that the caller
   * must narrow before use. Reading it as a trusted object is the mistake this type prevents.
   */
  readonly detail: unknown;

  /**
   * @param code - Stable error code; `message` and `detail` are for humans.
   * @param message - Human-readable text. Never branch on it.
   * @param options - `detail` from the host, and the underlying cause when there is one.
   */
  constructor(
    code: string,
    message: string,
    options?: { readonly detail?: unknown; readonly cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AppIpcError";
    this.code = code;
    this.detail = options?.detail;
  }
}

/**
 * Narrow an unknown value to {@link AppIpcError}.
 *
 * @param value - Candidate value.
 * @returns True when `value` is an `AppIpcError` raised by this module.
 */
export function isAppIpcError(value: unknown): value is AppIpcError {
  return value instanceof AppIpcError;
}

/**
 * Normalise anything thrown across the boundary into an {@link AppIpcError}.
 *
 * Tauri rejects with the serialised `Err` value, so a correct host yields `{ code, message }`.
 * A missing command, a dead webview or a rejected promise from the fake transport in a test yields
 * a string or an `Error`; those are reported as `IPC_INVALID_ARG` rather than swallowed, because
 * "the call never reached the host" is exactly the class of bug a silent fallback would hide.
 *
 * @param error - Whatever was caught.
 * @returns A structured error whose `code` is always populated.
 */
export function toAppIpcError(error: unknown): AppIpcError {
  if (isAppIpcError(error)) return error;

  if (typeof error === "object" && error !== null) {
    const candidate = error as { code?: unknown; message?: unknown; detail?: unknown };
    // Both fields must be strings: a host that sends `{ code: 500 }` is not speaking the contract,
    // and coercing it would put a number where every consumer expects a `ErrorCode`.
    if (typeof candidate.code === "string" && typeof candidate.message === "string") {
      return new AppIpcError(candidate.code, candidate.message, {
        detail: candidate.detail,
        cause: error,
      });
    }
  }

  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "The host returned an unrecognised error";
  return new AppIpcError(ERROR_CODES.IPC_INVALID_ARG, message, { cause: error });
}

/**
 * The one thing this layer needs from its runtime.
 *
 * A function rather than an interface with a `send` method: there is exactly one operation, and a
 * bare function is what `@tauri-apps/api`'s `invoke` already is, so the shell's binding is
 * `setIpcTransport((command, args) => invoke(command, args))` with no adapter object.
 *
 * It resolves with the command's deserialised success value, or rejects with the host's `AppError`
 * value. It must not itself normalise errors — {@link toAppIpcError} does that once, here.
 */
export type IpcTransport = (
  command: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

/**
 * The byte-carrying half of the transport (S0-4.2).
 *
 * `.stackits` documents are tens of megabytes: passing them as a named argument would make
 * `@tauri-apps/api` JSON-encode the `Uint8Array` into a number array (many copies, one long task).
 * Tauri instead accepts the whole payload as raw bytes. The save metadata is *inside* those bytes
 * (`[u32 LE metaLen][UTF-8 JSON meta][body]`) because HTTP headers are Latin-1 and cannot carry a
 * non-ASCII Windows path; see `SaveFrameMetaSchema` in `@stackits/shared-types`. The `headers`
 * argument is kept for forward compatibility and is empty on the M0 document path. This function
 * is the *only* path those bytes take; unlike {@link IpcTransport} it resolves to an `ArrayBuffer`,
 * which the host produces with `tauri::ipc::Response::new(Vec<u8>)`.
 */
export type RawIpcTransport = (
  command: string,
  body: Uint8Array,
  headers: Readonly<Record<string, string>>,
) => Promise<ArrayBuffer>;

/** The installed transport, or `null` before the shell binds one. */
let transport: IpcTransport | null = null;

/** The installed byte transport, or `null` before the shell binds one. */
let rawTransport: RawIpcTransport | null = null;

/**
 * Bind the runtime that carries commands. Called once by the shell.
 *
 * @param next - Transport to install; pass `null` to unbind.
 */
export function setIpcTransport(next: IpcTransport | null): void {
  transport = next;
}

/**
 * Bind the runtime that carries raw byte payloads. Called once by the shell.
 *
 * @param next - Byte transport to install; pass `null` to unbind.
 */
export function setRawIpcTransport(next: RawIpcTransport | null): void {
  rawTransport = next;
}

/** Drop the installed transport, so the next call reports that none is bound. */
export function resetIpcTransport(): void {
  transport = null;
  rawTransport = null;
}

/**
 * Report whether a transport is bound.
 *
 * The shell binds one at import time, so this is mainly a test and diagnostics aid: a `false` here
 * means every command below will fail with `IPC_INVALID_ARG` without reaching the host.
 *
 * @returns True when {@link setIpcTransport} has been called with a function.
 */
export function hasIpcTransport(): boolean {
  return transport !== null;
}

/** Report whether a byte transport is bound (mainly a test/diagnostics aid). */
export function hasRawIpcTransport(): boolean {
  return rawTransport !== null;
}

/** Options accepted by {@link invokeCommand}. */
export interface InvokeOptions {
  /** Wire encoding to request. Defaults to `json`, the only one the host implements in M0. */
  readonly encoding?: Encoding;
  /** Transfer mode to request. Defaults to `inline`, the only one the host implements in M0. */
  readonly transferMode?: TransferMode;
}

/**
 * The command-name shape the Rust host registers.
 *
 * Validated rather than assumed (防错自检 A): an `invoke("getAppInfo")` typo would otherwise fail at
 * runtime with the runtime's own wording, and the frontend's snake_case contract would quietly
 * diverge from the argv contract the Rust side declares.
 */
const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9_]*$/u;

/**
 * Reject an argument this layer can judge without the host.
 *
 * @param problem - What is wrong, appended to the message.
 * @returns The error to throw.
 */
function invalidArgument(problem: string): AppIpcError {
  return new AppIpcError(ERROR_CODES.IPC_INVALID_ARG, problem);
}

/**
 * Build the argument object actually handed to the transport.
 *
 * `encoding`/`transferMode` are included only when the caller asked for them, so a plain business
 * command keeps receiving exactly the arguments its Rust signature declares. Under
 * `exactOptionalPropertyTypes` this cannot be written as `{ ...args, encoding: undefined }` — an
 * explicit `undefined` is not the same thing as an absent key, and Tauri would reject the former.
 *
 * @param args - Caller arguments, copied so the caller's object is never mutated.
 * @param options - Validated encoding and transfer mode.
 * @returns The wire argument object.
 */
function buildWireArgs(
  args: Readonly<Record<string, unknown>> | undefined,
  options: InvokeOptions | undefined,
): Record<string, unknown> {
  const wire: Record<string, unknown> = { ...args };
  const encoding = options?.encoding;
  const transferMode = options?.transferMode;
  if (encoding !== undefined) wire["encoding"] = encoding;
  if (transferMode !== undefined) wire["transferMode"] = transferMode;
  return wire;
}

/**
 * Validate a command name.
 *
 * @param command - Candidate command name.
 * @returns The name, unmodified.
 * @throws AppIpcError with `IPC_INVALID_ARG` when the name is empty, blank, or not snake_case.
 */
function requireCommandName(command: string): string {
  if (command.trim().length === 0) {
    throw invalidArgument("The IPC command name must not be empty");
  }
  if (!COMMAND_NAME_PATTERN.test(command)) {
    throw invalidArgument(
      `The IPC command name '${command}' is not snake_case; Rust registers lowercase names with underscores`,
    );
  }
  return command;
}

/**
 * Validate an encoding.
 *
 * @param value - Candidate encoding.
 * @returns The encoding, narrowed.
 * @throws AppIpcError with `IPC_INVALID_ARG` for anything outside the contract's enum.
 */
function requireEncoding(value: string): Encoding {
  const match = ENCODINGS.find((candidate) => candidate === value);
  if (match === undefined) {
    throw invalidArgument(`The IPC encoding '${value}' is not one of ${ENCODINGS.join(", ")}`);
  }
  return match;
}

/**
 * Validate a transfer mode.
 *
 * @param value - Candidate transfer mode.
 * @returns The mode, narrowed.
 * @throws AppIpcError with `IPC_INVALID_ARG` for anything outside the contract's enum.
 */
function requireTransferMode(value: string): TransferMode {
  const match = TRANSFER_MODES.find((candidate) => candidate === value);
  if (match === undefined) {
    throw invalidArgument(
      `The IPC transfer mode '${value}' is not one of ${TRANSFER_MODES.join(", ")}`,
    );
  }
  return match;
}

/**
 * Validate the caller's options and narrow them to contract values.
 *
 * Static typing already constrains these, so the checks exist for the two callers types cannot
 * cover: a value that crossed an untyped boundary (a `data-` attribute, a JSON config), and the
 * tests that prove AC4/AC5 behave for garbage input too.
 *
 * @param options - Caller options, if any.
 * @returns Options with each present field narrowed to its contract literal type.
 * @throws AppIpcError with `IPC_INVALID_ARG` when a field is outside the contract.
 */
function normaliseOptions(options: InvokeOptions | undefined): InvokeOptions {
  const encoding = options?.encoding;
  const transferMode = options?.transferMode;
  return {
    ...(encoding === undefined ? {} : { encoding: requireEncoding(encoding) }),
    ...(transferMode === undefined ? {} : { transferMode: requireTransferMode(transferMode) }),
  };
}

/**
 * Call one host command and return its result, typed by the caller.
 *
 * The single entry point every frontend command goes through, so argument validation and error
 * normalisation exist in exactly one place. `T` is a promise-only assertion about the host's
 * signature — nothing here inspects the value, because the Rust command is the authority on it.
 * Where a shape matters for correctness (`getAppInfo`), the client validates it against the zod
 * schema instead of trusting `T`.
 *
 * @typeParam T - The command's success payload, as the caller expects it.
 * @param command - Snake_case command name registered by the host.
 * @param args - Command arguments, already in the Rust parameter names.
 * @param options - Requested encoding and transfer mode; both optional and forwarded verbatim.
 * @returns The host's success payload.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a bad argument or transport fault, or the host's own
 * stable code (`IPC_ENCODING_NOT_IMPLEMENTED`, `IPC_TRANSFER_NOT_IMPLEMENTED`, …).
 *
 * @example
 * ```ts
 * const text = await invokeCommand<string>("ping");
 * const info = await invokeCommand<AppInfo>("get_app_info");
 * ```
 */
export async function invokeCommand<T>(
  command: string,
  args?: Readonly<Record<string, unknown>>,
  options?: InvokeOptions,
): Promise<T> {
  // Validation first: a bad name must not consume the transport, and under a fake transport in a
  // test this is also what distinguishes "refused locally" from "host said no".
  requireCommandName(command);
  const normalised = normaliseOptions(options);
  const current = transport;
  if (current === null) {
    throw invalidArgument(
      "No IPC transport is bound; the host shell must call setIpcTransport() before invoking commands",
    );
  }

  try {
    const result = await current(command, buildWireArgs(args, normalised));
    return result as T;
  } catch (error) {
    throw toAppIpcError(error);
  }
}

/**
 * Send one raw byte payload to a host command and receive its `ArrayBuffer` reply.
 *
 * The counterpart of {@link invokeCommand} for the `.stackits` document path (S0-4.2). Argument
 * validation mirrors the JSON path so a typo fails here rather than inside the webview, and the
 * same {@link toAppIpcError} normalisation applies to rejections: rule 12 callers still branch on a
 * stable code, never on the host's message.
 *
 * @param command - Snake_case command name registered by the host.
 * @param body - The complete raw frame body; ownership stays with the caller.
 * @param headers - Reserved metadata headers; empty for the M0 document path.
 * @returns The host's raw reply as an `ArrayBuffer`.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a bad argument or an unbound transport, otherwise the
 * host's own stable code.
 */
export async function invokeRawCommand(
  command: string,
  body: Uint8Array,
  headers: Readonly<Record<string, string>>,
): Promise<ArrayBuffer> {
  requireCommandName(command);
  if (!(body instanceof Uint8Array)) {
    throw invalidArgument("A raw IPC call requires a Uint8Array body");
  }
  for (const [name, value] of Object.entries(headers)) {
    if (name.trim().length === 0 || typeof value !== "string") {
      throw invalidArgument(`Raw IPC header '${name}' must have a string value`);
    }
  }
  const current = rawTransport;
  if (current === null) {
    throw invalidArgument(
      "No raw IPC transport is bound; the host shell must call setRawIpcTransport() before sending files",
    );
  }
  try {
    return await current(command, body, headers);
  } catch (error) {
    throw toAppIpcError(error);
  }
}

/**
 * Shape guard for the host's `AppError`, kept next to the transport because this is the only
 * module that receives one untrusted.
 *
 * @param value - Candidate value.
 * @returns True when `value` has the contract's `{ code, message }` minimum.
 */
export function isAppErrorShape(value: unknown): value is AppError {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return typeof candidate.code === "string" && typeof candidate.message === "string";
}

/**
 * Read a host `AppInfo`, validating both fields against the contract.
 *
 * Split out of `client.ts` so the schema check and the invoke sit together: `AppInfo` is the one
 * M0 payload whose shape the frontend consumes field by field, so a Rust-side rename that broke
 * camelCase would otherwise surface as `undefined` in Help > About (防错自检 A).
 *
 * @returns The validated host metadata.
 * @throws AppIpcError with `IPC_INVALID_ARG` when the host's answer does not match the contract.
 */
export async function fetchAppInfo(): Promise<AppInfo> {
  const raw = await invokeCommand<unknown>("get_app_info");
  if (typeof raw !== "object" || raw === null) {
    throw invalidArgument("The host's app info is not an object");
  }
  const candidate = raw as { name?: unknown; version?: unknown; [key: string]: unknown };
  const keys = Object.keys(candidate);
  const unexpected = keys.filter((key) => key !== "name" && key !== "version");
  if (unexpected.length > 0) {
    throw invalidArgument(`The host's app info carries unexpected keys: ${unexpected.join(", ")}`);
  }
  if (typeof candidate.name !== "string" || candidate.name.length === 0) {
    throw invalidArgument("The host's app info is missing a non-empty 'name'");
  }
  if (typeof candidate.version !== "string" || candidate.version.length === 0) {
    throw invalidArgument("The host's app info is missing a non-empty 'version'");
  }
  return { name: candidate.name, version: candidate.version };
}
