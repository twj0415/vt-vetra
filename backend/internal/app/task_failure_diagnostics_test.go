package app

import (
	"context"
	"errors"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestTaskFailureDiagnosticsChannelAddress(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	s, db := newTimelineTaskTestService(t)
	s.mode = serviceModeLocal
	task := model.Task{
		ID: "blocked-channel", UserID: "user", Type: "canvas_image", Status: model.TaskStatusRunning,
		Attempts: 1, Stage: "正在连接上游",
		InputJSON: `{"mode":"image","prompt":"test","config":{"baseUrl":"https://127.0.1.1/v1","interfaceType":"agnes-image","model":"agnes-image-2.0-flash"}}`,
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	attempt, err := s.beginTaskRouteAttempt(&task)
	if err != nil {
		t.Fatal(err)
	}
	result, err := s.routeExecutor().execute(context.Background(), &task, attempt)
	if err != nil || result.err == nil {
		t.Fatalf("route error = %v, task error = %v", err, result.err)
	}
	if attempt.DispatchState != "rejected_no_job" || attempt.FailureCode != "request_not_sent" {
		t.Errorf("blocked address produced %s/%s: %v", attempt.DispatchState, attempt.FailureCode, result.err)
	}
	if err := s.terminalCoordinator().handleExecutionFailure(&task, result.err, false, false); err != result.err {
		t.Fatalf("terminal error: %v", err)
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	summary := taskSummaryForOutput(*stored)
	if summary.ErrorCode != "channel_address" || !strings.Contains(summary.Error, "未发送到模型服务") || stored.Stage == "submission_unknown" || stored.Failure == nil || stored.Failure.HTTPStatus != 0 {
		t.Fatalf("unexpected channel failure: %s / %s / %s", stored.Stage, summary.ErrorCode, summary.Error)
	}
	if d := summary.FailureDiagnostics; d == nil || d.Source != "local_validation" || d.Stage != "校验模型服务地址" || d.HTTPStatus != 0 || len(d.Requests) != 0 {
		t.Fatalf("unexpected channel diagnostics: %+v", d)
	}
}

func TestTaskFailureDiagnosticsPreserveLocalConstraint(t *testing.T) {
	task := &model.Task{ID: "task-local", Stage: "校验参考图"}
	captureTaskFailureDiagnostics(task, BadAuthRequest("当前图片模型最多支持 2 张参考图"), "unknown")
	d := taskSummaryForOutput(*task).FailureDiagnostics
	if d == nil || d.Source != "local_validation" || d.Summary != "当前图片模型最多支持 2 张参考图" || d.ProviderCode != "" || d.CapturedAt == "" {
		t.Fatalf("diagnostics = %+v", d)
	}
}

func TestTaskFailureDiagnosticsDiskFullStage(t *testing.T) {
	task := &model.Task{ID: "task_12345678", Stage: "处理中"}
	captureTaskFailureDiagnostics(task, errors.New("生成内容写入资源存储失败：write local resource: no space left on device"), "local_result")
	d := task.FailureDiagnostics
	if d == nil || d.Source != "local_result" || d.Stage != "保存生成结果（磁盘空间不足）" || !strings.Contains(d.Summary, "no space left on device") {
		t.Fatalf("lost storage stage: %#v", d)
	}
}

func TestTaskFailureDiagnosticsPreserveHTTPHeaderAndRedact(t *testing.T) {
	task := &model.Task{ID: "task-http", Stage: "正在生成"}
	err := providerHTTPError{StatusCode: 400, RequestID: "req-header-123", Body: `{"error":{"code":"invalid_size","param":"size","message":"size must be 1024x1024; Authorization: Bearer PRIVATE credential"}}`}
	captureTaskFailureDiagnostics(task, err, "unknown")
	d := taskForOutput(*task).FailureDiagnostics
	if d.Source != "upstream_http" || d.HTTPStatus != 400 || d.RequestID != "req-header-123" || d.ProviderCode != "invalid_size" || d.Param != "size" || !strings.Contains(d.Summary, "1024x1024") || strings.Contains(d.Summary, "PRIVATE") {
		t.Fatalf("diagnostics = %+v", d)
	}
	if taskSummaryForOutput(*task).FailureDiagnostics.Summary != d.Summary {
		t.Fatal("detail and summary disagree")
	}
}

func TestTaskTerminalPersistsDiagnosticBeforeReplacingError(t *testing.T) {
	task := &model.Task{ID: "task-terminal", Status: model.TaskStatusRunning, Stage: "素材下载"}
	repo := &taskTerminalRepositoryStub{task: task}
	c := newTaskTerminalCoordinatorForTest(repo, &taskTerminalReplayStub{}, &taskTerminalLoggerStub{}, &taskTerminalOutputStub{})
	err := errors.New("cannot save " + strings.Join([]string{"", "Users", "private-name", "image.png"}, "/"))
	if got := c.handleExecutionFailure(task, err, true, false); !errors.Is(got, err) {
		t.Fatal(got)
	}
	if task.FailureDiagnostics == nil || task.FailureDiagnostics.Source != "local_result" || strings.Contains(task.FailureDiagnostics.Summary, "private-name") {
		t.Fatalf("diagnostics = %+v", task.FailureDiagnostics)
	}
}
