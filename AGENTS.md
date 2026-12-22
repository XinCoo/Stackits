# Stackits — 项目记忆（AGENTS.md）

> 本文件由 DSH 在每个会话首轮自动加载为项目记忆，是后续所有 Story 的约束源。
>
> - **第一节是调用方提供的【P0总纲V2.3】原文**（来源：`提示词.docx` + 会话内 V2.2 → V2.3 增量说明），**逐字保留，不得改写、不得删减**。
> - 第二、三节是**本仓库的落地现状**，随代码演进维护；它们不覆盖第一节，只回答"规则落在哪、哪些还没落"。
> - 规则冲突时：**第一节 > 第二、三节 > 任何历史文档**。历史文档（`docs/story-*.md`、`docs/p0-prompt-system.md` 里的 V2 P0 段）若与第一节不一致，以第一节为准。

---

## 一、【P0总纲V2.3】原文

你是Stackits项目的资深全栈工程师。Stackits是面向科研论文绘图的桌面SVG编辑器，核心目标：离线优先、50MB/20万节点大文件流畅、科研规范内建、AI生成SVG可清理可微调、买断制一码一机。

【技术栈】
- 桌面壳：Tauri 2 + Rust；前端：React 18 + TypeScript + Vite + Zustand
- 渲染：Konva.js，必须通过Renderer抽象层隔离
- SVG解析：Rust quick-xml 流式解析，经Tauri IPC供前端
- 混合语言：Tauri IPC为主，WASM为辅；禁止napi/Node运行时依赖；sidecar仅兜底
- Rust crates：parser(quick-xml)、geom(kurbo,占位)、font(allsorts,占位)、license(ed25519-dalek,占位)
- 公式KaTeX；PDF printpdf；测试Vitest+Playwright+cargo test；包管理pnpm monorepo
- 工具链：rust-toolchain.toml 钉 1.87.0；Node/pnpm 版本见 .nvmrc 与 packageManager

【架构硬规则，任何代码不得违反】
1. 文档模型是唯一真相；渲染引擎只是视图；项目文件不绑定Konva序列化格式。
2. 所有渲染经Renderer接口，接口中不得出现Konva类型。
3. transform统一矩阵并扁平化，禁止嵌套transform歧义。
4. 路径节点保留originalD，简化必须可逆。
5. 清理操作非破坏、可撤销、保留原始SVG备份。
6. SVG默认禁用script/foreignObject/外部引用，打开时风险提示。
7. 许可为LicenseGate抽象层，MVP开发期恒真；私钥永不进入客户端。
8. 大文件解析不得阻塞UI线程。
9. 所有ID稳定唯一，跨保存可引用。
10. 新增依赖须MIT/Apache类许可，禁止生产需付费授权的库。
11. 跨语言契约以shared-types/src/contracts为唯一源，Rust用serde镜像，CI双向快照校验。
12. 跨语言错误只用稳定错误码；禁止前端解析message。
13. 新增跨语言边界必须有契约测试与性能证据；单语言能达标则不混合。

【防错自检 A–I（每个Story必须逐条核对，不涉及也写"不涉及"及依据）】
A. 属性/键名大小写：SVG属性是驼峰（viewBox/foreignObject/preserveAspectRatio）。凡读写SVG属性，必须用原始大小写，并写单测验证。
B. 命名空间属性：xlink:href、xml:space 等带前缀属性不能当普通属性；当前M0已归一化为local name（ADR 0003），新代码若引入前缀区分须同步更新ADR与测试。
C. 属性取值：缺失/空值/非法单位必须显式测试，不能假设返回Some。
D. 正则捕获组：任何用正则做校验/提取的脚本，捕获组索引必须与分组数对齐，写测试防"两边都空所以通过"。
E. CLI参数解析：--key=value 与 --key value 都支持；未知参数、缺失值、空值一律抛错，禁止静默吞值。
F. Windows测试二进制与系统DLL：crate依赖tauri/windows原生功能时，cargo test的test binary不继承tauri_build注入的side-by-side manifest，可能STATUS_ENTRYPOINT_NOT_FOUND（0xC0000139）。若test目标链接tauri，必须在build.rs用cargo:rustc-link-arg-tests注入manifest，并写一条调用Windows API的测试证明加载成功。参考S0-1.4的build.rs + tests/test-manifest.xml。
G. Windows文本写入（含 commit message）：PowerShell的Set-Content/Out-File写UTF-8默认带BOM或破坏换行。写源文件、commit message 一律用[System.IO.File]::WriteAllText带UTF8Encoding(false)，或用Node/Python/git直接编辑。.editorconfig强制charset=utf-8、end_of_line=lf兜底。已发生案例：S0-4.1a 首次 commit message 经 Out-File -Encoding utf8 写入带 BOM（`﻿feat(...)`），amend 修正。
H. AppError vs Diagnostic：函数失败用Result<T, AppError>；文档内容问题用Diagnostic收集在FlatAst.diagnostics。两者不可混用——Story写"返回Diagnostic"但函数签名是Result时，以函数签名为准并在自检表记录。
I. JSDoc块必须闭合：未闭合的 `/* ... */` 会把后续字段吞进注释，tsc -b 对 src 自身的项目不报（或静默吞字段），下游测试才炸出误导性错误。凡新增/修改 JSDoc 块，`pnpm typecheck:test` 是必跑门禁，不跑等于没改。

