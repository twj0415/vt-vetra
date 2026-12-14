import { explainGenerationError, explainStoredFailure, type GenerationFailureContext } from "@/lib/generation-error";
import type { GenerationTask } from "@/services/api/task-center";
import { canRetrieveProviderResult } from "@/lib/generation-task-display";

export function generationTaskFailureContext(task: GenerationTask): GenerationFailureContext {
    return {
        taskId: task.id,
        providerRequestId: task.providerRequestId,
        model: task.model,
        createdAt: task.createdAt,
        stage: task.stage,
        failureDiagnostics: task.failureDiagnostics,
        errorSummary: task.failureDiagnostics?.summary,
        completedAt: task.completedAt,
        updatedAt: task.updatedAt,
    };
}

export function explainGenerationTaskFailure(task: GenerationTask) {
    const context = generationTaskFailureContext(task);
    // 新任务直接读后端保存的结构化失败；旧任务没有该字段时才从文本归类。
    const explanation = task.failure && task.status === "failed"
        ? explainStoredFailure(task.failure, context)
        : explainGenerationError({ code: task.errorCode, message: task.error || (task.status === "cancelled" ? "任务已取消" : "生成失败") }, context);
    return { context, explanation };
}

export function generationTaskCancellationPending(task: { status: string } & Partial<Pick<GenerationTask, "providerCancelStatus" | "providerRequestId">>) {
    return task.providerCancelStatus === "requested" || task.providerCancelStatus === "uncertain" || (task.status === "cancelled" && Boolean(task.providerRequestId) && task.providerCancelStatus !== "confirmed");
}

/** Manual resubmission is distinct from transport retry and result delivery. */
export function generationTaskRetryBlockReason(task: GenerationTask, explanation = explainGenerationTaskFailure(task).explanation): string | undefined {
    if (canRetrieveProviderResult(task)) return "请先重新获取原任务结果。";
    if (task.state === "awaiting_confirmation" || task.stage === "submission_unknown") return "提交结果尚未确认，请先核对原任务，暂勿重新提交。";
    if (task.state === "status_unavailable") return "暂时无法确认任务状态，请先重新读取原任务。";
    if (task.status === "succeeded" || task.outputs?.some(output => output.providerArtifactRef || output.resourceId || output.materializedAssetId)) return "原任务已有生成结果，请先取回结果或恢复保存，无需重新生成。";
    if (task.status !== "failed" && task.status !== "cancelled") return "原任务仍在处理中，请等待或重新读取状态，无需重新提交。";
    if (generationTaskCancellationPending(task)) return "渠道尚未确认取消，请先核对原任务，暂勿重新提交。";
    if (task.state === "permanent_failure" && !explanation.blockManualRetry) return "服务端已禁止原任务重试，请重新读取任务状态并查看详情。";
    if (explanation.blockManualRetry) return explanation.action || "当前失败不能直接重试，请查看原任务的失败原因。";
    return undefined;
}
