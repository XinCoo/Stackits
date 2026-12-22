# ADR 0017 — 默认渲染引擎切换为 PixiJS

## 背景

ADR 0015 的公平双 suite 实测给出结论：20 万节点稳态帧 p95，Konva 93.5ms（超 33ms/30fps 预算），PixiJS 18ms（达标）。该 ADR 明确「切换默认引擎需要独立 Story 与真人 GUI 验证」，本 ADR 记录该切换。

## 决策

1. 桌面壳默认引擎由 Konva 切为 PixiJS。`apps/ui/web/App.tsx` 的默认 `rendererFactory` 改为 `() => createRendererAsync("pixi")`；PixiJS v8 的 `Application.init()` 异步初始化由 `createRendererAsync`（ADR 0015 已提供）承担，壳层只拿到已就绪的 `Renderer` façade。
2. 保留两个启动注入点，互不影响：
   - `backendFactory?: () => RendererBackend`（同步）：Konva 对照测试与 headless 测试显式注入，仍走 `bootEditor`；
   - `rendererFactory?: () => Promise<Renderer>`（异步）：生产默认，走新增的 `bootEditorAsync`。
     同步 seam 存在即优先，保证既有 Konva 控制用例确定性不变。
3. `apps/ui/src/boot.ts` 新增 `bootEditorAsync(options)`：只接受 `Renderer` façade（或其 `Promise`，供调用方直接传入 `createRendererAsync("pixi")` 的结果；内部 `await` 后使用），负责建文档、设视口、mount、render；`finishSession` 抽出为同步/异步两条路径的唯一汇合点。任何绘图库类型都不进入 `apps/ui` 的签名（硬规则 2）。生产 `App.tsx` 传入的是已构造的 façade；`Promise` 形态只是让该 seam 可直接接线，不改变「不引入绘图库类型」的约束。
4. `App.tsx` 的启动 effect 用 `cancelled` / `activeRuntime` / `activeRenderer` 三态处理 React 18 StrictMode 的 mount→unmount→remount：在 await 期间被拆掉的 effect 不发布会话，迟到完成的 façade 立即 `unmount()`，cleanup 统一 `dispose()` + `unmount()` + `close()` + 关闭视口订阅。
5. 测试与门禁随之调整：
   - `packages/renderer` 零改动，`packages/shared-types` 零 Pixi/Konva 类型；切换仅发生在 `apps/ui` 层。
   - `benchmarks/runner/suites/gate.mjs` 的默认套件移除 `render-live`（Konva），保留 `render-live-pixi`；Konva 的 `BUDGETS` 原样保留，CLI 新增 `--konva` / `includeKonva:true` 显式纳入，用于复现历史缺口而非回归门禁。
   - `pnpm bench:gate` 的「默认引擎」判定由 `render-live-pixi` suite 的四条全绿断言承担，不再读取 Konva 稳态帧。

## 备选方案

- 同步调用 `createRenderer("pixi")`：被 ADR 0015 的 `AsyncRendererKindError` 明确拒绝，异步初始化不能塞进同步工厂。
- 将 Pixi 类型透传到 `apps/ui` 以换取「更直接的初始化控制」：违反硬规则 2，且让组合根与绘图库耦合，拒绝。
- 从 `BUDGETS` 删除 Konva 整套预算：会抹掉可复现的历史证据；改为保留预算 + 显式开关。
- 直接改 `packages/renderer` 的默认工厂：会让切换扩散到 renderer 包，违反「切换只在 apps/ui 层」的裁决边界。

## 后果

- 生产桌面壳首帧走 WebGL；无 WebGL 的环境（如部分远程桌面）需要后续 Story 提供 Konva 回退开关，本次不做。
- Konva 的 93.5ms 稳态缺口仍是已知事实，只是不再出现在默认门禁；`pnpm bench:gate --konva` 仍可复现并报红。
- 新增 3 个自动化用例：`apps/ui/test/engine-switch.test.ts`（5）、`apps/ui/web/test/pixi-mount.test.tsx`（2）、`apps/ui/web/test/pixi-integration.test.tsx`（3）；`konva-mount.test.tsx` 改为显式注入同步 seam。
- B1 真实画布渲染与命令 patch 后的画面更新由 `docs/manual-test-m1-engine-switch.md` 的真人脚本覆盖（jsdom 无法回答 WebGL 像素问题）。
