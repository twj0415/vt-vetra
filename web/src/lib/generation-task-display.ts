import type { GenerationTask, GenerationTaskLifecycleState, TaskStatus } from "@/services/api/task-center";

export const statusLabel: Record<TaskStatus, string> = {
    queued: "排队中",
    running: "生成中",
    succeeded: "已完成",
    failed: "失败",
    cancelled: "已取消",
    text_replay: "文本生成中",
};

type GenerationTaskDisplayTarget = Pick<GenerationTask, "status"> & Partial<Pick<GenerationTask, "stage" | "resultState" | "state" | "providerRequestId" | "canQueryProviderResult" | "execution">>;

const lifecycleStateLabels: Record<GenerationTaskLifecycleState, string> = {
    preparing: "准备中",
    awaiting_confirmation: "提交结果待确认",
    submitting: "提交中",
    queued: "排队中",
    upstream_processing: "上游处理中",
    result_downloading: "结果下载中",
    materializing: "素材入库中",
    partial_completed: "部分完成",
    completed: "已完成",
    cancelled: "已取消",
    retryable_failure: "可重试失败",
    permanent_failure: "不可重试失败",
    status_unavailable: "状态暂时无法确认",
};

const lifecycleActivityLabels: Record<GenerationTaskLifecycleState, string> = {
    preparing: "正在整理并核对生成请求",
    awaiting_confirmation: "提交状态未知，为避免重复创建未自动重试",
    submitting: "正在提交到上游模型",
    queued: "正在排队等待处理",
    upstream_processing: "上游模型正在处理",
    result_downloading: "正在取回生成结果",
    materializing: "正在保存到素材库",
    partial_completed: "部分结果已完成，其余结果仍待处理",
    completed: "生成结果已完成",
    cancelled: "任务已取消",
    retryable_failure: "任务失败，可以重试或恢复保存",
    permanent_failure: "任务失败，当前不能重试",
    status_unavailable: "暂时无法读取任务状态，请稍后刷新",
};

const stageLabels: Record<string, string> = {
    preparing: "正在准备生成请求",
    validating: "正在核对生成参数",
    queued: "排队中",
    submission_unknown: "提交结果待确认",
    generating: "正在生成",
    fetching_result: "正在取回作品",
    "正在取回生成结果": "正在取回作品",
    materializing: "正在保存到素材库",
    "本地结果处理": "正在保存到素材库",
    delivery_paused: "作品保存已暂停，可继续保存",
    delivery_timed_out: "作品保存超时，可继续保存",
    cancelled: "任务已取消",
    failed: "生成失败",
    provider_failed: "渠道已确认生成失败",
};

export function generationTaskNeedsDeliveryRecovery(task: GenerationTaskDisplayTarget) {
    return task.status === "succeeded" && task.resultState !== "READY" && task.resultState !== "FAILED_PERMANENT" && (task.resultState === "FAILED_RETRYABLE" || task.stage === "delivery_paused" || task.stage === "delivery_timed_out");
}

export function isGenerationTaskSubmissionUncertain(task: GenerationTaskDisplayTarget) {
    return task.state === "awaiting_confirmation" || task.stage === "submission_unknown";
}

export function canRetrieveProviderResult(task: GenerationTaskDisplayTarget) {
    return task.status === "failed" && Boolean(task.providerRequestId) && task.canQueryProviderResult === true;
}

export function generationTaskStatusLabel(task: GenerationTaskDisplayTarget) {
    if (generationTaskNeedsDeliveryRecovery(task)) return "作品待保存";
    if (canRetrieveProviderResult(task)) return "结果待取回";
    if (task.state === "permanent_failure" && task.status === "succeeded") return "作品未能保存";
    if (task.state) return lifecycleStateLabels[task.state];
    if (isGenerationTaskSubmissionUncertain(task)) return "提交结果待确认";
    if (task.resultState === "READY") return "作品已保存";
    if (task.resultState === "PENDING_MATERIALIZATION" || task.resultState === "MATERIALIZING") return "作品保存中";
    if (generationTaskNeedsDeliveryRecovery(task)) return "作品待保存";
    if (task.resultState === "FAILED_PERMANENT") return "作品未能保存";
    return statusLabel[task.status];
}

export function generationExecutionLabel(execution: NonNullable<GenerationTask["execution"]>) {
    switch (execution.phase) {
        case "queued": return execution.ahead ? `前面还有 ${execution.ahead} 条` : "即将开始";
        case "sampling": return `采样 ${execution.step ?? 0}/${execution.steps}`;
        case "decoding": return "正在解码";
        case "combining": return "正在合成视频";
        case "syncing": return "正在同步远程状态";
        case "running": return "正在生成视频";
    }
}

export function generationTaskStageLabel(task: GenerationTaskDisplayTarget) {
    if (generationTaskNeedsDeliveryRecovery(task)) return "作品已生成，保存到素材库失败，可单独重试保存";
    if (canRetrieveProviderResult(task)) return "可以查询原任务并取回结果";
    if (task.stage === "provider_failed") return stageLabels.provider_failed;
    if (task.status === "running" && task.execution) return generationExecutionLabel(task.execution);
    if (task.state === "permanent_failure" && task.status === "succeeded") return "已有生成结果，但无法保存到素材库";
    if (task.state) return lifecycleActivityLabels[task.state];
    if (isGenerationTaskSubmissionUncertain(task)) return "为避免重复创建上游任务，未自动重试";
    if (task.resultState === "READY") return "生成结果已保存到素材库";
    if (task.resultState === "PENDING_MATERIALIZATION" || task.resultState === "MATERIALIZING") return "正在保存到素材库";
    if (generationTaskNeedsDeliveryRecovery(task)) return "作品已生成，保存到素材库失败，可单独重试保存";
    if (task.resultState === "FAILED_PERMANENT") return "已有生成结果，但无法保存到素材库";
    if (task.stage === "generating") return "生成中";
    if (task.stage === "queued") return "排队中";
    if (task.stage) return stageLabels[task.stage] || (/[\u3400-\u9fff]/.test(task.stage) ? task.stage : generationTaskStatusLabel(task));
    return generationTaskStatusLabel(task);
}

