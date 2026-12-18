import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { generationBatchState, generationFailureState, generationRunningState, generationStateFromTask } from "../src/lib/generation-state-view";
import { explainGenerationError } from "../src/lib/generation-error";
import { canvasBatchStateView, canvasNodeStateView } from "../src/lib/canvas/canvas-node-state-view";
import { canvasNodeDetailsSource, canvasNodeFailureActions } from "../src/lib/canvas/canvas-node-failure-actions";
import { generationTaskMetadata, resetGenerationTaskMetadata } from "../src/lib/canvas/canvas-project-generation";
import { buildCanvasTaskBoard } from "../src/lib/canvas/canvas-task-board";
import { failedImageBatchChildren } from "../src/lib/canvas/canvas-image-batch-retry";
import { resolveCanvasNodeStateAction } from "../src/lib/canvas/canvas-node-state-action";
import { canvasGenerationConfigIssueNode, clearCanvasGenerationConfigIssue } from "../src/lib/canvas/canvas-generation-config-issue";
import { createModelChannel, defaultConfig, generationConfigIssue } from "../src/stores/use-config-store";
import { CanvasNodeStateCard } from "../src/components/canvas/canvas-node-state-card";
import { canvasThemes } from "../src/lib/canvas-theme";
import { settingsPath } from "../src/constants/routes";
import { CreationTaskStatus } from "../src/pages/create/creation-media-failure";
import { creationTaskState } from "../src/pages/create/creation-media-state";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";
import type { GenerationTask } from "../src/services/api/task-center";

