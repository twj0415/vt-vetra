import { expect, test } from "bun:test";
import { buildProcessView, processToolsFromCalls } from "@/lib/assistant-process-model";
import { assistantResolvedFailureIds } from "@/lib/assistant-tool-resolution";
import { creationResolvedToolCallIds } from "@/pages/create/creation-activity";
import type { AgentToolCall, AssistantContentPart } from "@/services/api/agent-assistant";

const read = { type: "tool" as const, id: "h0", toolCallId: "host:0", toolName: "host_image_read", subject: "《a.png》", state: "completed" as const };
const text = { type: "text" as const, id: "t", text: "图片里" };
const batch = { total: 4, completed: 1, failed: 0, cancelled: 0, active: true, startedAt: "2026-10-20T00:00:10Z" };

test("canvas keeps streamed batch sizes out of the heading and timeline until execution", () => {
    const plan = [{ id: "write", title: "创建视频节点并连接分镜图", status: "in_progress" as const }];
    const input = { canvas: true, running: true, plan };
    const tool = { ...read, toolName: "canvas_nodes_update", subject: "9 个节点", state: "pending" as const };
    const preparing = buildProcessView({ ...input, parts: [tool] });
    expect(preparing.label).toBe("正在准备节点修改内容");
    expect(preparing.rows[0].label).toBe(preparing.label);
    const writing = buildProcessView({ ...input, parts: [{ ...tool, subject: "11 个节点", state: "running" }] });
    expect(writing.label).toBe("正在修改 11 个节点");
    const saved = buildProcessView({ ...input, parts: [{ ...tool, subject: "11 个节点", state: "completed" }] });
    expect(saved.rows[0].label).toBe("修改 11 个节点");
    expect(saved.label).toBe("正在创建视频节点并连接分镜图");
});

test("text, image and video turns share one phase sequence", () => {
    expect(buildProcessView({ parts: [{ ...read, state: "running" }], running: true })).toMatchObject({ phase: "working", label: "正在查看《a.png》" });
    expect(buildProcessView({ parts: [read], running: true })).toMatchObject({ phase: "working", label: "正在思考" });
    expect(buildProcessView({ parts: [read, text], running: true })).toMatchObject({ phase: "writing", label: "正在写回复" });
    for (const kind of ["image", "video"] as const) {
        const noun = kind === "image" ? "图片" : "视频";
        expect(buildProcessView({ parts: [read], running: false, generation: { kind, submitted: 0, submitting: true } })).toMatchObject({ phase: "delegated", label: `正在提交${noun}任务` });
        expect(buildProcessView({ parts: [read], running: false, generation: { kind, submitted: 4, batch } })).toMatchObject({ phase: "delegated", state: "running", label: `正在生成${noun} · 已完成 1/4` });
    }
});

test("the header never lists counts of files or skills, only state and total time", () => {
    const view = buildProcessView({ parts: [read, { ...read, id: "s", toolName: "skill_load", subject: "《x》" }], running: false, startedAt: "2026-10-20T00:00:00Z", completedAt: "2026-10-20T00:00:15Z" });
    expect(view).toMatchObject({ state: "completed", label: "已完成", detail: "" });
    expect(view.timing).toEqual({ start: "2026-10-20T00:00:00Z", end: "2026-10-20T00:00:15Z", live: false });
});

test("reference reads are grouped separately from loading the skill", () => {
    const parts = [
        { ...read, toolName: "host_skill_load", subject: "《分镜》" },
        ...["流程", "分镜规范", "执行规则"].map((subject, index) => ({
            ...read, id: `ref:${index}`, toolCallId: `ref:${index}`, toolName: "skill_file", subject,
        })),
    ];
    const view = buildProcessView({ parts, running: false });
    expect(view.rows).toMatchObject([
        { activityGroup: "skill", subjects: ["《分镜》"] },
        { activityGroup: "skill-file", label: "读取 3 个技能参考文件", subjects: ["流程", "分镜规范", "执行规则"] },
    ]);
});

