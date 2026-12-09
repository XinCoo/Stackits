/**
 * Keyboard shortcut registry (S0-3.1).
 *
 * Pure data structures and pure functions only: no `window`, no `document`, no `KeyboardEvent`.
 * The registry answers "which handler owns this key stroke in this scope?" and nothing else — the
 * shell owns the `keydown` listener and decides whether a widget should swallow the key first.
 *
 * ## Why a registry instead of a pile of `if (event.key === ...)`
 *
 * A canvas editor accumulates dozens of bindings across scopes (global, canvas, dialog). Inline
 * checks cannot report that two features claimed `Mod+S`, and they cannot be disabled by scope when
 * a modal opens. The registry makes both of those a data question: {@link ShortcutRegistry.detectConflict}
 * answers before the binding is added, and {@link ShortcutRegistry.resolve} takes the scope as a
 * parameter.
 *
 * ## Combo grammar
 *
 * ```text
 * combo   := modifier ( "+" modifier )* "+" key
 * modifier:= "Mod" | "Alt" | "Shift"
 * key     := a single character, or a key name such as "Enter" / "ArrowUp" / "Escape"
 * ```
 *
 * * `Mod` is the platform accelerator: **Ctrl on Windows**, Cmd on macOS. There is deliberately no
 *   explicit `Ctrl` token: on Windows `Mod` *is* Ctrl, so allowing both would let `Mod+S` and
 *   `Ctrl+S` register as two different bindings that fire on the same physical key — a conflict the
 *   registry could not see. This is the 防错自检 A concern applied to shortcut spelling.
 * * Matching is case-insensitive (`Mod+Shift+S` ≡ `mod+shift+s`), but {@link formatCombo} always
 *   emits canonical spelling so bindings compare and display consistently.
 * * A literal `+` key is written `Mod++`: the trailing empty segment after splitting on `+` means
 *   "the key is a plus". {@link parseCombo} handles that case explicitly rather than ignoring it.
 *
 * ## 防错自检 D (regex capture groups)
 *
 * The only regular expressions here are the modifier token check (`/^(mod|alt|shift)$/iu`, one
 * capture group, used only as a boolean test) and the single-character key check. Neither extracts
 * a value through a capture index, so there is no index to drift; the tests nevertheless pin
 * `parseCombo` behaviour on every branch, because "both sides are empty so the assertion passes" is
 * exactly what an untested tokenizer hides.
 */

/** Namespaces that can own a binding; `global` is the fallback scope. */
export type ShortcutScope = string;

/** The scope consulted when the active scope has no binding. */
export const GLOBAL_SCOPE: ShortcutScope = "global";

/** A parsed shortcut: modifiers as booleans plus a normalized key. */
export interface ShortcutCombination {
  /** Normalized key: lower-case for characters, lower-case names for named keys (`arrowup`). */
  readonly key: string;
  /** Platform accelerator: Ctrl on Windows, Cmd on macOS. */
  readonly mod: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

/** Minimal shape of a key event; `KeyboardEvent` satisfies it structurally. */
export interface ShortcutKeyEvent {
  readonly key: string;
  readonly ctrlKey?: boolean | undefined;
  readonly metaKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
}

/** Platforms whose `Mod` mapping differs. */
export type ShortcutPlatform = "windows" | "macos";

/** What a bound handler receives. */
export interface ShortcutContext {
  /** The combo that fired, in canonical spelling. */
  readonly combo: string;
  /** The scope the handler was resolved in (the *requested* scope, not the owner). */
  readonly scope: ShortcutScope;
  /** The original event, so a handler can call `preventDefault()` on the real object. */
  readonly event: ShortcutKeyEvent;
}

/** A shortcut handler. Handlers are synchronous; async work is the handler's own concern. */
export type ShortcutHandler = (context: ShortcutContext) => void;

/** A live binding. `dispose()` is idempotent, which keeps React effect cleanup honest. */
export interface ShortcutHandle {
  /** Registry-unique id, stable for the lifetime of the binding. */
  readonly id: number;
  /** Canonical combo string. */
  readonly combo: string;
  /** The scope the binding was registered in. */
  readonly scope: ShortcutScope;
  /** Remove the binding. Calling it twice is a no-op. */
  dispose(): void;
}

/** A registered binding, as listed by {@link ShortcutRegistry.registrations}. */
export interface ShortcutRegistration {
  readonly id: number;
  readonly scope: ShortcutScope;
  readonly combo: string;
  readonly handler: ShortcutHandler;
}

/** Thrown when a combo string is not valid per the grammar above. */
export class ShortcutSyntaxError extends Error {
  public constructor(combo: string, reason: string) {
    super(`Invalid shortcut combo "${combo}": ${reason}`);
    this.name = "ShortcutSyntaxError";
  }
}

/** Thrown by {@link ShortcutRegistry.register} when the combo is already taken in that scope. */
export class ShortcutConflictError extends Error {
  public readonly scope: ShortcutScope;
  public readonly combo: string;

