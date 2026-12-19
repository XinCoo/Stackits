# ADR 0012 — `<svg>` 根作为独立 `svg` 节点入库

- 状态：Accepted（S0-6.2）
- 日期：2026-12-19
- 关联 Story：S0-6.2（安全过滤 + FlatAst→DocumentModel 转换管线）
- 编号说明：0012 为下一个可用编号，按序取用，无偏离。

## 背景

S0-6.2 的 AC1 要求"每个 `FlatNode` 都有对应文档节点"。实测 `parse-bench` 跑 B1（manifest 50207 节点，含根 `<svg>`）后，`countStoredNodes` 只有 50206：`importFlatAst` 把根电路提升到 layer，`rootIds` 里的节点从未进入 `nodes` 表，正好差 1。

根不入库看似无害，但会制造两个长期问题：

1. `<svg>` 根承载 `viewBox` / `width` / `height` / `preserveAspectRatio`。根不入库则这些视口属性无处安放，破坏硬规则 1（文档模型是唯一真相）。
2. S0-4.2 的往返一致性（`.stackits` 保存→重开）要求结构不变。根不入库则导出时必须凭空重建 `<svg>` 元素，引入序列化特殊路径。

同时，ADR 0006 已决定 `FlatNode.kind` 保持原始小写 local-name String，`NodeKind` 是派生分类层。把根从 `"svg"` 改写成 `"g"` / `"group"` 是第二次改写，与派生模式相悖。

## 决策

1. **根作为独立 kind 入库**：`NodeKind` 联合追加 `"svg"`，`SceneNode` 判别联合追加 `SvgNode`。`SvgNode` 持有 `viewBox` / `width` / `height` / `preserveAspectRatio`（属性键保留源大小写，ADR 0006）与 `childIds`；根 `$id` 与源 `<svg>` 的 wire id 一致，跨保存可引用（规则 9）。
2. **根是 layer-owned node**：`layer.childIds = [rootId]`，根的 `parentId === null`，与所有直接属于 layer 的节点遵循同一不变量（`packages/shared-types/src/document.ts` 中 `Layer.childIds` 的注释）。不引入"parentId 指向 layer"的特例，不写 `as NodeId` 强制转换。
3. **容器判定单点**：新增 `isContainerKind(kind: NodeKind): boolean`（`kind === "svg" || kind === "group"`）与 `isContainerNode(node)` 窄化函数，放 `packages/shared-types`，因为 `renderer` 只能依赖 shared-types。`core/traversal.ts`、`headless-backend.ts`、`konva-backend.ts` 统一改用 `isContainerNode` 递归，不再各写 `node.kind === "group"`。
4. **渲染器不绘制根自身形状**：`<svg>` 根只提供视口坐标系（canvas 尺寸由根属性派生），不建 Konva shape；子节点经 `childIds` 正常递归。Konva 后端把根自身的 resolved matrix 只在进入其子树时应用一次，避免与 layer 变换重复。
5. **变换归属**：`importFlatAst` 把根的 `transform` 保留在 `SvgNode.transform` 上，layer 的 `transform` 置单位矩阵，杜绝"layer × 根"双重应用（规则 3）。
6. **扩展点**：未来 `<defs>` / `<symbol>` 等容器元素如需入库，追加到 `NodeKind` 与 `SceneNode`，并在 `isContainerKind` 里登记；渲染器 switch 由 TypeScript 穷尽检查强制列出待改文件。

## 备选与理由

- **根仍不入库，导出时特殊重建 `<svg>`**：违反规则 1，且序列化特殊路径会让往返一致性长期脆弱 → 否决。
- **根复用 `kind: "group"`，原始 `"svg"` 存到可选 `sourceKind` 字段**：制造"模型说 group、真实身份 svg"的双真相，每个消费方都要记得查 `sourceKind`，违反规则 1 且认知税更高 → 否决。
- **根的 `parentId` 指向 layer id**：`Layer.id` 是普通 `string`，`parentId` 是 branded `NodeId`，强转绕过类型系统；且会让唯一节点成为特例 → 否决（`parent-conflict` 用户裁决）。
- **把 `isContainerKind` 放 `core/traversal.ts`**：`renderer` 不能依赖 core，会形成重复定义 → 否决，放 shared-types。

## 后果

- `countStoredNodes` 在 B1 上等于 manifest 节点数（50207），AC1 的 +1 口径偏差消失。
- `packages/services/test/parse-pipeline.test.ts` 的断言从 `layer.childIds = ["2","3","4"]` 改为 `["1"]`，并新增 `parse → serialize → hydrate` 往返用例，断言根 `kind === "svg"`、`viewBox` / `preserveAspectRatio` 无损。
- 新增 ADR 0012 记录根独立 kind 的决策与容器扩展点。
- 所有 `switch (node.kind)` 的穷尽性由 `pnpm -r build` 保障；本 Story 已更新 `document.ts`、`headless-backend.ts`、`konva-backend.ts`、`traversal.ts` 的相关分支。
