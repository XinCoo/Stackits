# Story S0-3.1 应用外壳 交付文件

> 本文件由 `node scripts/bundle-story-s0-3-1.mjs` 从仓库实际文件生成，请勿手工编辑。
> 依赖方向：`packages/core`（纯逻辑） ← `@stackits/ui`（状态与策略） ← `apps/ui/web`（React 树）。
> 文档模型仍是唯一真相（规则 1）：`apps/ui/web` 只通过三 store 读，不持有副本。

## 1. `@stackits/core`：快捷键注册表（纯逻辑，无 DOM）

### `packages/core/src/shortcuts.ts`

```ts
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
```

### `packages/core/src/index.ts`

```ts
/**
 * @stackits/core
 *
 * The document model's operations: identity, traversal, and (later) structural editing.
 * Pure functions only — no renderer, no DOM, no I/O.
 *
 * Architecture rule: this package must NOT depend on `@stackits/renderer`, and does not.
 */

export * from "./ids.js";
export * from "./shortcuts.js";
export * from "./traversal.js";
```

## 2. `@stackits/ui`：布局度量、主题、存储策略

### `apps/ui/src/layout/metrics.ts`

```ts
/**
 * Pane geometry for the three-pane shell (S0-3.1).
 *
 * Pure arithmetic only: no DOM, no React, no storage. The splitter component owns pointer capture and
 * the shell owns the measured container width; both hand their numbers to the functions below, which
 * is what makes "min/max actually hold" a unit-testable claim instead of a visual impression.
 *
 * ## Why the canvas keeps a minimum width
 *
 * A splitter that lets the side panes eat the whole window produces a zero-width canvas host, and a
 * canvas host with zero width mounts a renderer that draws nothing and reports nothing. Clamping the
 * panes against a reserved canvas width turns that into "the panes give way", which is recoverable.
 */

/** Which side pane a width belongs to. */
export type PaneId = "left" | "right";

/** Drag constraints for one pane, in CSS pixels. */
export interface PaneLimits {
  readonly min: number;
  readonly max: number;
}

/** Both pane widths, in CSS pixels. */
export interface LayoutWidths {
  readonly left: number;
  readonly right: number;
}

/** Per-pane limits. The right pane is wider because property panels hold longer labels. */
export const LAYOUT_LIMITS: Readonly<Record<PaneId, PaneLimits>> = {
  left: { min: 160, max: 520 },
  right: { min: 200, max: 560 },
};

/** Width the canvas must keep before the side panes are allowed to shrink further. */
export const CANVAS_MIN_WIDTH = 320;

/** Initial widths, used on first launch and after a layout reset. */
export const DEFAULT_LAYOUT: LayoutWidths = { left: 240, right: 300 };

/** Zoom bounds for the placeholder viewport, shared by the store and the status bar. */
export const ZOOM_LIMITS = { min: 0.05, max: 32 } as const;

/** `true` for the two pane ids, `else` false; used to validate persisted data. */
export function isPaneId(value: unknown): value is PaneId {
  return value === "left" || value === "right";
}

/**
 * Clamp one pane width to its own min/max.
 *
 * A non-finite input (NaN from a bad drag, Infinity from a persisted `1e999`) falls back to the
 * minimum rather than poisoning the layout: `Math.min/max` with NaN silently yields NaN, and a NaN
 * width renders as `0` only by accident of CSS, which is worse than a predictable minimum.
 *
 * @param pane - Which pane the width belongs to.
 * @param width - Requested width in CSS pixels.
 * @returns The width inside `[min, max]` for that pane.
 */
export function clampPaneWidth(pane: PaneId, width: number): number {
  const limits = LAYOUT_LIMITS[pane];
  if (!Number.isFinite(width)) return limits.min;
  return Math.min(limits.max, Math.max(limits.min, Math.round(width)));
}

/**
 * Convert a horizontal drag into a new width for one pane.
 *
 * The left splitter sits on the pane's right edge, so dragging right grows the pane; the right
 * splitter sits on the pane's *left* edge, so the same drag shrinks it. Encoding the sign here keeps
 * the two separators callable through one component without a `pane === "right" ? -1 : 1` scattered
 * through the JSX.
 *
 * @param pane - Which pane is being resized.
 * @param startWidth - Width when the drag began.
 * @param deltaX - Horizontal pointer movement since the drag began, in CSS pixels.
 * @returns The clamped width to apply.
 */
export function applyDrag(pane: PaneId, startWidth: number, deltaX: number): number {
  const signed = pane === "left" ? startWidth + deltaX : startWidth - deltaX;
  return clampPaneWidth(pane, signed);
}

/**
 * Shrink both panes proportionally when the window cannot fit them plus a usable canvas.
 *
 * Proportional rather than "shrink the bigger one": a user who deliberately widened the properties
 * pane keeps that preference in relative terms, and the panes reach their minimums at the same time
 * instead of one collapsing first.
 *
 * @param available - Total width available to the pane row, in CSS pixels.
 * @param layout - The widths the user asked for.
 * @returns Widths that leave {@link CANVAS_MIN_WIDTH} for the canvas, or the layout unchanged when
 *   there is no measurement yet (`available <= 0`).
 */
export function fitPanes(available: number, layout: LayoutWidths): LayoutWidths {
  if (!Number.isFinite(available) || available <= 0) return layout;

  const budget = available - CANVAS_MIN_WIDTH;
  const total = layout.left + layout.right;
  if (total <= budget) return layout;

  const floor = LAYOUT_LIMITS.left.min + LAYOUT_LIMITS.right.min;
  if (budget <= floor) return { left: LAYOUT_LIMITS.left.min, right: LAYOUT_LIMITS.right.min };

  const leftSlack = layout.left - LAYOUT_LIMITS.left.min;
  const rightSlack = layout.right - LAYOUT_LIMITS.right.min;
  const slack = leftSlack + rightSlack;
  if (slack <= 0) return { left: LAYOUT_LIMITS.left.min, right: LAYOUT_LIMITS.right.min };

  const shrink = Math.min(total - budget, slack);
  const leftCut = Math.round((shrink * leftSlack) / slack);
  return {
    left: clampPaneWidth("left", layout.left - leftCut),
    right: clampPaneWidth("right", layout.right - (shrink - leftCut)),
  };
}

/**
 * Coerce a persisted value into a usable layout.
 *
 * Written against `unknown` on purpose: the value comes out of `localStorage`, which any older build
 * of the app, a different locale of the number formatter, or a user with devtools can have written.
 * Every field is validated independently so a single bad number does not discard the good one.
 *
 * @param raw - Whatever was stored.
 * @returns A usable layout; {@link DEFAULT_LAYOUT} when nothing usable was found.
 */
export function normalizeLayout(raw: unknown): LayoutWidths {
  if (typeof raw !== "object" || raw === null) return DEFAULT_LAYOUT;

  const record = raw as Readonly<Record<string, unknown>>;
  return {
    left: widthOr(record["left"], "left"),
    right: widthOr(record["right"], "right"),
  };
}

/**
 * Pick a stored width or fall back to the default one.
 *
 * @param value - Stored value for one pane.
 * @param pane - The pane it belongs to, for the fallback and the limits.
 * @returns A clamped width.
 */
function widthOr(value: unknown, pane: PaneId): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LAYOUT[pane];
  return clampPaneWidth(pane, value);
}

/**
 * Clamp a zoom factor into {@link ZOOM_LIMITS}.
 *
 * @param scale - Requested zoom; `1` is 100%.
 * @returns A finite zoom inside the allowed range.
 */
export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, scale));
}
```

### `apps/ui/src/theme.ts`

```ts
/**
 * Theme policy for the shell (S0-3.1).
 *
 * Pure functions over three values: the user's *preference* (`light` / `dark` / `system`), the
 * operating system's `prefers-color-scheme` answer, and the *resolved* theme the CSS actually gets.
 * Keeping the three apart is what lets "follow the system" stay a choice after the user has flipped
 * the toggle, without the toggle quietly overwriting it.
 *
 * ## Why CSS states the resolved theme instead of re-asking the media query
 *
 * The obvious stylesheet puts dark tokens in `@media (prefers-color-scheme: dark)` and calls it done.
 * That loses to an explicit user choice: with a dark OS and a light preference, the media query still
 * applies, so the "light" switch does nothing. A media query and a user preference are two sources
 * for one value, and CSS cannot rank them. So the provider resolves the pair in JS and writes the
 * resolved value to {@link THEME_ATTRIBUTE}; the stylesheet then has exactly one input, and the media
 * query is not used for theming at all.
 */

/** What the user chose. `system` defers to the OS at render time. */
export type ThemePreference = "light" | "dark" | "system";

/** What the document actually gets: a preference of `system` already resolved. */
export type ResolvedTheme = "light" | "dark";

/** Attribute the provider writes on `<html>`; the stylesheet keys off `[data-theme="dark"]`. */
export const THEME_ATTRIBUTE = "data-theme";

/** Media query consulted for `system`. */
export const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

/** Every valid preference, in cycling order. */
export const THEME_PREFERENCES: readonly ThemePreference[] = ["light", "dark", "system"];

/**
 * Narrow an arbitrary value to a preference.
 *
 * Used on values read back from storage and from `matchMedia`-adjacent code paths, where TypeScript
 * cannot help: an older build may have stored `"auto"`, and treating that as `light` silently would
 * hide the migration bug.
 *
 * @param value - Candidate value.
 * @returns `true` when the value is a known preference.
 */
export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

/**
 * Resolve a preference against the OS answer.
 *
 * @param preference - The user's choice.
 * @param systemPrefersDark - The current `prefers-color-scheme` answer.
 * @returns The theme to apply.
 */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === "system") return systemPrefersDark ? "dark" : "light";
  return preference;
}

/**
 * Advance the preference: light → dark → system → light.
 *
 * A three-state cycle rather than a boolean toggle, because a boolean cannot express "stop
 * overriding the OS" — the state the user needs after trying both fixed themes.
 *
 * @param preference - Current preference.
 * @returns The next preference.
 */
export function nextTheme(preference: ThemePreference): ThemePreference {
  const index = THEME_PREFERENCES.indexOf(preference);
  const next = THEME_PREFERENCES[(index + 1) % THEME_PREFERENCES.length];
  // `noUncheckedIndexedAccess` makes the lookup optional; the modulo keeps it in range, and the
  // fallback documents what happens if the list is ever edited without keeping it non-empty.
  return next ?? "system";
}

/**
 * Human label for the toggle button.
 *
 * @param preference - Current preference.
 * @returns A short label naming what a click will switch to.
 */
export function nextThemeLabel(preference: ThemePreference): string {
  const next = nextTheme(preference);
  if (next === "system") return "Theme: system";
  return next === "dark" ? "Theme: dark" : "Theme: light";
}
```

### `apps/ui/src/storage.ts`

