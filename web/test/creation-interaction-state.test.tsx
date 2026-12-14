import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { creationLiveParts, updateCreationActivity, historyCreationActivities } from "../src/pages/create/creation-activity";
import { AssistantProcess } from "../src/components/assistant/assistant-process";
import { assistantActivityLabel } from "../src/lib/assistant-activity-copy";
import { creationMediaRatio, creationTaskCancellation, creationTaskElapsed, creationTaskFailure, creationTaskMedia, creationTaskOutputDelivery, creationTaskProgressHint, creationTaskRatio, creationTaskView } from "../src/pages/create/creation-media-state";
import { createGenerationTaskSubscriptionService, generationTaskNeedsObservation } from "../src/services/api/task-center";
import { creationConfirmationRejected } from "../src/services/creation-confirmation";
import { ApiError } from "../src/services/api/request";
import { captureUserScopeEpoch, setActiveUserScope } from "../src/lib/user-scope";
import type { GenerationTask } from "../src/services/api/task-center";
import type { AssistantTurn } from "../src/services/api/agent-assistant";

const task = (patch: Partial<GenerationTask> = {}): GenerationTask => ({ id: "t", type: "canvas_image", status: "running", prompt: "cat", attempts: 1, createdAt: "2026-10-20", updatedAt: "2026-10-20", ...patch });

test("terminal generation continues observation until delivery and cancel receipts settle", async () => {
    let reads = 0; const seen: GenerationTask[] = [];
    const service = createGenerationTaskSubscriptionService({
        intervalMs: 1,
        async queryTask() { reads++; return task({ status: "succeeded", resultState: reads < 3 ? "MATERIALIZING" : "READY", providerCancelStatus: reads === 1 ? "requested" : "confirmed", delivery: { outputs: [{ outputIndex: 0, downloadedBytes: 100, totalBytes: 100, bytesPerSecond: 1, state: "downloading" }] } }); },
        async waitTask() { throw new Error("terminal tasks must not reenter generation"); },
    });
    const disconnect = service.subscribe(["t", "t"], value => seen.push(value));
    await new Promise(resolve => setTimeout(resolve, 25)); disconnect();
    expect(reads).toBe(3); expect(seen.at(-1)?.resultState).toBe("READY");
    expect(generationTaskNeedsObservation(task({ status: "succeeded", resultState: "FAILED_RETRYABLE" }))).toBe(true);
    expect(generationTaskNeedsObservation(task({ status: "succeeded", stage: "delivery_paused", resultState: "FAILED_RETRYABLE" }))).toBe(false);
    expect(generationTaskNeedsObservation(task({ status: "succeeded", stage: "delivery_timed_out", resultState: "FAILED_RETRYABLE" }))).toBe(false);
});

test("a single preview explains saving and READY removes all progress hints", () => {
    const value = task({ status: "succeeded", resultState: "MATERIALIZING", outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "preview" }] });
    expect(creationTaskProgressHint(value, "正在保存作品")).toBe("作品保存中。");
    expect(creationTaskOutputDelivery(value, 0)).toEqual({ phase: "materializing", title: "正在存入素材库", detail: "作品已生成，不会重新生成", percent: null });
    const ready = { ...value, resultState: "READY" as const, delivery: { outputs: [{ outputIndex: 0, downloadedBytes: 50, totalBytes: 100, bytesPerSecond: 1, state: "retrying" as const }] } };
    expect(creationTaskView(ready, 0, 0, false)).toEqual({ title: "作品已保存", percent: null, detail: "生成结果已保存到素材库" });
    expect(creationTaskProgressHint(ready, "作品已保存")).toBeUndefined();
    expect(creationTaskOutputDelivery(ready, 0)).toBeUndefined();
    expect(creationTaskProgressHint({ ...ready, status: "running" }, "作品已保存")).toBeUndefined();
});

