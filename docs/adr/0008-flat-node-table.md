# ADR 0008 — 文档模型改为分桶扁平表（schemaVersion 2）

- **Status:** Accepted (S0-4.1a)
- **Supersedes:** S0-1.2 的嵌套树模型（`GroupNode.children` / `Layer.children`）。
  **Relates to:** ADR 0001（monorepo 边界）、ADR 0005（契约分层）、ADR 0006（`FlatNode.kind` 保持 String）。
- **编号说明：** Story 指定的编号是 0008，未被占用，按原编号入库，无偏离。

## Context

V0.1 §7.1 的设计是扁平 `nodes` 表，但 S0-1.2 实装成了嵌套树：`GroupNode.children: SceneNode[]`、
`Layer.children: SceneNode[]`，节点只存在于其父节点的数组里。这条路线在 S0-4.1 前置调研中被实测否决。

S0-4.1 前置调研的实测数据（20 万节点，同一台机器、同一 Node 进程）：

| 结构                                        | `addNode` / `removeNode` 耗时          | 相对 5ms 门禁 |
| ------------------------------------------- | -------------------------------------- | ------------- |
| 朴素 spread 扁平表（每次拷贝整个 `Record`） | 158ms                                  | 超 31 倍      |
| 分桶扁平表（512 桶）                        | 0.11ms（**调研快速原型数据，非实装**） | 余量约 30 倍  |

> **测量口径修订（S0-4.1b 新增）**：表中 0.11ms 来自 S0-4.1 前置调研的快速原型，不是入库实现的数据。S0-4.1b 实装后必须重跑 20 万节点实测，结果写入 `benchmarks/derived/patch-bench.json`，届时以实装数据为准；在实测落盘前，本 ADR 不声明"改完就达标"。
> 朴素扁平表之所以慢，是因为每次结构变更都要复制 20 万条键（`{ ...nodes, [id]: node }`）。
> 分桶表的做法是：把 id 哈希到 512 个桶之一，桶内是一个小 `Record`，结构变更只复制**一个桶**
> （平均 390 条键）。视觉上仍是"按 id 查表"，代价却从 O(N) 降到 O(N/512)。

嵌套树还有第二个问题：任一祖先的 `children` 变化都会让该 subtree 的所有引用失效，
命令系统的"只改一处"（`packages/shared-types/src/commands.ts` 的 `createMoveNodeCommand`）
在树上做不到——它必须重建整条祖先链。

## Decision

1. **`DocumentModel.nodes` 是扁平表**：`Readonly<Record<NodeId, SceneNode>>`，每个节点恰好出现一次，
   以自身 id 为键。类型层允许 `Record`，**实现层**由 `packages/core` 提供 512 桶分桶表（S0-4.1b）。
   桶结构不进入持久化格式，也不出现在任何公共类型里——它是一个性能实现细节，不是契约。

2. **`children` 删除，改为 `childIds`。** `GroupNode` 与 `Layer` 都持有 `childIds: readonly NodeId[]`。
   顺序即 zIndex：`childIds` 的下标就是绘制次序，不再有独立的 `zIndex` 字段。这消除了
   "数组顺序与 zIndex 不一致"这一类无法表示的错误状态。

3. **`SceneNode.parentId: NodeId | null`。** 父关系在两个方向都写：节点自己有 `parentId`，
   父节点的 `childIds` 里有它的 id。冗余是刻意的——向上走一步是 O(1)，不用扫描整张表。
   代价是两处可能不一致，因此 `validateDocument`（S0-4.1）必须把"`parentId` 与 `childIds` 不符"
   报成结构化错误，而不是假设它们一致。

4. **落盘时摊平为数组**（S0-4.2 实现）：`.stackits` 的 `document.json` 里 `nodes` 是
   `SceneNode[]`，不是 `Record`、更不是桶。理由：JSON 的数组顺序无关紧要，而 `Record` 的键集合
   会让"哪些桶存在"变成格式的一部分——那正是第 1 条要避免的。读取时按 `id` 重建表，绘制顺序
   完全由 `childIds` 决定，与数组顺序无关。