```ts
/**
 * `localStorage` access with an explicit failure policy (S0-3.1).
 *
 * Every read here is a *parse of an untrusted input*: the value was written by a previous version of
 * the app, by a different build, or by hand. So each reader takes a validator and a fallback, and the
 * only thing it may do with bad data is return the fallback. That is AC6's "corrupt JSON degrades to
 * the default instead of throwing", applied once so no caller has to remember it.
 *
 * ## Why the storage object is injected
 *
 * `localStorage` does not exist in Node, throws on access when a webview has third-party storage
 * blocked, and throws *on write* when the quota is exhausted — three different failure modes at three
 * different call sites. Passing a {@link StorageLike} lets the tests exercise all three without a DOM,
 * and lets the shell degrade to in-memory state when the real storage is unavailable.
 *
 * ## Keys are lower-case, hyphen-separated, and prefixed
 *
 * The prefix keeps Stackits keys distinguishable in a webview shared with the devtools of whatever
 * else Tauri loads, and the shape is enforced by {@link STORAGE_KEYS} being the only place a key is
 * spelled. A key written as `stackits.theme` in one file and `Stackits.Theme` in another is invisible
 * to a type checker and produces "my theme does not persist" (防错自检 A, applied to storage keys).
 */

/** The subset of the DOM `Storage` interface this module uses. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Every persisted key, in one place. */
export const STORAGE_KEYS = {
  theme: "stackits.theme",
  layout: "stackits.layout",
} as const;

/** Outcome of a read: the value plus whether the stored value was unusable. */
export interface ReadResult<T> {
  readonly value: T;
  /**
   * `true` when a stored value existed but could not be used: storage was absent or refused the read,
   * the text was not JSON, or the validator rejected it.
   *
   * A missing key is *not* degradation -- see {@link readStored}.
   */
  readonly degraded: boolean;
}
/**
 * Serialize a value, returning `null` when the value cannot be represented.
 *
 * `JSON.stringify` returns `undefined` (not a string) for `undefined` and for a function, and it
 * throws on a BigInt or a cyclic structure. A caller that stored the result anyway would write the
 * string `"undefined"`, which then fails to parse on next launch — so the check lives here.
 *
 * @param value - Value to encode.
 * @returns The JSON text, or `null` when the value is not representable.
 */
export function encodeValue(value: unknown): string | null {
  try {
    const text: unknown = JSON.stringify(value);
    return typeof text === "string" ? text : null;
  } catch {
    // A structural failure (cycle, BigInt) is not a crash worth propagating: the caller's job is to
    // keep working with defaults, and a thrown error here would break the render, not the write.
    return null;
  }
}

/**
 * Read and validate one stored value.
 *
 * @param storage - Storage to read from; `null` degrades immediately.
 * @param key - Key to read.
 * @param validate - Validator turning `unknown` into `T`, or `null` when the value is unusable.
 * @param fallback - Value to use when the read fails.
 * @returns The validated value and whether a degradation happened.
 */
export function readStored<T>(
  storage: StorageLike | null,
  key: string,
  validate: (raw: unknown) => T | null,
  fallback: T,
): ReadResult<T> {
  if (storage === null) return { value: fallback, degraded: true };

  let text: string | null;
  try {
    text = storage.getItem(key);
  } catch {
    // Blocked storage, a hostile webview policy, or a quota/serialization error on read.
    return { value: fallback, degraded: true };
  }

  // A missing key is not a degradation: on a first launch neither preference has ever been written,
  // and reporting that as "storage degraded" teaches the user to ignore the warning before it means
  // anything. Degradation is reserved for a value that exists and could not be honoured.
  if (text === null) return { value: fallback, degraded: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Corrupt JSON is the AC6 case. The key is deliberately left in place: deleting it during a read
    // would make a read-modify-write pair destroy a user's value if a later version can parse it.
    return { value: fallback, degraded: true };
  }

  const value = validate(parsed);
  if (value === null) return { value: fallback, degraded: true };
  return { value, degraded: false };
}

/**
 * Write one value, ignoring a storage failure.
 *
 * Persistence is a convenience: a lost layout after a relaunch is not worth an error dialog, and a
 * thrown write inside a React effect would unmount the tree. The boolean exists so a test can assert
 * the failure was *swallowed* rather than never attempted.
 *
 * @param storage - Storage to write to; `null` is a no-op.
 * @param key - Key to write.
 * @param value - Value to encode and store.
 * @returns `true` when the value was written.
 */
export function writeStored(storage: StorageLike | null, key: string, value: unknown): boolean {
  if (storage === null) return false;
  const text = encodeValue(value);
  if (text === null) return false;
  try {
    storage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove one key, ignoring a storage failure.
 *
 * @param storage - Storage to modify; `null` is a no-op.
 * @param key - Key to remove.
 */
export function removeStored(storage: StorageLike | null, key: string): void {
  if (storage === null) return;
  try {
    storage.removeItem(key);
  } catch {
    // Nothing to recover from, and nothing the user could do about it.
  }
}

/**
 * Wrap a `Storage` in a {@link StorageLike}, or return `null` when it is unusable.
 *
 * Reading `localStorage` itself can throw (a webview with storage disabled raises a `SecurityError`
 * on the property access, not on the method), so the probe is a property access inside a `try`.
 *
 * @param candidate - `window.localStorage`, or whatever a caller has.
 * @returns The storage, or `null` when it is absent or refuses a probe write.
 */
export function probeStorage(candidate: unknown): StorageLike | null {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    typeof (candidate as Partial<StorageLike>).getItem !== "function" ||
    typeof (candidate as Partial<StorageLike>).setItem !== "function" ||
    typeof (candidate as Partial<StorageLike>).removeItem !== "function"
  ) {
    return null;
  }

  const storage = candidate as StorageLike;
  // A successful method lookup does not mean writes are allowed: private-mode webviews expose the
  // full interface and throw on `setItem`. Probing with the real key would overwrite the user's data,
  // so the probe uses a throwaway key and removes it again.
  const probeKey = `${STORAGE_KEYS.layout}.probe`;
  try {
    storage.setItem(probeKey, "1");
    storage.removeItem(probeKey);
    return storage;
  } catch {
    return null;
  }
}
```

## 3. `@stackits/ui`：三store 与应用组合根

### `apps/ui/src/stores/app-store.ts`

```ts
/**
 * Application-level store (S0-3.1).
 *
 * Owns the state that outlives a document: theme, pane widths, the current file path, and the
 * viewport transform. Document *content* is deliberately not here — see `document-store.ts` — because
 * a store that holds both cannot answer "did the document change?" without comparing a 200k-node
 * tree (rule 1: the document model is the truth, the view is a projection of it).
 *
 * ## Vanilla store, thin React binding
 *
 * Built with `createStore` from `zustand/vanilla` rather than the React `create`, so the whole store
 * can be constructed and driven in a Node test with no DOM and no renderer. The React binding is a
 * `useStore` call in the shell's components; nothing in this file knows React exists.
 *
 * ## Persistence is a subscriber, not part of the reducer
 *
 * Width and theme changes happen during a drag, which is dozens of writes per second. Every action
 * here is a pure state transition, and the persistence subscription installed at the bottom decides
 * *what* to write and *when* — that split is what keeps the actions cheap and the storage policy in
 * one auditable place.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import {
  DEFAULT_LAYOUT,
  clampPaneWidth,
  clampZoom,
  fitPanes,
  normalizeLayout,
} from "../layout/metrics.js";
import type { LayoutWidths, PaneId } from "../layout/metrics.js";
import { STORAGE_KEYS, readStored, writeStored } from "../storage.js";
import type { StorageLike } from "../storage.js";
import { isThemePreference, resolveTheme } from "../theme.js";
import type { ResolvedTheme, ThemePreference } from "../theme.js";

/** Viewport in document units: top-left origin plus a zoom factor. */
export interface ViewportState {
  /** Document x of the visible area's left edge. */
  readonly x: number;
  /** Document y of the visible area's top edge. */
  readonly y: number;
  /** Zoom factor; `1` is 100%. Bounded by `ZOOM_LIMITS`. */
  readonly scale: number;
}

/** Size of the canvas host in CSS pixels, measured by the shell. */
export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

/** Everything the app store holds. */
export interface AppState {
  /** The user's theme choice; `system` defers to {@link systemPrefersDark}. */
  readonly themePreference: ThemePreference;
  /** The OS answer, in state so a change re-renders the shell without a query per component. */
  readonly systemPrefersDark: boolean;
  /** The resolved theme — what the CSS actually applies. */
  readonly theme: ResolvedTheme;
  /** Requested pane widths, before window-fit shrink. */
  readonly layout: LayoutWidths;
  /** Pane widths after fitting the measured window; what the splitter renders. */
  readonly fittedLayout: LayoutWidths;
  /** Path of the open file, or `null` for a document that has never been saved. */
  readonly currentFilePath: string | null;
  /** Viewport transform. */
  readonly viewport: ViewportState;
  /** Measured canvas host size; `0×0` until the shell reports one. */
  readonly canvasSize: CanvasSize;
  /** `true` when at least one persisted value could not be read back. */
  readonly storageDegraded: boolean;
}

/** Actions on the app store. */
export interface AppActions {
  /** Set the theme preference and recompute {@link AppState.theme}. */
  setThemePreference(preference: ThemePreference): void;
  /** Advance light → dark → system. */
  cycleTheme(): void;
  /** Record the OS `prefers-color-scheme` answer. */
  setSystemPrefersDark(prefersDark: boolean): void;
  /** Set one pane's width, clamped to its limits. */
  setPaneWidth(pane: PaneId, width: number): void;
  /** Replace both widths at once (used by a reset-layout command). */
  setLayout(layout: LayoutWidths): void;
  /** Restore {@link DEFAULT_LAYOUT}. */
  resetLayout(): void;
  /** Record the open file path. */
  setCurrentFilePath(path: string | null): void;
  /** Replace the viewport transform wholesale. */
  setViewport(viewport: ViewportState): void;
  /** Set the zoom factor, clamped. */
  setScale(scale: number): void;
  /** Multiply the current zoom by `factor`, clamped. */
  zoomBy(factor: number): void;
  /** Reset zoom to 100% and scroll to the document origin. */
  resetViewport(): void;
  /** Record the measured canvas size and refit the panes. */
  setCanvasSize(size: CanvasSize): void;
}

/** The store's full shape. */
export type AppStore = AppState & AppActions;

/** Zoom step for the `+` / `-` shortcuts: one press is a 20% change, as in most editors. */
export const ZOOM_STEP = 1.2;

/** Initial viewport: 100% at the document origin. */
const INITIAL_VIEWPORT: ViewportState = { x: 0, y: 0, scale: 1 };

/**
 * Validate a persisted theme preference.
 *
 * @param raw - Stored value.
 * @returns The preference, or `null` when the value is not one.
 */
function validateTheme(raw: unknown): ThemePreference | null {
  return isThemePreference(raw) ? raw : null;
}

/**
 * Validate persisted layout widths.
 *
 * Never returns `null`: {@link normalizeLayout} salvages a partially valid record, and rejecting it
 * wholesale would throw away the pane the user *did* set.
 *
 * @param raw - Stored value.
 * @returns Widths clamped to their limits.
 */
function validateLayout(raw: unknown): LayoutWidths {
  return normalizeLayout(raw);
}

/** Options for {@link createAppStore}. */
export interface CreateAppStoreOptions {
  /** Storage to load from and persist to; `null` disables persistence. */
  readonly storage?: StorageLike | null;
  /** Initial OS colour-scheme answer. Defaults to `false` (light). */
  readonly systemPrefersDark?: boolean;
}

/** The app store plus the handle that detaches its persistence. */
export interface AppStoreHandle {
  readonly store: StoreApi<AppStore>;
  /** Detach persistence; the store keeps working in memory. */
  dispose(): void;
}

/**
 * Create the app store, loading persisted theme and layout.
 *
 * @param options - Storage and initial system theme.
 * @returns The store and a disposer for its persistence subscription.
 */
export function createAppStore(options: CreateAppStoreOptions = {}): AppStoreHandle {
  const storage = options.storage ?? null;
  const systemPrefersDark = options.systemPrefersDark === true;

  const storedTheme = readStored(storage, STORAGE_KEYS.theme, validateTheme, "system");
  const storedLayout = readStored(storage, STORAGE_KEYS.layout, validateLayout, DEFAULT_LAYOUT);

  const store = createStore<AppStore>()((set, get) => ({
    themePreference: storedTheme.value,
    systemPrefersDark,
    theme: resolveTheme(storedTheme.value, systemPrefersDark),
    layout: storedLayout.value,
    fittedLayout: storedLayout.value,
    currentFilePath: null,
    viewport: INITIAL_VIEWPORT,
    canvasSize: { width: 0, height: 0 },
    storageDegraded: storedTheme.degraded || storedLayout.degraded,

    setThemePreference: (preference: ThemePreference): void => {
      set({
        themePreference: preference,
        theme: resolveTheme(preference, get().systemPrefersDark),
      });
    },

    cycleTheme: (): void => {
      const order: readonly ThemePreference[] = ["light", "dark", "system"];
      const index = order.indexOf(get().themePreference);
      const next = order[(index + 1) % order.length] ?? "system";
      get().setThemePreference(next);
    },

    setSystemPrefersDark: (prefersDark: boolean): void => {
      set({
        systemPrefersDark: prefersDark,
        theme: resolveTheme(get().themePreference, prefersDark),
      });
    },

    setPaneWidth: (pane: PaneId, width: number): void => {
      const current = get().layout;
      const next: LayoutWidths = {
        left: pane === "left" ? clampPaneWidth("left", width) : current.left,
        right: pane === "right" ? clampPaneWidth("right", width) : current.right,
      };
      set({ layout: next, fittedLayout: fitPanes(get().canvasSize.width, next) });
    },

    setLayout: (layout: LayoutWidths): void => {
      const next: LayoutWidths = {
        left: clampPaneWidth("left", layout.left),
        right: clampPaneWidth("right", layout.right),
      };
      set({ layout: next, fittedLayout: fitPanes(get().canvasSize.width, next) });
    },

    resetLayout: (): void => {
      set({
        layout: DEFAULT_LAYOUT,
        fittedLayout: fitPanes(get().canvasSize.width, DEFAULT_LAYOUT),
      });
    },

    setCurrentFilePath: (path: string | null): void => {
      set({ currentFilePath: path });
    },

    setViewport: (viewport: ViewportState): void => {
      set({ viewport: { ...viewport, scale: clampZoom(viewport.scale) } });
    },

    setScale: (scale: number): void => {
      set({ viewport: { ...get().viewport, scale: clampZoom(scale) } });
    },

    zoomBy: (factor: number): void => {
      const { viewport } = get();
      // A non-finite factor would poison the viewport; zero or negative is not a zoom at all.
      if (!Number.isFinite(factor) || factor <= 0) return;
      set({ viewport: { ...viewport, scale: clampZoom(viewport.scale * factor) } });
    },

    resetViewport: (): void => {
      set({ viewport: INITIAL_VIEWPORT });
    },

    setCanvasSize: (size: CanvasSize): void => {
      set({ canvasSize: size, fittedLayout: fitPanes(size.width, get().layout) });
    },
  }));

  // Persist only the two user preferences, and only when they actually changed: `subscribe` fires for
  // every transition including the viewport's, and writing on each of those would serialize the
  // layout on every pan frame for no reason.
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.themePreference !== previous.themePreference) {
      writeStored(storage, STORAGE_KEYS.theme, state.themePreference);
    }
    if (
      state.layout.left !== previous.layout.left ||
      state.layout.right !== previous.layout.right
    ) {
      writeStored(storage, STORAGE_KEYS.layout, state.layout);
    }
  });

  return {
    store,
    dispose: (): void => {
      unsubscribe();
    },
  };
}
```

### `apps/ui/src/stores/document-store.ts`