【冲突裁决规则】
- 当Story提示词与ADR冲突时，以ADR为准，在自检表记录"Story原文X，按ADR改为Y，理由Z"。AI不应盲从Story措辞。
- ADR编号遇已占用时按顺序取下一个可用号，并在正文首段记录偏离。禁止重编号已提交的ADR。

【交付文档硬约束】
- 交付文档内所有路径必须是仓库相对路径，禁止绝对路径（D:\...、/Users/...、D:/...）。
- "截图已附""已实测"等断言必须给出可核验的路径或用例名，否则删除该措辞。

【代码规范】
- TypeScript strict，禁止any（必要时unknown+收窄）；exactOptionalPropertyTypes开启。
- 包级tsconfig必须显式声明lib与types；用到TextEncoder/DOM API必须声明DOM lib，禁止靠默认推断。
- 纯函数优先；副作用集中服务层；公共接口有JSDoc/Rust doc。
- 提交信息Conventional Commits，每个Story独立提交。

【输出要求】
- 先给简短设计说明（文件树+关键接口），再给完整代码，不写伪代码。
- 涉及架构决策先列选项与理由，等我确认。
- 不要一次性实现多个Story。
- 涉及跨语言时，先列出契约变更清单（TS/Rust/错误码/fixtures），再写代码。
- 自检表必须包含两段：AC逐条打勾 + "防错自检A–E已核对"（逐条注明涉及/不涉及及依据）。

---

## 二、如何使用这份记忆

1. **每个 Story 开工前**：读第一节；涉及模型/渲染/解析/格式改动时，再读 `docs/adr/0001-monorepo.md`、`docs/adr/0002-hybrid-language.md`、`docs/adr/0003-namespace-localname.md`。
2. **涉及跨语言时**：先出契约变更清单（TS schema / Rust serde / 错误码 / fixtures 四个面），再写代码——契约唯一源在 `packages/shared-types/src/contracts/`，Rust 侧是镜像，不是第二真相。
3. **收尾时**：自检表必须两段齐全（AC + 防错自检 A–H），并跑完第三节的"门禁"清单。
4. 提示词模板（P1 架构约束 / P2 Epic / P3 Story / P4 审查 / P5 测试门禁 / P6 调试 / P7 交接）见 `docs/p0-prompt-system.md`；其中 P0 段落是 **V2 历史文本，已被本文第一节取代**。
5. 开发环境、网络代理策略、门禁含义见 `docs/dev-setup.md`。
6. **决策索引**见 `docs/design/stackits-development-doc.md`（V0.3）：只记录“决策是什么、为什么、在哪”，不重复细节；新增决策追加变更日志一行，不重写正文。

---

## 三、仓库现状快照（2026-12-07，HEAD 之后）

### 3.1 已完成 Story

