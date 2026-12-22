# M1 手动验收脚本：默认引擎切换为 PixiJS（S1-1.3）

> 所有路径均为仓库相对路径。自动化用例见 `apps/ui/test/engine-switch.test.ts`、`apps/ui/web/test/pixi-mount.test.tsx`、`apps/ui/web/test/pixi-integration.test.tsx`。
> 本脚本覆盖 jsdom 无法回答的两件事：真实 WebGL 画布像素、真实 GUI 下的视口交互与命令 patch 更新。

## 前置

1. `pnpm install && pnpm -r build`。
2. `pnpm bench:gen`（若 `benchmarks/files/` 尚无 B1；固定种子生成，不入库）。
3. 调整 `$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"`，确认 `rustup show active-toolchain` 为 1.87.0。
4. 启动 `pnpm tauri dev`，等待 WebView2 出现三栏窗口。

## AC1 — 默认引擎为 PixiJS（WebGL）

1. 打开 DevTools Console，确认无 `AsyncRendererKindError`（同步工厂不会被误用）。
2. 在 Console 执行 `document.querySelector('[data-pixi-renderer-type]')`，应存在且值为 `'1'`（WebGL，`RendererType.WEBGL`）。
3. 画布出现图形后，确认渲染走 WebGL 而非 Canvas2D：`performance.getEntriesByType('resource')` 中可见 `pixi.js` 已加载。

## AC2 — B1 打开与视口交互

1. 菜单 File → Open → 选择 `benchmarks/files/B1-matplotlib-multipanel.svg`。
2. 状态栏依次出现 `reading → parsing → rendering → done`，墙钟时间 ≤ 5s。
3. 滚轮向上/向下：`Zoom` 百分比增大/减小；`Ctrl+0` 复位到 100%。
4. 画布按住左键拖动：图形随指针平移，松开后保持位置。

## AC3 — 命令 patch 后画面更新

1. 在编辑器中打开 B1 后，拖动任一节点控制点（触发 `set-node-props` 命令）。
2. 被拖动的节点即时更新，其余节点画面不变（单节点 patch，不整图重绘）。
3. `Ctrl+Z` 撤销后节点回到原位；`Ctrl+Y` 重做后再次更新。

## AC4 — `.stackits` 往返

1. File → Save 保存为 `tmp-engine-switch.stackits`，关闭后重新 Open 选择该文件。
2. 画面与保存前一致（图层数量、画布尺寸、缩放比例），状态栏路径指向该文件，无 `role="alert"` 错误码。

## AC5 — 门禁与默认引擎判定

```powershell
pnpm verify
pnpm bench:gate
pnpm bench:gate --konva   # 复现 Konva 历史缺口，预期稳态帧报红（已知，非新回归）
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"; cargo test --workspace
```

`pnpm verify` 与 `cargo test --workspace` 退出码均为 0；`pnpm bench:gate` 默认套件不含 Konva `render-live`，`render-live-pixi` 四条全绿；`--konva` 显式纳入时 Konva 稳态帧报红即为预期。
