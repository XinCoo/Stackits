/**
 * Shell shortcut bindings (S0-3.1).
 *
 * The registry in `@stackits/core` answers "who owns this stroke in this scope"; this module decides
 * *what the shell puts in it* and what each handler does. Kept here (not in the React tree) so the
 * binding table and the dispatch function are unit-testable without a DOM.
 *
 * ## Scopes
 *
 * Everything is bound in {@link GLOBAL_SCOPE} for now: there is no dialog and no text-editing mode in
 * M0, so a second scope would be a claim about a widget that does not exist. The moment a modal lands,
 * it registers into its own scope and the fallback in `ShortcutRegistry.resolve` makes it win without
 * touching this table.
 *
 * ## Why the actions are an injected interface
 *
 * The handlers must stay pure of React and of the Tauri bridge: a test asserts that `Mod+Z` reached
 * `undo` exactly once, and it should not need a store, a webview or a menu. {@link EditorActions} is
 * that seam — the shell supplies a store-backed implementation, the test supplies a recorder.
 */

import { GLOBAL_SCOPE } from "@stackits/core";
import type { ShortcutKeyEvent, ShortcutRegistry } from "@stackits/core";

/** Every shell action a shortcut can trigger. */
export interface EditorActions {
  /** Open a file (the native dialog). */
  open(): void;
  /** Save the current file. */
  save(): void;
  /** Undo the last edit. */
  undo(): void;
  /** Redo the last undone edit. */
  redo(): void;
  /** Zoom in by one step. */
  zoomIn(): void;
  /** Zoom out by one step. */
  zoomOut(): void;
  /** Reset zoom to 100% and scroll to the origin. */
  zoomReset(): void;
}

/** One binding: the combo, the action it fires, and the menu-ish label used in the status bar. */
export interface ShortcutBinding {
  /** Stable id, used as the key in menus and telemetry. */
  readonly id: keyof EditorActions;
  /** Combo string, parsed by `parseCombo` — `Mod` is Ctrl on Windows. */
  readonly combo: string;
  /** Human description, e.g. `Undo`. */
  readonly label: string;
}

/**
 * The shell's binding table, in menu order.
 *
 * `Mod+Y` rather than `Mod+Shift+Z` for redo: on Windows — the MVP's only platform (see
 * `AGENTS.md` §3.5) — `Ctrl+Y` is the conventional redo and `Ctrl+Shift+Z` is the Photoshop habit. Both
 * can be bound; only one is bound here so the status bar reports a single combo per action.
 */
export const SHELL_SHORTCUTS: readonly ShortcutBinding[] = [
  { id: "open", combo: "Mod+O", label: "Open" },
  { id: "save", combo: "Mod+S", label: "Save" },
  { id: "undo", combo: "Mod+Z", label: "Undo" },
  { id: "redo", combo: "Mod+Y", label: "Redo" },
  { id: "zoomIn", combo: "Mod+=", label: "Zoom in" },
  { id: "zoomOut", combo: "Mod+-", label: "Zoom out" },
  { id: "zoomReset", combo: "Mod+0", label: "Zoom 100%" },
];

/**
 * Register every shell binding.
 *
 * The handlers are wrapped so the registry's `ShortcutContext` does not leak into {@link EditorActions}
 * — a caller implementing the interface should not have to accept an event it will ignore.
 *
 * @param registry - The registry to populate.
 * @param actions - What each combo does.
 * @returns A disposer that removes every binding this call added; idempotent.
 */
export function registerShellShortcuts(
  registry: ShortcutRegistry,
  actions: EditorActions,
): () => void {
  const handles = SHELL_SHORTCUTS.map((binding) =>
    registry.register(GLOBAL_SCOPE, binding.combo, () => {
      actions[binding.id]();
    }),
  );

  return (): void => {
    for (const handle of handles) handle.dispose();
  };
}

/**
 * Route one key event through the registry and run the winning handler.
 *
 * Returns the fired binding's id so the shell can report it (and so a test can assert *which* action
 * ran rather than only that something did).
 *
 * @param registry - The registry to consult.
 * @param event - The key event, or any object with `key` and the modifier flags.
 * @param actions - What each combo does.
 * @param platform - `Mod` mapping; `"windows"` (default) maps it to Ctrl.
 * @returns The id that fired, or `null` when nothing is bound.
 */
export function dispatchShortcut(
  registry: ShortcutRegistry,
  event: ShortcutKeyEvent,
  actions: EditorActions,
  platform: "windows" | "macos" = "windows",
): keyof EditorActions | null {
  const registration = registry.resolve(GLOBAL_SCOPE, event, platform);
  if (registration === null) return null;

  // The registry stores the handler keyed by combo; recover which action it was from the canonical
  // combo rather than by parsing the handler's identity. A combo that is registered here but absent
  // from the table cannot happen — `registerShellShortcuts` is the only writer — but returning `null`
  // keeps this function total instead of asserting.
  const binding = SHELL_SHORTCUTS.find((candidate) => candidate.combo === registration.combo);
  if (binding === undefined) return null;

  // Dispatch through the action table rather than the stored handler: same effect, but the caller's
  // implementation is what runs, so a test recorder and the real shell behave identically.
  actions[binding.id]();
  return binding.id;
}

/**
 * Combo string for one action, for display in a menu or tooltip.
 *
 * @param id - The action.
 * @returns The combo in canonical spelling, or `null` when the action has no binding.
 */
export function comboFor(id: keyof EditorActions): string | null {
  const binding = SHELL_SHORTCUTS.find((candidate) => candidate.id === id);
  return binding === undefined ? null : binding.combo;
}
