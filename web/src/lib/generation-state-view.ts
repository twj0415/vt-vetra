import type { GenerationFailureExplanation } from "@/lib/generation-error";
import { generationTaskPendingDelivery, GENERATION_RESULT_FETCH_STAGE, type GenerationDeliveryProgressView } from "@/lib/generation-delivery-progress";
import { canRetrieveProviderResult, formatGenerationElapsed, generationExecutionLabel, generationTaskStageLabel, isGenerationTaskSubmissionUncertain } from "@/lib/generation-task-display";
import { explainGenerationTaskFailure, generationTaskRetryBlockReason, generationTaskCancellationPending } from "@/lib/generation-task-error";
import type { GenerationTask } from "@/services/api/task-center";

/**
 * 生成状态的唯一说法。画布节点、画布任务面板、节点大纲和创作页都从这里取
 * 胶囊、标题、一句说明和下一步，各页面只负责排版。
 *
 * 四个大类：进行中（不用管）、需要处理（不是失败，结果可能已有或任务可能还在跑，
 * 不把重新生成当主操作）、失败（给修复入口）、已取消。
 */
export type GenerationStateGroup = "running" | "attention" | "failed" | "cancelled";
export type GenerationStateTone = "neutral" | "active" | "warning" | "danger";
export type GenerationMediaKind = "image" | "video" | "audio" | "text";

export type GenerationStateKind =
    | "submitting" | "queued" | "preparing" | "generating" | "saving" | "processing" | "uploading"
    | "uncertain" | "not_retrieved" | "target_unavailable" | "not_saved" | "sync_lost" | "cancel_pending"
    | "moderation" | "invalid_input" | "channel" | "failed" | "no_result" | "partial" | "local" | "upload_failed"
    | "cancelled";

export type GenerationStateAction =
    | "verify" | "retrieve" | "reload" | "history" | "save" | "reconnect"
    | "edit_prompt" | "edit_references" | "edit_input" | "edit_settings" | "check_channel" | "retry" | "retry_failed" | "reread" | "reupload" | "details";

export type GenerationStateView = {
    kind: GenerationStateKind;
    group: GenerationStateGroup;
    tone: GenerationStateTone;
    /** 左上胶囊，只写状态，可带百分比。 */
    badge: string;
    /** 发生了什么，不超过 12 个字。 */
    title: string;
    /** 一句原因或后果；没有可说的就是空串。 */
    description: string;
    /** 只在进度可信时给出。 */
    percent: number | null;
    /** 进行中的底边进度：按百分比、扫光或不画。 */
    bar: "none" | "determinate" | "indeterminate";
    /** 唯一的主操作；进行中为 null。 */
    action: GenerationStateAction | null;
    /** 按当前上下文覆盖主操作文案，例如「生成历史」。 */
    actionLabel?: string;
    explanation?: GenerationFailureExplanation;
};

export function generationStateActionLabel(view: Pick<GenerationStateView, "action" | "actionLabel">) {
    return view.actionLabel || (view.action ? GENERATION_STATE_ACTION_LABELS[view.action] : "");
}

/** 卡片按钮统一两个字；读屏和悬停用 GENERATION_STATE_ACTION_NAMES 的完整说法。 */
export const GENERATION_STATE_ACTION_LABELS: Record<GenerationStateAction, string> = {
    verify: "核对",
    retrieve: "取回",
    reload: "取回",
    history: "取回",
    save: "保存",
    reconnect: "刷新",
    edit_prompt: "修改",
    edit_references: "修改",
    edit_input: "修改",
    edit_settings: "修改",
    check_channel: "详情",
    retry: "重试",
    retry_failed: "重试",
    reread: "刷新",
    reupload: "上传",
    details: "详情",
};

export const GENERATION_STATE_ACTION_NAMES: Record<GenerationStateAction, string> = {
    verify: "核对原任务",
    retrieve: "重新获取结果",
    reload: "继续取回结果",
    history: "从生成历史取回",
    save: "继续保存到素材库",
    reconnect: "重新连接任务状态",
    edit_prompt: "修改提示词",
    edit_references: "修改参考素材",
    edit_input: "修改输入",
    edit_settings: "修改设置",
    check_channel: "查看详情并检查渠道",
    retry: "重新生成",
    retry_failed: "重新生成失败项",
    reread: "重新读取结果",
    reupload: "重新上传",
    details: "查看详情",
};

