import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CanvasAssistantTurnView } from "@/pages/canvas/canvas-assistant-turn";
import { CanvasAssistantComposer } from "@/pages/canvas/canvas-assistant-composer";
import type { AssistantTurn } from "@/services/api/agent-assistant";

const interrupted: AssistantTurn = {
    turnId: "paused", userText: "只创建草案", selectedNodeIds: [],
    reply: "两个草案已创建。", toolCalls: [], proposals: [],
    change: { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["a", "b"], updatedNodeIds: [], createdEdgeIds: [] },
    error: "raw provider error", errorReason: "turn_timeout", cancelled: false, createdAt: "2026-10-08",
};
function render(turn = interrupted, options: { undone?: boolean; continue?: boolean } = {}) {
    return renderToStaticMarkup(<CanvasAssistantTurnView turn={turn} sessionId={null} canvasId="canvas" status={{ undone: options.undone }} handledProposals={new Set()}
        onLocate={() => {}} onLocateRow={() => {}} onUndo={() => {}} onRunProposal={() => {}} onDismissProposal={() => {}}
        onContinue={options.continue === false ? undefined : () => {}} />);
}

describe("处理未完成仍保留可检查的结果", () => {
    test("完成后只有一处过程入口，名称快照与明确引用仍保留，摘要不重复统计", () => {
        const action = (id: string, toolName: string) => ({ type: "tool" as const, id, toolName, toolCallId: id, state: "completed" as const });
        const html = render({ ...interrupted, error: null, errorReason: null, userText: "把 @[node:a] 放到 @[node:b] 旁边", selectedNodeIds: ["group", "a"],
            referenceLabels: [{ token: "@[node:a]", kind: "image", title: "原图" }, { token: "@[node:b]", kind: "image", title: "参考图" }, { token: "@[node:group]", title: "角色组", kind: "frame", memberCount: 9 }],
            createdAt: "2026-10-08T00:00:00Z", completedAt: "2026-10-08T00:00:08Z",
            contentParts: [action("i1", "host_image_read"), action("i2", "host_image_read"), { type: "text", id: "s", text: "我先核对位置。" },
                action("a", "canvas_nodes_create"), action("b", "canvas_node_bind_asset"), action("m", "canvas_node_move"),
                { type: "thinking", id: "h", text: "内部草稿" }, { type: "text", id: "r", text: "已排好。" }],
        });
        expect(html).not.toContain("@[node:");
        expect(html.match(/class="canvas-ref-chip"/g)).toHaveLength(3);
        for (const text of ["原图", "参考图", "角色组", "9 个成员", "查看了 2 张图片", "将素材放入节点", "调整节点位置", "复制回复", "耗时 8 秒"]) expect(html).toContain(text);
        expect(html).not.toContain("内部草稿");
        expect(html.indexOf("我先核对位置")).toBeLessThan(html.indexOf("将素材放入节点"));
        expect(html.match(/class="assistant-process-head-icon"/g)).toHaveLength(1);
        expect(html.indexOf("耗时 8 秒")).toBeLessThan(html.indexOf("已排好。"));
        expect(html).not.toContain("思考过程");
        expect(html).not.toContain("canvas-assistant-change-heading");
    });
    test("超时保留回复、实际改动与撤销，并提供中性状态和继续入口", () => {
        const html = render();
        expect(html).toContain("两个草案已创建");
        expect(html).toContain("新建 2 个节点");
        expect(html).toContain("撤销这一轮");
        expect(html).toContain("尚未完成");
        expect(html).toContain("继续处理");
        expect(html).toContain('class="canvas-assistant-change"');
        expect(html).not.toContain("查看处理详情");
        expect(html).not.toContain("canvas-assistant-failed");
        expect(html).not.toContain("raw provider error");
    });
    test("已经撤销、旧回合或只读时不展示继续按钮", () => {
        for (const html of [render(interrupted, { undone: true }), render(interrupted, { continue: false })]) {
            expect((html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) || []).some(button => button.includes("继续处理"))).toBe(false);
        }
        expect(render(interrupted, { undone: true })).toContain("画布改动已撤销");
    });
    test("停止后将实际改动和状态归在一起，失败步骤在处理详情内", () => {
        const html = render({ ...interrupted, error: null, errorReason: null, cancelled: true,
            contentParts: [{ type: "tool", id: "failed", toolCallId: "failed", toolName: "canvas.something.new", state: "failed" }],
        });
        expect(html).toContain('<strong>已新建 2 个节点</strong><span class="canvas-assistant-meta">本轮已停止</span>');
        expect(html).toContain('aria-label="定位新增节点"');
        expect(html).toContain('aria-label="撤销这一轮"');
        expect(html).toContain('aria-expanded="false"');
        expect(html.slice(html.indexOf('aria-label="处理过程详情"'))).toContain("未能修改画布");
        expect(html).not.toContain('title="未能修改画布"');
    });
    test("不可继续的配置错误仍明确失败，不冒充已恢复", () => {
        const html = render({ ...interrupted, errorReason: "forbidden" });
        expect(html).toContain("canvas-assistant-failed");
        expect(html).not.toContain("继续处理");
        expect(html).not.toContain("尚未完成");
    });
    test("运行中保留输入和停止，并有明确补充入口，不新增素材附件", () => {
        const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><CanvasAssistantComposer value="只改结尾" onChange={() => {}} onSend={() => {}} onStop={() => {}}
            streaming disabled={false} canSupplement supplementBusy={false} references={[]} selectedCount={3} selectionAttached onDetachSelection={() => {}} /></QueryClientProvider>);
        expect(html).toMatch(/补\s*充/);
        expect(html).toContain("停止");
        const input = html.match(/<textarea\b[^>]*>/)?.[0] || html.match(/<div\b[^>]*contentEditable="true"[^>]*>/)?.[0];
        expect(input).toBeDefined();
        expect(input).not.toContain('disabled=""');
        expect(html).not.toContain("已选 3 个节点");
    });
    test("历史中保留已收到的补充要求，不改写原用户消息", () => {
        const html = render({ ...interrupted, supplements: ["结尾改成蛋糕"] });
        expect(html).toContain("只创建草案");
        expect(html).toContain("结尾改成蛋糕");
    });
    test("批量冲突显示原文、插入位置和可复制的建议，空替换仅删除匹配文字", () => {
        const html = render({ ...interrupted, change: null, error: null, errorReason: null, toolCalls: [
            { tool: "canvas.nodes.update", args: { canvasId: "canvas", updates: [
                { nodeId: "a", edit: { mode: "after", match: "原句", text: "插入的新句" } },
                { nodeId: "b", edit: { mode: "replaceAll", match: "旧片段", text: "" } },
            ] }, isError: true, errorReason: "revision_conflict" },
            { tool: "canvas.nodes.configure", args: { canvasId: "canvas", nodeIds: ["a", "b"], patch: { seconds: "6", size: "9:16" } }, isError: true, errorReason: "revision_conflict" },
        ] });
        expect(html).toContain("建议时长（秒）");
        expect(html).toContain("9:16");
        for (const text of ["原句", "建议在原文后插入", "插入的新句", "旧片段", "建议删除全部匹配的原文"]) expect(html).toContain(text);
        expect(html).not.toContain("清空该字段");
    });
    test("保留冲突建议，并可分别定位已经更新和待处理的分镜行", () => {
        const html = render({ ...interrupted, error: null, errorReason: null, toolCalls: [
            { tool: "canvas.script.row.update", args: { canvasId: "canvas", nodeId: "script", patches: [{ rowId: "done", dialogue: "已写入的台词" }] } },
            { tool: "canvas.script.row.update", args: { canvasId: "canvas", nodeId: "script", patches: [{ rowId: "conflict", dialogue: "助手建议稿" }] }, isError: true, errorReason: "revision_conflict" },
            { tool: "canvas.script.row.update", args: { canvasId: "canvas", nodeId: "script", patches: [{ rowId: "failed", dialogue: "待修改的台词" }] }, isError: true, errorReason: "ops_timeout" },
        ] });
        expect(html).toContain("查看改过的分镜行");
        expect(html).toContain("画布已更新 · 查看助手建议");
        expect(html).toContain("助手建议稿");
        expect(buttons(html)).toContain("查看分镜当前稿");
        expect(buttons(html)).toContain("查看第1处未完成的分镜");
        expect(buttons(html)).toContain("继续处理");
    });
});

