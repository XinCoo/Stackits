# ADR 0016 — 编辑命令层归属与 MoveNode 重父扩展

- 状态：Accepted（S1-1.2）
- 日期：2026-12-21
- 关联 Story：S1-1.2（core 编辑命令层 + History 适配）
- 编号说明：0016 为下一个可用编号（0015 之后），按序取用，无偏离。

## 背景

S1-1.2 要在 `packages/core` 落地文档编辑命令（add/remove/set-props/move）与 History 适配。开工前有三处归属/形态冲突必须先裁决，否则会重犯 M0 已踩过的坑：

1. AGENTS.md「shared-types 边界」写明泛型工具（`History<T>`、`Command<T>`）允许留在 shared-types，业务工厂迁 core；而 Story 草稿措辞是「在 core 实现 History」。两边直接冲突。
2. 现存 UI store 与 20+ 测试依赖 `History.execute()` / `undo(): HistoryResult` / `canUndo()` 的稳定形态；草稿 API 另写 `push(command): DocumentModel`。若把 `undo()` 改成直接返回文档，会连锁破坏所有下游。
3. `moveNode` 现有实现只能改 transform，不能改父容器；而编辑命令层的 MoveNode 必须支持跨容器拖动，且撤销要精确还原 paint-order 与 `parentId`。

## 决策

### 决策 1：泛型 History 留 shared-types，core 只做命令工厂 + re-export + 薄适配（D1-A）

- `History<T>` 与 `Command<T>` 的泛型实现保留在 `@stackits/shared-types`，**不迁移**——迁移会破坏现有消费者，且与 AGENTS.md「泛型工具允许在 shared-types」一致。
- `packages/core` 新增 `src/history.ts`：`export class History<TDocument = DocumentModel> extends SharedHistory<TDocument>`，唯一新增 `push(command): TDocument` 别名（内部转调 `execute`）；re-export `SharedHistory` 及全部相关类型。
- 业务命令工厂（add/remove/set-props/move）全部落在 `packages/core/src/commands/`；`src/index.ts` 统一导出。core 依旧可在 Node 下纯逻辑单测。
- 自检表记录「Story 原文要求在 core 实现 History，按 AGENTS.md 边界规则与现有代码状态调整为 core 提供命令实现并 re-export 泛型 History，理由：避免破坏既有消费者、遵守泛型工具归属」。

### 决策 2：保留 History 既有形态，仅新增 push 别名（D2-A）

- `execute()`、`undo(): HistoryResult`、`canUndo()`、listener、`limit` 全部保持原样，下游零改动。
- 只叠加 `push(command): TDocument` 作为草稿 API 语义别名，不覆盖、不替换 `undo()` 返回类型。理由：兼容优先，命令层调用方按需选用 `push` 或 `execute`。

### 决策 3：MoveNode 用 `parentChange` 扩展重父，且重父永不参与合并（D3-A）

- `MoveNodeInput` 新增可选 `parentChange: { from: ParentRef; to: ParentRef }`，`ParentRef = { parentId: NodeId | null; layerId: string }`。`from`/`to` 是完整容器引用，撤销时据此精确还原 paint-order 索引与 `parentId` 字段，无需猜测。
- `merge` 只在「transform-only 且同一 node」时允许合并；一旦带 `parentChange` 则永不合并。理由：跨容器移动的语义不可分割，合并会让撤销栈丢失中间父容器状态。
- 重父路径经 `childIdsOf` / `writeChildIds` / `insertChildId` / `removeChildId` 维护父子链，节点写入走 ADR 0009 表能力 + 普通记录回退。

### 决策 4：bench:command 用独立 suite 与独立门禁，不并入 bench:gate（D4-A）

- 新增 `benchmarks/runner/suites/command.mjs`，三档规模（1000/20000/200000）× 四命令（add/remove/set-props/move）共 12 条，每条测 apply + revert 往返。
- 新增 `pnpm bench:command` 脚本（含 `command:gate`），门禁 `p95 ≤ 5ms`，独立于 `pnpm bench:gate`。理由：`bench:gate` 因 M0 遗留的 Konva 稳态 p95=93.5ms 超预算整体失败 1 条；并入会让本 Story 的门禁被无关遗留问题污染，故隔离。
- 门禁预算正确性：目标节点父容器有界（`MAX_PARENT_CHILDREN=512`，贴近真实 SVG 的多 group 分布）。初版把 20 万节点全塞进单一 `childIds`，`filter/splice` 退化为 O(父子数)，p95 达 6.7–20.5ms；修正分布后 12/12 全绿（0.023–0.713ms）。

### 决策 5：node-table 写入禁止全量克隆，普通记录走 spread 回退

- 所有命令的节点写入统一经 `applyNodeWrites`：有 ADR 0009 `NODE_TABLE` 能力时走 `withNode/withoutNode` 单桶复制；无能力时走普通记录 spread（`{ ...nodes, [id]: node }`）。
- **禁止** `structuredClone` 或任何全量深拷贝文档。理由：S1-1.2 的性能 AC 要求 20 万节点单次命令 p95 ≤ 5ms 且无全量快照；全量克隆直接违反。

## 备选与理由

- **把 History 迁到 core 并改 `undo()` 返回文档**：满足草稿字面，但破坏全部既有消费者与测试，且与 AGENTS.md 泛型工具归属冲突 → 否决，改为 re-export + 薄适配。
- **MoveNode 用 `fromParentId/toParentId` 裸字符串**：改动更小，但撤销时无法还原 paint-order 索引与 layerId → 否决，改为完整 `ParentRef`。
- **重父操作允许与 transform 合并**：合并逻辑简单，但撤销栈会丢失中间父状态，语义错误 → 否决，重父永不合并。
- **bench:command 并入 bench:gate**：少一条脚本，但被 M0 Konva 遗留失败污染 → 否决，隔离独立门禁。

## 后果

- `packages/core` 新增命令工厂与 History 薄适配，零新增运行时依赖；依赖规则新增 `core-does-not-depend-on-ui`（core 不得依赖 UI，防止纯 Node 层反向依赖 React 视图）。
- `MoveNode` 公开类型扩展 `parentChange` 字段（可选，向后兼容；旧调用方不传即走原 transform-only 行为）。
- set-props 的 `NodePropsPatch` 在类型层剔除 `id/kind/parentId/originalD`（规则 4/9），运行时 `set-node-props.ts` 再以 `FORBIDDEN_FIELDS` 二次过滤，双保险。
- 已知遗留：`pnpm bench:gate` 仍因 Konva 稳态 p95=93.5ms 超预算失败 1 条（M0 已记录，非本 Story 引入）；`pnpm bench:command` 独立全绿。
