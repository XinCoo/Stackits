/**
 * The typed bridge between the React shell and the Rust host (S0-2.1).
 *
 * Three jobs, and nothing else:
 *
 * 1. **Detect the host.** `probeHost()` from `@stackits/desktop` already answers "is Tauri injecting
 *    its internals?", so the shell reuses that decision instead of inventing a second one. Opening
 *    the same bundle in a plain browser has to work (Vite dev without Tauri, and the future browser
 *    test harness), which means every call below has a non-host answer rather than an exception.
 * 2. **Name the commands and their result shapes.** These interfaces mirror the Rust structs in
 *    `apps/desktop/src-tauri/src/commands.rs` field for field. They are declared here rather than
 *    derived from the Rust source because a code generator is a bigger machine than one file of
 *    literal types; the contract test in `apps/desktop/test/bridge.test.ts` is what keeps them
 *    aligned, and `contract_probe` is the runtime cross-check.
 * 3. **Turn a rejected invoke into a typed error.** Business calls now go through
 *    `@stackits/services`'s `invokeCommand`, which normalises any rejection into an `AppIpcError`
 *    with a stable `code` (rule 12). The frontend branches on `code` and never parses `message`.
 *
 * ## Position in the IPC stack (S0-2.2)
 *
 * This module is the *business* half of the frontend's IPC surface; `packages/services/src/ipc/`
 * is the transport half:
 *
 * ```
 * App.tsx / DebugPanel.tsx
 *        │
 *        ├── @stackits/ui (this file)      business commands: dialogs, recents, menus, probes
 *        │        │
 *        │        └── invokeCommand()  ──┐
 *        │                              │
 *        └── @stackits/services/ipc ─────┤  substrate commands: ping, echo, getAppInfo, logError
 *                 │                     │
 *                 └── IpcTransport ─────┘
 *                          │  bound once, below, to @tauri-apps/api's invoke
 *                          ▼
 *              Rust: ipc::commands  /  crate::commands
 * ```
 *
 * The transport binding lives here rather than in `@stackits/services` because the services
 * package has to stay runnable in plain Node (see `ipc/invoke.ts`); the shell is the one module
 * that knows which runtime it is loaded into.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { probeHost } from "@stackits/desktop";
import { decodeFrameBuffer } from "@stackits/core";
import { encodeInWorker, type ProjectEncodeRequest } from "./project-worker.js";
import {
  getAppInfo as getAppInfoFromHost,
  invokeCommand,
  invokeRawCommand,
  setIpcTransport,
  setRawIpcTransport,
  toAppIpcError,
} from "@stackits/services";
import { PROJECT_IO_COMMANDS, type AppError, type AppInfo } from "@stackits/shared-types";

/**
 * Bind the real runtime to the transport layer (S0-2.2).
 *
 * The services package deliberately does not import `@tauri-apps/api` (see `ipc/invoke.ts`), so the
 * shell performs the one binding at import time. `invoke` is left unadapted: its signature already
 * matches `IpcTransport`.
 */
setIpcTransport((command, args) => invoke<unknown>(command, args));

/**
 * Bind the raw byte transport used by `.stackits` save (S0-4.2).
 *
 * `@tauri-apps/api`'s `invoke` accepts a `Uint8Array` as the *whole* argument object and hands it to
 * the host untouched; wrapping it in `{ bytes }` would JSON-encode 50 MB into a number array. No
 * HTTP headers are set: the save metadata travels inside the byte payload (see
 * `packages/shared-types/src/contracts/project.ts`), so a non-ASCII Windows path reaches Rust whole.
 */
setRawIpcTransport((command, body) => invoke<ArrayBuffer>(command, body));

/** Result of slicing a Rust-produced load frame. Reuses core's shape, never restated here. */
export type LoadedProjectFrame = ReturnType<typeof decodeFrameBuffer>;

/**
 * Serialise the current document and write it to the path from the save dialog (S0-4.2).
 *
 * The heavy `JSON.stringify` runs in a Worker (`encodeInWorker`); only one transferable byte buffer
 * crosses back to the main thread and then into Tauri. Nothing is JSON-encoded by the IPC layer.
 */
export async function saveProjectFile(request: ProjectEncodeRequest): Promise<void> {
  const response = await encodeInWorker(request);
  await invokeRawCommand(PROJECT_IO_COMMANDS.save, response.bytes, {});
}

/**
 * Read a `.stackits` file via the Rust host and slice it into zero-copy views (S0-4.2).
 *
 * The ZIP decode and CRC check run on Rust's blocking pool; the main thread only slices the returned
 * `ArrayBuffer`. Resolves `null` in a plain browser so the shell needs no host check.
 */
export async function loadProjectFile(path: string): Promise<LoadedProjectFrame | null> {
  if (!isDesktopHost()) return null;
  const buffer = await invokeCommand<ArrayBuffer>(PROJECT_IO_COMMANDS.load, { path });
  return decodeFrameBuffer(buffer);
}

/** Result of the "open" command. Mirrors `commands::PickedFile`. */
export interface PickedFile {
  /** Absolute path the user chose. */
  readonly path: string;
  /** Lower-cased extension, always `svg` or `stackits`. */
  readonly extension: string;
  /** True when the path was already the first recent entry. */
  readonly alreadyCurrent: boolean;
}

