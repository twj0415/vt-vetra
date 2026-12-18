package generation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// FailureCategory 是生成失败的稳定机器可读类目。HTTP 状态只作兜底，不能单独当原因。
type FailureCategory string

const (
	CategoryAuth                FailureCategory = "auth"
	CategoryPermission          FailureCategory = "permission"
	CategoryQuotaUser           FailureCategory = "quota_user"
	CategoryQuotaUpstream       FailureCategory = "quota_upstream"
	CategoryQuotaUnknown        FailureCategory = "quota_unknown"
	CategoryQuotaLimit          FailureCategory = "quota_limit"
	CategoryModerationInput     FailureCategory = "moderation_input"
	CategoryModerationReference FailureCategory = "moderation_reference"
	CategoryModerationOutput    FailureCategory = "moderation_output"
	CategoryInvalidParams       FailureCategory = "invalid_params"
	CategoryLocalStorage        FailureCategory = "local_storage"
	CategoryLocalDiskFull       FailureCategory = "local_disk_full"
	CategoryLocalCredential     FailureCategory = "local_credential"
	CategoryContextTooLong      FailureCategory = "context_too_long"
	CategoryInputInaccessible   FailureCategory = "input_inaccessible"
	CategoryInputTooLarge       FailureCategory = "input_too_large"
	CategoryModelMissing        FailureCategory = "model_missing"
	CategoryThrottled           FailureCategory = "throttled"
	CategoryConcurrency         FailureCategory = "concurrency"
	CategoryProviderUnavailable FailureCategory = "provider_unavailable"
	CategoryNetwork             FailureCategory = "network"
	CategoryChannelAddress      FailureCategory = "channel_address"
	CategoryRequestNotSent      FailureCategory = "request_not_sent"
	CategoryTimeout             FailureCategory = "timeout"
	CategorySubmissionUncertain FailureCategory = "submission_uncertain"
	CategoryAsyncFailed         FailureCategory = "async_failed"
	CategoryCancelled           FailureCategory = "cancelled"
	CategoryPartialSuccess      FailureCategory = "partial_success"
	CategoryDownloadFailed      FailureCategory = "download_failed"
	CategoryDeliveryFailed      FailureCategory = "delivery_failed"
	CategoryResultsMissing      FailureCategory = "results_missing"
	CategoryMalformedResponse   FailureCategory = "malformed_response"
	CategoryUnknown             FailureCategory = "unknown"
)

const (
	maxSanitizedRunes    = 240
	maxProviderCodeRunes = 80
	maxDebugIDRunes      = 80
	maxJSONExtractBytes  = 16 << 10
	maxWalkDepth         = 5
)

// Failure 是归类后的可行动失败。UserMessage 给用户看；ErrorCode 给机器判断。
type Failure struct {
	Category        FailureCategory
	Reason          string
	Action          string
	ProviderCode    string
	ProviderMessage string
	Param           string
	RequestID       string
	TaskID          string
	HTTPStatus      int
	Retryable       bool
	Uncertain       bool
	Structured      bool
	FromCode        bool
	// PolicyCategory 是不使用字典关键词时的分类。关键词只让显示更准确，不能改变
	// “上游是否受理、能否自动重发、能否换线路”这类判断：同一份响应证据，
	// 不能因为文案归类变细就从“明确拒绝”变成“提交待确认”。空值表示与 Category 相同。
	PolicyCategory FailureCategory
}

// Policy 返回提交、重试和线路决策应使用的分类（不含字典关键词的细化）。
func (f Failure) Policy() FailureCategory {
	if f.PolicyCategory != "" {
		return f.PolicyCategory
	}
	return f.Category
}

// BasedOnKeyword 表示显示分类来自字典关键词，而不是错误码或固定规则。
func (f Failure) BasedOnKeyword() bool {
	return f.PolicyCategory != "" && f.PolicyCategory != f.Category
}

type categoryCopy struct {
	Reason string
	Action string
}

var (
	localDatabaseErrorPattern = regexp.MustCompile(`(?i)(?:^|:\s*)(?:table\s+[a-z0-9_]+\s+has no column named\s+[a-z0-9_]+|no such (?:column|table):\s*[a-z0-9_.]+|(?:UNIQUE|NOT NULL|CHECK) constraint failed:\s*\S+|FOREIGN KEY constraint failed|database (?:is locked|is malformed)|database disk image is malformed|attempt to write a readonly database|disk I/O error)(?:\b|$)`)
	htmlBodyPattern           = regexp.MustCompile(`(?is)^\s*(?:<!doctype|<html|<head|<body)`)
	httpStatusPattern         = regexp.MustCompile(`(?i)(?:HTTP\s+|status(?:\s+code)?\s*[:：]?\s*)(\d{3})\b`)
	wrappedHTTPStatusPattern  = regexp.MustCompile(`(?i)Request failed with status code\s+(\d{3})`)
	urlPattern                = regexp.MustCompile(`(?i)(?:https?://|data:[a-z0-9.+-]+/[^;]+;base64,)[^\s"'<>]+`)
	secretPattern             = regexp.MustCompile(`(?i)(?:\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|password)\b["']?\s*[=:：]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)|\bbearer\s+[^\s,;]+|\bsk-[A-Za-z0-9_-]+|\beyJ[A-Za-z0-9_.-]{20,})`)
	credentialHeaderPattern   = regexp.MustCompile(`(?im)\b(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[=:：][^\r\n]*`)
	promptEchoPattern         = regexp.MustCompile(`(?is)(?:\b(?:prompt|input|query)|提示词|输入内容)["']?\s*[=:：].*`)
	signedQueryPattern        = regexp.MustCompile(`(?i)(?:[?&](?:signature|x-amz-signature|x-oss-signature|token|key)=)[^\s&]+`)
	safeIDPattern             = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$`)
	providerCodePattern       = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9._:-]*$`)
	unsafeIDPattern           = regexp.MustCompile(`(?i)secret|token|password|apikey|api-key|bearer|sk-`)
	durationRangePattern      = regexp.MustCompile(`(?i)\bduration\s+(?:must\s+be|should\s+be|is\s+required\s+to\s+be)\s+(?:between\s+([0-9]+(?:\.[0-9]+)?)\s*(?:seconds?|secs?|s)?\s+and\s+([0-9]+(?:\.[0-9]+)?)|in\s+(?:the\s+)?range\s*\[?([0-9]+(?:\.[0-9]+)?)\s*[,–-]\s*([0-9]+(?:\.[0-9]+)?)\]?)\s*(?:seconds?|secs?|s)\b`)
	widthRangePattern         = regexp.MustCompile(`(?i)\bwidth\s+(?:must\s+be|should\s+be)\s+between\s+(\d+)\s*(?:px|pixels?)?\s+and\s+(\d+)\s*(?:px|pixels?)`)
	heightRangePattern        = regexp.MustCompile(`(?i)\bheight\s+(?:must\s+be|should\s+be)\s+between\s+(\d+)\s*(?:px|pixels?)?\s+and\s+(\d+)\s*(?:px|pixels?)`)
	aspectRangePattern        = regexp.MustCompile(`(?i)aspect(?:\s*ratio)?\s+(?:must\s+be|should\s+be)\s+between\s+(\d+(?:\.\d+)?)\s+and\s+(\d+(?:\.\d+)?)`)
	pixelRangePattern         = regexp.MustCompile(`(?i)(?:pixel(?:s)?(?:\s+count)?|total\s+pixels)\s+(?:must\s+be|should\s+be)\s+between\s+(\d+)\s+and\s+(\d+)`)
	requestTooLargePattern    = regexp.MustCompile(`(?i)(?:request\s+(?:body|entity|payload)|payload)\s+(?:is\s+)?too\s+large|(?:request|payload).{0,24}(?:exceeds?|larger than)`)
	singleFileTooLargePattern = regexp.MustCompile(`(?i)(?:file|image|video|audio)\s+too\s+large|(?:file|image|video|audio).{0,24}(?:exceeds?|larger than)\s+\d+`)
)

func (f Failure) ErrorCode() string {
	if f.Category == "" {
		return string(CategoryUnknown)
	}
	return string(f.Category)
}

func (f Failure) UserMessage() string {
	reason, action := f.displayCopy()
	message := joinSentences(reason, action)
	if ids := f.debugIDLine(); ids != "" {
		message = joinSentences(message, ids)
	}
	return message
}

func (f Failure) IsModeration() bool {
	return f.Category == CategoryModerationInput || f.Category == CategoryModerationReference || f.Category == CategoryModerationOutput
}

func (f Failure) BlocksAutomaticRetry() bool {
	_, preparation := referencePreparationCopies[f.ProviderCode]
	if f.Uncertain || preparation {
		return true
	}
	// 审核失败禁止原样重发；关键词识别出审核只会更保守，这里按显示分类判断。
	if f.IsModeration() {
		return true
	}
	return !errorCatalog.Categories[f.Policy()].AutoRetry
}

func (f Failure) displayCopy() (string, string) {
	if strings.TrimSpace(f.Reason) != "" {
		return strings.TrimSpace(f.Reason), strings.TrimSpace(f.Action)
	}
	if copyText, ok := codeCopy(f.ProviderCode, f.Category); ok {
		return copyText.Reason, copyText.Action
	}
	copyText := categoryCopies[f.Category]
	if copyText.Reason == "" {
		copyText = categoryCopies[CategoryUnknown]
	}
	return copyText.Reason, copyText.Action
}

