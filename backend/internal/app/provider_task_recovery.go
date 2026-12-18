package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/protocol"
	"infinite-canvas/backend/internal/provider/workflow"
	"infinite-canvas/backend/internal/repository"
)

const providerTaskRecoveryLeaseDuration = 10 * time.Minute

type ProviderTaskQueryResult struct {
	Task           *model.Task `json:"task"`
	ProviderStatus string      `json:"providerStatus"`
	Recovered      bool        `json:"recovered"`
}

func queryableImageProtocol(input canvasGenerationInput, adapter protocol.Adapter, declarative bool) bool {
	return input.Mode == "image" && declarative && generation.ProtocolCapabilityMatches(adapter.Metadata(), "image") && strings.TrimSpace(adapter.Metadata().Poll) != ""
}

// Capability projection uses the archived protocol and original task ID. The
// recovery endpoint independently validates the current adapter and ownership.
func (s *Service) canQueryProviderResult(task model.Task) bool {
	if task.Status != model.TaskStatusFailed || task.Stage == "provider_failed" || strings.TrimSpace(task.ProviderRequestID) == "" {
		return false
	}
	imageTask := task.Type == "canvas_image"
	if !imageTask && !strings.HasPrefix(task.Type, "canvas_video") && !strings.HasPrefix(task.Type, "video_") {
		return false
	}
	var input canvasGenerationInput
	if json.Unmarshal([]byte(task.InputJSON), &input) != nil {
		return false
	}
	ctx := ensureOfficialProtocolAdapter(withProtocolRegistry(context.Background(), s.protocolRegistry()), input.Config.InterfaceType)
	adapter, declarative := declarativeProtocolAdapterForContext(ctx, input.Config.InterfaceType)
	if imageTask {
		return queryableImageProtocol(input, adapter, declarative)
	}
	workflowVideo, legacyVideo := providerVideoQueryModes(input.Config, declarative)
	return workflowVideo || legacyVideo || (declarative && strings.TrimSpace(adapter.Metadata().Poll) != "")
}

func providerVideoQueryModes(config providerConfig, declarative bool) (workflowVideo, legacyVideo bool) {
	_, official := generation.OfficialDeclarativeVideoInterface(config.InterfaceType)
	return workflow.IsProviderInterface(config.InterfaceType), !declarative && !official && (strings.TrimSpace(config.InterfaceType) == "" || isArkPlanVideoConfig(config))
}

func (s *Service) QueryFailedProviderTask(ctx context.Context, userID string, taskID string) (*ProviderTaskQueryResult, error) {
	task, err := s.repo.TaskForUser(strings.TrimSpace(userID), strings.TrimSpace(taskID))
	if err != nil {
		return nil, err
	}
	return s.queryFailedProviderTask(ctx, task, strings.TrimSpace(userID))
}

func (s *Service) QueryFailedVideoTask(ctx context.Context, userID string, taskID string) (*ProviderTaskQueryResult, error) {
	task, err := s.repo.TaskForUser(strings.TrimSpace(userID), strings.TrimSpace(taskID))
	if err != nil {
		return nil, err
	}
	return s.queryFailedVideoTask(ctx, task, strings.TrimSpace(userID))
}

func (s *Service) AdminQueryFailedVideoTask(ctx context.Context, actor *model.User, logID string) (*ProviderTaskQueryResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	log, err := s.repo.APICallLog(strings.TrimSpace(logID))
	if err != nil {
		return nil, err
	}
	if log.Capability != "video" || strings.TrimSpace(log.TaskID) == "" {
		return nil, BadAuthRequest("该请求没有可查询的视频任务")
	}
	task, err := s.repo.Task(log.TaskID)
	if err != nil {
		return nil, err
	}
	if task.UserID != log.UserID {
		return nil, BadAuthRequest("请求与任务归属不一致")
	}
	if task.ProviderRequestID == "" {
		task.ProviderRequestID = strings.TrimSpace(log.ProviderRequestID)
	}
	result, err := s.queryFailedVideoTask(ctx, task, "")
	if err != nil {
		return nil, err
	}
	if err := s.appendAdminAudit(actor, "api_log.query_provider_task", "task", task.ID, "人工查询失败视频任务", map[string]any{
		"apiCallLogId": log.ID, "providerRequestId": task.ProviderRequestID, "providerStatus": result.ProviderStatus, "recovered": result.Recovered,
	}); err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Service) queryFailedVideoTask(ctx context.Context, task *model.Task, claimUserID string) (*ProviderTaskQueryResult, error) {
	if task == nil || (!strings.HasPrefix(task.Type, "canvas_video") && !strings.HasPrefix(task.Type, "video_")) {
		return nil, BadAuthRequest("该任务不是视频生成任务")
	}
	return s.queryFailedProviderTask(ctx, task, claimUserID)
}

