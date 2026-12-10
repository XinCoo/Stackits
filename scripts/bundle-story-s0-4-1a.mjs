#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-4.1a-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: the document is a derived review artefact, never
 * edited by hand, so it cannot drift from the tree it describes. File bodies are reproduced verbatim
 * (`trimEnd` only removes the trailing newline, which the fenced block supplies).
 *
 * S0-4.1a is the contract-flattening story, so the groups follow the dependency order a reader has
 * to follow: the schema first (what a document *is*), then the error code it can produce on both
 * sides of the language boundary, then the command contract that reads the table, then the new
 * `core` skeleton, then the three consumers that had to migrate, then the tests, then the ADR.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 契约：扁平节点表（schemaVersion 2）",
    files: ["packages/shared-types/src/document.ts"],
  },
  {
    title: "2. 错误码：两侧同名（parity 测试覆盖）",
    files: [
      "packages/shared-types/src/contracts/error-codes.ts",
      "crates/contracts/src/error_codes.rs",
    ],
  },
  {
    title: "3. 命令契约：只改表里的一条",
    files: ["packages/shared-types/src/commands.ts"],
  },
  {
    title: "4. core：空文档骨架（唯一构造点）",
    files: ["packages/core/src/model/create-empty-document.ts", "packages/core/src/index.ts"],
  },
  {
    title: "5. 消费方迁移：表 + childIds",
    files: [
      "packages/core/src/traversal.ts",
      "packages/renderer/src/headless-backend.ts",
      "packages/services/src/document-factory.ts",
    ],
  },
  {
    title: "6. 单测：迁移后的断言与样本",
    files: [
      "packages/core/test/create-empty-document.test.ts",
      "packages/core/test/traversal.test.ts",
      "packages/shared-types/test/document.test.ts",
      "packages/shared-types/test/commands.test.ts",
      "packages/renderer/test/headless-backend.test.ts",
      "packages/renderer/test/default-renderer.test.ts",
      "packages/renderer/test/mock-renderer.test.ts",
      "packages/services/test/document-factory.test.ts",
    ],
  },
  {
    title: "7. 设计记录",
    files: ["docs/adr/0008-flat-node-table.md"],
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
  "# Story S0-4.1a 文档模型契约扁平化 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-4-1a.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 分层顺序：schema（`document.ts`）→ 错误码两侧 → 命令契约 → `core` 骨架 → 三个消费方 → 单测 → ADR 0008。",
  "> 模型仍是唯一真相（规则 1）：本节只把它的**存储形态**从嵌套树改成扁平表，渲染引擎依然只是视图。",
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

const target = resolve(root, "docs/story-S0-4.1a-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