test("batch hints count saved assets and ignore stale retries on saved outputs", () => {
    const value = task({ status: "succeeded", resultState: "MATERIALIZING", outputs: [{ outputIndex: 0, mediaType: "image", materializedAssetId: "saved" }, { outputIndex: 1, mediaType: "image", resourceId: "preview" }], delivery: { outputs: [{ outputIndex: 0, downloadedBytes: 100, totalBytes: 100, bytesPerSecond: 0, state: "retrying" }, { outputIndex: 1, downloadedBytes: 25, totalBytes: 100, bytesPerSecond: 1, state: "downloading" }] } });
    expect(creationTaskProgressHint(value, "取回")).toBe("已保存 1/2 项作品，正在取回作品。");
    expect(creationTaskView(value, 0, 0, false).percent).toBe(25);
    expect(creationTaskOutputDelivery(value, 1)).toEqual({ phase: "downloading", title: "正在取回作品", detail: "25 B / 100 B · 1 B/s", percent: 25 });
    value.delivery!.outputs[1].state = "retrying";
    expect(creationTaskProgressHint(value, "取回")).toBe("已保存 1/2 项作品，正在取回作品。");
    expect(creationTaskOutputDelivery(value, 1)?.detail).toContain("下载重试中");
    for (const stage of ["delivery_paused", "delivery_timed_out"]) {
        const stopped = { ...value, stage };
        expect(creationTaskProgressHint(stopped, "取回")).toBeUndefined();
        expect(creationTaskView(stopped, 0, 0, false).percent).toBeNull();
        expect(creationTaskOutputDelivery(stopped, 1)).toBeUndefined();
        expect(generationTaskNeedsObservation(stopped)).toBe(false);
    }
});

test("delivery badges distinguish waiting downloads, transfer completion and materialization", () => {
    const output = { outputIndex: 0, mediaType: "image" as const, providerArtifactRef: "https://example.com/image.png" };
    const value = task({ status: "succeeded", resultState: "PENDING_MATERIALIZATION", outputs: [output] });
    expect(creationTaskOutputDelivery(value, 0)?.phase).toBe("downloading");
    expect(creationTaskView(value, 0, 0, false).title).toBe("正在取回作品");
    expect(creationTaskOutputDelivery({ ...value, outputs: [{ ...output, resourceId: "local-image" }] }, 0)?.phase).toBe("materializing");
    const progress = { outputIndex: 0, downloadedBytes: 20, totalBytes: 100, bytesPerSecond: 1, state: "downloading" as const };
    expect(creationTaskOutputDelivery({ ...value, delivery: { outputs: [progress] } }, 0)?.percent).toBe(20);
    for (const totalBytes of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(creationTaskOutputDelivery({ ...value, delivery: { outputs: [{ ...progress, totalBytes }] } }, 0)?.percent).toBeNull();
    }
    const complete = { ...value, delivery: { outputs: [{ ...progress, downloadedBytes: 100 }] } };
    expect(creationTaskOutputDelivery(complete, 0)).toEqual({ phase: "materializing", title: "正在存入素材库", percent: null, detail: "作品已生成，不会重新生成" });
    expect(creationTaskView(complete, 0, 0, false).title).toBe("正在存入素材库");
    expect(creationTaskOutputDelivery({ ...complete, resultState: "FAILED_PERMANENT" }, 0)).toBeUndefined();
    expect(creationTaskOutputDelivery({ ...value, outputs: [{ ...output, materializedAssetId: "saved" }], delivery: { outputs: [progress] } }, 0)).toBeUndefined();
});

test("disconnect preserves last receipt and scope changes cannot publish stale tasks", async () => {
    let reads = 0; const states: string[] = []; const seen: GenerationTask[] = [];
    const service = createGenerationTaskSubscriptionService({ intervalMs: 1, async queryTask() { if (++reads > 1) throw new Error("offline"); return task({ status: "succeeded", resultState: "MATERIALIZING" }); }, async waitTask() { return task(); } });
    const disconnect = service.subscribe(["t"], value => seen.push(value), value => states.push(value.state));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(seen).toHaveLength(1); expect(states.at(-1)).toBe("disconnected"); disconnect();
    const previous = captureUserScopeEpoch(); let resolveTask!: (value: GenerationTask) => void;
    const scoped = createGenerationTaskSubscriptionService({ queryTask: () => new Promise(resolve => { resolveTask = resolve; }), async waitTask() { return task(); } });
    const late: GenerationTask[] = []; const leave = scoped.subscribe(["t"], value => late.push(value));
    setActiveUserScope("test-other-account"); resolveTask(task({ status: "succeeded" }));
    await new Promise(resolve => setTimeout(resolve, 0)); leave(); setActiveUserScope(previous.scope);
    expect(late).toHaveLength(0);
});

