/**
 * Host-bridge contract tests (S0-2.1).
 *
 * `apps/ui/src/tauri-bridge.ts` declares the shape of every command result and of the menu event.
 * Those declarations are a mirror of Rust structs, and a mirror nobody checks is a second truth —
 * exactly what architecture rule 11 forbids. Two checks keep it honest:
 *
 * 1. the menu action names are read out of `apps/desktop/src-tauri/src/events.rs` as text and
 *    compared with the TypeScript union, so adding a menu item on one side only fails here;
 * 2. the command names invoked by the bridge are compared with the names registered in
 *    `tauri::generate_handler!`, so a renamed Rust command cannot ship a dead `invoke` call.
 *
 * The regexes below are the 防错自检 D case for this story: each has exactly the capture groups it
 * indexes, and every match is asserted non-empty, because a regex that silently matches nothing
 * would make both sides look equal.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  fontPing,
  geomPing,
  MENU_EVENT,
  toAppError,
  type MenuActionName,
} from "../src/tauri-bridge.js";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const EVENTS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/events.rs`;
const COMMANDS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/commands.rs`;
const IPC_COMMANDS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/ipc/commands.rs`;
const LIB_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/lib.rs`;
const BRIDGE_TS = `${REPO_ROOT}apps/ui/src/tauri-bridge.ts`;

/**
 * Read a file as UTF-8 text.
 *
 * @param path - Absolute path to read.
 * @returns The file contents.
 */
function readText(path: string): string {
  return readFileSync(path, "utf8");
}

/**
 * Extract the kebab-case wire names from the Rust `MenuActionName` enum.
 *
 * The enum carries `#[serde(rename_all = "kebab-case")]`, so the variant identifier is the only
 * text needed: `ZoomIn` becomes `zoom-in` by serde's own rule, which the test re-implements rather
 * than trusting. One capture group, indexed at 1.
 *
 * @returns The lower-case kebab names in declaration order.
 */
function rustMenuActionNames(): string[] {
  const source = readText(EVENTS_RS);
  const block = /pub enum MenuActionName\s*\{([\s\S]*?)\n\}/.exec(source);
  expect(block, "MenuActionName enum should exist in events.rs").not.toBeNull();
  const body = block?.[1] ?? "";
  const names: string[] = [];
  const variant = /^\s*([A-Z][A-Za-z0-9]*)\s*,/gm;
  for (const match of body.matchAll(variant)) {
    const identifier = match[1];
    if (identifier === undefined) continue;
    names.push(identifier.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase());
  }
  expect(names.length, "MenuActionName should declare at least one variant").toBeGreaterThan(0);
  return names;
}

/**
 * Extract the command names registered with `tauri::generate_handler!`.
 *
 * @returns The command identifiers in registration order.
 */
function registeredCommands(): string[] {
  const source = readText(LIB_RS);
  const handler = /generate_handler!\s*\[([\s\S]*?)\]/.exec(source);
  expect(handler, "the builder should call generate_handler!").not.toBeNull();
  const body = handler?.[1] ?? "";
  const names = body
    .split(",")
    .map((entry) => entry.trim())
    // Entries are written as `commands::pick_open_file`; only the final segment is the command name.
    .map((entry) => entry.split("::").at(-1) ?? "")
    .filter((entry) => entry.length > 0);
  expect(names.length, "at least one command should be registered").toBeGreaterThan(0);
  return names;
}

/**
 * Extract the command names the bridge actually invokes.
 *
 * Since S0-2.2 the bridge reaches the host two ways, and both count:
 *
 * * `invoke<T>("name")` — the raw Tauri call, now used only to bind the transport itself;
 * * `invokeCommand<T>("name")` — the shell's business calls, which route through
 *   `@stackits/services`'s transport.
 *
 * Matching only the first form would have found zero commands after the rewire and made the
 * registration check pass vacuously — the exact failure 防错自检 D warns about. The `[^>]*` in each
 * pattern is a single capture group (index 1) holding the command name.
 *
 * @returns The identifiers passed to either call form.
 */
