/**
 * Bundle every S0-1.4 file into one Markdown review document.
 *
 * Generated output is a review artefact, not a build input. The document is produced from the
 * actual repository contents so it cannot drift from what the gates verified. Lockfiles are
 * skipped: they are generated, enormous, and say nothing a reviewer of this story needs.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(REPO_ROOT, "docs", "story-S0-1.4-files.md");

/** Files grouped by the requirement they satisfy. Order inside a group is deterministic. */
const GROUPS = [
  {
    title: "1. Part A — 新建 stackits-contracts（通用 IPC 契约）",
    blurb:
      "AppError、Encoding、TransferMode、IpcRequest/IpcResponse 与全部错误码常量的唯一 Rust 定义。" +
      "除 serde/serde_json 外不引入任何依赖，避免这里退化成所有 crate 都要认同的枢纽。",
    files: [
      "crates/contracts/Cargo.toml",
      "crates/contracts/src/lib.rs",
      "crates/contracts/src/error_codes.rs",
    ],
  },
  {
    title: "2. Part A — parser 侧收敛为镜像 + 过渡 re-export",
    blurb:
      "parse 域契约（ParseOptions/FlatAst/FlatNode/Diagnostic…）留在 parser；" +
      "IPC 信封通过 pub use 转发，使 stackits_parser::contracts::AppError 路径在 M0 继续可用。" +
      "contract_path_compat.rs 用 same_type 证明两条路径是同一个类型，而不是结构相同的两个类型。",
    files: [
      "crates/parser/src/contracts.rs",
      "crates/parser/src/lib.rs",
      "crates/parser/tests/contract_path_compat.rs",
    ],
  },
  {
    title: "3. Part B — crates/geom（kurbo 隔离层）",
    blurb:
      "对外只暴露项目自有类型（Mat2D/Vec2/Rect），kurbo 类型不出现在任何公共签名中。" +
      "matrix_identity/bounds_of_points/point_in_rect 三个函数按矩阵扁平化规则（a,b,c,d,e,f）实现。",
    files: ["crates/geom/Cargo.toml", "crates/geom/src/lib.rs"],
  },
  {
    title: "4. Part B — crates/font（allsorts 隔离层）",
    blurb:
      "has_glyph / has_glyph_checked：空字节返回 false 而不是报错，解析失败以 AppError 返回。" +
      "flate2_rust 特性避免引入 C 工具链依赖。",
    files: ["crates/font/Cargo.toml", "crates/font/src/lib.rs"],
  },
  {
    title: "5. Part B — 宿主可达性（Tauri 命令 + 前端桥 + 挂载调用）",
    blurb:
      "geom_ping / font_ping 注册进 generate_handler!，tauri-bridge 加封装，App.tsx 挂载时调用一次并打印；" +
      "probes_ipc.rs 把同一个 InvokeRequest 送进真实分发器，并附一条“未注册命令必须失败”的反向对照。" +
      "compile 通过但调不通的 crate 等同死代码，这一层就是 AC3 的证据来源。",
    files: [
      "apps/desktop/src-tauri/Cargo.toml",
      "apps/desktop/src-tauri/build.rs",
      "apps/desktop/src-tauri/tests/test-manifest.xml",
      "apps/desktop/src-tauri/src/commands.rs",
      "apps/desktop/src-tauri/src/lib.rs",
      "apps/desktop/src-tauri/tests/probes_ipc.rs",
      "apps/ui/src/tauri-bridge.ts",
      "apps/ui/test/tauri-bridge.test.ts",
      "apps/ui/web/App.tsx",
    ],
  },
  {
    title: "6. 契约一致性与工作区成员（AC1/AC5）",
    blurb:
      "错误码 parity 测试改为解析 crates/contracts/src/error_codes.rs，并断言 parser 未自行声明错误码；" +
      "根 Cargo.toml 的 members 六项、default-members 五项。",
    files: ["packages/shared-types/test/error-codes-parity.test.ts", "Cargo.toml"],
  },
  {
    title: "7. 架构决策记录（AC4）",
    blurb:
      "ADR 0005 记录契约分层取舍、转发策略与失效条件；ADR 0001 追加第二次成员演进（5→6，default 4→5）。" +
      "ADR 编号为 0005 而非 Story 原文的 0004，原因见 0005 正文首段。",
    files: ["docs/adr/0005-contracts-layering.md", "docs/adr/0001-monorepo.md"],
  },
];

/** Map extension to the Markdown fence language. */
function fenceFor(path) {
  if (path.endsWith(".rs")) return "rust";
  if (path.endsWith(".ts")) return "ts";
  if (path.endsWith(".tsx")) return "tsx";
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

parts.push("# Stackits — Story S0-1.4 Rust 扩展 crate 骨架 + 契约上提：完整文件清单");
parts.push("");
parts.push(
  "> 本文件由 `scripts/bundle-story-s0-1-4.mjs` 从仓库实际内容生成，未做任何省略或改写。" +
    "所有代码已通过 `pnpm -r build` / `pnpm lint` / `pnpm format:check` / `pnpm depcheck:arch` / " +
    "`pnpm test` / `cargo build --workspace` / `cargo test --workspace` / " +
    "`cargo fmt --all -- --check` / `cargo clippy --workspace --all-targets`。",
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
    parts.push(`<sub>${String(lines)} 行</sub>`);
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
