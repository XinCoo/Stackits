#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-4.1b-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: derived review artefact, never hand-edited, so it
 * cannot drift from the tree it describes. Bodies are reproduced verbatim (`trimEnd` only).
 *
 * S0-4.1b implements the bucketed node table from ADR 0008/0009, so the groups follow the path a
 * reviewer needs: public capability symbol -> core implementation -> command fast path -> traversal
 * -> benchmark evidence -> tests -> design record.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 公共契约：能力符号与 NodeTable 接口",
    files: ["packages/shared-types/src/document.ts"],
  },
  {
    title: "2. core：512 桶不可变表与只读代理视图",
    files: [
      "packages/core/src/model/node-table.ts",
      "packages/core/src/model/create-empty-document.ts",
      "packages/core/src/index.ts",
    ],
  },
  {
    title: "3. 命令快路径：表命中走 O(1)，普通 Record 回退",
    files: ["packages/shared-types/src/commands.ts"],
  },
  {
    title: "4. 遍历：免物化键的 forEach 与 O(1) 计数",
    files: ["packages/core/src/traversal.ts"],
  },
  {
    title:
      "5. 性能证据：patch 基准 CLI / 预算（报告由 pnpm bench:patch 生成，见 ADR 0008 与 docs/spike/README.md）",
    files: [
      "benchmarks/runner/suites/patch.mjs",
      "benchmarks/runner/shared.mjs",
      "benchmarks/runner/cli.mjs",
      "benchmarks/runner/suites/gate.mjs",
      "package.json",
    ],
  },
  {
    title: "6. 单测：表语义、快路径与双路径遍历",
    files: [
      "packages/core/test/node-table.test.ts",
      "packages/core/test/create-empty-document.test.ts",
      "packages/core/test/traversal.test.ts",
      "packages/shared-types/test/commands.test.ts",
    ],
  },
  {
    title: "7. 设计记录与调研留档",
    files: [
      "docs/adr/0008-flat-node-table.md",
      "docs/adr/0009-node-table-capability-view.md",
      "docs/spike/README.md",
      "docs/spike/node-table-spike.mjs",
      "docs/spike/proxy-view/proxy-view-spike.mjs",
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

/** @param {string} relativePath */
function languageOf(relativePath) {
  const match = LANGUAGES.find(([extension]) => relativePath.endsWith(extension));
  return match === undefined ? "text" : match[1];
}

const out = [
  "# Story S0-4.1b 分桶节点表实装 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-4-1b.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 分层顺序：公共能力符号 → core 分桶表 → 命令快路径 → 遍历 → 性能证据 → 单测 → ADR 0008/0009 + 调研留档。",
  "> 公共契约 `Readonly<Record<NodeId, SceneNode>>` 零改动（ADR 0009）：桶是性能实现细节，不进入契约与落盘格式。",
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

const target = resolve(root, "docs/story-S0-4.1b-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
