# ADR 0011 — Konva 后端以单文件豁免接入，接口零泄漏

- 状态：Accepted（S0-5.2）
- 日期：2026-12-18
- 关联 Story：S0-5.2（Konva 渲染后端接入）
- 编号说明：0011 为下一个可用编号，按序取用，无偏离。

## 背景

S0-5.1 已冻结 `Renderer` / `RendererBackend` 接口（`packages/shared-types/src/renderer.ts`），工厂保留 `createRenderer("konva")` 名称但抛 `RendererKindNotImplementedError{ plannedIn: "S0-5.2" }`。S0-5.2 需要接入真实 Konva 后端，同时满足：

- 硬规则 2：接口绝对不出现 Konva 类型，宿主元素只以字符串 id 传入，像素只以 `Uint8Array` 返回。
- 硬规则 3：文档层级的 transform 必须扁平化；不得用嵌套 `Konva.Group` 表达文档变换。
- `pnpm depcheck:arch` 的 `renderer-does-not-import-konva` 规则必须保持有意义，不能整体关闭。

## 决策

1. **唯一豁免文件**：`packages/renderer/src/konva-backend.ts` 是全仓库唯一允许 `import Konva from "konva"` 的源码文件。`.dependency-cruiser.cjs` 的 `renderer-does-not-import-konva` 规则加 `from.pathNot` 精确放行该文件；其余路径仍禁止。
2. **公共接口零泄漏**：后端类 `KonvaBackend` 只暴露无参静态工厂 `create()`；测试注入用的 `withDependencies()` 与其结构化依赖形状不从 `src/index.ts` 导出。`StageLike` / `LayerLike` / `ShapeLike` 只是本文件内部的 structural type，不引用 `Konva.Node` 命名空间。`src/renderer.ts` 仍不出现 `konva` 字样或 DOM 类型。
3. **扁平变换**：`syncDocument` 只为叶子节点创建 Konva shape；文档 `group` 仅用于 paint order 与可见性/透明度传播，不建 `Konva.Group`。每个 shape 收到的是 `multiply(layer.transform, node.transform)` 后经 `decompose` 得到的 x/y/rotation/scale/skew 扁平属性。viewport 只在 Konva layer 上做一次 position + scale，不嵌套 group。
4. **单节点 patch**：`patch()` 对已有 shape 直接 `setAttr`/`setAttrs`，transform 同样走扁平矩阵；遇到 group、新增节点等无法表达为单 shape 更新的 patch 才回退整场同步。绝不修改 path 节点的 `originalD`。
5. **命中测试**：`hitTest` 先把文档点经 `documentToScreenPoint` 转成屏幕点，再用 `stage.getIntersection` 取最上层 shape；容差范围内的近失 shape 用 `getClientRect` 距离补齐，并映射回稳定 `NodeId` 与所在 layer id。
6. **能力声明**：`supportsText = true`、`supportsRasterExport = true`、`supportsImages = false`（资产字节由服务层负责，本 Story 画占位框）、`supportsGradients = false`、`offMainThread = false`。不支持的导出格式或背景以进程内 `RendererCapabilityError` 拒绝，不新增跨语言错误码。
7. **测试边界**：Node 侧用注入的 stage/shape fake 测绘制、patch、hitTest、坐标与生命周期；Web 侧用 Vitest 的 Konva stub 断言 `<App/>` 默认挂载 Stage 到 `#stackits-canvas` 且 StrictMode 后只剩一个 Stage。真实 Konva 包在 Node 环境会要求可选原生 `canvas`，因此两份 Vitest 配置都把 `^konva$` 指向测试 stub。

## 备选与理由

- **把 Konva 写进 `apps/ui/web/renderers/`**：不触碰 renderer 包规则，但后端职责离开 renderer 包，未来替换 LeaferJS/WebGL 要跨应用改 → 否决。
- **建 `packages/renderer/backends/` 子包 + 独立 tsconfig/导出子路径**：接口更干净，但构建与 tsconfig 复杂度明显增加，收益不足以覆盖本 Story → 否决。
- **关闭整条 `renderer-does-not-import-konva` 规则**：会让任意文件都能引入 Konva，架构门禁失去意义 → 否决；改为文件级 `from.pathNot` 例外。
- **用嵌套 `Konva.Group` 表达文档 group**：违反硬规则 3，且会把文档 transform 与视图 transform 混在一起 → 否决。
- **引入 `react-konva`**：把 React 类型带进后端，破坏“后端只认 RendererBackend 接口”的边界 → 否决。

## 后果

- `createRenderer("konva")` 不再抛 `RendererKindNotImplementedError`；旧测试中断言“未实现”的用例已改为断言构造出具备 Konva 能力的 façade。
- `packages/renderer/package.json` 新增运行时依赖 `konva@^9`（MIT），`packages/renderer/test/package-surface.test.ts` 从“依赖恰为 shared-types”改为“shared-types + konva，且 konva 只能被唯一豁免文件导入”。
- 真实 UI 的 20 万节点帧率/内存门禁仍属于 S0-7.2；本 Story 只证明空画布可挂载、基础图元可绘制、patch 单节点可更新。
- 若未来替换渲染库，只需新增一个后端文件并搬迁 `from.pathNot` 例外，`Renderer` 接口与 UI 调用方零改动。
