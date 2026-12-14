import type { GenerationTask, GenerationTaskDeliveryProgress } from "@/services/api/task-center";
import { explainGenerationTaskFailure, generationTaskRetryBlockReason, generationTaskCancellationPending } from "@/lib/generation-task-error";
import { canRetrieveProviderResult, generationProgressDisplay, generationTaskShowsProgress, generationTaskStageLabel, generationTaskStatusLabel } from "@/lib/generation-task-display";
import { generationDeliveryProgressView, generationTaskDeliveryOutputs, generationTaskFetchingResult, generationTaskPendingDelivery } from "@/lib/generation-delivery-progress";
import { generationStateFromTask } from "@/lib/generation-state-view";

export type CreationMediaDeliveryState = {
    phase: "downloading" | "materializing";
    title: string;
    detail: string;
    percent: number | null;
};

export function creationTaskOutputDelivery(task: GenerationTask | undefined, outputIndex: number): CreationMediaDeliveryState | undefined {
    if (!task || !generationTaskPendingDelivery(task)) return undefined;
    const output = task.outputs?.find(item => item.outputIndex === outputIndex);
    if (output?.removed || output?.materializedAssetId) return undefined;
    const progress = generationTaskDeliveryOutputs(task).find(item => item.outputIndex === outputIndex);
    if (progress) return creationDeliveryState(progress);
    if (task.resultState === "PENDING_MATERIALIZATION" || task.resultState === "MATERIALIZING") {
        if (!output?.resourceId && /^https?:\/\//i.test(output?.providerArtifactRef || "")) return { phase: "downloading", title: "正在取回作品", detail: "马上开始下载", percent: null };
        return creationMaterializingState();
    }
    return undefined;
}

function creationMaterializingState(): CreationMediaDeliveryState {
    return { phase: "materializing", title: "正在存入素材库", detail: "作品已生成，不会重新生成", percent: null };
}

function creationDeliveryState(progress: GenerationTaskDeliveryProgress): CreationMediaDeliveryState {
    const view = generationDeliveryProgressView({
        ...progress,
        downloadedBytes: Number.isFinite(progress.downloadedBytes) ? Math.max(0, progress.downloadedBytes) : 0,
        totalBytes: Number.isFinite(progress.totalBytes) && progress.totalBytes > 0 ? progress.totalBytes : -1,
        bytesPerSecond: Number.isFinite(progress.bytesPerSecond) ? Math.max(0, progress.bytesPerSecond) : 0,
    });
    const percent = view.percent !== null && Number.isFinite(view.percent) ? view.percent : null;
    if (progress.state === "downloading" && percent === 100) return creationMaterializingState();
    return { phase: "downloading", title: "正在取回作品", detail: progress.state === "retrying" ? `下载重试中 · ${view.detail}` : view.detail, percent };
}

export function creationTaskFailure(task: GenerationTask) {
    const { context, explanation: failure } = explainGenerationTaskFailure(task);
    const submissionUncertain = failure.uncertain && failure.category !== "download_failed";
    const status = task.failureDiagnostics?.httpStatus;
    const upstreamError = typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? `模型服务返回 HTTP ${status}。` : "";
    return {
        uncertain: submissionUncertain,
        retryable: !generationTaskRetryBlockReason(task, failure),
        context,
        explanation: failure,
        title: submissionUncertain && failure.category === "submission_uncertain" ? "生成结果待核对" : failure.reason,
        message: (submissionUncertain ? upstreamError : "") + (submissionUncertain
            ? canRetrieveProviderResult(task) ? "渠道还没返回最终结果，暂勿重新提交。页面会自动核对原任务，也可以点“重新获取结果”。" : task.providerRequestId ? "原任务协议不支持查询结果，请保留记录并联系渠道核对。" : "渠道没有确认是否收到这次请求，未取得可查询的上游任务编号。暂勿重新提交；请保留这条记录，到渠道后台核对任务记录或账单后再重新发送。"
            : failure.action),
    };
}

export function creationMediaRatio(value?: string) {
    const match = value?.match(/^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/);
    if (!match) return "1 / 1";
    const ratio = Number(match[1]) / Number(match[2]);
    return Number.isFinite(ratio) && ratio >= .2 && ratio <= 5 ? `${match[1]} / ${match[2]}` : "1 / 1";
}

export function creationTaskView(task: GenerationTask | undefined, now: number, changedAt: number, isVideo: boolean) {
    if (!task) return { title: "正在确认任务进度", percent: null, detail: "任务已提交，无需重复生成" };
    if (task.resultState === "READY") return { title: generationTaskStatusLabel(task), percent: null, detail: generationTaskStageLabel(task) };
    if (task.stage === "submission_unknown") return { title: generationTaskStatusLabel(task), percent: null, detail: generationTaskStageLabel(task) };
    if (task.stage === "delivery_paused" || task.stage === "delivery_timed_out") return { title: generationTaskStatusLabel(task), percent: null, detail: generationTaskStageLabel(task) };
    const outputs = generationTaskDeliveryOutputs(task);
    if (outputs.length === 1) return creationDeliveryState(outputs[0]);
    if (outputs.length > 1) {
        const known = outputs.every(output => output.totalBytes > 0 && Number.isFinite(output.totalBytes));
        const view = creationDeliveryState({ outputIndex: 0, state: outputs.some(output => output.state === "retrying") ? "retrying" : "downloading", downloadedBytes: outputs.reduce((total, output) => total + Math.max(0, output.downloadedBytes), 0), totalBytes: known ? outputs.reduce((total, output) => total + output.totalBytes, 0) : -1, bytesPerSecond: outputs.reduce((total, output) => total + Math.max(0, output.bytesPerSecond), 0) });
        return { ...view, detail: `${outputs.length} 项结果 · ${view.detail}` };
    }
    if (task.resultState === "PENDING_MATERIALIZATION" || task.resultState === "MATERIALIZING") return task.outputs?.map(output => creationTaskOutputDelivery(task, output.outputIndex)).find(state => state?.phase === "downloading") || { ...creationMaterializingState(), title: generationTaskStatusLabel(task) };
    if (task.resultState === "FAILED_RETRYABLE" || task.resultState === "FAILED_PERMANENT") return { title: generationTaskStatusLabel(task), percent: null, detail: generationTaskStageLabel(task) };
    if (generationTaskFetchingResult(task, false)) return { phase: "downloading" as const, title: "正在取回作品", percent: null, detail: "正在准备预览" };
    const progress = generationProgressDisplay({ status: task.status, progress: task.status === "running" && generationTaskShowsProgress(task) && typeof task.progress === "number" && Number.isFinite(task.progress) && task.progress > 0 && task.progress < 100 ? task.progress : null, progressChangedAt: changedAt, now, isVideo });
    const view = generationStateFromTask(task, { mediaKind: isVideo ? "video" : "image", now, progress: progress.percent, progressStalled: progress.bar === "indeterminate" });
    return { title: view?.title || "已完成", percent: view?.percent ?? null, detail: view?.description || "" };
}

export function creationTaskState(task: GenerationTask, now: number, changedAt: number, kind: "image" | "video", syncLost = false) {
    const progress = generationProgressDisplay({ status: task.status, progress: task.status === "running" && generationTaskShowsProgress(task) && typeof task.progress === "number" && Number.isFinite(task.progress) && task.progress > 0 && task.progress < 100 ? task.progress : null, progressChangedAt: changedAt, now, isVideo: kind === "video" });
    const outputs = generationTaskDeliveryOutputs(task);
    const totalKnown = outputs.length > 0 && outputs.every(output => Number.isFinite(output.totalBytes) && output.totalBytes > 0);
    const delivery = outputs.length ? creationDeliveryState({ outputIndex: 0, state: outputs.some(output => output.state === "retrying") ? "retrying" : "downloading", downloadedBytes: outputs.reduce((sum, output) => sum + Math.max(0, output.downloadedBytes), 0), totalBytes: totalKnown ? outputs.reduce((sum, output) => sum + output.totalBytes, 0) : -1, bytesPerSecond: outputs.reduce((sum, output) => sum + Math.max(0, output.bytesPerSecond), 0) }) : undefined;
    return generationStateFromTask(task, { mediaKind: kind, now, progress: progress.percent, progressStalled: progress.bar === "indeterminate", syncLost, delivery: delivery?.phase === "downloading" ? { title: delivery.title, detail: delivery.detail, percent: delivery.percent } : undefined });
}

export function creationTaskProgressHint(task: GenerationTask | undefined, title: string) {
    if (task?.resultState === "READY") return undefined;
    if (task && generationTaskPendingDelivery(task)) {
        const outputs = task.outputs || [];
        const saved = outputs.filter(output => output.materializedAssetId).length;
        const state = creationTaskView(task, 0, 0, false);
        return `${outputs.length > 1 && saved > 0 && saved < outputs.length ? `已保存 ${saved}/${outputs.length} 项作品，` : ""}${state.title}。`;
    }
    if (!task || task.status === "queued" || task.status === "running") return `已有作品返回，${title}。`;
    return undefined;
}

/** 本次耗时的起点：取请求时间与最近一次重试时间中较晚的一个，重试后从重试时重新计时；都没有时为 NaN。 */
export function creationElapsedStart(...values: (string | undefined)[]) {
    const times = values.map(value => Date.parse(value || "")).filter(Number.isFinite);
    return times.length ? Math.max(...times) : Number.NaN;
}

export function creationTaskElapsed(task: GenerationTask | undefined, now: number) {
    const start = creationElapsedStart(task?.createdAt, task?.retriedAt);
    if (!Number.isFinite(start)) return undefined;
    const terminal = task && task.status !== "queued" && task.status !== "running";
    const end = terminal ? Date.parse(task.completedAt || task.updatedAt) : now;
    return Number.isFinite(end) ? Math.max(0, end - start) : undefined;
}

export function creationTaskCancellation(task: GenerationTask) {
    if (generationTaskCancellationPending(task)) return { title: "取消待确认", message: task.status === "succeeded" ? "生成结果已返回，已有作品保留。费用以渠道账单为准。" : "渠道确认前仍可能返回作品，请先核对原任务。" };
    return { title: "已取消", message: "已有作品仍保留，提示词和参数都还在。" };
}

export function creationTaskRatio(task?: GenerationTask, fallback?: string) {
    if (task?.inputJson) {
        try {
            const input = JSON.parse(task.inputJson);
            const size = input?.config?.size;
            if (typeof size === "string" && /^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/.test(size)) return size;
        } catch { /* Display fallback only; do not repair persisted task payloads. */ }
    }
    return fallback;
}

export function creationTaskMedia(task?: GenerationTask) {
    const media: Array<{ outputIndex: number; kind: "image" | "video"; storageKey?: string; url?: string; assetId?: string }> = [];
    let text = "";
    const removed = new Set(task?.outputs?.filter(output => output.removed).map(output => output.outputIndex));
    for (const output of task?.outputs || []) {
        if (output.removed) continue;
        if (output.resourceId && (output.mediaType === "image" || output.mediaType === "video")) media.push({ outputIndex: output.outputIndex, kind: output.mediaType, storageKey: "resource:" + output.resourceId, assetId: output.materializedAssetId });
    }
    if (!task?.resultJson) return { media: media.sort((a, b) => a.outputIndex - b.outputIndex), text };
    try {
        const result: unknown = JSON.parse(task.resultJson);
        if (!result || typeof result !== "object" || Array.isArray(result)) return { media, text };
        const record = result as Record<string, unknown>;
        if (typeof record.text === "string") text = record.text;
        const kind = Array.isArray(record.images) ? "image" : "video";
        const values = Array.isArray(record.images) ? record.images : record.video ? [record.video] : [];
        values.forEach((value: unknown, outputIndex: number) => {
            // Canonical delivered resources remain usable when legacy JSON contains an expired upstream URL.
            if (removed.has(outputIndex) || media.some(item => item.outputIndex === outputIndex)) return;
            if (!value || typeof value !== "object" || Array.isArray(value)) return;
            const item = value as Record<string, unknown>;
            const storageKey = typeof item.storageKey === "string" && item.storageKey.trim() ? item.storageKey : undefined;
            const url = typeof item.url === "string" && item.url.trim() ? item.url : typeof item.dataUrl === "string" && item.dataUrl.trim() ? item.dataUrl : undefined;
            if (!storageKey && !url) return;
            const output = task.outputs?.find(entry => entry.outputIndex === outputIndex);
            // Explicit artifact mismatches cannot bind another output's asset.
            const assetId = output && (!output.providerArtifactRef || output.providerArtifactRef === storageKey || output.providerArtifactRef === url) ? output.materializedAssetId : undefined;
            media.push({ outputIndex, kind, storageKey, url, assetId });
        });
    } catch { /* Isolate malformed results to this task. */ }
    return { media: media.sort((a, b) => a.outputIndex - b.outputIndex), text };
}

// Removed slots are terminal. An in-flight read must never restore their media.
export function mergeCreationTask(current: GenerationTask | undefined, incoming: GenerationTask | undefined): GenerationTask | undefined {
    if (!incoming) return current;
    if (!current || current.id !== incoming.id) return incoming;
    const currentTime = Date.parse(current.updatedAt || ""), incomingTime = Date.parse(incoming.updatedAt || "");
    const base = Number.isFinite(currentTime) && Number.isFinite(incomingTime) && currentTime >= incomingTime ? current : incoming;
    const removed = new Map([...(current.outputs || []), ...(incoming.outputs || [])].filter(output => output.removed).map(output => [output.outputIndex, output]));
    if (!removed.size || [...removed.keys()].every(index => base.outputs?.some(output => output.outputIndex === index && output.removed))) return base;
    const outputs = (base.outputs || []).map(output => removed.get(output.outputIndex) || output);
    for (const [index, output] of removed) if (!outputs.some(item => item.outputIndex === index)) outputs.push(output);
    return { ...base, outputs: outputs.sort((left, right) => left.outputIndex - right.outputIndex) };
}