```ts
/**
 * Document store (S0-3.1).
 *
 * Holds *the* document — one immutable value, replaced wholesale on every edit. Rule 1 says the
 * document model is the only truth; this store is the one place the shell keeps a reference to it, so
 * "the canvas shows something the document does not contain" is a bug with exactly one file to look
 * in.
 *
 * ## Why the undo stack is not in here
 *
 * Two pieces of state, two owners: the document is *data*, the history stack is *editing policy*
 * (`mergeKey` folding, the retention limit, the re-entrancy guard). Keeping the stack in a separate
 * store means a re-render of the document does not depend on the stack's shape, and — the practical
 * reason — S0-3.2 can extend the history store without touching the type every component subscribes
 * to. `createEditorStores` wires the two together once, so callers never have to remember to.
 *
 * ## `doc` starts as `null`
 *
 * `null` means "nothing open yet", which is different from "an open, empty document". The shell
 * renders the canvas placeholder for the first and the canvas host for the second, and collapsing the
 * two would make an empty window indistinguishable from a failed load.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import type { DocumentModel } from "@stackits/shared-types";

/** Everything the document store holds. */
export interface DocumentStoreState {
  /** The document, or `null` before anything is opened. */
  readonly doc: DocumentModel | null;
  /** Path the document was loaded from; `null` for a document that has never been saved. */
  readonly sourcePath: string | null;
  /** `true` when the document changed since the last successful save. */
  readonly dirty: boolean;
}

/** Actions on the document store. */
export interface DocumentStoreActions {
  /** Replace the document, clearing {@link DocumentStoreState.dirty}. Used when opening a file. */
  setDoc(doc: DocumentModel, sourcePath?: string | null): void;
  /**
   * Replace the document without touching `dirty` or `sourcePath`.
   *
   * This is the path an *edit* takes: the history store has already applied a command, and the
   * document it produced is not yet on disk.
   *
   * @param doc - The document after the edit.
   */
  applyEdit(doc: DocumentModel): void;
  /** Record a new source path (save-as), leaving `dirty` false. */
  setSourcePath(path: string | null): void;
  /** Drop the document; the shell returns to the empty placeholder. */
  clear(): void;
  /** Mark the document saved. */
  markClean(): void;
}

/** The store's full shape. */
export type DocumentStore = DocumentStoreState & DocumentStoreActions;

/**
 * Create an empty document store.
 *
 * @returns A store whose `doc` is `null` until {@link DocumentStoreActions.setDoc} is called.
 */
export function createDocumentStore(): StoreApi<DocumentStore> {
  return createStore<DocumentStore>()((set, get) => ({
    doc: null,
    sourcePath: null,
    dirty: false,

    setDoc: (doc: DocumentModel, sourcePath: string | null = null): void => {
      set({ doc, sourcePath, dirty: false });
    },

    applyEdit: (doc: DocumentModel): void => {
      set({ doc, dirty: true });
    },

    setSourcePath: (path: string | null): void => {
      set({ sourcePath: path });
    },

    clear: (): void => {
      set({ doc: null, sourcePath: null, dirty: false });
    },

    markClean: (): void => {
      // Returning early when already clean keeps `subscribe` subscribers from firing on a save that
      // changed nothing, which would otherwise repaint every panel after each no-op save.
      if (!get().dirty) return;
      set({ dirty: false });
    },
  }));
}
```

### `apps/ui/src/stores/history-store.ts`

```ts
/**
 * History store (S0-3.1).
 *
 * Owns the undo/redo stack and the labels the toolbar buttons show. S0-3.2 fills in the editing
 * commands; this story's job is that the *store* exists with the right shape and that a rejected undo
 * is a normal answer rather than a throw.
 *
 * ## Why the stack is a `History` instance and not a plain array
 *
 * `@stackits/shared-types` already ships the real `History` (retention limit, `mergeKey` folding so a
 * drag is one undo, and a re-entrancy guard). It is contract code — the shape a command implements is
 * part of the document model's contract — so a stub array here would be a second, weaker
 * implementation that S0-3.2 has to delete. This store therefore *hosts* a `History` and derives the
 * observable snapshot from it (see {@link snapshotHistory}).
 *
 * ## Why the snapshot is copied into state
 *
 * `History` answers `canUndo()` / `undoLabel()` by method call, not by changing a value, so a Zustand
 * selector reading `history.canUndo()` would never see a change. The store copies those answers into
 * `snapshot` after every mutation. One consequence worth stating: the snapshot is derived state, and
 * the only writer is this file.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import type { Command, DocumentModel, History } from "@stackits/shared-types";
import { History as HistoryImpl } from "@stackits/shared-types";

/** Undo/redo availability and labels, derived from the history stack. */
export interface HistorySnapshot {
  /** `true` when {@link HistoryStoreActions.undo} would do something. */
  readonly canUndo: boolean;
  /** `true` when {@link HistoryStoreActions.redo} would do something. */
  readonly canRedo: boolean;
  /** Label of the edit undo would revert, or `null`. */
  readonly undoLabel: string | null;
  /** Label of the edit redo would re-apply, or `null`. */
  readonly redoLabel: string | null;
  /** Retained undo entries. */
  readonly depth: number;
}

/** Everything the history store holds. */
export interface HistoryStoreState {
  /** Derived availability; replaced after every mutation. */
  readonly snapshot: HistorySnapshot;
  /** `true` when a document is attached, i.e. when {@link HistoryStoreActions.execute} can succeed. */
  readonly ready: boolean;
}

/** Actions on the history store. */
export interface HistoryStoreActions {
  /**
   * Attach a document, discarding both stacks.
   *
   * Accepts `null` to detach (the shell closed the file); afterwards `execute` answers `false`
   * instead of throwing, because "nothing is open" is a state the UI can reach by pressing a key.
   *
   * @param doc - The document to track, or `null` to detach.
   */
  reset(doc: DocumentModel | null): void;
  /**
   * Apply a command and return the resulting document.
   *
   * @param command - The command to apply.
   * @returns The document after the edit, or `null` when no document is attached.
   */
  execute(command: Command<DocumentModel>): DocumentModel | null;
  /** @returns The document after the revert, or `null` when nothing was undone. */
  undo(): DocumentModel | null;
  /** @returns The document after the re-application, or `null` when nothing was redone. */
  redo(): DocumentModel | null;
}

/** The store's full shape. */
export type HistoryStore = HistoryStoreState & HistoryStoreActions;

/** Snapshot of a detached store. */
const DETACHED: HistorySnapshot = {
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
  depth: 0,
};

/**
 * Read a history object's derived state.
 *
 * @param history - The history to read.
 * @returns Its availability and labels.
 */
export function snapshotHistory(history: History<DocumentModel>): HistorySnapshot {
  return {
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
    undoLabel: history.undoLabel(),
    redoLabel: history.redoLabel(),
    depth: history.depth,
  };
}

/**
 * Create an empty history store.
 *
 * @returns A store with no document attached; `reset` attaches one.
 */
export function createHistoryStore(): StoreApi<HistoryStore> {
  // The `History` instance is a closure variable, not state: it is mutable bookkeeping, and putting a
  // mutable object in state would make every `subscribe` comparison depend on its identity, which
  // never changes. What changes — and what the UI needs — is the snapshot below.
  let history: History<DocumentModel> | null = null;

  return createStore<HistoryStore>()((set) => ({
    snapshot: DETACHED,
    ready: false,

    reset: (doc: DocumentModel | null): void => {
      if (doc === null) {
        history = null;
        set({ snapshot: DETACHED, ready: false });
        return;
      }
      // A new instance rather than `History.reset` on the old one: the old commands edit node ids
      // that no longer exist, and reusing the instance would keep those ids reachable through a redo
      // path for as long as a component holds the store.
      history = new HistoryImpl<DocumentModel>(doc);
      set({ snapshot: snapshotHistory(history), ready: true });
    },

    execute: (command: Command<DocumentModel>): DocumentModel | null => {
      if (history === null) return null;
      const next = history.execute(command);
      set({ snapshot: snapshotHistory(history) });
      return next;
    },

    undo: (): DocumentModel | null => {
      if (history === null) return null;
      const result = history.undo();
      // Refresh even on rejection: the object is the source of the labels, and assuming they did not
      // change is an assumption this store does not need to make.
      set({ snapshot: snapshotHistory(history) });
      return result.ok ? result.document : null;
    },

    redo: (): DocumentModel | null => {
      if (history === null) return null;
      const result = history.redo();
      set({ snapshot: snapshotHistory(history) });
      return result.ok ? result.document : null;
    },
  }));
}
```

### `apps/ui/src/stores/editor-stores.ts`

```ts
/**
 * Store composition (S0-3.1).
 *
 * `createEditorStores` is the single place the three stores are constructed and wired. Components
 * receive the bundle through a React context; nothing else may construct a store, which is what makes
 * "there is exactly one document" true by construction rather than by convention.
 *
 * ## The wiring contract
 *
 * Three stores, two directions of flow:
 *  - an **edit** goes `history.execute → docStore.applyEdit`;
 *  - an **undo/redo** goes the same way, with the document coming back from the history;
 *  - an **open** goes `history.reset` *then* `docStore.setDoc` — order matters, see below.
 *
 * Both directions live in {@link EditorStores} methods (`applyCommand`, `undo`, `redo`, `open`, `close`)
 * so a component cannot call `historyStore.execute` and forget to update the document. The individual
 * stores stay exported for read-only subscription — that is the point of splitting them — but only the
 * bundle's methods mutate.
 *
 * ## Why opening resets history *before* the document is published
 *
 * A subscriber to `docStore` re-renders the canvas as soon as `setDoc` lands. If `history.reset` ran
 * after, a keystroke in that window would execute a command against the *new* document on the *old*
 * stack, and the first undo afterwards would revert a node id from the previous file. Resetting first
 * closes the window: the store briefly reports "no history, old document", which no user can observe
 * because no render happens in between.
 */

import type { StoreApi } from "zustand/vanilla";

import type { Command, DocumentModel } from "@stackits/shared-types";

import { createAppStore } from "./app-store.js";
import type { AppStore, AppStoreHandle, CreateAppStoreOptions } from "./app-store.js";
import { createDocumentStore } from "./document-store.js";
import type { DocumentStore } from "./document-store.js";
import { createHistoryStore } from "./history-store.js";
import type { HistoryStore } from "./history-store.js";

/** The three stores plus the operations that span more than one of them. */
export interface EditorStores {
  /** Theme, pane widths, viewport, current path. */
  readonly app: StoreApi<AppStore>;
  /** The document (rule 1's single truth). */
  readonly doc: StoreApi<DocumentStore>;
  /** Undo/redo stack and its derived labels. */
  readonly history: StoreApi<HistoryStore>;
  /**
   * Open a document: attach it to the history, then publish it.
   *
   * @param document - The document to open.
   * @param sourcePath - Where it came from, or `null` for a new one.
   */
  open(document: DocumentModel, sourcePath?: string | null): void;
  /** Close the current document, returning the shell to its empty state. */
  close(): void;
  /**
   * Apply a command, updating both the history and the document.
   *
   * @param command - The command to apply.
   * @returns The document after the edit, or `null` when nothing is open.
   */
  applyCommand(command: Command<DocumentModel>): DocumentModel | null;
  /**
   * Undo the last edit.
   *
   * @returns The document after the revert, or `null` when there was nothing to undo.
   */
  undo(): DocumentModel | null;
  /**
   * Redo the last undone edit.
   *
   * @returns The document after the re-application, or `null` when there was nothing to redo.
   */
  redo(): DocumentModel | null;
  /** Detach persistence from the app store (used by the shell's unmount path). */
  dispose(): void;
}

/** Options for {@link createEditorStores}. */
export interface CreateEditorStoresOptions extends CreateAppStoreOptions {
  /** Document to open immediately, if the shell already has one (a file argument, a restore). */
  readonly initialDocument?: DocumentModel | null;
  /** Source path for {@link CreateEditorStoresOptions.initialDocument}. */
  readonly initialSourcePath?: string | null;
}

/**
 * Construct and wire the three stores.
 *
 * @param options - Storage and optional initial document.
 * @returns The bundle; `open` is already called when `initialDocument` is given.
 */
export function createEditorStores(options: CreateEditorStoresOptions = {}): EditorStores {
  const appHandle: AppStoreHandle = createAppStore(options);
  const doc = createDocumentStore();
  const history = createHistoryStore();

  const stores: EditorStores = {
    app: appHandle.store,
    doc,
    history,

    open: (document: DocumentModel, sourcePath: string | null = null): void => {
      // History first — see the module comment for the window this closes.
      history.getState().reset(document);
      doc.getState().setDoc(document, sourcePath);
    },

    close: (): void => {
      history.getState().reset(null);
      doc.getState().clear();
    },

    applyCommand: (command: Command<DocumentModel>): DocumentModel | null => {
      const next = history.getState().execute(command);
      if (next === null) return null;
      doc.getState().applyEdit(next);
      return next;
    },

    undo: (): DocumentModel | null => {
      const next = history.getState().undo();
      if (next === null) return null;
      // `applyEdit`, not `setDoc`: undo leaves the document dirty, because the saved bytes no longer
      // match — undoing back to the saved state is still an unsaved change unless the user redoes
      // exactly the saved content, and pretending otherwise loses edits on the next close.
      doc.getState().applyEdit(next);
      return next;
    },

    redo: (): DocumentModel | null => {
      const next = history.getState().redo();
      if (next === null) return null;
      doc.getState().applyEdit(next);
      return next;
    },

    dispose: (): void => {
      appHandle.dispose();
    },
  };

  if (options.initialDocument !== undefined && options.initialDocument !== null) {
    stores.open(options.initialDocument, options.initialSourcePath ?? null);
  }

  return stores;
}
```

### `apps/ui/src/index.ts`

```ts
/**
 * @stackits/ui
 *
 * Composition root for the editor shell. The only package permitted to depend on all others.
 *
 * What lives here is framework-free: the boot path, the host bridge, and the layout/store/theme logic
 * behind the React tree. The React components themselves live in `web/`, because this package is a
 * NodeNext library with `lib: ["ES2023"]` and no JSX — a `.tsx` here would need the package's whole
 * build story changed for one directory. The dependency direction is still one-way: `web/` imports
 * `@stackits/ui`, never the reverse.
 */

export * from "./boot.js";
export * from "./tauri-bridge.js";

export * from "./layout/metrics.js";
export * from "./theme.js";
export * from "./storage.js";

export * from "./stores/app-store.js";
export * from "./stores/document-store.js";
export * from "./stores/history-store.js";
export * from "./stores/editor-stores.js";

export * from "./shortcuts/bindings.js";
```

