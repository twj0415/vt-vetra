package generation

import (
	"strings"
	"testing"
)

func TestErrorCatalogMatchesGoCategories(t *testing.T) {
	declared := []FailureCategory{
		CategoryAuth, CategoryPermission, CategoryQuotaUser, CategoryQuotaUpstream, CategoryQuotaUnknown, CategoryQuotaLimit,
		CategoryModerationInput, CategoryModerationReference, CategoryModerationOutput, CategoryInvalidParams,
		CategoryLocalStorage, CategoryLocalDiskFull, CategoryLocalCredential, CategoryContextTooLong, CategoryInputInaccessible,
		CategoryInputTooLarge, CategoryModelMissing, CategoryThrottled, CategoryConcurrency, CategoryProviderUnavailable,
		CategoryNetwork, CategoryChannelAddress, CategoryRequestNotSent, CategoryTimeout, CategorySubmissionUncertain, CategoryAsyncFailed,
		CategoryCancelled, CategoryPartialSuccess, CategoryDownloadFailed, CategoryDeliveryFailed, CategoryResultsMissing,
		CategoryMalformedResponse, CategoryUnknown,
	}
	for _, category := range declared {
		if _, ok := errorCatalog.Categories[category]; !ok {
			t.Fatalf("error_catalog.json is missing Go category %q", category)
		}
	}
}

func TestErrorCatalogRejectsInvalidEntries(t *testing.T) {
	cases := map[string]string{
		"unknown category": `{"categories":{"unknown":{"reason":"生成失败","action":"x"}},"codes":{"foo":{"category":"bar"}}}`,
		"not normalized":   `{"categories":{"unknown":{"reason":"生成失败","action":"x"}},"codes":{"Foo-Bar":{"category":"unknown"}}}`,
		"half copy":        `{"categories":{"unknown":{"reason":"生成失败","action":"x"}},"codes":{"foo":{"category":"unknown","reason":"r"}}}`,
		"missing unknown":  `{"categories":{"auth":{"reason":"r","action":"a"}},"codes":{}}`,
	}
	for name, raw := range cases {
		t.Run(name, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Fatal("invalid catalog was accepted")
				}
			}()
			loadErrorCatalog([]byte(raw))
		})
	}
}

// 新增错误码只需在 JSON 里加一行：归类、专属文案与“上游明确拒绝”都由字典生效。
func TestErrorCatalogCodeCopyAndRejection(t *testing.T) {
	failure := ClassifyHTTP(400, "", `{"error":{"code":"video_queue_full"}}`)
	if failure.Category != CategoryConcurrency || failure.Reason != "视频生成服务队列已满" || !strings.Contains(failure.Action, "没有创建任务") {
		t.Fatalf("code copy not applied: %+v", failure)
	}
	if !SafeRouteRejection(HTTPError{StatusCode: 503, Body: `{"error":{"code":"model_not_found"}}`}) {
		t.Fatal("catalog rejected code did not prove non-submission")
	}
	// 准备失败文案只证明本地未提交，上游响应携带同名代码不能借用。
	upstream := ClassifyHTTP(400, "", `{"error":{"code":"image_reference_upload_failed"}}`)
	if strings.Contains(upstream.Reason, "尚未开始生成") {
		t.Fatalf("provider response borrowed local preparation copy: %+v", upstream)
	}
}

// 字典里的每个错误码在后端都必须归到声明的分类；前端由 generation-error.test.ts 做同样检查。
func TestErrorCatalogCodesClassifyAsDeclared(t *testing.T) {
	for code, entry := range errorCatalog.Codes {
		if entry.Generic || entry.Category == CategoryLocalDiskFull || entry.Category == CategoryLocalCredential {
			continue // 通用包装码不归类；本地失败只认本地 API 的 reason，上游同名代码不可信。
		}
		failure := ClassifyHTTP(400, "", `{"error":{"code":"`+code+`","message":"opaque provider message"}}`)
		if failure.Category != entry.Category {
			t.Errorf("%s: got %s, want %s", code, failure.Category, entry.Category)
		}
	}
}

// Gemini 被拦截时没有错误体，只有 promptFeedback.blockReason 或 candidates[].finishReason。
func TestGeminiBlockReasonsUseCatalogCopy(t *testing.T) {
	cases := []struct {
		payload  map[string]interface{}
		category FailureCategory
		contains string
	}{
		{map[string]interface{}{"promptFeedback": map[string]interface{}{"blockReason": "SAFETY"}}, CategoryModerationInput, "内容安全审核"},
		{map[string]interface{}{"candidates": []interface{}{map[string]interface{}{"finishReason": "IMAGE_SAFETY"}}}, CategoryModerationOutput, "生成结果"},
		{map[string]interface{}{"candidates": []interface{}{map[string]interface{}{"finishReason": "RECITATION"}}}, CategoryModerationOutput, "版权"},
		{map[string]interface{}{"candidates": []interface{}{map[string]interface{}{"finishReason": "NO_IMAGE"}}}, CategoryResultsMissing, "没有生成图片"},
	}
	for _, tc := range cases {
		_, err := GeminiImageDataURLs(tc.payload)
		failure := ClassifyError(err)
		if failure.Category != tc.category || !strings.Contains(failure.UserMessage(), tc.contains) || strings.Contains(failure.UserMessage(), "blocked") {
			t.Errorf("%v: %+v / %s", tc.payload, failure, failure.UserMessage())
		}
	}
	_, err := GeminiImageDataURLs(map[string]interface{}{"candidates": []interface{}{map[string]interface{}{"finishReason": "STOP"}}})
	if err == nil || !strings.Contains(err.Error(), "没有返回图片") {
		t.Fatalf("normal stop without image changed meaning: %v", err)
	}
}

