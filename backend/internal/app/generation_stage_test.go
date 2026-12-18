package app

import (
	"context"
	"errors"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

func TestExecutionProgressTaskAndSummary(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	sqlDB.SetMaxOpenConns(1)
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	svc := NewLocal(repository.New(db), t.TempDir())
	expires := time.Now().Add(time.Minute)
	task := model.Task{ID: "execution", UserID: "local", Type: "canvas_video", Status: model.TaskStatusRunning, Attempts: 1, LeaseOwner: "worker", LeaseExpiresAt: &expires}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	port := appTaskStagePort{service: svc, task: task}
	for _, tc := range []struct {
		execution model.TaskExecutionProgress
		state     string
		percent   int
	}{
		{model.TaskExecutionProgress{Phase: "queued", Ahead: 2}, "queued", 0},
		{model.TaskExecutionProgress{Phase: "sampling", Step: 6, Steps: 20}, "upstream_processing", 30},
		{model.TaskExecutionProgress{Phase: "sampling", Step: 20, Steps: 20}, "upstream_processing", 30},
		{model.TaskExecutionProgress{Phase: "combining"}, "upstream_processing", 30},
	} {
		if err := port.SetExecution(t.Context(), tc.execution); err != nil {
			t.Fatal(err)
		}
		got, err := svc.Task(task.UserID, task.ID)
		if err != nil || got.State != tc.state || got.Status != model.TaskStatusRunning || got.Execution == nil || *got.Execution != tc.execution || got.Progress != tc.percent {
			t.Fatalf("detail for %s: %+v %v", tc.execution.Phase, got, err)
		}
		list, err := svc.Tasks(task.UserID, 5)
		if err != nil || len(list) != 1 || string(list[0].State) != tc.state || list[0].Execution == nil || *list[0].Execution != tc.execution || list[0].Progress != tc.percent {
			t.Fatalf("list for %s: %+v %v", tc.execution.Phase, list, err)
		}
	}
	if _, err := svc.Task("other", task.ID); err == nil {
		t.Fatal("progress accessible to another workspace")
	}
	port.task.LeaseOwner = "stale"
	if err := port.SetExecution(t.Context(), model.TaskExecutionProgress{Phase: "queued"}); !errors.Is(err, repository.ErrTaskStateConflict) {
		t.Fatal("stale worker updated progress", err)
	}
	task.Stage = "upstream_processing"
	task.Attempts++
	if svc.taskExecutionProgress(task) != nil {
		t.Fatal("new attempt inherited previous progress")
	}
}

func TestGenerationStageLeaseAndCancellation(t *testing.T) {
	for _, tc := range []struct {
		name               string
		status             model.TaskStatus
		owner              string
		expired, cancelled bool
		wantError          bool
	}{
		{name: "active", status: model.TaskStatusRunning, owner: "owner"},
		{name: "stale owner", status: model.TaskStatusRunning, owner: "replacement", wantError: true},
		{name: "expired", status: model.TaskStatusRunning, owner: "owner", expired: true, wantError: true},
		{name: "cancelled context", status: model.TaskStatusRunning, owner: "owner", cancelled: true, wantError: true},
		{name: "cancelled task", status: model.TaskStatusCancelled, owner: "owner", wantError: true},
		{name: "failed task", status: model.TaskStatusFailed, owner: "owner", wantError: true},
		{name: "succeeded task", status: model.TaskStatusSucceeded, owner: "owner", wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, _ := db.DB()
			defer sqlDB.Close()
			if err := db.AutoMigrate(&model.Task{}); err != nil {
				t.Fatal(err)
			}
			expires := time.Now().Add(time.Minute)
			if tc.expired {
				expires = time.Now().Add(-time.Minute)
			}
			task := model.Task{ID: "task", Status: tc.status, Stage: "original", Error: "existing error", Progress: 47, LeaseOwner: tc.owner, LeaseExpiresAt: &expires}
			if err := db.Create(&task).Error; err != nil {
				t.Fatal(err)
			}
			port := appTaskStagePort{service: &Service{repo: repository.New(db)}, task: model.Task{ID: task.ID, LeaseOwner: "owner"}}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if tc.cancelled {
				cancel()
			}
			err = port.SetStage(ctx, "正在准备参考素材")
			if (err != nil) != tc.wantError {
				t.Fatalf("error = %v", err)
			}
			if tc.cancelled && !errors.Is(err, context.Canceled) {
				t.Fatalf("cancel error = %v", err)
			}
			var got model.Task
			if err := db.First(&got, "id = ?", task.ID).Error; err != nil {
				t.Fatal(err)
			}
			wantStage := "正在准备参考素材"
			if tc.wantError {
				wantStage = task.Stage
			}
			if got.Stage != wantStage || got.Progress != task.Progress || got.Status != task.Status || got.Error != task.Error {
				t.Fatalf("stage update corrupted task: %+v", got)
			}
		})
	}
}
