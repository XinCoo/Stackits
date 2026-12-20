# M0 真实渲染性能报告（S0-7.2）

> 测量日期：2026-12-20。样本：程序化构造的 200,000 节点文档（对应 B5 量级）。
> 采集方式：专用 Vite 页 `benchmarks/render-page/` + Playwright Chromium(headless) + CDP `Performance.getMetrics`。
> 原始数据在 `benchmarks/derived/render-bench.json`（由 `pnpm bench:render-live` 生成，不入库）；门禁判定见 `benchmarks/runner/suites/gate.mjs`。

## 1. 实测数据

| 指标                                                     | 实测 p95                  | 预算              | 结果     | 证据                                               |
| -------------------------------------------------------- | ------------------------- | ----------------- | -------- | -------------------------------------------------- |
| 首帧渲染（render + 双 rAF）                              | 422.3 ms                  | ≤ 1000 ms         | PASS     | `fixture-200000-first-frame`，5 次迭代             |
| 稳态缩放/平移帧（30 次 setViewport 微移 + redraw + rAF） | 250.8 ms（≈4 fps）        | ≤ 33 ms（≥30fps） | **FAIL** | `fixture-200000-steady-frame`，30 次迭代           |
| 单节点 patch（同步）                                     | 0.1 ms                    | ≤ 5 ms            | PASS     | `fixture-200000-patch`，20 次迭代                  |
| JS 堆峰值                                                | 276,244,404 B（≈263 MiB） | < 1 GiB           | PASS     | `fixture-200000-peak-memory`，CDP `JSHeapUsedSize` |

`pnpm bench:gate`：`7 passed, 1 failed`；唯一失败项 `render-live/fixture-200000-steady-frame`（250.8 ms > 33 ms）。

## 2. 瓶颈分析

- **稳态帧 250.8 ms 的构成**：`DefaultRenderer.redraw()` 每次调用 `KonvaBackend.syncDocument()`，同步重建整棵可见图元。裁剪虽把绘制量压到最多 5000 个 Konva shape，但每帧仍完整遍历 200,000 个候选节点、逐个算 `composeWorldTransform` + `nodeWorldBounds` + 相交测试，随后 `layer.destroyChildren()` 再重建 shape。这是 O(N) 全量重建，**与 Konva 引擎本身无关**——探针实测裸 rAF 间隔中位数 16.9 ms（headless ≈60 fps），说明不是浏览器节流；同步 patch 仅 0.1 ms，说明 Konva 图元更新本身极快。
- **首帧 422.3 ms**：一次性构造 200,000 节点 + 首次 `syncDocument` 建 5000 shape，低于 1 s 预算，PATH 可接受。
- **patch 0.1 ms**：`updateNodes` 只改单节点属性，不触发全量同步，远低于 5 ms。
- **内存 263 MiB**：200,000 个扁平文档节点 + Proxy 视图 + 5000 Konva shape，在 1 GiB 预算内。

## 3. 结论（按 AC6 二选一）

**Konva 未达标，建议 M1 引入 LeaferJS/WebGL 备选引擎评估。**

依据：稳态帧 250.8 ms 是 33 ms 预算的 7.6 倍（≈4 fps 对 ≥30 fps），差距无法通过参数微调消除，是 `redraw()` 全量重建路径的架构性成本。

补充判断（供 M1 决策参考，不改变上述结论）：根因是渲染同步层每帧全量重建而非 Konva 绘图性能，理论上可先做「增量 redraw（仅对 viewport 变更平移 layer、跳过全量 syncDocument）」优化再复测；若优化后仍达不到 33 ms，再正式切换引擎。但按 S0-7.2 AC6 的二选一要求，当前数据下必须明确表态为「未达标，建议 M1 评估备选引擎」。

## 4. 复现命令

```
pnpm bench:render-live   # 生成 benchmarks/derived/render-bench.json
pnpm bench:gate          # 7 passed, 1 failed（steady-frame 超标）
pnpm verify              # Node 552 + Web 24 测试全绿
```
