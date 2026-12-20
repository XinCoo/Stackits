# M0 真实渲染性能报告（S0-7.2）

> 测量日期：2026-12-20。样本：程序化构造的 200,000 节点文档（对应 B5 量级）。
> 采集方式：专用 Vite 页 `benchmarks/render-page/` + Playwright Chromium(headless) + CDP `Performance.getMetrics`。
> 原始数据在 `benchmarks/derived/render-bench.json`（由 `pnpm bench:render-live` 生成，不入库）；门禁判定见 `benchmarks/runner/suites/gate.mjs`。
> 2026-12-20 增量渲染优化后复测：本节同时给出优化前/后数据；优化代码尚未提交，等待确认。

## 1. 实测数据（优化前 → 优化后）

| 指标                                                     | 优化前 p95                | 优化后 p95                | 预算              | 结果     | 证据                                               |
| -------------------------------------------------------- | ------------------------- | ------------------------- | ----------------- | -------- | -------------------------------------------------- |
| 首帧渲染（render + 双 rAF）                              | 422.3 ms                  | 450 ms                    | ≤ 1000 ms         | PASS     | `fixture-200000-first-frame`，5 次迭代             |
| 稳态缩放/平移帧（30 次 setViewport 微移 + redraw + rAF） | 250.8 ms（≈4 fps）        | 93.5 ms（≈10.7 fps）      | ≤ 33 ms（≥30fps） | **FAIL** | `fixture-200000-steady-frame`，30 次迭代           |
| 单节点 patch（同步）                                     | 0.1 ms                    | 0.1 ms                    | ≤ 5 ms            | PASS     | `fixture-200000-patch`，20 次迭代                  |
| JS 堆峰值                                                | 276,244,404 B（≈263 MiB） | 173,567,640 B（≈166 MiB） | < 1 GiB           | PASS     | `fixture-200000-peak-memory`，CDP `JSHeapUsedSize` |

稳态帧改善 250.8 → 93.5 ms（2.68×，≈4 → ≈10.7 fps），内存峰值下降约 37%。`pnpm bench:gate`：`7 passed, 1 failed`；唯一失败项仍是 `render-live/fixture-200000-steady-frame`（93.5 ms > 33 ms）。

测量口径：稳态采样前额外等待 8 个 rAF（`SCENE_SETTLE_FRAMES`，`benchmarks/render-page/main.ts`），让首帧采样遗留的分块建图元任务（5000 / 1000 per frame，见 `packages/renderer/src/culling.ts`）排空，避免把首帧成本重复计入稳态。裸 rAF 间隔实测约 17 ms，说明 headless 浏览器本身未节流；仪表读到的 93.5 ms 发生在实际绘制 5000 个 shape 的帧上。

## 2. 瓶颈分析

- **优化前 250.8 ms**：`DefaultRenderer.redraw()` 每次调用 `KonvaBackend.syncDocument()`，同步重建整棵可见图元：每帧遍历 200,000 个候选节点、逐个算 `composeWorldTransform` + `nodeWorldBounds` + 相交测试，随后 `layer.destroyChildren()` 再重建 shape。这是 O(N) 全量重建，与 Konva 绘图本身无关。
- **优化后 93.5 ms**：平移/缩放改为一次扁平 Stage 变换（`Stage.position`/`Stage.scale`）+ `Layer.batchDraw()`；`redraw()` 在有 `requestDraw` 能力时只调它，不再触碰 DocumentModel、不重建 Shape。新增单测证明 `applyViewport`/`requestDraw` 不触发 syncDocument，且删除了每帧遍历/重建。剩余开销是 headless Chromium 软件光栅化 5000 个可见 shape 的绘制成本，而非文档遍历；同步 patch 仍为 0.1 ms，说明图元更新本身不是瓶颈。
- **首帧 450 ms**：一次性构造 200,000 节点 + 首次建 5000 shape，低于 1 s 预算。
- **内存 166 MiB**：200,000 个扁平文档节点 + Proxy 视图 + 5000 Konva shape，在 1 GiB 预算内。

## 3. 结论（按 AC6 二选一）

**Konva 经增量优化后仍未达标，M1 需启动备选引擎评估。**

量化差距：稳态帧 93.5 ms 是 33 ms 预算的 **2.83 倍**；约 10.7 fps 对 ≥30 fps，差约 19.3 fps（60.5 ms/帧）。优化虽把全量重建成本消除（2.68× 提速、内存降 37%），但剩余成本来自 5000 个 shape 的软件光栅化，继续在 `redraw()`/`setViewport()` 上做增量微调无法跨越 33 ms。M1 备选评估应聚焦光栅化路径（如 WebGL/Canvas 缓存），而不是再优化文档遍历。

## 4. 复现命令

```
pnpm bench:render-live   # 生成 benchmarks/derived/render-bench.json
pnpm bench:gate          # 7 passed, 1 failed（steady-frame 超标）
pnpm verify              # Node 555 + Web 24 测试全绿
```
