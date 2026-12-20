#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-UI-3-files.md` from the files on disk.
 *
 * Same contract as the other bundle scripts: the document is a derived review artefact, never
 * edited by hand, so it cannot drift from the tree it describes. File bodies are reproduced verbatim
 * (`trimEnd` only removes the trailing newline, which the fenced block supplies).
 *
 * S0-UI-3 is the viewport-culling story, so the groups follow the dependency direction: the
 * coordinate-contract clarification first, then the pure culling module, then the Konva backend
 * integration, then package wiring, then tests and the ADR.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 坐标契约（Viewport 口径消歧）",
    files: ["packages/shared-types/src/renderer.ts"],
  },
  {
    title: "2. 纯裁剪模块（无 DOM / 无 Konva / 无捕获组）",
    files: ["packages/renderer/src/culling.ts"],
  },
  {
    title: "3. Konva 后端集成（唯一 Konva 豁免文件）",
    files: ["packages/renderer/src/konva-backend.ts"],
  },
  {
    title: "4. 包接线（顶层导出）",
    files: ["packages/renderer/src/index.ts"],
  },
  {
    title: "5. 单测（纯几何 + 后端分帧集成）",
    files: [
      "packages/renderer/test/culling.test.ts",
      "packages/renderer/test/culling-backend.test.ts",
    ],
  },
  {
    title: "6. 设计记录",
    files: ["docs/adr/0014-viewport-culling.md"],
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
  "# Story S0-UI-3 视口裁剪 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-ui-3.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 分层顺序：坐标口径契约 → 纯裁剪模块 → Konva 后端集成 → 包接线 → 单测 → ADR。",
  "> 硬规则 2（接口零 Konva 泄漏）与硬规则 8（不阻塞 UI）贯穿全篇；ADR 0014 记录两项裁决。",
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

const target = resolve(root, "docs/story-S0-UI-3-files.md");
await mkdir(resolve(root, "docs"), { recursive: true });
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
