#!/usr/bin/env node
/**
 * Regenerates `docs/story-S0-UI-1-files.md` from the files on disk.
 * Same contract as the other bundle scripts: derived review artefact, never hand-edited.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();

const groups = [
  {
    title: "1. 纯逻辑层：打开编排、运行时组合、IO 状态与视口换算",
    files: [
      "apps/ui/src/open-flow.ts",
      "apps/ui/src/runtime.ts",
      "apps/ui/src/stores/io-status-store.ts",
      "apps/ui/src/viewport-math.ts",
      "apps/ui/src/viewport-sync.ts",
      "apps/ui/src/index.ts",
    ],
  },
  {
    title: "2. React 接线：App 装配、外壳动作与状态栏、上下文",
    files: [
      "apps/ui/web/App.tsx",
      "apps/ui/web/layout/AppShell.tsx",
      "apps/ui/web/stores-context.tsx",
      "apps/ui/web/style.css",
    ],
  },
  {
    title: "3. 单测与集成测试",
    files: [
      "apps/ui/test/open-flow.test.ts",
      "apps/ui/test/viewport-math.test.ts",
      "apps/ui/web/test/open-flow.test.tsx",
    ],
  },
  {
    title: "4. 手动验收脚本与包脚本",
    files: ["docs/manual-test-m0-open.md", "package.json"],
  },
  {
    title: "5. 设计记录",
    files: ["docs/adr/0013-ui-open-runtime-composition.md"],
  },
];

const LANGUAGES = [
  [".json", "json"],
  [".md", "markdown"],
  [".mjs", "js"],
  [".tsx", "tsx"],
  [".ts", "ts"],
  [".css", "css"],
];

/** @param {string} p */
function languageOf(p) {
  const hit = LANGUAGES.find(([ext]) => p.endsWith(ext));
  return hit === undefined ? "text" : hit[1];
}