5. **`schemaVersion` 从 1 升到 2，拒绝而非迁移。** M0 期间没有任何已发布的
   `.stackits` 文件，写迁移代码等于为不存在的用户数据写分支，且这段分支永远无法被真实数据验证。
   读到 `schemaVersion !== 2` 时返回稳定错误码 `PROJECT_VERSION_UNSUPPORTED`
   （TS `packages/shared-types/src/contracts/error-codes.ts` ⇄ Rust `crates/contracts/src/error_codes.rs`），
   由 UI 提示"此文件由更新的版本创建"。真需要迁移时再开 Story 补，届时会有一份真实的 v1 样本可测。

6. **`SceneNode` 这个类型名不改**（不加 `FlatSceneNode` 别名）。Story 允许"重命名或新增"，
   但重命名会让 6 个消费方与 6 个测试文件的改动静默扩大，且 `SceneNode` 在"扁平表"语境下
   依然是准确的（它就是场景里的一个节点，只是不再拥有孩子数组）。新增别名只会留下两个名字。

## 与 V0.1 §7.1 的差异

| V0.1 §7.1 说法                     | 实际落地                             | 理由                                            |
| ---------------------------------- | ------------------------------------ | ----------------------------------------------- |
| 扁平 `nodes` 表                    | 扁平 `nodes` 表 + 512 桶实现         | 一致；补上实现层                                |
| `children` 表达层级                | `childIds` + `parentId` 双向         | 树无法只改一处，且顺序与 zIndex 可自相矛盾      |
| `zIndex` 字段                      | 无独立字段，`childIds` 下标即 zIndex | 消除不可表示的错误状态                          |
| `styleVars` / `meta.formatVersion` | 不引入                               | V0.1 超前设计，M0 无消费方；`meta` 包装保持现状 |
| 落盘为扁平 `nodes`                 | 落盘为 `SceneNode[]` 数组            | 见 Decision 第 4 条                             |

## Consequences

- `packages/core/src/model/create-empty-document.ts` 是唯一的空文档骨架；`packages/services/src/document-factory.ts`
  委托它，不再自己拼 `layers`/`nodes`/`schemaVersion`，否则 schema 一变就会留下两个骨架。
- `packages/core/src/traversal.ts`、`packages/renderer/src/headless-backend.ts`、`packages/shared-types/src/commands.ts`
  全部改为经 `doc.nodes[id]` 取节点、经 `childIds` 定顺序。遍历必须容错：`childIds` 里指向不存在的 id
  时跳过而非抛错（否则一个坏引用会让整个文件打不开），环必须被访问集截断。
- `validateDocument`（S0-4.1）承担冗余一致性检查：重复 id、`parentId` 缺失、`childIds` 与 `parentId`
  不符、环、`layerOrder` 与 `layers` 不符、transform 非有限数。
- 20 万节点下的门禁数据来自 S0-4.1 前置调研；分桶表的实测需在 S0-4.1b 重跑并以 `benchmarks/derived/`
  报告（目标文件 `benchmarks/derived/patch-bench.json`）为准，本 ADR 的数字只用于说明**为什么**改，不用于声明改完就达标。

## S0-4.1b 实装与实测结论（2026-12-18）

ADR 0008 的分桶表在 S0-4.1b 落地为 `packages/core/src/model/node-table.ts`：512 桶、`Math.imul` 31 多项式哈希、
写时只复制一个桶、对外暴露的结构可枚举只读 Proxy 视图（`doc.nodes[id]` 读取不变）。`createEmptyDocument`
创建的空文档即持有该表；既有纯 `Record` 文档经 `readNodeTable` 返回 `null` 后走原路径，兼容不破。

实测（`pnpm bench:patch`，同一台机器，20 次迭代，报告 `benchmarks/derived/patch-bench.json`；两次运行区间）：

| 实现                              | 20 万节点单次编辑 p50 | p95            | 相对 5ms 门禁   |
| --------------------------------- | --------------------- | -------------- | --------------- |
| 分桶表（实装，含 Proxy 视图构建） | 0.095–0.12 ms         | 0.114–0.134 ms | 余量约 35–40 倍 |
| 朴素 spread 基线（同进程对照）    | 152.5–217.9 ms        | 172.3–243.5 ms | 超 30–48 倍     |

`bench:gate` 对 1000 / 20000 / 200000 三档均设 `latencyMs.p95` ≤ 5ms 预算，实测全部通过；基线仅作对照，不设预算。
至此 ADR 0008 的"0.11ms 为调研数据、实装需重跑"口径已闭合，数据以 `benchmarks/derived/patch-bench.json` 为准。
