package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestMetasoProviderCancellationOnlyForLiveTask(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	var deleted atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/minimax/v2/query/video_generation/123":
			w.Write([]byte(`{"task":{"id":"123","status":"running"}}`))
		case "GET /api/minimax/v2/query/video_generation/456":
			w.Write([]byte(`{"task":{"id":"456","status":"succeeded"}}`))
		case "DELETE /api/minimax/v2/video_generation/123":
			deleted.Add(1)
			w.Write([]byte(`{"action":"cancelled"}`))
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	for _, protocol := range []string{"metaso-video", "metaso-h3-ir"} {
		config := providerConfig{InterfaceType: protocol, BaseURL: server.URL + "/api/minimax", APIKey: "test-key"}
		for _, id := range []string{"123", "456"} {
			if err := cancelProviderTask(context.Background(), config, id); err != nil {
				t.Fatal(err)
			}
		}
	}
	if deleted.Load() != 2 {
		t.Fatalf("got %d cancel requests", deleted.Load())
	}
}

func TestGeminiProviderCancellationAndConfirmation(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-goog-api-key") != "test-key" {
			t.Errorf("missing Gemini API key")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1beta/operations/video-1:cancel":
			requests++
			_ = json.NewEncoder(w).Encode(map[string]any{})
		case r.Method == http.MethodGet && r.URL.Path == "/v1beta/operations/video-1":
			_ = json.NewEncoder(w).Encode(map[string]any{"done": true, "error": map[string]any{"code": 1, "message": "Operation cancelled"}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	config := providerConfig{InterfaceType: "gemini-veo", BaseURL: server.URL, APIKey: "test-key"}
	if err := cancelProviderTask(context.Background(), config, "operations/video-1"); err != nil {
		t.Fatal(err)
	}
	outcome, _, err := queryProviderCancellation(context.Background(), config, "operations/video-1")
	if err != nil {
		t.Fatal(err)
	}
	if requests != 1 || outcome != providerCancellationConfirmed {
		t.Fatalf("unexpected Gemini cancellation result: requests=%d outcome=%s", requests, outcome)
	}
}

func TestVolcengineArkProviderCancellationUsesDelete(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete || r.URL.Path != "/api/v3/contents/generations/tasks/task-1" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer test-key" {
			t.Errorf("missing Ark bearer token")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	config := providerConfig{InterfaceType: "volcengine-ark-video", BaseURL: server.URL + "/api/v3", APIKey: "test-key"}
	if err := cancelProviderTask(context.Background(), config, "task-1"); err != nil {
		t.Fatal(err)
	}
}