// ForAssistant corrects the display of older model-access errors and keeps
// specific provider advice when the parameter failure is genuine.
func (f Failure) ForAssistant() Failure {
	if f.Category != CategoryInvalidParams {
		return f
	}
	if category, ok := categoryFromProviderMessage(f.ProviderMessage, true); ok && category == CategoryPermission {
		f.Category = category
		f.Reason, f.Action = categoryCopies[category].Reason, categoryCopies[category].Action
	} else if f.Action == categoryCopies[CategoryInvalidParams].Action {
		f.Action = "请检查助手模型、输入内容和工具支持情况"
	}
	return f
}

func (f Failure) debugIDLine() string {
	parts := make([]string, 0, 2)
	if id := sanitizeDebugID(f.TaskID); id != "" {
		parts = append(parts, "任务 "+id)
	}
	if id := sanitizeDebugID(f.RequestID); id != "" {
		parts = append(parts, "请求 "+id)
	}
	if len(parts) == 0 {
		return ""
	}
	return "排查编号：" + strings.Join(parts, " · ")
}

func joinSentences(parts ...string) string {
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		part = strings.TrimRight(part, "。.;；")
		out = append(out, part)
	}
	if len(out) == 0 {
		return categoryCopies[CategoryUnknown].Reason + "。" + categoryCopies[CategoryUnknown].Action + "。"
	}
	if len(out) == 1 {
		return out[0]
	}
	return strings.Join(out, "。") + "。"
}

func sanitizeDebugID(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || utf8.RuneCountInString(value) > maxDebugIDRunes {
		return ""
	}
	if !safeIDPattern.MatchString(value) || unsafeIDPattern.MatchString(value) {
		return ""
	}
	return value
}

func (e HTTPError) Error() string {
	return ClassifyHTTP(e.StatusCode, e.Status, e.Body).UserMessage()
}

func (e PayloadError) Error() string {
	if strings.TrimSpace(e.message) != "" {
		return e.message
	}
	return ClassifyText(e.raw).UserMessage()
}

func ClassifyHTTP(status int, statusText string, body string) Failure {
	failure := classifyHTTP(status, body, true)
	if failure.Category == CategoryUnknown || !keywordsMayApply(body) {
		return failure
	}
	failure.PolicyCategory = classifyHTTP(status, body, false).Category
	return failure
}

// keywordsMayApply 只在上游原话命中字典关键词时才需要第二次（无关键词）归类。
func keywordsMayApply(body string) bool {
	fields := extractProviderFields(body)
	_, ok := keywordCategory(firstNonEmpty(fields.Message, body))
	return ok
}

func classifyHTTP(status int, body string, keywords bool) Failure {
	fields := extractProviderFields(body)
	if GatewayQueueFull(status, body) {
		entry, fromCode := catalogCode(fields.Code)
		if !fromCode || !entry.Rejected {
			entry, fromCode = errorCatalog.Codes["gateway_queue_full"], false
		}
		return normalizeFailure(Failure{
			Category:        CategoryConcurrency,
			FromCode:        fromCode,
			ProviderCode:    sanitizeProviderCode(fields.Code),
			ProviderMessage: sanitizeProviderText(fields.Message),
			RequestID:       sanitizeDebugID(fields.RequestID),
			HTTPStatus:      status,
			Reason:          entry.Reason,
			Action:          entry.Action,
		})
	}
	if _, persisted := persistedReferencePreparationFailure(firstNonEmpty(fields.Message, body)); persisted {
		// Only the typed transport boundary may attest an unsent request. A
		// provider response cannot grant that proof by echoing our saved copy.
		return normalizeFailure(Failure{Category: CategorySubmissionUncertain, HTTPStatus: status, ProviderCode: sanitizeProviderCode(fields.Code)})
	}
	failure := classifyText(body, keywords)
	// This boundary handles provider responses, not local filesystem errors.
	if failure.Category == CategoryLocalDiskFull || failure.Category == CategoryLocalCredential {
		failure = Failure{Category: CategoryUnknown}
	}
	failure.HTTPStatus = status
	// Reservation failures also use HTTP 503; only explicit funding rejection identifies caller quota.
	if status == 402 && failure.ProviderCode == "video_reservation_failed" && strings.HasPrefix(failure.ProviderMessage, "insufficient balance for this video request") {
		failure.Category = CategoryQuotaUser
		failure.FromCode = true
		failure.Reason, failure.Action = "", ""
	}
	if failure.Category != CategoryUnknown && !failure.FromCode && ((status != 0 && !trustProviderMessageStatus(status)) || (htmlBodyPattern.MatchString(strings.TrimSpace(body)) && status >= 400)) {
		failure.Category = CategoryUnknown
		failure.Reason = ""
		failure.Action = ""
	}
	if failure.Category == CategoryUnknown && !failure.FromCode {
		if category, ok := categoryFromHTTPStatus(status); ok {
			failure.Category = category
			failure.Reason = ""
			failure.Action = ""
			// 400/409/422 只说明上游拒绝了请求，不能证明是参数错误。
			if category == CategoryInvalidParams {
				rejectionFallback(&failure)
			}
		}
	}
	if status == 413 && failure.Category == CategoryInputTooLarge && !singleFileTooLargePattern.MatchString(body) && (failure.Reason == "" || failure.Reason == "参考素材过大") {
		failure.Reason = "整次请求的数据量超过接口上限"
		failure.Action = "请减少参考素材，或改用可公开访问的素材链接后再提交"
	}
	if status == 524 && (failure.Category == CategoryUnknown || failure.Category == CategoryTimeout || failure.Category == CategoryProviderUnavailable || failure.Category == CategoryMalformedResponse) {
		failure.Category = CategoryTimeout
		failure.Uncertain = true
		failure.Reason = "模型服务响应超时，请求可能仍在服务端执行"
		failure.Action = "请先查询原任务或到供应商核对状态，不要立即重新提交"
	}
	return normalizeFailure(failure)
}

func classifyHTTPErrorCause(err error) Failure {
	var httpErr HTTPError
	if errors.As(err, &httpErr) {
		return ClassifyHTTP(httpErr.StatusCode, httpErr.Status, httpErr.Body)
	}
	if err == nil {
		return normalizeFailure(Failure{Category: CategoryUnknown})
	}
	return ClassifyText(err.Error())
}

func ClassifyError(err error) Failure {
	if err == nil {
		return normalizeFailure(Failure{Category: CategoryUnknown})
	}
	var unknown SubmissionUnknownError
	if errors.As(err, &unknown) {
		return normalizeFailure(Failure{Category: CategorySubmissionUncertain, Uncertain: true, Retryable: false})
	}
	if errors.Is(err, context.Canceled) {
		return normalizeFailure(Failure{Category: CategoryCancelled})
	}
	if errors.Is(err, errComfyJobMissing) {
		return normalizeFailure(Failure{Category: CategorySubmissionUncertain, ProviderCode: ComfyJobMissing, Reason: errComfyJobMissing.Error(), Action: "请核对原实例和输出目录，或重新获取结果"})
	}
	var notSent RequestNotSentError
	if errors.As(err, &notSent) {
		return normalizeFailure(Failure{Category: CategoryRequestNotSent})
	}
	var preparation RequestPreparationError
	if errors.As(err, &preparation) {
		var storage ReferenceStoragePreparationError
		if errors.As(preparation.Cause, &storage) {
			failure := normalizeFailure(Failure{Category: CategoryProviderUnavailable, ProviderCode: "reference_media_upload_failed", Reason: "参考素材上传失败，本次尚未开始生成", Action: "请检查对象存储配置和公开读取权限后重试"})
			failure.Retryable = false
			return failure
		}
		failure := classifyHTTPErrorCause(preparation.Cause)
		if failure.Category == CategoryChannelAddress {
			failure.Reason += "，本次请求未发送到模型服务"
			return failure
		}
		if preparation.ChannelConfig {
			return failure
		}
		if failure.ProviderCode == "image_reference_upload_failed" {
			failure.Category = CategoryProviderUnavailable
			failure.Uncertain = false
			failure.Reason = "参考图片上传失败，本次尚未开始生成"
			failure.Action = "请稍后重试"
			failure = normalizeFailure(failure)
			failure.Retryable = false
			return failure
		}
		return normalizeFailure(Failure{Category: CategoryInputInaccessible, Reason: "本次请求在准备时失败，未发送到模型服务", Action: "请检查参考素材和生成参数后重试"})
	}
	if _, echoed := persistedReferencePreparationFailure(err.Error()); echoed {
		return normalizeFailure(Failure{Category: CategorySubmissionUncertain})
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return normalizeFailure(Failure{Category: CategoryTimeout, Uncertain: true, Reason: "模型服务响应超时，请求可能仍在执行", Action: "请先查询原任务，不要立即重新提交"})
	}
	var circuit CircuitOpenError
	if errors.As(err, &circuit) {
		return CircuitOpenFailure()
	}
	var decode ResponseDecodeError
	if errors.As(err, &decode) {
		failure := ClassifyError(decode.Err)
		if failure.Category == CategoryUnknown {
			failure = ClassifyText(decode.Error())
		}
		if failure.Category == CategoryUnknown {
			failure.Category = CategoryMalformedResponse
			failure.Reason = ""
			failure.Action = ""
		}
		return normalizeFailure(failure)
	}
	var pending StatePendingError
	if errors.As(err, &pending) {
		failure := classifyHTTPErrorCause(pending.Cause)
		failure.Category = CategorySubmissionUncertain
		failure.Uncertain = true
		failure.TaskID = firstNonEmpty(failure.TaskID, pending.TaskID)
		failure.Reason = ""
		failure.Action = ""
		return normalizeFailure(failure)
	}
	var httpErr HTTPError
	if errors.As(err, &httpErr) {
		return ClassifyHTTP(httpErr.StatusCode, httpErr.Status, httpErr.Body)
	}
	var payload PayloadError
	if errors.As(err, &payload) {
		raw := firstNonEmpty(payload.raw, payload.message)
		fields := extractProviderFields(raw)
		if _, echoed := persistedReferencePreparationFailure(firstNonEmpty(fields.Message, raw)); echoed {
			return normalizeFailure(Failure{Category: CategorySubmissionUncertain})
		}
		failure := ClassifyText(raw)
		if payload.message != "" && failure.Category == CategoryUnknown && !failure.Structured {
			return ClassifyText(payload.message)
		}
		return failure
	}
	return ClassifyText(err.Error())
}

