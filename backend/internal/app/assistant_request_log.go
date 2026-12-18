package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
)

type RequestLogFilters struct{ Capability, Origin string }

type AssistantFailureSummary struct {
	Reason string `json:"reason"`
	Action string `json:"action"`
	// FailureCode 是请求日志的内部错误分类（如 auth、quota_user、timeout），界面据此判断「继续处理」是否有意义。
	FailureCode string `json:"failureCode,omitempty"`
}

func (s *Service) AssistantTurnFailureSummary(userID, turnID string) (*AssistantFailureSummary, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(turnID) == "" {
		return nil, nil
	}
	item, err := s.repo.AssistantRequestFailure(userID, turnID)
	if err != nil || item == nil {
		return nil, err
	}
	reason, action := strings.TrimSpace(item.ErrorReason), strings.TrimSpace(item.ErrorAction)
	if reason == "" || action == "" {
		return nil, nil
	}
	failure := generation.Failure{Category: generation.FailureCategory(strings.TrimSpace(item.ErrorCode)),
		Reason: reason, Action: action, ProviderMessage: item.ProviderErrorMessage}.ForAssistant()
	return &AssistantFailureSummary{Reason: failure.Reason, Action: failure.Action, FailureCode: string(failure.Category)}, nil
}

// AssistantRequestLogInput is host telemetry, not a model-discoverable operation.
// User and business origin always come from the persisted turn.
type AssistantRequestLogInput struct {
	RequestID    string          `json:"requestId"`
	SessionID    string          `json:"sessionId"`
	Phase        string          `json:"phase"`
	Model        string          `json:"model"`
	ChannelID    string          `json:"channelId"`
	APIFormat    string          `json:"apiFormat"`
	Method       string          `json:"method"`
	Path         string          `json:"path"`
	UpstreamURL  string          `json:"upstreamUrl"`
	StatusCode   int             `json:"statusCode"`
	Outcome      string          `json:"outcome"`
	StartedAt    time.Time       `json:"startedAt"`
	DurationMs   int64           `json:"durationMs"`
	RequestBody  json.RawMessage `json:"requestBody"`
	ResponseBody json.RawMessage `json:"responseBody"`
}

func (s *Service) RecordAssistantRequestLog(userID, turnID string, input AssistantRequestLogInput) error {
	_, requestIDErr := uuid.Parse(input.RequestID)
	if !ValidAssistantTurnID(turnID) || requestIDErr != nil || len(input.RequestID) != 36 || input.DurationMs < 0 || input.DurationMs > 86400000 || input.StatusCode < 0 || input.StatusCode > 599 || input.Model == "" || len(input.Model) > 120 || len(input.ChannelID) > 80 || len(input.APIFormat) > 32 || len(input.SessionID) > 160 || input.StartedAt.IsZero() || (input.Phase != "start" && input.Phase != "finish") {
		return BadAuthRequest("模型请求日志参数无效")
	}
	if input.Phase == "finish" && input.Outcome != "succeeded" && input.Outcome != "failed" && input.Outcome != "cancelled" && input.Outcome != "unknown" {
		return BadAuthRequest("模型请求结果无效")
	}
	rec, err := s.loadAssistantTurn(turnID)
	if err != nil || userID == "" || rec.UserID != userID || rec.DurableSessionID == "" || rec.DurableSessionID != input.SessionID {
		return Forbidden("模型请求不属于当前助手会话")
	}
	parsed, err := url.Parse(input.UpstreamURL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") || !strings.HasPrefix(input.Path, "/") || len(input.Path) > 2048 {
		return BadAuthRequest("模型请求地址无效")
	}
	parsed.User = nil
	parsed.RawQuery = ""
	parsed.Fragment = ""
	parsed.Path = input.Path
	parsed.RawPath = ""
	id := input.RequestID
	existing, err := s.repo.APICallLog(id)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	if existing != nil && (existing.UserID != userID || existing.TurnID != turnID || existing.SessionID != input.SessionID) {
		return Forbidden("模型请求日志归属不一致")
	}
	if input.Phase == "start" {
		if existing != nil {
			return nil
		}
		state, err := s.AssistantTurnRuntimeState(userID, turnID)
		if err != nil || !state.Open {
			return Forbidden("助手回合已经结束")
		}
		return s.LogAPICall(model.ApiCallLog{ID: id, UserID: userID, TurnID: turnID, SessionID: input.SessionID, RequestID: input.RequestID, Source: "assistant-runtime", Origin: rec.BusinessScope().Kind, Capability: "text", Operation: "text", RequestKind: "create", APIFormat: input.APIFormat, Model: input.Model, ChannelID: input.ChannelID, Method: input.Method, Path: input.Path, UpstreamURL: parsed.String(), Status: model.ApiCallStatus("running"), StartedAt: input.StartedAt, CreatedAt: input.StartedAt, RequestContentType: "application/json", RequestBody: SanitizeAPICallPayload(input.RequestBody, "application/json")})
	}
	if existing == nil {
		return NotFound("模型请求开始记录不存在")
	}
	if existing.Status != model.ApiCallStatus("running") {
		return nil
	}
	existing.Status = model.ApiCallStatus(input.Outcome)
	existing.StatusCode = input.StatusCode
	existing.DurationMs = input.DurationMs
	existing.ResponseBody = SanitizeAPICallPayload(input.ResponseBody, "application/json")
	s.EnrichAPICallLog(existing, input.ResponseBody)
	switch input.Outcome {
	case "cancelled":
		applyAPICallFailure(existing, generation.ClassifyError(context.Canceled))
		existing.Error = "请求已中断，保留已收到的内容"
	case "unknown":
		applyAPICallFailure(existing, generation.ClassifyText(""))
		existing.ErrorReason = "响应未完整结束"
		existing.ErrorAction = "请先核对本次对话结果，再决定是否重试"
		existing.Error = "响应流结束，但未收到完整结束标记"
	case "failed":
		var response struct {
			Text  string `json:"text"`
			Error struct {
				Type    string `json:"type"`
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(input.ResponseBody, &response) == nil {
			switch {
			case response.Error.Code == "model_empty_response" || response.Error.Code == "model_output_limit":
				existing.ErrorCode = response.Error.Code
				existing.Error = "本次未返回内容"
				if strings.TrimSpace(response.Text) != "" {
					existing.Error = "回复未完成"
				}
				existing.ErrorReason = existing.Error
				existing.ErrorAction = "可手动重试"
			case response.Error.Type == "transport_error" && strings.TrimSpace(response.Error.Message) != "":
				// 宿主自己写定的传输失败说法（等不到响应、长时间没有输出、连接断开）比通用分类准确；
				// 通用分类的「核对原任务」是给媒体任务的，不适用于对话。
				existing.ErrorReason = truncateRunes(strings.TrimSpace(response.Error.Message), 80)
				existing.ErrorAction = "请稍后重试，已经完成的内容会保留"
				existing.Error = existing.ErrorReason + "。" + existing.ErrorAction + "。"
			case response.Error.Code == "content_filter":
				existing.ErrorReason = "内容被模型服务的安全策略拦截"
				existing.ErrorAction = "请调整描述或素材后再发送"
				existing.Error = existing.ErrorReason + "。" + existing.ErrorAction + "。"
			}
		}
		if existing.ErrorCode == "" {
			existing.ErrorCode = "model_request_failed"
			existing.Error = "模型请求失败，请查看响应详情"
		}
	}
	return s.repo.UpdateAssistantRequestLog(*existing)
}