export function generationStateActionName(view: Pick<GenerationStateView, "action" | "actionLabel">) {
    return view.actionLabel || (view.action ? GENERATION_STATE_ACTION_NAMES[view.action] : "");
}

const KIND_META: Record<GenerationStateKind, { group: GenerationStateGroup; tone: GenerationStateTone; badge: string }> = {
    submitting: { group: "running", tone: "neutral", badge: "正在提交" },
    queued: { group: "running", tone: "neutral", badge: "排队中" },
    preparing: { group: "running", tone: "neutral", badge: "准备中" },
    generating: { group: "running", tone: "active", badge: "生成中" },
    saving: { group: "running", tone: "active", badge: "保存中" },
    processing: { group: "running", tone: "active", badge: "处理中" },
    uploading: { group: "running", tone: "active", badge: "上传中" },
    uncertain: { group: "attention", tone: "warning", badge: "待确认" },
    not_retrieved: { group: "attention", tone: "warning", badge: "未取回" },
    target_unavailable: { group: "attention", tone: "warning", badge: "未取回" },
    not_saved: { group: "attention", tone: "warning", badge: "未入库" },
    sync_lost: { group: "attention", tone: "warning", badge: "同步中断" },
    cancel_pending: { group: "attention", tone: "warning", badge: "取消待确认" },
    moderation: { group: "failed", tone: "danger", badge: "失败" },
    invalid_input: { group: "failed", tone: "danger", badge: "失败" },
    channel: { group: "failed", tone: "danger", badge: "失败" },
    failed: { group: "failed", tone: "danger", badge: "失败" },
    no_result: { group: "failed", tone: "danger", badge: "失败" },
    partial: { group: "failed", tone: "danger", badge: "部分失败" },
    local: { group: "failed", tone: "danger", badge: "失败" },
    upload_failed: { group: "failed", tone: "danger", badge: "上传失败" },
    cancelled: { group: "cancelled", tone: "neutral", badge: "已取消" },
};

const MEDIA_NOUN: Record<GenerationMediaKind, string> = { image: "图片", video: "视频", audio: "音频", text: "文本" };
const SLOW_VIDEO_MS = 90_000;
const SLOW_VIDEO_HINT = "视频通常要 1–3 分钟";
/** 上游给出的排队位置，例如「候车 · 前面 3 条」。 */
const UPSTREAM_QUEUE_STAGE = /候车|排队|前面\s*\d+\s*[个条位]/;
const PREPARING_STAGES = new Set(["preparing", "validating", "submitting", "后端接管任务", "正在准备参考素材", "正在准备生成任务", "正在创建任务", "正在连接上游"]);

export function generationStateView(kind: GenerationStateKind, input: Partial<Omit<GenerationStateView, "kind" | "group" | "tone">> & { title: string }): GenerationStateView {
    const meta = KIND_META[kind];
    const percent = typeof input.percent === "number" && Number.isFinite(input.percent) ? Math.max(0, Math.min(100, Math.round(input.percent))) : null;
    return {
        kind,
        group: meta.group,
        tone: meta.tone,
        badge: input.badge || (percent !== null && meta.group === "running" ? `${meta.badge} ${percent}%` : meta.badge),
        title: input.title,
        description: input.description || "",
        percent,
        bar: input.bar || (meta.group !== "running" ? "none" : percent !== null ? "determinate" : "none"),
        action: input.action ?? null,
        actionLabel: input.actionLabel,
        explanation: input.explanation,
    };
}

export function generationProviderRecoveryState(explanation?: GenerationFailureExplanation): GenerationStateView {
    return generationStateView("not_retrieved", { title: "结果待取回", action: "retrieve", explanation });
}

