#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-6.1-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: the document is a derived review artefact, never
 * edited by hand, so it cannot drift from the tree it describes. File bodies are reproduced verbatim
 * (`trimEnd` only removes the trailing newline, which the fenced block supplies).
 *
 * S0-6.1 is the Rust streaming-parse core, so the groups follow the data flow: the frozen wire
 * contracts first, then the derived classification layer, then the event-driven parser, then the
 * CLI and the benchmark harness, then the build wiring and tests.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 契约基线：错误码（TS 唯一源 ⇄ Rust 镜像）",
    files: [
      "packages/shared-types/src/contracts/error-codes.ts",
      "crates/contracts/src/error_codes.rs",
    ],
  },
  {
    title: "2. ParseDomain 契约镜像（Rust）",
    files: ["crates/parser/src/contracts.rs"],
  },
  {
    title: "3. 分类层与事件驱动解析器",
    files: ["crates/parser/src/flat_ast.rs", "crates/parser/src/stream.rs"],
  },
  {
    title: "4. CLI：parse-bench（stdout=FlatAst JSON，stderr=统计）",
    files: ["crates/parser/src/cli.rs"],
  },
  {
    title: "5. Criterion 基准：B1–B5 + JSON 报告 + 预算/告警线",
    files: ["crates/parser/benches/parse-svg-bench.rs"],
  },
  {
    title: "6. 构建与接线",
    files: ["crates/parser/Cargo.toml", "crates/parser/src/lib.rs", "package.json"],
  },
  {
    title: "7. 设计记录",
    files: ["docs/adr/0006-flatnode-kind-string.md"],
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
  "# Story S0-6.1 Rust 流式解析骨架 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-6-1.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 数据流：契约（`contracts.rs`）→ 分类层（`flat_ast.rs`）→ 事件驱动解析（`stream.rs`）→ CLI/基准。",
  "> 文档模型仍是唯一真相（规则 1）；本 Story 只建无损扁平树，安全过滤留给 S0-6.2。",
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

const target = resolve(root, "docs/story-S0-6.1-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
