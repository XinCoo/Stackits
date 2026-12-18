# ADR 0010 — `.stackits` 容器与原始字节帧

- 状态：Accepted（S0-4.2）
- 日期：2026-12-18
- 关联 Story：S0-4.2（磁盘持久化）

## 背景

文档模型已是唯一真相，但落盘格式此前未定义。必须同时满足：20 万节点不因 IPC JSON 编码膨胀；Windows 中文路径不得丢失；不绑定 Konva 序列化；安全备份（原始 SVG）与资源字节可往返；离线环境不能引入新的 ZIP crate。

## 决策

1. `.stackits` 是 **DEFLATE 压缩的 ZIP32 归档**，固定条目：`manifest.json`、`document.json`、可选 `assets/<n>` 与 `original.svg`。`formatVersion = 1`，写入时校验；未知版本以稳定错误码拒绝，不做猜测性兼容。
2. ZIP64 不实现；任何条目/归档超过 `u32::MAX` 一律返回 `PROJECT_IO` 错误，不静默截断。项目根目录已锁定 `flate2`，用它做 DEFLATE；CRC-32 表在本模块内实现（flate2 不重导出）。
3. IPC **不传 JSON 化的大对象**：save 收到一个原始字节 payload，load 返回一个原始字节 payload。字节布局为 `[u32 LE metaLen][UTF-8 JSON meta][body]`：
   - save 的 meta 是 `SaveFrameMeta { path, header }`；body 是 `document.json` 字节 + 各 asset 字节 + 可选原始 SVG 字节。
   - load 的 meta 是 `ProjectFrameHeader`；body 布局相同。
   - 路径与帧头放在 body 前缀而不是 Tauri HTTP headers，因为 headers 的 ByteString 无法承载中文 Windows 路径。
4. `ProjectFrameHeader` 描述 body 切分：`documentByteLength` + `assets: ByteRange[]` + `originalSvg?: ByteRange`。前端水合时只读切片、不整体复制（Proxy 视图摊平后交给 IPC）。
5. 契约唯一源在 `packages/shared-types/src/contracts/project.ts`（zod）；Rust 镜像在 `crates/contracts/src/lib.rs`（serde / camelCase / deny_unknown_fields）。双方通过 `__fixtures__/{rust,ts}/` 双向快照校验。
6. 前端通过 Web Worker 调用 raw IPC；主线程只做结构化和水合，不持有大文档的可变副本。Rust 侧归档读写在 `spawn_blocking` 上执行。
7. 新增稳定错误码 `PROJECT_IO`、`PROJECT_INVALID_ARCHIVE`、`PROJECT_VERSION_UNSUPPORTED`；前端只按 code 分支，不解析 message。

## 备选与理由

- **JSON 文件代替 ZIP**：资源无法内嵌，且没有 manifest/原始备份的自然位置 → 否决。
- **把 meta 放进 IPC headers**：中文路径被 ByteString 破坏 → 否决（已实测过的约束）。
- **引入 `zip` crate**：离线环境无法拉取；自实现 ZIP32 子集已覆盖全部所需字段 → 选择自实现，代价是需显式校验 u16/u32 边界（曾出现把 entry count/name length 写成 u32 的编码 bug，已由双向测试覆盖）。
- **让 load 直接返回 `DocumentModel` JSON**：再次把大文档 JSON 化，违背性能目标 → 否决。

## 后果

- save/load 契约只接受原始字节，JSON body 会以 `IPC_INVALID_ARG` 拒绝。
- Proxy 视图不可 `structuredClone`，落盘前必须摊平为普通记录；读取后再水合。
- 归档超过 4 GiB 或条目数超过 65535 属于显式失败，不是静默降级。
- 新契约面增加 7 个 zod schema + 4 个 Rust struct，已纳入双向 fixtures 与 parity 单测。
