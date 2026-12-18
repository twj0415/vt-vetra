package app

import (
	"errors"
	"infinite-canvas/backend/internal/model"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/kernel"
)

func classifyProviderHTTP(err providerHTTPError) generation.Failure {
	return generation.ClassifyHTTP(err.StatusCode, err.Status, err.Body)
}

func classifyTaskFailure(err error) generation.Failure {
	if err == nil {
		return generation.ClassifyError(nil)
	}
	return applyAppFailureWrappers(err, generation.ClassifyError(err))
}

func definiteImageBusinessFailure(failure generation.Failure) bool {
	if !failure.FromCode || failure.Uncertain {
		return false
	}
	// 与 definiteImageInputRejection 相同：只按不含字典关键词的分类判断。
	switch failure.Policy() {
	case generation.CategoryAuth, generation.CategoryPermission,
		generation.CategoryQuotaUser, generation.CategoryQuotaUpstream, generation.CategoryQuotaUnknown, generation.CategoryQuotaLimit,
		generation.CategoryModerationInput, generation.CategoryModerationReference, generation.CategoryModerationOutput,
		generation.CategoryInvalidParams, generation.CategoryModelMissing, generation.CategoryThrottled, generation.CategoryConcurrency:
		return true
	default:
		return false
	}
}

func applyAppFailureWrappers(err error, failure generation.Failure) generation.Failure {
	var imageRecovery imageRecoveryError
	if errors.As(err, &imageRecovery) {
		failure.Category = generation.CategorySubmissionUncertain
		failure.Uncertain = true
		failure.Reason = "图片结果尚未确认，自动恢复已停止"
		failure.Action = "请保留任务记录并联系支持查询结果，不要重复提交"
		var preparation imagePreparationError
		if errors.As(err, &preparation) {
			failure.Reason = "图片提交记录无法确认，自动恢复已停止"
		}
		return failure
	}
	var preparation imagePreparationError
	if errors.As(err, &preparation) {
		failure = generation.ClassifyError(preparation.cause)
		failure.Uncertain, failure.Retryable = false, false
		failure.Reason = preparation.Error()
		failure.Action = "请保留排查信息并联系支持检查本地任务记录"
		return failure
	}
	var unknown providerSubmissionUnknownError
	if errors.As(err, &unknown) {
		failure.Category = generation.CategorySubmissionUncertain
		failure.Uncertain, failure.Retryable = true, false
		failure.Reason, failure.Action = "", ""
		return failure
	}
	var download videoDownloadError
	if errors.As(err, &download) {
		failure = generation.WithDownloadFailure(failure, download.TaskID)
	}
	var pending providerStatePendingError
	if errors.As(err, &pending) {
		failure.Category = generation.CategorySubmissionUncertain
		failure.Uncertain = true
		failure.TaskID = firstNonEmpty(failure.TaskID, pending.TaskID)
		failure.Reason = ""
		failure.Action = ""
	}
	var circuit providerCircuitOpenError
	if errors.As(err, &circuit) {
		return generation.CircuitOpenFailure()
	}
	if code, _ := ChannelSlotFailureDetails(err); code != "" {
		failure = generation.WithConcurrencyFailure(failure)
	}
	var appErr *kernel.AppError
	// 渠道地址校验的本地 400 不是上游 HTTP 响应。
	if failure.Category != generation.CategoryChannelAddress && errors.As(err, &appErr) && appErr != nil {
		classified := generation.ClassifyAppError(appErr.Status, appErr.Code, string(appErr.Reason), appErr.Message)
		if failure.Category == generation.CategoryUnknown || classified.Category != generation.CategoryUnknown {
			failure = classified
		}
	}
	return failure
}

func persistableTaskFailureMessage(err error) string {
	return classifyTaskFailure(err).UserMessage()
}

func taskFailureErrorCode(err error) string {
	return classifyTaskFailure(err).ErrorCode()
}

// persistedTaskFailure 返回任务的失败归类：新任务直接读写入时保存的结构化结果；
// 没有该结果的旧任务才从 Error 文本归类（只读兼容，不回写数据库）。
func persistedTaskFailure(task model.Task) generation.Failure {
	if task.Stage == "submission_unknown" {
		return generation.Failure{Category: generation.CategorySubmissionUncertain, Uncertain: true}
	}
	if failure, ok := generation.FailureFromTask(task.Failure); ok {
		return failure
	}
	return generation.ClassifyText(task.Error)
}

func persistedFailureErrorCode(message string, stage string) string {
	return persistedTaskFailure(model.Task{Error: message, Stage: stage}).ErrorCode()
}

func persistedFailureBlocksRetry(message string, stage string) bool {
	return persistedTaskFailure(model.Task{Error: message, Stage: stage}).BlocksManualRetry()
}

func (s *Service) UserFacingProviderHTTPError(status int, statusText string, body string) string {
	message := generation.ClassifyHTTP(status, statusText, body).UserMessage()
	if s == nil {
		return message
	}
	return s.InterceptResponseText(message)
}

// structuredTaskFailure 在写入终态时只归类一次，结果按结构化字段落库。
// 提交结果未确认的阶段优先：任何上游原话都不能把它改成可重试。
func structuredTaskFailure(stage string, err error) *model.TaskFailure {
	failure := classifyTaskFailure(err)
	if stage == "submission_unknown" {
		failure = generation.Failure{Category: generation.CategorySubmissionUncertain, Uncertain: true,
			ProviderCode: failure.ProviderCode, ProviderMessage: failure.ProviderMessage, HTTPStatus: failure.HTTPStatus, RequestID: failure.RequestID}
	}
	return failure.ToTaskFailure()
}