| Story       | 内容                                                                    | 提交      |
| ----------- | ----------------------------------------------------------------------- | --------- |
| S0-1.1      | pnpm monorepo 骨架、依赖规则、门禁、ADR 0001/0002                       | `ff64a00` |
| S0-1.1-docs | 交付说明与 ADR 入库                                                     | `5a692e6` |
| S0-1.3      | 跨语言契约层（zod ⇄ serde、双向 fixtures、错误码 parity、IPC 编码占位） | `39a9f43` |
| S0-7.1      | B1–B5 可复现基准集（生成器 + 节点统计 + manifest）                      | `5c5fa0c` |
| S0-7.1-docs | `docs/dev-setup.md` 与 cargo 网络策略                                   | `44403fd` |
| S0-1.2      | shared-types 骨架：document/matrix/renderer/commands + 别名桥（ADR 0004） | `7a897c8` |
| S0-2.1      | Tauri 2 壳：第五个 workspace 成员、菜单/对话框/最近文件/窗口状态         | `7cde25e` |
| S0-1.4-A    | 契约上提：新建 `stackits-contracts`，parser 保留 `pub use` 转发           | `6c4b010` |
| S0-1.4-B    | geom(kurbo)/font(allsorts) 骨架 + `geom_ping`/`font_ping` 宿主可达性探针   | `07cf14c` |
| S0-2.2      | 统一 IPC 基座：Rust `ipc/*`、TS `invoke`/`client`、DebugPanel、`tracing` 共享日志、双向 fixtures | `824fa79` |
| S0-3.1      | 应用外壳：三栏可拖拽布局、深浅主题、快捷键注册表、三 store（app/doc/history）、DebugPanel 挂载 | `473d944` |
| S0-6.1      | Rust 流式解析骨架：`flat_ast.rs`/`stream.rs`、CLI `parse-bench`、criterion B1–B5 基准 + JSON 报告、ADR 0006（kind 保持 String） | `c0053eb` |
| S0-5.1      | Renderer 接口消费 + Mock：`createRenderer(kind)` 工厂、`MockRenderer`、`viewport.ts` 统一坐标、ADR 0007（HitResult[]/Uint8Array 偏离） | `a47d0cc` |
| S0-4.1a     | 文档模型契约扁平化：`nodes` 改 Record + `childIds` + `parentId`、schemaVersion 2、错误码 PROJECT_VERSION_UNSUPPORTED、core.createEmptyDocument、ADR 0008 | `fd61daf` |
| S0-4.1b     | 512 桶写时复制节点表 + `NODE_TABLE` 能力符号 + 只读 Proxy 视图；`moveNode` 由全表浅拷贝改为单桶复制；ADR 0009；patch 基准门禁 + 归档 spike | `65d9f37` |
| S0-4.2      | `.stackits` ZIP32 容器 + 原始字节帧 IPC；Worker 落盘/读取；契约双向 fixtures + 错误码 parity；ADR 0010；`bench:project` 门禁 | `843c57d` |
| S0-5.2      | Konva 后端单文件接入：`createRenderer("konva")` 可用；空画布挂载、扁平 transform、单节点 patch、hitTest 映射；ADR 0011；依赖规则文件级豁免 | `HEAD`（S0-5.2 提交） |
| S0-6.2      | AST→文档模型流式映射：`ParsePipeline`、安全策略统一到 Rust 解析路径、`svg` 根节点类型；ADR 0012；双向契约与分帧让出门禁 | `56a140d` |
| S0-UI-1     | 打开→解析→渲染端到端：注入式 `createOpenFlow` / `createEditorRuntime`、独立 IO store、滚轮缩放与拖拽平移的视口同步、`.stackits` 闭环；ADR 0013 | `HEAD`（S0-UI-1 提交） |
| S1-1.1      | PixiJS v8 备选渲染后端 Spike：共享视口裁剪、异步工厂、公平双 suite（Konva 93.5ms vs Pixi 18ms）；ADR 0015 | 未提交（由用户自行提交） |
| S1-1.2      | core 编辑命令层：add/remove/set-props/move 命令工厂 + History 薄适配（push 别名）；MoveNode 重父扩展（parentChange）；ADR 0016；bench:command 独立门禁 12/12 全绿 | 未提交（等待用户确认） |
| S1-1.3      | 默认引擎切 PixiJS：`bootEditorAsync` + 双注入点（backendFactory/rendererFactory）、StrictMode 三态防竞态；bench:gate 默认排除 Konva（保留 --konva 开关）；ADR 0017；Node 599 + Web 29 全绿 | 未提交（等待用户确认） |
### 3.2 规则落点（改代码前先看这里）

