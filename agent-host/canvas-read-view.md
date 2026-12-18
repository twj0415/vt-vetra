# 助手如何读取画布

助手通过 `canvas_get` 读取当前画布。宿主每次向 Go 的 `canvas.get` 请求，读取权限由 Go 根据本轮身份校验。宿主从完整结果生成供模型使用的分页视图，`readView` 只在宿主中使用。画布写入仍通过独立操作校验 revision。

## 读取顺序

按左右位置或批量定位时，宿主可从本轮自动读取的画布生成 `current-canvas.layout`。`fields` 与 `rows` 逐列对应。最多 96 个节点、12,000 字节，超出任一限制时改用下方的分页布局视图。能从当前数据确认对应关系时，可直接复制或局部修改。

只需要整理布局或定位组内成员时，直接请求 `readView.section: "layout"`。`canvas.nodes` 每页最多 50 个对象，包含 `id`、`type`、标题摘录、`parentId`、`position`、`width` 和 `height`，并按节点状态提供 `locked`、`collapsed` 和 `workflowKind`。后续页带上 `expectedRevision` 和 `offset: nextOffset`。需要核对图片内容时，再按实际任务读取选中的媒体。

1. 先读取默认页，取得 `canvas.revision`、节点摘要、节点索引和连线首页。节点索引与节点摘要各有游标，节点内容占满摘要页时仍可从索引取得真实节点 ID。
2. 查连线时使用 `readView.section: "connections"`，可用 `nodeIds` 筛选相连的节点。续页使用 `nextOffset`，将首次读取的 revision 传给 `expectedRevision`。同轮当前画布保留一份最多 8 MiB 的内存快照。出现 `latestRevision` 表示当前页沿用已读版本，省略 `expectedRevision` 可读取新版本。写入、追加要求或轮次结束后，旧快照失效。遇到 `canvas_read_revision_changed` 时重新读取第一页。
3. 看到 `complete: false` 的字段时，可以直接使用它附带的 `readView`。节点字段使用 `nodeId` 和 JSON Pointer `fieldPath`，例如 `/metadata/prompt`。画布字段使用 `section: "canvas"`。对象和数组返回带键或下标的条目页，长字符串按 `nextTextOffset` 读取原文。
4. 批量读取时传 `readView.nodeIds`（1 到 32 个不同 ID）和 `expectedRevision`。默认返回节点摘要，指定 `fieldPath` 可读取同一字段，字符串支持 `textOffset` 和 `textLength`。`values` 按输入顺序返回，沿 `nextOffset` 续页。遇到单条 `complete: false` 时使用该项的 `readView` 单独读取长字段。

按 `nodeId` 读取图片、视频或音频节点的 `/metadata/composerContent` 时，视图采用画布编辑器的草稿规则。字段缺失或为 `null` 时读取 `metadata.prompt`，两者都缺失时返回空字符串。用户主动清空的草稿保持为空。回退时 `readView.note` 说明来源。

`limit` 控制记录条数，最多 50。正文首次读取可省略偏移量和长度，默认最多 8000 字符。指定范围用 `textOffset` 和 `textLength`，续读用返回的 `nextTextOffset`。`recordsComplete` 表示对应分页的记录已读完。`complete` 还会考虑嵌套字段是否有所缩略。摘要中的短标题和预览仅用于定位。宿主按 UTF-8 字节控制每页大小，并对完整工具响应执行 40,000 字节上限检查。

## 回归验证

[分页用例](canvas-read-view.test.mjs)覆盖超长节点、完整字段续读、千节点画布和 revision 冲突。[运行时用例](canvas-read-view-official.test.mjs)通过官方 Durable SQLite 和测试供应商传输验证模型收到的结果。
