package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/platform"
)

func TestDesktopLocalChannel(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if _, present := req.Header["Authorization"]; present {
			t.Error("unexpected auth on keyless channel")
		}
		w.Header().Set("Content-Type", "application/json")
		switch req.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"sample-chat"}]}`)
		case "/v1/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, `data: {"choices":[{"delta":{"content":"ok"}}]}

data: [DONE]

`)
		default:
			t.Errorf("unexpected path %s", req.URL.Path)
		}
	}))
	defer server.Close()
	svc, db := newTimelineTaskTestService(t)
	svc.dataDir = t.TempDir()
	svc.mode = serviceModeLocal
	svc.coordinator = platform.NewLocalCoordinator()
	input := ChannelModelsRequest{BaseURL: server.URL + "/v1", APIFormat: "openai"}
	actor := &model.User{ID: "user"}
	ctx := context.Background()
	if _, err := svc.FetchChannelModels(ctx, actor, input); err == nil {
		t.Fatal("local catalog accepted outside desktop UI")
	}
	input.Desktop = true
	models, err := svc.FetchChannelModels(ctx, actor, input)
	if err != nil || len(models) != 1 || models[0] != "sample-chat" {
		t.Fatalf("catalog %v: %v", models, err)
	}
	config := generation.Config{LocalChannelID: "local", BaseURL: input.BaseURL, APIFormat: "openai", Model: models[0]}
	if _, err := svc.resolveProviderConfig(config); err == nil {
		t.Fatal("unsaved local channel used for generation")
	}
	body, err := json.Marshal(map[string]any{"channels": []map[string]string{{"id": config.LocalChannelID, "baseUrl": input.BaseURL}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.SaveLocalModelConfig(body); err != nil {
		t.Fatal(err)
	}
	changed := config
	changed.BaseURL += "/other"
	if _, err := svc.resolveProviderConfig(changed); err == nil {
		t.Fatal("task changed the configured local address")
	}
	task := model.Task{ID: "local-chat", UserID: actor.ID, Type: "canvas_text", Status: model.TaskStatusTextReplay}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	config.InterfaceType = "chat-completion"
	raw, err := json.Marshal(canvasGenerationInput{Mode: "text", Prompt: "hello", Config: config})
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.processCanvasGenerationTask(withProviderAnalytics(ctx, svc, task), actor.ID, "", task.Type, "", string(raw))
	if err != nil || result["text"] != "ok" {
		t.Fatalf("generation %v: %v", result, err)
	}
	replay, err := svc.TaskTextReplay(actor.ID, task.ID, 0)
	if err != nil || joinTaskText(replay.Deltas) != "ok" {
		t.Fatalf("stream replay %v: %v", replay, err)
	}
	if err := svc.SaveLocalModelConfig([]byte(`{"channels":[]}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.resolveProviderConfig(config); err == nil {
		t.Fatal("deleted channel retained access")
	}
}