  public constructor(scope: ShortcutScope, combo: string) {
    super(`Shortcut ${combo} is already bound in scope "${scope}"`);
    this.name = "ShortcutConflictError";
    this.scope = scope;
    this.combo = combo;
  }
}

/** One capture group, used as a boolean test only — never to extract a value. */
const MODIFIER_TOKEN = /^(?:mod|alt|shift)$/iu;

/** Named keys that must stay lower-case and unspaced. */
const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: "escape",
  " ": "space",
  spacebar: "space",
  del: "delete",
  return: "enter",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
};

/**
 * Display spelling for the keys above.
 *
 * The parsed key stays lower-case so matching is case-insensitive; only the rendered form is
 * title-cased, which is what keeps `"Mod+Shift+Z"` readable in a menu. Keys absent from this table
 * (e.g. `"f5"`) render as parsed — lowercase — rather than guessed at.
 */
const DISPLAY_KEYS: Readonly<Record<string, string>> = {
  escape: "Escape",
  space: "Space",
  delete: "Delete",
  enter: "Enter",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  tab: "Tab",
  backspace: "Backspace",
};

/**
 * Normalize a key token to its canonical lower-case form.
 *
 * @param raw - The token as written by a user or reported by the browser.
 * @returns The canonical key (`"S"` → `"s"`, `"Esc"` → `"escape"`, `"+"` → `"+"`).
 * @throws {ShortcutSyntaxError} When the token is empty.
 */
export function normalizeKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ShortcutSyntaxError(raw, "empty key token");
  }
  const alias = KEY_ALIASES[trimmed.toLowerCase()];
  if (alias !== undefined) return alias;
  // Single characters lose their case (`"S"` → `"s"`) and named keys lose theirs too, so
  // `Mod+S` and `mod+s` are the same binding. Unknown multi-character keys are accepted as typed,
  // merely lower-cased: rejecting them would make `"f5"` unbindable for no benefit.
  return trimmed.toLowerCase();
}

/**
 * Parse a combo string into its parts.
 *
 * @param combo - e.g. `"Mod+Shift+S"`, `"Mod++"`, `"Escape"`.
 * @returns The parsed combination.
 * @throws {ShortcutSyntaxError} On an empty combo, an unknown modifier, a duplicate modifier, or a
 * missing key.
 */
export function parseCombo(combo: string): ShortcutCombination {
  const source = combo.trim();
  if (source.length === 0) {
    throw new ShortcutSyntaxError(combo, "combo is empty");
  }

  const segments = source.split("+");

  // `Mod++` splits to ["Mod", "", ""] — two trailing empties — because the last "+" separates the
  // modifier list from a literal "+" key. A single trailing empty (`"Mod+"`) is the opposite case: a
  // separator with nothing after it, i.e. a missing key. Counting empties is what tells them apart.
  let trailingEmpties = 0;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index] !== "") break;
    trailingEmpties += 1;
  }
  const endsWithPlusKey = segments.length > 1 && trailingEmpties >= 2;
  const keySegment = endsWithPlusKey ? "+" : (segments[segments.length - 1] ?? "");
  // A literal "+" key consumed the final two empty segments; every other form drops only the key.
  const modifierSegments = endsWithPlusKey ? segments.slice(0, -2) : segments.slice(0, -1);

  if (keySegment.length === 0) {
    throw new ShortcutSyntaxError(combo, "missing key");
  }

  let mod = false;
  let alt = false;
  let shift = false;

  for (const segment of modifierSegments) {
    if (segment.length === 0) {
      throw new ShortcutSyntaxError(combo, "empty modifier segment");
    }
    if (!MODIFIER_TOKEN.test(segment)) {
      throw new ShortcutSyntaxError(combo, `unknown modifier "${segment}"`);
    }
    const token = segment.toLowerCase();
    if (token === "mod") {
      if (mod) throw new ShortcutSyntaxError(combo, "duplicate modifier Mod");
      mod = true;
    } else if (token === "alt") {
      if (alt) throw new ShortcutSyntaxError(combo, "duplicate modifier Alt");
      alt = true;
    } else {
      if (shift) throw new ShortcutSyntaxError(combo, "duplicate modifier Shift");
      shift = true;
    }
  }

  return { key: normalizeKey(keySegment), mod, alt, shift };
}

/**
 * Render a combination in canonical spelling (`Mod+Alt+Shift+Key`).
 *
 * Single-character keys are upper-cased for display; the parsed form stays lower-case, so
 * `parseCombo(formatCombo(x))` round-trips.
 *
 * @param combination - The parsed combination.
 * @returns The canonical combo string.
 */
export function formatCombo(combination: ShortcutCombination): string {
  const parts: string[] = [];
  if (combination.mod) parts.push("Mod");
  if (combination.alt) parts.push("Alt");
  if (combination.shift) parts.push("Shift");
  parts.push(
    combination.key.length === 1
      ? combination.key.toUpperCase()
      : (DISPLAY_KEYS[combination.key] ?? combination.key),
  );
  return parts.join("+");
}

