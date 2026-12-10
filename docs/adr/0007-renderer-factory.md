# ADR 0007 — Renderer 工厂按 kind 构建；接口保持零 DOM、零绘制库类型

- **Status:** Accepted (S0-5.1)
- **Supersedes:** nothing. **Relates to:** ADR 0001 (monorepo boundaries), ADR 0004 (naming aliases),
  ADR 0005 (contract layering).

## Context

S0-5.1 要求 `packages/renderer` 提供 `createRenderer(kind: 'konva' | 'mock', opts)`：`konva` 分支先抛
未实现，`mock` 分支可用。这条要求与 S0-1.2 已入库的 `DefaultRenderer` + `createRenderer(backend, w, h)`
存在两处冲突：

1. **名字冲突**：S0-1.2 的 `createRenderer` 接收**后端实例**，S0-5.1 的 `createRenderer` 接收**字符串 kind**。
   同名不同参会让调用方在阅读时无法判断哪一个是"选择绘制库"的入口。
2. **形状冲突**：S0-5.1 要求 `hitTest` 无命中返回 `null`、`exportCanvas` 返回空 `Blob`；而 S0-1.2 已冻结的
   接口是 `hitTest(): HitResult[]`（返回数组）与 `export(): Promise<Uint8Array>`。

Story 原文与已入库接口冲突时，按 P0【冲突裁决规则】以 ADR 为准并在此记录偏离，不按 Story 措辞改接口。

## Decision

1. **两个入口，各司其职。**
   - `createRenderer(kind, options)` —— 选择实现。kind 目前为 `konva | mock`；`konva` 抛
     `RendererKindNotImplementedError`（带 `plannedIn: "S0-5.2"`），未知 kind 抛 `UnknownRendererKindError`
     （带 `knownKinds`）。两者是**不同**的错误类型：一个说"打字错了"，一个说"还没做"。
   - `createRendererForBackend(backend, width, height)` —— 组合根注入自建后端（测试用的
     `HeadlessBackend`、将来由外壳选定的 canvas 后端）。这是 S0-1.2 的 `createRenderer` 改名而来。
2. **`HitResult[]` 与 `Uint8Array` 不改。** 空结果用 `[]` 表示，不用 `null`：调用方一律 `for (const hit of ...)`，
   不必在每个调用点判空；`HitResult[]` 在 S0-1.2 已被 `DefaultRenderer`、`HeadlessBackend` 与 5 套测试锁定。
   `export()` 返回 `Uint8Array` 而非 `Blob`：`Blob` 是 DOM 类型，一旦出现在接口里，`packages/renderer` 就必须
   声明 `lib: ["DOM"]`，边界随之渗漏到 Node 侧单测。变更记录：**Story 原文 `exportCanvas(): Blob`、`hitTest(): 值 | null`，
   按 ADR 改为 `export(): Promise<Uint8Array>`、`hitTest(): HitResult[]`；理由：接口零 DOM 类型 + 已入库契约。**
3. **文件名用 kebab-case**（`mock-renderer.ts`、`default-renderer.ts`），而非 Story 写的 `MockRenderer.ts`。
   Windows 文件系统大小写不敏感，`MockRenderer.ts` 与 `mock-renderer.ts` 混用会在同事机器上产生
   重名/漏提交；全仓库 TS 文件名已是 kebab-case。
4. **坐标系统一由 `viewport.ts` 提供。** `screenToDocumentPoint` / `documentToScreenPoint` 是唯二实现，
   `DefaultRenderer` 与 `MockRenderer` 共用；`assertValidViewport` 在构造、`setViewport`、`render(viewport)`
   三处调用，拒绝 `zoom <= 0`、`width/height <= 0` 与非有限数（防错自检 C）。
5. **错误类型放在 `packages/renderer/src/errors.ts`，不进 shared-types。** 这些是进程内编程错误
   （dispose 后调用、非法视口、未知 kind），没有 IPC 码可序列化；规则 12 的稳定错误码只约束跨语言边界。

## Consequences

- `apps/ui/src/boot.ts` 改用 `createRendererForBackend`；UI 仍只依赖 `Renderer` 接口。
- AC1（接口文件 grep 不到 `konva`）现在是可以机械验证的：`packages/renderer/test/package-surface.test.ts`
  同时断言 `src/renderer.ts` 不含 `/konva/i`、`src/*` 不 import konva、`package.json` 的 `dependencies`
  恰好等于 `{"@stackits/shared-types": "workspace:*"}`。
- 新增一种渲染实现（例如 SVG 导出后端）时，只在 `RENDERER_KINDS` 与工厂 `switch` 增加一个分支，
  UI 不需要改动——这是把"选择绘制库"收敛到单点的收益。
- Story 的 `exportCanvas` 名称不再存在；后续 Story 若需要 Blob，由**消费方**在 DOM 侧把 `Uint8Array`
  包装成 Blob，包装逻辑不进本包。
