/**
 * Minimal IPC debug panel (S0-2.2).
 *
 * This is deliberately *not* a feature. The Story's acceptance criteria are "you can see the
 * substrate work, and see it fail with a stable code", so the panel is the cheapest UI that renders
 * both answers and both failures:
 *
 * * `ping` / `echo` / `getAppInfo` — the three commands that must round-trip (AC1);
 * * `logError` — the write that makes the log file contain a `source=ui` record (AC3);
 * * `echoEncoded` with `msgpack` and with `chunked` — the two knobs the host does not implement yet,
 *   which must answer with `IPC_ENCODING_NOT_IMPLEMENTED` (AC4) and `IPC_TRANSFER_NOT_IMPLEMENTED`
 *   (AC5) instead of crashing the webview.
 *
 * ## Why it calls `@stackits/services` rather than `@stackits/ui`
 *
 * `tauri-bridge.ts` is the *business* command layer: dialogs, recents, menus — calls a user triggers
 * through the UI. The four commands here are the substrate, and `packages/services/src/ipc/client.ts`
 * is already their named-method layer. Routing the panel through the bridge would add a second
 * wrapper per command with nothing to do but re-type the signature.
 *
 * The consequence to keep in mind: the bridge's `isDesktopHost()` guard is not applied here, so a
 * plain browser will show `IPC_INVALID_ARG` ("No IPC transport is bound") instead of a neutral
 * answer. That is the honest result — the panel exists to interrogate the host, and reporting "there
 * is no host" as a neutral `null` would hide exactly what it is for.
 *
 * ## Error rendering
 *
 * Every failure is shown as `code` first and `message` second (architecture rule 12): the code is
 * what a caller branches on and what the tests assert, and showing it first makes a drift in the code
 * visible at a glance. `detail` is rendered as JSON only when present, because `unknown` diagnostic
 * payloads must not be treated as if their shape were known.
 */

import { useCallback, useState } from "react";
import type { ReactElement } from "react";

import { echo, echoEncoded, getAppInfo, isAppIpcError, logError, ping } from "@stackits/services";

/** Result of one debug call, in the two shapes the panel can render. */
type CallOutcome =
  | { readonly ok: true; readonly label: string; readonly value: string }
  | {
      readonly ok: false;
      readonly label: string;
      readonly code: string;
      readonly message: string;
      readonly detail: string | null;
    };

/**
 * Render a success value.
 *
 * @param label - The command that produced it.
 * @param value - The host's answer.
 * @returns A success outcome with the value pretty-printed.
 */
function succeeded(label: string, value: unknown): CallOutcome {
  return { ok: true, label, value: JSON.stringify(value, null, 2) };
}

/**
 * Render a failure, preferring the stable code over the human message.
 *
 * A rejection that is not an `AppIpcError` still gets a code: `IPC_INVALID_ARG` is the transport
 * layer's own code for "this never reached the host", which is a real and useful distinction from
 * "the host said no".
 *
 * @param label - The command that failed.
 * @param error - Whatever was caught.
 * @returns A failure outcome.
 */
function failed(label: string, error: unknown): CallOutcome {
  if (isAppIpcError(error)) {
    return {
      ok: false,
      label,
      code: error.code,
      message: error.message,
      detail: error.detail === undefined ? null : JSON.stringify(error.detail, null, 2),
    };
  }
  return {
    ok: false,
    label,
    code: "IPC_INVALID_ARG",
    message: error instanceof Error ? error.message : String(error),
    detail: null,
  };
}

/** The IPC debug panel. */
export function DebugPanel(): ReactElement {
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * Run one command and render its outcome.
   *
   * `busy` guards against double-clicks stacking calls: the panel is the only place a developer can
   * see the order of requests, so serialising them keeps that log readable.
   *
   * @param label - Human label for the row.
   * @param call - The command invocation.
   */
  const run = useCallback(async (label: string, call: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      // The three success commands can answer `null` in a hypothetical non-host build, which is
      // still a success: only a rejection is a failure.
      const value = await call();
      setOutcome(succeeded(label, value));
    } catch (error) {
      setOutcome(failed(label, error));
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <section className="debug" aria-label="IPC debug panel">
      <header className="debug__bar">
        <h2 className="debug__title">IPC debug</h2>
        <button type="button" disabled={busy} onClick={() => void run("ping", ping)}>
          ping
        </button>
        <button
          type="button"
          disabled={busy}
          // 防错自检 C: `null` is the boundary case worth sending, not `{}`. A transport that
          // treated `null` as "no argument" would drop the payload and answer with the empty object
          // instead, which the echoed value makes visible.
          onClick={() => void run("echo(null)", () => echo(null))}
        >
          echo(null)
        </button>
        <button type="button" disabled={busy} onClick={() => void run("getAppInfo", getAppInfo)}>
          getAppInfo
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run("echoEncoded(msgpack)", () => echoEncoded(1, { encoding: "msgpack" }))
          }
          title="AC4: expects IPC_ENCODING_NOT_IMPLEMENTED"
        >
          msgpack
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run("echoEncoded(chunked)", () => echoEncoded(1, { transferMode: "chunked" }))
          }
          title="AC5: expects IPC_TRANSFER_NOT_IMPLEMENTED"
        >
          chunked
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run("logError", () => logError("UI_DEBUG_PROBE", { at: "panel" }))}
          title="AC3: writes a source=ui record into the host log"
        >
          logError
        </button>
      </header>

      {outcome === null ? (
        <p className="debug__muted">No call yet. Press a button to exercise the IPC substrate.</p>
      ) : outcome.ok ? (
        <div className="debug__result">
          <p className="debug__line">
            <strong>{outcome.label}</strong> succeeded
          </p>
          <pre className="debug__value">{outcome.value}</pre>
        </div>
      ) : (
        <div className="debug__result debug__result--error">
          {/* The code leads: it is what callers branch on and what the ACs name. */}
          <p className="debug__line">
            <strong>{outcome.label}</strong> failed with <code>{outcome.code}</code>
          </p>
          <p className="debug__message">{outcome.message}</p>
          {outcome.detail === null ? null : <pre className="debug__value">{outcome.detail}</pre>}
        </div>
      )}
    </section>
  );
}