test("total elapsed never restarts on generation phase changes and freezes at completion", () => {
    const createdAt = "2026-10-20T00:00:00Z", startedAt = "2026-10-20T00:00:30Z", end = Date.parse("2026-10-20T00:01:00Z");
    expect(creationTaskElapsed(task({ createdAt, startedAt }), end)).toBe(60000);
    expect(creationTaskElapsed(task({ createdAt, startedAt, status: "succeeded", completedAt: "2026-10-20T00:01:00Z" }), end + 100000)).toBe(60000);
    expect(creationTaskElapsed(task({ createdAt: "invalid" }), end)).toBeUndefined();
    expect(creationTaskCancellation(task({ status: "cancelled", providerCancelStatus: "requested" })).title).toBe("取消待确认");
    expect(creationTaskCancellation(task({ status: "cancelled", providerCancelStatus: "uncertain" })).title).toBe("取消待确认");
    expect(creationTaskView(task({ status: "queued" }), end, end, false).title).toBe("排队中");
    expect(creationTaskView(task({ status: "queued", providerRequestId: "up" }), end, end, false).title).toBe("排队中");
    const video = task({ createdAt, status: "running", stage: "generating" });
    expect(creationTaskView(video, Date.parse(createdAt) + 30_000, 0, true).detail).not.toContain("1–3 分钟");
    expect(creationTaskView(video, Date.parse(createdAt) + 120_000, 0, true).detail).toContain("1–3 分钟");
});

test("only explicit business rejection releases the confirmation guard", () => {
    expect(creationConfirmationRejected(new ApiError("invalid", { status: 422, code: 422, reason: "invalid_params" }))).toBe(true);
    for (const error of [new Error("network"), new ApiError("unknown", { status: 503, code: 503 }), new ApiError("proxy", { status: 403 })]) expect(creationConfirmationRejected(error)).toBe(false);
});
test("unknown submission preserves uncertainty despite an upstream HTTP failure", () => {
    const failed = task({ status: "failed", stage: "submission_unknown", error: "HTTP 502", model: "image-model-v2", providerRequestId: "provider-task-123", canQueryProviderResult: true, completedAt: "2026-10-20T00:01:00Z", failureDiagnostics: { source: "upstream_http", httpStatus: 502, summary: "https://private.example?token=secret", requestId: "request-123", capturedAt: "2026-10-20T00:00:59Z" } });
    const view = creationTaskFailure(failed);
    expect(view.uncertain).toBe(true); expect(view.title).toBe("生成结果待核对");
    expect(view.message).toContain("模型服务返回 HTTP 502"); expect(view.message).toContain("核对原任务"); expect(view.message).toContain("暂勿重新提交");
    expect(view.message).not.toContain("private.example"); expect(view.message).not.toContain("secret");
    expect(view.context.taskId).toBe(failed.id);
    expect(view.context.providerRequestId).toBe("provider-task-123");
    expect(view.context.model).toBe("image-model-v2");
    expect(view.context.completedAt).toBe("2026-10-20T00:01:00Z");
    const withoutProviderTask = creationTaskFailure({ ...failed, providerRequestId: undefined });
    expect(withoutProviderTask.message).toContain("未取得可查询的上游任务编号");
    expect(creationTaskFailure({ ...failed, providerRequestId: "provider-task" }).message).not.toContain("未取得");
    expect(creationTaskFailure({ ...failed, canQueryProviderResult: false }).message).toContain("协议不支持查询结果");
    expect(creationTaskFailure(task({ status: "failed", error: "HTTP 429" })).uncertain).toBe(false);
});
test("creation failures expose the classified reason and action without retrying blocked input", () => {
    const moderation = creationTaskFailure(task({ status: "failed", errorCode: "moderation_input", error: "提示词或参考素材未通过内容安全审核。" }));
    expect(moderation.title).toBe("提示词或参考素材未通过内容安全审核");
    expect(moderation.message).toBe("请调整提示词或参考素材后重新生成");
    expect(moderation.retryable).toBe(false);
    const quota = creationTaskFailure(task({ status: "failed", errorCode: "quota_user", error: "当前账号可用额度不足" }));
    expect(quota.title).toBe("当前账号可用额度不足");
    expect(quota.message).toContain("检查账号余额");
    expect(quota.retryable).toBe(false);
    expect(creationTaskFailure(task({ status: "failed", errorCode: "invalid_params", error: "模型不接受当前参数" })).retryable).toBe(false);
    expect(creationTaskFailure(task({ status: "failed", errorCode: "network", error: "网络连接失败" })).retryable).toBe(false);
});
test("activity identity deduplicates and late start does not undo completion", () => {
    const start = { phase: "tool" as const, toolName: "creation_draft_upsert", toolCallId: "a" };
    let items = updateCreationActivity([], start);
    items = updateCreationActivity(items, { ...start, phase: "tool_end", success: true });
    items = updateCreationActivity(items, start);
    expect(items).toHaveLength(1); expect(items[0].state).toBe("completed");
    const unknown = updateCreationActivity([], { ...start, phase: "tool_end" });
    expect(unknown[0].state).toBe("interrupted");
    const process = (tools: { id: string; tool: string; state: typeof items[0]["state"] }[], running = false) => renderToStaticMarkup(<AssistantProcess tools={tools.map(item => ({ id: item.id, toolName: item.tool, state: item.state }))} running={running} />);
    expect(process(unknown)).toContain(">处理已中断<");
    // 结束后仍在运行的工具说明回执没确认，不能继续转圈。
    const stale = process([{ ...items[0], state: "running" }]);
    expect(stale).toContain(">处理已中断<"); expect(stale).toContain('data-state="interrupted"'); expect(stale).not.toContain("assistant-process-spin");
});
test("media ratio uses submitted task and rejects malformed dimensions", () => {
    expect(creationMediaRatio("9:16")).toBe("9 / 16");
    expect(creationMediaRatio("1920x1080")).toBe("1920 / 1080");
    expect(creationMediaRatio("0:1")).toBe("1 / 1");
    expect(creationTaskRatio(task({ inputJson: JSON.stringify({ config: { size: "16:9" } }) }), "1:1")).toBe("16:9");
    expect(creationTaskRatio(task({ inputJson: "broken" }), "9:16")).toBe("9:16");
});

