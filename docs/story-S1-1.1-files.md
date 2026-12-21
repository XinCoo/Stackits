# S1-1.1 备选渲染引擎 Spike — 交付说明

## 改动文件

```text
packages/renderer/src/scene-candidates.ts        （新增）共享视口裁剪 + paint-order 选择
packages/renderer/src/pixi-backend.ts            （新增）PixiJS v8 后端，私有依赖闭包
packages/renderer/src/factory.ts                 （改）RENDERER_KINDS 加 pixi；createRendererAsync
packages/renderer/src/errors.ts                  （改）AsyncRendererKindError
packages/renderer/src/renderer.ts                （改）导出工厂与错误类型
packages/renderer/src/index.ts                   （改）导出 PixiBackend 类型与共享候选选择
packages/renderer/package.json                   （改）pixi.js@8.24.0（MIT）
packages/renderer/test/stubs/pixi.ts             （新增）Vitest 结构 stub
packages/renderer/test/pixi-backend.test.ts      （新增）9 测试
packages/renderer/test/scene-candidates.test.ts  （新增）3 测试
packages/renderer/test/package-surface.test.ts   （改）禁止 pixi 类型泄漏
vitest.config.ts / vitest.web.config.ts          （改）pixi.js alias 到本地 stub
.dependency-cruiser.cjs                          （改）renderer-does-not-import-pixi
benchmarks/render-page/vite.config.mjs           （改）resolve.dedupe: ["pixi.js"]
benchmarks/render-page/main.ts                   （改）?renderer=pixi 选择引擎 + rendererType 证据
benchmarks/runner/suites/render-live.mjs         （改）engine 参数、SwiftShader flags、双 suite
benchmarks/runner/suites/gate.mjs                （改）render-live-pixi 同预算
benchmarks/runner/shared.mjs                     （改）FILE_NAMES 映射
benchmarks/runner/cli.mjs                        （改）render-live:pixi 子命令
benchmarks/runner/suites/render-live.test.mjs    （改）pixi fixture/suite 名断言
benchmarks/runner/suites/gate.test.mjs           （改）pixi suite 预算断言
docs/adr/0015-pixi-alternative-backend.md        （新增）ADR 0015
pnpm-lock.yaml                                   （改）pixi.js 锁定
```

`benchmarks/derived/render-bench-pixi.json` 为运行产物，入库与否沿用 S0-7.2 的 derived 策略（本报告引用其路径作为性能证据）。

## 关键接口

```ts
type RendererKind = "konva" | "mock" | "pixi";
function createRenderer(kind: RendererKind, options?: RendererOptions): Renderer; // "pixi" 抛 AsyncRendererKindError
function createRendererAsync(kind: RendererKind, options?: RendererOptions): Promise<Renderer>;

class PixiBackend implements RendererBackend {
  static create(): Promise<PixiBackend>;
  static withDependencies(deps: PixiBackendDependencies): Promise<PixiBackend>; // 测试缝
}

interface SceneCandidate extends CullCandidate<SceneNode> {
  readonly layerId: NodeId;
  readonly world: Matrix;
  readonly opacity: number;
}
function selectSceneCandidates(
  doc: DocumentModel,
  viewport: Viewport,
  options?: RenderOptions,
  margin?: number,
): { ordered: readonly SceneCandidate[]; exceeds: boolean };
```

`Renderer` / `SceneNode` / `Matrix` / `Viewport` 均来自 `@stackits/shared-types`；Pixi 的结构接口只在 `pixi-backend.ts` 内部声明，不在 `shared-types`、`core` 或 `renderer.ts` 出现。

## 依赖与许可证

| 依赖 | 版本 | 许可证 | 用途 | 理由 |
| --- | --- | --- | --- | --- |
| `pixi.js` | 8.24.0 | MIT（已核实 `packages/renderer/node_modules/pixi.js/package.json` 的 `license` 字段） | WebGL 渲染管线备选后端 | 验证 20 万节点稳态 30fps 是否可达；不引入 LeaferJS（Pixi 已达标） |

无 napi / Node 运行时依赖；依赖只声明在 `packages/renderer`，`vite.config.mjs` 用 `dedupe` 防止双份上下文。

## 实测数据（2026-12-21，headless Chromium + SwiftShader）

