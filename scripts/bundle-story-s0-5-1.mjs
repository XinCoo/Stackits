#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-5.1-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: the document is a derived review artefact, never
 * edited by hand, so it cannot drift from the tree it describes. File bodies are reproduced verbatim
 * (`trimEnd` only removes the trailing newline, which the fenced block supplies).
 *
 * S0-5.1 is the Renderer interface consumption + Mock story, so the groups follow the layering:
 * the frozen interface contract first, then the coordinate/error primitives every implementation
 * shares, then the mock and the factory, then the package wiring, the tests and the ADR.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 契约与接口（shared-types 声明 ⇄ renderer 转导出）",
    files: ["packages/shared-types/src/renderer.ts", "packages/renderer/src/renderer.ts"],
  },
  {
    title: "2. 坐标与错误：唯一的视口实现与进程内错误类型",
    files: ["packages/renderer/src/viewport.ts", "packages/renderer/src/errors.ts"],
  },
  {
    title: "3. Mock 后端与 kind 工厂",
    files: [
      "packages/renderer/src/mock-renderer.ts",
      "packages/renderer/src/factory.ts",
      "packages/renderer/src/headless-backend.ts",
      "packages/renderer/src/default-renderer.ts",
      "packages/renderer/src/index.ts",
    ],
  },
  {
    title: "4. 包接线（依赖只有 shared-types）",
    files: ["packages/renderer/package.json", "packages/renderer/tsconfig.json"],
  },
  {
    title: "5. 单测：Mock 全覆盖 + 包面机械校验",
    files: [
      "packages/renderer/test/mock-renderer.test.ts",
      "packages/renderer/test/package-surface.test.ts",
      "packages/renderer/test/default-renderer.test.ts",
    ],
  },
  {
    title: "6. 消费点（UI 只经 Renderer 接口）",
    files: ["apps/ui/src/boot.ts"],
  },
  {
    title: "7. 设计记录",
    files: ["docs/adr/0007-renderer-factory.md"],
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
  "# Story S0-5.1 Renderer 接口与 Mock 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-5-1.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 分层顺序：契约（`shared-types/src/renderer.ts`）→ 坐标/错误原语 → Mock 与工厂 → 包接线 → 单测 → ADR。",
  "> 渲染仍只是一层视图（规则 1）；本 Story 不引入 konva，`konva` 分支按 ADR 0007 抛未实现错误。",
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

const target = resolve(root, "docs/story-S0-5.1-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