/** 失败原因归类。结果不确定时保留原任务；blockManualRetry 时不给重新生成。 */
export function generationFailureState(explanation: GenerationFailureExplanation, options: { mediaKind?: GenerationMediaKind; retryBlocked?: boolean; batch?: { failed: number; total: number }; confirmedFailure?: boolean; providerRequestId?: string } = {}): GenerationStateView {
    const noun = MEDIA_NOUN[options.mediaKind || "image"];
    const blocked = Boolean(options.retryBlocked || explanation.blockManualRetry);
    const retryOr = (action: GenerationStateAction): GenerationStateAction => (blocked ? "details" : action);
    // 卡片只放字典里的短原因；完整原因、上游原话和下一步都在详情里。
    const title = explanation.short;
    const category = explanation.category;
    if (["network", "timeout", "malformed_response"].includes(category) && !options.confirmedFailure) return generationStateView(options.providerRequestId ? "sync_lost" : "uncertain", { title: options.providerRequestId ? "状态暂不可用" : "提交待确认", action: "verify", explanation });
    if (category === "cancelled") return generationStateView("cancelled", { title, action: retryOr("retry"), explanation });
    // 下载失败表示原结果待取回，并不是生成请求是否受理未知。
    if (explanation.uncertain && category !== "download_failed") return generationStateView("uncertain", { title: "提交待确认", action: "verify", explanation });
    switch (category) {
        case "download_failed":
        case "canvas_conflict":
        case "result_apply_failed":
            return generationStateView("not_retrieved", { title: `${noun}未取回`, action: "reload", explanation });
        case "result_target_unavailable":
            return generationStateView("target_unavailable", { title, action: "history", explanation });
        case "delivery_failed":
            return generationStateView("not_retrieved", { title, action: "details", explanation });
        case "moderation_input":
        case "moderation_reference":
        case "moderation_output":
            return generationStateView("moderation", { title, action: "details", explanation });
        case "invalid_params":
        case "input_inaccessible":
        case "input_too_large":
        case "context_too_long":
            return generationStateView("invalid_input", { title, action: "details", explanation });
        case "auth":
        case "channel_address":
        case "permission":
        case "model_missing":
        case "quota_user":
        case "quota_upstream":
        case "quota_unknown":
        case "quota_limit":
            return generationStateView("channel", { title, action: "details", explanation });
        case "local_storage":
        case "local_disk_full":
        case "local_credential":
            return generationStateView("local", { title, action: "details", explanation });
        case "results_missing":
            return generationStateView("no_result", { title, action: "reread", explanation });
        case "partial_success": {
            const batch = options.batch;
            const counted = batch && batch.total > 1 ? `${batch.failed}/${batch.total} 张失败` : title;
            return generationStateView("partial", { title: counted, badge: batch && batch.total > 1 ? `部分失败 ${batch.failed}/${batch.total}` : undefined, action: retryOr("retry_failed"), explanation });
        }
        default:
            return generationStateView("failed", { title, action: retryOr("retry"), explanation });
    }
}

export type GenerationRunningInput = {
    mediaKind: GenerationMediaKind;
    /** 还没拿到任务编号时一律是「正在提交」。 */
    hasTask: boolean;
    status?: GenerationTask["status"];
    stage?: string;
    lifecycleState?: GenerationTask["state"];
    execution?: GenerationTask["execution"];
    now?: number;
    providerRequestId?: string;
    /** 已校验可信的百分比。 */
    progress?: number | null;
    /** 百分比长时间不动时改为扫光。 */
    progressStalled?: boolean;
    delivery?: GenerationDeliveryProgressView | null;
    fetchingResult?: boolean;
    materializing?: boolean;
    elapsedMs?: number;
};