test("finished process collapses into one action summary, including restored history", () => {
    const restored = historyCreationActivities([{ tool: "document_read", toolCallId: "read", isError: false }]).map(item => ({ id: item.id, toolName: item.tool, state: item.state }));
    const running = renderToStaticMarkup(<AssistantProcess tools={[{ ...restored[0], state: "running" }]} running />);
    expect(running).toContain("正在读取参考文档"); expect(running).toContain('aria-expanded="true"');
    const done = renderToStaticMarkup(<AssistantProcess tools={restored} running={false} startedAt="2026-10-20T00:00:00Z" completedAt="2026-10-20T00:00:18Z" />);
    expect(done).toContain(">已完成<"); expect(done).toContain(">18 秒<"); expect(done).not.toContain("个文件"); expect(done).toContain('aria-expanded="false"');
    expect(done).not.toContain("思考");
    // 失败时标题直接写出哪一步失败，不再写笼统的“处理遇到问题 · 1 步失败”。
    const failedOne = renderToStaticMarkup(<AssistantProcess tools={[{ ...restored[0], state: "failed" }]} running={false} />);
    expect(failedOne).toContain(">未能读取参考文档<"); expect(failedOne).not.toContain("步失败"); expect(failedOne).not.toContain("查看详情");
    expect(renderToStaticMarkup(<AssistantProcess tools={[]} running={false} />)).toBe("");
    const emptyLive = renderToStaticMarkup(<AssistantProcess tools={[]} running />);
    expect(emptyLive).toContain("data-static"); expect(emptyLive).not.toContain("aria-expanded");
});

test("process summary separates failed and interrupted steps with distinct states", () => {
    const html = renderToStaticMarkup(<AssistantProcess tools={[
        { id: "failed", toolName: "canvas_nodes_create", state: "failed" },
        { id: "interrupted", toolName: "canvas_nodes_create", state: "interrupted" },
    ]} running={false} />);
    expect(html).toContain(">未能添加节点<"); expect(html).not.toContain("1 步中断");
    expect(html).toContain("添加节点时中断");
    expect(html).toContain('data-state="failed"');
    expect(html).toContain('data-state="interrupted"');
});

