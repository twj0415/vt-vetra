package handler

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

func TestTaskStorageFailureIsLocalAndDoesNotExposeDatabaseDetails(t *testing.T) {
	h := newRetiredAgentHarness(t)
	seedSystemTextChannel(t, h.db)
	if err := h.db.Migrator().DropColumn(&model.Task{}, "FailureDiagnostics"); err != nil {
		t.Fatal(err)
	}
	response := h.do(t, http.MethodPost, "/api/tasks", map[string]any{
		"type": "canvas_text", "prompt": "一只猫在丛林中漫步", "model": "text-test",
		"input": map[string]any{"mode": "text", "config": map[string]any{"channelId": "channel", "model": "text-test"}},
	})
	body := response.Body.String()
	if response.Code != 500 || !strings.Contains(body, "local_storage_failed") || !strings.Contains(body, "尚未提交生成") || strings.Contains(body, "failure_diagnostics") {
		t.Fatalf("status=%d body=%s", response.Code, body)
	}
	var count int64
	h.db.Model(&model.Task{}).Count(&count)
	if count != 0 {
		t.Fatalf("created %d tasks on failed admission", count)
	}
}

func TestTaskDetailDistinguishesUnavailableStorageFromMissingTask(t *testing.T) {
	h := newRetiredAgentHarness(t)
	owner, err := h.svc.WorkspaceOwner("local")
	if err != nil {
		t.Fatal(err)
	}
	for _, task := range []model.Task{
		{ID: "owned-task", UserID: owner.ID, Type: "canvas_text", Status: model.TaskStatusQueued},
		{ID: "foreign-task", UserID: "another-user", Type: "canvas_text", Status: model.TaskStatusQueued},
	} {
		if err := h.db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
	}
	response := h.do(t, http.MethodGet, "/api/tasks/owned-task", nil)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"id":"owned-task"`) {
		t.Fatalf("owned task: status=%d body=%s", response.Code, response.Body.String())
	}
	for _, id := range []string{"missing-task", "foreign-task"} {
		response := h.do(t, http.MethodGet, "/api/tasks/"+id, nil)
		body := decodeFailureEnvelope(t, response)
		if response.Code != http.StatusNotFound || body.Code != http.StatusNotFound || body.Reason != "not_found" || body.Msg != "任务不存在或无权访问" {
			t.Fatalf("%s: status=%d body=%+v", id, response.Code, body)
		}
	}
	if err := h.db.Callback().Query().Before("gorm:query").Register("test:fail-task-detail-read", func(tx *gorm.DB) {
		if tx.Statement.Table == "tasks" {
			tx.AddError(errors.New("private database failure"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	response = h.do(t, http.MethodGet, "/api/tasks/owned-task", nil)
	body := decodeFailureEnvelope(t, response)
	if response.Code != http.StatusInternalServerError || body.Code != http.StatusInternalServerError || body.Reason != "internal" || body.Msg != internalErrorMessage || strings.Contains(response.Body.String(), "private database failure") {
		t.Fatalf("storage failure: status=%d body=%+v", response.Code, body)
	}
}
