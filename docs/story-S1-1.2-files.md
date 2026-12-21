# S1-1.2 交付说明 — core 编辑命令层 + History 适配

- Story：S1-1.2（编辑命令层：add/remove/set-props/move + History）
- 日期：2026-12-21
- ADR：0016（编辑命令层归属与 MoveNode 重父扩展）

## 改动文件（仓库相对路径）

新增：

- `packages/core/src/commands/_internal.ts` — 内部写入原语：`applyNodeWrites` / `childIdsOf` / `writeChildIds` / `insertChildId` / `removeChildId` / `findParentRef`，`NodeWrite` / `ParentRef` 类型。node-table 能力优先 + 普通记录 spread 回退，禁止全量克隆。
- `packages/core/src/commands/types.ts` — `NodeCommand` / `NodePropsPatch` / `ParentChange`，re-export `ParentRef`。
- `packages/core/src/commands/set-node-props.ts` — `createSetNodePropsCommand` / `isSetNodePropsCommand`；`FORBIDDEN_FIELDS` 运行时过滤；惰性 before 快照 + `snapshot()` 合并。
- `packages/core/src/commands/add-node.ts` — `createAddNodeCommand` / `isAddNodeCommand`。
- `packages/core/src/commands/remove-node.ts` — `createRemoveNodeCommand` / `isRemoveNodeCommand`；首次 apply 捕获节点/父引用/绘制序，undo 精确还原。
- `packages/core/src/commands/move-node.ts` — `createMoveNodeCommand` / `isMoveNodeCommand`；`parentChange` 重父，transform-only 可合并、重父永不合并。
- `packages/core/src/commands/index.ts` — 命令层统一导出。
- `packages/core/src/history.ts` — `History<TDocument>` 薄适配（re-export shared-types 泛型 History，新增 `push` 别名）。
- `packages/core/test/commands.test.ts` — 24 单测（往返一致、Proxy 只读、merge/redo/重入/limit、originalD 不可变、重父还原）。
- `benchmarks/runner/suites/command.mjs` — 三档规模 × 四命令基准 suite（apply+revert 往返）。

修改：

- `packages/core/src/index.ts` — 导出命令层与 History 适配。
- `benchmarks/runner/shared.mjs` — `FILE_NAMES.command` / `SUITE_NAMES` 加 `command`。
- `benchmarks/runner/cli.mjs` — 注册 `command` / `command:gate` 用例与门禁。
- `benchmarks/runner/suites/gate.mjs` — `BUDGETS.command` 12 条（p95 ≤ 5ms）。
- `package.json` — 新增 `bench:command` 脚本。
- `.dependency-cruiser.cjs` — 新增 `core-does-not-depend-on-ui` 规则（10 条规则）。

## 关键接口

```ts
// packages/core/src/commands/types.ts
export type NodeCommand = Command<DocumentModel>;
export type NodePropsPatch = PartialNode<SceneNode>; // 剔除 id/kind/parentId/originalD
export interface ParentChange { readonly from: ParentRef; readonly to: ParentRef; }

// packages/core/src/commands/move-node.ts
export interface MoveNodeInput {
  nodeId: string;
  from: ParentRef;
  to: ParentRef;
  parentChange?: ParentChange;
  transform?: Partial<Matrix>;
  label?: string;
}

// packages/core/src/history.ts
export class History<TDocument = DocumentModel> extends SharedHistory<TDocument> {
  push(command: Command<TDocument>): TDocument; // execute 别名
}
```

## 依赖与许可证

- 零新增运行时依赖。命令层只依赖既有 `@stackits/shared-types`。
- 基准 suite 复用 `@stackits/core` 现有导出，无新 devDependency。

## 契约变更

- 无跨语言（TS/Rust）契约变更，无错误码新增，无 fixtures 变更。
- 纯 TS 内部类型扩展：`MoveNodeInput.parentChange` 为可选字段，向后兼容。

## 实测数据

- `pnpm verify`：全绿 —— lint / format:check / depcheck（151 modules，10 rules，0 violations）/ build / typecheck:test / typecheck:web / test（Node 593 测试，40 文件）/ test:web（Web 24 测试，3 文件）。
- `pnpm bench:command`：12/12 全绿，p95 ≤ 5ms。
  - 1000 节点：0.023–0.042ms
  - 20000 节点：0.014–0.025ms
  - 200000 节点：set-props 0.273ms / add 0.713ms / remove 0.497ms / move 0.378ms
  - 结果写入 `benchmarks/derived/command-bench.json`。
- `cargo fmt --all -- --check`：退出码 0。
- `cargo clippy --workspace --all-targets`：退出码 0（仅 M0 已记录 `stream.rs`/bench 的 `expect_used`/`panic` 警告，非本 Story 引入）。
- `cargo test --workspace`：退出码 0。

## AC 自检

- AC1 四命令往返一致（ID/结构/originalD 不变）：✅ `commands.test.ts` 覆盖 apply→revert 往返。
- AC2 不可变快照 + Proxy 写入抛 TypeError：✅ 只读 Proxy 视图未变更，写入被拒。
- AC3 同 mergeKey 合并 / redo 清空 / 重入拒绝 / limit=200：✅ 单测覆盖。
- AC4 20 万节点 apply/undo p95 ≤ 5ms 且无全量快照：✅ `pnpm bench:command` 12/12 全绿（最大 0.713ms）。
- AC5 core 不 import renderer/UI + pnpm verify + cargo test 全绿：✅ depcheck 10 规则 0 违规，全量门禁绿。
- AC6 JSDoc 闭合后跑 typecheck:test：✅ typecheck:test 通过（修复 19 个严格类型错误后）。

## 防错自检 A–I

- A 属性大小写：不涉及（本 Story 无 SVG 属性读写）。
- B 命名空间属性：不涉及。
- C 属性取值：不涉及。
- D 正则捕获组：不涉及（无新增校验/提取正则）。
- E CLI 参数解析：涉及 —— `bench:command` 复用既有 cli.mjs 参数解析（`--key=value` / `--key value` 均由既有逻辑处理），新增 `command` / `command:gate` 为已知子命令，未知参数仍走既有抛错路径。✅
- F Windows 测试二进制与系统 DLL：不涉及（本 Story 无 Rust/tauri 改动）。
- G Windows 文本写入：涉及 —— 所有新增/修改源文件经 write/apply_patch 工具以 UTF-8 无 BOM 写入，`.editorconfig` 兜底；未出现 BOM。✅
- H AppError vs Diagnostic：不涉及（无跨语言错误，无 Result/Diagnostic 混用）。
- I JSDoc 块闭合：涉及 —— 新增多文件 JSDoc 块，`pnpm typecheck:test` 已跑并通过（曾暴露 19 个严格类型错误，均已修复）。✅

## 冲突裁决记录

- Story 原文「在 core 实现 History」，按 AGENTS.md 泛型工具归属 + 现有消费者稳定性，调整为 core 提供命令实现并 re-export 泛型 History（`packages/core/src/history.ts`），理由：避免破坏既有 `execute/undo/canUndo` 契约与 20+ 测试，遵守「泛型工具允许在 shared-types」边界。已记入 ADR 0016。

## 遗留与下一步

- `pnpm bench:gate` 仍因 Konva 稳态 p95=93.5ms 超预算失败 1 条（M0 已记录遗留，非本 Story 引入）；本 Story 用独立 `pnpm bench:command` 规避污染，全绿。
- 未提交：等待用户确认后按 Conventional Commits 独立提交。
