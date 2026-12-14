package task

import (
	"strings"

	"infinite-canvas/backend/internal/model"
)

// LifecycleState is the stable user-facing projection of a task's durable
// status, stage and result delivery facts. It is derived at read time; the
// database keeps the original facts so a later projection can be corrected.
type LifecycleState string

const (
	LifecyclePreparing            LifecycleState = "preparing"
	LifecycleAwaitingConfirmation LifecycleState = "awaiting_confirmation"
	LifecycleSubmitting           LifecycleState = "submitting"
	LifecycleQueued               LifecycleState = "queued"
	LifecycleUpstreamProcessing   LifecycleState = "upstream_processing"
	LifecycleResultDownloading    LifecycleState = "result_downloading"
	LifecycleMaterializing        LifecycleState = "materializing"
	LifecyclePartialCompleted     LifecycleState = "partial_completed"
	LifecycleCompleted            LifecycleState = "completed"
	LifecycleCancelled            LifecycleState = "cancelled"
	LifecycleRetryableFailure     LifecycleState = "retryable_failure"
	LifecyclePermanentFailure     LifecycleState = "permanent_failure"
	LifecycleStatusUnavailable    LifecycleState = "status_unavailable"
)

// ProjectLifecycleState maps server-owned facts to one display state. It does
// not inspect prompt text or infer state from model prose.
func ProjectLifecycleState(status model.TaskStatus, stage, resultState string, outputs []CanonicalOutput, failedRetryBlocked bool) LifecycleState {
	stage = strings.TrimSpace(strings.ToLower(stage))
	resultState = strings.TrimSpace(strings.ToUpper(resultState))

	if stage == "submission_unknown" {
		return LifecycleAwaitingConfirmation
	}

	if hasPartialOutputs(outputs) {
		return LifecyclePartialCompleted
	}

	switch resultState {
	case ResultStateFailedPermanent:
		return LifecyclePermanentFailure
	case ResultStateFailedRetryable:
		return LifecycleRetryableFailure
	case ResultStatePendingMaterialization, ResultStateMaterializing:
		return LifecycleMaterializing
	case ResultStateReady:
		if status == model.TaskStatusSucceeded {
			return LifecycleCompleted
		}
	}

	switch stage {
	case "preparing", "准备中", "正在准备生成请求", "validating", "正在核对生成参数":
		return LifecyclePreparing
	case "queued", "等待队列调度", "排队中":
		return LifecycleQueued
	case "submitting", "提交中", "调用生成模型", "正在连接上游":
		return LifecycleSubmitting
	case "generating", "生成中", "upstream_processing", "后台仍在生成", "等待上游任务同步", "文本持久化（前端自管）":
		return LifecycleUpstreamProcessing
	case "fetching_result", "正在取回生成结果", "正在取回结果", "result_downloading":
		return LifecycleResultDownloading
	case "materializing", "本地结果处理", "正在保存到素材库", "素材入库中":
		return LifecycleMaterializing
	case "delivery_paused", "delivery_timed_out":
		return LifecycleRetryableFailure
	case "cancelled", "已取消":
		return LifecycleCancelled
	case "failed", "失败", "provider_failed":
		if failedRetryBlocked {
			return LifecyclePermanentFailure
		}
		return LifecycleRetryableFailure
	}

	switch status {
	case model.TaskStatusQueued:
		return LifecycleQueued
	case model.TaskStatusRunning, model.TaskStatusTextReplay:
		return LifecycleUpstreamProcessing
	case model.TaskStatusSucceeded:
		return LifecycleCompleted
	case model.TaskStatusCancelled:
		return LifecycleCancelled
	case model.TaskStatusFailed:
		if failedRetryBlocked {
			return LifecyclePermanentFailure
		}
		return LifecycleRetryableFailure
	default:
		return LifecycleStatusUnavailable
	}
}

func hasPartialOutputs(outputs []CanonicalOutput) bool {
	if len(outputs) < 2 {
		return false
	}
	materialized, retained := 0, 0
	for _, output := range outputs {
		if output.Removed {
			continue
		}
		retained++
		if strings.TrimSpace(output.MaterializedAssetID) != "" {
			materialized++
		}
	}
	// A batch is partial whenever at least one output is available and at
	// least one sibling is still missing, whether that sibling is pending or
	// already ended in a delivery error.
	return materialized > 0 && materialized < retained
}