func ClassifyText(raw string) Failure {
	failure := classifyText(raw, true)
	if failure.Category == CategoryUnknown || !keywordsMayApply(raw) {
		return failure
	}
	failure.PolicyCategory = classifyText(raw, false).Category
	return failure
}

func classifyText(raw string, keywords bool) Failure {
	if failure, ok := persistedReferencePreparationFailure(raw); ok {
		return failure
	}
	if copy, ok := persistedTaskConstraintCopy(raw); ok {
		requestID, taskID := persistedReferenceIDs(raw)
		return normalizeFailure(Failure{Category: CategoryInvalidParams, Reason: copy.Reason, Action: copy.Action, RequestID: requestID, TaskID: taskID})
	}
	failure := Failure{Category: CategoryUnknown}
	text := strings.TrimSpace(raw)
	if text == "" {
		return normalizeFailure(failure)
	}
	if f, ok := persistedModerationCopy(text); ok {
		f.RequestID, f.TaskID = persistedReferenceIDs(text)
		return normalizeFailure(f)
	}
	if copy, ok := referenceDurationCopy(text); ok {
		requestID, taskID := persistedReferenceIDs(text)
		return normalizeFailure(Failure{Category: CategoryInvalidParams, Reason: copy.Reason, Action: copy.Action, RequestID: requestID, TaskID: taskID})
	}
	if copy, ok := referenceMediaConstraintCopy(text); ok {
		requestID, taskID := persistedReferenceIDs(text)
		category := CategoryInvalidParams
		if copy.Action != "" && (strings.Contains(copy.Reason, "过大") || strings.Contains(copy.Action, "压缩")) {
			category = CategoryInputTooLarge
		}
		return normalizeFailure(Failure{Category: category, Reason: copy.Reason, Action: copy.Action, RequestID: requestID, TaskID: taskID})
	}
	if htmlBodyPattern.MatchString(text) {
		if status := extractExplicitHTTPStatus(text); status != 0 {
			return classifyHTTP(status, "", keywords)
		}
		return normalizeFailure(Failure{Category: CategoryMalformedResponse})
	}
	fields := extractProviderFields(text)
	vodText := text
	if fields.hasStructured() || strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
		vodText = fields.Message
	}
	if copy, ok := vodImageErrorCopy(fields.Code, vodText); ok {
		copy.RequestID, copy.TaskID = sanitizeDebugID(fields.RequestID), sanitizeDebugID(fields.TaskID)
		return normalizeFailure(copy)
	}
	// Inspect only the error message, never JSON request echoes or debug fields.
	databaseMessage := text
	if fields.hasStructured() || strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
		databaseMessage = fields.Message
	}
	if localDatabaseErrorPattern.MatchString(databaseMessage) {
		return normalizeFailure(Failure{Category: CategoryLocalStorage, FromCode: true, RequestID: sanitizeDebugID(fields.RequestID), TaskID: sanitizeDebugID(fields.TaskID)})
	}
	if isLocalDiskFullMessage(databaseMessage) {
		return normalizeFailure(Failure{Category: CategoryLocalDiskFull, FromCode: true})
	}
	if fields.hasStructured() {
		if strings.Contains(fields.Message, "暂无可用渠道") || strings.Contains(fields.Message, "无可用渠道") {
			return normalizeFailure(Failure{Category: CategoryProviderUnavailable, Structured: true, ProviderCode: sanitizeProviderCode(fields.Code), ProviderMessage: sanitizeProviderText(fields.Message), RequestID: fields.RequestID})
		}
		if strings.EqualFold(fields.Code, "invalid_reference_audio") {
			copy, _ := referenceAudioCopy(fields.Message, true)
			return normalizeFailure(Failure{Category: CategoryInvalidParams, Reason: copy.Reason, Action: copy.Action, RequestID: fields.RequestID, TaskID: fields.TaskID, ProviderCode: fields.Code, Structured: true, FromCode: true})
		}
		if copy, ok := referenceDurationCopy(fields.Message); ok {
			return normalizeFailure(Failure{Category: CategoryInvalidParams, Reason: copy.Reason, Action: copy.Action, RequestID: fields.RequestID, TaskID: fields.TaskID})
		}
		failure.Structured = true
		failure.ProviderCode = sanitizeProviderCode(fields.Code)
		failure.ProviderMessage = sanitizeProviderText(fields.Message)
		failure.Param = sanitizeProviderCode(fields.Param)
		failure.RequestID = sanitizeDebugID(fields.RequestID)
		failure.TaskID = sanitizeDebugID(fields.TaskID)
		if category, ok := categoryFromProviderCode(fields.Code, fields.Type, fields.Status); ok {
			failure.Category = category
			failure.FromCode = true
			refineInvalidParams(&failure, fields, keywords)
			specializeModeration(&failure, fields)
			specializeThinkingToolChoice(&failure, fields)
			specializeDurationRange(&failure, fields)
			specializeMediaConstraints(&failure, fields)
			return normalizeFailure(failure)
		}
		if category, ok := categoryFromProviderMessage(fields.Message+" "+fields.Type+" "+fields.Status, keywords); ok {
			failure.Category = category
			specializeModeration(&failure, fields)
			specializeThinkingToolChoice(&failure, fields)
			specializeDurationRange(&failure, fields)
			specializeMediaConstraints(&failure, fields)
			return normalizeFailure(failure)
		}
		// JSON request echoes and debug fields are never classification input.
		return normalizeFailure(failure)
	}
	if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
		failure.Structured = true
		return normalizeFailure(failure)
	}
	if copy, ok := outboundPolicyCopy(text); ok {
		requestID, taskID := persistedReferenceIDs(text)
		return normalizeFailure(Failure{Category: CategoryChannelAddress, Reason: copy.Reason, Action: copy.Action,
			Structured: true, RequestID: requestID, TaskID: taskID, HTTPStatus: extractExplicitHTTPStatus(text)})
	}
	if matched := matchPersistedCategory(text); matched != CategoryUnknown {
		failure.Category = matched
		failure.FromCode = true
		if matched == CategoryTimeout || matched == CategoryDownloadFailed || matched == CategorySubmissionUncertain {
			failure.Uncertain = true
		}
		return normalizeFailure(failure)
	}
	if isMalformedText(text) {
		failure.Category = CategoryMalformedResponse
		return normalizeFailure(failure)
	}
	if category, ok := categoryFromProviderMessage(text, keywords); ok {
		failure.Category = category
		failure.Structured = true
		specializeModeration(&failure, extractedFields{Message: text})
		specializeThinkingToolChoice(&failure, extractedFields{Message: text})
		specializeDurationRange(&failure, extractedFields{Message: text})
		specializeMediaConstraints(&failure, extractedFields{Message: text})
		if status := extractExplicitHTTPStatus(text); status != 0 {
			failure.HTTPStatus = status
		}
		return normalizeFailure(failure)
	}
	if isNetworkText(text) {
		failure.Category = CategoryNetwork
		return normalizeFailure(failure)
	}
	if isDownloadText(text) {
		failure.Category = CategoryDownloadFailed
		failure.Uncertain = true
		return normalizeFailure(failure)
	}
	if isCancelledText(text) {
		failure.Category = CategoryCancelled
		return normalizeFailure(failure)
	}
	if isResultsMissingText(text) {
		failure.Category = CategoryResultsMissing
		return normalizeFailure(failure)
	}
	if status := extractExplicitHTTPStatus(text); status != 0 {
		return classifyHTTP(status, "", keywords)
	}
	if looksLikeUserFacingChinese(text) {
		failure.Reason = sanitizeProviderText(text)
		failure.Action = ""
	}
	return normalizeFailure(failure)
}

func ClassifyAppError(status int, code int, reason string, message string) Failure {
	failure := ClassifyHTTP(status, "", firstNonEmpty(message, reason))
	if !failure.Structured && !failure.FromCode {
		category, matched := categoryFromProviderCode(reason)
		switch code {
		case 40301:
			category, matched = CategoryQuotaUnknown, true
		case 42901:
			category, matched = CategoryThrottled, true
		}
		if matched {
			failure.Category = category
			failure.FromCode = true
			failure.Reason, failure.Action = "", ""
		}
	}
	return normalizeFailure(failure)
}

