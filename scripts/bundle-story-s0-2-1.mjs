#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-2.1-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: the document is derived, never
 * edited by hand, so it cannot drift from the tree it describes. File bodies are
 * reproduced verbatim (`trimEnd` only removes the trailing newline, which the
 * fenced block supplies).
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 应用 crate：清单与配置",
    files: [
      "apps/desktop/src-tauri/Cargo.toml",
      "apps/desktop/src-tauri/build.rs",
      "apps/desktop/src-tauri/tauri.conf.json",
      "apps/desktop/src-tauri/capabilities/main.json",
    ],
  },
  {
    title: "2. 应用 crate：入口与状态",
    files: [
      "apps/desktop/src-tauri/src/main.rs",
      "apps/desktop/src-tauri/src/lib.rs",
      "apps/desktop/src-tauri/src/state.rs",
      "apps/desktop/src-tauri/src/errors.rs",
    ],
  },
  {
    title: "3. 应用 crate：菜单、事件与命令",
    files: [
      "apps/desktop/src-tauri/src/menu.rs",
      "apps/desktop/src-tauri/src/events.rs",
      "apps/desktop/src-tauri/src/commands.rs",
    ],
  },
  {
    title: "4. 应用 crate：最近文件与路径校验",
    files: ["apps/desktop/src-tauri/src/recent.rs", "apps/desktop/src-tauri/src/paths.rs"],
  },
  {
    title: "5. 前端宿主（React 树 + 桥接）",
    files: [
      "apps/ui/web/index.html",
      "apps/ui/web/main.tsx",
      "apps/ui/web/App.tsx",
      "apps/ui/web/style.css",
      "apps/ui/web/tsconfig.json",
      "apps/ui/vite.config.ts",
      "apps/ui/src/tauri-bridge.ts",
      "apps/ui/src/index.ts",
    ],
  },
  {
    title: "6. 前后端契约对齐测试",
    files: ["apps/ui/test/tauri-bridge.test.ts"],
  },
  {
    title: "7. 工具链与 workspace 变更",
    files: [
      "rust-toolchain.toml",
      "Cargo.toml",
      "apps/desktop/package.json",
      "apps/ui/package.json",
    ],
  },
  {
    title: "8. 门禁配置与文档",
    files: [
      "eslint.config.mjs",
      ".gitignore",
      ".prettierignore",
      "docs/adr/0001-monorepo.md",
      "docs/adr/0003-namespace-localname.md",
      "docs/dev-setup.md",
    ],
  },
];

const LANGUAGES = [
  [".json", "json"],
  [".md", "markdown"],
  [".mjs", "js"],
  [".cjs", "js"],
  [".js", "js"],
  [".tsx", "tsx"],
  [".ts", "ts"],
  [".rs", "rust"],
  [".toml", "toml"],
  [".css", "css"],
  [".html", "html"],
  [".yml", "yaml"],
  [".yaml", "yaml"],
];

/** Picks the fence language for a path, defaulting to plain text. */
function languageOf(relativePath) {
  const match = LANGUAGES.find(([extension]) => relativePath.endsWith(extension));
  return match === undefined ? "text" : match[1];
}

const truncated = [
  "## 9. 仅列出、不展开的文件",
  "",
  "以下文件由工具生成或属于二进制资源，内容不重要，重要的是它们存在：",
  "",
  "- `apps/desktop/src-tauri/icons/*.png`、`icon.ico`：由 Pillow 生成的占位图标集（见 ADR 0001 附录），",
  "  `tauri-build` 要求 `icon.ico` 存在，否则构建脚本直接失败。",
  "- `apps/desktop/src-tauri/gen/schemas/*.json`：Tauri 每次构建根据插件清单重新生成，已加入 `.gitignore`。",
  "- `pnpm-lock.yaml`、`Cargo.lock`：锁文件，由 `pnpm install` 与 `cargo build` 维护。",
  "",
];

const out = [
  "# Story S0-2.1 Tauri 2 初始化 — 完整交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-2-1.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> crate 归属决策见 `docs/adr/0001-monorepo.md` 的 “Workspace membership (amended by S0-2.1)” 一节。",
  "",
];

let count = 0;
for (const group of groups) {
  out.push(`## ${group.title}`, "");
  for (const relativePath of group.files) {
    const body = (await readFile(resolve(root, relativePath), "utf8")).replace(/^\uFEFF/, "");
    out.push(
      `### \`${relativePath}\``,
      "",
      "```" + languageOf(relativePath),
      body.trimEnd(),
      "```",
      "",
    );
    count += 1;
  }
}

out.push(...truncated);

const target = resolve(root, "docs/story-S0-2.1-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
