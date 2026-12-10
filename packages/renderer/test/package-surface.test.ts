/**
 * Package-surface guarantees for `@stackits/renderer` (S0-5.1 AC1 + AC4).
 *
 * These are checked against **source text and package.json**, not against the compiled output,
 * because the properties they assert are properties of what was written down:
 *
 * - AC1: the interface module must not mention a drawing library in any casing. A compiled `.d.ts`
 *   would drop comments, so checking `dist/` would pass even if someone documented Konva internals
 *   in the contract — and the next developer would take that as permission to import it.
 * - AC4: the dependency list is the architectural rule "renderer only knows shared-types", and
 *   `pnpm depcheck:arch` enforces the *import* side; this checks the *manifest* side, which
 *   dependency-cruiser cannot see.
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
  });

  it("imports no drawing library anywhere in src", () => {
    // The interface is clean; the implementations must be too, until S0-5.2 adds exactly one file
    // that is allowed to. Import syntax only, so the constant `RENDERER_KINDS` may still reserve
    // the name for the factory.
    for (const file of [
      "src/renderer.ts",
      "src/errors.ts",
      "src/viewport.ts",
      "src/default-renderer.ts",
      "src/headless-backend.ts",
      "src/mock-renderer.ts",
      "src/factory.ts",
      "src/index.ts",
    ]) {
      expect(readPackageFile(file), file).not.toMatch(/from\s+["'](?:react-)?konva["']/i);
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

  it("depends on @stackits/shared-types and nothing else", () => {
    expect(manifest.dependencies).toEqual({ "@stackits/shared-types": "workspace:*" });
  });

  it("declares no runtime dependency outside the workspace packages", () => {
    const names = Object.keys(manifest.dependencies ?? {});

    expect(names.every((name) => name.startsWith("@stackits/"))).toBe(true);
  });
});