| 硬规则             | 落点                                                                                                                                                                                   | 门禁                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1 文档模型唯一真相 | `packages/shared-types/src/document.ts`（`DocumentModel`/`SceneNode`/`NodeStyle`/`Unit`/`BlendMode` 与不变量）；`matrix.ts`（`Matrix` 及全部运算，唯一实现）；`node.ts`/`mat2d.ts` 仅为别名 shim（ADR 0004）；`packages/core/src/{ids,traversal}.ts`（稳定 ID、遍历） | `pnpm depcheck:arch`（`core-does-not-depend-on-renderer`）            |
| 2 Renderer 隔离    | `packages/shared-types/src/renderer.ts`（`Renderer`/`RendererBackend`/`Viewport`/`RenderOptions`/`NodePatch`/`ExportOptions`，唯一声明处）；`packages/renderer/src/renderer.ts` 仅转导出；`headless-backend.ts`（`HeadlessBackend`）、`default-renderer.ts`（`DefaultRenderer`）、`konva-backend.ts`（`KonvaBackend`，唯一允许 import Konva 的豁免文件，ADR 0011） | `renderer-only-knows-shared-types`、`renderer-does-not-import-konva`（`from.pathNot` 仅放行 `packages/renderer/src/konva-backend.ts`） |
| 3 transform 扁平化 | `packages/shared-types/src/matrix.ts`（`Matrix` 乘法、`decompose`/`composeDecomposed`）；`packages/shared-types/src/renderer.ts` `composeWorldTransform(chain)` | `packages/shared-types/test/{matrix,mat2d}.test.ts`、`packages/renderer/test/` |
| 6 安全过滤         | `crates/parser/src/lib.rs`（`is_forbidden_element`/`is_url_attribute`/`is_event_attribute`）                                                                                           | `packages/services/test/policy-parity.test.ts` 与 Rust 常量交叉校验   |
| 8 不阻塞 UI        | `crates/parser/src/lib.rs`（`SvgStream::next_batch`，`DEFAULT_BATCH_BUDGET = 4096`）                                                                                                   | 基准集 `pnpm bench:gate`                                              |
| 10 许可证          | 根 `package.json` `license: MIT OR Apache-2.0`；新依赖须在 Story 内声明理由                                                                                                            | 人工核对 + PR 说明                                                    |
| 11 契约唯一源      | **IPC 信封**（`AppError`/`Encoding`/`TransferMode`/`IpcRequest`/`IpcResponse`）在 `crates/contracts/src/lib.rs`；**parse 域**（`ParseOptions`/`FlatAst`/`FlatNode` 等）在 `packages/shared-types/src/contracts/{parse,encoding,index}.ts` ⇄ `crates/parser/src/contracts.rs`；错误码见第 12 行。parser 用 `pub use stackits_contracts::*` 保持旧路径可用（ADR 0005） | 双向 fixtures：`__fixtures__/rust/`、`__fixtures__/ts/`；`crates/parser/tests/contract_path_compat.rs` |
| 12 稳定错误码      | `packages/shared-types/src/contracts/error-codes.ts`（`ERROR_CODES`）⇄ `crates/contracts/src/error_codes.rs`（唯一 Rust 定义，parser 不自行声明）                                       | `packages/shared-types/test/error-codes-parity.test.ts`               |
| 13 边界需证据      | 新增跨语言边界的 Story 必附契约测试 + 性能数据                                                                                                                                         | Story 自检表                                                          |
| IPC 边界（S0-2.1）    | 宿主命令 `apps/desktop/src-tauri/src/{errors,commands,events}.rs` ⇄ 前端桥 `apps/ui/src/tauri-bridge.ts`；错误一律 `stackits_contracts::AppError`（经 `stackits_parser::contracts` 同名转发），不另造错误类型 | `apps/ui/test/tauri-bridge.test.ts`（命令名与菜单 action 双向对齐）    |
| 只经宿主可达（S0-1.4） | `geom_ping`/`font_ping` 命令 ⇄ `tauri-bridge.ts` 封装 ⇄ `App.tsx` 挂载调用；新增 crate 若编译通过但不可调用即视为死代码 | `cargo metadata --no-deps`（members 6 / default 5）+ `cargo test -p stackits-desktop --test probes_ipc`（真实分发器，含“未注册命令必须失败”的反向对照）+ `pnpm test` |
| IPC 基座（S0-2.2） | `apps/desktop/src-tauri/src/ipc/{mod,error,encoding,transfer,commands}.rs`（`AppResult<T>`、json 完整、msgpack/bincode 与 chunked 返回稳定错误码）；`packages/services/src/ipc/{invoke,client}.ts`（传输层 + 四客户端方法）；`apps/ui/src/tauri-bridge.ts` 改为调用 `invokeCommand`；`apps/ui/web/DebugPanel.tsx` | `apps/desktop/src-tauri/tests/ipc_substrate.rs`（真实分发器 11 测试，含 `source=ui`/`source=rs` 日志文件断言与未注册命令反向对照）+ `packages/services/test/ipc.test.ts`（20 测试）+ `pnpm depcheck:arch` |
| 外壳与状态（S0-3.1） | `packages/core/src/shortcuts.ts`（`ShortcutRegistry`/`parseCombo`/`formatCombo`/`comboFromEvent`，纯逻辑无 DOM）；`apps/ui/src/stores/{app,document,history,editor-stores}.ts`（文档模型唯一真相的读取点，`open` 先 `history.reset` 再 `setDoc`）；`apps/ui/src/{storage,theme}.ts`、`layout/metrics.ts`（策略与纯函数）；`apps/ui/src/shortcuts/bindings.ts`（`SHELL_SHORTCUTS` 7 条）；`apps/ui/web/{App.tsx,layout/AppShell.tsx,layout/Splitter.tsx}`（React 树，只经 store 读） | `pnpm verify`（lint/format/depcheck/build/两条 vitest 链）+ `apps/ui/web/test/app-shell.test.tsx`（17 测试）+ `apps/ui/test/{storage,style-tokens}.test.ts` + `packages/core/test/shortcuts.test.ts` |
| 主题令牌（S0-3.1） | `apps/ui/web/style.css`（`:root` 与 `[data-theme="dark"]` 各 10 个 `--*` 令牌）；`apps/ui/test/style-tokens.test.ts` 以**源码文本**为准校验：每个 `var()` 都有声明、两主题令牌集相同、名称全小写、无未使用令牌 | `pnpm test`；回归实测：把 `var(--ink)` 改为 `var(--Ink)` → 3 测试失败；把 `--danger` 改名 → 3 测试失败 |
| Renderer 工厂（S0-5.1 / S0-5.2） | `packages/renderer/src/factory.ts`（`RENDERER_KINDS`/`isRendererKind`/`createRenderer(kind,opts)`；S0-5.2 起 `konva` 构造真实 `KonvaBackend` façade，未知 kind 抛 `UnknownRendererKindError{knownKinds}`）；`mock-renderer.ts`（`MockCall` 12 种、`recordedCalls/callsOf/countOf/clearCalls`、`dispose` 幂等且终态）；`viewport.ts`（`assertValidViewport`/`createViewport`/`screenToDocumentPoint`/`documentToScreenPoint`，唯一坐标实现）；`errors.ts`（进程内错误类型，不进 shared-types）；ADR 0007 | `packages/renderer/test/mock-renderer.test.ts`（60 测试）+ `packages/renderer/test/package-surface.test.ts`（5 测试：仅 `src/konva-backend.ts` 可 import Konva，`src/renderer.ts` 无 DOM 类型）+ `pnpm depcheck:arch` |
| 扁平契约（S0-4.1a） | `packages/shared-types/src/document.ts`（`nodes: Record`/`childIds`/`parentId`/`schemaVersion=2`）；`packages/core/src/model/create-empty-document.ts`（唯一空文档骨架）；`packages/core/src/traversal.ts`、`packages/renderer/src/headless-backend.ts`、`packages/shared-types/src/commands.ts` 均改读表；ADR 0008（0.11ms 标注为调研数据） | `pnpm verify`；AC1 grep 仅 `props.children`（React 插槽）与 parse 域 `FlatNode.children`，非模型字段 |
| 节点表（S0-4.1b） | `packages/core/src/model/node-table.ts`（`buildFlatRecord`/`bucketIndex`/`createBuckets`/`withNode`/`readNodeTable`、`NODE_TABLE` 符号、只读 Proxy 视图）；`packages/shared-types/src/document.ts` `NodeTable`/`readNodeTable`；`commands.ts` `moveNode` 走单桶复制 + 普通记录回退；`traversal.ts` `forEachDocumentNode`/`countStoredNodes` O(1)；ADR 0009（Proxy 视图不可 structuredClone，落盘前需摊平） | `packages/core/test/node-table.test.ts`（13 测试）+ `pnpm bench:gate`（patch 三档 p95≤5ms）+ `pnpm verify`（461+18 测试）；JS 镜像 `benchmarks/runner/suites/patch.mjs` 与 TS 一致性靠单测保证 |
| 磁盘持久化（S0-4.2） | `packages/shared-types/src/contracts/project.ts`（7 schema）⇄ `crates/contracts/src/lib.rs`（4 struct）；`packages/core/src/model/project-io.ts` 帧编解码 + `hydrateNodeTable`；`apps/desktop/src-tauri/src/project_io.rs` ZIP32 + `commands.rs` raw 命令；`apps/ui/src/project-worker.ts` + Web Worker；ADR 0010（meta 在 body 前缀，不走 headers） | `packages/core/test/project-io.test.ts`（7 测试）+ `apps/ui/test/project-worker.test.ts`（5 测试）+ Rust `zip_round_trip`/frame 单测 + 双向 fixtures + `pnpm bench:gate`（project 三档 p95≤5000ms，实测 1796ms@200k） |
| Konva 后端（S0-5.2） | `packages/renderer/src/konva-backend.ts`（`KonvaBackend`：`create()`/`withDependencies()`、挂载到字符串 host id、全图元同步、单节点 patch、hitTest 映射、`toRaster`）；`packages/renderer/src/errors.ts` 新增 `RendererCapabilityError`；`apps/ui/web/App.tsx` 经 backendFactory 显式注入（S1-1.3 起默认改走 Pixi）；ADR 0011（单文件豁免、接口零泄漏、扁平 transform） | `packages/renderer/test/konva-backend.test.ts`（13 测试）+ `apps/ui/web/test/konva-mount.test.tsx`（2 测试）+ `packages/renderer/test/package-surface.test.ts`（5 测试）+ `pnpm verify`（Node 488 + Web 20 全绿） |
| 端到端打开（S0-UI-1） | `apps/ui/src/{open-flow,runtime,viewport-math,viewport-sync}.ts`（纯逻辑、注入 IPC/Renderer/stores）；`apps/ui/src/stores/io-status-store.ts`（transient IO 状态）；`apps/ui/web/{App.tsx,layout/AppShell.tsx,stores-context.tsx}`（只调 runtime 动作、只读 store）；ADR 0013（runtime 组合点、IO 独立 store、视口单向同步） | `apps/ui/test/{open-flow,viewport-math}.test.ts`（4+5 测试）+ `apps/ui/web/test/open-flow.test.tsx`（4 测试）+ `pnpm verify`（Node 511 + Web 24 全绿）+ `docs/manual-test-m0-open.md`（真人 GUI 脚本） |
| Pixi 备选后端（S1-1.1） | `packages/renderer/src/pixi-backend.ts`（Pixi v8 WebGL 后端，唯一允许 import `pixi.js` 的文件）；`scene-candidates.ts`（Konva/Pixi 共用裁剪与 paint-order）；`factory.ts` `createRendererAsync`；ADR 0015（条件分支：Pixi 18ms 达标，不引入 LeaferJS，不切默认） | `packages/renderer/test/{pixi-backend,scene-candidates}.test.ts`（9+3 测试）+ `package-surface.test.ts`（禁止 Pixi 类型泄漏）+ `pnpm depcheck:arch`（9 规则）+ `pnpm verify`（Node 569 + Web 24 全绿）+ `benchmarks/derived/render-bench-pixi.json`；`pnpm bench:gate` 仍因 Konva 稳态 93.5ms 超预算失败 1 条（M0 遗留，Pixi suite 全过） |
| 编辑命令层（S1-1.2） | `packages/core/src/commands/{_internal,types,set-node-props,add-node,remove-node,move-node,index}.ts`（命令工厂，node-table 能力优先 + 普通记录 spread 回退，禁止全量克隆）；`packages/core/src/history.ts`（re-export 泛型 History + push 别名）；`MoveNodeInput.parentChange` 可选重父；ADR 0016（History 归属/重父不合并/bench 独立门禁） | `packages/core/test/commands.test.ts`（24 测试）+ `pnpm bench:command`（三档×四命令 12 条 p95≤5ms，实测最大 0.713ms）+ `pnpm depcheck:arch`（新增 `core-does-not-depend-on-ui`，共 10 规则）+ `pnpm verify`（Node 593 + Web 24 全绿） |
| 默认引擎切换（S1-1.3） | `apps/ui/src/boot.ts`（`bootEditorAsync` 只收已构造 Renderer façade，`finishSession` 双路径汇合）；`apps/ui/web/App.tsx` 默认 `rendererFactory=()=>createRendererAsync("pixi")`，保留同步 `backendFactory` seam；StrictMode 的 cancelled/activeRuntime/activeRenderer 三态；ADR 0017（切换只在 apps/ui 层，renderer/shared-types 零改动） | `apps/ui/test/engine-switch.test.ts`（5）+ `apps/ui/web/test/{pixi-mount,pixi-integration}.test.tsx`（2+3）+ `benchmarks/runner/suites/gate.test.mjs`（9，默认排除 render-live / --konva 纳入）+ `pnpm verify`（Node 599 + Web 29 全绿）+ `docs/manual-test-m1-engine-switch.md` |
### 3.3 门禁清单（收尾必跑）