test("completed actions use a check icon and keep completion text off the right", () => {
    const html = renderToStaticMarkup(<AssistantProcess tools={[
        { id: "failed", toolName: "media_inspect", subject: "画面截图", state: "failed" },
        { id: "completed", toolName: "media_overview", subject: "素材", state: "completed" },
    ]} running />);
    expect(html).toContain("未能查看<span class=\"assistant-process-target\" title=\"画面截图\">画面截图</span></span><span class=\"assistant-process-state-label\" aria-hidden=\"true\">失败</span>");
    expect(html).toContain('data-state="completed"><span class="assistant-process-mark"');
    expect(html).not.toContain('assistant-process-state-label" aria-hidden="true">完成');
});

test("observed tool events take priority over unlinked plan steps", () => {
    const html = renderToStaticMarkup(<AssistantProcess plan={[
        { id: "failed", title: "读取素材", status: "completed" },
        { id: "current", title: "整理分镜", status: "in_progress" },
        { id: "next", title: "生成作品", status: "pending" },
    ]} tools={[{ id: "failure", toolName: "document_read", state: "failed" }]} running={false} />);
    expect(html).toContain(">未能读取参考文档<");
    expect(html).not.toContain("整理分镜");
    expect(html).not.toContain("1 步未开始");
});

test("one observed action timeline replaces unlinked plan steps", () => {
    const plan = [{ id: "a", title: "理解需求", status: "completed" as const }, { id: "b", title: "写分镜草稿", status: "in_progress" as const }];
    const parts = [{ type: "tool" as const, id: "t", toolCallId: "t", toolName: "document_read", subject: "《第一集剧本》", state: "running" as const }];
    const live = renderToStaticMarkup(<AssistantProcess parts={parts} plan={plan} running />);
    expect(live).toContain("正在读取文件<span class=\"assistant-process-target\" title=\"第一集剧本\">第一集剧本</span>"); expect(live).not.toContain("assistant-process-sub");
    expect(live).not.toContain("执行计划"); expect(live).not.toContain("操作记录");
    expect(live).not.toContain("理解需求"); expect(live).not.toContain("写分镜草稿");
    expect((live.match(/class="assistant-process-steps"/g) || []).length).toBe(1);
    const waiting = renderToStaticMarkup(<AssistantProcess parts={[]} plan={plan} running={false} waitingForAnswer />);
    expect(waiting).toContain("等待你的回答"); expect(waiting).not.toContain("已中断");
    expect(renderToStaticMarkup(<AssistantProcess parts={[]} plan={plan} running={false} />)).toContain(">处理已中断<");
});

test("process excludes internal thought content from the user-visible action timeline", () => {
    const parts = [
        { type: "tool" as const, id: "doc", toolCallId: "doc", toolName: "document_read", subject: "《场景稿》", state: "completed" as const },
        { type: "tool" as const, id: "media", toolCallId: "media", toolName: "media_inspect", subject: "参考图", state: "completed" as const },
        { type: "thinking" as const, id: "think-1", text: "先对照场景资料和构图。" },
        { type: "thinking" as const, id: "think-2", text: "再整理镜头节奏。" },
        { type: "tool" as const, id: "edit", toolCallId: "edit", toolName: "canvas_nodes_create", subject: "2 个节点", state: "running" as const },
    ];
    const html = renderToStaticMarkup(<AssistantProcess parts={parts} plan={[{ id: "step", title: "整理画面", status: "in_progress" }]} running />);
    expect(html).not.toContain("assistant-process-group-title");
    expect(html).not.toContain("参考资料");
    expect(html).not.toContain(">思考</span>");
    expect(html).not.toContain("assistant-process-thought");
    expect(html).not.toContain("先对照场景资料");
    expect(html).not.toContain("思考片段");
    expect(html).not.toContain("操作记录");
    expect((html.match(/class="assistant-process-steps"/g) || []).length).toBe(1);
});