func isLocalDiskFullMessage(message string) bool {
	text := strings.ToLower(message)
	local := strings.Contains(text, "write local resource") || strings.Contains(text, "生成内容写入资源存储失败") || strings.Contains(text, "database or disk is full") || strings.Contains(text, "本地磁盘空间不足")
	full := strings.Contains(text, "no space left on device") || strings.Contains(text, "not enough space on the disk") || strings.Contains(text, "disk full") || strings.Contains(text, "database or disk is full") || strings.Contains(text, "本地磁盘空间不足")
	return local && full
}

func WithDownloadFailure(failure Failure, taskID string) Failure {
	if failure.Category == CategoryLocalDiskFull || failure.Category == CategoryLocalCredential || failure.Category == CategoryLocalStorage {
		failure.TaskID = firstNonEmpty(failure.TaskID, taskID)
		return normalizeFailure(failure)
	}
	if failure.Category == CategoryAuth || failure.Category == CategoryPermission || failure.IsModeration() || failure.Category == CategoryInvalidParams || failure.Category == CategoryDeliveryFailed {
		failure.TaskID = firstNonEmpty(failure.TaskID, taskID)
		return normalizeFailure(failure)
	}
	failure.Category = CategoryDownloadFailed
	failure.Uncertain = true
	failure.Reason = ""
	failure.Action = ""
	failure.TaskID = firstNonEmpty(failure.TaskID, taskID)
	return normalizeFailure(failure)
}

func WithConcurrencyFailure(failure Failure) Failure {
	if failure.Structured && failure.Category != CategoryUnknown {
		return failure
	}
	failure.Category = CategoryConcurrency
	failure.Reason = ""
	failure.Action = ""
	return normalizeFailure(failure)
}

func CircuitOpenFailure() Failure {
	return normalizeFailure(Failure{
		Category: CategoryProviderUnavailable,
		Reason:   "当前渠道连续失败，已暂时熔断",
		Action:   "请稍后重试",
	})
}

type extractedFields struct {
	ParsedJSON bool
	Code       string
	Type       string
	Status     string
	Message    string
	Param      string
	RequestID  string
	TaskID     string
}

var gatewayQueueFullPattern = regexp.MustCompile(`(?i)\b(queue is full|queue full|please retry later|try again later)\b`)

// GatewayQueueFull reports a 503 whose body explicitly says the gateway's
// queue rejected the request before creating work. It never matches a body
// that carries an upstream task ID, so an accepted job cannot be resent.
func GatewayQueueFull(status int, body string) bool {
	if status != http.StatusServiceUnavailable || htmlBodyPattern.MatchString(strings.TrimSpace(body)) {
		return false
	}
	fields := extractProviderFields(body)
	if fields.TaskID != "" || strings.Contains(body, "upstream_task_id:") {
		return false
	}
	entry, ok := catalogCode(fields.Code)
	return ok && entry.Rejected && entry.Category == CategoryConcurrency || gatewayQueueFullPattern.MatchString(firstNonEmpty(fields.Message, body))
}

func (f extractedFields) hasStructured() bool {
	return f.ParsedJSON || f.Code != "" || f.Type != "" || f.Message != "" || f.Status != "" || f.RequestID != "" || f.TaskID != ""
}

func extractProviderFields(raw string) extractedFields {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > maxJSONExtractBytes {
		return extractedFields{}
	}
	// The gateway appends a public request ID outside its JSON error envelope.
	// Strip only that exact suffix; arbitrary trailing text is not trusted JSON.
	suffix := regexp.MustCompile(`(?i)\s*\(request id:\s*([A-Za-z0-9._:-]{6,127})\)\s*$`).FindStringSubmatchIndex(raw)
	requestID := ""
	if suffix != nil {
		requestID = raw[suffix[2]:suffix[3]]
		raw = strings.TrimSpace(raw[:suffix[0]])
	}
	if fields, ok := fieldsFromJSON([]byte(raw)); ok {
		if fields.RequestID == "" {
			fields.RequestID = requestID
		}
		return fields
	}
	for start := 0; start < len(raw); {
		index := strings.Index(raw[start:], "{")
		if index < 0 {
			break
		}
		absolute := start + index
		if fields, ok := fieldsFromJSON([]byte(raw[absolute:])); ok {
			if fields.RequestID == "" {
				fields.RequestID = requestID
			}
			return fields
		}
		start = absolute + 1
	}
	return extractedFields{}
}

func fieldsFromJSON(data []byte) (extractedFields, bool) {
	data = bytesTrimSpace(data)
	if len(data) == 0 || data[0] != '{' {
		return extractedFields{}, false
	}
	var payload map[string]any
	if json.Unmarshal(data, &payload) != nil {
		return extractedFields{}, false
	}
	fields := walkProviderFields(payload, 0)
	fields.ParsedJSON = true
	return fields, true
}

func walkProviderFields(payload map[string]any, depth int) extractedFields {
	fields := extractedFields{}
	if payload == nil || depth > maxWalkDepth {
		return fields
	}
	fields.Code = firstNonEmpty(fields.Code, allowlistedString(payload["code"]))
	fields.Type = firstNonEmpty(fields.Type, allowlistedString(payload["type"]))
	fields.Status = firstNonEmpty(fields.Status, allowlistedString(payload["status"]))
	fields.Message = firstNonEmpty(fields.Message, allowlistedString(payload["message"]), allowlistedString(payload["msg"]), allowlistedString(payload["detail"]))
	if value, ok := payload["error"].(string); ok {
		fields.Message = firstNonEmpty(fields.Message, value)
	}
	fields.Param = firstNonEmpty(fields.Param, allowlistedString(payload["param"]), allowlistedString(payload["parameter"]))
	fields.RequestID = firstNonEmpty(fields.RequestID, allowlistedString(payload["request_id"]), allowlistedString(payload["requestId"]), allowlistedString(payload["request-id"]))
	fields.TaskID = firstNonEmpty(fields.TaskID, allowlistedString(payload["task_id"]), allowlistedString(payload["taskId"]))
	if code, message, ok := miniMaxBaseRespFailure(payload); ok {
		fields.Code = firstNonEmpty(fields.Code, code)
		fields.Message = firstNonEmpty(fields.Message, message)
	}
	if nested := mapValue(payload["error"]); nested != nil {
		child := walkProviderFields(nested, depth+1)
		fields = mergeExtracted(child, fields)
	}
	if nested := mapValue(payload["data"]); nested != nil {
		child := walkProviderFields(nested, depth+1)
		fields = mergeExtracted(child, fields)
	}
	if nested := mapValue(payload["output"]); nested != nil {
		child := walkProviderFields(nested, depth+1)
		fields = mergeExtracted(child, fields)
	}
	if nested := mapValue(payload["promptFeedback"]); nested != nil {
		if reason := allowlistedString(nested["blockReason"]); reason != "" {
			fields.Code = firstNonEmpty(fields.Code, reason)
			fields.Message = firstNonEmpty(fields.Message, "blocked by content safety policy")
		}
	}
	// Gateways may wrap original error JSON inside message. Stay within the
	// allowlisted error fields and depth bound; keep authoritative outer codes.
	outerCategory, outerKnown := categoryFromProviderCode(fields.Code, fields.Type, fields.Status)
	if !outerKnown {
		for _, value := range []string{fields.Code, fields.Status} {
			if status, err := strconv.Atoi(value); err == nil {
				if category, ok := categoryFromHTTPStatus(status); ok {
					outerCategory, outerKnown = category, true
					break
				}
			}
		}
	}
	if genericProviderCode(fields.Code) && (!outerKnown || outerCategory == CategoryInvalidParams || outerCategory == CategoryUnknown) && strings.HasPrefix(strings.TrimSpace(fields.Message), "{") {
		var nested map[string]any
		if json.Unmarshal([]byte(fields.Message), &nested) == nil {
			child := walkProviderFields(nested, depth+1)
			if child.Code != "" || child.Message != "" {
				child.RequestID = firstNonEmpty(fields.RequestID, child.RequestID)
				child.TaskID = firstNonEmpty(fields.TaskID, child.TaskID)
				fields = mergeExtracted(child, fields)
			}
		}
	}
	return fields
}

func mergeExtracted(primary extractedFields, fallback extractedFields) extractedFields {
	return extractedFields{
		Code:      firstNonEmpty(primary.Code, fallback.Code),
		Type:      firstNonEmpty(primary.Type, fallback.Type),
		Status:    firstNonEmpty(primary.Status, fallback.Status),
		Message:   firstNonEmpty(primary.Message, fallback.Message),
		Param:     firstNonEmpty(primary.Param, fallback.Param),
		RequestID: firstNonEmpty(primary.RequestID, fallback.RequestID),
		TaskID:    firstNonEmpty(primary.TaskID, fallback.TaskID),
	}
}

func allowlistedString(value any) string {
	switch current := value.(type) {
	case string:
		return strings.TrimSpace(current)
	case json.Number:
		return strings.TrimSpace(current.String())
	case float64:
		if current == 0 {
			return ""
		}
		return strings.TrimSpace(strconvTrimFloat(current))
	case int:
		if current == 0 {
			return ""
		}
		return fmt.Sprintf("%d", current)
	case int64:
		if current == 0 {
			return ""
		}
		return fmt.Sprintf("%d", current)
	default:
		return ""
	}
}