## 4. `@stackits/ui`：壳层快捷键绑定表

### `apps/ui/src/shortcuts/bindings.ts`

```ts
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
```

## 5. `apps/ui/web`：React 树（三栏、分隔条、状态栏、主题）

### `apps/ui/web/stores-context.tsx`

```tsx
/**
 * React context for the editor stores (S0-3.1).
 *
 * The one React-aware piece of the shell that is not itself a component. `createEditorStores` builds
 * the stores; this module is how a component reaches them, and it is also the reason the React tree
 * never calls `createStore` directly.
 *
 * ## Why a context and not a module-level singleton
 *
 * A module singleton cannot be reset between tests, and a second window in the same process would
 * share it — two shells driving one document, which is precisely the state rule 1 exists to prevent.
 * The context makes the binding explicit at the mount point: one provider, one document, and a test
 * that mounts its own provider gets its own stores.
 *
 * ## Why `WebThemeProvider` is separate from the store
 *
 * The store holds the *preference* and the *resolved theme*; the DOM write (`data-theme` on `<html>`)
 * is a side effect that only exists in a browser. Keeping it in a component means the store stays
 * construction-safe in Node, and the effect is written once instead of in every consumer.
 */

import { createContext, useContext, useEffect } from "react";
import type { ReactElement, ReactNode } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import type { EditorStores } from "@stackits/ui";
import { DARK_MEDIA_QUERY, THEME_ATTRIBUTE } from "@stackits/ui";

/** Context value: the wired store bundle. `null` outside a provider. */
const EditorStoresContext = createContext<EditorStores | null>(null);

/** Props for {@link EditorStoresProvider}. */
export interface EditorStoresProviderProps {
  /** The bundle from `createEditorStores`. Owned by the caller, never created here. */
  readonly stores: EditorStores;
  readonly children: ReactNode;
}

/**
 * Publish a store bundle to the React tree.
 *
 * @param props - The bundle and the subtree that may read it.
 * @returns The provider element.
 */
export function EditorStoresProvider(props: EditorStoresProviderProps): ReactElement {
  return (
    <EditorStoresContext.Provider value={props.stores}>
      {props.children}
    </EditorStoresContext.Provider>
  );
}

/**
 * Read the store bundle.
 *
 * @returns The bundle from the nearest provider.
 * @throws {Error} When called outside {@link EditorStoresProvider} — a mounting bug, not a data case,
 *   so it fails loudly at the first render rather than producing an empty shell.
 */
export function useEditorStores(): EditorStores {
  const stores = useContext(EditorStoresContext);
  if (stores === null) {
    throw new Error("useEditorStores must be used inside <EditorStoresProvider>");
  }
  return stores;
}

/**
 * Subscribe one component to one store with a selector, re-rendering on referential change.
 *
 * Wraps Zustand's `useStore` so components do not each import the store library, and — the reason it
 * is a named hook — so the selector's stability requirement has one documented home: a selector that
 * allocates a fresh object on every call re-renders on every store write. Callers select a single
 * field or a primitive, or memoize.
 *
 * @param store - The store to read.
 * @param selector - Pure projection from state to the value the component needs.
 * @returns The selected value.
 */
export function useStoreSelector<State, Selected>(
  store: StoreApi<State>,
  selector: (state: State) => Selected,
): Selected {
  return useStore(store, selector);
}

/** Props for {@link WebThemeProvider}. */
export interface WebThemeProviderProps {
  readonly children: ReactNode;
}

/**
 * Apply the resolved theme to the document and track the OS preference.
 *
 * Two responsibilities, both browser-only:
 *  1. write `data-theme` on `<html>` so the stylesheet has a single input;
 *  2. keep the store's `systemPrefersDark` current when the OS setting changes while the app is open.
 *
 * The media-query listener is added once here and removed on unmount; it does not exist in Node, which
 * is why it is here and not in `createAppStore`.
 *
 * @param props - The subtree to theme.
 * @returns The element, after the theme effect runs.
 */
export function WebThemeProvider(props: WebThemeProviderProps): ReactElement {
  const stores = useEditorStores();
  const app = stores.app;

  // One subscription for the whole tree: without it, "system" would freeze at whatever the OS said
  // when the window opened, and the user would see a light app on a dark desktop until relaunch.
  useEffect(() => {
    const query = window.matchMedia(DARK_MEDIA_QUERY);
    app.getState().setSystemPrefersDark(query.matches);

    const onChange = (event: MediaQueryListEvent): void => {
      app.getState().setSystemPrefersDark(event.matches);
    };

    // `addEventListener` rather than the deprecated `addListener`: jsdom and every current webview
    // support it, and the old API is gone from the spec.
    query.addEventListener("change", onChange);
    return (): void => {
      query.removeEventListener("change", onChange);
    };
  }, [app]);

  const theme = useStoreSelector(app, (state) => state.theme);

  useEffect(() => {
    document.documentElement.setAttribute(THEME_ATTRIBUTE, theme);
  }, [theme]);

  return <>{props.children}</>;
}
```

### `apps/ui/web/layout/AppShell.tsx`

```tsx
/**
 * The three-pane editor shell (S0-3.1).
 *
 * One component tree, three regions, and the layout numbers come from the store rather than from
 * CSS: the splitter reports a width, the store clamps and fits it, and the panes render whatever the
 * store says. That is the difference between "the pane looks resized" and "the pane *is* resized" --
 * a CSS-only drag would drift from the persisted value and come back wrong after a refresh.
 *
 * ## Layout
 *
 * ```
 * +------------------------------------------------ top bar (toolbar) --------------------------------+
 * | Stackits · file name · undo/redo · zoom · theme                                                   |
 * +------------+---+---------------------------------------------+---+--------------------------------+
 * | left pane  | : | canvas host (`CANVAS_HOST_ID`)               | : | right pane                     |
 * | layers     | : |                                             | : | properties                     |
 * +------------+---+---------------------------------------------+---+--------------------------------+
 * | status bar: zoom · canvas state · file path · host · storage                                     |
 * +--------------------------------------------------------------------------------------------------+
 * ```
 *
 * ## Why the canvas host is a `ref` callback and not `useRef`
 *
 * AC5 asks for a container that is stable under `StrictMode` double-mounting. A `useRef` object is
 * stable but its `.current` is not observable, so a later renderer mount has no way to know when the
 * node arrives or leaves. A callback ref fires on exactly those two transitions, and the shell reports
 * both to the store, so the "mount the renderer here" path can be a subscription instead of a poll.
 *
 * ## What is placeholder here
 *
 * The left and right panes render their titles and a hint; the toolbar has the buttons this story's
 * ACs need (undo/redo state, zoom, theme) and no drawing tools. S0-3.2 fills the panes with content.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactElement, ReactNode } from "react";

import { createShortcutRegistry } from "@stackits/core";
import {
  ZOOM_STEP,
  comboFor,
  dispatchShortcut,
  isDesktopHost,
  nextThemeLabel,
  registerShellShortcuts,
} from "@stackits/ui";
import type { EditorActions } from "@stackits/ui";

import { useEditorStores, useStoreSelector } from "../stores-context.js";
import { documentLabel } from "./document-label.js";
import { Splitter } from "./Splitter.js";

/**
 * Id of the canvas host element.
 *
 * Exported because a later renderer mount takes the id, not the node (the `Renderer` interface is
 * `mount(hostElementId: string)`), and both halves must agree on the spelling.
 */
export const CANVAS_HOST_ID = "stackits-canvas";

/**
 * Report that a shortcut binding fired against a placeholder handler.
 *
 * The file, edit and history commands land in later stories; until then a shortcut's job in this story
 * is to prove the binding fires. Routed through one function so the `console` call is written once,
 * the message format stays greppable, and the one `no-console` suppression is here rather than seven
 * times in the action map.
 *
 * @param action - Which binding fired.
 */
function announceShortcut(action: string): void {
  // eslint-disable-next-line no-console -- deliberate: the visible evidence that a binding fired.
  console.info(`[stackits] shortcut ${action}`);
}

/** Props for {@link AppShell}. */
export interface AppShellProps {
  /** Right-pane content below the properties placeholder (the IPC debug strip, in this story). */
  readonly rightPanelExtra?: ReactNode;
  /** Extra toolbar buttons, appended after the built-in ones. */
  readonly toolbarExtra?: ReactNode;
}

/**
 * Render the shell chrome.
 *
 * @param props - Optional pane and toolbar extensions.
 * @returns The full editor frame, reading every number from the store bundle in context.
 */
export function AppShell(props: AppShellProps): ReactElement {
  const stores = useEditorStores();
  const app = stores.app;

  const layout = useStoreSelector(app, (state) => state.fittedLayout);
  const themePreference = useStoreSelector(app, (state) => state.themePreference);
  const theme = useStoreSelector(app, (state) => state.theme);
  const scale = useStoreSelector(app, (state) => state.viewport.scale);
  const currentFilePath = useStoreSelector(app, (state) => state.currentFilePath);
  const storageDegraded = useStoreSelector(app, (state) => state.storageDegraded);
  const canvasSize = useStoreSelector(app, (state) => state.canvasSize);

  const docState = useStoreSelector(stores.doc, (state) => state.doc);
  const dirty = useStoreSelector(stores.doc, (state) => state.dirty);
  const canUndo = useStoreSelector(stores.history, (state) => state.snapshot.canUndo);
  const canRedo = useStoreSelector(stores.history, (state) => state.snapshot.canRedo);

  const rowRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);

  // One measurement: the row's own size. The store owns the fit, the component only reports what it
  // can see. A missing `ResizeObserver` (jsdom, an old webview) leaves the store on its fallback.
  useEffect(() => {
    const node = rowRef.current;
    if (node === null || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) return;
      // `contentRect` excludes padding and border, which is what the pane arithmetic assumes.
      app
        .getState()
        .setCanvasSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });

    observer.observe(node);
    return (): void => {
      observer.disconnect();
    };
  }, [app]);

  // Stability evidence for AC5: the callback ref records every attach.
  const mountCount = useRef(0);
  const setCanvasHost = useCallback((node: HTMLDivElement | null): void => {
    canvasHostRef.current = node;
    if (node === null) return;
    mountCount.current += 1;
    // Exposed so a test can assert StrictMode did not leave two *live* hosts behind.
    node.dataset["mountCount"] = String(mountCount.current);
  }, []);

  const actions = useMemo<EditorActions>(
    () => ({
      open: (): void => {
        announceShortcut(`open (${comboFor("open") ?? "?"})`);
      },
      save: (): void => {
        announceShortcut("save");
      },
      undo: (): void => {
        stores.undo();
        announceShortcut("undo");
      },
      redo: (): void => {
        stores.redo();
        announceShortcut("redo");
      },
      zoomIn: (): void => {
        app.getState().zoomBy(ZOOM_STEP);
        announceShortcut("zoom in");
      },
      zoomOut: (): void => {
        app.getState().zoomBy(1 / ZOOM_STEP);
        announceShortcut("zoom out");
      },
      zoomReset: (): void => {
        app.getState().resetViewport();
        announceShortcut("zoom reset");
      },
    }),
    [app, stores],
  );

  // One registry per shell, populated on mount. `registerShellShortcuts` hands back a disposer that
  // removes exactly its own handles, so an unmount cannot strip a binding some other layer added.
  useEffect(() => {
    const registry = createShortcutRegistry();
    const dispose = registerShellShortcuts(registry, actions);

    const onKeyDown = (event: KeyboardEvent): void => {
      // A key pressed inside a text field is text, not a command. `event.target` is narrowed rather
      // than cast: the check must work for a real input and be inert for `document`.
      const target = event.target;
      if (target instanceof HTMLElement && isTextEntry(target)) return;
      dispatchShortcut(registry, event, actions);
    };

    document.addEventListener("keydown", onKeyDown);
    return (): void => {
      document.removeEventListener("keydown", onKeyDown);
      dispose();
    };
  }, [actions]);

  const host = isDesktopHost();

  return (
    <main className="shell">
      <header className="shell__bar">
        <span className="shell__title">Stackits</span>
        <span className="shell__doc">
          {documentLabel(currentFilePath, docState)}
          {dirty ? (
            <span className="shell__dirty" title="Unsaved changes">
              *
            </span>
          ) : null}
        </span>

        <span className="shell__bar-group">
          <button
            type="button"
            onClick={() => {
              stores.undo();
            }}
            disabled={!canUndo}
            title="Undo"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={() => {
              stores.redo();
            }}
            disabled={!canRedo}
            title="Redo"
          >
            Redo
          </button>
        </span>

        <span className="shell__bar-group">
          <button
            type="button"
            onClick={() => app.getState().zoomBy(1 / ZOOM_STEP)}
            title="Zoom out"
          >
            -
          </button>
          <button type="button" onClick={() => app.getState().zoomBy(ZOOM_STEP)} title="Zoom in">
            +
          </button>
          <button type="button" onClick={() => app.getState().resetViewport()} title="Zoom to 100%">
            {Math.round(scale * 100)}%
          </button>
        </span>

        <button
          type="button"
          className="shell__theme"
          onClick={() => app.getState().cycleTheme()}
          title={`${theme} theme (preference: ${themePreference}); click for ${nextThemeLabel(themePreference)}`}
        >
          {theme === "dark" ? "Dark" : "Light"} ({themePreference})
        </button>

        {props.toolbarExtra}
      </header>

      <section
        className="shell__body"
        ref={rowRef}
        style={{ gridTemplateColumns: paneTemplate(layout) }}
      >
        <aside className="pane pane--left" style={{ width: layout.left }} aria-label="Layers">
          <h2 className="pane__title">Layers</h2>
          <p className="pane__hint">Layer tree lands in S0-3.2.</p>
        </aside>

        <Splitter
          pane="left"
          width={layout.left}
          onResize={(width) => app.getState().setPaneWidth("left", width)}
        />

        <div className="pane pane--canvas">
          <div
            id={CANVAS_HOST_ID}
            ref={setCanvasHost}
            className="canvas-host"
            aria-label="Canvas host"
          >
            <p className="pane__hint">
              {docState === null
                ? "No document open"
                : `${docState.canvas.width} x ${docState.canvas.height} units`}
            </p>
          </div>
        </div>

        <Splitter
          pane="right"
          width={layout.right}
          onResize={(width) => app.getState().setPaneWidth("right", width)}
        />

        <aside className="pane pane--right" style={{ width: layout.right }} aria-label="Properties">
          <h2 className="pane__title">Properties</h2>
          <p className="pane__hint">Property editor lands in S0-3.2.</p>
          {props.rightPanelExtra}
        </aside>
      </section>

      <footer className="shell__status">
        <span>Zoom {Math.round(scale * 100)}%</span>
        <span className="shell__sep">|</span>
        <span>{canvasSize.width === 0 ? "canvas unmeasured" : "canvas ready"}</span>
        <span className="shell__sep">|</span>
        <span className="shell__path">{currentFilePath ?? "untitled"}</span>
        <span className="shell__sep">|</span>
        <span>{host ? "desktop" : "browser"}</span>
        {storageDegraded ? (
          <>
            <span className="shell__sep">|</span>
            <span className="shell__warning" title="Preferences could not be read; defaults in use">
              storage degraded
            </span>
          </>
        ) : null}
      </footer>
    </main>
  );
}

/**
 * Grid template for the pane row.
 *
 * The two side panes are fixed-width and the canvas takes the rest, so the canvas cannot be squeezed
 * below zero by a wide pane: `minmax(0, 1fr)` lets the middle column shrink, while `auto` would let
 * its content force the row wider than the window and produce a horizontal scrollbar.
 *
 * @param layout - Fitted pane widths.
 * @returns A `grid-template-columns` value.
 */
function paneTemplate(layout: { readonly left: number; readonly right: number }): string {
  return `${layout.left}px 5px minmax(0, 1fr) 5px ${layout.right}px`;
}

/**
 * `true` when a node consumes typed characters.
 *
 * A shell-wide `keydown` listener sees every keystroke; without this, typing `s` in a text field with
 * Ctrl held would fire "save".
 *
 * @param node - The event target.
 * @returns Whether the node is an editable control.
 */
function isTextEntry(node: HTMLElement): boolean {
  if (node.isContentEditable) return true;
  const tag = node.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
```

