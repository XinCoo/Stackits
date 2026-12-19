# M0 手动验收脚本：打开 → 解析 → 渲染（S0-UI-1）

> 所有路径均为仓库相对路径。自动化用例见 `apps/ui/test/open-flow.test.ts`、`apps/ui/web/test/open-flow.test.tsx`。
> 本脚本覆盖无法在 jsdom/Node 中回答的三件事：真实 Tauri 菜单事件、Konva 画面、DevTools 长任务。

## 前置

1. `pnpm install && pnpm -r build`。
2. `pnpm bench:gen`（若 `benchmarks/files/` 尚无 B1/B5；固定种子生成，不入库）。
3. 调整 `$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"`，确认 `rustup show active-toolchain` 为 1.87.0。
4. 启动 `pnpm tauri dev`，等待 WebView2 出现三栏窗口。

## AC1 — B1 打开耗时与视口交互

1. 菜单 **File → Open**（或工具栏 `Open`）→ 选择 `benchmarks/files/B1-matplotlib-multipanel.svg`（manifest 记录 50207 节点）。
2. DevTools Console 观察 `[stackits] shortcut open`，状态栏依次出现 `reading → parsing → rendering → done`。
3. 从点击 Open 到状态 `done` 的墙钟时间应 ≤ 5s；状态栏显示 `done 50207/50207`（解析进度）。
4. 画布出现图形后，滚轮向上：状态栏 `Zoom` 百分比增大；滚轮向下：百分比减小；按 `Ctrl+0`（或 `Zoom to 100%` 按钮）复位到 100%。
5. 在画布按住左键拖动：图形随指针平移；松开后保持位置；再次打开同一 SVG 应重新渲染同一画面。

## AC2 — 安全报告可见

1. 新建临时文件 `tmp-malicious.svg`，内容含 `<script>alert(1)</script>`、`<foreignObject>` 与 `xlink:href="http://example.com/x"`。
2. 通过 `Open` 打开该文件；不应执行脚本、不应弹出系统浏览器。
3. 状态栏出现 `security: N stripped`，悬停标题显示具体剥离项；`warnings` 计数大于 0 时同样可见。
4. 若宿主拒绝该文件，状态栏 `role="alert"` 显示稳定错误码（如 `PARSE_INVALID_XML`），而非原始 message。

## AC3 — `.stackits` 往返

1. 在编辑器中打开任意 SVG；用 `File → Save`（S0-4.2 宿主命令）保存为 `tmp-roundtrip.stackits`。
2. 关闭该文件后重新 `Open` 选择 `tmp-roundtrip.stackits`。
3. 画面与保存前一致（图层数量、画布尺寸、缩放比例）；状态栏路径指向该文件；无 `role="alert"` 错误码。
4. 自动化等价用例：`apps/ui/test/open-flow.test.ts` 的 `opens a .stackits frame and hydrates the document`。

## AC4 — 主线程长任务

1. DevTools → Performance → Record，重复 AC1 步骤 1（打开 B1）。
2. 在 Main 轨道中查找长度 ≥ 100ms 的任务；预期为 0（S0-6.2 每 4096 FlatNode 切片 `await` 让出事件循环）。
3. 可复核代理指标：`benchmarks/derived/parse-model.json` 的 `maxSliceMs < 50`，以及 `pnpm bench:gate` 输出。

## AC5 — 门禁

```powershell
pnpm verify
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"; cargo test --workspace
```

两条命令退出码均为 0；`pnpm verify` 覆盖 lint/format/depcheck/build/typecheck:test/typecheck:web/Node+Web 测试。
