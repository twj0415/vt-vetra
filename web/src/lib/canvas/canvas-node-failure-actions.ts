import { canvasNodeFailureExplanation } from "@/lib/canvas/canvas-node-failure";
import { canRetrieveProviderResult, isGenerationTaskSubmissionUncertain } from "@/lib/generation-task-display";
import type { GenerationTask } from "@/services/api/task-center";
import type { CanvasNodeData } from "@/types/canvas";
import { generationTaskCancellationPending } from "@/lib/generation-task-error";

export function canvasNodeDetailsSource(node: CanvasNodeData) {
    const metadata = node.metadata;
    if (metadata?.taskId) return { kind: "task", taskId: metadata.taskId } as const;
    // 提交前就会分配操作 ID。已明确拒绝的提交没有原任务可查。
    if (metadata?.taskClientOperationId && metadata.generationSubmissionState !== "rejected") {
        return { kind: "operation", operationId: metadata.taskClientOperationId } as const;
    }
    if (metadata?.status === "error" && (metadata.generationFailure || metadata.errorDetails || metadata.generationErrorCode || metadata.taskFailure || metadata.taskErrorCode)) {
        return { kind: "failure" } as const;
    }
    return null;
}

/**
 * 失败节点可以做什么：节点上的失败卡片和任务面板「需处理」共用这一份判断，
 * 两处给出的重试、继续取回和查看详情入口必须一致。
 */
export function canvasNodeFailureActions(node: CanvasNodeData) {
    const explanation = canvasNodeFailureExplanation(node);
    const canRetrieve = canRetrieveProviderResult({ status: (node.metadata?.taskStatus || "failed") as GenerationTask["status"], providerRequestId: node.metadata?.taskProviderRequestId, canQueryProviderResult: node.metadata?.taskCanQueryProviderResult });
    const submissionUncertain = isGenerationTaskSubmissionUncertain({
        status: (node.metadata?.taskStatus || "failed") as GenerationTask["status"],
        stage: node.metadata?.taskStage,
    }) || explanation.uncertain;
    // 提交结果不确定或结果下载失败时重新生成可能重复扣费，只留查看原任务和继续取回。
    const pendingCancellation = generationTaskCancellationPending({ status: node.metadata?.taskStatus || "failed", providerCancelStatus: node.metadata?.taskProviderCancelStatus, providerRequestId: node.metadata?.taskProviderRequestId });
    const canRetry = !canRetrieve && !node.metadata?.generationConfigIssue && !pendingCancellation && (explanation.category === "result_target_unavailable" || !(submissionUncertain || explanation.blockManualRetry || node.metadata?.taskHasOutput || node.metadata?.taskState === "status_unavailable" || node.metadata?.taskState === "permanent_failure" || node.metadata?.taskStatus === "succeeded"));
    const retryLabel = explanation.category === "result_target_unavailable"
        ? "生成历史"
        : node.metadata?.isBatchRoot
            ? "重新生成失败项"
            : "重新生成";
    return {
        explanation,
        submissionUncertain,
        canRetry,
        retryLabel,
        canReloadResource: Boolean(node.metadata?.resourceReloadAvailable),
        canOpenDetails: Boolean(canvasNodeDetailsSource(node)),
    };
}