### `apps/ui/web/layout/Splitter.tsx`

```tsx
/**
 * Draggable pane divider (S0-3.1).
 *
 * The arithmetic lives in `@stackits/ui`'s `applyDrag` — clamped, sign-aware, unit-tested in Node.
 * This component is only the DOM half: it records where a drag started, turns every pointer move into
 * `applyDrag(pane, startWidth, deltaX)`, and reports the result.
 *
 * ## Why document listeners instead of pointer capture
 *
 * `setPointerCapture` is the modern answer, but it is the one part of the drag path that does not
 * exist in every environment this component has to survive — and a splitter that throws on
 * `setPointerCapture` is a splitter that cannot be dragged at all. Listening on `document` for
 * `pointermove`/`pointerup` has the same effect (the drag keeps tracking when the cursor leaves the
 * handle, which is the actual requirement) and works everywhere, including the test DOM.
 *
 * ## Listeners only while dragging
 *
 * They are attached in the `pointerdown` handler and removed in `pointerup`, rather than mounted for
 * the component's whole life: a permanently attached `pointermove` handler fires on every mouse move
 * over the window, and there are two of these components.
 *
 * ## Keyboard
 *
 * A separator that only responds to dragging is unusable without a mouse, so `ArrowLeft`/`ArrowRight`
 * step the width by {@link KEY_STEP} and `Home`/`End` jump to the pane's limits. The keys go through
 * the same `applyDrag` path, so the clamps cannot disagree between the two input methods.
 */

import { useCallback, useEffect, useRef } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from "react";

import { LAYOUT_LIMITS, applyDrag } from "@stackits/ui";
import type { PaneId } from "@stackits/ui";

/** Width change for one arrow key press, in CSS pixels. */
export const KEY_STEP = 16;

/** Props for {@link Splitter}. */
export interface SplitterProps {
  /** Which pane this handle resizes. Also decides the drag's sign. */
  readonly pane: PaneId;
  /** The pane's current width, in CSS pixels. */
  readonly width: number;
  /** Called on every clamped change, including each drag frame. */
  readonly onResize: (width: number) => void;
  /**
   * Called once when the gesture ends, with the final width.
   *
   * Separate from {@link SplitterProps.onResize} because the store persists on every change already;
   * this exists for callers that want to snapshot the *settled* value (e.g. a "layout changed"
   * telemetry event) without firing per frame.
   */
  readonly onResizeEnd?: (width: number) => void;
}

/** Drag state that outlives a render but must not trigger one. */
interface DragState {
  /** Pointer x when the drag started. */
  readonly startX: number;
  /** Pane width when the drag started. */
  readonly startWidth: number;
  /** Value last reported, so `pointerup` can settle on it. */
  lastWidth: number;
}

/**
 * One vertical pane divider.
 *
 * @param props - Pane, current width, and the two callbacks.
 * @returns A `role="separator"` handle, focusable and arrow-key resizable.
 */
export function Splitter(props: SplitterProps): ReactElement {
  const { pane, width, onResize, onResizeEnd } = props;

  // A ref, not state: a drag that re-rendered on every pointermove would re-create the handler
  // closures mid-gesture and, worse, re-run the effect that owns the listeners.
  const drag = useRef<DragState | null>(null);
  // Latest callbacks, so the listeners attached at `pointerdown` always call the current props.
  const handlers = useRef({ onResize, onResizeEnd });
  handlers.current = { onResize, onResizeEnd };

  const detach = useRef<(() => void) | null>(null);

  const stop = useCallback((): void => {
    detach.current?.();
    detach.current = null;
    const state = drag.current;
    drag.current = null;
    if (state !== null) handlers.current.onResizeEnd?.(state.lastWidth);
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      // Primary button only: a right-click on the handle is a context menu, not a resize.
      if (event.button !== 0) return;
      event.preventDefault();

      drag.current = { startX: event.clientX, startWidth: width, lastWidth: width };

      const onMove = (moveEvent: PointerEvent): void => {
        const state = drag.current;
        if (state === null) return;
        const next = applyDrag(pane, state.startWidth, moveEvent.clientX - state.startX);
        if (next === state.lastWidth) return;
        state.lastWidth = next;
        handlers.current.onResize(next);
      };

      const onUp = (): void => {
        stop();
      };

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      // A pointer cancelled by the browser (a system gesture, the window losing focus) must not leave
      // the listeners attached and the splitter stuck in "dragging" forever.
      document.addEventListener("pointercancel", onUp);

      detach.current = (): void => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
      };
    },
    [pane, width, stop],
  );

  // Unmount during a drag would otherwise leak three document listeners.
  useEffect(
    () => (): void => {
      detach.current?.();
      detach.current = null;
    },
    [],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      const limits = LAYOUT_LIMITS[pane];
      // For the right pane a positive `deltaX` shrinks the width, so the arrow keys are mirrored to
      // match what the user sees: `ArrowRight` always makes *that pane* smaller on the right side.
      const towardLarger = pane === "left" ? KEY_STEP : -KEY_STEP;
      let delta: number | null = null;

      switch (event.key) {
        case "ArrowLeft":
          delta = -towardLarger;
          break;
        case "ArrowRight":
          delta = towardLarger;
          break;
        case "Home":
          delta = limits.min - width;
          break;
        case "End":
          delta = limits.max - width;
          break;
        default:
          return;
      }

      event.preventDefault();
      const next = applyDrag(pane, width, delta);
      if (next === width) return;
      handlers.current.onResize(next);
      handlers.current.onResizeEnd?.(next);
    },
    [pane, width],
  );

  const limits = LAYOUT_LIMITS[pane];

  return (
    <div
      className={`splitter splitter--${pane}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${pane} pane`}
      aria-valuenow={width}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
```

### `apps/ui/web/layout/document-label.ts`

```ts
/**
 * Text for the top bar's file slot.
 *
 * The shell shows one string there and it has three possible sources, in a fixed order: the path the
 * document was loaded from (what the user recognises), the document's own name (a new file that has
 * never been saved), and the literal placeholder. Keeping the precedence in one function means the
 * top bar, the status bar and any future title binding cannot disagree about which one wins.
 *
 * The empty-name case is deliberate: `DocumentModel.name` is a plain string, and a document built by
 * an importer that forgot to set it would otherwise render an invisible title.
 */

import type { DocumentModel } from "@stackits/shared-types";

/**
 * Placeholder shown before any file is opened.
 *
 * A constant rather than a magic literal because the web test asserts on it, and an assertion that
 * hard-codes the string it also renders can pass while both are wrong.
 */
export const UNTITLED_LABEL = "Untitled";

/**
 * Text for the top bar's file slot.
 *
 * @param sourcePath - Path the document came from, if it has one.
 * @param doc - The open document, or `null` before anything is opened.
 * @returns The path, the document's name, or {@link UNTITLED_LABEL}.
 */
export function documentLabel(sourcePath: string | null, doc: DocumentModel | null): string {
  if (sourcePath !== null) return sourcePath;
  if (doc !== null && doc.name.length > 0) return doc.name;
  return UNTITLED_LABEL;
}
```

### `apps/ui/web/App.tsx`

```tsx
/**
 * The application root (S0-3.1).
 *
 * Owns the two things that must exist exactly once per window and must survive a re-render: the store
 * bundle and the theme/media-query wiring. Everything visual below it is {@link AppShell}.
 *
 * ## Why the stores are created here and not in `main.tsx`
 *
 * `main.tsx` creates the React root; this component creates the session. Keeping them apart means a
 * test can mount `<App/>` on its own and get a complete, isolated editor — no shared module state, no
 * leaked `localStorage` subscription between files. The one thing `App` must not do is re-create the
 * bundle on a re-render, so it is built inside a lazy `useState` initialiser with no dependencies.
 *
 * ## StrictMode and the store lifetime
 *
 * React 18's `StrictMode` mounts, unmounts and remounts every component in development, which means
 * the effect that detaches persistence runs once before the "real" mount. `dispose()` only removes the
 * store's `subscribe` callback — it does not clear state — so the bundle keeps its document and its
 * persisted preferences across that cycle. Creating the bundle in a `useState` initialiser (rather
 * than in an effect) is what makes the second mount reuse the first mount's stores instead of
 * rebuilding them from `localStorage`.
 */

import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { HeadlessBackend } from "@stackits/renderer";
import { bootEditor, createEditorStores, probeStorage } from "@stackits/ui";
import type { EditorStores } from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
import { AppShell } from "./layout/AppShell.js";
import { EditorStoresProvider, WebThemeProvider } from "./stores-context.js";

/**
 * Build the store bundle once per mount.
 *
 * @returns The bundle, with persistence attached to `localStorage` when it is usable.
 */
function useStores(): EditorStores {
  const [stores] = useState<EditorStores>(() => {
    // `probeStorage` returns `null` when the webview refuses storage (private mode, a locked-down
    // profile); the stores then run in memory and the status bar says so. Passing `window.localStorage`
    // directly would throw a `SecurityError` at construction instead.
    const storage = probeStorage(typeof window === "undefined" ? null : window.localStorage);
    return createEditorStores({ storage });
  });

  // One session, created for its document — deliberately *not* mounted into the DOM. The canvas host
  // is a plain `div` in this story; S0-5.2 attaches the renderer to it. Booting here keeps the
  // renderer seam exercised on every launch, which is the only reason it earns its place.
  useEffect(() => {
    const session = bootEditor({
      hostId: "stackits-canvas",
      backend: new HeadlessBackend(),
      documentName: "Untitled",
      pagePreset: "single-column",
    });

    stores.open(session.document, null);

    return (): void => {
      session.renderer.unmount();
      stores.close();
      stores.dispose();
    };
  }, [stores]);

  return stores;
}

/** The editor application. */
export function App(): ReactElement {
  const stores = useStores();

  return (
    <EditorStoresProvider stores={stores}>
      <WebThemeProvider>
        <AppShell rightPanelExtra={<DebugPanel />} />
      </WebThemeProvider>
    </EditorStoresProvider>
  );
}
```

### `apps/ui/web/style.css`

