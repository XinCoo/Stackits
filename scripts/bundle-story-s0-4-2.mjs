#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-4.2-files.md` from the files on disk.
 * Same contract as the other bundle scripts: derived review artefact, never hand-edited.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 跨语言契约：zod 唯一源、错误码、双向 fixtures",
    files: [
      "packages/shared-types/src/contracts/project.ts",
      "packages/shared-types/src/contracts/error-codes.ts",
      "packages/shared-types/src/contracts/index.ts",
      "packages/shared-types/src/contracts/__fixtures__/rust/project-frame-header.json",
      "packages/shared-types/src/contracts/__fixtures__/ts/project-frame-header.json",
      "packages/shared-types/src/contracts/__fixtures__/rust/save-frame-meta.json",
      "packages/shared-types/src/contracts/__fixtures__/ts/save-frame-meta.json",
    ],
  },
  {
    title: "2. Rust serde 镜像：IPC 信封与稳定错误码",
    files: ["crates/contracts/src/lib.rs", "crates/contracts/src/error_codes.rs"],
  },
  {
    title: "3. core：帧编解码、摊平/水合与公共导出",
    files: [
      "packages/core/src/model/project-io.ts",
      "packages/core/src/model/node-table.ts",
      "packages/core/src/index.ts",
    ],
  },
  {
    title: "4. 宿主：ZIP32 容器、raw IPC 命令与注册",
    files: [
      "apps/desktop/src-tauri/src/project_io.rs",
      "apps/desktop/src-tauri/src/commands.rs",
      "apps/desktop/src-tauri/src/lib.rs",
      "apps/desktop/src-tauri/Cargo.toml",
      "Cargo.toml",
    ],
  },
  {
    title: "5. 前端：raw 传输、Worker 与主线程入口",
    files: [
      "packages/services/src/ipc/invoke.ts",
      "apps/ui/src/tauri-bridge.ts",
      "apps/ui/src/project-worker.ts",
      "apps/ui/web/project.worker.ts",
      "apps/ui/web/project-worker-client.ts",
      "apps/ui/web/main.tsx",
      "apps/ui/src/index.ts",
    ],
  },
  {
    title: "6. 单测与快照校验",
    files: [
      "packages/core/test/project-io.test.ts",
      "apps/ui/test/project-worker.test.ts",
      "packages/shared-types/test/contracts.test.ts",
      "crates/parser/tests/contract_fixtures.rs",
      "crates/parser/tests/contract_ts_fixtures.rs",
    ],
  },
  {
    title: "7. 性能证据与门禁接线",
    files: [
      "benchmarks/runner/suites/project.mjs",
      "benchmarks/runner/cli.mjs",
      "benchmarks/runner/suites/gate.mjs",
      "package.json",
      ".gitignore",
    ],
  },
  {
    title: "8. 设计记录与交付说明",
    files: ["docs/adr/0010-project-container-framing.md", "docs/story-S0-4.2-files.md"],
  },
];

const LANGUAGES = [
  [".json", "json"],
  [".md", "markdown"],
  [".mjs", "js"],
  [".js", "js"],
  [".tsx", "tsx"],
  [".ts", "ts"],
  [".rs", "rust"],
  [".toml", "toml"],
];

/** @param {string} p */
function languageOf(p) {
  const hit = LANGUAGES.find(([ext]) => p.endsWith(ext));
  return hit === undefined ? "text" : hit[1];
}

const out = [
  "# Story S0-4.2 磁盘持久化 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-4-2.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 分层顺序：跨语言契约 → Rust 镜像 → core 帧与水合 → 宿主 ZIP/IPC → 前端 Worker → 测试 → 性能证据 → 设计记录。",
  "",
];

let count = 0;
for (const group of groups) {
  out.push(`## ${group.title}`, "");
  for (const p of group.files) {
    const body = (await readFile(resolve(root, p), "utf8")).replace(/^\uFEFF/, "");
    out.push(`### \`${p}\``, "", "```" + languageOf(p), body.trimEnd(), "```", "");
    count += 1;
  }
}

const target = resolve(root, "docs/story-S0-4.2-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
