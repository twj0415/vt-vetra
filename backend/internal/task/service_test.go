package task

import (
	"errors"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

func TestNewServiceAdmitsWithoutFacade(t *testing.T) {
	store := newMemStore()
	svc := domainService(store, nil)
	task, err := svc.CreateTask("user", imageReq("a cat", "proposal:gp-1:facade"))
	if err != nil {
		t.Fatal(err)
	}
	if task.ID == "" || task.Status != model.TaskStatusQueued {
		t.Fatalf("admitted = %+v", task)
	}
	listed, err := svc.TasksWithOptions("user", ListOptions{Limit: 10})
	if err != nil || len(listed) != 1 || listed[0].ID != task.ID {
		t.Fatalf("list = %#v err=%v", listed, err)
	}
}

func TestGetTaskMapsOnlyMissingRowsToNotFound(t *testing.T) {
	store := newMemStore()
	svc := domainService(store, nil)
	created, err := svc.CreateTask("user", imageReq("a cat", "proposal:gp-1:task-read"))
	if err != nil {
		t.Fatal(err)
	}
	loaded, err := svc.Get("user", created.ID)
	if err != nil || loaded.ID != created.ID {
		t.Fatalf("get owned task = %#v, error %v", loaded, err)
	}
	for _, id := range []string{"missing", created.ID} {
		userID := "user"
		if id == created.ID {
			userID = "another-user"
		}
		var appErr *kernel.AppError
		if _, err := svc.Get(userID, id); !errors.As(err, &appErr) || appErr.Status != 404 || appErr.Message != "任务不存在或无权访问" {
			t.Fatalf("task %q for %q error = %v", id, userID, err)
		}
	}
}

func TestGetTaskPreservesStorageErrors(t *testing.T) {
	readError := errors.New("task store read failed")
	var store Store = failingTaskReadStore{Store: newMemStore(), err: readError}
	svc := NewService(store, Dependencies{Present: identityPresent{}})
	if _, err := svc.Get("user", "task"); !errors.Is(err, readError) {
		t.Fatalf("storage error = %v", err)
	}
}

type failingTaskReadStore struct {
	Store
	err error
}

func (store failingTaskReadStore) TaskForUser(userID, id string) (*model.Task, error) {
	return nil, store.err
}

func TestRetryOfRejectsNonStringAndPreservesStringContract(t *testing.T) {
	store := newMemStore()
	svc := domainService(store, nil)
	parent, err := svc.CreateTask("user", imageReq("a cat", "proposal:gp-1:parent"))
	if err != nil {
		t.Fatal(err)
	}

	for _, raw := range []any{1, 1.5, true, []any{"id"}, map[string]any{"id": parent.ID}} {
		_, err := svc.CreateTask("user", CreateRequest{
			Type: "canvas_image", Prompt: "retry", ProjectID: "canvas-1",
			Input: map[string]any{"metadata": map[string]any{"retryOf": raw, "clientOperationId": "proposal:gp-1:bad-retry"}},
		})
		if err == nil || !strings.Contains(err.Error(), "retryOf 必须是字符串") {
			t.Fatalf("non-string retryOf %T (%v) error = %v", raw, raw, err)
		}
	}
	if listed, _ := store.List("user", 10, "", false); len(listed) != 1 {
		t.Fatalf("non-string retryOf persisted extra tasks: %+v", listed)
	}

	created, err := svc.CreateTask("user", CreateRequest{
		Type: "canvas_image", Prompt: "retry", ProjectID: "canvas-1",
		Input: map[string]any{"metadata": map[string]any{"retryOf": parent.ID, "clientOperationId": "proposal:gp-1:string-retry"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.ID == parent.ID {
		t.Fatal("string retryOf reused the parent instead of creating a new task")
	}

	for _, raw := range []any{nil, ""} {
		task, err := svc.CreateTask("user", CreateRequest{
			Type: "canvas_image", Prompt: "plain", ProjectID: "canvas-1",
			Input: map[string]any{"metadata": map[string]any{"retryOf": raw}},
		})
		if err != nil {
			t.Fatalf("absent retryOf %v error = %v", raw, err)
		}
		if task.ID == "" {
			t.Fatal("absent retryOf did not admit")
		}
	}

	_, err = svc.CreateTask("user", CreateRequest{
		Type: "canvas_video", Prompt: "retry", ProjectID: "canvas-1",
		Input: map[string]any{"metadata": map[string]any{"retryOf": parent.ID}},
	})
	if err == nil || !strings.Contains(err.Error(), "任务类型不一致") {
		t.Fatalf("cross-type retryOf error = %v", err)
	}
}