func strconvTrimFloat(value float64) string {
	if value == float64(int64(value)) {
		return fmt.Sprintf("%d", int64(value))
	}
	return strings.TrimSpace(fmt.Sprintf("%g", value))
}

func mapValue(value any) map[string]any {
	current, _ := value.(map[string]any)
	return current
}

func bytesTrimSpace(data []byte) []byte {
	return []byte(strings.TrimSpace(string(data)))
}

func categoryFromProviderCode(values ...string) (FailureCategory, bool) {
	for _, value := range values {
		normalized := normalizeCode(value)
		if normalized == "" || normalized == "0" || normalized == "success" || normalized == "succeeded" || normalized == "ok" {
			continue
		}
		if _, ok := categoryCopies[FailureCategory(normalized)]; ok {
			return FailureCategory(normalized), true
		}
		if category, ok := providerCodeCategories[normalized]; ok {
			return category, true
		}
		if f, ok := moderationErrorCopy(normalized, ""); ok {
			return f.Category, true
		}
		if normalized == "sensitivecontentdetected" || strings.HasPrefix(normalized, "sensitivecontentdetected.") {
			return CategoryModerationInput, true
		}
		if strings.Contains(normalized, "content_filter") || strings.Contains(normalized, "contentpolicy") || strings.Contains(normalized, "datainspection") || strings.Contains(normalized, "sensitive_words") {
			return CategoryModerationInput, true
		}
		if strings.Contains(normalized, "insufficient") && (strings.Contains(normalized, "quota") || strings.Contains(normalized, "balance")) {
			return CategoryQuotaUnknown, true
		}
		if strings.Contains(normalized, "rate_limit") || strings.Contains(normalized, "throttl") {
			return CategoryThrottled, true
		}
		if strings.Contains(normalized, "context_length") || strings.Contains(normalized, "max_tokens") {
			return CategoryContextTooLong, true
		}
		if strings.Contains(normalized, "model_not") || strings.Contains(normalized, "invalid_model") {
			return CategoryModelMissing, true
		}
		if strings.Contains(normalized, "auth") && (strings.Contains(normalized, "invalid") || strings.Contains(normalized, "fail") || strings.Contains(normalized, "unauth")) {
			return CategoryAuth, true
		}
		if strings.Contains(normalized, "permission") || strings.Contains(normalized, "forbidden") {
			return CategoryPermission, true
		}
	}
	return "", false
}

func categoryFromProviderMessage(raw string, keywords bool) (FailureCategory, bool) {
	normalized := strings.ToLower(strings.TrimSpace(promptEchoPattern.ReplaceAllString(raw, "")))
	if _, ok := taskConstraintCopy(normalized); ok {
		return CategoryInvalidParams, true
	}
	if normalized == "" {
		return "", false
	}
	// 字典关键词优先：新的上游说法只需在 error_catalog.json 里加一行。
	if keywords {
		if category, ok := keywordCategory(normalized); ok {
			return category, true
		}
	}
	if f, ok := moderationErrorCopy("", normalized); ok {
		return f.Category, true
	}
	switch {
	case durationRangePattern.MatchString(normalized),
		widthRangePattern.MatchString(normalized),
		heightRangePattern.MatchString(normalized),
		aspectRangePattern.MatchString(normalized),
		pixelRangePattern.MatchString(normalized):
		return CategoryInvalidParams, true
	case requestTooLargePattern.MatchString(normalized) || singleFileTooLargePattern.MatchString(normalized) || strings.HasPrefix(normalized, "整次请求的数据量超过接口上限"):
		return CategoryInputTooLarge, true
	case strings.Contains(normalized, "thinking") && strings.Contains(normalized, "tool_choice"),
		strings.Contains(normalized, "reasoning") && strings.Contains(normalized, "tool_choice"),
		strings.Contains(normalized, "tool_choice") && (strings.Contains(normalized, "not support") || strings.Contains(normalized, "unsupported")):
		return CategoryInvalidParams, true
	case containsContentSafety(normalized):
		return moderationCategoryFromMessage(normalized), true
	case strings.Contains(normalized, "insufficient_quota") || ((strings.Contains(normalized, "quota") || strings.Contains(normalized, "balance") || strings.Contains(normalized, "额度") || strings.Contains(normalized, "余额") || strings.Contains(normalized, "欠费")) && !strings.Contains(normalized, "rate")):
		if strings.Contains(normalized, "arrearage") || strings.Contains(normalized, "billing_hard_limit") || strings.Contains(normalized, "供应商") {
			return CategoryQuotaUpstream, true
		}
		return CategoryQuotaUnknown, true
	case strings.Contains(normalized, "rate limit") || strings.Contains(normalized, "too many requests") || strings.Contains(normalized, "throttl") || strings.Contains(normalized, "频繁"):
		return CategoryThrottled, true
	case strings.Contains(normalized, "context length") || strings.Contains(normalized, "maximum context") || strings.Contains(normalized, "too many tokens") || strings.Contains(normalized, "max_tokens") || strings.Contains(normalized, "长度") && (strings.Contains(normalized, "最大") || strings.Contains(normalized, "超出")):
		return CategoryContextTooLong, true
	case strings.Contains(normalized, "model_not_found") || strings.Contains(normalized, "model not found") || strings.Contains(normalized, "does not exist") && strings.Contains(normalized, "model") || strings.Contains(normalized, "模型不存在") || strings.Contains(normalized, "模型或模型接口不存在"):
		return CategoryModelMissing, true
	case strings.Contains(normalized, "invalid api key") || strings.Contains(normalized, "incorrect api key") || strings.Contains(normalized, "authentication") || strings.Contains(normalized, "unauthorized") || strings.Contains(normalized, "鉴权失败"):
		return CategoryAuth, true
	case strings.Contains(normalized, "permission") && (strings.Contains(normalized, "denied") || strings.Contains(normalized, "model") || strings.Contains(normalized, "access")):
		return CategoryPermission, true
	case strings.Contains(normalized, "url error") || strings.Contains(normalized, "failed to download") || strings.Contains(normalized, "cannot fetch") || strings.Contains(normalized, "invalid image url") || strings.Contains(normalized, "无法读取"):
		return CategoryInputInaccessible, true
	case strings.Contains(normalized, "too large") || strings.Contains(normalized, "payload too large") || strings.Contains(normalized, "file size") || strings.Contains(normalized, "过大"):
		return CategoryInputTooLarge, true
	case strings.Contains(normalized, "invalid") || strings.Contains(normalized, "parameter") || strings.Contains(normalized, "argument") || strings.Contains(normalized, "请检查模型和参数"):
		return CategoryInvalidParams, true
	}
	return "", false
}

func containsContentSafety(normalized string) bool {
	if strings.Contains(normalized, "flagged by a content checker") {
		return true
	}
	if strings.Contains(normalized, "rejected by the safety system") || strings.Contains(normalized, "rejected as a result of our safety system") || strings.Contains(normalized, "rejected as a result of the safety system") || strings.Contains(normalized, "contentmoderationfailed") || strings.Contains(normalized, "invalidparameter.voilationcontent") || strings.Contains(normalized, "invalidparameter.violationcontent") || strings.Contains(normalized, "上游内容安全策略") {
		return true
	}
	if strings.Contains(normalized, "sensitive_words_detected") || strings.Contains(normalized, "content policy") || strings.Contains(normalized, "content safety") || strings.Contains(normalized, "safety policy") || strings.Contains(normalized, "data inspection") || strings.Contains(normalized, "prohibited_content") || strings.Contains(normalized, "内容安全审核") || strings.Contains(normalized, "内容审核未通过") {
		return true
	}
	if strings.Contains(normalized, "moderation") || strings.Contains(normalized, "blocked by") && (strings.Contains(normalized, "safety") || strings.Contains(normalized, "policy") || strings.Contains(normalized, "content")) {
		return true
	}
	if strings.Contains(normalized, "safety") && (strings.Contains(normalized, "blocked") || strings.Contains(normalized, "violat") || strings.Contains(normalized, "filter")) {
		return true
	}
	return false
}

func moderationCategoryFromMessage(normalized string) FailureCategory {
	if strings.Contains(normalized, "output") && (strings.Contains(normalized, "image") || strings.Contains(normalized, "video") || strings.Contains(normalized, "result")) || strings.Contains(normalized, "生成结果") {
		return CategoryModerationOutput
	}
	if strings.Contains(normalized, "reference image") || strings.Contains(normalized, "input image") || strings.Contains(normalized, "参考图") || strings.Contains(normalized, "参考图片") {
		return CategoryModerationReference
	}
	return CategoryModerationInput
}

