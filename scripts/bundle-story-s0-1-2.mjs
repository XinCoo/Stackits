#!/usr/bin/env node
/** Regenerates docs/story-S0-1.2-files.md from the files on disk. */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const groups = [
  {
    title: "1. 文档模型（A.3.1）",
    files: ["packages/shared-types/src/document.ts"],
  },
  {
    title: "2. 矩阵工具（纯函数）",
    files: ["packages/shared-types/src/matrix.ts"],
  },
  {
    title: "3. 渲染接口类型（A.3.2）",
    files: ["packages/shared-types/src/renderer.ts"],
  },
  {
    title: "4. 命令与历史（A.3.3）",
    files: ["packages/shared-types/src/commands.ts"],
  },
  {
    title: "5. 别名桥接层与桶导出",
    files: [
      "packages/shared-types/src/node.ts",
      "packages/shared-types/src/mat2d.ts",
      "packages/shared-types/src/index.ts",
      "packages/renderer/src/renderer.ts",
    ],
  },
  {
    title: "6. 单测",
    files: [
      "packages/shared-types/test/matrix.test.ts",
      "packages/shared-types/test/commands.test.ts",
      "packages/shared-types/test/document.test.ts",
    ],
  },
  {
    title: "7. 受影响的既有文件（改动片段所属文件）",
    files: [
      "packages/renderer/src/default-renderer.ts",
      "packages/services/src/document-factory.ts",
    ],
  },
  {
    title: "8. 配置与文档变更",
    files: ["package.json", "docs/adr/0004-naming-aliases.md"],
  },
];

const out = [
  "# Story S0-1.2 shared-types 骨架 — 完整交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-1-2.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 命名决策见 `docs/adr/0004-naming-aliases.md`：Story 名为主，旧名为类型别名。",
  "",
];
let count = 0;
for (const group of groups) {
  out.push(`## ${group.title}`, "");
  for (const rel of group.files) {
    const body = (await readFile(resolve(root, rel), "utf8")).replace(/^\uFEFF/, "");
    const lang = rel.endsWith(".json")
      ? "json"
      : rel.endsWith(".md")
        ? "markdown"
        : rel.endsWith(".mjs")
          ? "js"
          : "ts";
    out.push(`### \`${rel}\``, "", "```" + lang, body.trimEnd(), "```", "");
    count += 1;
  }
}
const target = resolve(root, "docs/story-S0-1.2-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(
  `[bundle] wrote ${target} — ${count} files, ${out.join("\n").split("\n").length} lines`,
);