test("plan tool rows stay hidden and same-kind completions merge into one line", () => {
    const parts = [
        { type: "tool" as const, id: "p", toolCallId: "p", toolName: "creation_plan", state: "completed" as const },
        { type: "tool" as const, id: "a", toolCallId: "a", toolName: "skill_load", subject: "《短剧分镜》", state: "completed" as const },
        { type: "tool" as const, id: "b", toolCallId: "b", toolName: "skill_load", subject: "《镜头语言》", state: "completed" as const },
        { type: "thinking" as const, id: "th", text: "private thought" },
    ];
    const html = renderToStaticMarkup(<AssistantProcess parts={parts} running={false} />);
    expect(html).toContain("读取技能<span class=\"assistant-process-target\" title=\"短剧分镜\">短剧分镜</span><span class=\"assistant-process-target\" title=\"镜头语言\">镜头语言</span>"); expect(html).not.toContain("个技能"); expect(html).not.toContain("安排了步骤");
    // 历史记录里没有实时看到过思考，不再解释思考为什么消失。
    expect(html).not.toContain("private thought"); expect(html).not.toContain("思考内容只在回复进行中显示");
    expect(renderToStaticMarkup(<AssistantProcess parts={parts} running />)).not.toContain("private thought");
    expect(assistantActivityLabel("canvas_nodes_create", "completed", "3 个节点")).toBe("添加 3 个节点");
    expect(assistantActivityLabel("unknown_tool", "running")).toBe("正在处理");
    expect(assistantActivityLabel("unknown_tool", "interrupted")).toBe("处理时中断");
});
test("percentage is absent for queued, unknown, connecting, non-finite and stalled state", () => {
    expect(creationTaskView(undefined, 100000, 0, false).percent).toBeNull();
    for (const patch of [{ status: "queued" as const, progress: 25 }, { progress: 25, stage: "正在连接上游" }, { progress: Number.NaN }, { progress: 100 }, { progress: -3 }]) expect(creationTaskView(task(patch), 1000, 1000, false).percent).toBeNull();
    expect(creationTaskView(task({ progress: 25 }), 2000, 1000, false).percent).toBe(25);
    expect(creationTaskView(task({ progress: 25 }), 61000, 1000, true).percent).toBeNull();
});
test("multiple output delivery percentages represent aggregate known bytes", () => {
    const outputs = [{ outputIndex: 0, downloadedBytes: 50, totalBytes: 100, bytesPerSecond: 1, state: "downloading" as const }, { outputIndex: 1, downloadedBytes: 0, totalBytes: 100, bytesPerSecond: 1, state: "downloading" as const }];
    expect(creationTaskView(task({ delivery: { outputs } }), 0, 0, false).percent).toBe(25);
    outputs[1].totalBytes = -1;
    expect(creationTaskView(task({ delivery: { outputs } }), 0, 0, false).percent).toBeNull();
});
test("stopped plan retains completed steps and does not claim pending work completed", () => {
    const html = renderToStaticMarkup(<AssistantProcess parts={[]} plan={[{ id: "a", title: "读取", status: "completed" }, { id: "b", title: "整理", status: "in_progress" }]} running={false} />);
    expect(html).toContain("已中断"); expect(html).toContain("完成"); expect(html).not.toContain("assistant-process-spin");
});

test('process progress only uses explicit plan totals and terminal state never invents success', () => {
    const tools = [{ id: 'read', toolName: 'document_read', state: 'completed' as const }, { id: 'edit', toolName: 'canvas_nodes_create', state: 'running' as const }];
    const running = renderToStaticMarkup(<AssistantProcess tools={tools} running />);
    expect(running).toContain('>正在添加节点<');
    expect(running).not.toContain('1/2'); expect(running).not.toContain('项操作');
    const planned = renderToStaticMarkup(<AssistantProcess tools={tools} plan={[{ id: 'a', title: '读取', status: 'completed' }, { id: 'b', title: '整理', status: 'in_progress' }, { id: 'c', title: '创建', status: 'pending' }]} running />);
    expect(planned).not.toContain('1/3 步'); expect(planned).not.toContain('整理');
    for (const outcome of ['failed', 'interrupted'] as const) {
        const terminal = renderToStaticMarkup(<AssistantProcess tools={[tools[0]]} running={false} outcome={outcome} />);
        expect(terminal).toContain(outcome === 'failed' ? '处理遇到问题' : '处理已中断');
        expect(terminal).not.toContain('处理完成');
    }
});