func specializeModeration(failure *Failure, fields extractedFields) {
	if f, ok := persistedModerationCopy(fields.Message); ok && (failure.Category == f.Category || (genericProviderCode(fields.Code) && (failure.Category == CategoryUnknown || failure.Category == CategoryInvalidParams))) {
		failure.Category, failure.Reason, failure.Action = f.Category, f.Reason, f.Action
		requestID, taskID := persistedReferenceIDs(fields.Message)
		failure.RequestID = firstNonEmpty(failure.RequestID, requestID)
		failure.TaskID = firstNonEmpty(failure.TaskID, taskID)
		return
	}
	if failure.RequestID == "" {
		if m := regexp.MustCompile(`(?i)\brequest\s*id:\s*([A-Za-z0-9_-]{6,127})\b`).FindStringSubmatch(sanitizeProviderText(fields.Message)); len(m) == 2 {
			failure.RequestID = sanitizeDebugID(m[1])
		}
	}
	if failure.IsModeration() || ((failure.Category == CategoryUnknown || failure.Category == CategoryInvalidParams) && genericProviderCode(fields.Code)) {
		if f, ok := moderationErrorCopy(fields.Code, sanitizeProviderText(fields.Message)); ok {
			failure.Category, failure.Reason, failure.Action = f.Category, f.Reason, f.Action
			return
		}
	}
	if !failure.IsModeration() {
		return
	}
	for _, code := range []string{fields.Code, fields.Type, fields.Status} {
		if _, ok := categoryCopies[FailureCategory(normalizeCode(code))]; ok {
			return
		}
		// 字典已声明具体审核方向的错误码，不再按正文改判。
		if entry, ok := catalogCode(code); ok && entry.Category == failure.Category {
			return
		}
	}
	// 字典关键词同样已经给出方向。
	if category, ok := keywordCategory(fields.Message); ok && category == failure.Category {
		return
	}
	normalized := strings.ToLower(fields.Message + " " + fields.Code)
	if (strings.Contains(normalized, "prompt") || strings.Contains(normalized, "提示词")) && (strings.Contains(normalized, "reference image") || strings.Contains(normalized, "input image") || strings.Contains(normalized, "参考")) {
		failure.Category = CategoryModerationInput
		failure.Reason = "提示词或参考素材未通过内容安全审核"
		failure.Action = "请调整提示词或参考素材后重新生成"
		return
	}
	failure.Category = moderationCategoryFromMessage(normalized)
}

func genericProviderCode(code string) bool {
	switch normalizeCode(code) {
	case "", "unknown", "failed", "badrequest", "api_error", "upstream_error", "upstream_rejected", "invalid_request", "invalid_request_error", "invalid_parameter", "invalidparameter", "invalid_argument":
		return true
	}
	return catalogGenericCode(code) || regexp.MustCompile(`^\d{3}$`).MatchString(code)
}

func refineInvalidParams(failure *Failure, fields extractedFields, keywords bool) {
	if genericProviderCode(fields.Code) && (failure.Category == CategoryUnknown || failure.Category == CategoryInvalidParams) {
		if category, ok := categoryFromProviderMessage(fields.Message, keywords); ok {
			failure.Category = category
		}
	}
	if failure.Category != CategoryInvalidParams {
		return
	}
	if category, ok := categoryFromProviderMessage(fields.Message, keywords); ok {
		switch category {
		case CategoryContextTooLong, CategoryInputInaccessible, CategoryInputTooLarge, CategoryModelMissing:
			failure.Category = category
		}
	}
}

func specializeThinkingToolChoice(failure *Failure, fields extractedFields) {
	if failure.Category != CategoryInvalidParams {
		return
	}
	normalized := strings.ToLower(fields.Message + " " + fields.Code)
	if ((strings.Contains(normalized, "thinking") || strings.Contains(normalized, "reasoning")) && strings.Contains(normalized, "tool_choice")) || (strings.Contains(normalized, "tool_choice") && (strings.Contains(normalized, "not support") || strings.Contains(normalized, "unsupported"))) {
		failure.Category = CategoryInvalidParams
		failure.Reason = "当前模型为思考或推理模式，不支持强制工具调用"
		failure.Action = "请改用自动工具选择或更换非思考模式模型"
	}
}