| suite | 首帧 p95 | 稳态帧 p95 | patch p95 | 峰值堆 | 预算结论 |
| --- | --- | --- | --- | --- | --- |
| `render-live`（Konva，优化后） | 450ms | 93.5ms | 0.1ms | 173,567,640B | 稳态超 33ms，M0 遗留缺口 |
| `render-live-pixi` | 451.3ms | **18ms** | 0.9ms | 221,800,052B | 四条全部通过 |

证据文件：`benchmarks/derived/render-bench.json`、`benchmarks/derived/render-bench-pixi.json`；命令 `node benchmarks/runner/cli.mjs render-live:pixi`、`node benchmarks/runner/cli.mjs gate`。

## AC 自检

| AC | 结论 | 验证方式 |
| --- | --- | --- |
| AC1 工厂/kind 守卫/未知 kind 报错，类型不泄漏 | 通过 | `pnpm verify` 的 `package-surface.test.ts`（5 测试，新增 pixi 禁止规则）；`pixi-backend.test.ts` 的同步构造拒绝断言 |
| AC2 新依赖许可证合规且只落在 renderer | 通过 | `packages/renderer/package.json` 与 lockfile；`pnpm depcheck:arch`（9 条规则，142 modules，no violations） |
| AC3 20 万节点四档预算 | 通过（Pixi） | `benchmarks/derived/render-bench-pixi.json`：稳态 18ms ≤33ms；首帧 451.3ms ≤1000ms；patch 0.9ms ≤5ms；堆 221,800,052B <1GiB；`pixi renderer type: 1` 证明 WebGL |
| AC4 报告给出与 Konva 93.5ms 的对比并据此决策 | 通过 | ADR 0015 条件分支：Pixi 达标，不引入 LeaferJS，不切默认；本报告实测表 |
| AC5 单测 + 全门禁 | 部分通过 | `pnpm verify`：Node 569 + Web 24 全绿，cargo fmt/clippy/test 退出码 0；`pnpm bench:gate` 因 Konva 稳态 93.5ms >33ms 整体退出码 1（M0 遗留，Pixi suite 四条均 ok），未修改预算或基准数据 |

## 防错自检 A–I

| 项 | 结论 | 依据 |
| --- | --- | --- |
| A 属性/键名大小写 | 涉及并通过 | Pixi 只读文档模型的原始属性；不读写 SVG 原始字符串；`viewBox/preserveAspectRatio` 只在 SVG 根节点以原始大小写存储（ADR 0006） |
| B 命名空间 | 不涉及 | 本 Story 不做 SVG 解析，不触及 xlink/xml 前缀 |
| C 缺失/空值/非法单位 | 不涉及 | 本 Story 不解析长度或属性取值 |
| D 正则捕获组 | 不涉及 | 本 Story 未用正则做校验/提取 |
| E CLI 参数解析 | 涉及并通过 | `render-live:pixi` 无参数；`?renderer=pixi` 白名单外直接 throw；`gate`/`cli` 未知命令仍报 usage |
| F Windows DLL | 不涉及 | 本 Story 不新增链接 tauri 的 Rust test target |
| G Windows 文本写入 | 涉及并通过 | 全部文件经 `apply_patch`/Prettier 写入（LF，无 BOM）；未用 PowerShell `Set-Content` |
| H AppError vs Diagnostic | 不涉及 | 本 Story 无函数失败语义变更，`RendererCapabilityError` 是进程内错误，不进跨语言契约 |
| I JSDoc 块闭合 | 涉及并通过 | 新增/修改的 TS 文件均经 `pnpm typecheck:test` 与 `pnpm verify`（含 typecheck:web）通过 |

## 遗留与下一步

- Konva 稳态 93.5ms 的 M0 AC6 缺口仍在；本 Spike 给出 Pixi 18ms 的可行证据，但切换默认引擎需独立 Story（真人 GUI 与 `.stackits` 往返验证）。
- `pnpm bench:gate` 整体失败一条 Konva 预算，属已记录遗留；如需全绿，需在 S0-7.2 后续 Story 中重新采集 Konva 数据或由用户裁定预算，本 Story 不改。
- 未引入 LeaferJS；若未来 Pixi 在真实 GPU/其他平台不达标，按 ADR 0015 条件分支另开 Spike。
