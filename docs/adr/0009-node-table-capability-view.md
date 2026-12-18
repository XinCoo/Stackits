# ADR 0009 — 分桶表以能力符号 + 只读代理视图接入，公共契约不变

- **Status:** Accepted (S0-4.1b)
- **Relates to:** ADR 0008（扁平节点表）、ADR 0004（类型别名桥）、ADR 0005（契约分层）。
- **编号说明：** 0009 为下一个可用编号，按序取用，无偏离。

## Context

ADR 0008 决定实现层用 512 桶表把单次编辑从 O(N) 降到 O(N/512)，但公共类型
`DocumentModel.nodes: Readonly<Record<NodeId, SceneNode>>`（`packages/shared-types/src/document.ts`）
在 S0-1.2 / S0-4.1a 已被 6 个包与 6 个测试文件消费。若把公共类型改成 `Map` 或自定义 `NodeTable`
类，就得同时改全部消费方、跨语言契约（`contracts`）与持久化格式，违反"桶是性能实现细节，不是契约"。

需要一个既能让命令层 O(1) 写入、又让现有 `doc.nodes[id]` / `Object.keys(doc.nodes)` /
`structuredClone` 之外的读取语义保持不变的接入方式。

## Decision

1. **能力符号而非 `instanceof`**：`packages/shared-types/src/document.ts` 导出
   `NODE_TABLE: unique symbol`（`Symbol.for("stackits.nodeTable")`）与 `readNodeTable(nodes): NodeTable | null`。
   命令层先探测该符号，命中则走 `table.withNode(...).view`，否则回退朴素 `Record` 路径。
   理由：`Symbol.for` 跨包实例稳定，`unique symbol` 不需要 `instanceof` 的类身份，纯 `Record`
   文档不会伪装成表；回退路径保证未迁移的消费方与测试夹具继续可用。

2. **只读代理视图**：`NodeTable.view` 是一个 `Proxy`：
   - `get`/`has` 按 `bucketIndex(property)` 直接定位桶，读为 O(1)；
   - `ownKeys`/`getOwnPropertyDescriptor` 枚举全部桶的键，每个节点描述符
     `{ enumerable: true, writable: false, configurable: true }`；
   - `set`/`deleteProperty` 抛 `TypeError`，防止通过共享视图静默破坏桶；
   - `NODE_TABLE` 符号键由 `get` 返回表对象本身，供能力探测；
   - `toJSON` 由 `ownKeys` 与描述符自然摊平为普通 `Record`，序列化不泄漏符号。

3. **写时复制粒度是桶**：`withNode`/`withoutNode` 用 `buckets.slice()` 复制 512 个引用，
   仅复制被改的一个桶（平均 390 键），不复制其余 511 桶，也不复制整张 20 万键的表。
   新表返回新视图，旧表保持可用（不可变语义，与命令系统 `apply`/`revert` 一致）。

4. **不引入 `Map` 到公共类型**：`Map` 的 `get`/`set` 语义与现有 `doc.nodes[id]` 不兼容，
   且 `JSON.stringify(Map)` 产出 `{}`，会破坏落盘与调试输出。代理视图在这一点上是唯一
   既保持 `Record` 读取形状、又保持 O(1) 查找的选择。

## Consequences

- 公共类型零改动：S0-4.1a 的契约、`apps/ui` 的 store、`renderer` 的 headless backend 均无需修改。
- 性能证据：`benchmarks/derived/patch-bench.json`（`pnpm bench:patch` 生成），20 万节点单次编辑
  p50 0.095–0.12ms / p95 0.114–0.134ms（两次运行区间），朴素 spread 基线 p50 152.5–217.9ms /
  p95 172.3–243.5ms；`bench:gate` 三档夹具 p95 ≤ 5ms 全绿。
- 已知取舍：代理视图不可被 `structuredClone` 克隆（会抛 `DataCloneError`），故 IPC 传输必须
  先经 S0-4.2 的落盘摊平（数组）；落盘前不得直接把 `doc.nodes` 送入结构化克隆通道。
- `countStoredNodes` / `forEachDocumentNode`（`packages/core/src/traversal.ts`）优先走表能力，
  后者避免 `Object.keys` 在 20 万键上的分配；普通 `Record` 走回退分支。
