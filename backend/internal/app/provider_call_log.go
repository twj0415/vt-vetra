package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
)

// EnrichAPICallLog extracts provider recovery identifiers, usage and failure
// details. This is operational task state, not SaaS engagement analytics.
func (s *Service) EnrichAPICallLog(log *model.ApiCallLog, responseBody []byte) {
	if log == nil {
		return
	}
	if log.ProviderRequestID == "" {
		log.ProviderRequestID = providerRequestIDFromPath(log.Path)
	}
	for _, payload := range providerResponsePayloads(responseBody) {
		s.enrichAPICallLogPayload(log, payload)
	}
	s.enrichAPICallLogFailureSummary(log, responseBody)
}

func (s *Service) enrichAPICallLogFailureSummary(log *model.ApiCallLog, responseBody []byte) {
	if log.Status != model.ApiCallStatusFailed {
		return
	}
	failure := classifyProviderHTTP(providerHTTPError{StatusCode: log.StatusCode, Body: string(responseBody)})
	detail := generation.ProviderErrorDetail(string(responseBody))
	syntheticTransport := false
	// SSE errors live inside individual events, not in the complete stream text.
	for _, payload := range providerResponsePayloads(responseBody) {
		if upstreamError, ok := payload["error"].(map[string]any); ok && upstreamError["type"] == "transport_error" {
			syntheticTransport = true
		}
		eventType, status := stringField(payload, "type"), stringField(payload, "status")
		if payload["error"] == nil && eventType != "error" && eventType != "response.failed" && eventType != "response.incomplete" && status != "failed" && status != "cancelled" && status != "expired" {
			continue
		}
		body, err := json.Marshal(payload)
		if err != nil {
			continue
		}
		candidate := classifyProviderHTTP(providerHTTPError{StatusCode: log.StatusCode, Body: string(body)})
		if candidate.ProviderCode != "" || candidate.ProviderMessage != "" {
			failure = candidate
			detail = generation.ProviderErrorDetail(string(body))
		}
	}
	// An empty response cannot replace an already classified transport failure.
	transportFailure := log.ProviderErrorCode == "" && (log.ErrorCode == "network" || log.ErrorCode == "timeout" || log.ErrorCode == "cancelled")
	if log.ErrorCode != "" && log.ErrorReason != "" && (log.StatusCode == 0 || len(responseBody) == 0 || transportFailure) {
		return
	}
	// A generic upstream code must not hide a concrete HTTP failure in the log.
	if failure.Category == generation.CategoryUnknown && log.StatusCode >= 400 {
		fallback := classifyProviderHTTP(providerHTTPError{StatusCode: log.StatusCode})
		if fallback.Category != generation.CategoryUnknown {
			fallback.ProviderCode, fallback.ProviderMessage = failure.ProviderCode, failure.ProviderMessage
			fallback.RequestID, fallback.TaskID = failure.RequestID, failure.TaskID
			failure = fallback
		}
	}
	applyAPICallFailure(log, failure)
	log.ProviderErrorMessage = detail
	if log.StatusCode == 0 || failure.ProviderCode == "transport_error" || syntheticTransport {
		log.ProviderErrorCode, log.ProviderErrorMessage = "", ""
	}
}

// applyAPICallFailure 用与任务 tasks.failure 相同的归类结果填写请求日志的失败列，
// 两处的分类、原因和建议因此一致；只凭 HTTP 状态码的拒绝同样使用字典兜底文案。
func applyAPICallFailure(log *model.ApiCallLog, failure generation.Failure) {
	stored := failure.ToTaskFailure()
	explained, _ := generation.FailureFromTask(stored)
	if log.Source == "assistant-runtime" {
		explained = explained.ForAssistant()
	}
	log.ErrorCode = explained.ErrorCode()
	log.ProviderErrorCode = stored.ProviderCode
	log.ProviderErrorMessage = stored.ProviderMessage
	log.ErrorReason, log.ErrorAction = explained.Reason, explained.Action
	log.Error = explained.UserMessage()
}