test('waiting without tool records still exposes the required action without an empty disclosure', () => {
    const html = renderToStaticMarkup(<AssistantProcess running={false} waitingForAnswer />);
    expect(html).toContain('等待你的回答');
    expect(html).toContain('请在下方回答问题，确认后继续。');
    expect(html).not.toContain('处理完成');
    expect(html).not.toContain('assistant-process-chevron');
});

test("canonical resources override upstream URLs and survive missing legacy results", () => {
    const outputs = [{ outputIndex: 0, mediaType: "image" as const, resourceId: "saved-image", materializedAssetId: "saved-asset", providerArtifactRef: "resource:saved-image" }];
    const expected = [{ outputIndex: 0, kind: "image", storageKey: "resource:saved-image", assetId: "saved-asset" }];
    for (const resultJson of [undefined, "broken", JSON.stringify({ images: [{ url: "https://expired.example/output.png" }] })]) expect(creationTaskMedia(task({ resultJson, outputs })).media).toEqual(expected);
    expect(creationTaskCancellation(task({ status: "succeeded", providerCancelStatus: "uncertain" })).message).toContain("生成结果已返回");
});

test("partial and malformed results preserve valid output indexes and asset identity", () => {
    const result = creationTaskMedia(task({ status: "failed", resultJson: JSON.stringify({ images: [null, { storageKey: "resource:second" }, { storageKey: "resource:third" }] }), outputs: [{ outputIndex: 1, mediaType: "image", providerArtifactRef: "resource:second", materializedAssetId: "second-asset" }, { outputIndex: 2, mediaType: "image", providerArtifactRef: "resource:other", materializedAssetId: "other-asset" }] }));
    expect(result.media.map(item => item.outputIndex)).toEqual([1, 2]);
    expect(result.media[0].assetId).toBe("second-asset");
    expect(result.media[1].assetId).toBeUndefined();
    for (const resultJson of ["broken", "null", "[]", '{"images":{}}', '{"video":42}']) expect(creationTaskMedia(task({ resultJson })).media).toEqual([]);
});

test("a host image pre-read is the only step for an image question; no skill step is invented", () => {
    const parts = [
        { type: "tool" as const, id: "host:0", toolCallId: "host:0", toolName: "host_image_read", subject: "《街景.png》", state: "completed" as const },
        { type: "text" as const, id: "t", text: "图片里是一条傍晚街道。" },
    ];
    const html = renderToStaticMarkup(<AssistantProcess parts={parts} running={false} startedAt="2026-10-20T00:00:00Z" completedAt="2026-10-20T00:00:05Z" />);
    expect(html).toContain("查看图片<span class=\"assistant-process-target\" title=\"街景.png\">街景.png</span>");
    expect(html).toContain(">5 秒<"); expect(html).not.toContain("个文件");
    expect(html).not.toContain("技能");
    expect(html).not.toContain("assistant-process-state-label");
});

test("live lifecycle activity fills in tools the content snapshot has not caught up with", () => {
    const turn = { turnId: "t1", contentParts: [{ type: "tool" as const, id: "a", toolCallId: "c1", toolName: "document_read", state: "running" as const }] } as unknown as AssistantTurn;
    const live = { turnId: "t1", items: [{ id: "c1", tool: "document_read", state: "completed" as const }, { id: "c2", tool: "skill_load", state: "running" as const }] };
    const merged = creationLiveParts(turn, live, true)!;
    expect(merged.map(part => part.type === "tool" ? [part.toolCallId, part.state] : null)).toEqual([["c1", "completed"], ["c2", "running"]]);
    expect(creationLiveParts(turn, live, false)).toBe(turn.contentParts);
});

test("tool notes show under the step and a user stop reads as stopped, not interrupted", () => {
    const parts = [
        { type: "tool" as const, id: "c", toolCallId: "c", toolName: "skill_catalog", note: "找到 3 个技能", state: "completed" as const },
        { type: "tool" as const, id: "w", toolCallId: "w", toolName: "canvas_nodes_create", state: "running" as const },
    ];
    const html = renderToStaticMarkup(<AssistantProcess parts={parts} running={false} outcome="stopped" />);
    expect(html).toContain("查找技能<span class=\"assistant-process-reason\">找到 3 个技能</span>");
    expect(html).toContain(">已停止<"); expect(html).not.toContain("步已停止");
    expect(html).not.toContain("处理已中断"); expect(html).not.toContain("1 步中断");
});

