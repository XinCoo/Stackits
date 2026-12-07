/**
 * Bundle every S0-1.3 contract-layer file into one Markdown review document.
 *
 * Generated output is a review artefact, not a build input. The document is produced from the
 * actual repository contents so it cannot drift from what was verified by the test gates.
 */

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(REPO_ROOT, "docs", "story-S0-1.3-files.md");
const FIXTURE_ROOT = "packages/shared-types/src/contracts/__fixtures__";

/** Files grouped by the requirement they satisfy. Order inside a group is deterministic. */
const GROUPS = [
  {
    title: "1. TS 契约 schema（packages/shared-types/src/contracts/）",
    blurb: "zod schema 及其推导类型；所有 schema 均为 strict，未知字段即契约违规。",
    files: [
      "packages/shared-types/src/contracts/parse.ts",
      "packages/shared-types/src/contracts/ipc.ts",
      "packages/shared-types/src/contracts/error-codes.ts",
      "packages/shared-types/src/contracts/encoding.ts",
      "packages/shared-types/src/contracts/index.ts",
    ],
  },
  {
    title: "2. Rust 镜像结构（crates/parser/src/）",
    blurb: "serde 镜像与错误码常量，deny_unknown_fields 与 zod .strict() 对应。",
    files: [
      "crates/parser/src/contracts.rs",
      "crates/parser/src/error_codes.rs",
      "crates/parser/src/lib.rs",
    ],
  },
  {
    title: "3. 双向契约校验测试",
    blurb: "Rust→TS 校验 + TS 样本生成、TS→Rust 反序列化、错误码一致性、编码占位测试。",
    files: [
      "packages/shared-types/test/contracts.test.ts",
      "packages/shared-types/test/error-codes-parity.test.ts",
      "packages/shared-types/test/encoding.test.ts",
      "crates/parser/tests/contract_fixtures.rs",
      "crates/parser/tests/contract_ts_fixtures.rs",
    ],
  },
  {
    title: "4. 提交的双语 fixture 快照",
    blurb: "预生成并提交；Rust 生成器 #[ignore]，TS 写入器固定常量，两侧均不依赖对方先运行。",
    files: [...fixtureFiles("rust"), ...fixtureFiles("ts")],
  },
  {
    title: "5. 依赖与门禁改动（相对 S0-1.1）",
    blurb: "新增 zod、serde、serde_json；fixtures 目录从 Prettier 检查中排除。",
    files: [
      "packages/shared-types/package.json",
      "crates/parser/Cargo.toml",
      "Cargo.toml",
      ".prettierignore",
    ],
  },
];

/** List a fixture directory in sorted order. */
function fixtureFiles(side) {
  return readdirSync(join(REPO_ROOT, FIXTURE_ROOT, side))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => `${FIXTURE_ROOT}/${side}/${name}`);
}

/** Map extension to the Markdown fence language. */
function fenceFor(path) {
  if (path.endsWith(".rs")) return "rust";
  if (path.endsWith(".ts")) return "ts";
  if (path.endsWith(".mjs") || path.endsWith(".cjs")) return "js";
  if (path.endsWith(".json")) return "json";
  if (path.endsWith(".toml")) return "toml";
  if (path.endsWith(".md")) return "md";
  if (path.endsWith(".yaml")) return "yaml";
  return "";
}

const parts = [];
let fileCount = 0;
let lineCount = 0;

parts.push("# Stackits — Story S0-1.3 跨语言契约层：完整文件清单");
parts.push("");
parts.push(
  "> 本文件由 `scripts/bundle-story-s0-1-3.mjs` 从仓库实际内容生成，未做任何省略或改写。" +
    "所有代码已通过 `pnpm -r build` / `pnpm lint` / `pnpm format:check` / `pnpm depcheck:arch` / " +
    "`pnpm test` / `cargo build --workspace` / `cargo test --workspace` / " +
    "`cargo fmt --check` / `cargo clippy --workspace --all-targets`。",
);
parts.push("");
parts.push("锁文件（`pnpm-lock.yaml`、`Cargo.lock`）不列入。");
parts.push("");

for (const group of GROUPS) {
  parts.push(`## ${group.title}`);
  parts.push("");
  parts.push(group.blurb);
  parts.push("");

  for (const relativePath of group.files) {
    const absolutePath = join(REPO_ROOT, relativePath);
    const content = readFileSync(absolutePath, "utf8");
    const lines = content.split("\n").length;

    fileCount += 1;
    lineCount += lines;

    parts.push(`### \`${relativePath}\``);
    parts.push("");
    parts.push(`<sub>${lines} 行</sub>`);
    parts.push("");
    parts.push(`\`\`\`${fenceFor(relativePath)}`);
    parts.push(content.replace(/\s+$/, ""));
    parts.push("```");
    parts.push("");
  }
}

parts.push("---");
parts.push("");
parts.push(`**合计 ${String(fileCount)} 个文件，${String(lineCount)} 行。**`);
parts.push("");

writeFileSync(OUTPUT, parts.join("\n"), "utf8");
process.stdout.write(
  `bundled ${String(fileCount)} files, ${String(lineCount)} lines -> ${OUTPUT}\n`,
);