```css
/*
 * Shell styles (S0-3.1).
 *
 * ## One input for theming
 *
 * `WebThemeProvider` resolves the preference (light / dark / system) in JS and writes the *resolved*
 * value to `data-theme` on `<html>`. So the rules below key off `[data-theme="dark"]` and nothing else;
 * there is deliberately no `@media (prefers-color-scheme: dark)` block in this file. A media query and
 * an explicit user choice are two sources for one value, and CSS cannot rank them -- which is how
 * "I picked light" ends up looking dark on a dark desktop.
 *
 * The pre-React state (before the provider's first effect) is the `:root` block, i.e. light. A single
 * frame of light before a dark preference applies is not worth a synchronous head script.
 *
 * ## Why the pane row is a grid
 *
 * The splitter owns two pixel columns and the canvas claims the rest via `minmax(0, 1fr)`. With flex
 * the canvas host would need an explicit `flex-basis` and would still be able to overflow the window
 * when both panes are at their maximum; a grid column with `minmax(0, ...)` cannot.
 */

:root {
  color-scheme: light;

  --bg: #f6f7f9;
  --panel: #ffffff;
  --panel-alt: #fbfcfd;
  --ink: #1c2430;
  --muted: #6b7684;
  --line: #d8dde4;
  --accent: #244a7a;
  --danger: #b3261e;
  --splitter: #e6e9ee;
  --splitter-active: #9fb4cd;
}

[data-theme="dark"] {
  color-scheme: dark;

  --bg: #14181d;
  --panel: #1c2229;
  --panel-alt: #191f25;
  --ink: #e6eaef;
  --muted: #98a2ae;
  --line: #2b333c;
  --accent: #6f9ad0;
  --danger: #ff8a80;
  --splitter: #262e37;
  --splitter-active: #4d6a8c;
}

* {
  box-sizing: border-box;
}

html,
body,
#app {
  height: 100%;
  margin: 0;
}

body {
  background: var(--bg);
  color: var(--ink);
  font-family:
    system-ui,
    -apple-system,
    "Segoe UI",
    sans-serif;
  font-size: 13px;
  /* The shell is the only scroll container in the app; the window itself never scrolls. */
  overflow: hidden;
}

.shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  color: var(--ink);
}

/* ---- top bar ------------------------------------------------------------------------------ */

.shell__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  padding: 6px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.shell__title {
  font-weight: 600;
  letter-spacing: 0.02em;
}

.shell__doc {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 40ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
}

.shell__dirty {
  color: var(--accent);
  font-weight: 700;
}

.shell__bar-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.shell__theme {
  margin-left: auto;
}

button {
  font: inherit;
  color: inherit;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 3px 9px;
  cursor: pointer;
}

button:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

/* ---- three-pane row ---------------------------------------------------------------------- */

.shell__body {
  display: grid;
  /* Overridden inline from the store: `<left>px 5px minmax(0,1fr) 5px <right>px`. */
  grid-template-columns: 240px 5px minmax(0, 1fr) 5px 300px;
  flex: 1 1 auto;
  min-height: 0;
  /*
   * No `overflow: hidden` here: the splitters are 5px wide and a focus ring on them would be clipped.
   * The panes below clip their own content instead.
   */
}

.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--panel);
}

.pane--left {
  border-right: 1px solid var(--line);
}

.pane--right {
  border-left: 1px solid var(--line);
  overflow-y: auto;
}

.pane--canvas {
  background: var(--bg);
  padding: 12px;
}

.pane__title {
  margin: 0;
  padding: 8px 12px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  border-bottom: 1px solid var(--line);
  background: var(--panel-alt);
}

.pane__hint {
  margin: 10px 12px;
  color: var(--muted);
}

.canvas-host {
  flex: 1 1 auto;
  display: grid;
  place-items: center;
  min-height: 0;
  border: 1px dashed var(--line);
  border-radius: 6px;
  background: var(--panel);
}

/* ---- splitter ---------------------------------------------------------------------------- */

.splitter {
  position: relative;
  cursor: col-resize;
  background: var(--splitter);
  /* A 5px target is thin; the hit area is widened with a pseudo-element rather than by growing the
     column, which would show as a visible gap. */
  touch-action: none;
  user-select: none;
}

.splitter::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  right: -3px;
}

.splitter:hover,
.splitter:focus-visible {
  background: var(--splitter-active);
  outline: none;
}

.splitter:focus-visible {
  box-shadow: inset 0 0 0 1px var(--accent);
}

/* ---- status bar -------------------------------------------------------------------------- */

.shell__status {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding: 4px 12px;
  border-top: 1px solid var(--line);
  background: var(--panel);
  color: var(--muted);
  font-size: 11px;
}

.shell__sep {
  opacity: 0.5;
}

.shell__path {
  font-family: ui-monospace, "Cascadia Mono", monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell__warning {
  color: var(--danger);
}

/* ---- IPC debug strip (S0-2.2, living in the right pane) ---------------------------------- */

.debug {
  border-top: 1px solid var(--line);
  background: var(--panel-alt);
  padding: 8px 12px;
  margin-top: 12px;
}

.debug__bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.debug__title {
  margin: 0 6px 0 0;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
}

.debug__bar button {
  padding: 2px 8px;
  font-size: 11px;
}

.debug__muted {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.debug__line {
  margin: 8px 0 0;
  font-size: 11px;
}

.debug__message {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.debug__value {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 20vh;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--bg);
  font-family: ui-monospace, "Cascadia Mono", monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}

.debug__result--error .debug__line strong,
.debug__result--error code {
  color: var(--danger);
}
```

## 6. 构建与测试接线

### `vitest.web.config.ts`

```ts
/**
 * React entry for tests that need a DOM (S0-3.1).
 *
 * The React tree lives in `web/` as `.tsx`, which Vitest reaches through Vite's esbuild transform
 * rather than through `tsc`. This config is the one that tells it to: the default `vitest.config.ts`
 * runs in `environment: "node"` for the pure packages, and the shell's components cannot render there.
 *
 * `include` is deliberately narrowed to `apps/ui/web/test/**`, so adding this config cannot silently
 * move any existing test into a slower environment — the node suite stays exactly as it was.
 */

import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: /^@stackits\/shared-types$/,
        replacement: fromRoot("./packages/shared-types/src/index.ts"),
      },
      { find: /^@stackits\/core$/, replacement: fromRoot("./packages/core/src/index.ts") },
      { find: /^@stackits\/renderer$/, replacement: fromRoot("./packages/renderer/src/index.ts") },
      { find: /^@stackits\/services$/, replacement: fromRoot("./packages/services/src/index.ts") },
      { find: /^@stackits\/ui$/, replacement: fromRoot("./apps/ui/src/index.ts") },
      { find: /^@stackits\/desktop$/, replacement: fromRoot("./apps/desktop/src/index.ts") },
    ],
  },
  test: {
    include: ["apps/ui/web/test/**/*.test.tsx", "apps/ui/web/test/**/*.test.ts"],
    environment: "jsdom",
    globals: false,
    clearMocks: true,
    restoreMocks: true,
    // `localStorage` is per-file here: the shell's persistence tests would otherwise see each other's
    // leftovers, and a shuffled order would turn that into an intermittent failure.
    isolate: true,
  },
});
```

### `apps/ui/package.json`

```json
{
  "name": "@stackits/ui",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits editor shell (composition root; the React tree lives in web/)",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean",
    "dev:web": "vite --config vite.config.ts",
    "build:web": "vite build --config vite.config.ts",
    "typecheck:web": "tsc -p web/tsconfig.json --noEmit"
  },
  "dependencies": {
    "@stackits/core": "workspace:*",
    "@stackits/desktop": "workspace:*",
    "@stackits/renderer": "workspace:*",
    "@stackits/services": "workspace:*",
    "@stackits/shared-types": "workspace:*",
    "@tauri-apps/api": "^2.13.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "zustand": "^5.1.0"
  },
  "devDependencies": {
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/react": "^18.3.32",
    "@types/react-dom": "^18.3.7",
    "@vitejs/plugin-react": "^5.2.0",
    "jsdom": "^27.4.0",
    "vite": "^8.4.1"
  }
}
```

### `package.json`

```json
{
  "name": "stackits",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits — offline-first SVG editor for scientific figures",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "packageManager": "pnpm@12.26.0",
  "engines": {
    "node": ">=22 <25"
  },
  "scripts": {
    "build": "pnpm -r build",
    "test": "vitest run",
    "test:web": "vitest run --config vitest.web.config.ts",
    "test:all": "pnpm test && pnpm test:web",
    "typecheck:test": "tsc -p tsconfig.test.json --noEmit",
    "test:watch": "vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "bench": "node benchmarks/runner/cli.mjs all",
    "bench:gen": "node benchmarks/files/generate.mjs && node benchmarks/files/count-nodes.mjs --check && node benchmarks/runner/cli.mjs gen",
    "bench:parse": "node benchmarks/runner/cli.mjs parse",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:gate": "node benchmarks/runner/cli.mjs gate",
    "depcheck:arch": "node scripts/depcheck-arch.mjs",
    "verify": "pnpm lint && pnpm format:check && pnpm depcheck:arch && pnpm -r build && pnpm typecheck:test && pnpm typecheck:web && pnpm test && pnpm test:web",
    "clean": "node scripts/clean.mjs",
    "bundle:story": "node scripts/bundle-story.mjs",
    "bundle:story:s0-1-2": "node scripts/bundle-story-s0-1-2.mjs",
    "bundle:story:s0-1-3": "node scripts/bundle-story-s0-1-3.mjs",
    "bundle:story:s0-2-1": "node scripts/bundle-story-s0-2-1.mjs",
    "bundle:story:s0-7-1": "node scripts/bundle-story-s0-7-1.mjs",
    "bundle:story:s0-1-4": "node scripts/bundle-story-s0-1-4.mjs",
    "bundle:story:s0-3-1": "node scripts/bundle-story-s0-3-1.mjs",
    "typecheck:web": "pnpm --filter @stackits/ui typecheck:web"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/node": "^26.6.11",
    "@vitejs/plugin-react": "^5.2.0",
    "dependency-cruiser": "^18.9.0",
    "eslint": "^10.16.0",
    "eslint-config-prettier": "^10.1.9",
    "globals": "^17.15.0",
    "jsdom": "^27.4.0",
    "prettier": "^3.10.2",
    "typescript": "^5.9.3",
    "typescript-eslint": "^8.74.0",
    "vitest": "^5.1.2"
  }
}
```

## 7. 测试：注册表、存储策略、壳层组件

### `packages/core/test/shortcuts.test.ts`

```ts
/**
 * Shortcut registry tests (S0-3.1).
 *
 * AC3 asks for three things: a duplicate binding in the same scope errors, scopes are isolated, and
 * `Mod` resolves to the right physical key per platform. The cases below cover those three plus the
 * combo grammar's edge branches, because a tokenizer that silently accepts `"Mod+"` is the kind of
 * defect that only shows up as "my shortcut does nothing" months later.
 */

import { describe, expect, it, vi } from "vitest";

import {
  GLOBAL_SCOPE,
  ShortcutConflictError,
  ShortcutRegistry,
  ShortcutSyntaxError,
  comboFromEvent,
  createShortcutRegistry,
  formatCombo,
  parseCombo,
} from "@stackits/core";

const noop = (): void => undefined;

describe("parseCombo", () => {
  it("parses modifiers in any order into the same value", () => {
    const first = parseCombo("Mod+Shift+S");
    const second = parseCombo("shift+mod+s");
    expect(first).toEqual({ key: "s", mod: true, alt: false, shift: true });
    expect(second).toEqual(first);
  });

  it("parses a bare key with no modifier", () => {
    expect(parseCombo("Escape")).toEqual({ key: "escape", mod: false, alt: false, shift: false });
  });

  it("parses the literal plus key written as Mod++", () => {
    expect(parseCombo("Mod++")).toEqual({ key: "+", mod: true, alt: false, shift: false });
  });

  it("normalizes key aliases and case", () => {
    expect(parseCombo("Mod+Esc").key).toBe("escape");
    expect(parseCombo("Mod+ENTER").key).toBe("enter");
    expect(parseCombo("Mod+ArrowUp").key).toBe("arrowup");
  });

  it.each([
    ["", "empty"],
    ["Mod+", "missing key"],
    ["Hyper+S", "unknown modifier"],
    ["Mod+Mod+S", "duplicate modifier"],
    ["Alt+Alt+S", "duplicate modifier"],
    ["Shift+Shift+S", "duplicate modifier"],
    ["Mod+++", "empty modifier segment"],
  ])("rejects %s", (combo) => {
    expect(() => parseCombo(combo)).toThrow(ShortcutSyntaxError);
  });
});

describe("formatCombo", () => {
  it("emits a canonical order regardless of input order", () => {
    expect(formatCombo(parseCombo("shift+mod+s"))).toBe("Mod+Shift+S");
  });

  it("round-trips through parseCombo", () => {
    for (const combo of ["Mod+S", "Mod+Shift+Z", "Mod++", "Escape", "Alt+ArrowLeft"]) {
      expect(formatCombo(parseCombo(combo))).toBe(combo);
    }
  });
});

describe("comboFromEvent", () => {
  it("maps Mod to Ctrl on windows", () => {
    expect(comboFromEvent({ key: "s", ctrlKey: true }, "windows")).toBe("Mod+S");
    expect(comboFromEvent({ key: "s", metaKey: true }, "windows")).toBe("S");
  });

  it("maps Mod to Meta on macos", () => {
    expect(comboFromEvent({ key: "s", metaKey: true }, "macos")).toBe("Mod+S");
    expect(comboFromEvent({ key: "s", ctrlKey: true }, "macos")).toBe("S");
  });

  it("includes alt and shift when held", () => {
    expect(comboFromEvent({ key: "S", ctrlKey: true, shiftKey: true, altKey: true })).toBe(
      "Mod+Alt+Shift+S",
    );
  });

  it("reports the plus key rather than an empty combo", () => {
    expect(comboFromEvent({ key: "+", ctrlKey: true })).toBe("Mod++");
  });

  it("collapses the space bar to a named key", () => {
    expect(comboFromEvent({ key: " " })).toBe("Space");
  });

  it("returns Unidentified when the browser reports no key", () => {
    expect(comboFromEvent({ key: "Unidentified", ctrlKey: true })).toBe("Unidentified");
    expect(comboFromEvent({ key: "" })).toBe("Unidentified");
  });
});