test("head label follows the phase: thinking before text, writing during text, never the old generic copy", () => {
    const read = { type: "tool" as const, id: "h", toolCallId: "host:0", toolName: "host_image_read", subject: "《a.png》", state: "completed" as const };
    const thinking = renderToStaticMarkup(<AssistantProcess parts={[read]} running />);
    expect(thinking).toContain(">正在思考<"); expect(thinking).toContain('aria-expanded="true"');
    const writing = renderToStaticMarkup(<AssistantProcess parts={[read, { type: "text" as const, id: "t", text: "图片里" }]} running />);
    expect(writing).toContain(">正在写回复<"); expect(writing).toContain('aria-expanded="false"');
    expect(thinking + writing).not.toContain("正在整理回复");
});

test("a generation still running is never reported as completed and the process stays collapsed", () => {
    const parts = [{ type: "tool" as const, id: "h", toolCallId: "host:0", toolName: "host_image_read", subject: "《参考.png》", state: "completed" as const }];
    const batch = { total: 4, completed: 1, failed: 0, cancelled: 0, active: true, startedAt: "2026-10-20T00:00:00Z" };
    const html = renderToStaticMarkup(<AssistantProcess parts={parts} generation={{ kind: "image", submitted: 4, batch }} running={false} startedAt="2026-10-20T00:00:00Z" />);
    expect(html).toContain(">正在生成图片 · 已完成 1/4<"); expect(html).not.toContain(">已完成<");
    expect(html).toContain('aria-expanded="false"'); expect(html).not.toContain("项操作");
    // 计时算到最后一张完成，而不是模型准备结束的时间。
    const done = renderToStaticMarkup(<AssistantProcess parts={parts} generation={{ kind: "image", submitted: 4, batch: { ...batch, completed: 4, active: false, endedAt: "2026-10-20T00:01:26Z" } }} running={false} startedAt="2026-10-20T00:00:00Z" completedAt="2026-10-20T00:00:06Z" />);
    expect(done).toContain(">已完成<"); expect(done).toContain(">1 分 26 秒<"); expect(done).not.toContain("个文件");
    // 部分失败：标题写整体结论，失败原因留在作品卡，这一步不标红。
    const partial = renderToStaticMarkup(<AssistantProcess parts={parts} generation={{ kind: "image", submitted: 4, batch: { ...batch, completed: 3, failed: 1, active: false, endedAt: "2026-10-20T00:01:08Z" } }} running={false} startedAt="2026-10-20T00:00:00Z" />);
    expect(partial).toContain(">生成结束<"); expect(partial).toContain("1 张失败 · 1 分 8 秒"); expect(partial).not.toContain('data-state="failed"');
    // 只有提交和生成两步时没有可展开的内容：只显示一行，不出箭头。
    const bare = renderToStaticMarkup(<AssistantProcess generation={{ kind: "video", submitted: 1, batch: { ...batch, total: 1, completed: 0 } }} running={false} startedAt="2026-10-20T00:00:00Z" />);
    expect(bare).toContain(">正在生成视频 · 已完成 0/1<"); expect(bare).toContain("data-static"); expect(bare).not.toContain("assistant-process-chevron");
});

test("host-only steps for skipped files and attached video read naturally with their notes", () => {
    const parts = [
        { type: "tool" as const, id: "s", toolCallId: "host:0", toolName: "host_document_skip", subject: "《c.txt》", note: "已达到本轮读取上限，需要时助手会再读取", state: "completed" as const },
        { type: "tool" as const, id: "v", toolCallId: "host:1", toolName: "host_video_attach", subject: "《x.mp4》", note: "需要时由助手查看", state: "completed" as const },
    ];
    const html = renderToStaticMarkup(<AssistantProcess parts={parts} running={false} />);
    expect(html).toContain("未展开文件<span class=\"assistant-process-target\" title=\"c.txt\">c.txt</span><span class=\"assistant-process-reason\">已达到本轮读取上限");
    expect(html).toContain("附带视频<span class=\"assistant-process-target\" title=\"x.mp4\">x.mp4</span><span class=\"assistant-process-reason\">需要时由助手查看");
});