func (s *Service) queryFailedProviderTask(ctx context.Context, task *model.Task, claimUserID string) (*ProviderTaskQueryResult, error) {
	ctx = withProtocolRegistry(ctx, s.protocolRegistry())
	if task == nil || task.ID == "" {
		return nil, BadAuthRequest("任务不存在")
	}
	if task.Status != model.TaskStatusFailed {
		return nil, BadAuthRequest("只能人工查询状态为失败的任务")
	}
	imageTask := task.Type == "canvas_image"
	if !imageTask && !strings.HasPrefix(task.Type, "canvas_video") && !strings.HasPrefix(task.Type, "video_") {
		return nil, BadAuthRequest("该任务不支持查询上游结果")
	}

	s.hydrateTaskProviderRequestID(task)
	providerRequestID := strings.TrimSpace(task.ProviderRequestID)
	if providerRequestID == "" {
		return nil, BadAuthRequest("该任务没有可恢复的上游任务 ID")
	}
	decryptedInput, err := s.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return nil, fmt.Errorf("读取任务配置失败：%w", err)
	}
	var input canvasGenerationInput
	if err := json.Unmarshal([]byte(decryptedInput), &input); err != nil {
		return nil, fmt.Errorf("任务输入解析失败：%w", err)
	}
	config, err := s.resolveProviderConfig(input.Config)
	if err != nil {
		return nil, err
	}
	ctx = ensureOfficialProtocolAdapter(ctx, config.InterfaceType)
	adapter, declarative := declarativeProtocolAdapterForContext(ctx, config.InterfaceType)
	if imageTask && !queryableImageProtocol(input, adapter, declarative) {
		return nil, BadAuthRequest("该图片任务的请求协议不支持安全查询上游状态")
	}
	workflowVideo, legacyVideo := providerVideoQueryModes(config, declarative)
	if !imageTask && !workflowVideo && !legacyVideo && (!declarative || strings.TrimSpace(adapter.Metadata().Poll) == "") {
		return nil, BadAuthRequest("该任务的请求协议不支持安全查询上游状态")
	}
	input.Config = config
	task.InputJSON = decryptedInput
	task.ProviderRequestID = providerRequestID
	if err := s.repo.UpdateTaskProviderState(task.ID, providerRequestID, task.PollStage, task.NextPollAt); err != nil {
		return nil, err
	}

	owner := "manual-recovery:" + newID()
	if err := s.repo.ClaimFailedTaskProviderRecovery(task.ID, claimUserID, owner, providerTaskRecoveryLeaseDuration); err != nil {
		if errors.Is(err, repository.ErrTaskProviderRecoveryConflict) {
			return nil, &AuthError{Status: 409, Message: "该任务正在查询上游状态，请稍后再试"}
		}
		return nil, err
	}
	task.LeaseOwner = owner
	defer func() {
		if releaseErr := s.repo.ReleaseTaskProviderRecovery(task.ID, owner); releaseErr != nil {
			_ = s.log(task.UserID, task.ID, "error", "人工查询租约释放失败", releaseErr.Error())
		}
	}()

	// 上游已成功后的完整媒体下载和本地入库可能持续数十秒。浏览器关闭抽屉、
	// 页面刷新或代理断开都不应中断这项运维恢复，否则任务会再次停在
	// failed/refunded。保留请求值用于审计，但把执行生命周期交给恢复租约控制。
	recoveryCtx, cancelRecovery := providerTaskRecoveryContext(ctx)
	defer cancelRecovery()
	queryCtx := withProviderAnalytics(config.ChannelRoute.Bind(recoveryCtx), s, *task)
	var result map[string]interface{}
	var providerStatus string
	if !imageTask && workflowVideo {
		result, providerStatus, err = s.workflowClient(nil).QueryVideo(queryCtx, workflowConfigFromProvider(config), workflow.RootURL(config.BaseURL), providerRequestID)
	} else if !declarative && legacyVideo {
		result, providerStatus, err = generation.QueryHandwrittenVideoTask(queryCtx, input, providerRequestID)
	} else {
		result, providerStatus, err = queryProtocolAdapterTask(queryCtx, input, adapter, providerRequestID)
	}
	if err != nil {
		_ = s.log(task.UserID, task.ID, "error", "人工查询上游任务失败", err.Error())
		// A terminal provider response is already enough to establish that the
		// original task did not succeed. Return it as a confirmed terminal state
		// so the UI can offer one safe retry; transport/query errors remain
		// uncertain and must stay in confirmation mode.
		status := strings.ToLower(strings.TrimSpace(providerStatus))
		if status == "failed" || status == "cancelled" || status == "canceled" {
			// A terminal query is durable evidence that the original task ended.
			// Persist it so reopening a page does not resume endless confirmation.
			if task.Stage != "provider_failed" {
				failure := classifyTaskFailure(err)
				if failure.Uncertain || failure.Category == generation.CategoryUnknown {
					failure = generation.Failure{Category: generation.CategoryAsyncFailed}
				}
				completedAt := time.Now()
				updated, saveErr := s.repo.UpdateTaskTerminalFailure(task.ID, owner, model.TaskStatusFailed, model.TaskStatusFailed, "provider_failed", failure.UserMessage(), completedAt, failure.ToTaskFailure(), task.FailureDiagnostics)
				if saveErr != nil {
					return nil, saveErr
				}
				if !updated {
					return nil, repository.ErrTaskStateConflict
				}
				task.Stage, task.Error, task.Failure = "provider_failed", failure.UserMessage(), failure.ToTaskFailure()
				task.CompletedAt, task.UpdatedAt = &completedAt, completedAt
			}
			task.CanQueryProviderResult = s.canQueryProviderResult(*task)
			return &ProviderTaskQueryResult{Task: taskForOutput(*task), ProviderStatus: status, Recovered: false}, nil
		}
		return nil, err
	}
	if result == nil {
		message := "人工查询完成，上游任务仍在处理"
		switch providerStatus {
		case generation.ComfyJobMissing:
			message = "当前 ComfyUI 实例查不到原任务，请核对原实例和输出目录"
		case "status_unavailable":
			message = "暂时无法确认上游任务状态，请稍后再取回结果"
		}
		_ = s.log(task.UserID, task.ID, "info", message, providerStatus)
		task.CanQueryProviderResult = s.canQueryProviderResult(*task)
		return &ProviderTaskQueryResult{Task: taskForOutput(*task), ProviderStatus: providerStatus, Recovered: false}, nil
	}

	result, err = s.persistTaskGeneratedMediaResult(*task, result)
	if err != nil {
		_ = s.log(task.UserID, task.ID, "error", "人工查询已取得结果，但结果保存失败", err.Error())
		return nil, err
	}
	resultJSON, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	task.Error = ""
	task.FailureDiagnostics = nil
	task.Failure = nil
	task.PollStage = strings.ToLower(providerStatus)
	task.NextPollAt = nil
	if err := s.saveTaskCompletionWithinStorageQuota(task, resultJSON, nil, false); err != nil {
		_ = s.log(task.UserID, task.ID, "error", "人工查询已取得结果，但任务恢复失败", err.Error())
		return nil, err
	}
	if err := s.RegisterTaskOutputFromTask(*task); err != nil {
		_ = s.log(task.UserID, task.ID, "error", "任务恢复成功但作品产物登记失败", err.Error())
		return nil, fmt.Errorf("任务已恢复，但作品素材登记失败：%w", err)
	}
	projected := s.attachRecoveredProviderTask(task)
	_ = s.log(task.UserID, task.ID, "info", "人工查询确认生成成功，任务已恢复并登记作品产物", providerStatus)
	return &ProviderTaskQueryResult{Task: projected, ProviderStatus: providerStatus, Recovered: true}, nil
}

// Query-only: never route recovery through create, even when the original
// persisted channel metadata names the legacy generations protocol.
func providerTaskRecoveryContext(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(parent), providerTaskRecoveryLeaseDuration)
}