```
pnpm lint            # eslint flat config
pnpm format:check    # prettier（忽略生成物：contracts/__fixtures__、docs/story-*-files.md）
pnpm depcheck:arch   # dependency-cruiser，8 条规则
pnpm -r build        # tsc project references
pnpm test            # vitest
cargo fmt --all -- --check
cargo clippy --workspace --all-targets
cargo test --workspace
```

环境提示：`cargo` 不在默认 PATH，前置 `$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"`。

### 3.4 V2.2 中尚未物化的条目（**不要假设它们已存在**）

| V2.2 要求                                             | 现状                                                                                                                                                             | 计划落点                                           |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `rust-toolchain.toml` 钉 1.87.0                       | **已落地**：根 `rust-toolchain.toml` `channel = "1.87.0"`，`rustup show active-toolchain` 显示 `(overridden by rust-toolchain.toml)`；根 `Cargo.toml` 的 `rust-version` 同步为 1.87 | 已完成（S0-2.1）                                   |
| `.nvmrc`                                              | **不存在**；Node 版本只由 `engines.node: ">=22 <25"` 约束                                                                                                        | S0-8.1（CI 骨架）                                  |
| `ADR 0003`（命名空间归一化）                          | **已补写**：`docs/adr/0003-namespace-localname.md`                                                                                                               | 已完成                                           |
| 包级 tsconfig 显式声明 `lib`/`types`                  | `packages/shared-types` 与 `apps/ui/web` 已声明（`lib` + `types`）；`apps/desktop`、`core`、`renderer`、`services` 仍继承基座 `lib:["ES2023"]`、`types:[]`（尚未触及 DOM/Node API） | 触及 DOM/Node API 的包在对应 Story 内补            |
| PDF = printpdf                                        | 尚未引入任何 PDF 依赖（S0-1.1 文档里的 pdf-lib 说法作废）                                                                                                        | M5 导出 Story                                      |
| geom(kurbo) / font(allsorts) / license(ed25519-dalek) | geom 已接 kurbo 0.13、font 已接 allsorts 0.17（`flate2_rust` 特性）；license 仍是空 `[dependencies]` | license 待 M6 许可 Story                           |
| Konva 依赖                                            | **已落地**：`packages/renderer/package.json` 依赖 `@stackits/shared-types` + `konva@^9`（MIT，S0-5.2）；唯一引入点 `packages/renderer/src/konva-backend.ts`，由 depcheck `from.pathNot` 精确放行 | 已完成（S0-5.2）；S1-1.3 起不再默认渲染，仅对照测试用                                   |
| React 18 + Vite + Zustand                             | React 18.3.1 + Vite 8.4.1 + **Zustand 5** 均已接入：`apps/ui/web` 为 React 树，`apps/ui/src/stores/*` 为 vanilla store（`zustand/vanilla`，可在 Node 下单测） | 已完成（S0-3.1）                                   |
| Tauri 2 壳                                            | **已落地**：`apps/desktop/src-tauri`（窗口/菜单/对话框/最近文件/窗口状态）；菜单点击是事件而非命令                                                                 | 已完成（S0-2.1）                                   |
| `apps/desktop/src-tauri` 作为 workspace 成员           | **已加入**：`members` 六项（含 `crates/contracts`），`default-members` 五项（不含桌面壳）；ADR 0001 追加两次演进（S0-2.1：4→5；S0-1.4：5→6）                            | 已完成（S0-1.4）                                   |

