package app

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/model"
)

func installAsyncImageFixture(t *testing.T, svc *Service) {
	t.Helper()
	manifest := []byte(`{
		"apiVersion":"vetra.plugin/v2","id":"async-image-fixture","version":"1.0.0","name":"Async image fixture",
		"author":"Test","documentation":"# Async image fixture",
		"contributes":{"providers":[{
			"id":"async-image-fixture","label":"Async image fixture","capabilities":["image"],"scopes":["canvas"],
			"auth":{"type":"bearer","field":"apiKey"},
			"create":{"method":"POST","path":"/images"},
			"poll":{"method":"GET","path":"/images/{{taskId}}"},
			"response":{"taskIdPaths":["request_id"],"statusPaths":["status"],"messagePaths":["error"],"images":{"$ref":"response.images"}}
		}]}
	}`)
	if _, err := svc.InstallPlugin(testPluginPackage(t, manifest), "async-image-fixture.vetra-plugin"); err != nil {
		t.Fatal(err)
	}
}

func TestFailedAsyncImageRecoveryKeepsOriginalTaskAndMaterializes(t *testing.T) {
	allowLoopbackProviderTest(t)
	layers := make(map[string][]byte)
	for index := 0; index < 4; index++ {
		pixels := image.NewNRGBA(image.Rect(0, 0, 2, 1))
		pixels.SetNRGBA(0, 0, color.NRGBA{R: uint8(index * 60), B: 255, A: 128})
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, pixels); err != nil {
			t.Fatal(err)
		}
		layers[fmt.Sprintf("/layer-%d.png", index)] = encoded.Bytes()
	}
	var creates, polls, downloads atomic.Int32
	media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if payload, ok := layers[r.URL.Path]; ok {
			downloads.Add(1)
			if r.Header.Get("Authorization") != "" {
				t.Error("provider key leaked to public image download")
			}
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(payload)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer media.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			creates.Add(1)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if r.URL.Path != "/v1/images/original-layer-task" || r.Header.Get("Authorization") != "Bearer fixture-key" {
			t.Errorf("unexpected original task query: %s", r.URL)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if polls.Add(1) == 1 {
			_, _ = w.Write([]byte(`{"status":"pending","request_id":"original-layer-task"}`))
			return
		}
		images := make([]map[string]string, 4)
		for index := range images {
			images[index] = map[string]string{"url": fmt.Sprintf("%s/layer-%d.png", media.URL, index)}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "completed", "images": images})
	}))
	defer upstream.Close()
	svc, db := openDBRuntimeMatrix(t, t.TempDir())
	defer closeDBRuntimeMatrix(t, svc, db)
	installAsyncImageFixture(t, svc)
	input, err := json.Marshal(canvasGenerationInput{Mode: "image", Config: providerConfig{BaseURL: upstream.URL, APIKey: "fixture-key", Model: "layers", InterfaceType: "async-image-fixture"}})
	if err != nil {
		t.Fatal(err)
	}
	task := model.Task{ID: "failed-original-layers", UserID: "local", Type: "canvas_image", Status: model.TaskStatusFailed, ProviderRequestID: "original-layer-task", InputJSON: string(input), Error: "unexpected EOF", FailureDiagnostics: &model.TaskFailureDiagnostics{Summary: "查询中断"}, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	projected, err := svc.Task(task.UserID, task.ID)
	if err != nil || !projected.CanQueryProviderResult {
		t.Fatalf("image recovery capability missing: %v", err)
	}
	if _, err := svc.QueryFailedProviderTask(context.Background(), "other-owner", task.ID); err == nil || polls.Load() != 0 {
		t.Fatal("foreign task was queried")
	}
	pending, err := svc.QueryFailedProviderTask(context.Background(), task.UserID, task.ID)
	if err != nil || pending.Recovered || pending.ProviderStatus != "pending" || pending.Task.Status != model.TaskStatusFailed || downloads.Load() != 0 {
		t.Fatalf("pending=%+v downloads=%d err=%v", pending, downloads.Load(), err)
	}
	recovered, err := svc.QueryFailedProviderTask(context.Background(), task.UserID, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !recovered.Recovered || recovered.Task.ID != task.ID || recovered.Task.ProviderRequestID != task.ProviderRequestID || recovered.Task.Status != model.TaskStatusSucceeded || recovered.Task.ResultState != "READY" || len(recovered.Task.Outputs) != 4 || creates.Load() != 0 || polls.Load() != 2 || downloads.Load() != 4 {
		t.Fatalf("recovered=%+v creates=%d polls=%d downloads=%d", recovered, creates.Load(), polls.Load(), downloads.Load())
	}
	seen := make(map[string]bool)
	for index, output := range recovered.Task.Outputs {
		if output.OutputIndex != index || output.MediaType != "image" || output.ResourceID == "" || seen[output.ResourceID] {
			t.Fatalf("invalid layer identity: %+v", output)
		}
		seen[output.ResourceID] = true
		var resource model.Resource
		if err := db.First(&resource, "id = ?", output.ResourceID).Error; err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(filepath.Join(svc.dataDir, "resources", filepath.FromSlash(resource.ObjectKey)))
		if err != nil || resource.UserID != task.UserID || resource.Kind != "image" || !bytes.Equal(data, layers[fmt.Sprintf("/layer-%d.png", index)]) {
			t.Fatalf("layer %d was not preserved: resource=%+v err=%v", index, resource, err)
		}
	}
	stored, err := svc.repo.Task(task.ID)
	if err != nil || stored.Error != "" || stored.FailureDiagnostics != nil {
		t.Fatalf("failure state not cleared: %+v err=%v", stored, err)
	}
	var taskCount int64
	if err := db.Model(&model.Task{}).Count(&taskCount).Error; err != nil || taskCount != 1 {
		t.Fatalf("recovery created another task: %d err=%v", taskCount, err)
	}
}

func TestFailedImageProviderRecoveryRejectsUnsafeOrUnavailableResults(t *testing.T) {
	for _, scenario := range []string{"missing-id", "unsupported", "mode-mismatch", "terminal", "query-error", "wrong-id"} {
		t.Run(scenario, func(t *testing.T) {
			allowLoopbackProviderTest(t)
			var creates, polls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet {
					creates.Add(1)
					w.WriteHeader(http.StatusMethodNotAllowed)
					return
				}
				polls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				if scenario == "query-error" {
					w.WriteHeader(http.StatusUnauthorized)
					_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
					return
				}
				if scenario == "wrong-id" {
					_, _ = w.Write([]byte(`{"status":"FAILED","request_id":"another-task","error":"model failed"}`))
					return
				}
				_, _ = w.Write([]byte(`{"status":"FAILED","error":"model failed"}`))
			}))
			defer upstream.Close()
			svc, db := openDBRuntimeMatrix(t, t.TempDir())
			defer closeDBRuntimeMatrix(t, svc, db)
			installAsyncImageFixture(t, svc)
			config := providerConfig{BaseURL: upstream.URL, APIKey: "fixture-key", Model: "layers", InterfaceType: "async-image-fixture"}
			mode, providerID := "image", "original-layer-task"
			switch scenario {
			case "missing-id":
				providerID = ""
			case "unsupported":
				config.InterfaceType = "openai-image"
			case "mode-mismatch":
				mode = "video"
			}
			input, err := json.Marshal(canvasGenerationInput{Mode: mode, Config: config})
			if err != nil {
				t.Fatal(err)
			}
			task := model.Task{ID: "failed-layers", UserID: "local", Type: "canvas_image", Status: model.TaskStatusFailed, ProviderRequestID: providerID, InputJSON: string(input)}
			if scenario == "terminal" || scenario == "wrong-id" {
				task.Stage = "submission_unknown"
			}
			if err := db.Create(&task).Error; err != nil {
				t.Fatal(err)
			}
			projected, err := svc.Task(task.UserID, task.ID)
			queryable := scenario == "terminal" || scenario == "query-error" || scenario == "wrong-id"
			if err != nil || projected.CanQueryProviderResult != queryable {
				t.Fatalf("unexpected recovery capability: %v", err)
			}
			result, err := svc.QueryFailedProviderTask(context.Background(), task.UserID, task.ID)
			if scenario == "terminal" {
				if err != nil || result.Recovered || result.ProviderStatus != "failed" {
					t.Fatalf("terminal=%+v err=%v", result, err)
				}
			} else if err == nil {
				t.Fatal("unsafe or unavailable recovery succeeded")
			}
			stored, err := svc.repo.Task(task.ID)
			if err != nil || stored.Status != model.TaskStatusFailed || creates.Load() != 0 {
				t.Fatalf("failed task was resubmitted: %+v creates=%d err=%v", stored, creates.Load(), err)
			}
			if scenario == "terminal" && stored.Stage != "provider_failed" {
				t.Fatal("confirmed terminal failure remained uncertain")
			}
			if scenario == "wrong-id" && (stored.Stage != "submission_unknown" || polls.Load() != 1) {
				t.Fatal("another task's result changed the original task")
			}
			if !queryable && polls.Load() != 0 {
				t.Fatal("invalid recovery reached upstream")
			}
		})
	}
}
