# ADR 0013 — 打开流程编排与视口同步的运行时组合

- 状态：Accepted（S0-UI-1）
- 日期：2026-12-19
- 关联 Story：S0-UI-1（端到端集成：打开 → 解析 → 渲染）
- 编号说明：0013 为下一个可用编号，按序取用，无偏离。

## 背景

S0-6.2 已把 `FlatAst → DocumentModel` 映射收敛在 `packages/services`，S0-5.2 已让 Konva 后端可通过 `createRenderer("konva")` 挂载。缺口在两者之间：谁能把宿主对话框、`parse_svg_file` IPC、`ParsePipeline`、文档 store 与 `renderer.render()` 串成一条可测的链？同时，三栏外壳的滚轮/拖拽此前只改 app store 的 `{x,y,scale}`，没有任何地方把它翻译成 Renderer 的 `Viewport`。

把这段编排放进 `App.tsx` 会把副作用绑死在 React 生命周期上，Node 单测必须挂载组件；把 `renderer.setViewport()` 直接写进 React 事件处理会让"视图直接触碰渲染器"成为第二种架构风格，与 S0-3.1 的 `apps/ui/src` / `apps/ui/web` 分层相悖。

## 决策

1. **打开编排放 `apps/ui/src`**：新增 `apps/ui/src/open-flow.ts`，以注入的 `OpenFlowIpc`、`Renderer`、`EditorStores`、`IoStatusStore` 为依赖暴露 `openFile` / `openStackits` / `handleMenuAction`。模块内不 import Tauri、DOM 或 React；`baseName` 与 `extensionOf` 用纯字符串函数解析路径，不依赖 `node:path`。
2. **运行时组合点**：新增 `apps/ui/src/runtime.ts` 的 `createEditorRuntime({session, stores, ipc, renderer?})`，把已 boot 的 renderer、stores、io store、open flow 与视口订阅组装成 `EditorRuntime`。React 树通过 context 只拿到动作，不接触 IPC 或 renderer 类型。`App.tsx` 在 `bootEditor` 之后创建 runtime，卸载时 `dispose()` 退订视口并复位 IO store。
3. **IO 状态独立 store**：新增 `apps/ui/src/stores/io-status-store.ts`，保存 transient 的 `phase/progress/error/security/warnings`。`begin("dialog")` 清空进度与安全报告，其他阶段只改 phase/error；这样解析切片刷新不会连带重渲染主题/布局子树。宿主失败与内容告警分列 `error` 与 `warnings` 字段（错误语义 H）。
4. **视口单向同步**：`apps/ui/src/viewport-math.ts` 是 `{x,y,scale}` ⇄ `Viewport {origin,zoom}` 的唯一换算处；`apps/ui/src/viewport-sync.ts` 的 `bindViewportSync(stores, renderer)` 是 `src/` 中唯一调用 `renderer.setViewport()` 的地方。`AppShell` 的 wheel/pointer 事件只 dispatch store action，不做渲染器调用。
5. **错误归约**：`open-flow.ts` 的 `toIoError` 只把 `AppIpcError` / `ProjectDocumentError` 映射到稳定 `code`，兜底 `ERROR_CODES.IPC_INVALID_ARG`；UI 状态栏按 `code` 显示，不解析 message（硬规则 12）。

## 备选与理由

- **编排写在 `App.tsx` 的 hooks 里**：改动最少，但多步骤异步编排无法脱离 jsdom 单测，且 React StrictMode 双挂载会让流程中断点更难界定 → 否决。
- **IO 进度塞进 `app-store`**：少一个 store，但偏好/布局与一次性操作状态混在一起，每次切片进度都会触发布局子树重渲染 → 否决。
- **React 事件直接调 `renderer.setViewport()`**：少一层订阅，但 `web/` 从此需要知道 Renderer 类型与换算公式，视图层变成第二个业务真相 → 否决。
- **为打开对话框新增 IPC 命令**：现有 `pickOpenFile` / `parse_svg_file` / `load_stackits_file` 已覆盖链路，新增命令会产生没有证据的跨语言边界（硬规则 13）→ 本 Story 零契约变更。

## 后果

- 新增 `apps/ui/test/open-flow.test.ts`（4 测试）可在纯 Node 下验证对话框 → IPC → ParsePipeline → store → render 全链，包括稳定错误码、取消对话框与 `.stackits` 往返。
- 新增 `apps/ui/test/viewport-math.test.ts`（5 测试）与 `apps/ui/web/test/open-flow.test.tsx`（4 测试）把"缩放时光标下的文档点不动"及"滚轮/拖拽驱动 Renderer"变成可断言命题。
- `apps/ui/src/` 不 import React，`apps/ui/web/` 不 import Tauri/Renderer 实现；`pnpm depcheck:arch` 全绿。
- 本 Story 不实现选择/变换/撤销/编辑；M1 编辑能力通过 `EditorRuntime` 暴露的 stores 与 renderer 接入，不重排分层。