/** 进行中的标题和说明。只在能给用户新信息时写说明，其余只写已用时间。 */
export function generationRunningState(input: GenerationRunningInput): GenerationStateView {
    const noun = MEDIA_NOUN[input.mediaKind];
    const elapsed = typeof input.elapsedMs === "number" && Number.isFinite(input.elapsedMs) ? formatGenerationElapsed(input.elapsedMs) : "";
    const used = elapsed ? `已用 ${elapsed}` : "";
    if (input.delivery) {
        return generationStateView("saving", {
            title: input.delivery.title === "下载中断，正在重试" ? input.delivery.title : "正在取回作品",
            description: input.delivery.detail || "不会重新生成",
            percent: input.delivery.percent,
            bar: input.delivery.percent !== null ? "determinate" : "indeterminate",
        });
    }
    if (input.materializing) return generationStateView("saving", { title: "正在存入素材库", description: "作品已生成，不会重新生成", bar: "indeterminate" });
    if (input.fetchingResult) return generationStateView("saving", { title: "正在取回作品", description: "作品已生成，不会重新生成", bar: "indeterminate" });
    if (!input.hasTask) return generationStateView("submitting", { title: "正在提交", description: used });
    const stage = input.stage?.trim() || "";
    const execution = input.execution;
    if (execution?.phase === "queued" || input.status === "queued" || stage === "queued" || stage === "等待队列调度" || input.lifecycleState === "queued" || UPSTREAM_QUEUE_STAGE.test(stage)) {
        const waited = elapsed ? `已等 ${elapsed}` : "";
        const hint = execution?.phase === "queued" ? generationExecutionLabel(execution) : input.providerRequestId ? "轮到后自动开始" : "等待提交给模型";
        return generationStateView("queued", { title: "排队中", description: [hint, waited].filter(Boolean).join(" · ") });
    }
    if (execution) {
        const title = generationExecutionLabel(execution);
        if (execution.phase === "syncing") return generationStateView("processing", { title, bar: "indeterminate" });
        const startedAt = Date.parse(execution.startedAt || "");
        const duration = Number.isFinite(startedAt) ? Math.max(0, (input.now ?? Date.now()) - startedAt) : null;
        const description = duration === null ? "" : `已执行 ${formatGenerationElapsed(duration)}`;
        const step = execution.step ?? 0;
        const steps = execution.steps ?? 0;
        const percent = execution.phase === "sampling" && !input.progressStalled && step < steps ? Math.floor(step * 100 / steps) : null;
        return generationStateView("generating", {
            title, description, percent,
            badge: percent !== null ? `采样 ${percent}%` : undefined,
            bar: percent === null ? "indeterminate" : "determinate",
        });
    }
    // Once the provider has accepted a request, stale host lifecycle fields must
    // not keep the visible task in "preparing" until the next provider poll.
    if (!input.providerRequestId && (PREPARING_STAGES.has(stage) || input.lifecycleState === "preparing" || input.lifecycleState === "submitting")) {
        const label = generationTaskStageLabel({ status: input.status || "running", stage, state: input.lifecycleState });
        return generationStateView("preparing", { title: label && label !== "生成中" ? label : "正在准备", description: used });
    }
    const slow = input.mediaKind === "video" && (input.elapsedMs || 0) > SLOW_VIDEO_MS;
    const percent = input.progressStalled ? null : input.progress ?? null;
    return generationStateView("generating", {
        title: `正在生成${noun}`,
        description: [used, slow ? SLOW_VIDEO_HINT : ""].filter(Boolean).join(" · "),
        percent,
        bar: percent !== null ? "determinate" : "indeterminate",
    });
}

/**
 * 任务对象的状态（创作页、任务面板）。任务成功且已经保存好时返回 null，不显示状态。
 */
