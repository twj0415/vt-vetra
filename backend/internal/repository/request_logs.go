package repository

import (
	"errors"
	"strings"
	"time"

	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

var ErrAPICallLogInUse = errors.New("request log is still required by its task")

func (r *Repository) AssistantRequestFailure(userID, turnID string) (*model.ApiCallLog, error) {
	var item model.ApiCallLog
	err := r.db.Select("status", "error_code", "error_reason", "error_action", "provider_error_message").
		Where("user_id = ? AND turn_id = ? AND source = ? AND capability = ?", userID, turnID, "assistant-runtime", "text").
		Order("started_at DESC, created_at DESC, id DESC").First(&item).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if item.Status != model.ApiCallStatus("failed") && item.Status != model.ApiCallStatus("unknown") {
		return nil, nil
	}
	return &item, nil
}

func (r *Repository) SettleAssistantRequestLogs(userID, turnID string, endedAt time.Time) error {
	var items []model.ApiCallLog
	if err := r.db.Where("user_id = ? AND turn_id = ? AND source = ? AND status = ?", userID, turnID, "assistant-runtime", "running").Find(&items).Error; err != nil {
		return err
	}
	for _, item := range items {
		item.Status = model.ApiCallStatus("unknown")
		item.DurationMs = max(0, endedAt.Sub(item.StartedAt).Milliseconds())
		item.ErrorCode = "request_receipt_incomplete"
		item.Error = "对话回合已结束，但模型请求结束记录未完整保存"
		item.ErrorReason = "模型请求结束记录不完整"
		item.ErrorAction = "请先核对本次对话结果，再决定是否重试"
		if err := r.UpdateAssistantRequestLog(item); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repository) UpdateAssistantRequestLog(item model.ApiCallLog) error {
	return r.db.Model(&model.ApiCallLog{}).Where("id = ? AND user_id = ? AND turn_id = ? AND status = ?", item.ID, item.UserID, item.TurnID, "running").Updates(map[string]any{"status": item.Status, "status_code": item.StatusCode, "duration_ms": item.DurationMs, "response_body": item.ResponseBody, "error": item.Error, "error_code": item.ErrorCode, "provider_error_code": item.ProviderErrorCode, "provider_error_message": item.ProviderErrorMessage, "error_reason": item.ErrorReason, "error_action": item.ErrorAction, "input_tokens": item.InputTokens, "output_tokens": item.OutputTokens, "cached_tokens": item.CachedTokens, "usage_available": item.UsageAvailable}).Error
}

func (r *Repository) DeleteAPICallLogsForUser(userID string, ids []string) (int64, error) {
	if strings.TrimSpace(userID) == "" || len(ids) == 0 || len(ids) > 100 {
		return 0, gorm.ErrRecordNotFound
	}
	var deleted int64
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var logs []model.ApiCallLog
		if err := tx.Select("id", "task_id", "capability", "request_kind", "method", "provider_request_id", "status").Where("user_id = ? AND id IN ?", userID, ids).Find(&logs).Error; err != nil {
			return err
		}
		if len(logs) != len(ids) {
			return gorm.ErrRecordNotFound
		}
		taskIDs := make([]string, 0, len(logs))
		for _, log := range logs {
			if log.Status == model.ApiCallStatus("running") {
				return ErrAPICallLogInUse
			}
			if log.TaskID != "" {
				taskIDs = append(taskIDs, log.TaskID)
			}
		}
		tasksByID := make(map[string]model.Task)
		if len(taskIDs) > 0 {
			var tasks []model.Task
			if err := tx.Select("id", "type", "status", "provider_request_id").Where("user_id = ? AND id IN ?", userID, taskIDs).Find(&tasks).Error; err != nil {
				return err
			}
			for _, task := range tasks {
				tasksByID[task.ID] = task
			}
		}
		for _, log := range logs {
			task, found := tasksByID[log.TaskID]
			if !found {
				continue
			}
			active := task.Status == model.TaskStatusQueued || task.Status == model.TaskStatusRunning || task.Status == model.TaskStatusTextReplay
			// All image create receipts participate in duplicate-submission checks, including failed or unknown responses.
			imageReceipt := task.Type == "canvas_image" && task.Status != model.TaskStatusSucceeded && log.Capability == "image" && log.RequestKind == "create" && log.Method == "POST"
			providerReceipt := task.Status != model.TaskStatusSucceeded && task.ProviderRequestID == "" && log.ProviderRequestID != ""
			if active || imageReceipt || providerReceipt {
				return ErrAPICallLogInUse
			}
		}
		result := tx.Where("user_id = ? AND id IN ?", userID, ids).Delete(&model.ApiCallLog{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != int64(len(ids)) {
			return gorm.ErrRecordNotFound
		}
		deleted = result.RowsAffected
		return nil
	})
	if err != nil {
		return 0, err
	}
	return deleted, nil
}