const task = (patch: Partial<GenerationTask> = {}): GenerationTask => ({ id: "original", type: "canvas_image", status: "failed", prompt: "test", attempts: 1, createdAt: "2026-11-06T00:00:00Z", updatedAt: "2026-11-06T00:01:00Z", ...patch });
const node = (value: GenerationTask, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData => ({ id: "node", type: CanvasNodeType.Image, title: "作品", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { ...generationTaskMetadata(value), status: value.status === "queued" || value.status === "running" ? "loading" : "error", errorDetails: value.error, ...metadata } });

for (const [code, kind, action] of [
    ["download_failed", "not_retrieved", "reload"], ["submission_uncertain", "uncertain", "verify"],
    ["timeout", "uncertain", "verify"], ["invalid_params", "invalid_input", "details"],
    ["moderation_reference", "moderation", "details"], ["input_too_large", "invalid_input", "details"],
    ["context_too_long", "invalid_input", "details"], ["auth", "channel", "details"],
    ["channel_address", "channel", "details"],
    ["quota_user", "channel", "details"], ["local_disk_full", "local", "details"],
    ["results_missing", "no_result", "reread"], ["request_not_sent", "failed", "retry"],
] as const) test(`${code}: task, canvas and creation share state and safe action`, () => {
    const value = task({ errorCode: code });
    const expected = generationStateFromTask(value, { mediaKind: "image" })!;
    expect(expected.kind).toBe(kind);
    expect(expected.action).toBe(action);
    expect(creationTaskState(value, Date.now(), Date.now(), "image")).toEqual(expected);
    expect(canvasNodeStateView(node(value))?.kind).toBe(kind);
    expect(canvasNodeStateView(node(value))?.action).toBe(action);
});

test("unknown submission overrides a misleading error code; download failure stays recovery", () => {
    const value = task({ stage: "submission_unknown", errorCode: "request_not_sent" });
    expect(canvasNodeStateView(node(value))?.kind).toBe("uncertain");
    expect(generationStateFromTask(value, { mediaKind: "image" })?.action).toBe("verify");
    expect(generationFailureState(explainGenerationError({ code: "download_failed" })).kind).toBe("not_retrieved");
    expect(canvasNodeFailureActions(node(value)).canRetry).toBe(false);
});

test("explicit unavailable model and recoverable provider results share the same state on both surfaces", () => {
    const rejected = task({ stage: "任务失败", errorCode: "model_missing" });
    const recoverable = task({ stage: "submission_unknown", errorCode: "submission_uncertain", providerRequestId: "original", canQueryProviderResult: true });
    for (const [value, action, kind] of [[rejected, "details", "channel"], [recoverable, "retrieve", "not_retrieved"]] as const) {
        expect(generationStateFromTask(value, { mediaKind: "image" })).toMatchObject({ action, kind });
        expect(creationTaskState(value, Date.now(), Date.now(), "image")).toMatchObject({ action, kind });
        expect(canvasNodeStateView(node(value))).toMatchObject({ action, kind });
    }
    expect(canvasNodeFailureActions(node(recoverable)).canRetry).toBe(false);
    expect(generationStateFromTask({ ...recoverable, canQueryProviderResult: false }, { mediaKind: "image" })?.action).toBe("verify");
});

test("queue has no generated percentage or inferred position", () => {
    const queued = task({ status: "queued", stage: "queued", progress: 35 });
    const view = generationStateFromTask(queued, { mediaKind: "image" })!;
    expect(view.title).toBe("排队中"); expect(view.percent).toBeNull(); expect(view.tone).toBe("neutral");
    expect(canvasNodeStateView(node(queued))?.badge).toBe("排队中");
    expect(generationStateFromTask(task({ status: "running", stage: "排队 · 进度 35%" }), { mediaKind: "image" })?.title).toBe("排队中");
});

test("accepted provider task is shown as generating even while the host lifecycle is stale", () => {
    const view = generationRunningState({ mediaKind: "image", hasTask: true, status: "running", stage: "后端接管任务", lifecycleState: "preparing", providerRequestId: "provider-task" });
    expect(view.kind).toBe("generating");
    expect(view.title).toBe("正在生成图片");
    expect(view.percent).toBeNull();
});

test("remote queue order and sampling time stay distinct on the canvas and creation page", () => {
    const now = Date.parse("2026-11-06T00:20:42Z");
    const pending = task({ id: "later", type: "canvas_video", status: "running", state: "queued", stage: "queued", progress: 0, execution: { phase: "queued", ahead: 3 } });
    const next = task({ ...pending, id: "next", execution: { phase: "queued", ahead: 1 } });
    const sampling = task({ ...pending, id: "sampling", stage: "upstream_processing", state: "upstream_processing", progress: 30,
        execution: { phase: "sampling", step: 6, steps: 20, startedAt: "2026-11-06T00:20:00Z" } });
    const board = buildCanvasTaskBoard({ projectId: "canvas", activeTasks: [pending, sampling, next], nodes: [] });
    expect(board.running.map(entry => [entry.task?.id, entry.queued, entry.progress])).toEqual([["sampling", false, 30], ["next", true, null], ["later", true, null]]);
    const videoNode = (value: GenerationTask) => ({ ...node(value), type: CanvasNodeType.Video });
    const waiting = canvasNodeStateView(videoNode(pending), { now })!;
    expect(waiting.kind).toBe("queued");
    expect(waiting.description).toBe("前面还有 3 条 · 已等 20 分 42 秒");
    expect(waiting.bar).toBe("none");
    const view = canvasNodeStateView(videoNode(sampling), { now })!;
    expect(view).toEqual(creationTaskState(sampling, now, now, "video"));
    expect(view.title).toBe("采样 6/20");
    expect(view.badge).toBe("采样 30%");
    expect(view.description).toBe("已执行 42 秒");
    expect(resetGenerationTaskMetadata(videoNode(sampling).metadata).taskExecution).toBeUndefined();
    for (const execution of [{ phase: "syncing" }, { phase: "running" }, { phase: "sampling", step: 20, steps: 20 }, { phase: "decoding" }, { phase: "combining" }] as const) {
        const stage = generationStateFromTask({ ...sampling, execution }, { mediaKind: "video", progress: 0, now })!;
        expect(stage.bar).toBe("indeterminate");
        expect(stage.percent).toBeNull();
        expect(stage.description).not.toContain("1–3");
    }
});

for (const cancel of ["requested", "uncertain", undefined] as const) test(`unconfirmed cancellation ${cancel} preserves original task`, () => {
    const value = task({ status: "cancelled", providerRequestId: "provider-original", providerCancelStatus: cancel });
    expect(generationStateFromTask(value, { mediaKind: "image" })?.kind).toBe("cancel_pending");
    expect(canvasNodeStateView(node(value))?.kind).toBe("cancel_pending");
    expect(canvasNodeFailureActions(node(value)).canRetry).toBe(false);
});

test("confirmed cancellation is gray; saved outputs win over stale cancel receipt", () => {
    expect(generationStateFromTask(task({ status: "cancelled", providerCancelStatus: "confirmed" }), { mediaKind: "image" })?.tone).toBe("neutral");
    expect(generationStateFromTask(task({ status: "succeeded", resultState: "READY", providerCancelStatus: "requested" }), { mediaKind: "image" })).toBeNull();
});

test("delivery recovery and lifecycle fields survive task sync and are cleared before a new request", () => {
    const value = task({ status: "succeeded", state: "retryable_failure", resultState: "FAILED_RETRYABLE", stage: "delivery_paused", outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "saved" }] });
    const output = node(value);
    expect(canvasNodeStateView(output)?.action).toBe("save");
    expect(canvasNodeFailureActions(output).canRetry).toBe(false);
    const reset = resetGenerationTaskMetadata(output.metadata);
    for (const field of ["taskState", "taskResultState", "taskProviderCancelStatus", "taskHasOutput", "taskId"]) expect(field in reset).toBe(false);
});

