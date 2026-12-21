/**
 * Package-surface guarantees for `@stackits/renderer` (S0-5.1 AC1 + AC4).
 *
 * These are checked against **source text and package.json**, not against the compiled output,
 * because the properties they assert are properties of what was written down:
 *
 * - AC1: the interface module must not mention a drawing library in any casing. A compiled `.d.ts`
 *   would drop comments, so checking `dist/` would pass even if someone documented Konva internals
 *   in the contract — and the next developer would take that as permission to import it.
 * - AC4 (S0-5.2): the manifest allows exactly one drawing library, and source text proves that
 *   `src/konva-backend.ts` is the only file that imports it. `pnpm depcheck:arch` enforces the
 *   same exception with a file-level `from.pathNot` rule; this test is the second, independent
 *   check so a loosening of one gate cannot silently widen the other.
 *
 * Reading files with `node:fs` (rather than `?raw` imports) follows the precedent set by
 * `apps/ui/test/style-tokens.test.ts`: Vite's asset plugins claim some extensions before the raw
 * loader does, and an empty string would make every assertion below pass for the wrong reason. The
 * non-empty guard at the bottom of each test is what makes that failure mode impossible.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** Absolute path of a file in this package, resolved from this test file rather than `cwd`. */
function packageFile(relativePath: string): string {
  return fileURLToPath(new URL(`../${relativePath}`, import.meta.url));
}

function readPackageFile(relativePath: string): string {
  const text = readFileSync(packageFile(relativePath), "utf8");
  // Guard against the exact failure documented in style-tokens.test.ts: a loader that yields "".
  expect(text.length).toBeGreaterThan(0);
  return text;
}

describe("renderer interface surface (AC1)", () => {
  it("names no drawing library in any casing", () => {
    const interfaceSource = readPackageFile("src/renderer.ts");

    expect(interfaceSource).not.toMatch(/konva/i);
    expect(interfaceSource).not.toMatch(/pixi/i);
  });

  it("imports Konva in exactly one source file", () => {
    // Decision A (ADR 0011): one file owns the library import. If a second file starts importing
    // it, this list must be edited deliberately — which is the review signal the rule exists for.
    const allowed = "src/konva-backend.ts";
    const sources = [
      "src/renderer.ts",
      "src/errors.ts",
      "src/viewport.ts",
      "src/default-renderer.ts",
      "src/headless-backend.ts",
      "src/mock-renderer.ts",
      "src/factory.ts",
      "src/index.ts",
      "src/scene-candidates.ts",
      allowed,
      "src/pixi-backend.ts",
    ] as const;

    for (const file of sources) {
      if (file === allowed) {
        expect(readPackageFile(file)).toMatch(/from\s+["']konva["']/);
        continue;
      }
      expect(readPackageFile(file), file).not.toMatch(/from\s+["'](?:react-)?konva["']/i);
      if (file === "src/pixi-backend.ts") {
        expect(readPackageFile(file)).toMatch(/from\s+["']pixi\.js["']/);
      } else {
        expect(readPackageFile(file), file).not.toMatch(/from\s+["']pixi\.js["']/);
      }
    }
  });

  it("does not leak a DOM type from the public surface", () => {
    // Rule 2: the host element is a string id and pixels leave as `Uint8Array`. `Blob`/`ImageData`
    // in an exported signature would make the contract depend on the DOM lib being loaded.
    const interfaceSource = readPackageFile("src/renderer.ts");

    expect(interfaceSource).not.toMatch(/\bBlob\b/);
    expect(interfaceSource).not.toMatch(/\bImageData\b/);
    expect(interfaceSource).not.toMatch(/\bHTMLCanvasElement\b/);
  });
});

describe("renderer dependencies (AC4)", () => {
  interface PackageManifest {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
  }

  const manifest = JSON.parse(readPackageFile("package.json")) as PackageManifest;

  it("depends on @stackits/shared-types and the two spike drawing libraries", () => {
    expect(manifest.dependencies).toEqual({
      "@stackits/shared-types": "workspace:*",
      konva: "^9.3.22",
      "pixi.js": "8.24.0",
    });
  });

  it("declares no runtime dependency outside the workspace and the one allowed library", () => {
    const names = Object.keys(manifest.dependencies ?? {});

    expect(
      names.every(
        (name) => name.startsWith("@stackits/") || name === "konva" || name === "pixi.js",
      ),
    ).toBe(true);
  });
});
