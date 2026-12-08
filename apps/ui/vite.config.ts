/**
 * Vite configuration for the Tauri webview bundle (S0-2.1).
 *
 * Two choices worth stating:
 *
 * 1. `root` is `web/`, not the package root. `apps/ui` is a TypeScript library package whose
 *    `tsc -b` output is `dist/`; the browser bundle is a separate artefact produced by a separate
 *    tool. Keeping the browser entry in its own directory means `pnpm -r build` never tries to
 *    type-check JSX with a NodeNext config, and Vite never treats `dist/` as input.
 * 2. The `@stackits/*` aliases point at `src/`, mirroring `vitest.config.ts`. Without them
 *    `pnpm tauri dev` on a clean clone resolves the workspace packages through their `exports`
 *    field and fails until something has run `tsc -b`. The build gate is still `tsc -b`; the alias
 *    only removes an ordering requirement from the dev loop.
 * 3. `base: "./"` is what Tauri requires for a packaged build: the webview loads the bundle from
 *    a custom `tauri://` origin, so absolute `/assets/...` URLs would point at the filesystem root.
 *    Vite still produces relative asset URLs regardless of where the bundle is copied.
 */
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

/** Fixed so `tauri.conf.json`'s `devUrl` and `beforeDevCommand` cannot drift apart. */
const DEV_PORT = 5183;

export default defineConfig({
  base: "./",
  root: fromRoot("./web"),
  plugins: [react()],
  clearScreen: false,
  server: {
    port: DEV_PORT,
    // Tauri's devUrl is a fixed string; silently moving to 5184 would leave the webview blank.
    strictPort: true,
    // The webview loads from localhost, not from the Vite host; a cross-origin bind only helps
    // when debugging on a second device.
    host: "127.0.0.1",
    watch: {
      // `src-tauri` is watched by the Tauri CLI itself; watching it here would trigger a full
      // page reload for every Rust edit.
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    outDir: fromRoot("./dist/web"),
    emptyOutDir: true,
    // WebView2 is evergreen and WKWebView tracks the OS; no legacy transpilation is needed.
    target: "es2022",
    sourcemap: true,
  },
  resolve: {
    alias: [
      {
        find: /^@stackits\/shared-types$/,
        replacement: fromRoot("../../packages/shared-types/src/index.ts"),
      },
      {
        find: /^@stackits\/core$/,
        replacement: fromRoot("../../packages/core/src/index.ts"),
      },
      {
        find: /^@stackits\/renderer$/,
        replacement: fromRoot("../../packages/renderer/src/index.ts"),
      },
      {
        find: /^@stackits\/services$/,
        replacement: fromRoot("../../packages/services/src/index.ts"),
      },
      { find: /^@stackits\/desktop$/, replacement: fromRoot("../desktop/src/index.ts") },
      { find: /^@stackits\/ui$/, replacement: fromRoot("./src/index.ts") },
    ],
  },
});