test("canvas failure count removes exact retries, keeping different drafts and settings visible", () => {
    const create = (type: string) => ({ canvasId: "A", nodes: [{ title: "镜头", type }] });
    const configure = (count: number) => ({ canvasId: "A", nodeId: "image", kind: "image", patch: { count } });
    const calls: AgentToolCall[] = [
        { toolCallId: "unsupported", tool: "canvas.nodes.create", isError: true, args: create("script") },
        { toolCallId: "add", tool: "canvas.nodes.create", isError: true, args: { ...create("image"), expectedRevision: 3 } },
        { toolCallId: "added", tool: "canvas.nodes.create", isError: false, args: { ...create("image"), expectedRevision: 4 } },
        { toolCallId: "settings", tool: "canvas.node.configure", isError: true, args: { ...configure(2), expectedRevision: 5 } },
        { toolCallId: "settings-other", tool: "canvas.node.configure", isError: true, args: configure(3) },
        { toolCallId: "configured", tool: "canvas.node.configure", isError: false, args: { ...configure(2), expectedRevision: 6 } },
    ];
    const parts: AssistantContentPart[] = calls.map(({ toolCallId, tool, isError }) => ({
        id: `timeline:${toolCallId}`, toolCallId: toolCallId!, toolName: tool.replaceAll(".", "_"),
        type: "tool", state: isError ? "failed" : "completed",
    }));
    const view = buildProcessView({ parts, running: false, resolvedToolCallIds: assistantResolvedFailureIds(calls) });
    expect(view).toMatchObject({ recovered: 2, detail: "共 2 步失败" });
    expect(view.rows.filter(row => row.state === "failed").map(row => row.id)).toEqual(["timeline:unsupported", "timeline:settings-other"]);
});

test("a successful batch only clears the conflict for the matching canvas and drafts", () => {
    const updates = [{ nodeId: "a", content: "雨夜" }, { nodeId: "b", seconds: "8" }];
    const failed = { tool: "canvas.nodes.update", isError: true, errorReason: "revision_conflict" };
    const calls: AgentToolCall[] = [
        { ...failed, toolCallId: "a", args: { canvasId: "A", updates, expectedRevision: 3 } },
        { ...failed, toolCallId: "b", args: { canvasId: "B", updates, expectedRevision: 3 } },
        { ...failed, toolCallId: "partial", args: { canvasId: "A", updates: updates.slice(1) } },
        { toolCallId: "saved", tool: "canvas_nodes_update", isError: false, args: { canvasId: "A", updates, expectedRevision: 4 } },
    ];
    expect([...assistantResolvedFailureIds(calls)]).toEqual(["a"]);
});

test("a generation turn stays live until the last item finishes and is timed to that moment", () => {
    const running = buildProcessView({ parts: [read], running: false, completedAt: "2026-10-20T00:00:06Z", generation: { kind: "image", submitted: 4 } });
    expect(running.live).toBe(true); expect(running.state).toBe("running"); expect(running.label).toBe("正在生成图片");
    const done = buildProcessView({ parts: [read], running: false, startedAt: "2026-10-20T00:00:00Z", completedAt: "2026-10-20T00:00:06Z",
        generation: { kind: "image", submitted: 4, batch: { ...batch, completed: 4, active: false, endedAt: "2026-10-20T00:01:26Z" } } });
    expect(done).toMatchObject({ state: "completed", label: "已完成" });
    expect(done.timing.end).toBe("2026-10-20T00:01:26Z");
});

test("generation failures belong to the card: partial failure is a neutral conclusion, total failure names the kind", () => {
    const partial = buildProcessView({ running: false, generation: { kind: "image", submitted: 4, batch: { ...batch, completed: 3, failed: 1, active: false } } });
    expect(partial).toMatchObject({ state: "completed", label: "生成结束", detail: "1 张失败" });
    expect(partial.rows.every(row => row.state !== "failed")).toBe(true);
    const total = buildProcessView({ running: false, generation: { kind: "video", submitted: 1, batch: { ...batch, total: 1, completed: 0, failed: 1, active: false } } });
    expect(total).toMatchObject({ state: "failed", label: "视频生成失败" });
});

