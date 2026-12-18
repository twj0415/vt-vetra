import { canvasNodeFailureActions } from "@/lib/canvas/canvas-node-failure-actions";
import { canvasGenerationConfigIssueTitle } from "./canvas-generation-config-issue";
import { generationTaskFetchingResult, type GenerationDeliveryProgressView } from "@/lib/generation-delivery-progress";
import { canRetrieveProviderResult, generationTaskShowsProgress, isGenerationTaskSubmissionUncertain } from "@/lib/generation-task-display";
import { generationBatchState, generationFailureState, generationProviderRecoveryState, generationRunningState, generationStateFromTask, generationStateView, type GenerationMediaKind, type GenerationStateView } from "@/lib/generation-state-view";
import type { GenerationTask } from "@/services/api/task-center";
import { generationTaskCancellationPending } from "@/lib/generation-task-error";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { decodeChannelModel } from "@/stores/use-config-store";

/**
 * 画布节点的生成状态。节点卡片、任务面板、节点大纲和批次子图都用它，
 * 和创作页共用 generation-state-view 的分类与文案。空闲或已完成返回 null。
 */
export function canvasNodeStateView(node: CanvasNodeData, options: { now?: number; delivery?: GenerationDeliveryProgressView | null; progressStalled?: boolean } = {}): GenerationStateView | null {
    const metadata = node.metadata;
    const mediaKind = canvasNodeMediaKind(node.type);
    if (metadata?.fileUpload === "uploading") {
        const percent = typeof metadata.fileUploadProgress === "number" ? metadata.fileUploadProgress : null;
        return generationStateView("uploading", { title: `正在上传${mediaNoun(mediaKind)}`, percent, bar: percent !== null ? "determinate" : "indeterminate" });
    }
    if (metadata?.fileUpload === "error") return generationStateView("upload_failed", { title: "上传失败", action: "reupload" });
    if (metadata?.generationConfigIssue) return generationStateView("channel", { title: canvasGenerationConfigIssueTitle(metadata.generationConfigIssue), action: "check_channel", actionLabel: "前往配置" });
    if (metadata?.status === "success" && metadata.taskStatus === "succeeded" && metadata.taskResultState === "READY") return null;
    if (metadata && generationTaskCancellationPending({ status: metadata.taskStatus || "running", providerRequestId: metadata.taskProviderRequestId, providerCancelStatus: metadata.taskProviderCancelStatus })) {
        if (!(metadata.taskStatus === "succeeded" && metadata.taskResultState === "READY")) return generationStateView("cancel_pending", { title: "取消待确认", action: "verify" });
    }
    if (metadata && canRetrieveProviderResult({ status: (metadata.taskStatus || "failed") as GenerationTask["status"], providerRequestId: metadata.taskProviderRequestId, canQueryProviderResult: metadata.taskCanQueryProviderResult })) {
        return generationProviderRecoveryState(canvasNodeFailureActions(node).explanation);
    }
    if (metadata?.generationSubmissionState === "unknown" || metadata?.taskState === "awaiting_confirmation") return generationStateView("uncertain", { title: "提交待确认", action: "verify" });
    if (metadata?.taskState === "status_unavailable") return generationStateView("sync_lost", { title: "状态暂不可用", action: "verify" });
    if (metadata?.taskStatus === "succeeded" && metadata.taskResultState && metadata.taskResultState !== "READY") {
        const view = generationStateFromTask({ id: metadata.taskId || node.id, type: metadata.taskType || `canvas_${mediaKind}`, status: "succeeded", stage: metadata.taskStage, resultState: metadata.taskResultState, prompt: "", attempts: 0, createdAt: metadata.taskCreatedAt || "", updatedAt: metadata.taskUpdatedAt || "" }, { mediaKind, delivery: options.delivery });
        if (view) return view;
    }
    if (metadata?.status === "loading") {
        const taskId = metadata.taskId;
        if (!taskId && metadata.processingLabel) return generationStateView("processing", { title: metadata.processingLabel, bar: "indeterminate" });
        const hasTask = Boolean(taskId);
        const displayTask = { status: (metadata.taskStatus || "running") as GenerationTask["status"], stage: metadata.taskStage, state: metadata.taskState, execution: metadata.taskExecution };
        if (taskId && isGenerationTaskSubmissionUncertain(displayTask)) return generationStateView("uncertain", { title: "提交待确认", action: "verify" });
        const progress = taskId && generationTaskShowsProgress(displayTask) && typeof metadata.taskProgress === "number" ? metadata.taskProgress : null;
        const startedAt = Date.parse(metadata.taskStartedAt || metadata.taskCreatedAt || "");
        const now = options.now ?? Date.now();
        return generationRunningState({
            mediaKind,
            hasTask,
            status: displayTask.status,
            stage: metadata.taskStage,
            lifecycleState: metadata.taskState,
            execution: metadata.taskExecution,
            now,
            providerRequestId: metadata.taskProviderRequestId,
            progress,
            progressStalled: options.progressStalled,
            delivery: options.delivery,
            fetchingResult: !options.delivery && generationTaskFetchingResult(displayTask, false),
            elapsedMs: Number.isFinite(startedAt) ? Math.max(0, now - startedAt) : undefined,
        });
    }
    if (metadata?.status !== "error") return null;

    const actions = canvasNodeFailureActions(node);
    if (metadata.taskStatus === "cancelled") return generationStateView("cancelled", { title: "已取消", action: actions.canRetry ? "retry" : null, explanation: actions.explanation });
    const batch = metadata.isBatchRoot && metadata.batchChildIds?.length ? { total: metadata.batchChildIds.length, failed: Math.max(1, metadata.batchFailedCount || 0) } : undefined;
    let view = generationFailureState(actions.explanation, { mediaKind, retryBlocked: !actions.canRetry, batch, confirmedFailure: metadata.taskStage === "provider_failed" || metadata.taskOfficialStatus === "failed", providerRequestId: metadata.taskProviderRequestId });
    if (metadata.taskHasOutput && !metadata.resourceReloadAvailable && view.group === "failed") return generationStateView("not_retrieved", { title: "作品未全部取回", action: "verify", explanation: actions.explanation });
    // 结果已经保留在本地或渠道时，下一步一定是继续取回，不是重新生成。
    if (actions.canReloadResource && view.kind !== "not_retrieved" && view.group !== "attention") {
        view = generationStateView("not_retrieved", { title: `${mediaNoun(mediaKind)}未取回`, action: "reload", explanation: actions.explanation });
    }
    if (view.kind === "channel" && actions.explanation.category === "auth" && decodeChannelModel(metadata.model || "")) {
        view = { ...view, action: "check_channel", actionLabel: "前往配置" };
    }
    if (batch && view.group === "failed" && view.kind !== "partial" && batch.failed < batch.total) {
        view = generationStateView("partial", { title: batch.total > 1 ? `${batch.total} 张里有 ${batch.failed} 张没生成` : "部分结果没生成", badge: batch.total > 1 ? `部分失败 ${batch.failed}/${batch.total}` : undefined, action: actions.canRetry ? "retry_failed" : "details", explanation: actions.explanation });
    }
    // 生成历史和批次重试沿用各自的操作文案。
    if (view.action === "retry" && actions.retryLabel !== "重新生成") view = { ...view, actionLabel: actions.retryLabel };
    return view;
}

export function canvasNodeMediaKind(type: string): GenerationMediaKind {
    if (type === CanvasNodeType.Video) return "video";
    if (type === CanvasNodeType.Audio) return "audio";
    if (type === CanvasNodeType.Image || type === CanvasNodeType.Panorama) return "image";
    return "text";
}

export function canvasBatchStateView(children: Array<CanvasNodeData | undefined>) {
    return generationBatchState(children.map(child => {
        if (!child) return undefined;
        const view = canvasNodeStateView(child);
        return view || (child.metadata?.status === "success" && Boolean(child.metadata.content || child.metadata.storageKey) ? null : undefined);
    })).view;
}

function mediaNoun(kind: GenerationMediaKind) {
    return kind === "video" ? "视频" : kind === "audio" ? "音频" : kind === "text" ? "文本" : "图片";
}