export function generationTaskShowsProgress(task: GenerationTaskDisplayTarget) {
    if (isGenerationTaskSubmissionUncertain(task)) return false;
    if (task.state === "queued" || task.stage === "queued" || task.status === "queued") return false;
    if (task.execution) return task.execution.phase === "sampling" && (task.execution.step ?? 0) < (task.execution.steps ?? 0);
    // 排队、后端接管和连接供应商都没有真实百分比。只有上游状态响应
    // 已经写回任务后才显示进度，避免所有图片/视频长期停在同一个假数值。
    if (task.resultState === "PENDING_MATERIALIZATION" || task.resultState === "MATERIALIZING" || generationTaskNeedsDeliveryRecovery(task) || task.resultState === "FAILED_PERMANENT") return false;
    if (["等待队列调度", "后端接管任务", "正在连接上游", "调用生成模型", "正在取回生成结果", "本地结果处理", "delivery_paused", "delivery_timed_out"].includes(task.stage || "")) return false;
    return true;
}

/** 上游百分比多久没动，就不再把它画成一根停住的进度条。 */
export const GENERATION_PROGRESS_STALL_MS = 60_000;

export const GENERATION_VIDEO_EXPECTATION = "视频通常要几分钟，可以先做别的。";

export type GenerationProgressRecord = { progress: number; changedAt: number };

/**
 * 记录上游百分比最后一次变化的时间（只在客户端记，不改任务数据）。
 * 百分比没变就原样返回旧记录，变了或第一次看到就以 now 作为变化时间。
 */
export function trackGenerationProgressChange(previous: GenerationProgressRecord | undefined, progress: number, now: number): GenerationProgressRecord {
    if (previous && previous.progress === progress) return previous;
    return { progress, changedAt: now };
}

export type GenerationProgressDisplay = {
    /** none：不画进度条；determinate：按真实百分比画；indeterminate：百分比久未变化，改为循环扫描。 */
    bar: "none" | "determinate" | "indeterminate";
    /** 只在 determinate 时给出，永远是上游返回的真实值。 */
    percent: number | null;
    /** 视频任务进行中给出的一句预期说明。 */
    expectation: string | null;
};

export function generationProgressDisplay(input: {
    status: GenerationTask["status"];
    progress: number | null;
    progressChangedAt?: number;
    now: number;
    isVideo: boolean;
}): GenerationProgressDisplay {
    const active = input.status === "queued" || input.status === "running";
    const expectation = active && input.isVideo ? GENERATION_VIDEO_EXPECTATION : null;
    if (input.progress === null) return { bar: "none", percent: null, expectation };
    const stalled = input.status === "running"
        && input.progressChangedAt !== undefined
        && input.now - input.progressChangedAt >= GENERATION_PROGRESS_STALL_MS;
    if (stalled) return { bar: "indeterminate", percent: null, expectation };
    return { bar: "determinate", percent: input.progress, expectation };
}

/** 已用时间的唯一写法，例如「42 秒」「3 分 12 秒」「1 小时 5 分」；助手过程区、创作回复和生成任务共用。 */
export function formatGenerationElapsed(elapsedMs: number) {
    const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export const operationOptions = [
    { label: "文生视频", value: "text_to_video" },
    { label: "图生视频", value: "image_to_video" },
    { label: "全模态参考", value: "reference_to_video" },
    { label: "视频续写", value: "extend" },
    { label: "视频局部修改", value: "inpaint" },
    { label: "元素替换", value: "replace_element" },
    { label: "镜头/运镜调整", value: "camera_motion" },
    { label: "风格迁移", value: "style_transfer" },
    { label: "参考音频生成视频", value: "audio_to_video" },
    { label: "结果版本对比", value: "compare_versions" },
];

export const operationLabelByValue = new Map(operationOptions.map((item) => [item.value, item.label]));

export const taskTypeLabel: Record<string, string> = {
    canvas_image: "画布生图",
    canvas_video: "画布视频",
    canvas_audio: "画布音频",
    canvas_text: "画布文本",
};

/** 创作页的图片、视频与画布共用 canvas_* 任务类型，只能按任务来源区分。 */
export function isCreationChatTask(task: Pick<GenerationTask, "clientContext">) {
    return task.clientContext?.source === "creation-chat";
}

const creationTaskTypeLabel: Record<string, string> = {
    canvas_image: "创作生图",
    canvas_video: "创作视频",
};

export function formatTaskKind(task: GenerationTask) {
    const typeLabel = (isCreationChatTask(task) ? creationTaskTypeLabel[task.type] : undefined) || taskTypeLabel[task.type];
    const operationLabel = task.operation ? operationLabelByValue.get(task.operation) : "";

    if (task.type === "canvas_video" && operationLabel) return `${typeLabel || "画布视频"} · ${operationLabel}`;
    if (typeLabel) return typeLabel;
    if (operationLabel) return operationLabel;
    if (task.type.startsWith("video_")) return "视频任务";
    return "生成任务";
}
