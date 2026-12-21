# ADR 0015 — PixiJS 备选渲染后端与共享裁剪

## 背景

M0 出口实测 `benchmarks/derived/render-bench.json` 中，优化后的 Konva 在 20 万节点稳态帧 p95=93.5ms，超过 33ms（30fps）预算。S1-1.1 要求先验证 WebGL 管线能否在 headless WebGL/SwiftShader 下达标，再决定 M1 默认渲染引擎。

## 决策

1. 引入 `pixi.js@8.24.0`（MIT，`packages/renderer/node_modules/pixi.js/package.json` 的 `license` 字段已核实）作为**备选**后端，落点仅 `packages/renderer/src/pixi-backend.ts`。PixiJS 的命名空间类型、运行时对象、WebGL 上下文全部闭包在该文件；`packages/shared-types` 与 `packages/core` 不出现任何 Pixi 类型。dependency-cruiser 新增 `renderer-does-not-import-pixi` 规则，`from.pathNot` 只放行该文件。
2. 视口裁剪与单节点 patch 的公共选择逻辑上提到 `packages/renderer/src/scene-candidates.ts`，Konva 与 Pixi 两条基准路径必须调用同一个 `selectSceneCandidates`。这是用户要求的「公平口径」：对比的是优化后的两种引擎，而不是不同裁剪策略。
3. Pixi 的 `Application.init()` 是异步的，故新增 `createRendererAsync(kind)`；同步 `createRenderer("pixi")` 抛 `AsyncRendererKindError`，避免异步初始化被同步工厂吞掉。
4. 基准报告新增 `render-live-pixi` suite，与 `render-live` 使用同一组预算（首帧 ≤1000ms、稳态 p95 ≤33ms、patch ≤5ms、堆 <1GiB）；headless Chromium 必须显式开启 SwiftShader 并记录 `data-pixi-renderer-type` 证据。
5. **条件分支**：仅当 Pixi 在 headless WebGL 下仍达不到 30fps 才引入 LeaferJS。实测稳态 p95=18ms，已达标，故本 ADR 不引入 LeaferJS；`leafer-backend.ts` 不在本次交付内。

## 备选方案

- 重写 Konva 的批绘制策略：超出 Spike 范围，且 Canvas2D 的物理上限无法通过调用方式消除。
- 直接切换默认引擎：无性能证据时切换会违反硬规则 13；本 Spike 结束后 Konva 仍是默认，切换需要独立 Story 与真人 GUI 验证。
- LeaferJS：作为 Canvas2D 对照仅在 Pixi 不达标时引入，本次不安装、不声明依赖。

## 后果

- `packages/renderer` 新增一个 MIT 运行时依赖（`pixi.js`）；`benchmarks/render-page/vite.config.mjs` 用 `resolve.dedupe` 防止双份 WebGL 上下文；Vitest 使用本地 stub 避免 Node 测试加载 DOM/WebGL。
- Pixi 后端在本 Spike 阶段不支持 raster/vector 导出，调用即抛 `RendererCapabilityError`；导出仍由 Konva 后端承担。
- 已知遗留：`benchmarks/derived/render-bench.json` 中 Konva 稳态 p95=93.5ms 仍超 33ms 预算，`pnpm bench:gate` 整体失败一条；这是 M0 已记录缺口，不因本 Spike 修改预算或基准数据。Pixi suite 四条全部通过。
