import { expect, test } from "bun:test";
import { canvasDocumentSource } from "@/lib/canvas/canvas-document-source";
import { canvasNodeToAsset } from "@/lib/canvas/canvas-node-asset";
import { attachNodeToStoryboardRow, createCanvasNode, createStoryboardRow } from "@/lib/canvas/canvas-project-domain";
import { disconnectStoryboardEdge, reconcileStoryboardRows, storyboardOutputError } from "@/lib/canvas/canvas-storyboard-materializer";
import { createChapterDocument } from "@/lib/canvas/project-chapter-document";
import { CanvasNodeType } from "@/types/canvas";

const center = { x: 0, y: 0 };
const source = `# 原稿
## 分镜 01 · 开场
**素材归属：** 静态图
**分镜出图提示词：** 清晨
**视频/剪辑提示词：** 缓慢推进
**时长：** 4 秒
## 分镜 02 · 转场
台词：出发
## 分镜 03 · 结束
图片提示词：车站
## 备注
保持原稿`;

test("文档引用上游和保存素材时保留原文，镜号不改变节点类型", () => {
    const doc = createCanvasNode(CanvasNodeType.Markdown, center);
    const text = createCanvasNode(CanvasNodeType.Text, center, { content: source });
    expect(canvasDocumentSource(doc, [text])).toBe(source);
    const formatted = `    开场代码\n\n${source}  \n`;
    const asset = canvasNodeToAsset({ ...doc, title: "原稿", metadata: { content: formatted, prompt: source } }, { canvasId: "test", source: "canvas-upload" });
    expect(asset).toMatchObject({ title: "原稿", kind: "text", data: { content: formatted } });
    expect(doc.metadata?.storyboard).toBeUndefined();
});

test("作品章节新建画布时已有镜头按顺序写入普通 MD 文档", () => {
    const shot = { id: "shot", projectId: "project", unitId: "unit", title: "收尾", description: "转场：淡出", position: 2, durationMs: 1500, status: "ready", createdAt: "", updatedAt: "" };
    const doc = createChapterDocument({ id: "unit", title: "晨光" }, [shot, { ...shot, id: "start", title: "开场", position: 1, description: "窗前" }]);
    expect(doc.type).toBe(CanvasNodeType.Markdown);
    expect(doc.metadata?.storyboard).toBeUndefined();
    expect(doc.metadata?.content).toBe("## 开场\n\n时长 1.5 秒\n\n窗前\n\n## 收尾\n\n时长 1.5 秒\n\n转场：淡出");
});

test("旧分镜表继续校验手动关联的节点", () => {
    const draft = createCanvasNode(CanvasNodeType.Video, center, { prompt: "手动词" });
    const rows = [createStoryboardRow(1), createStoryboardRow(2, { videoNodeId: draft.id })];
    expect(storyboardOutputError(rows, [draft])).toBe("");
    expect(storyboardOutputError([{ ...rows[0], videoNodeId: draft.id }, rows[1]], [draft])).toContain("已关联");
    expect(storyboardOutputError(rows, [])).toContain("失效");
});

test("更换与断开关联只更新对应输出，保留手工草稿、其他镜头和独立连线", () => {
    const script = createCanvasNode(CanvasNodeType.Script, center);
    const draft = createCanvasNode(CanvasNodeType.Video, center, { prompt: "手动词", model: "manual", seconds: "9" });
    const rows = [createStoryboardRow(1), createStoryboardRow(2)];
    rows[0].imageNodeId = "first";
    rows[1].imageNodeId = "second";
    const outputs = reconcileStoryboardRows([], script, rows);
    script.metadata!.storyboard!.rows = rows;
    const edge = { id: "draft-link", fromNodeId: script.id, toNodeId: draft.id, fromHandleId: `row:${rows[0].id}` };
    const linked = attachNodeToStoryboardRow([script, draft], edge);
    expect(linked[1]).toBe(draft);
    const changed = linked[0].metadata!.storyboard!.rows.map(row => row.id === rows[0].id ? { ...row, imageNodeId: "new" } : row);
    const independent = { id: "manual", fromNodeId: "first", toNodeId: draft.id };
    const next = reconcileStoryboardRows([...outputs, edge, independent], linked[0], changed);
    expect(next.map(item => item.toNodeId)).toEqual(["second", draft.id, draft.id, "new"]);
    const unlinked = disconnectStoryboardEdge(linked, next.filter(item => item !== edge), edge);
    expect(unlinked.nodes[0].metadata!.storyboard!.rows[0].videoNodeId).toBeUndefined();
    expect(unlinked.connections).toContain(independent);
    expect(unlinked.nodes[1]).toBe(draft);
});
