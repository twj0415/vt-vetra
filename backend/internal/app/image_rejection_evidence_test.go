package app

import (
	"context"
	"errors"
	"infinite-canvas/backend/internal/model"
	"net/http"
	"testing"

	"infinite-canvas/backend/internal/generation"
)

func TestCompleteHTTPRejectionEvidence(t *testing.T) {
	for _, tc := range []struct {
		name     string
		err      error
		rejected bool
	}{
		{"input-moderation", providerHTTPError{StatusCode: 400, Body: `{"error":{"code":"InputTextSensitiveContentDetected","message":"The request failed because the input text may contain sensitive information."}}`}, true},
		{"invalid-params", providerHTTPError{StatusCode: 400, Body: `{"error":{"message":"invalid size"}}`}, true},
		{"unprocessable-input", providerHTTPError{StatusCode: 422, Body: `{"error":{"code":"invalid_request"}}`}, true},
		{"response-lost", generation.SubmissionUnknownError{Cause: providerHTTPError{StatusCode: 400}}, false},
		{"recovery", imageRecoveryError{providerHTTPError{StatusCode: 400}}, false},
		{"transport-text", errors.New("HTTP 400"), false},
		{"pending", providerHTTPError{StatusCode: 400, Body: `{"error":{"code":"image_submission_pending"}}`}, false},
		{"task-created", providerHTTPError{StatusCode: 400, Body: `{"task_id":"existing-task","error":{"code":"invalid_request"}}`}, false},
		{"id-created", providerHTTPError{StatusCode: 400, Body: `{"id":"existing-task","error":{"code":"invalid_request"}}`}, false},
		{"nested-id-created", providerHTTPError{StatusCode: 400, Body: `{"data":{"id":"existing-task"},"error":{"code":"invalid_request"}}`}, false},
		{"supplier-task", providerHTTPError{StatusCode: 400, Body: `{"error":{"code":"vod_image_invalid_params","message":"bad input (upstream_task_id: accepted-task)"}}`}, false},
		{"output-moderation", providerHTTPError{StatusCode: 400, Body: `{"error":{"code":"OutputImageSensitiveContentDetected"}}`}, false},
		// 通用包装码 + 上游原话关键词：归类变细为“结果未过审核”，提交证据仍是完整的 400 拒绝。
		{"keyword-output-moderation", providerHTTPError{StatusCode: 400, Body: `{"error":{"code":"GPT_IMAGE_UPSTREAM_ERROR","message":"非常抱歉，生成的图片可能违反了关于裸露、色情或情色内容的防护限制。"}}`}, true},
		{"keyword-output-moderation-with-task", providerHTTPError{StatusCode: 400, Body: `{"task_id":"existing-task","error":{"code":"GPT_IMAGE_UPSTREAM_ERROR","message":"非常抱歉，生成的图片可能违反了内容政策。"}}`}, false},
		{"replayed", providerHTTPError{StatusCode: 400, IdempotencyReplayed: true}, false},
		{"timeout", providerHTTPError{StatusCode: 408}, false},
		{"conflict", providerHTTPError{StatusCode: 409}, false},
		{"expired", providerHTTPError{StatusCode: 410}, false},
		{"server-error", providerHTTPError{StatusCode: 500}, false},
		{"model-rejected", providerHTTPError{StatusCode: 503, Body: `{"error":{"code":"model_not_found","message":"No available channel"}}`}, true},
		{"model-rejected-with-task", providerHTTPError{StatusCode: 503, Body: `{"data":{"id":"existing-task"},"error":{"code":"model_not_found"}}`}, false},
		{"model-rejected-replayed", providerHTTPError{StatusCode: 503, IdempotencyReplayed: true, Body: `{"error":{"code":"model_not_found"}}`}, false},
		{"unstructured-model-error", providerHTTPError{StatusCode: 503, Body: `model not found`}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := definiteImageInputRejection(tc.err); got != tc.rejected {
				t.Fatalf("rejection=%v want=%v", got, tc.rejected)
			}
		})
	}
}

// 截图里的真实报错：网关通用包装码 + 中文审核原话，HTTP 400、没有任务编号。
// 完整走一遍图片提交执行器，最终必须是“结果未过审核”，不能变成“提交待确认”。
func TestImageKeywordOutputModerationIsNotSubmissionUncertain(t *testing.T) {
	s, _, task, row, _ := imageSubmissionFixture(t, false)
	attempt, err := s.repo.LatestRouteAttempt(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	body := `{"error":{"code":"GPT_IMAGE_UPSTREAM_ERROR","message":"非常抱歉，生成的图片可能违反了关于裸露、色情或情色内容的防护限制。如果你认为此判断有误，请重试或修改提示语。"}}`
	executor := newTaskRouteExecutor(s)
	adapter := executor.port.(taskRouteServiceAdapter)
	adapter.process = func(ctx context.Context, current model.Task) (map[string]interface{}, []map[string]interface{}, error) {
		_, _, err := s.sendImageSubmissionWith(ctx, current, row, func(_ *http.Request, admit func() error) ([]byte, string, error) {
			if err := admit(); err != nil {
				return nil, "", err
			}
			return nil, "", providerHTTPError{StatusCode: 400, Body: body}
		}, noImageWait)
		return nil, nil, err
	}
	executor.port = adapter
	result, err := executor.execute(context.Background(), &task, attempt)
	if err != nil || result.err == nil {
		t.Fatalf("execution=%+v err=%v", result, err)
	}
	stored := structuredTaskFailure("任务失败", result.err)
	if isImageRecoveryError(result.err) || stored.Category != string(generation.CategoryModerationOutput) || stored.Uncertain || stored.ProviderMessage == "" {
		t.Fatalf("keyword output moderation became uncertain: recovery=%v stored=%+v", isImageRecoveryError(result.err), stored)
	}
}