### 3.5 四条已确认的工程决策（勿再反问）

- **cargo 网络策略**：仓库内 `.cargo/config.toml` 只放机器无关项（当前仅 `[net] retry = 3`）；代理/`NO_PROXY`/`offline` 一律放**用户级** `~/.cargo/config.toml` 或 shell 环境，CI 显式设 `CARGO_NET_RETRY`。理由与操作见 `docs/dev-setup.md` §3。
- **大文件策略**：B1–B5 基准 SVG 一律不入库（由固定种子重生成），`benchmarks/files/manifest.json` 入库以便漂移可审；真实样本将来放 `benchmarks/files/real/` 并走 Git LFS（`.gitattributes` 预留了注释掉的 LFS 规则）。
- **MVP 平台范围**：MVP 仅支持 Windows；macOS 不在 MVP 范围内（用户 2026-12-08 明确“mvp不做mac”）。因此 S0-2.1 的 AC1 只按 Windows 实测验收，不补 macOS CI job，也不把 macOS 列为“待验证”的未决项；macOS 支持留到 MVP 之后评估。
- **桌面壳窗口状态目录**：维持 `tauri-plugin-window-state` 的 **app config** 目录写入（用户 2026-12-08 选择“维持插件 config dir + 记录差异”）；Story 原文“app data dir”措辞与插件实际行为的差异已在 `docs/dev-setup.md` §9 记录，不再改 `with_filename` / 自写盘。

