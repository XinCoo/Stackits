#!/usr/bin/env node
/** Regenerates docs/story-S0-7.1-files.md from the files on disk. */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const groups = [
  {
    title: "1. 生成脚本",
    files: ["benchmarks/files/generate.mjs"],
  },
  {
    title: "2. 统计 / 清单脚本",
    files: ["benchmarks/files/count-nodes.mjs"],
  },
  {
    title: "3. 派生数据占位脚本",
    files: ["benchmarks/derived/generate-derived.mjs"],
  },
  {
    title: "4. 说明文档",
    files: ["benchmarks/files/README.md"],
  },
  {
    title: "5. manifest 示例（实际生成结果）",
    files: ["benchmarks/files/manifest.json"],
  },
  {
    title: "6. 配置变更",
    files: ["package.json", ".gitignore"],
  },
];

const out = [
  "# Story S0-7.1 基准文件集 — 完整交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-7-1.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 生成命令：`pnpm bench:gen`（固定随机种子，可复现）。",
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
          : "text";
    out.push(`### \`${rel}\``, "", "```" + lang, body.trimEnd(), "```", "");
    count += 1;
  }
}
const target = resolve(root, "docs/story-S0-7.1-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(
  `[bundle] wrote ${target} — ${count} files, ${out.join("\n").split("\n").length} lines`,
);