export function generationStateFromTask(task: GenerationTask, options: { mediaKind: GenerationMediaKind; now?: number; delivery?: GenerationDeliveryProgressView | null; progress?: number | null; progressStalled?: boolean; syncLost?: boolean }): GenerationStateView | null {
    const now = options.now ?? Date.now();
    if (task.status === "succeeded" && task.resultState === "READY") return null;
    if (options.syncLost) return generationStateView("sync_lost", { title: "状态同步中断", action: "reconnect" });
    if (task.state === "status_unavailable") return generationStateView("sync_lost", { title: "状态暂不可用", action: "verify" });
    if (generationTaskCancellationPending(task)) {
        return generationStateView("cancel_pending", { title: "取消待确认", action: "verify" });
    }
    if (task.status === "cancelled") return generationStateView("cancelled", { title: "已取消", action: generationTaskRetryBlockReason(task) ? null : "retry" });
    if (task.status === "failed") {
        const { explanation } = explainGenerationTaskFailure(task);
        if (canRetrieveProviderResult(task)) return generationProviderRecoveryState(explanation);
        if (task.outputs?.some(output => !output.removed && (output.providerArtifactRef || output.resourceId || output.materializedAssetId))) {
            return generationStateView("not_retrieved", { title: "作品未全部取回", action: "verify", explanation });
        }
        return generationFailureState(explanation, { mediaKind: options.mediaKind, retryBlocked: Boolean(generationTaskRetryBlockReason(task, explanation)), confirmedFailure: task.stage === "provider_failed" || task.officialStatus === "failed", providerRequestId: task.providerRequestId });
    }
    if (isGenerationTaskSubmissionUncertain(task)) return generationStateView("uncertain", { title: "提交待确认", action: "verify" });
    if (task.status === "succeeded") {
        if (task.stage === "delivery_paused" || task.stage === "delivery_timed_out" || task.resultState === "FAILED_RETRYABLE") {
            return generationStateView("not_saved", { title: "作品未入库", action: "save" });
        }
        if (task.resultState === "FAILED_PERMANENT") return generationStateView("local", { title: "作品无法入库", action: "details" });
        const delivering = generationTaskPendingDelivery(task);
        if (!delivering && !options.delivery) return null;
        return generationRunningState({ mediaKind: options.mediaKind, hasTask: true, status: task.status, delivery: options.delivery, materializing: task.resultState === "PENDING_MATERIALIZATION" || task.resultState === "MATERIALIZING", fetchingResult: true });
    }
    const createdAt = Math.max(...[task.startedAt, task.createdAt, task.retriedAt].map(value => Date.parse(value || "")).filter(Number.isFinite));
    return generationRunningState({
        mediaKind: options.mediaKind,
        hasTask: true,
        status: task.status,
        stage: task.stage,
        lifecycleState: task.state,
        execution: task.execution,
        now,
        providerRequestId: task.providerRequestId,
        progress: options.progress,
        progressStalled: options.progressStalled,
        delivery: options.delivery,
        fetchingResult: task.status === "running" && task.stage === GENERATION_RESULT_FETCH_STAGE,
        elapsedMs: Number.isFinite(createdAt) ? Math.max(0, now - createdAt) : undefined,
    });
}

/** null 是确认完成，undefined 是尚未读到；两者不能合并成成功。 */
export function generationBatchState(views: Array<GenerationStateView | null | undefined>) {
    const counts = { total: views.length, completed: 0, failed: 0, attention: 0, cancelled: 0, running: 0, unknown: 0 };
    for (const view of views) {
        if (view === undefined) counts.unknown++;
        else if (view === null) counts.completed++;
        else if (view.group === "running") counts.running++;
        else if (view.group === "attention") counts.attention++;
        else if (view.group === "cancelled") counts.cancelled++;
        else counts.failed++;
    }
    const detail = [counts.completed ? `${counts.completed} 项已完成` : "", counts.running ? `${counts.running} 项进行中` : "", counts.attention + counts.unknown ? `${counts.attention + counts.unknown} 项需核对或取回` : "", counts.failed ? `${counts.failed} 项失败` : "", counts.cancelled ? `${counts.cancelled} 项已取消` : ""].filter(Boolean).join(" · ");
    const pending = views.find(view => view?.group === "attention");
    let view: GenerationStateView | null;
    if (counts.running) view = generationStateView("generating", { title: "正在生成作品", badge: `已完成 ${counts.completed}/${counts.total}`, description: detail, bar: "indeterminate" });
    else if (pending) view = { ...pending, badge: `${pending.badge} ${counts.attention}/${counts.total}`, description: detail };
    else if (counts.unknown) view = generationStateView("uncertain", { title: "正在核对每项状态", description: detail, action: "verify" });
    else if (counts.failed) view = generationStateView("partial", { title: counts.failed === counts.total ? "全部生成失败" : `${counts.total} 项里有 ${counts.failed} 项失败`, badge: counts.failed === counts.total ? "全部失败" : `部分失败 ${counts.failed}/${counts.total}`, description: detail, action: views.filter(item => item?.group === "failed").every(item => item?.action === "retry" || item?.action === "retry_failed") ? "retry_failed" : "details" });
    else if (counts.cancelled) view = generationStateView("cancelled", { title: counts.cancelled === counts.total ? "已取消" : "部分作品已取消", description: detail, action: null });
    else view = null;
    return { ...counts, view, label: view ? view.title + (view.description ? ` · ${view.description}` : "") : "全部完成" };
}