// MiniMax 的业务错误在 HTTP 200 的 base_resp 里；数字码加前缀后查字典。
func TestMiniMaxBaseRespUsesPrefixedCatalogCodes(t *testing.T) {
	body := `{"task_id":"","base_resp":{"status_code":1008,"status_msg":"insufficient balance"}}`
	if code, _, failed := ResponseBusinessFailure([]byte(body)); !failed || code != "minimax:1008" {
		t.Fatalf("base_resp failure not detected: %q %v", code, failed)
	}
	failure := ClassifyHTTP(200, "", body)
	if failure.Category != CategoryQuotaUpstream || failure.Reason != "MiniMax 账户余额不足" {
		t.Fatalf("minimax code not classified: %+v", failure)
	}
	if _, _, failed := ResponseBusinessFailure([]byte(`{"task_id":"t1","base_resp":{"status_code":0,"status_msg":"success"}}`)); failed {
		t.Fatal("successful base_resp treated as failure")
	}
	// 未登记的数字码仍保持未知，不按其他供应商的同号含义猜测。
	if got := ClassifyHTTP(200, "", `{"base_resp":{"status_code":1301,"status_msg":"x"}}`).Category; got != CategoryUnknown {
		t.Fatalf("unregistered minimax code guessed as %s", got)
	}
}

// 通用包装码只说明“上游报错了”：按上游原话里的关键词归类；没有命中时，
// 只凭 HTTP 400 不能断定是参数错误，用中性兜底文案。
func TestGenericCodesFallThroughToKeywordsThenNeutralCopy(t *testing.T) {
	screenshot := ClassifyHTTP(400, "", `{"error":{"code":"GPT_IMAGE_UPSTREAM_ERROR","message":"非常抱歉，生成的图片可能违反了我们的内容政策。如果你认为此判断有误，请重试或修改提示语。"}}`)
	if screenshot.Category != CategoryModerationOutput || !screenshot.IsModeration() || screenshot.ProviderMessage == "" {
		t.Fatalf("screenshot rejection was not recognised as output moderation: %+v", screenshot)
	}
	unknown := ClassifyHTTP(400, "", `{"error":{"code":"GPT_IMAGE_UPSTREAM_ERROR","message":"something nobody registered"}}`)
	if unknown.Reason != errorCatalog.Fallback.Reason || strings.Contains(unknown.UserMessage(), "尺寸") {
		t.Fatalf("bare HTTP 400 claimed a parameter cause: %+v", unknown)
	}
	for _, code := range []string{"upstream_error", "upstream_rejected", "bad_response_status_code"} {
		if failure := ClassifyHTTP(503, "", `{"error":{"code":"`+code+`"}}`); failure.FromCode {
			t.Errorf("generic code %s was treated as a classification: %+v", code, failure)
		}
	}
}

// 本地准备失败落库后仍能被识别为“确认未发出”，上游同名代码不能借用。
func TestPreparationFailureBasisIsLocal(t *testing.T) {
	for code, copy := range referencePreparationCopies {
		local := normalizeFailure(Failure{Category: CategoryProviderUnavailable, ProviderCode: code, Reason: copy.reason, Action: copy.action, FromCode: true}).ToTaskFailure()
		if local.Basis != "local" || local.Reason != copy.reason {
			t.Fatalf("%s: preparation failure lost its local basis: %+v", code, local)
		}
		upstream := ClassifyHTTP(400, "", `{"error":{"code":"`+code+`"}}`).ToTaskFailure()
		if upstream.Basis == "local" {
			t.Fatalf("%s: upstream echo was stored as local preparation: %+v", code, upstream)
		}
	}
}

// 关键词只改变显示分类；提交、重试判断用的 Policy() 与不加关键词时完全一致。
func TestKeywordsNeverChangePolicyCategory(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
	}{
		{400, `{"error":{"code":"GPT_IMAGE_UPSTREAM_ERROR","message":"非常抱歉，生成的图片可能违反了关于裸露、色情或情色内容的防护限制。"}}`},
		{400, `{"error":{"code":"upstream_error","message":"您的请求包含敏感内容"}}`},
		{503, `{"error":{"code":"upstream_error","message":"生成的图片可能违反了内容政策"}}`},
		{200, `{"error":{"message":"检测到违禁词"}}`},
	} {
		withKeywords := ClassifyHTTP(tc.status, "", tc.body)
		without := classifyHTTP(tc.status, tc.body, false)
		if withKeywords.Policy() != without.Category {
			t.Errorf("%d %s: policy=%s want %s (display %s)", tc.status, tc.body, withKeywords.Policy(), without.Category, withKeywords.Category)
		}
		if withKeywords.Uncertain != without.Uncertain {
			t.Errorf("%d %s: keywords changed submission certainty", tc.status, tc.body)
		}
		// 审核类只会更保守：显示为审核时一律禁止原样重发。
		if withKeywords.IsModeration() && !withKeywords.BlocksAutomaticRetry() {
			t.Errorf("%d %s: keyword moderation allowed automatic retry", tc.status, tc.body)
		}
	}
	// 错误码或固定规则得出的分类不受影响：不额外记录 PolicyCategory。
	if f := ClassifyHTTP(400, "", `{"error":{"code":"content_policy_violation"}}`); f.PolicyCategory != "" || f.BasedOnKeyword() {
		t.Fatalf("code-based classification recorded a policy override: %+v", f)
	}
}
