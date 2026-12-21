import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Vitest configuration for the whole workspace.
 *
 * Tests import their subject through the package specifier (`@stackits/core`) exactly like real
 * consumers do, and the aliases below resolve those specifiers to `src/` rather than `dist/`.
 * That keeps `pnpm test` runnable on a fresh clone, and it costs nothing in gate strength:
 * the layering gate is `pnpm depcheck:arch`, and the build gate is `tsc -b` with project
 * references — neither of which is affected by a bundler alias. Note that an undeclared
 * cross-package import therefore still fails `pnpm -r build` even though it would run under
 * Vitest.
 */
const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@stackits\/shared-types$/,
        replacement: fromRoot("./packages/shared-types/src/index.ts"),
      },
      { find: /^@stackits\/core$/, replacement: fromRoot("./packages/core/src/index.ts") },
      { find: /^@stackits\/renderer$/, replacement: fromRoot("./packages/renderer/src/index.ts") },
      { find: /^@stackits\/desktop$/, replacement: fromRoot("./apps/desktop/src/index.ts") },
      // Konva's Node entry require("canvas") (an optional native dep). Tests never need real
      // drawing; the stub keeps importing `@stackits/renderer` side-effect free (S0-5.2).
      {
        find: /^konva$/,
        replacement: fromRoot("./packages/renderer/test/stubs/konva.ts"),
      },
      // PixiJS v8 imports WebGL/DOM at module load; unit tests use injected structural fakes.
      {
        find: /^pixi\.js$/,
        replacement: fromRoot("./packages/renderer/test/stubs/pixi.ts"),
      },
      { find: /^@stackits\/services$/, replacement: fromRoot("./packages/services/src/index.ts") },
      { find: /^@stackits\/ui$/, replacement: fromRoot("./apps/ui/src/index.ts") },
    ],
  },
  test: {
    // Tests live beside each package but outside `src/`, so `tsc -b` never emits test code.
    include: [
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "benchmarks/**/*.test.mjs",
    ],
    environment: "node",
    clearMocks: true,
    restoreMocks: true,
    // Architecture rule 9 tolerates no order dependence; a shuffled run is how we notice.
    sequence: { shuffle: true },
  },
});