func referenceDurationCopy(text string) (categoryCopy, bool) {
	if copy, ok := referenceAudioCopy(text, false); ok {
		return copy, true
	}
	if m := regexp.MustCompile(`^第 (\d+) 段参考(音频|视频)时长为 (\d+(?:\.\d+)?) 秒[，。]需要 (\d+(?:\.\d+)?)–(\d+(?:\.\d+)?) 秒`).FindStringSubmatch(text); len(m) == 6 {
		return categoryCopy{Reason: fmt.Sprintf("第 %s 段参考%s时长为 %s 秒", m[1], m[2], m[3]), Action: fmt.Sprintf("需要 %s–%s 秒；请裁剪或更换这段素材后再提交", m[4], m[5])}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) 段参考(音频|视频)的时长无法读取`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: fmt.Sprintf("第 %s 段参考%s的时长无法读取", m[1], m[2]), Action: "请重新导入素材后再提交"}, true
	}
	if m := regexp.MustCompile(`^参考素材时长不符合模型要求。请检查每段参考音频和视频，将不符合要求的素材调整为 (\d+(?:\.\d+)?)–(\d+(?:\.\d+)?) 秒`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: "参考素材时长不符合模型要求", Action: fmt.Sprintf("请检查每段参考音频和视频，将不符合要求的素材调整为 %s–%s 秒后重新提交", m[1], m[2])}, true
	}
	return categoryCopy{}, false
}

func specializeMediaConstraints(failure *Failure, fields extractedFields) {
	if failure.Category != CategoryUnknown && failure.Category != CategoryInvalidParams && failure.Category != CategoryInputTooLarge && failure.Category != CategoryInputInaccessible {
		return
	}
	message := promptEchoPattern.ReplaceAllString(fields.Message, "")
	if failure.Category == CategoryInvalidParams || failure.Category == CategoryUnknown {
		if copy, ok := persistedTaskConstraintCopy(message); ok {
			failure.Category, failure.Reason, failure.Action = CategoryInvalidParams, copy.Reason, copy.Action
			requestID, taskID := persistedReferenceIDs(message)
			if failure.RequestID == "" {
				failure.RequestID = requestID
			}
			if failure.TaskID == "" {
				failure.TaskID = taskID
			}
			return
		}
		if copy, ok := taskConstraintCopy(fields.Code + " " + message); ok {
			failure.Category, failure.Reason, failure.Action = CategoryInvalidParams, copy.Reason, copy.Action
			return
		}
	}
	if copy, ok := referenceMediaConstraintCopy(message); ok {
		if strings.Contains(copy.Reason, "过大") {
			failure.Category = CategoryInputTooLarge
		} else {
			failure.Category = CategoryInvalidParams
		}
		failure.Reason = copy.Reason
		failure.Action = copy.Action
		return
	}
	if match := heightRangePattern.FindStringSubmatch(message); len(match) == 3 {
		failure.Category = CategoryInvalidParams
		failure.Reason = "参考素材高度不符合模型要求"
		failure.Action = fmt.Sprintf("请将高度调整为 %s–%s 像素后重新提交", match[1], match[2])
		return
	}
	if match := widthRangePattern.FindStringSubmatch(message); len(match) == 3 {
		failure.Category = CategoryInvalidParams
		failure.Reason = "参考素材宽度不符合模型要求"
		failure.Action = fmt.Sprintf("请将宽度调整为 %s–%s 像素后重新提交", match[1], match[2])
		return
	}
	if match := aspectRangePattern.FindStringSubmatch(message); len(match) == 3 {
		failure.Category = CategoryInvalidParams
		failure.Reason = "参考素材宽高比不符合模型要求"
		failure.Action = fmt.Sprintf("请将宽高比调整为 %s–%s 后重新提交", match[1], match[2])
		return
	}
	if match := pixelRangePattern.FindStringSubmatch(message); len(match) == 3 {
		failure.Category = CategoryInvalidParams
		failure.Reason = "参考素材像素总量不符合模型要求"
		failure.Action = fmt.Sprintf("请将参考素材的宽×高调整到 %s–%s 像素；修改生成分辨率不会改变参考素材", match[1], match[2])
		return
	}
	if requestTooLargePattern.MatchString(message) || strings.EqualFold(fields.Code, "video_request_body_too_large") || strings.HasPrefix(message, "整次请求的数据量超过接口上限") {
		failure.Category = CategoryInputTooLarge
		failure.Reason = "整次请求的数据量超过接口上限"
		failure.Action = "请减少参考素材，或改用可公开访问的素材链接后再提交"
		return
	}
	if singleFileTooLargePattern.MatchString(message) {
		failure.Category = CategoryInputTooLarge
		failure.Reason = "单个参考文件过大"
		failure.Action = "请压缩或更换该素材后再提交"
	}
}

func referenceMediaConstraintCopy(text string) (categoryCopy, bool) {
	if strings.HasPrefix(text, "当前渠道需要在线素材链接：") {
		reason, action, _ := strings.Cut(text, "。")
		return categoryCopy{Reason: reason, Action: action}, true
	}
	if strings.Contains(text, "当前模型协议要求公网素材地址") || strings.Contains(text, "当前 JSON 视频协议的参考素材不能使用内嵌数据") {
		return categoryCopy{Reason: "当前渠道暂不支持直接使用本地素材", Action: "请使用可访问的 HTTPS 素材链接，或选择支持本地素材的渠道"}, true
	}
	if strings.HasPrefix(text, "当前渠道暂不支持直接使用本地素材") {
		return categoryCopy{Reason: "当前渠道暂不支持直接使用本地素材", Action: "请使用可访问的 HTTPS 素材链接，或选择支持本地素材的渠道"}, true
	}
	if m := regexp.MustCompile(`^(当前模型(?:暂不支持参考(?:图片|视频|音频)|最多支持 \d+ 个参考(?:图片|视频|音频)))[，。](请[^\n]+)`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: m[1], Action: m[2]}, true
	}
	text = strings.SplitN(text, "。排查编号：", 2)[0]
	if m := regexp.MustCompile(`^(第 \d+ 个参考视频帧率无法读取)`).FindStringSubmatch(text); len(m) == 2 {
		return categoryCopy{Reason: m[1], Action: "请重新导出 MP4/MOV 视频后上传，确保文件完整且包含有效的视频轨"}, true
	}
	if m := regexp.MustCompile(`^(第 \d+ 个参考视频平均帧率为 \d+(?:\.\d+)? FPS)[，。](?:需要 |请将参考视频重新导出为 )(\d+)–(\d+) FPS`).FindStringSubmatch(text); len(m) == 4 {
		return categoryCopy{Reason: m[1], Action: "请将参考视频重新导出为 " + m[2] + "–" + m[3] + " FPS 后再提交"}, true
	}
	if m := regexp.MustCompile(`(?i)^(?:素材转换失败:\s*)?(?:frame rate|framerate|fps) must be between (\d+(?:\.\d+)?)\s*(?:fps)? and (\d+(?:\.\d+)?)[.\s]*$`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: "参考视频帧率不符合要求", Action: "请将参考视频重新导出为 " + m[1] + "–" + m[2] + " FPS 后再提交"}, true
	}
	if strings.HasPrefix(text, "参考视频帧率不符合要求。请将参考视频重新导出为 ") {
		parts := strings.SplitN(text, "。", 2)
		return categoryCopy{Reason: parts[0], Action: parts[1]}, true
	}
	if regexp.MustCompile(`(?i)^(?:(?:素材转换失败:\s*)?(?:unsupported (?:video |audio )?codec|(?:video |audio )?codec (?:is )?not supported)[.\s]*$|参考素材编码不受当前模型支持。)`).MatchString(text) {
		return categoryCopy{Reason: "参考素材编码不受当前模型支持", Action: "请将视频重新导出为常见的 H.264 MP4，音频重新导出为 MP3 或 WAV 后替换素材；只修改文件后缀无效"}, true
	}
	if regexp.MustCompile(`(?i)^(?:asset (?:is )?(?:not ready|still processing)[.\s]*$|参考素材仍在处理中。)`).MatchString(text) {
		return categoryCopy{Reason: "参考素材仍在处理中", Action: "请在素材库确认处理完成后再生成，不要重复上传或反复提交"}, true
	}
	if regexp.MustCompile(`(?i)^(?:asset (?:access denied|permission denied|forbidden)[.\s]*$|无权访问参考素材。)`).MatchString(text) {
		return categoryCopy{Reason: "无权访问参考素材", Action: "请使用上传该素材的账号与渠道，或重新上传原文件；检查素材权限，无需修改提示词"}, true
	}
	if m := regexp.MustCompile(`^(参考素材像素总量不符合模型要求)。((?:请将参考素材的宽×高调整到) \d+–\d+ 像素[^{}]*)$`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: m[1], Action: m[2]}, true
	}

	if m := regexp.MustCompile(`^(第 \d+ 个参考视频(?:无法读取|格式或地址不支持|文件过大|尺寸为 \d+×\d+|时长为 \d+(?:\.\d+)? 秒|像素总量为 \d+（\d+×\d+）))[。]([^{}]+)$`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: m[1], Action: m[2]}, true
	}

	if m := regexp.MustCompile(`^参考素材(宽度|高度|宽高比)不符合模型要求。请将(?:宽度|高度|宽高比)调整为 (\d+(?:\.\d+)?)–(\d+(?:\.\d+)?)( 像素| )后重新提交`).FindStringSubmatch(text); len(m) == 5 {
		return categoryCopy{Reason: "参考素材" + m[1] + "不符合模型要求", Action: "请将" + m[1] + "调整为 " + m[2] + "–" + m[3] + m[4] + "后重新提交"}, true
	}
	if m := regexp.MustCompile(`^(第 \d+ 个参考视频时长为 \d+(?:\.\d+)? 秒)，需要 (\d+)–(\d+) 秒`).FindStringSubmatch(text); len(m) == 4 {
		return categoryCopy{Reason: m[1], Action: "请将这段参考视频裁剪或更换为 " + m[2] + "–" + m[3] + " 秒"}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) 个参考视频[：:]?(?:参考视频)?(?:尺寸|时长)?(?:下载失败|无法读取|无法完整读取|数据无法读取|分段读取失败|在读取期间发生变化|时长无法读取|尺寸无法读取)`).FindStringSubmatch(text); len(m) == 2 {
		return categoryCopy{Reason: "第 " + m[1] + " 个参考视频无法读取", Action: "请检查素材链接，或重新导出 MP4/MOV 文件后导入"}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) 个参考视频[：:]?(?:参考视频)?需使用`).FindStringSubmatch(text); len(m) == 2 {
		return categoryCopy{Reason: "第 " + m[1] + " 个参考视频格式或地址不支持", Action: "请导入 MP4/MOV 文件，或使用可公开访问的 HTTP/HTTPS 视频链接"}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) 个参考视频[：:]?(?:参考视频)?文件不能超过 (\d+)MB`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: "第 " + m[1] + " 个参考视频文件过大", Action: "请压缩至 " + m[2] + "MB 以内或更换素材"}, true
	}
	if m := regexp.MustCompile(`^(第 \d+ 个参考视频尺寸为 \d+×\d+)，需要宽高均在 (\d+)–(\d+) 像素之间`).FindStringSubmatch(text); len(m) == 4 {
		return categoryCopy{Reason: m[1], Action: "请将这段参考视频的宽和高均调整到 " + m[2] + "–" + m[3] + " 像素"}, true
	}
	if m := regexp.MustCompile(`^(第 \d+ (?:张|个|段)参考(?:图|视频|音频)(?:宽度|高度|宽高比|时长)为 \d+(?:\.\d+)?(?: 像素| 秒)?)[，。]需要 ((?:至少|不超过) \d+(?:\.\d+)?(?: 像素| 秒)?)`).FindStringSubmatch(text); len(m) == 3 {
		action := "请调整尺寸或更换后再提交"
		if strings.Contains(m[1], "时长") {
			action = "请裁剪或更换这段素材后再提交"
		}
		return categoryCopy{Reason: m[1], Action: "需要 " + m[2] + "；" + action}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) (张|个|段)参考(图|视频|音频)(宽度|高度)为 (\d+) 像素[，。]需要 (\d+)–(\d+) 像素`).FindStringSubmatch(text); len(m) == 8 {
		return categoryCopy{Reason: fmt.Sprintf("第 %s %s参考%s%s为 %s 像素", m[1], m[2], m[3], m[4], m[5]), Action: fmt.Sprintf("需要 %s–%s 像素；请调整尺寸或更换后再提交", m[6], m[7])}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) (张|个|段)参考(图|视频|音频)宽高比为 (\d+(?:\.\d+)?)[，。]需要 (\d+(?:\.\d+)?)–(\d+(?:\.\d+)?)`).FindStringSubmatch(text); len(m) == 7 {
		return categoryCopy{Reason: fmt.Sprintf("第 %s %s参考%s宽高比为 %s", m[1], m[2], m[3], m[4]), Action: fmt.Sprintf("需要 %s–%s；请调整尺寸或更换后再提交", m[5], m[6])}, true
	}
	if m := regexp.MustCompile(`^(第 \d+ (?:张|个|段)参考(?:图|视频|音频)像素总量为 \d+（\d+×\d+）)，需要 ([^；]+) 像素`).FindStringSubmatch(text); len(m) == 3 {
		return categoryCopy{Reason: m[1], Action: fmt.Sprintf("需要 %s 像素；请调整这份素材的尺寸或更换原文件，修改生成分辨率不会改变参考素材", m[2])}, true
	}
	if m := regexp.MustCompile(`^(第 \d+ 个参考视频尺寸无法读取)`).FindStringSubmatch(text); len(m) == 2 {
		return categoryCopy{Reason: m[1], Action: "请重新导出 MP4/MOV 后导入"}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) (张|个|段)参考(图|视频|音频)像素总量`).FindStringSubmatch(text); len(m) == 4 {
		return categoryCopy{Reason: fmt.Sprintf("第 %s %s参考%s像素总量不符合当前模型要求", m[1], m[2], m[3]), Action: "请调整尺寸或更换后再提交"}, true
	}
	if m := regexp.MustCompile(`^第 (\d+) (张|个|段)参考(图|视频|音频)文件过大[，。]当前模型单文件上限为 ([^；;]+)`).FindStringSubmatch(text); len(m) == 5 {
		return categoryCopy{Reason: fmt.Sprintf("第 %s %s参考%s文件过大", m[1], m[2], m[3]), Action: fmt.Sprintf("当前模型单文件上限为 %s；请压缩或更换后再提交", m[4])}, true
	}
	if strings.HasPrefix(text, "整次请求的参考素材合计过大") {
		return categoryCopy{Reason: "整次请求的参考素材合计过大", Action: "请减少素材后再提交"}, true
	}
	return categoryCopy{}, false
}

func specializeDurationRange(failure *Failure, fields extractedFields) {
	if failure.Category != CategoryInvalidParams {
		return
	}
	// Only a provider's explicit numeric range with units becomes advice. Prompt
	// echoes are excluded so user input cannot invent a model constraint.
	message := promptEchoPattern.ReplaceAllString(fields.Message, "")
	match := durationRangePattern.FindStringSubmatch(message)
	if len(match) != 5 {
		return
	}
	minimum, maximum := firstNonEmpty(match[1], match[3]), firstNonEmpty(match[2], match[4])
	minValue, minErr := strconv.ParseFloat(minimum, 64)
	maxValue, maxErr := strconv.ParseFloat(maximum, 64)
	if minErr != nil || maxErr != nil || minValue < 0 || minValue >= maxValue || maxValue > 86400 {
		return
	}
	failure.Reason = "视频时长不符合模型要求"
	failure.Action = fmt.Sprintf("请将时长调整为 %s–%s 秒后重试", minimum, maximum)
	if strings.Contains(message, "素材") || strings.Contains(strings.ToLower(message), "reference") || strings.Contains(strings.ToLower(message), "audio") {
		failure.Reason = "参考素材时长不符合模型要求"
		failure.Action = fmt.Sprintf("请检查每段参考音频和视频，将不符合要求的素材调整为 %s–%s 秒后重新提交", minimum, maximum)
	}
}

func trustProviderMessageStatus(status int) bool {
	if status >= 200 && status < 300 {
		return true
	}
	switch status {
	case http.StatusBadRequest, http.StatusPaymentRequired, http.StatusConflict, http.StatusRequestEntityTooLarge, http.StatusUnprocessableEntity, http.StatusTooManyRequests, 451:
		return true
	}
	return false
}

func categoryFromHTTPStatus(status int) (FailureCategory, bool) {
	switch status {
	case http.StatusUnauthorized:
		return CategoryAuth, true
	case http.StatusForbidden:
		return CategoryPermission, true
	case http.StatusPaymentRequired:
		return CategoryQuotaUnknown, true
	case http.StatusNotFound:
		return CategoryModelMissing, true
	case http.StatusRequestTimeout, http.StatusGatewayTimeout, 524:
		return CategoryTimeout, true
	case http.StatusConflict:
		return CategoryInvalidParams, true
	case http.StatusRequestEntityTooLarge:
		return CategoryInputTooLarge, true
	case http.StatusUnprocessableEntity, http.StatusBadRequest:
		return CategoryInvalidParams, true
	case http.StatusTooManyRequests:
		return CategoryThrottled, true
	case http.StatusInternalServerError, http.StatusBadGateway, http.StatusServiceUnavailable:
		return CategoryProviderUnavailable, true
	}
	if status >= 500 {
		return CategoryProviderUnavailable, true
	}
	return CategoryUnknown, status != 0
}

func extractExplicitHTTPStatus(raw string) int {
	for _, pattern := range []*regexp.Regexp{httpStatusPattern, wrappedHTTPStatusPattern} {
		match := pattern.FindStringSubmatch(raw)
		if len(match) < 2 {
			continue
		}
		status := 0
		for _, digit := range match[1] {
			status = status*10 + int(digit-'0')
		}
		if status >= 400 && status <= 599 {
			return status
		}
	}
	return 0
}

func isNetworkText(value string) bool {
	return regexp.MustCompile(`(?i)\b(?:dial tcp|connection refused|connection reset|forcibly closed by the remote host|software caused connection abort|connection was aborted by the software in your host machine|wsaeconnreset|wsaeconnaborted|no such host|i/o timeout|network error|failed to fetch|fetch failed|socket hang up|econnrefused|econnreset|etimedout|连接模型服务失败)\b`).MatchString(value)
}

// Only canonical local error sentences qualify, after structured upstream errors
// have been classified. Request echoes must never become local policy failures.
func outboundPolicyCopy(message string) (categoryCopy, bool) {
	message, _, _ = strings.Cut(strings.TrimSpace(message), "。")
	switch message {
	case "不允许访问链路本地、未指定或组播地址":
		return categoryCopy{
			Reason: "模型服务地址被出站安全策略拦截",
			Action: "该地址属于链路本地或云主机元数据网段，允许列表也不能放行。请改用回环或局域网地址",
		}, true
	case "不允许访问本机或内网地址", "不允许访问本机、内网或链路本地地址", "不允许访问保留地址或特殊用途地址":
		return categoryCopy{
			Reason: "模型服务地址被出站安全策略拦截",
			Action: "请检查渠道服务地址、DNS 和代理设置。如需连接可信的本地或内网服务，请联系管理员仅将该主机加入允许列表后重启服务",
		}, true
	case "外部服务域名解析失败", "外部服务域名没有可用地址":
		return categoryCopy{
			Reason: "模型服务域名解析失败",
			Action: "请检查渠道服务地址中的域名是否正确，并确认运行 Vetra 的设备能够正常联网和解析该域名",
		}, true
	}
	return categoryCopy{}, false
}

func isMalformedText(value string) bool {
	return regexp.MustCompile(`(?i)(?:接口返回非 JSON|没有返回有效 JSON|invalid character|unexpected end of json|<!doctype|<html)`).MatchString(value)
}

func isDownloadText(value string) bool {
	return strings.Contains(value, "视频结果下载失败") || strings.Contains(value, "下载失败") && strings.Contains(value, "结果")
}

func isCancelledText(value string) bool {
	return strings.Contains(value, "任务已取消") || strings.Contains(value, "请求已取消") || strings.Contains(strings.ToLower(value), "context canceled")
}

func isResultsMissingText(value string) bool {
	return strings.Contains(value, "没有返回图片") || strings.Contains(value, "没有返回视频") || strings.Contains(value, "没有可用结果") || strings.Contains(value, "接口没有返回")
}

func matchPersistedCategory(text string) FailureCategory {
	if strings.HasPrefix(text, "当前账号额度不足") {
		return CategoryQuotaUser
	}
	if strings.HasPrefix(text, "提示词或参考素材未通过内容安全审核") {
		return CategoryModerationInput
	}
	if strings.HasPrefix(text, "视频时长不符合模型要求") {
		return CategoryInvalidParams
	}
	for category, copyText := range categoryCopies {
		if category == CategoryUnknown {
			continue
		}
		if strings.HasPrefix(text, copyText.Reason) {
			return category
		}
	}
	if strings.Contains(text, "真人形象") {
		return CategoryModerationReference
	}
	if strings.Contains(text, "不支持强制工具调用") {
		return CategoryInvalidParams
	}
	if strings.Contains(text, "可能仍在服务端执行") || strings.Contains(text, "请勿立即重试") {
		return CategoryTimeout
	}
	return CategoryUnknown
}

func looksLikeUserFacingChinese(value string) bool {
	for _, r := range value {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func normalizeCode(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	value = strings.ReplaceAll(value, "-", "_")
	value = strings.ReplaceAll(value, " ", "_")
	return value
}

func sanitizeProviderCode(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if !providerCodePattern.MatchString(value) || utf8.RuneCountInString(value) > maxProviderCodeRunes {
		return ""
	}
	normalized := normalizeCode(value)
	if _, ok := providerCodeCategories[normalized]; ok {
		return value
	}
	if _, ok := categoryCopies[FailureCategory(normalized)]; ok {
		return value
	}
	if unsafeIDPattern.MatchString(value) {
		return ""
	}
	return value
}

func sanitizeProviderText(value string) string {
	value = html.UnescapeString(strings.TrimSpace(value))
	if value == "" {
		return ""
	}
	if htmlBodyPattern.MatchString(value) {
		return ""
	}
	value = urlPattern.ReplaceAllString(value, "")
	value = signedQueryPattern.ReplaceAllString(value, "")
	value = credentialHeaderPattern.ReplaceAllString(value, "[已隐藏]")
	value = secretPattern.ReplaceAllString(value, "")
	value = promptEchoPattern.ReplaceAllString(value, "[已隐藏]")
	value = strings.Join(strings.Fields(value), " ")
	if strings.HasPrefix(value, "{") || strings.HasPrefix(value, "<") {
		return ""
	}
	return truncateRunes(value, maxSanitizedRunes)
}

// ProviderErrorDetail exposes only a sanitized error message, never a response
// object, request echo, HTML page or unrecognized JSON fragment.
func ProviderErrorDetail(raw string) string {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(raw, "data:") || strings.HasPrefix(raw, "event:") {
		return ""
	}
	fields := extractProviderFields(raw)
	if fields.Message != "" {
		return sanitizeProviderText(fields.Message)
	}
	if fields.ParsedJSON || strings.HasPrefix(raw, "{") || strings.HasPrefix(raw, "[") {
		return ""
	}
	return sanitizeProviderText(raw)
}

func applyRetryable(failure *Failure) {
	failure.Retryable = errorCatalog.Categories[failure.Policy()].Retryable && !failure.Uncertain
}

func normalizeFailure(failure Failure) Failure {
	if failure.Category == "" {
		failure.Category = CategoryUnknown
	}
	if failure.IsModeration() {
		failure.Retryable = false
	}
	if failure.Category == CategorySubmissionUncertain {
		failure.Uncertain = true
	}
	applyRetryable(&failure)
	reason, action := failure.displayCopy()
	failure.Reason = reason
	failure.Action = action
	return failure
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func truncateRunes(value string, limit int) string {
	if limit <= 0 || value == "" {
		return ""
	}
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}