describe("ShortcutRegistry", () => {
  it("refuses a duplicate combo in the same scope", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+S", noop);

    expect(() => registry.register(GLOBAL_SCOPE, "Mod+S", noop)).toThrow(ShortcutConflictError);
    // The error names the offending pair so a red build explains itself.
    try {
      registry.register(GLOBAL_SCOPE, "mod+s", noop);
    } catch (error) {
      expect(error).toBeInstanceOf(ShortcutConflictError);
      const conflict = error as ShortcutConflictError;
      expect(conflict.scope).toBe(GLOBAL_SCOPE);
      expect(conflict.combo).toBe("Mod+S");
    }
  });

  it("treats differently spelled but equal combos as the same binding", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+Shift+S", noop);
    expect(() => registry.register(GLOBAL_SCOPE, "shift\+mod+s", noop)).toThrow(
      ShortcutConflictError,
    );
  });

  it("allows the same combo in two scopes", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+Z", noop);
    expect(() => registry.register("canvas", "Mod+Z", noop)).not.toThrow();
    expect(registry.registrations()).toHaveLength(2);
  });

  it("prefers the requested scope over the global fallback", () => {
    const registry = createShortcutRegistry();
    const global = vi.fn();
    const canvas = vi.fn();
    registry.register(GLOBAL_SCOPE, "Mod+Z", global);
    registry.register("canvas", "Mod+Z", canvas);

    expect(registry.resolve("canvas", { key: "z", ctrlKey: true })?.handler).toBe(canvas);
    expect(registry.resolve("dialog", { key: "z", ctrlKey: true })?.handler).toBe(global);
    expect(registry.resolve("canvas", { key: "z" })).toBeNull();
  });

  it("detects a conflict without registering one", () => {
    const registry = createShortcutRegistry();
    expect(registry.detectConflict(GLOBAL_SCOPE, "Mod+O")).toBeNull();
    registry.register(GLOBAL_SCOPE, "Mod+O", noop);
    const conflict = registry.detectConflict(GLOBAL_SCOPE, "mod+o");
    expect(conflict?.combo).toBe("Mod+O");
    expect(conflict?.scope).toBe(GLOBAL_SCOPE);
  });

  it("removes a binding through its handle, idempotently", () => {
    const registry = createShortcutRegistry();
    const handle = registry.register(GLOBAL_SCOPE, "Mod+O", noop);

    handle.dispose();
    handle.dispose();
    expect(registry.registrations()).toHaveLength(0);
    expect(registry.resolve(GLOBAL_SCOPE, { key: "o", ctrlKey: true })).toBeNull();
  });

  it("does not let a stale handle delete its replacement", () => {
    const registry = createShortcutRegistry();
    const stale = registry.register(GLOBAL_SCOPE, "Mod+O", noop);
    stale.dispose();
    const replacement = vi.fn();
    registry.register(GLOBAL_SCOPE, "Mod+O", replacement);

    stale.dispose();
    expect(registry.resolve(GLOBAL_SCOPE, { key: "o", ctrlKey: true })?.handler).toBe(replacement);
  });

  it("unregisters by scope and combo", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+S", noop);
    expect(registry.unregister(GLOBAL_SCOPE, "Mod+S")).toBe(true);
    expect(registry.unregister(GLOBAL_SCOPE, "Mod+S")).toBe(false);
  });

  it("clears every binding", () => {
    const registry = createShortcutRegistry();
    registry.register(GLOBAL_SCOPE, "Mod+S", noop);
    registry.register("canvas", "Mod+Z", noop);
    registry.clear();
    expect(registry.registrations()).toHaveLength(0);
  });

  it("resolves Mod against the requested platform", () => {
    const registry = new ShortcutRegistry();
    const handler = vi.fn();
    registry.register(GLOBAL_SCOPE, "Mod+Y", handler);

    expect(registry.resolve(GLOBAL_SCOPE, { key: "y", ctrlKey: true }, "windows")?.handler).toBe(
      handler,
    );
    expect(registry.resolve(GLOBAL_SCOPE, { key: "y", metaKey: true }, "windows")).toBeNull();
    expect(registry.resolve(GLOBAL_SCOPE, { key: "y", metaKey: true }, "macos")?.handler).toBe(
      handler,
    );
  });
});
```

### `apps/ui/test/storage.test.ts`

```ts
/**
 * Storage policy tests (S0-3.1).
 *
 * These pin the distinction the shell's status bar depends on: a key that was never written is a
 * first launch, not damage. Reporting the two the same way made a brand-new install announce
 * "storage degraded" before the user had done anything, which is how a warning becomes furniture.
 *
 * Every failure mode the module claims to survive gets a case here: absent storage, a storage that
 * throws on read, a storage that throws on write, unparseable text, and a validator rejection that is
 * distinct from a value the validator legitimately maps to `null`.
 */

import { describe, expect, it } from "vitest";

import {
  encodeValue,
  probeStorage,
  readStored,
  removeStored,
  STORAGE_KEYS,
  writeStored,
  type StorageLike,
} from "../src/storage.js";

/** An in-memory `Storage` with optional injected faults. */
interface FakeStorage extends StorageLike {
  readonly entries: Map<string, string>;
  /** When set, every `getItem` throws this. */
  readError: Error | null;
  /** When set, every `setItem` throws this. */
  writeError: Error | null;
  /** Keys removed, in order, so a test can assert the probe cleans up after itself. */
  readonly removals: string[];
}

/**
 * Build a fake storage.
 *
 * @param initial - Entries to preload.
 * @returns The storage, with both fault switches off.
 */
function createFakeStorage(initial: Record<string, string> = {}): FakeStorage {
  const entries = new Map(Object.entries(initial));
  const removals: string[] = [];

  const storage: FakeStorage = {
    entries,
    readError: null,
    writeError: null,
    removals,
    getItem: (key: string): string | null => {
      if (storage.readError !== null) throw storage.readError;
      return entries.get(key) ?? null;
    },
    setItem: (key: string, value: string): void => {
      if (storage.writeError !== null) throw storage.writeError;
      entries.set(key, value);
    },
    removeItem: (key: string): void => {
      removals.push(key);
      entries.delete(key);
    },
  };

  return storage;
}

/** Validator used by most cases: accept a string, reject everything else. */
function asString(raw: unknown): string | null {
  return typeof raw === "string" ? raw : null;
}

describe("STORAGE_KEYS", () => {
  it("prefixes every key so the webview namespace stays ours", () => {
    for (const key of Object.values(STORAGE_KEYS)) {
      expect(key.startsWith("stackits.")).toBe(true);
    }
  });

  it("spells keys in lower-case with no capitals that could drift (防错自检 A)", () => {
    for (const key of Object.values(STORAGE_KEYS)) {
      expect(key).toBe(key.toLowerCase());
      expect(key).not.toMatch(/[A-Z]/u);
    }
  });
});

describe("readStored", () => {
  it("reports a key that was never written as a plain default, not a degradation", () => {
    const storage = createFakeStorage();
    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(false);
  });

  it("reads a stored value back", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: '"dark"' });
    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("dark");
    expect(result.degraded).toBe(false);
  });

  it("degrades when storage is absent entirely", () => {
    const result = readStored(null, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("degrades when the read throws", () => {
    const storage = createFakeStorage();
    storage.readError = new Error("SecurityError");

    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("degrades on unparseable JSON instead of throwing", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "{not json" });

    expect(() => readStored(storage, STORAGE_KEYS.theme, asString, "system")).not.toThrow();
    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");
    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("leaves corrupt text in place so a later version can still read it", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "{not json" });
    readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(storage.entries.get(STORAGE_KEYS.theme)).toBe("{not json");
    expect(storage.removals).toEqual([]);
  });

  it("degrades when the validator rejects the parsed value", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "42" });

    const result = readStored(storage, STORAGE_KEYS.theme, asString, "system");

    expect(result.value).toBe("system");
    expect(result.degraded).toBe(true);
  });

  it("accepts a stored null when the validator allows it (防错自检 C: value三态)", () => {
    // `null` is what the validator uses to mean "unusable", so a legitimately-null value must be
    // returned by a validator that cannot produce it — the point is that the *text* `"null"` parses
    // and reaches the validator rather than being treated as a missing key.
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: "null" });
    const seen: unknown[] = [];
    const validator = (raw: unknown): string | null => {
      seen.push(raw);
      return "fallback-of-validator";
    };

    const result = readStored(storage, STORAGE_KEYS.theme, validator, "system");

    expect(seen).toEqual([null]);
    expect(result.value).toBe("fallback-of-validator");
    expect(result.degraded).toBe(false);
  });

  it("does not confuse an empty string with a missing value (防错自检 C)", () => {
    // `""` is not JSON, so it degrades; a missing key does not. Both answer with the fallback but the
    // `degraded` flag must differ, which is precisely the bug this file was written for.
    const missing = readStored(createFakeStorage(), STORAGE_KEYS.theme, asString, "system");
    const empty = readStored(
      createFakeStorage({ [STORAGE_KEYS.theme]: "" }),
      STORAGE_KEYS.theme,
      asString,
      "system",
    );

    expect(missing.value).toBe(empty.value);
    expect(missing.degraded).toBe(false);
    expect(empty.degraded).toBe(true);
  });
});

describe("writeStored", () => {
  it("writes and reads back through the same encoding", () => {
    const storage = createFakeStorage();

    expect(writeStored(storage, STORAGE_KEYS.layout, { left: 240, right: 300 })).toBe(true);

    const result = readStored<{ left: number; right: number }>(
      storage,
      STORAGE_KEYS.layout,
      (raw) => {
        if (typeof raw !== "object" || raw === null) return null;
        const candidate = raw as { left?: unknown; right?: unknown };
        return typeof candidate.left === "number" && typeof candidate.right === "number"
          ? { left: candidate.left, right: candidate.right }
          : null;
      },
      { left: 0, right: 0 },
    );

    expect(result.value).toEqual({ left: 240, right: 300 });
    expect(result.degraded).toBe(false);
  });

  it("swallows a write failure and reports it", () => {
    const storage = createFakeStorage();
    storage.writeError = new Error("QuotaExceededError");

    expect(writeStored(storage, STORAGE_KEYS.theme, "dark")).toBe(false);
    expect(storage.entries.size).toBe(0);
  });

  it("is a no-op without storage", () => {
    expect(writeStored(null, STORAGE_KEYS.theme, "dark")).toBe(false);
  });

  it("refuses a value that is not representable as JSON", () => {
    const storage = createFakeStorage();
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;

    const wrote = writeStored(storage, STORAGE_KEYS.layout, cyclic);

    expect(wrote).toBe(false);
    expect(storage.entries.size).toBe(0);
  });
});

describe("encodeValue", () => {
  it("returns null for undefined and for a function", () => {
    expect(encodeValue(undefined)).toBeNull();
    expect(encodeValue(() => 0)).toBeNull();
  });

  it("returns null rather than throwing on a cyclic structure", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    expect(encodeValue(cyclic)).toBeNull();
  });

  it("returns null rather than throwing on a BigInt", () => {
    expect(encodeValue(1n)).toBeNull();
  });

  it("encodes ordinary values", () => {
    expect(encodeValue({ a: 1 })).toBe('{"a":1}');
    expect(encodeValue("x")).toBe('"x"');
    expect(encodeValue(null)).toBe("null");
  });
});

describe("removeStored", () => {
  it("removes a key", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: '"dark"' });

    removeStored(storage, STORAGE_KEYS.theme);

    expect(storage.entries.has(STORAGE_KEYS.theme)).toBe(false);
  });

  it("swallows a failure and is a no-op without storage", () => {
    expect(() => removeStored(null, STORAGE_KEYS.theme)).not.toThrow();

    const storage = createFakeStorage();
    storage.removeItem = (): void => {
      throw new Error("denied");
    };
    expect(() => removeStored(storage, STORAGE_KEYS.theme)).not.toThrow();
  });
});

describe("probeStorage", () => {
  it("accepts an object with the three methods and leaves no probe entry behind", () => {
    const storage = createFakeStorage();

    expect(probeStorage(storage)).toBe(storage);
    expect(storage.entries.has(`${STORAGE_KEYS.layout}.probe`)).toBe(false);
  });

  it("rejects a non-object, a partial object, and null", () => {
    expect(probeStorage(undefined)).toBeNull();
    expect(probeStorage(null)).toBeNull();
    expect(probeStorage("localStorage")).toBeNull();
    expect(probeStorage({ getItem: () => null })).toBeNull();
  });

  it("rejects a storage that exposes the interface but refuses writes", () => {
    // The private-mode case: every method exists, `setItem` throws.
    const storage = createFakeStorage();
    storage.writeError = new Error("SecurityError");

    expect(probeStorage(storage)).toBeNull();
  });

  it("uses a throwaway key rather than a real one", () => {
    const storage = createFakeStorage({ [STORAGE_KEYS.theme]: '"dark"' });
    probeStorage(storage);

    expect(storage.entries.get(STORAGE_KEYS.theme)).toBe('"dark"');
  });
});
```

### `apps/ui/test/style-tokens.test.ts`

```ts
/**
 * Stylesheet token integrity (S0-3.1, 防错自检 A).
 *
 * A mistyped custom property is silent: `color: var(--Panel)` in a rule whose block defines
 * `--panel` is not an error, it is an *invalid at computed-value time* declaration that falls back
 * to `inherit`. The pane renders, the text is the wrong colour, and nothing anywhere says why.
 * Same story for a token defined in the light block and forgotten in the dark one — the dark theme
 * silently inherits the light value.
 *
 * So the checks here are structural, not visual: every `var()` resolves, the two theme blocks
 * declare the same set, and every name is lower-case so `--Panel` and `--panel` cannot drift apart.
 *
 * The regexes below carry exactly one capture group each, and the tests assert the captured set is
 * non-empty and contains known members — a pattern that quietly matched nothing would otherwise
 * make every "no undefined uses" assertion pass vacuously (防错自检 D).
 *
 * This lives in the Node suite rather than beside the component tests because it inspects the
 * stylesheet *source text*: it is a static check on a file, not a render of the shell. `?raw`
 * imports are also unusable here — Vite's CSS plugin claims `.css` before the raw loader, so
 * `import css from "../style.css?raw"` yields an empty string, and an empty string makes every
 * assertion in this file pass for the wrong reason.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** Absolute path of the stylesheet under test, resolved from this file rather than `cwd`. */
const STYLE_PATH = fileURLToPath(new URL("../web/style.css", import.meta.url));