const header = [
  "# Story S0-UI-1 端到端集成 交付文件",
  "",
  "> 本文件由 `node scripts/bundle-story-s0-ui-1.mjs` 从仓库实际文件生成，请勿手工编辑。",
  "> 分层顺序：纯逻辑编排 → React 接线 → 测试 → 手动脚本 → 设计记录。",
  "",
  "## 设计说明",
  "",
  "- 文件树：`apps/ui/src/{open-flow,runtime,viewport-math,viewport-sync}.ts` 与 `apps/ui/src/stores/io-status-store.ts` 为注入式纯逻辑；`apps/ui/web/{App.tsx,layout/AppShell.tsx,stores-context.tsx,style.css}` 只调动作、只读状态。",
  "- 关键接口：`createOpenFlow(deps) → {openFile(path?), openStackits(path), handleMenuAction(action,payload?)}`；`createEditorRuntime(options) → {stores, io, renderer, openFile, openStackits, handleMenuAction, dispose}`；`createIoStatusStore() → StoreApi<IoStatusState & IoStatusActions>`；`bindViewportSync(stores, renderer) → () => void`。",
  "- 架构裁决（用户确认）：编排放 `apps/ui/src` 服务层；IO 状态独立 store；视口事件进 app store、`viewport-sync.ts` 唯一调用 `renderer.setViewport()`。ADR 0013 记录备选与否决理由。",
  "- 契约变更：无。宿主 `pickOpenFile` / `parse_svg_file` / `load_stackits_file` 命令、zod/serde 契约、错误码与 fixtures 均沿用 S0-2.2 / S0-6.2 / S0-4.2，不新增跨语言边界（硬规则 13）。",
  "",
  "## 验收自检表（AC）",
  "",
  "| AC | 状态 | 验证方式与证据 |",
  "| --- | --- | --- |",
  "| AC1 B1 ≤5s + 缩放平移 | ⚠️ 自动化代理通过，真人未实测 | `packages/services/test/parse-render-integration.test.ts` 的真实 B1（50207 节点）经 ParsePipeline → HeadlessBackend 完成（实测 2218ms）；`apps/ui/web/test/open-flow.test.tsx` 的 wheel/pointer 用例证明视口事件驱动 renderer.setViewport；`pnpm tauri dev` 真人验收脚本见 `docs/manual-test-m0-open.md`，本环境未执行 GUI |",
  "| AC2 安全报告可见 | ✅ | `apps/ui/test/open-flow.test.ts` 断言 `SecurityReport.stripped` 入 IO store；`apps/ui/web/test/open-flow.test.tsx` 断言状态栏显示 `security: 1 stripped` |",
  "| AC3 `.stackits` 往返 | ✅ | `apps/ui/test/open-flow.test.ts` 的 `opens a .stackits frame and hydrates the document` 用真实帧编码 + decodeDocument + deserializeDocument + render 完成闭环 |",
  "| AC4 主线程无 ≥100ms 阻塞 | ⚠️ 代理指标通过，DevTools 未实测 | S0-6.2 `maxSliceMs < 50` 切片让出用例 + `pnpm bench:gate`；DevTools Performance 真人观测列在 `docs/manual-test-m0-open.md`，本环境未执行 GUI |",
  "| AC5 门禁全绿 | ✅ | `pnpm verify` EXIT=0（Node 511 / Web 24 测试全绿）；`cargo test --workspace` EXIT=0 |",
  "",
  "## 依赖清单",
  "",
  "- 新增生产依赖：0。复用 `@stackits/shared-types`、`@stackits/core`、`@stackits/services`、`@stackits/renderer`、`zustand/vanilla`。",
  "- 新增开发依赖：0。测试复用既有 Vitest、@testing-library/react、jsdom。",
  "- 新增包脚本：`bundle:story:s0-ui-1`（仅生成派生交付文档）。",
  "",
  "## 防错自检 A–I",
  "",
  "| 项 | 状态 | 依据 |",
  "| --- | --- | --- |",
  "| A 属性/键名大小写 | 不涉及 | 本 Story 不读写 SVG 属性；扩展名识别走 `extensionOf` 小写归一，并由打开流程用例覆盖 |",
  "| B 命名空间属性 | 不涉及 | 前缀归一沿用 ADR 0003 与 S0-6.2 的 Rust 侧处理，本 Story 不再引入前缀区分 |",
  '| C 取值缺失/空/非法 | ✅ 涉及 | `extensionOf("")` → 稳定错误码；dialog 取消 → no-op；`clampScale(NaN)` → 1、`zoomAt(NaN)` 原样返回、`toRendererViewport(0×0)` → 1×1；三条单测覆盖 |',
  "| D 正则捕获组 | ✅ 涉及 | `baseName` 仅用 `split(/[\\\\/]/)` 无捕获组；本 Story 未用正则做校验/提取，不存在索引错位 |",
  "| E CLI 参数解析 | 不涉及 | 未新增 CLI；`bundle` 与 `bench` 脚本未改 |",
  "| F Windows 测试二进制与系统 DLL | 不涉及 | 未新增/修改 Rust 测试目标；`cargo test --workspace` EXIT=0 |",
  '| G Windows 文本写入/BOM | ✅ 涉及 | 新增/修改文本文件均由 apply_patch / Node `writeFile(...,"utf8")` 写入；commit message 用 `git -m`；见下方提交记录 |',
  "| H AppError vs Diagnostic | ✅ 涉及 | `toIoError` 仅取 `AppIpcError` / `ProjectDocumentError` 的 code；内容告警经 `setSecurity` 独立字段；失败用例断言错误码且文档不变 |",
  "| I JSDoc 闭合 | ✅ 涉及 | 五个新增 TS 文件与三处修改文件的 JSDoc 均闭合；`pnpm typecheck:test` / `pnpm typecheck:web` 随 `pnpm verify` 通过 |",
  "",
];

const out = [...header];
let count = 0;
for (const group of groups) {
  out.push(`## ${group.title}`, "");
  for (const p of group.files) {
    const body = (await readFile(resolve(root, p), "utf8")).replace(/^\uFEFF/, "");
    out.push(`### \`${p}\``, "", "```" + languageOf(p), body.trimEnd(), "```", "");
    count += 1;
  }
}

const target = resolve(root, "docs/story-S0-UI-1-files.md");
await writeFile(target, out.join("\n"), "utf8");
console.log(`wrote ${target}: ${count} files, ${out.join("\n").split("\n").length} lines`);
