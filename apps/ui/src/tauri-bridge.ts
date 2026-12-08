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
 * 3. **Turn a rejected invoke into a typed error.** Tauri rejects with whatever the command returned
 *    in `Err`, which for this crate is always the S0-1.3 `AppError` (rule 12). The frontend branches
 *    on `code` and never parses `message`.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { probeHost } from "@stackits/desktop";
import { ERROR_CODES, type AppError } from "@stackits/shared-types";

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

/** Static host information. Mirrors `commands::AppInfo`. */
export interface AppInfo {
  /** Product name. */
  readonly name: string;
  /** Semver from the app crate's Cargo.toml. */
  readonly version: string;
}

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
 */
export function toAppError(error: unknown): AppError {
  if (typeof error === "object" && error !== null && "code" in error && "message" in error) {
    const candidate = error as { code: unknown; message: unknown; detail?: unknown };
    if (typeof candidate.code === "string" && typeof candidate.message === "string") {
      return {
        code: candidate.code,
        message: candidate.message,
        ...(candidate.detail === undefined ? {} : { detail: candidate.detail }),
      };
    }
  }
  return {
    code: ERROR_CODES.IPC_INVALID_ARG,
    message: typeof error === "string" ? error : "The host returned an unrecognised error",
  };
}

/** Open the native file dialog. Resolves `null` in a plain browser. */
export async function pickOpenFile(): Promise<PickedFile | null> {
  if (!isDesktopHost()) return null;
  return invoke<PickedFile>("pick_open_file");
}

/** Open the native save dialog. Resolves `null` in a plain browser. */
export async function pickSaveFile(suggestedName?: string): Promise<SaveTarget | null> {
  if (!isDesktopHost()) return null;
  return invoke<SaveTarget>("pick_save_file", suggestedName === undefined ? {} : { suggestedName });
}

/** Read the recent-file list. Resolves `[]` in a plain browser. */
export async function listRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("list_recent_files");
}

/** Add a path to the recent list. Resolves `[]` in a plain browser. */
export async function pushRecentFile(path: string): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("push_recent_file", { path });
}

/** Drop entries whose files are gone. Resolves `[]` in a plain browser. */
export async function pruneRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("prune_recent_files");
}

/** Empty the recent list. No-op in a plain browser. */
export async function clearRecentFiles(): Promise<void> {
  if (!isDesktopHost()) return;
  await invoke<null>("clear_recent_files");
}

/** Story-named open dialog. Resolves `null` in a plain browser or on cancel. */
export async function openSvgDialog(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invoke<string | null>("open_svg_dialog");
}

/** Story-named save dialog. Resolves `null` in a plain browser or on cancel. */
export async function saveStackitsDialog(suggestedName?: string): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invoke<string | null>("save_stackits_dialog", {
    suggestedName: suggestedName ?? null,
  });
}

/** Read recent files in the story's `Vec<RecentFile>` shape. */
export async function getRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invoke<RecentFile[]>("get_recent_files");
}

/** Add a path to the recent list; rejects with a stable `AppError` on failure. */
export async function addRecentFile(path: string): Promise<void> {
  if (!isDesktopHost()) return;
  await invoke<null>("add_recent_file", { path });
}

/** Static host metadata for Help > About. */
export async function getAppInfo(): Promise<AppInfo | null> {
  if (!isDesktopHost()) return null;
  return invoke<AppInfo>("get_app_info");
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
  return invoke<string>("geom_ping");
}

/** Call the `stackits-font` reachability probe (S0-1.4). Resolves `null` in a plain browser. */
export async function fontPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invoke<string>("font_ping");
}
