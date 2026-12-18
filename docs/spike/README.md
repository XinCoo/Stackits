# S0-4.1b 前置调研脚本（一次性实验，非生产代码）

这两个脚本回答"能否在保持 `DocumentModel.nodes: Readonly<Record<NodeId, SceneNode>>` 公共契约不变的前提下，
把 20 万节点的单次编辑压到 5ms 门禁内"。结论写入 ADR 0008 / 0009；脚本留档以便复核测量口径。

## 文件

- `node-table-spike.mjs`：候选 A（512 桶不可变表）、A2（朴素 spread 基线）、A3（桶表 + Proxy 扁平视图）、
  B（immer `produce`）、C（改公共契约为 `Map`，仅描述未实装）的写入/读取基准；`--materialise` 可单独测
  "桶表摊平回 200k 键 Record"的代价（默认不摊平，否则摊平成本会掩盖要比较的写入成本）。
- `proxy-view/proxy-view-spike.mjs`：A3 的兼容性剖面 —— 200k 键的 `keys`/`values`/`entries`/`for...in`
  遍历成本、`structuredClone(proxy)` 行为、Vitest `toEqual` 对两份 20 万节点文档的可用性与灵敏度、
  `JSON.stringify(doc)` 成本。

## 运行

需先在仓库根执行 `pnpm install`（`node-table-spike.mjs` import `immer`，`proxy-view-spike.mjs` import `vitest`）。
从仓库根运行：

```
node docs/spike/node-table-spike.mjs
node docs/spike/proxy-view/proxy-view-spike.mjs
```

## 已得出结论

1. 朴素 spread 在 20 万节点上单次写入约 158ms（超 5ms 门禁约 31 倍）；分桶表单次写入约 0.12ms。
2. Proxy 扁平视图满足 `Readonly<Record<...>>` 读取形状：`doc.nodes[id]` 为 O(1)，`get`/`has` 走桶，
   `ownKeys` 摊平全部桶；`JSON.stringify` 得到普通对象，不泄漏 `NODE_TABLE` 符号。
3. `structuredClone(proxy)` 抛 `DataCloneError` → 落盘/传输前必须经 S0-4.2 的 `SceneNode[]` 摊平，
   禁止直接把 `doc.nodes` 送入结构化克隆通道（ADR 0009 Consequences）。
4. Vitest `toEqual` 对两份 20 万节点文档可用，且能检出单个节点的差异；但仅用于测试夹具，
   不作为热路径。
5. 由此选择 A3 实装（ADR 0009）：能力符号 `NODE_TABLE` 探测 + 只读 Proxy 视图 + 写时复制单桶，
   公共类型与持久化格式零改动；immer 因新增运行时依赖且无数量级优势未采用；`Map` 契约变更未采用。

## 入库后的权威性能数据

`benchmarks/derived/patch-bench.json`（由 `pnpm bench:patch` 生成，`pnpm bench:gate` 校验；该文件按仓库
策略 gitignored，数字同时记入 ADR 0008/0009）：两次实跑的 20 万节点单次编辑 p50 0.095–0.12ms /
p95 0.114–0.134ms，同进程朴素 spread 基线 p50 152.5–217.9ms / p95 172.3–243.5ms；
三档夹具的 p95 ≤ 5ms 门禁全部通过。实际入库实现见 `packages/core/src/model/node-table.ts`。