function invokedCommands(): string[] {
  const source = readText(BRIDGE_TS);
  const names: string[] = [];
  const call = /(?:invokeCommand|invoke)<[^>]*>\(\s*"([a-z0-9_]+)"/g;
  for (const match of source.matchAll(call)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  expect(names.length, "the bridge should invoke at least one command").toBeGreaterThan(0);
  return names;
}

describe("menu event contract", () => {
  it("uses the same action names as the Rust enum", () => {
    // The union in the bridge is the compile-time list; this literal keeps the test honest when
    // someone edits the type without editing the Rust side.
    const typescriptNames: MenuActionName[] = [
      "open",
      "open-recent",
      "save",
      "save-as",
      "undo",
      "redo",
      "zoom-in",
      "zoom-out",
      "zoom-fit",
      "about",
    ];

    expect(rustMenuActionNames()).toEqual(typescriptNames);
  });

  it("emits on the event name the frontend listens to", () => {
    expect(readText(EVENTS_RS)).toContain(`"${MENU_EVENT}"`);
    expect(MENU_EVENT).toBe("stackits://menu");
  });
});

describe("command registration", () => {
  it("registers every command the bridge invokes", () => {
    const registered = new Set(registeredCommands());
    const missing = invokedCommands().filter((name) => !registered.has(name));
    expect(missing).toEqual([]);
  });

  it("declares each invoked command in a Rust command module", () => {
    // Business commands live in `commands.rs`; the S0-2.2 substrate commands live in
    // `ipc/commands.rs`. Both are real modules of the same crate, so the check searches both
    // rather than forcing the substrate commands into an unrelated file.
    const sources = [readText(COMMANDS_RS), readText(IPC_COMMANDS_RS)];
    for (const name of invokedCommands()) {
      // Sync and async commands are both legal; what matters is the `pub fn` + name + `(` sequence.
      const declaration = new RegExp(`pub (?:async )?fn ${name}\\(`, "u");
      const found = sources.some((source) => declaration.test(source));
      expect(found, `${name} should be a #[tauri::command]`).toBe(true);
    }
  });
});

describe("toAppError", () => {
  it("passes a host error through with its code", () => {
    const error = toAppError({
      code: "PROJECT_CORRUPT",
      message: "The file does not exist: /tmp/a.svg",
    });

    expect(error.code).toBe("PROJECT_CORRUPT");
    expect(error.message).toContain("does not exist");
    expect("detail" in error).toBe(false);
  });

  it("keeps a detail payload when one is present", () => {
    const error = toAppError({
      code: "IPC_INVALID_ARG",
      message: "bad argument",
      detail: { field: "path" },
    });

    expect(error.detail).toEqual({ field: "path" });
  });

  it("falls back to IPC_INVALID_ARG for a transport-level string rejection", () => {
    // A command that does not exist rejects with a string, not with an AppError. Reporting it as
    // IPC_INVALID_ARG keeps rule 12 ("only stable codes") true even for that class of failure.
    const error = toAppError("command pick_open_file not found");

    expect(error.code).toBe("IPC_INVALID_ARG");
    expect(error.message).toBe("command pick_open_file not found");
  });

  it("does not invent a code for an unrecognised object", () => {
    const error = toAppError({ unexpected: true });

    expect(error.code).toBe("IPC_INVALID_ARG");
    expect(error.message).toBe("The host returned an unrecognised error");
  });
});

describe("crate probes (S0-1.4)", () => {
  it("are inert outside a host rather than throwing", async () => {
    // `invoke` is never reached when `probeHost()` says no, so the probes resolve `null` in a plain
    // browser. Asserting that keeps the "every command has a non-host answer" rule honest for the
    // two commands that return a bare string rather than a list.
    expect(await geomPing()).toBeNull();
    expect(await fontPing()).toBeNull();
  });
});