test("a failed step names itself in the header; several failures add a total", () => {
    const one = buildProcessView({ tools: [{ id: "r", toolName: "host_document_read", subject: "《b.txt》", state: "failed" }], running: false });
    expect(one).toMatchObject({ state: "failed", label: "未能读取《b.txt》", detail: "" });
    const two = buildProcessView({ tools: [{ id: "r", toolName: "document_read", state: "failed" }, { id: "c", toolName: "canvas_nodes_create", state: "failed" }], running: false });
    expect(two).toMatchObject({ label: "未能添加节点", detail: "共 2 步失败" });
    const notStarted = buildProcessView({ running: false, generation: { kind: "image", submitted: 0, notStarted: true } });
    expect(notStarted.rows[0]).toMatchObject({ label: "未提交图片任务", note: "这次没有开始生成，可以修改后重新发送", state: "failed" });
});

test("a generation preparation retry counts as recovered only after settlement", () => {
    const parts: AssistantContentPart[] = [
        { type: "tool", id: "ordered:bad", toolCallId: "bad", toolName: "generation_context_submit", state: "failed" },
        { type: "tool", id: "ordered:ok", toolCallId: "ok", toolName: "generation_context_submit", state: "completed" },
    ];
    const turn = { toolCalls: [], contentParts: parts };
    const settled = { ...turn, generationContext: { schemaVersion: 1 as const, status: "ready" as const, operation: "create" as const,
        rawPrompt: "下雨", prompt: "下雨", historyRevision: "rev", constraints: [], references: [] } };
    const view = buildProcessView({ parts, running: false, resolvedToolCallIds: creationResolvedToolCallIds(settled),
        generation: { kind: "image", submitted: 1, batch: { total: 1, completed: 1, failed: 0, cancelled: 0, active: false } } });
    expect(view).toMatchObject({ state: "completed", label: "已完成", recovered: 1 });
    expect(view.rows.map(row => row.id)).toEqual(["ordered:ok", "generation:submit", "generation:run"]);
    expect(buildProcessView({ parts, running: false, resolvedToolCallIds: creationResolvedToolCallIds(turn), outcome: "failed" }))
        .toMatchObject({ state: "failed", label: "未能整理生成要求", recovered: 0 });
});

test("question retries are recovered from ordered results even without tool receipts", () => {
    const failed: AssistantContentPart = { type: "tool", id: "ordered:bad", toolCallId: "bad", toolName: "creation_question", state: "failed" };
    const sent: AssistantContentPart = { type: "tool", id: "ordered:sent", toolCallId: "sent", toolName: "creation_question", state: "completed" };

    expect(buildProcessView({ parts: [failed], running: false })).toMatchObject({ state: "failed", label: "未能发出问题", recovered: 0 });
    expect(buildProcessView({ parts: [failed, sent], running: false, waitingForAnswer: true })).toMatchObject({
        state: "pending", label: "等待你的回答", recovered: 1, rows: [{ id: sent.id, label: "向你提问" }],
    });
    expect(buildProcessView({ parts: [failed, sent], running: false })).toMatchObject({ state: "completed", recovered: 1 });
    expect(buildProcessView({ parts: [sent, failed], running: false })).toMatchObject({ state: "failed", recovered: 0 });

    const failedRead = { ...read, state: "failed" as const };
    const view = buildProcessView({ parts: [failedRead, failed, sent], running: false });
    expect(view.rows.filter(row => row.state === "failed").map(row => row.id)).toEqual([failedRead.id]);
});

test("user stop and lost receipts read differently; legacy calls convert the same way everywhere", () => {
    expect(buildProcessView({ tools: [{ id: "w", toolName: "canvas_nodes_create", state: "running" }], running: false, outcome: "stopped" })).toMatchObject({ state: "interrupted", label: "已停止" });
    expect(buildProcessView({ tools: [{ id: "w", toolName: "canvas_nodes_create", state: "running" }], running: false })).toMatchObject({ state: "interrupted", label: "处理已中断" });
    expect(processToolsFromCalls([{ tool: "document_read", isError: false }, { tool: "canvas_get", toolCallId: "c", isError: true }])).toEqual([
        { id: "call-0", toolName: "document_read", state: "completed" }, { id: "c", toolName: "canvas_get", state: "failed" },
    ]);
});