/**
 * Turn a live key event into the canonical combo it represents.
 *
 * @param event - Anything with `key` plus the four modifier flags (`KeyboardEvent` qualifies).
 * @param platform - `"windows"` maps `Mod` to Ctrl, `"macos"` maps it to Meta.
 * @returns The canonical combo, or `"Unidentified"` when the browser reports no key.
 */
export function comboFromEvent(
  event: ShortcutKeyEvent,
  platform: ShortcutPlatform = "windows",
): string {
  if (event.key === "Unidentified" || event.key === "") return "Unidentified";
  return formatCombo({
    key: normalizeKey(event.key === " " ? "space" : event.key),
    mod: platform === "macos" ? event.metaKey === true : event.ctrlKey === true,
    alt: event.altKey === true,
    shift: event.shiftKey === true,
  });
}

/**
 * A scope-aware set of bindings.
 *
 * Not a singleton: the shell owns one instance, tests own theirs. Resolution consults the requested
 * scope first and falls back to {@link GLOBAL_SCOPE}; a `canvas` binding therefore beats a `global`
 * one for the same combo without either having to know about the other.
 */
export class ShortcutRegistry {
  private readonly bindings = new Map<string, ShortcutRegistration>();
  private nextId = 1;

  /**
   * Bind a handler.
   *
   * @param scope - Owning scope; pass {@link GLOBAL_SCOPE} for shell-wide bindings.
   * @param combo - Combo string, normalized through {@link parseCombo}.
   * @param handler - Invoked with the canonical combo and the originating event.
   * @returns A handle whose `dispose()` removes the binding.
   * @throws {ShortcutSyntaxError} When the combo is malformed.
   * @throws {ShortcutConflictError} When this combo is already bound in this scope.
   */
  public register(scope: ShortcutScope, combo: string, handler: ShortcutHandler): ShortcutHandle {
    const canonical = formatCombo(parseCombo(combo));
    const key = this.keyOf(scope, canonical);
    if (this.bindings.has(key)) {
      throw new ShortcutConflictError(scope, canonical);
    }

    const id = this.nextId;
    this.nextId += 1;
    this.bindings.set(key, { id, scope, combo: canonical, handler });

    let disposed = false;
    return {
      id,
      scope,
      combo: canonical,
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        const current = this.bindings.get(key);
        // Only remove the entry this handle installed: a disposed handle must never delete a
        // replacement binding that took the same scope+combo afterwards.
        if (current !== undefined && current.id === id) this.bindings.delete(key);
      },
    };
  }

  /**
   * Remove a binding by scope and combo.
   *
   * @returns `true` when something was removed.
   */
  public unregister(scope: ShortcutScope, combo: string): boolean {
    const canonical = formatCombo(parseCombo(combo));
    return this.bindings.delete(this.keyOf(scope, canonical));
  }

  /**
   * Report the binding that already owns this combo in this scope.
   *
   * @returns The occupying registration, or `null` when the combo is free.
   */
  public detectConflict(scope: ShortcutScope, combo: string): ShortcutRegistration | null {
    const canonical = formatCombo(parseCombo(combo));
    return this.bindings.get(this.keyOf(scope, canonical)) ?? null;
  }

  /**
   * Find the binding a key event should invoke.
   *
   * @param scope - The active scope (the requested one; not necessarily the owner).
   * @param event - The key event.
   * @param platform - `"windows"` (default) or `"macos"`, for the `Mod` mapping.
   * @returns The winning registration, or `null` when nothing is bound.
   */
  public resolve(
    scope: ShortcutScope,
    event: ShortcutKeyEvent,
    platform: ShortcutPlatform = "windows",
  ): ShortcutRegistration | null {
    const combo = comboFromEvent(event, platform);
    return (
      this.bindings.get(this.keyOf(scope, combo)) ??
      (scope === GLOBAL_SCOPE ? undefined : this.bindings.get(this.keyOf(GLOBAL_SCOPE, combo))) ??
      null
    );
  }

  /**
   * List bindings, optionally limited to one scope.
   *
   * @param scope - When given, only that scope's bindings are returned.
   * @returns Registrations in registration order.
   */
  public registrations(scope?: ShortcutScope): readonly ShortcutRegistration[] {
    const all = [...this.bindings.values()];
    return scope === undefined ? all : all.filter((entry) => entry.scope === scope);
  }

  /** Drop every binding (used when the shell tears down). */
  public clear(): void {
    this.bindings.clear();
  }

  private keyOf(scope: ShortcutScope, combo: string): string {
    // `\u0000` cannot appear in a scope name typed by a human, so the composite key is unambiguous.
    return `${scope}\u0000${combo}`;
  }
}

/**
 * Create an empty registry.
 *
 * @returns A fresh {@link ShortcutRegistry}; the shell calls this once at module scope.
 */
export function createShortcutRegistry(): ShortcutRegistry {
  return new ShortcutRegistry();
}
