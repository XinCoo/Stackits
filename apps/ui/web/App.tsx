/**
 * The placeholder editor shell (S0-2.1).
 *
 * This is a *host* story, not an editor story: the goal is to prove the window, the menu, the
 * dialogs, the recent list and the window geometry work end to end against a real Tauri runtime.
 * The React tree is therefore one screen with no state library — Zustand arrives with the real
 * three-pane layout in S0-3.1, and inventing a store here would only have to be thrown away.
 *
 * What it does do honestly:
 * * boots a real session through `bootEditor` so the renderer seam is exercised on every launch
 *   (the backend is `HeadlessBackend` until Konva lands in S0-5.2, which is exactly what the seam
 *   is for);
 * * shows the recent list the Rust host owns, and lets a click re-open an entry;
 * * prints the chosen path to the console, which is the AC2 evidence;
 * * reports every host error by `code`, never by parsing `message` (architecture rule 12).
 *
 * `no-console` is off for this file on purpose: S0-2.1's acceptance evidence for the dialog and
 * menu wiring is literally "the path shows up in the frontend console", so the calls are the test
 * harness, not stray debugging.
 */

/* eslint-disable no-console -- console output is the AC2 evidence for this story */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";

import { HeadlessBackend } from "@stackits/renderer";
import {
  bootEditor,
  fontPing,
  geomPing,
  getRecentFiles,
  isDesktopHost,
  onMenuEvent,
  pickOpenFile,
  pickSaveFile,
  pruneRecentFiles,
  pushRecentFile,
  toAppError,
  type EditorSession,
  type MenuEventPayload,
  type RecentFile,
} from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
/** Host element the renderer mounts into. */
const CANVAS_HOST_ID = "stackits-canvas";

/** One line of feedback for the user. */
interface StatusLine {
  readonly tone: "info" | "error";
  readonly text: string;
}

/** The placeholder shell. */
export function App(): ReactElement {
  const [recents, setRecents] = useState<readonly RecentFile[]>([]);
  const [status, setStatus] = useState<StatusLine>({
    tone: "info",
    text: isDesktopHost() ? "Ready" : "Running outside Tauri — host features are inert",
  });
  const [openedPath, setOpenedPath] = useState<string | null>(null);

  const session: EditorSession = useMemo(
    () =>
      bootEditor({
        hostId: CANVAS_HOST_ID,
        backend: new HeadlessBackend(),
        documentName: "Untitled",
        pagePreset: "single-column",
      }),
    [],
  );

  const refreshRecents = useCallback(async (): Promise<void> => {
    try {
      setRecents(await pruneRecentFiles());
    } catch (error) {
      const appError = toAppError(error);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  const openFile = useCallback(async (): Promise<void> => {
    try {
      const picked = await pickOpenFile();
      if (picked === null) {
        // A plain browser, or the user cancelled: both are non-events, not errors.
        return;
      }
      // AC2: the chosen path is visible in the frontend console.
      console.info("[stackits] open", picked.path, `(${picked.extension})`);
      setOpenedPath(picked.path);
      setStatus({ tone: "info", text: `Opened ${picked.path}` });
      setRecents(await getRecentFiles());
    } catch (error) {
      const appError = toAppError(error);
      console.error("[stackits] open failed", appError.code, appError.message);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  const openRecent = useCallback(async (path: string): Promise<void> => {
    try {
      const updated = await pushRecentFile(path);
      console.info("[stackits] open recent", path);
      setOpenedPath(path);
      setStatus({ tone: "info", text: `Opened ${path}` });
      setRecents(updated);
    } catch (error) {
      const appError = toAppError(error);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  const saveFile = useCallback(async (): Promise<void> => {
    try {
      const target = await pickSaveFile("Untitled.stackits");
      if (target === null) return;
      console.info("[stackits] save", target.path, target.overwrote ? "(overwrote)" : "(new)");
      setStatus({ tone: "info", text: `Would save to ${target.path}` });
    } catch (error) {
      const appError = toAppError(error);
      setStatus({ tone: "error", text: `${appError.code}: ${appError.message}` });
    }
  }, []);

  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents]);

  // S0-1.4 (AC3): call both crate probes once on mount and print the answers. This is the whole
  // point of the probes — they prove the two new Rust crates are reachable from the webview, and a
  // silent failure here is exactly what a console line makes visible. Inert in a plain browser.
  useEffect(() => {
    void (async (): Promise<void> => {
      try {
        const [geom, font] = await Promise.all([geomPing(), fontPing()]);
        if (geom !== null) console.info(`[stackits] geom ping: ${geom}`);
        if (font !== null) console.info(`[stackits] font ping: ${font}`);
      } catch (error) {
        const appError = toAppError(error);
        console.error("[stackits] crate probe failed", appError.code, appError.message);
      }
    })();
  }, []);

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;

    void (async (): Promise<void> => {
      const listener = await onMenuEvent((payload: MenuEventPayload) => {
        switch (payload.action) {
          case "open":
            void openFile();
            break;
          case "open-recent":
            if (payload.path !== undefined) void openRecent(payload.path);
            break;
          case "save":
          case "save-as":
            void saveFile();
            break;
          case "undo":
          case "redo":
          case "zoom-in":
          case "zoom-out":
          case "zoom-fit":
            setStatus({ tone: "info", text: `Menu: ${payload.action} (editor arrives in M1)` });
            break;
          case "about":
            setStatus({ tone: "info", text: "Stackits 0.1.0 — offline SVG editor for figures" });
            break;
        }
        console.info("[stackits] menu", payload.id);
      });
      if (cancelled) {
        listener();
        return;
      }
      unsubscribe = listener;
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [openFile, openRecent, saveFile]);

  return (
    <main className="shell">
      <header className="shell__bar">
        <span className="shell__title">Stackits</span>
        <button type="button" onClick={() => void openFile()}>
          Open
        </button>
        <button type="button" onClick={() => void saveFile()}>
          Save
        </button>
        <button type="button" onClick={() => void refreshRecents()}>
          Refresh recents
        </button>
      </header>

      <section className="shell__body">
        <div id={CANVAS_HOST_ID} className="shell__canvas" aria-label="Canvas host">
          <p className="shell__hint">
            Canvas host — {session.document.canvas.width}×{session.document.canvas.height} units
          </p>
        </div>

        <aside className="shell__side">
          <h2>Recent</h2>
          {recents.length === 0 ? (
            <p className="shell__muted">No recent files</p>
          ) : (
            <ul>
              {recents.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    onClick={() => void openRecent(entry.path)}
                    title={entry.path}
                  >
                    {entry.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {openedPath === null ? null : (
            <>
              <h2>Current</h2>
              <p className="shell__path">{openedPath}</p>
            </>
          )}
        </aside>
      </section>

      <DebugPanel />

      <footer className={`shell__status shell__status--${status.tone}`}>{status.text}</footer>
    </main>
  );
}
