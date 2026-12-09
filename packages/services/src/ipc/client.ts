/**
 * The four IPC commands the substrate ships, as named frontend methods (S0-2.2).
 *
 * This module is the *middle* of the stack: `invoke.ts` knows how to send anything, this file
 * knows the four things there are to send in M0. The separation is deliberate — every business
 * command added later slots in here as one more small function, and none of them can accidentally
 * bypass argument validation or error normalisation, because the only way to reach the host is
 * {@link invokeCommand}.
 *
 * ## Why these four commands exist
 *
 * They are a smoke test for the transport, not features:
 *
 * * `ping` — the cheapest possible round trip. If this fails, nothing works.
 * * `echo` — proves an arbitrary payload survives the boundary unchanged.
 * * `getAppInfo` — the only M0 command with a typed result the UI renders field by field, so it is
 *   where a camelCase drift would be caught.
 * * `logError` — the frontend's half of AC3: the webview cannot open the log file, so it relays the
 *   record to the host, which appends it with `source=ui`.
 *
 * ## The optional encoding and transfer mode
 *
 * AC4 and AC5 are "call it and see the stable code", so both parameters are exposed here rather
 * than hidden behind a separate debug entry point. Passing them to commands that do not declare
 * those arguments would be rejected by Tauri's argument deserialiser, so they are *only* forwarded
 * by {@link echoEncoded}, not by the other three — the difference between "a knob this command
 * has" and "a knob the transport has" is the command's Rust signature.
 */

import type { AppInfo, Encoding, EchoResult, TransferMode } from "@stackits/shared-types";

import { AppIpcError, fetchAppInfo, invokeCommand, type InvokeOptions } from "./invoke.js";
/** Answer of the `ping` command: always the literal `"pong"`. */
export type PingAnswer = "pong";

/**
 * Ask the host whether it is listening.
 *
 * @returns `"pong"`.
 * @throws AppIpcError when the transport is unbound or the host rejects.
 */
export async function ping(): Promise<PingAnswer> {
  const answer = await invokeCommand<string>("ping");
  // The host returns the literal; anything else means the command name resolved to a different
  // implementation, which is worth a loud failure rather than a truthy string.
  if (answer !== "pong") {
    throw new AppIpcError("IPC_INVALID_ARG", `ping answered '${answer}', expected 'pong'`);
  }
  return "pong";
}

/**
 * Send a payload and get it back unchanged.
 *
 * `payload` is typed `unknown` on purpose: the whole point is that shapes the frontend does not
 * model — `null`, `[]`, `{}`, deeply nested objects — cross intact (防错自检 C). This signature
 * does not narrow it, so it cannot be the reason a shape is lost.
 *
 * @param payload - Any JSON-serialisable value, including `null`.
 * @returns The same payload, as the host echoed it.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a transport fault, or the host's code.
 */
export async function echo(payload: unknown): Promise<EchoResult> {
  return invokeCommand<EchoResult>("echo", { payload });
}

/**
 * Echo a payload through a requested codec and transfer mode.
 *
 * This is the command behind AC4 and AC5. Both knobs are forwarded verbatim so the host decides
 * what is implemented; the frontend does not pre-judge, which is what makes the test meaningful —
 * a frontend that refused `msgpack` locally would prove nothing about the host's answer.
 *
 * @param payload - Any JSON-serialisable value.
 * @param options - Requested encoding and transfer mode; `json` + `inline` are the implemented pair.
 * @returns The echoed payload when both knobs are implemented.
 * @throws AppIpcError - `IPC_ENCODING_NOT_IMPLEMENTED` (AC4), `IPC_TRANSFER_NOT_IMPLEMENTED`
 * (AC5), or `IPC_INVALID_ARG` for a bad argument.
 */
export async function echoEncoded(payload: unknown, options?: InvokeOptions): Promise<EchoResult> {
  return invokeCommand<EchoResult>("echo_encoded", { payload }, options);
}

/**
 * Read the host's static metadata.
 *
 * The result is validated key by key against the contract in {@link fetchAppInfo}, so a Rust-side
 * rename cannot quietly produce `undefined` in Help > About (防错自检 A).
 *
 * @returns `{ name, version }`.
 * @throws AppIpcError with `IPC_INVALID_ARG` when the host's answer drifts from the contract.
 */
export async function getAppInfo(): Promise<AppInfo> {
  return fetchAppInfo();
}

/**
 * Relay one frontend error into the host's log file.
 *
 * The host appends it with `source=ui` and the supplied code, which is how AC3 sees both writers in
 * one file. `detail` is optional and, when present, is rendered as JSON by the host.
 *
 * The code is validated here as well as in Rust: a blank code is rejected locally so the DebugPanel
 * can show which side refused it, and the Rust command keeps its own check for callers that are not
 * this module.
 *
 * @param code - Stable error code (or any short tag) to record. Must not be blank.
 * @param detail - Optional diagnostic value; serialised into the record.
 * @throws AppIpcError - `IPC_INVALID_ARG` for a blank code or a transport fault,
 * `LOG_SINK_UNAVAILABLE` when the host could not open its log file at start-up.
 */
export async function logError(code: string, detail?: unknown): Promise<void> {
  if (code.trim().length === 0) {
    throw new AppIpcError("IPC_INVALID_ARG", "The log record needs a non-empty code");
  }
  // `detail` is omitted rather than sent as `undefined`: under `exactOptionalPropertyTypes` those
  // are different values, and Tauri would see a key whose value is not JSON.
  const args: Record<string, unknown> = { code };
  if (detail !== undefined) args["detail"] = detail;
  await invokeCommand<null>("log_error", args);
}

/** Re-exported so a caller can name the encoding it wants without importing two modules. */
export type { Encoding, TransferMode };

/** The client as one object, for callers that prefer a namespace over four imports. */
export const ipcClient = {
  ping,
  echo,
  echoEncoded,
  getAppInfo,
  logError,
} as const;