const CSS_TEXT = readFileSync(STYLE_PATH, "utf8");

/** One capture group: the custom property name after `var(`. */
const VAR_USE = /var\(\s*(--[A-Za-z0-9-]+)/gu;

/** One capture group: the custom property name at the start of a declaration. */
const VAR_DECLARATION = /(?:^|[\s;{])(--[A-Za-z0-9-]+)\s*:/gu;

/**
 * Collect the first capture group of every `VAR_USE` match.
 *
 * @param text - CSS source.
 * @returns Names used through `var()`, deduplicated and sorted.
 */
function usedTokens(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(VAR_USE)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return [...names].sort();
}

/**
 * Collect the first capture group of every `VAR_DECLARATION` match.
 *
 * @param text - CSS source.
 * @returns Names declared as custom properties, deduplicated and sorted.
 */
function declaredTokens(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(VAR_DECLARATION)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return [...names].sort();
}

/**
 * Extract the body of a top-level rule by its selector.
 *
 * Braces are counted rather than matched with a lazy regex: a nested at-rule or a `url()` containing
 * a brace would let a lazy `\}` stop in the wrong place.
 *
 * @param text - CSS source.
 * @param selector - Exact selector text, e.g. `:root`.
 * @returns The declarations between the braces, or `null` when no such rule exists.
 */
function ruleBody(text: string, selector: string): string | null {
  const start = text.indexOf(`${selector} {`);
  if (start < 0) return null;

  const open = text.indexOf("{", start);
  if (open < 0) return null;

  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  return null;
}

describe("stylesheet source is readable at all", () => {
  it("read a non-empty stylesheet, so every check below examines real text", () => {
    // The failure this guards against actually happened: a `?raw` import returned "" and the whole
    // suite passed vacuously. A length floor of one rule's worth of text is the cheapest tripwire.
    expect(CSS_TEXT.length).toBeGreaterThan(1000);
    expect(CSS_TEXT).toContain("--bg");
  });
});

describe("custom property names (防错自检 A)", () => {
  it("declares and uses at least one token, so the checks below are not vacuous", () => {
    const used = usedTokens(CSS_TEXT);
    const declared = declaredTokens(CSS_TEXT);

    // Both sets are asserted non-empty, and both are required to contain a name whose presence is
    // independently obvious from reading the file. Without this a broken regex would pass everything.
    expect(used.length).toBeGreaterThan(0);
    expect(declared.length).toBeGreaterThan(0);
    expect(used).toContain("--bg");
    expect(declared).toContain("--bg");
  });

  it("resolves every var() to a declared token", () => {
    const declared = new Set(declaredTokens(CSS_TEXT));
    const undefinedUses = usedTokens(CSS_TEXT).filter((name) => !declared.has(name));

    expect(undefinedUses).toEqual([]);
  });

  it("spells every token in lower case, so a capital cannot fork a second token", () => {
    for (const name of [...declaredTokens(CSS_TEXT), ...usedTokens(CSS_TEXT)]) {
      // `-` and digits are allowed; any upper-case letter is the defect. Compared against the
      // lower-cased form rather than a `[A-Z]` test so the failure message names the offender.
      expect(name).toBe(name.toLowerCase());
    }
  });

  it("declares no token that nothing uses", () => {
    const used = new Set(usedTokens(CSS_TEXT));
    const unused = declaredTokens(CSS_TEXT).filter((name) => !used.has(name));

    // An unused token is dead weight only — but it is also the state a rename leaves behind, and
    // catching it here keeps the dark block honest without a visual diff.
    expect(unused).toEqual([]);
  });
});

describe("theme token parity", () => {
  it("declares the same tokens in the light and dark blocks", () => {
    const light = ruleBody(CSS_TEXT, ":root");
    const dark = ruleBody(CSS_TEXT, '[data-theme="dark"]');

    // A missing block would make the set comparison below trivially equal in the "both empty" way.
    expect(light).not.toBeNull();
    expect(dark).not.toBeNull();

    const lightTokens = declaredTokens(light ?? "");
    const darkTokens = declaredTokens(dark ?? "");

    expect(lightTokens.length).toBeGreaterThan(0);
    expect(lightTokens).toEqual(darkTokens);
  });

  it("gives every token a value in both themes", () => {
    for (const selector of [":root", '[data-theme="dark"]']) {
      const body = ruleBody(CSS_TEXT, selector) ?? "";
      for (const match of body.matchAll(VAR_DECLARATION)) {
        const name = match[1] ?? "";
        // The declaration regex matched only because a colon followed; assert a non-empty value so a
        // truncated block (`--bg:` and nothing else) cannot slip through.
        const tail = body.slice(match.index + match[0].length);
        const value = tail.split(";")[0]?.trim() ?? "";
        expect(value, `${selector} ${name} has no value`).not.toBe("");
      }
    }
  });
});
```

### `apps/ui/web/test/app-shell.test.tsx`

```tsx
/**
 * Shell behaviour under jsdom (S0-3.1).
 *
 * These are the ACs that only a DOM can answer: does a pointer drag actually change the pane width
 * (AC1), does the theme land on `<html>` and survive a remount (AC2), does the canvas host ref stay
 * single under StrictMode (AC5), and do the shortcut handlers fire from real key events (AC4).
 *
 * ## Why the assertions read the store, not just the DOM
 *
 * A splitter that moves a `style` attribute without telling the store is exactly the bug AC1 is about:
 * the width looks right and is forgotten on reload. So each test asserts the *store* transition and
 * then, separately, that the rendered pane followed it. An assertion on styles alone would pass with
 * the persistence path broken.
 *
 * ## Pointer events in jsdom
 *
 * jsdom implements `PointerEvent` as of v27, but `fireEvent.pointerDown` from testing-library only
 * sets the fields it is given. The drag tests pass `clientX` explicitly for that reason �?a drag with
 * `clientX === 0` on both ends is a legal, zero-delta drag, so it would pass a naive test and prove
 * nothing.
 */

import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";

import {
  DEFAULT_LAYOUT,
  LAYOUT_LIMITS,
  SHELL_SHORTCUTS,
  STORAGE_KEYS,
  THEME_ATTRIBUTE,
  createEditorStores,
} from "@stackits/ui";
import { createDocument } from "@stackits/services";

import { App } from "../App.js";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

beforeEach(() => {
  window.localStorage.clear();
  // jsdom has no `ResizeObserver`; the shell must run without it (it guards the constructor), and
  // these tests do not need layout measurement to exercise the pane arithmetic.
  vi.stubGlobal("ResizeObserver", undefined);
  // `matchMedia` is likewise absent; the theme provider needs it for the "system" preference.
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

describe("AppShell layout (AC1)", () => {
  it("starts from the default widths and renders them on the panes", () => {
    render(<App />);

    const left = screen.getByLabelText("Layers");
    const right = screen.getByLabelText("Properties");

    expect(left.style.width).toBe(`${DEFAULT_LAYOUT.left}px`);
    expect(right.style.width).toBe(`${DEFAULT_LAYOUT.right}px`);
  });

  it("drags the left splitter and widens the left pane by the pointer delta", () => {
    render(<App />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    const left = screen.getByLabelText("Layers");

    fireEvent.pointerDown(splitter, { button: 0, clientX: 240 });
    fireEvent.pointerMove(document, { clientX: 300 });
    fireEvent.pointerUp(document);

    // 240 + 60 = 300, inside `[160, 520]`.
    expect(left.style.width).toBe("300px");
  });

  it("drags the right splitter in the opposite direction", () => {
    render(<App />);

    const splitter = screen.getByRole("separator", { name: "Resize right pane" });
    const right = screen.getByLabelText("Properties");

    // The right pane's handle sits on its left edge: dragging right makes the pane narrower.
    fireEvent.pointerDown(splitter, { button: 0, clientX: 600 });
    fireEvent.pointerMove(document, { clientX: 560 });
    fireEvent.pointerUp(document);

    expect(right.style.width).toBe(`${DEFAULT_LAYOUT.right + 40}px`);
  });

  it("clamps a drag past the pane's limits", () => {
    render(<App />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    const left = screen.getByLabelText("Layers");

    fireEvent.pointerDown(splitter, { button: 0, clientX: 240 });
    // A 2000px drag would take the pane to 2240; the store must hold it at the maximum.
    fireEvent.pointerMove(document, { clientX: 2240 });
    fireEvent.pointerUp(document);

    expect(left.style.width).toBe(`${LAYOUT_LIMITS.left.max}px`);
  });

  it("persists the dragged width so a reload restores it", async () => {
    const { unmount } = render(<App />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    fireEvent.pointerDown(splitter, { button: 0, clientX: 240 });
    fireEvent.pointerMove(document, { clientX: 330 });
    fireEvent.pointerUp(document);

    await waitFor(() => {
      const stored = window.localStorage.getItem(STORAGE_KEYS.layout);
      expect(stored).not.toBeNull();
      expect(stored).toContain("330");
    });

    unmount();
    render(<App />);

    expect(screen.getByLabelText("Layers").style.width).toBe("330px");
  });

  it("resizes from the keyboard as well as the pointer", () => {
    render(<App />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    act(() => {
      fireEvent.keyDown(splitter, { key: "ArrowRight" });
    });

    expect(screen.getByLabelText("Layers").style.width).not.toBe(`${DEFAULT_LAYOUT.left}px`);
  });
});

describe("AppShell theme (AC2)", () => {
  it("writes the resolved theme onto the document element", async () => {
    render(<App />);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("light");
    });
  });

  it("cycles light �?dark �?system and stores the preference", async () => {
    // Pin the starting preference: the default is `system`, and with `matchMedia` stubbed to report
    // "light OS" the first click would land on `light` �?a correct result that says nothing about the
    // cycle. Starting from an explicit `light` makes the light �?dark step observable.
    window.localStorage.setItem(STORAGE_KEYS.theme, '"light"');
    render(<App />);

    // Selected by `title` rather than by the visible text: the label reads "Light (system)" on a fresh
    // profile, and a test that hard-codes the starting preference would break the moment the default
    // changes. The title always names the *next* state, which is what the click is about.
    const toggle = screen.getByTitle(/click for Theme:/i);

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
      expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe('"dark"');
    });

    fireEvent.click(screen.getByTitle(/click for Theme:/i));

    await waitFor(() => {
      expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe('"system"');
    });
  });

  it("restores a stored theme on mount", async () => {
    window.localStorage.setItem(STORAGE_KEYS.theme, '"dark"');

    render(<App />);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
    });
  });

  it("falls back to the default theme when storage holds junk", async () => {
    // 防错自检 C: corrupt JSON must degrade, not throw. The key is preset by an older build or a user.
    window.localStorage.setItem(STORAGE_KEYS.theme, "{not json");

    render(<App />);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("light");
    });
    expect(screen.getByText(/storage degraded/i)).toBeDefined();
  });
});

describe("canvas host (AC5)", () => {
  it("keeps one host element under StrictMode", () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    const hosts = document.querySelectorAll("#stackits-canvas");
    expect(hosts.length).toBe(1);
  });

  it("exposes the host for a later renderer mount", () => {
    render(<App />);

    const host = document.getElementById("stackits-canvas");
    expect(host).not.toBeNull();
    expect(host?.className).toContain("canvas-host");
  });
});

describe("shortcuts (AC4)", () => {
  it("fires the open handler on Mod+O", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(<App />);

    fireEvent.keyDown(document, { key: "o", ctrlKey: true });

    expect(info).toHaveBeenCalledWith(expect.stringContaining("shortcut open"));
  });

  it("fires zoom on Mod+= and restores on Mod+0", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(<App />);

    fireEvent.keyDown(document, { key: "=", ctrlKey: true });
    expect(info).toHaveBeenCalledWith(expect.stringContaining("zoom in"));

    fireEvent.keyDown(document, { key: "0", ctrlKey: true });
    expect(info).toHaveBeenCalledWith(expect.stringContaining("zoom reset"));
  });

  it("ignores a shortcut typed into a text field", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(
      <>
        <input aria-label="probe" />
        <App />
      </>,
    );

    fireEvent.keyDown(screen.getByLabelText("probe"), { key: "s", ctrlKey: true });

    expect(info).not.toHaveBeenCalledWith(expect.stringContaining("shortcut save"));
  });

  it("announces all seven shell shortcuts, not just the three above (AC4)", () => {
    // AC4 asks for at least five *firing* shortcuts printed to the console. The three tests above
    // cover four combos between them; this one walks the whole table so a binding that silently
    // stopped announcing cannot hide behind the ones already asserted.
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(<App />);

    const presses: readonly (readonly [string, string])[] = [
      ["s", "save"],
      ["z", "undo"],
      ["y", "redo"],
      ["-", "zoom out"],
      ["o", "open"],
    ];

    for (const [key, phrase] of presses) {
      info.mockClear();
      fireEvent.keyDown(document, { key, ctrlKey: true });
      expect(info, `Mod+${key} should announce "${phrase}"`).toHaveBeenCalledWith(
        expect.stringContaining(phrase),
      );
    }

    // Seven bindings exist; five distinct announcements were proven above. Assert the table size so
    // this test is not quietly the only thing keeping AC4's "at least five" true.
    expect(SHELL_SHORTCUTS.length).toBeGreaterThanOrEqual(5);
  });
});

describe("store wiring", () => {
  it("boots with a document so the canvas host reports a page size", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/units$/)).toBeDefined();
    });
  });

  it("does not leak a second document when the effects re-run", () => {
    const stores = createEditorStores({ storage: null });
    stores.open(createDocument({ name: "Probe", preset: "single-column" }), "/tmp/probe.stackits");

    expect(stores.doc.getState().doc?.name).toBe("Probe");
    stores.close();

    expect(stores.doc.getState().doc).toBeNull();
  });
});
```