### 3.6 已知验证缺口（已实证，不是推测；修复需在对应 Story 内补测）

| 缺口                                                           | 证据                                                                                                                                      | 状态（S0-6.1 收尾）                                                            |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `ElementFrame::attribute` 对“缺失”与“空值”无测试（防错自检 C） | 临时探针实测：缺失返回 `None`，`width=""` 返回 `Some("")`，`height="10"` 返回 `Some("10")`                                                | **已补测**：`crates/parser/src/lib.rs` `strips_namespace_prefixes` 三个断言    |
| `parse_length` 未覆盖空字符串与非法单位大小写                  | `length_units_convert` 原只测 `"10"`/`"10px"`/`"10pt"`/`"1in"`/`"0"`/`"-5"`/`"auto"`                                                      | **已补测**：`length_units_convert` 增 `parse_length("")==None`、`parse_length("10PX")==Some(10.0)` |
| 包级 `lib`/`types` 未全部显式声明                              | 见 §3.4 对应行                                                                                                                            | 仍开放：各包触及 DOM/Node API 时补齐（不是预先补）                            |

关于 防错自检 C 的现阶段结论：**已覆盖**。`parse_length` 的空值/非法单位大小写与 `ElementFrame::attribute` 的缺失/空值/合法值均已写入入库单测，S0-6.1 自检表可据此写"已核对通过"。

