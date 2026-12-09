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
