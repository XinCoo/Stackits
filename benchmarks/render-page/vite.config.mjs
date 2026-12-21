/**
 * Dedicated Vite config for the live render benchmark page.
 *
 * Plain object export (no `vite` import): the runner invokes the Vite CLI from the repo root and
 * `benchmarks/` has no node_modules of its own, so importing `defineConfig` here would not resolve.
 *
 * Aliases point at source, never `dist/`, and deliberately omit the Konva stub used by
 * `vitest.web.config.ts` — this benchmark measures the REAL drawing library.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const sourceIndex = (pkg) => resolve(repoRoot, "packages", pkg, "src", "index.ts");

export default {
  root: here,
  resolve: {
    // One Pixi copy only: two module instances would create two WebGL contexts and inflate memory.
    dedupe: ["pixi.js"],
    alias: [
      { find: /^@stackits\/shared-types$/, replacement: sourceIndex("shared-types") },
      { find: /^@stackits\/renderer$/, replacement: sourceIndex("renderer") },
      { find: /^@stackits\/core$/, replacement: sourceIndex("core") },
    ],
  },
  build: {
    outDir: resolve(repoRoot, "benchmarks", "derived", "render-page-dist"),
    emptyOutDir: true,
    target: "es2022",
    minify: false,
  },
};