test("task board moves unknown and paused tasks into attention, preserving their tones", () => {
    const value = task({ status: "running", stage: "submission_unknown", errorCode: "request_not_sent" });
    const board = buildCanvasTaskBoard({ projectId: "project", nodes: [node(value)], activeTasks: [value] });
    expect(board.running).toHaveLength(0); expect(board.attention).toHaveLength(1);
    expect(board.attention[0].view.tone).toBe("warning"); expect(board.attention[0].canRetry).toBe(false);
    const detached = buildCanvasTaskBoard({ projectId: "project", nodes: [], activeTasks: [value] });
    expect(detached.running).toHaveLength(0);
    expect(detached.attention[0].task?.id).toBe(value.id);
    expect(detached.attention[0].view.kind).toBe("uncertain");
});

test("transport problems keep uncertain acceptance separate from a confirmed provider failure", () => {
    for (const code of ["network", "timeout", "malformed_response"]) {
        const value = task({ errorCode: code });
        expect(generationStateFromTask(value, { mediaKind: "image" })?.kind).toBe("uncertain");
        expect(generationStateFromTask({ ...value, providerRequestId: "original" }, { mediaKind: "image" })?.kind).toBe("sync_lost");
        expect(generationStateFromTask({ ...value, officialStatus: "failed" }, { mediaKind: "image" })?.group).toBe("failed");
        expect(canvasNodeFailureActions(node(value)).canRetry).toBe(false);
    }
});

test("batch counts unknown and retained results separately and never retries them", () => {
    const root = node(task(), { isBatchRoot: true, batchChildIds: ["failed", "unknown", "saved"] });
    const failed = { ...node(task({ errorCode: "throttled" })), id: "failed", metadata: { ...node(task({ errorCode: "throttled" })).metadata, batchRootId: root.id } };
    const unknown = { ...failed, id: "unknown", metadata: { ...failed.metadata, taskStage: "submission_unknown" } };
    const saved = { ...failed, id: "saved", metadata: { ...failed.metadata, taskHasOutput: true } };
    expect(failedImageBatchChildren(root, [root, failed, unknown, saved]).map(item => item.id)).toEqual(["failed"]);
    expect(canvasBatchStateView([failed, unknown, saved])?.group).toBe("attention");
    expect(generationBatchState([null, generationStateFromTask(task({ errorCode: "throttled" }), { mediaKind: "image" })]).view?.badge).toBe("部分失败 1/2");
    expect(generationBatchState([generationStateFromTask(task({ errorCode: "throttled" }), { mediaKind: "image" })]).view?.badge).toBe("全部失败");
});

test("creation exposes actions above the result and keeps diagnostics inside details", () => {
    const value = task({ errorCode: "submission_uncertain" });
    const html = renderToStaticMarkup(<CreationTaskStatus task={value} view={generationStateFromTask(value, { mediaKind: "image" })!} onRefresh={() => {}} onRetry={() => {}} />);
    expect(html).toMatch(new RegExp("<span>核 ?对</span>")); expect(html).toContain('data-tone="warning"');
    expect(html).not.toContain("重新生成"); expect(html).not.toContain("复制错误");
});