func (s *Service) enrichAPICallLogPayload(log *model.ApiCallLog, payload map[string]any) {
	nestedTaskID := ""
	if data, ok := payload["data"].(map[string]any); ok {
		if log.Capability == "video" && strings.Contains(log.Path, "/v1/video/generations") {
			if extracted, err := firstJSONString(data, "task_id", "taskId"); err == nil {
				nestedTaskID = extracted
			}
		}
		for key, value := range data {
			if _, exists := payload[key]; !exists {
				payload[key] = value
			}
		}
	}
	if response, ok := payload["response"].(map[string]any); ok {
		for key, value := range response {
			if _, exists := payload[key]; !exists {
				payload[key] = value
			}
		}
	}
	if usage, ok := payload["usage"].(map[string]any); ok {
		inputTokens, inputAvailable := firstInt64Value(usage, "input_tokens", "prompt_tokens")
		outputTokens, outputAvailable := firstInt64Value(usage, "output_tokens", "completion_tokens")
		if inputAvailable {
			log.InputTokens = inputTokens
		}
		if outputAvailable {
			log.OutputTokens = outputTokens
		}
		if inputAvailable || outputAvailable {
			log.UsageAvailable = true
		}
		if log.Capability == "video" && strings.Contains(log.Path, "/contents/generations/tasks") {
			if log.OutputTokens == 0 {
				log.OutputTokens = firstInt64(usage, "total_tokens")
			}
			log.UsageAvailable = log.OutputTokens > 0
		}
		if details, ok := usage["input_tokens_details"].(map[string]any); ok {
			log.CachedTokens = firstInt64(details, "cached_tokens", "cache_read_input_tokens")
		}
		if details, ok := usage["prompt_tokens_details"].(map[string]any); ok && log.CachedTokens == 0 {
			log.CachedTokens = firstInt64(details, "cached_tokens", "cache_read_input_tokens")
		}
		if log.CachedTokens == 0 {
			log.CachedTokens = firstInt64(usage, "cached_tokens", "cache_read_input_tokens", "prompt_cache_hit_tokens")
		}
	}
	if usage, ok := payload["usageMetadata"].(map[string]any); ok {
		inputTokens, inputAvailable := firstInt64Value(usage, "promptTokenCount")
		outputTokens, outputAvailable := firstInt64Value(usage, "candidatesTokenCount")
		if inputAvailable {
			log.InputTokens = inputTokens
		}
		if outputAvailable {
			log.OutputTokens = outputTokens
		}
		if inputAvailable || outputAvailable {
			log.UsageAvailable = true
		}
		log.CachedTokens = firstInt64(usage, "cachedContentTokenCount")
	}
	if log.Capability == "video" && strings.HasSuffix(log.Path, "/upload/image") {
		return
	}
	if extracted, err := firstJSONString(payload, "task_id", "prompt_id", "id", "request_id", "name"); err == nil {
		log.ProviderRequestID = firstNonEmpty(nestedTaskID, extracted, log.ProviderRequestID)
	} else {
		log.ProviderRequestID = firstNonEmpty(nestedTaskID, log.ProviderRequestID)
	}
	log.ProviderStatus = strings.ToLower(firstNonEmpty(stringField(payload, "status"), log.ProviderStatus))
	if log.ProviderStatus == "failed" || log.ProviderStatus == "cancelled" || log.ProviderStatus == "expired" {
		log.Status = model.ApiCallStatusFailed
	}
	if log.Capability == "image" {
		if data, ok := payload["data"].([]any); ok {
			log.MediaCount = len(data)
		} else if images, ok := payload["images"].([]any); ok {
			log.MediaCount = len(images)
		}
	}
}

func providerResponsePayloads(responseBody []byte) []map[string]any {
	if len(responseBody) == 0 {
		return nil
	}
	var payload map[string]any
	if json.Unmarshal(responseBody, &payload) == nil {
		return []map[string]any{payload}
	}
	result := make([]map[string]any, 0)
	scanner := bufio.NewScanner(bytes.NewReader(responseBody))
	scanner.Buffer(make([]byte, 64<<10), max(len(responseBody)+1, 64<<10))
	dataLines := make([]string, 0, 1)
	flush := func() {
		raw := strings.TrimSpace(strings.Join(dataLines, "\n"))
		dataLines = dataLines[:0]
		if raw == "" || raw == "[DONE]" {
			return
		}
		var event map[string]any
		if json.Unmarshal([]byte(raw), &event) == nil {
			result = append(result, event)
		}
	}
	for scanner.Scan() {
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, "data:") {
			dataLines = append(dataLines, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	flush()
	return result
}

func providerRequestIDFromPath(path string) string {
	parts := strings.Split(strings.Trim(strings.TrimSpace(path), "/"), "/")
	for index := len(parts) - 1; index >= 0; index-- {
		part := strings.TrimSpace(parts[index])
		if part == "" || part == "content" || part == "download" {
			continue
		}
		if index > 0 && (parts[index-1] == "videos" || parts[index-1] == "tasks") {
			return part
		}
		break
	}
	return ""
}

func firstInt64(values map[string]any, keys ...string) int64 {
	value, _ := firstInt64Value(values, keys...)
	return value
}

func firstInt64Value(values map[string]any, keys ...string) (int64, bool) {
	for _, key := range keys {
		switch value := values[key].(type) {
		case float64:
			return int64(value), true
		case int64:
			return value, true
		case json.Number:
			parsed, err := value.Int64()
			return parsed, err == nil
		}
	}
	return 0, false
}
