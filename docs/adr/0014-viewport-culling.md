# ADR 0014 — 视口裁剪：纯计算约束与 CSS 像素坐标口径

- 状态：Accepted（S0-UI-3）
- 日期：2026-12-20
- 关联 Story：S0-UI-3（视口裁剪：纯 AABB + rAF 分帧）
- 编号说明：0014 为下一个可用编号（0013 之后），按序取用，无偏离。

## 背景

S0-5.2 的 Konva 后端在 `render()` 时把文档中所有可绘制节点都创建为 Konva Shape。B5（20 万节点）一次性建 Shape 会在单帧里做数万次图形对象分配，直接违反硬规则 8（大文件不得阻塞 UI 线程）。要为渲染加视口裁剪，必须先回答两个问题：

1. 裁剪判定用的包围盒从哪里来？如果借 DOM 的 `measureText` / Konva 的 `getClientRect` 去"量"节点，就等价于在渲染热路径里强制同步布局（Forced Layout）——浏览器会立即 flush 样式与布局，这正是要避免的阻塞源，而且把纯函数变成了依赖宿主状态的函数，无法在 Node 下单测。
2. `Viewport.width/height` 到底是屏幕像素还是文档单位？原契约 JSDoc 写的是 "Visible width in document units"，但 ADR 0007 与 `viewport.ts` 的换算里 `width/height` 实际是 CSS 像素、要除以 `zoom` 才是文档跨度。口径不一致会让裁剪在缩放时系统性失效：zoom=0.1 时若按"文档单位"直接用 width，可见矩形会被算小 10 倍，屏幕外的节点被误判为可见（或反之）。

## 决策

### 决策 1：包围盒只做纯计算，禁止任何 DOM 测量

- `packages/renderer/src/culling.ts` 的 `nodeLocalBounds(node)` / `nodeWorldBounds(node, world)` 是纯函数，输入只有文档模型与扁平矩阵，输出 AABB。
- `path`：`d` 属性用**无捕获组的**正则 `NUMBER_RE` 提取数字，按 (x,y) 成对取 min/max；控制点与弧参数也当作角点计入，得到保守（偏大）的包围盒——宁可多画一个边缘节点，不可漏画一个可见节点。
- `text`：宽度按 `字符数 × fontSize × 0.6`、高度按 `行数 × fontSize × 1.2` 估算，忽略字体来源与字形度量，同样偏保守。
- **禁止项**：`measureText`、`getClientRect`、任何触发 reflow/layout 的 API 都不出现在裁剪路径。理由：这类调用触发 Forced Layout，把本可并行的几何计算串成同步阻塞；且依赖宿主后无法在 Node 下用 5 万节点做性能证据。
- **缓存**：`nodeLocalBounds` 用 `WeakMap<SceneNode, Bounds>` 按节点对象惰性缓存。文档是不可变快照，平移/缩放复用同一批节点对象，`path`/`text` 的解析只付一次；`WeakMap` 随文档替换自动 GC 回收，比固定容量 LRU 更契合"快照不可变"的语义，也避免 LRU 抖动。最终效果：50,000 节点的 AABB 计算实测约 119ms（单测门禁 <1s），且首帧之后不再重算。

### 决策 2：可见文档矩形按 CSS 像素解释，必须除以 zoom

- `Viewport.width/height` 明确为 **CSS 像素（屏幕空间）**，不是文档单位。
- `visibleDocRect(viewport, margin)` 的数学契约：`zoom = viewport.zoom > 0 ? viewport.zoom : 1`；`halfWidth = (width / zoom) / 2`、`halfHeight = (height / zoom) / 2`；以 `origin + (halfWidth, halfHeight)` 为中心向两侧展开再加 `margin`。因此 zoom=0.1 时可见文档宽度是 `width/0.1 = 10×width`，zoom=10 时是 `1/10`。
- `packages/shared-types/src/renderer.ts` 的 `Viewport.width/height` JSDoc 已改写，明确写出 `width / zoom` 的换算式，删除 "document units" 的歧义措辞；`culling.ts` 顶部注释同步声明该口径。
- 该口径与 `viewport.ts` 的 `screenToDocumentPoint` / `documentToScreenPoint` 一致：裁剪与命中测试使用同一套坐标换算，缩放时不会出现"裁剪认定的可见区域"和"实际屏幕区域"错位。

## 备选与理由

- **用 `measureText` / `getClientRect` 求精确包围盒**：精度最高，但触发 Forced Layout 阻塞 UI（违反硬规则 8），且无法在 Node 单测 → 否决。
- **按原 JSDoc 的 "document units" 直接用 `width/height`**：改动最小，但缩放时裁剪系统性失效（zoom 越小可见区域算得越小），且与 `viewport.ts` 换算冲突 → 否决，改为除 zoom 并同步修 JSDoc。
- **固定容量 LRU 缓存包围盒**：可防内存增长，但文档快照不可变，`WeakMap` 已能随对象回收；LRU 还要处理 key 冲突与容量调参 → 否决，选 `WeakMap`。
- **对超过 5000 的候选同步全量建 Shape**：逻辑最简单，但 20 万节点会在单帧建数万 Shape，正是本 Story 要解决的问题 → 否决，改为超过阈值走可注入 `frameScheduler` 每帧 1000 个分帧（保留 ≤5000 的同步测试契约）。

## 后果

- 新增 `packages/renderer/src/culling.ts`：纯几何模块，不 import Konva、不 import DOM，可从 `@stackits/renderer` 顶层导出。
- `KonvaBackend.syncDocument` 改为先收集候选（每个叶子算一次扁平世界矩阵并做 AABB 相交判定），再按到视口中心的距离排序选最近的 ≤5000 个，最后按 paint order 重建 Shape；超过阈值时经 `frameScheduler` 分帧，`cullGeneration` 防止过期 drain 继续绘制。
- 依赖新增 `frameScheduler` 注入点，测试可确定性 drain 帧；生产默认 `requestAnimationFrame`（无宿主则 setTimeout/同步兜底）。
- 测试：`packages/renderer/test/culling.test.ts`（21 测试）与 `packages/renderer/test/culling-backend.test.ts`（6 测试），覆盖 CSS 像素口径、纯计算、捕获组、阈值截断、paint order、分帧与过期失效。
- 硬规则 2 保持：`Renderer`/`Viewport` 接口与 `culling.ts` 零 Konva 类型泄漏；`package-surface.test.ts` 继续守住唯一豁免文件。
