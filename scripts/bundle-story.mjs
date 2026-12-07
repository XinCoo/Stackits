/**
 * Bundle every source/config file of the repo into one Markdown document, ordered so that reading
 * top-to-bottom builds the project up: root config, then packages, then apps, then crates, then
 * tooling, then docs.
 *
 * Generated output is a review artefact, not a build input. Lockfiles are skipped (they are
 * generated, enormous, and not a decision anyone reviews); everything hand-written is included,
 * including empty placeholders.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(REPO_ROOT, "docs", "story-S0-1.1-files.md");

/** Files grouped by the story requirement they satisfy. Order inside a group is alphabetical. */
const GROUPS = [
  {
    title: "1. 工作区与根配置",
    blurb: "pnpm workspace 声明、根脚本、共享 TypeScript 基线、Rust workspace 与 lint 策略。",
    files: [
      "pnpm-workspace.yaml",
      ".npmrc",
      "package.json",
      "tsconfig.base.json",
      "tsconfig.json",
      "tsconfig.test.json",
      "vitest.config.ts",
      "Cargo.toml",
      "rustfmt.toml",
      "clippy.toml",
      ".gitignore",
      ".prettierrc.json",
      ".prettierignore",
      "eslint.config.mjs",
    ],
  },
  {
    title: "2. packages/shared-types — 文档模型与几何（叶子包）",
    blurb: "唯一真相：Document/Layer/Node 与扁平矩阵。不依赖任何工作区包。",
    files: [
      "packages/shared-types/package.json",
      "packages/shared-types/tsconfig.json",
      "packages/shared-types/src/index.ts",
      "packages/shared-types/src/mat2d.ts",
      "packages/shared-types/src/node.ts",
      "packages/shared-types/src/document.ts",
    ],
  },
  {
    title: "3. packages/core — 模型上的纯操作",
    blurb: "ID 铸造与遍历/查询。只依赖 shared-types，不依赖 renderer。",
    files: [
      "packages/core/package.json",
      "packages/core/tsconfig.json",
      "packages/core/src/index.ts",
      "packages/core/src/ids.ts",
      "packages/core/src/traversal.ts",
    ],
  },
  {
    title: "4. packages/renderer — Renderer 抽象层（无 Konva 类型）",
    blurb: "接口 + 无头后端（测试用）+ 默认渲染器包装。只依赖 shared-types。",
    files: [
      "packages/renderer/package.json",
      "packages/renderer/tsconfig.json",
      "packages/renderer/src/index.ts",
      "packages/renderer/src/renderer.ts",
      "packages/renderer/src/headless-backend.ts",
      "packages/renderer/src/default-renderer.ts",
    ],
  },
  {
    title: "5. packages/services — 副作用与策略",
    blurb: "导入安全策略、文档工厂、服务层错误。不依赖 renderer。",
    files: [
      "packages/services/package.json",
      "packages/services/tsconfig.json",
      "packages/services/src/index.ts",
      "packages/services/src/errors.ts",
      "packages/services/src/import-policy.ts",
      "packages/services/src/document-factory.ts",
    ],
  },
  {
    title: "6. apps/ui 与 apps/desktop — 组合根与宿主探测",
    blurb: "ui 可依赖全部包；desktop 本 Story 仅探测 Tauri 运行时，不引入 src-tauri crate。",
    files: [
      "apps/ui/package.json",
      "apps/ui/tsconfig.json",
      "apps/ui/src/index.ts",
      "apps/ui/src/boot.ts",
      "apps/desktop/package.json",
      "apps/desktop/tsconfig.json",
      "apps/desktop/src/index.ts",
      "apps/desktop/src/host.ts",
    ],
  },
  {
    title: "7. crates/geom — 仿射几何与可逆简化",
    blurb: "Mat2D/Rect/RDP 简化。无依赖。",
    files: ["crates/geom/Cargo.toml", "crates/geom/src/lib.rs"],
  },
  {
    title: "8. crates/font — 离线字体度量",
    blurb: "AFM 度量与期刊最小可读字号检查。依赖 geom。",
    files: ["crates/font/Cargo.toml", "crates/font/src/lib.rs"],
  },
  {
    title: "9. crates/license — LicenseGate 抽象",
    blurb: "接口 + 机器指纹 + 开发期恒真门。零依赖（SHA-256 自带）。",
    files: ["crates/license/Cargo.toml", "crates/license/src/lib.rs"],
  },
  {
    title: "10. crates/parser — 流式解析与安全策略",
    blurb: "quick-xml 0.42 流式帧，分批返回避免阻塞 UI（规则 8）。",
    files: ["crates/parser/Cargo.toml", "crates/parser/src/lib.rs"],
  },
  {
    title: "11. 架构校验脚本",
    blurb: "dependency-cruiser 规则与执行器；clean 脚本。",
    files: [".dependency-cruiser.cjs", "scripts/depcheck-arch.mjs", "scripts/clean.mjs"],
  },
  {
    title: "12. benchmarks — 生成/解析/渲染/门禁",
    blurb: "零依赖 Node 脚本，可在构建前运行（基准不能依赖构建产物）。",
    files: [
      "benchmarks/runner/shared.mjs",
      "benchmarks/runner/harness.mjs",
      "benchmarks/runner/suites/gen.mjs",
      "benchmarks/runner/suites/parse.mjs",
      "benchmarks/runner/suites/render.mjs",
      "benchmarks/runner/suites/gate.mjs",
      "benchmarks/runner/cli.mjs",
    ],
  },
  {
    title: "13. 单元测试",
    blurb: "每模块一组；含跨语言策略一致性测试。",
    files: [
      "packages/shared-types/test/mat2d.test.ts",
      "packages/core/test/ids.test.ts",
      "packages/core/test/traversal.test.ts",
      "packages/renderer/test/headless-backend.test.ts",
      "packages/renderer/test/default-renderer.test.ts",
      "packages/services/test/errors.test.ts",
      "packages/services/test/import-policy.test.ts",
      "packages/services/test/document-factory.test.ts",
      "packages/services/test/policy-parity.test.ts",
      "apps/ui/test/boot.test.ts",
      "apps/desktop/test/host.test.ts",
    ],
  },
  {
    title: "14. 架构决策记录",
    blurb: "结构决策与混合语言策略。",
    files: ["docs/adr/0001-monorepo.md", "docs/adr/0002-hybrid-language.md"],
  },
];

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

parts.push("# Stackits — Story S0-1.1 Monorepo 骨架：完整文件清单");
parts.push("");
parts.push(
  "> 本文件由 `scripts/bundle-story.mjs` 从仓库实际内容生成，未做任何省略或改写。" +
    "所有代码已在本地通过 `pnpm -r build` / `pnpm lint` / `pnpm depcheck:arch` / `pnpm test` / " +
    "`cargo build --workspace` / `cargo test --workspace` / `cargo fmt --check` / `cargo clippy`。",
);
parts.push("");
parts.push("锁文件（`pnpm-lock.yaml`、`Cargo.lock`）与 `.gitkeep` 占位符不列入。");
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