const proposalTurn: AssistantTurn = {
    ...interrupted, turnId: "with-proposal", error: null, errorReason: null,
    proposals: [{ proposalId: "gp-1", kind: "image", nodeIds: ["a"], model: "图片模型", modelKey: "channel::image" }],
};
function buttons(html: string) {
    return (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) || []).map(button => button.replace(/<[^>]+>/g, "").replace(/\s+/g, ""));
}

describe("撤销后的生成建议不再可用", () => {
    test("未撤销时仍提供生成与先不用", () => {
        const labels = buttons(render(proposalTurn));
        expect(labels).toContain("生成1张");
        expect(labels).toContain("先不用");
    });
    test("撤销后未开始的建议只说明不会生成，没有按钮", () => {
        const html = render(proposalTurn, { undone: true });
        expect(html).toContain("这一轮已撤销，不会生成。");
        expect(buttons(html)).not.toContain("生成1张");
        expect(buttons(html)).not.toContain("先不用");
    });
    test("撤销前已经开始的生成仍显示已开始生成", () => {
        const html = renderToStaticMarkup(<CanvasAssistantTurnView turn={proposalTurn} sessionId={null} status={{ undone: true }} handledProposals={new Set(["gp-1"])}
            onLocate={() => {}} onUndo={() => {}} onRunProposal={() => {}} onDismissProposal={() => {}} />);
        expect(html).toContain("已开始生成");
        expect(html).not.toContain("这一轮已撤销，不会生成。");
    });
});

describe("技能标签只显示名称", () => {
    const hash = "352590bd".repeat(8);
    test("有名称时显示名称和版本", () => {
        const html = render({ ...interrupted, skills: [{ skillId: "s1", versionId: "cc4bb169", contentHash: hash, skillName: "短剧资产分批流程", version: "1" }] });
        expect(html).toContain('title="短剧资产分批流程 · 1"');
    });
    test("名称不可识别时说明已移除，不显示标识", () => {
        const html = render({ ...interrupted, skills: [{ skillId: "352590bd", versionId: "cc4bb169", contentHash: hash }],
            supplementInputs: [{ message: "补充", skills: [{ skillId: "352590bd", versionId: "cc4bb169", contentHash: hash }] }] });
        expect(html).toContain("技能已不可识别");
        expect(html).not.toContain("352590bd");
        expect(html).not.toContain("cc4bb169");
    });
});