/** Result of the "save" command. Mirrors `commands::SaveTarget`. */
export interface SaveTarget {
  /** Absolute path including the `.stackits` extension. */
  readonly path: string;
  /** True when the target already existed. */
  readonly overwrote: boolean;
}

// `AppError` is the S0-1.3 contract type, imported rather than restated: a second declaration
// would be a second truth for the error shape, which rule 11 forbids.

/** One recent entry. Mirrors `commands::RecentFile` (camelCase at the IPC boundary). */
export interface RecentFile {
  /** Normalised absolute path. */
  readonly path: string;
  /** Human-readable name, usually the last path component. */
  readonly name: string;
}

/**
 * Static host information.
 *
 * Re-exported from the contract rather than declared again: `get_app_info` answers with the
 * `stackits_contracts::AppInfo` struct, whose only truth is the zod schema in
 * `@stackits/shared-types/src/contracts/ipc.ts` (rule 11). A local interface here would be a second
 * declaration of the same wire shape — and the one that drifts first.
 */
export type { AppInfo } from "@stackits/shared-types";

/** Menu action names, matching `events::MenuActionName` on the Rust side. */
export type MenuActionName =
  | "open"
  | "open-recent"
  | "save"
  | "save-as"
  | "undo"
  | "redo"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "about";

/** Payload of the `stackits://menu` event. Mirrors `events::MenuEventPayload`. */
export interface MenuEventPayload {
  readonly action: MenuActionName;
  readonly id: string;
  /** Present only for `open-recent`. */
  readonly path?: string;
}

/** Event name the Rust host emits for a menu click. */
export const MENU_EVENT = "stackits://menu";

/** True when the bundle is running inside the Tauri webview. */
export function isDesktopHost(): boolean {
  return probeHost().isDesktop;
}

/**
 * Narrow an unknown rejection to {@link AppError}.
 *
 * Tauri rejects with the serialised error value, so in practice this is always an object with a
 * `code`. The check exists because a transport failure (a command that does not exist, a webview
 * crash) rejects with a string instead, and pretending otherwise would hide that class of bug.
 *
 * Since S0-2.2 the normalisation itself lives in `@stackits/services` (`toAppIpcError`), which is
 * where every command call now routes. This wrapper keeps the narrower `AppError` result the rest
 * of the shell already consumes, so callers are not forced to know whether an error came from the
 * transport layer or from the host.
 */
export function toAppError(error: unknown): AppError {
  const normalised = toAppIpcError(error);
  return {
    code: normalised.code,
    message: normalised.message,
    ...(normalised.detail === undefined ? {} : { detail: normalised.detail }),
  };
}

/** Open the native file dialog. Resolves `null` in a plain browser. */
export async function pickOpenFile(): Promise<PickedFile | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<PickedFile>("pick_open_file");
}

/** Open the native save dialog. Resolves `null` in a plain browser. */
export async function pickSaveFile(suggestedName?: string): Promise<SaveTarget | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<SaveTarget>(
    "pick_save_file",
    suggestedName === undefined ? {} : { suggestedName },
  );
}

/** Read the recent-file list. Resolves `[]` in a plain browser. */
export async function listRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("list_recent_files");
}

/** Add a path to the recent list. Resolves `[]` in a plain browser. */
export async function pushRecentFile(path: string): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("push_recent_file", { path });
}

/** Drop entries whose files are gone. Resolves `[]` in a plain browser. */
export async function pruneRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("prune_recent_files");
}

/** Empty the recent list. No-op in a plain browser. */
export async function clearRecentFiles(): Promise<void> {
  if (!isDesktopHost()) return;
  await invokeCommand<null>("clear_recent_files");
}

/** Story-named open dialog. Resolves `null` in a plain browser or on cancel. */
export async function openSvgDialog(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string | null>("open_svg_dialog");
}

/** Story-named save dialog. Resolves `null` in a plain browser or on cancel. */
export async function saveStackitsDialog(suggestedName?: string): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string | null>("save_stackits_dialog", {
    suggestedName: suggestedName ?? null,
  });
}

/** Read recent files in the story's `Vec<RecentFile>` shape. */
export async function getRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("get_recent_files");
}

/** Add a path to the recent list; rejects with a stable `AppError` on failure. */
export async function addRecentFile(path: string): Promise<void> {
  if (!isDesktopHost()) return;
  await invokeCommand<null>("add_recent_file", { path });
}

/** Static host metadata for Help > About. */
export async function getAppInfo(): Promise<AppInfo | null> {
  if (!isDesktopHost()) return null;
  return getAppInfoFromHost();
}

/**
 * Subscribe to menu clicks.
 *
 * Resolves to an unsubscribe function even in a plain browser, so callers never branch on the host.
 */
export async function onMenuEvent(
  handler: (payload: MenuEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktopHost()) {
    return () => {
      // Nothing was subscribed; the returned shape stays stable for callers.
    };
  }
  return listen<MenuEventPayload>(MENU_EVENT, (event) => {
    handler(event.payload);
  });
}

/**
 * Call the `stackits-geom` reachability probe (S0-1.4).
 *
 * Resolves `null` in a plain browser, matching every other command here: the shell must not have to
 * ask whether a host exists before asking a question of it.
 */
export async function geomPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string>("geom_ping");
}

/** Call the `stackits-font` reachability probe (S0-1.4). Resolves `null` in a plain browser. */
export async function fontPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string>("font_ping");
}
