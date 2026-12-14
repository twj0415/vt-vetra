import { explainGenerationTaskFailure, generationTaskRetryBlockReason } from "@/lib/generation-task-error";
import { canRetrieveProviderResult, generationTaskNeedsDeliveryRecovery, generationTaskStageLabel } from "@/lib/generation-task-display";
import { generationTaskPendingDelivery } from "@/lib/generation-delivery-progress";
import type { GenerationTask, GenerationTaskLifecycleState } from "@/services/api/task-center";

/** 生成任务的生命周期判断：任务页和画布任务面板共用同一套规则。 */
export function isTaskFailed(task: GenerationTask) {
    if (canRetrieveProviderResult(task) || task.state === "awaiting_confirmation" || task.state === "status_unavailable") return false;
    return task.status === "failed" || task.status === "cancelled" || task.state === "retryable_failure" || task.state === "permanent_failure";
}

export function isTaskAttention(task: GenerationTask) {
    return canRetrieveProviderResult(task) || isTaskFailed(task) || task.state === "awaiting_confirmation" || task.state === "status_unavailable" || (task.state === "partial_completed" && !generationTaskPendingDelivery(task)) || generationTaskNeedsDeliveryRecovery(task) || task.resultState === "FAILED_PERMANENT";
}

export function isTaskActive(task: GenerationTask) {
    if (isTaskAttention(task)) return false;
    if (generationTaskPendingDelivery(task)) return true;
    if (task.state) return activeLifecycleStates.has(task.state);
    return task.status === "queued" || task.status === "running";
}

export function isTaskComplete(task: GenerationTask) {
    if (task.state) return task.state === "completed" && !isTaskAttention(task);
    return task.status === "succeeded" && !isTaskAttention(task) && !isTaskActive(task);
}

const activeLifecycleStates = new Set<GenerationTaskLifecycleState>([
    "preparing",
    "submitting",
    "queued",
    "upstream_processing",
    "result_downloading",
    "materializing",
]);

export function taskAttentionReason(task: GenerationTask) {
    if (canRetrieveProviderResult(task)) return generationTaskStageLabel(task);
    if (task.state === "awaiting_confirmation") return generationTaskStageLabel(task);
    if (task.state === "status_unavailable") return generationTaskStageLabel(task);
    if (task.state === "partial_completed") return generationTaskStageLabel(task);
    if (generationTaskNeedsDeliveryRecovery(task) || task.resultState === "FAILED_PERMANENT") return generationTaskStageLabel(task);
    if (task.status === "cancelled") return providerCancelStatusLabel(task);
    const { explanation } = explainGenerationTaskFailure(task);
    const text = explanation.message.trim();
    if (text.startsWith("{") || text.startsWith("[")) return explanation.reason || "生成失败，打开详情查看原因";
    if (explanation.moderation) return explanation.message;
    if (task.error || task.errorCode) return explanation.message;
    return task.stage ? generationTaskStageLabel(task) : "生成失败，打开详情查看原因";
}

export function taskRetryBlocked(task: GenerationTask) {
    return Boolean(generationTaskRetryBlockReason(task));
}

export function providerCancelStatusLabel(task: GenerationTask) {
    if (task.providerCancelStatus === "requested") return "已请求上游取消，正在等待确认";
    if (task.providerCancelStatus === "confirmed") return "上游已确认取消";
    if (task.providerCancelStatus === "uncertain") {
        return task.providerCancelError || "上游无法确认取消，状态待确认";
    }
    return "任务已取消，可按原输入重新提交";
}