test("creation running status shows phase and elapsed time on one line", () => {
    const value = task({ status: "running", stage: "generating", startedAt: "2026-11-08T00:00:00Z" });
    const view = generationRunningState({ mediaKind: "image", hasTask: true, status: "running", stage: "generating", elapsedMs: 10_000 });
    const html = renderToStaticMarkup(<CreationTaskStatus task={value} view={view} elapsed="10 秒" onRefresh={() => {}} onRetry={() => {}} />);
    expect(html).toContain("正在生成图片");
    expect(html).toContain('aria-label="已用时长 10 秒"');
    expect(html).not.toContain("creation-task-status-description");
    expect(html.match(/class="creation-task-elapsed"/g)).toHaveLength(1);
    expect(html).not.toContain("生成中");
});

test("unconnected canvas recovery action is labeled details instead of misleading save", () => {
    const action = resolveCanvasNodeStateAction("save", { details: () => {} });
    expect(action?.action).toBe("details");
});

test("canvas and task panel can show saved failures without a task while pending receipts still use lookup", () => {
    const metadata = { status: "error" as const, generationFailure: { version: 1, category: "invalid_params", reason: "参考视频过长", action: "请裁剪参考视频" } };
    const failed = { ...node(task()), metadata };
    const card = renderToStaticMarkup(<CanvasNodeStateCard node={failed} view={canvasNodeStateView(failed)!} theme={canvasThemes.dark} handlers={{ onOpenTaskDetails() {} }} />);
    expect(card).toContain('aria-label="查看详情"');
    expect(buildCanvasTaskBoard({ projectId: "canvas", nodes: [failed], activeTasks: [] }).attention[0].canOpenDetails).toBe(true);
    const attempt = { ...metadata, taskClientOperationId: "attempt" };
    expect(canvasNodeDetailsSource({ ...failed, metadata: { ...attempt, generationSubmissionState: "rejected" } })).toEqual({ kind: "failure" });
    expect(canvasNodeDetailsSource({ ...failed, metadata: { ...attempt, generationSubmissionState: "unknown" } })).toEqual({ kind: "operation", operationId: "attempt" });
    expect(canvasNodeDetailsSource({ ...failed, metadata: { ...attempt, taskId: "original" } })).toEqual({ kind: "task", taskId: "original" });
});

test("missing channel key is a local node failure with explicit configuration action", () => {
    const channel = createModelChannel({ id: "vetra", models: ["gpt-image-2.6"] });
    const config = { ...defaultConfig, channels: [channel] };
    const issue = generationConfigIssue(config, "vetra::gpt-image-2.6")!;
    expect(issue).toEqual({ reason: "api_key_missing", channelId: "vetra" });
    expect(generationConfigIssue(config, "missing::gpt-image-2.6")?.reason).toBe("model_missing");
    expect(generationConfigIssue({ ...config, channels: [{ ...channel, apiKey: "configured" }] }, "vetra::gpt-image-2.6")).toBeUndefined();
    const original = { ...node(task()), metadata: { prompt: "Keep the layout", status: "idle" as const } };
    const failed = canvasGenerationConfigIssueNode(original, issue);
    expect(failed.metadata).toMatchObject({ status: "error", prompt: "Keep the layout", generationConfigIssue: issue });
    expect(canvasNodeStateView(failed)).toMatchObject({ title: "缺少 API Key", action: "check_channel", actionLabel: "前往配置" });
    const html = renderToStaticMarkup(<CanvasNodeStateCard node={failed} theme={canvasThemes.dark} view={canvasNodeStateView(failed)!} handlers={{}} />);
    expect(html).toContain("缺少 API Key");
    expect(html).toContain('aria-label="前往配置"');
    expect(settingsPath("channels", { continueCreation: true, channelId: issue.channelId })).toBe("/settings?section=channels&continue=1&channelId=vetra");
    expect(canvasNodeFailureActions(failed).canRetry).toBe(false);
    let opened = false;
    resolveCanvasNodeStateAction("check_channel", { checkChannel: () => { opened = true; } })?.run();
    expect(opened).toBe(true);
    expect(clearCanvasGenerationConfigIssue(failed).metadata).toMatchObject({ status: "idle", generationConfigIssue: undefined });
    const existing = { ...original, metadata: { ...original.metadata, status: "success" as const, content: "existing-image" } };
    expect(canvasGenerationConfigIssueNode(existing, issue).metadata).toMatchObject({ status: "success", content: "existing-image", generationConfigIssue: issue });
});
