/**
 * Unit tests for the frontend half of the IPC substrate (S0-2.2).
 *
 * The transport is injected, so these tests are the cheapest possible end-to-end check of what the
 * frontend *sends*: a fake transport records the command name and argument object, and the assertions
 * pin both the wire shape and the error normalisation. What the host *does* with the request is
 * proven elsewhere — `crates/desktop/tests/ipc_probes.rs` pushes the same requests through Tauri's
 * real dispatcher, and the DebugPanel is the manual evidence for AC1–AC5.
 *
 * A note on the fake: it returns a typed answer per command rather than a generic echo, because
 * `invokeCommand` deliberately does not validate result payloads (see its docs). Shapes that matter
 * for correctness — `AppInfo` — are validated by `fetchAppInfo`, which is tested below with the
 * hostile variants a Rust-side rename would produce (防错自检 A).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { ERROR_CODES } from "@stackits/shared-types";
import {
  AppIpcError,
  echo,
  echoEncoded,
  getAppInfo,
  hasIpcTransport,
  invokeCommand,
  ipcClient,
  isAppErrorShape,
  isAppIpcError,
  logError,
  ping,
  resetIpcTransport,
  setIpcTransport,
  toAppIpcError,
  type IpcTransport,
} from "@stackits/services";

/** One recorded transport call. */
interface RecordedCall {
  readonly command: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/**
 * Install a fake transport that answers from a table and records every call.
 *
 * An answer is treated as a *failure* when it is an `Error` or when it is an object carrying a
 * `code` key — both are what Tauri actually rejects with (a command's serialised `Err` value, or the
 * runtime's own fault). Everything else resolves. That heuristic is unambiguous for this suite because
 * none of the four commands' success payloads has a `code` field, and it keeps each test's table
 * readable as "what the host would answer".
 *
 * @param answers - Command name to success payload, or to a value the transport should reject with.
 * @returns The list the transport appends each call to, in order.
 */
function installFakeTransport(answers: Readonly<Record<string, unknown>>): RecordedCall[] {
  const calls: RecordedCall[] = [];
  setIpcTransport((command, args) => {
    calls.push({ command, args });
    const answer = answers[command];
    const isFailure =
      answer instanceof Error ||
      (typeof answer === "object" && answer !== null && Object.hasOwn(answer, "code"));
    return isFailure ? Promise.reject(answer) : Promise.resolve(answer);
  });
  return calls;
}

beforeEach(() => {
  // Architecture rule 9 tolerates no order dependence; a leaked transport would make one test's fake
  // answer another test's call, so every case starts unbound.
  resetIpcTransport();
});

describe("invokeCommand — argument validation", () => {
  it("reports that no transport is bound before sending anything", async () => {
    expect(hasIpcTransport()).toBe(false);
    await expect(invokeCommand<string>("ping")).rejects.toMatchObject({
      code: ERROR_CODES.IPC_INVALID_ARG,
    });
  });

  it("refuses a blank command name", async () => {
    const calls = installFakeTransport({});
    for (const name of ["", "   "]) {
      await expect(invokeCommand(name)).rejects.toMatchObject({
        code: ERROR_CODES.IPC_INVALID_ARG,
      });
    }
    // The refusal is local: nothing reached the transport, which is what keeps a typo from looking
    // like a host failure in the log.
    expect(calls).toHaveLength(0);
  });

  it("refuses a camelCase command name, since Rust registers snake_case (防错自检 A)", async () => {
    const calls = installFakeTransport({});
    for (const name of ["getAppInfo", "get_app_info", "Ping", "ping-harder"]) {
      const outcome = invokeCommand(name);
      if (name === "get_app_info") {
        await expect(outcome).resolves.toBeUndefined();
      } else {
        await expect(outcome).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
      }
    }
    expect(calls.map((call) => call.command)).toEqual(["get_app_info"]);
  });
});

describe("invokeCommand — wire arguments", () => {
  it("passes the options through only when they were asked for", async () => {
    const calls = installFakeTransport({ ping: "pong", get_app_info: { name: "a", version: "1" } });

    await invokeCommand<string>("ping");
    await invokeCommand<unknown>("get_app_info");
    await invokeCommand<string>("ping", {}, { encoding: "json", transferMode: "inline" });

    // `exactOptionalPropertyTypes`: an absent knob must not become an explicit `undefined` key,
    // because Tauri would then see a key whose value is not JSON.
    expect(calls[0]?.args).toEqual({});
    expect(calls[1]?.args).toEqual({});
    expect(calls[2]?.args).toEqual({ encoding: "json", transferMode: "inline" });
    expect(Object.keys(calls[0]?.args ?? {})).not.toContain("encoding");
  });

  it("copies the caller's arguments instead of mutating them", async () => {
    const calls = installFakeTransport({ echo: { payload: null } });
    const args: Record<string, unknown> = { payload: null };
    await invokeCommand("echo", args, { encoding: "json" });

    expect(args).toEqual({ payload: null });
    expect(calls[0]?.args).toEqual({ payload: null, encoding: "json" });
  });

  it("rejects an encoding or transfer mode outside the contract", async () => {
    const calls = installFakeTransport({ echo: { payload: null } });
    // 防错自检 C: the value arriving from an untyped boundary is the case static types miss.
    for (const encoding of ["JSON", "", "json "]) {
      await expect(
        invokeCommand("echo", {}, { encoding: encoding as never }),
      ).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
    }
    for (const transferMode of ["CHUNKED", "", "chunk"]) {
      await expect(
        invokeCommand("echo", {}, { transferMode: transferMode as never }),
      ).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
    }
    expect(calls).toHaveLength(0);
  });
});

describe("error normalisation", () => {
  it("keeps the host's code and message", async () => {
    installFakeTransport({
      echo: { code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED, message: "no codec" },
    });

    const error = await echo(null).catch((thrown: unknown) => thrown);
    expect(isAppIpcError(error)).toBe(true);
    expect(error).toMatchObject({
      code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED,
      message: "no codec",
    });
  });

  it("reports a transport fault as IPC_INVALID_ARG rather than swallowing it", async () => {
    // A raw string is what `invoke` rejects with when the command is not registered; an `Error` is
    // what a dead webview produces. Neither speaks the `AppError` contract, so both must be
    // normalised rather than passed to the caller as an untyped rejection.
    setIpcTransport(() => Promise.reject("Command not found"));
    await expect(echo(null)).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });

    setIpcTransport(() => Promise.reject(new Error("webview gone")));
    await expect(echo(null)).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("does not accept a host error whose fields are not strings", async () => {
    installFakeTransport({ echo: { code: 500, message: "boom" } });
    const error = await echo(null).catch((thrown: unknown) => thrown);
    expect(isAppIpcError(error)).toBe(true);
    expect(error).toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("passes an AppIpcError through unchanged", () => {
    const original = new AppIpcError(ERROR_CODES.PARSE_USE_CYCLE, "stopped");
    expect(toAppIpcError(original)).toBe(original);
  });

  it("recognises the contract's AppError shape", () => {
    expect(isAppErrorShape({ code: "A", message: "m" })).toBe(true);
    expect(isAppErrorShape({ code: "A" })).toBe(false);
    expect(isAppErrorShape({ code: 1, message: "m" })).toBe(false);
    expect(isAppErrorShape(null)).toBe(false);
    expect(isAppErrorShape("A")).toBe(false);
  });
});

describe("client commands", () => {
  it("ping answers pong", async () => {
    const calls = installFakeTransport({ ping: "pong" });
    await expect(ping()).resolves.toBe("pong");
    expect(calls.map((call) => call.command)).toEqual(["ping"]);
  });

  it("ping fails loudly when the answer is not the literal", async () => {
    installFakeTransport({ ping: "" });
    await expect(ping()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("echo sends null unchanged (防错自检 C)", async () => {
    const calls = installFakeTransport({ echo: { payload: null } });
    await expect(echo(null)).resolves.toEqual({ payload: null });
    expect(calls[0]?.args).toEqual({ payload: null });
  });

  it("echoEncoded forwards both knobs verbatim so the host answers AC4 and AC5", async () => {
    installFakeTransport({
      echo_encoded: { code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED, message: "no codec" },
    });

    await expect(echoEncoded(1, { encoding: "msgpack" })).rejects.toMatchObject({
      code: ERROR_CODES.IPC_ENCODING_NOT_IMPLEMENTED,
    });

    resetIpcTransport();
    installFakeTransport({
      echo_encoded: { code: ERROR_CODES.IPC_TRANSFER_NOT_IMPLEMENTED, message: "no chunks" },
    });
    await expect(echoEncoded(1, { transferMode: "chunked" })).rejects.toMatchObject({
      code: ERROR_CODES.IPC_TRANSFER_NOT_IMPLEMENTED,
    });
  });

  it("getAppInfo returns the validated fields", async () => {
    installFakeTransport({ get_app_info: { name: "Stackits", version: "0.1.0" } });
    await expect(getAppInfo()).resolves.toEqual({ name: "Stackits", version: "0.1.0" });
  });

  it("getAppInfo rejects a snake_case host answer instead of yielding undefined (防错自检 A)", async () => {
    installFakeTransport({
      get_app_info: { name: "Stackits", version: "0.1.0", extra: true },
    });
    await expect(getAppInfo()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });

    resetIpcTransport();
    // A Rust-side rename of `version` to `app_version` is exactly this shape.
    installFakeTransport({ get_app_info: { name: "Stackits" } });
    await expect(getAppInfo()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });

    resetIpcTransport();
    installFakeTransport({ get_app_info: { name: "", version: "0.1.0" } });
    await expect(getAppInfo()).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
  });

  it("logError refuses a blank code locally", async () => {
    const calls = installFakeTransport({ log_error: null });
    await expect(logError("   ")).rejects.toMatchObject({ code: ERROR_CODES.IPC_INVALID_ARG });
    expect(calls).toHaveLength(0);
  });

  it("logError omits detail when it was not given", async () => {
    const calls = installFakeTransport({ log_error: null });
    await logError("UI_TEST");
    await logError("UI_TEST", { at: "test" });

    expect(calls[0]?.args).toEqual({ code: "UI_TEST" });
    expect(calls[1]?.args).toEqual({ code: "UI_TEST", detail: { at: "test" } });
  });

  it("exposes the same five functions on the client object", () => {
    expect(Object.keys(ipcClient).sort()).toEqual([
      "echo",
      "echoEncoded",
      "getAppInfo",
      "logError",
      "ping",
    ]);
    const transport: IpcTransport = vi.fn(() => Promise.resolve("pong"));
    setIpcTransport(transport);
    expect(hasIpcTransport()).toBe(true);
    resetIpcTransport();
    expect(hasIpcTransport()).toBe(false);
  });
});
