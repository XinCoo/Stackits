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
      // Keep the Node-side Konva stub here too: the real package's Node entry requires `canvas`,
      // and DOM assertions use injected dependency fakes anyway (S0-5.2).
      {
        find: /^konva$/,
        replacement: fromRoot("./packages/renderer/test/stubs/konva.ts"),
      },
      {
        find: /^pixi\.js$/,
        replacement: fromRoot("./packages/renderer/test/stubs/pixi.ts"),
      },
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
