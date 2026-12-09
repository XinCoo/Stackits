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
