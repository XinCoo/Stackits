#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-3.1-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: the document is a derived review artefact, never
 * edited by hand, so it cannot drift from the tree it describes. File bodies are reproduced verbatim
 * (`trimEnd` only removes the trailing newline, which the fenced block supplies).
 *
 * S0-3.1 is the app shell, so the groups follow the dependency direction rather than the commit order:
 * the framework-free logic in `@stackits/core` and `@stackits/ui`, then the stores that own state,
 * then the React tree that renders it, then the build/test wiring that makes the tree runnable.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. `@stackits/core`：快捷键注册表（纯逻辑，无 DOM）",
    files: ["packages/core/src/shortcuts.ts", "packages/core/src/index.ts"],
  },
  {
    title: "2. `@stackits/ui`：布局度量、主题、存储策略",
    files: ["apps/ui/src/layout/metrics.ts", "apps/ui/src/theme.ts", "apps/ui/src/storage.ts"],
  },
  {
    title: "3. `@stackits/ui`：三store 与应用组合根",
    files: [
      "apps/ui/src/stores/app-store.ts",
      "apps/ui/src/stores/document-store.ts",
      "apps/ui/src/stores/history-store.ts",
      "apps/ui/src/stores/editor-stores.ts",
      "apps/ui/src/index.ts",
    ],
  },
  {
    title: "4. `@stackits/ui`：壳层快捷键绑定表",
    files: ["apps/ui/src/shortcuts/bindings.ts"],
  },
  {
    title: "5. `apps/ui/web`：React 树（三栏、分隔条、状态栏、主题）",
    files: [
      "apps/ui/web/stores-context.tsx",
      "apps/ui/web/layout/AppShell.tsx",
      "apps/ui/web/layout/Splitter.tsx",
      "apps/ui/web/layout/document-label.ts",
      "apps/ui/web/App.tsx",
      "apps/ui/web/style.css",
    ],
  },
  {
    title: "6. 构建与测试接线",
    files: ["vitest.web.config.ts", "apps/ui/package.json", "package.json"],
  },
  {
    title: "7. 测试：注册表、存储策略、壳层组件",
    files: [
      "packages/core/test/shortcuts.test.ts",
      "apps/ui/test/storage.test.ts",
      "apps/ui/test/style-tokens.test.ts",
      "apps/ui/web/test/app-shell.test.tsx",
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

/**
 * Pick the fence language for a path.
 *
 * @param {string} relativePath - Repo-relative path.
 * @returns {string} A highlight.js language name, defaulting to plain text.
 */
function languageOf(relativePath) {
  const match = LANGUAGES.find(([extension]) => relativePath.endsWith(extension));
  return match === undefined ? "text" : match[1];
}

const out = [
  "# Story S0-3.1 应用外壳 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-3-1.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 依赖方向：`packages/core`（纯逻辑） ← `@stackits/ui`（状态与策略） ← `apps/ui/web`（React 树）。",
  "> 文档模型仍是唯一真相（规则 1）：`apps/ui/web` 只通过三 store 读，不持有副本。",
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

const target = resolve(root, "docs/story-S0-3.1-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
