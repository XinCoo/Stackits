#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-2.2-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: the document is a derived review artefact, never
 * edited by hand, so it cannot drift from the tree it describes. File bodies are reproduced verbatim
 * (`trimEnd` only removes the trailing newline, which the fenced block supplies).
 *
 * S0-2.2 is an IPC substrate story, so the groups follow the layering diagram in the story brief:
 * Rust host plumbing first, then the frontend transport/client, then the panel that exercises it,
 * then the contracts and the tests that pin both directions.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. Rust 侧：IPC 基座（mod/error/encoding/transfer/commands）",
    files: [
      "apps/desktop/src-tauri/src/ipc/mod.rs",
      "apps/desktop/src-tauri/src/ipc/error.rs",
      "apps/desktop/src-tauri/src/ipc/encoding.rs",
      "apps/desktop/src-tauri/src/ipc/transfer.rs",
      "apps/desktop/src-tauri/src/ipc/commands.rs",
    ],
  },
  {
    title: "2. Rust 侧：日志落盘与宿主装配",
    files: [
      "apps/desktop/src-tauri/src/logging.rs",
      "apps/desktop/src-tauri/src/lib.rs",
      "apps/desktop/src-tauri/src/commands.rs",
      "apps/desktop/src-tauri/Cargo.toml",
    ],
  },
  {
    title: "3. 前端侧：传输层 invoke、客户端 client、业务桥 tauri-bridge",
    files: [
      "packages/services/src/ipc/invoke.ts",
      "packages/services/src/ipc/client.ts",
      "packages/services/src/index.ts",
      "apps/ui/src/tauri-bridge.ts",
    ],
  },
  {
    title: "4. 前端侧：调试面板与挂载",
    files: ["apps/ui/web/DebugPanel.tsx", "apps/ui/web/App.tsx", "apps/ui/web/style.css"],
  },
  {
    title: "5. 跨语言契约：错误码、IPC 信封、fixtures",
    files: [
      "packages/shared-types/src/contracts/error-codes.ts",
      "packages/shared-types/src/contracts/ipc.ts",
      "crates/contracts/src/error_codes.rs",
      "crates/contracts/src/lib.rs",
    ],
  },
  {
    title: "6. 契约 fixtures（双向快照，逐文件）",
    files: [
      "packages/shared-types/src/contracts/__fixtures__/rust/app-info.json",
      "packages/shared-types/src/contracts/__fixtures__/rust/echo-args-null.json",
      "packages/shared-types/src/contracts/__fixtures__/rust/echo-args-nested.json",
      "packages/shared-types/src/contracts/__fixtures__/rust/echo-result-null.json",
      "packages/shared-types/src/contracts/__fixtures__/ts/app-info.json",
      "packages/shared-types/src/contracts/__fixtures__/ts/echo-args-null.json",
      "packages/shared-types/src/contracts/__fixtures__/ts/echo-args-nested.json",
      "packages/shared-types/src/contracts/__fixtures__/ts/echo-result-null.json",
    ],
  },
  {
    title: "7. 测试：前端传输/客户端、宿主 IPC、契约双向",
    files: [
      "packages/services/test/ipc.test.ts",
      "apps/desktop/src-tauri/tests/ipc_substrate.rs",
      "apps/ui/test/tauri-bridge.test.ts",
      "packages/shared-types/test/contracts.test.ts",
      "packages/shared-types/test/error-codes-parity.test.ts",
      "crates/parser/tests/contract_ts_fixtures.rs",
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

/** Pick the fence language for a path, defaulting to plain text. */
function languageOf(relativePath) {
  const match = LANGUAGES.find(([extension]) => relativePath.endsWith(extension));
  return match === undefined ? "text" : match[1];
}

const out = [
  "# Story S0-2.2 IPC 骨架 — 完整交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-2-2.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> IPC 分层：`tauri-bridge.ts`（业务命令） → `invoke.ts`（传输） → Rust `ipc::*`（命令/编解码/分块/错误）。",
  "> 跨语言错误只用稳定错误码（架构规则 12）；契约唯一源在 `packages/shared-types/src/contracts/`。",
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

const target = resolve(root, "docs/story-S0-2.2-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