---

## Known technical debt (M0)

1. 手写 tracing::Subscriber（S0-2.2）：因网络中断无法拉取 tracing-subscriber/tracing-appender，logging.rs 直接实现 tracing::Subscriber。已知坑：span生命周期、filter、并发写入锁粒度、日志轮转缺失。M1网络恢复后评估替换为 tracing-subscriber + tracing-appender，logging.rs对外API保持不变。

2. apps/desktop 暂缓 src-tauri（S0-1.1偏离，S0-2.1恢复）：已恢复，非债务，仅记录历史。

3. xlink:href 与 href 归一化（ADR 0003）：M0有意取舍。M1触发条件：需要精确往返原始SVG属性前缀时，在FlatNode增加`qualifiedName?: string`。

4. stackits-parser 的 `stream.rs`（S0-6.1 遗留）含 clippy `expect_used` 警告（`stream.rs:58`、`157`、`189`、`383`、`418`，另有 `benches/parse-svg-bench.rs:138`），退出码 0 但有警告。建议在 S0-6.2 安全过滤动 `stream.rs` 时一并清理；清理前不得以「clippy 退出码 0」作为无警告的证明。

## 分层规则

### apps/ui 双层结构（S0-3.1起）

- `apps/ui/src/` = 纯逻辑（stores、storage、theme、metrics），可在 Node 下单测，不 import React。
- `apps/ui/web/` = React 组件（App.tsx、layout/、DebugPanel），只读 store、不写业务逻辑。
- 新增文件按此规则归属；边界由 `pnpm depcheck:arch` 校验（新增规则 `ui-src-does-not-import-react`：`apps/ui/src/` 不得 import `react`/`react-dom`）。

### 错误语义（规则 H）

- 函数失败：`Result<T, AppError>`，code 为稳定错误码。
- 文档内容问题：`Diagnostic` 收集在 `FlatAst.diagnostics`，不中断解析。
- 前端只按 code 分支，不解析 message。

### shared-types 边界（S0-3.2 偏离后明确，细节待 S0-3.2b 调研裁定）

- 允许：类型定义、泛型工具（`History<TDocument>`、`Matrix` 纯函数）、zod schema。
- 命令工厂：现有 `create*Command` 的合法性待 S0-3.2b 调研后裁定（泛型工具允许，业务工厂迁 `core`）。
- 检测：`depcheck:arch` 看不到导出符号；若需检测，用 ts-morph 扫描 `index.ts` 导出，加入 `pnpm verify`。

## M0 出口实测清单（Windows 人工，截图/录屏留证）

1. `pnpm tauri dev` 启动空窗口（S0-2.1 AC1）。
2. 关闭重开，窗口尺寸/位置恢复（S0-2.1 AC3）。
3. 二次启动，聚焦已有窗口（S0-2.1 AC4）。
4. WebView2 控制台出现 `[stackits] open`（S0-2.1 AC2）与 `stackits-geom ok` / `stackits-font ok`（S0-1.4 AC3）。
5. 打开 B1 SVG，画布出现节点（S0-5.2 完成后）。
6. 保存 `.stackits`，重开往返一致（S0-4.2 完成后）。
7. `pnpm bench:gate` 出报告，Konva 在 B5 上的真实帧率/内存数据（S0-7.2 完成后）。
