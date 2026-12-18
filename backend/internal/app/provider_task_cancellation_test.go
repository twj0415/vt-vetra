package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/protocol"
)

func TestComfyProviderCancellationByVerifiedJob(t *testing.T) {
	const id = "00000000-0000-4000-a000-000000000003"
	manifest, err := os.ReadFile("../../../plugin-packages/comfyui-video/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	registry, _ := protocol.NewRegistry()
	if err := registry.RegisterManifest(manifest); err != nil {
		t.Fatal(err)
	}
	ctx := generation.WithProtocolRegistry(context.Background(), registry)
	for _, tc := range []struct {
		before, after string
		ack           bool
		want          string
		posts         int32
	}{
		{"pending", "missing", true, "cancelled", 1},
		{"pending", "missing", false, "", 1},
		{"in_progress", "missing", true, "", 1},
		{"in_progress", "in_progress", true, "in_progress", 1},
		{"in_progress", "cancelled", true, "cancelled", 1},
		{"pending", "completed", false, "completed", 1},
		{"completed", "", false, "completed", 0},
		{"mismatch", "", false, "", 0},
		{"missing", "", false, "", 0},
	} {
		t.Run(tc.before+"-"+tc.after, func(t *testing.T) {
			var posts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer test" || r.URL.RawQuery != "" {
					t.Error("invalid credentials")
				}
				switch r.Method + " " + r.URL.Path {
				case "POST /prefix/api/jobs/" + id + "/cancel":
					posts.Add(1)
					json.NewEncoder(w).Encode(map[string]bool{"cancelled": tc.ack})
				case "GET /prefix/api/jobs/" + id:
					status := tc.before
					if posts.Load() > 0 {
						status = tc.after
					}
					if status == "missing" {
						http.Error(w, `{"error":"Job not found"}`, 404)
						return
					}
					job := id
					if status == "mismatch" {
						job, status = "unrelated", "pending"
					}
					json.NewEncoder(w).Encode(map[string]string{"id": job, "status": status})
				default:
					t.Error("unexpected cancellation route", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			config := providerConfig{InterfaceType: "comfyui-video", BaseURL: server.URL + "/prefix", APIKey: "test"}
			route, err := outbound.DesktopChannelRoute(config.BaseURL)
			if err != nil {
				t.Fatal(err)
			}
			config.ChannelRoute = route
			if _, err := cancelProviderTask(ctx, config, "../bad"); err == nil || !supportsProviderCancellation(config.InterfaceType) {
				t.Fatal("invalid prompt permitted or cancellation disabled")
			}
			status, err := cancelProviderTask(ctx, config, id)
			if status != tc.want || (err != nil) != (tc.want == "") || posts.Load() != tc.posts {
				t.Fatalf("status=%q posts=%d err=%v", status, posts.Load(), err)
			}
			if tc.after == "cancelled" {
				if outcome, _, err := queryProviderCancellation(ctx, config, id); err != nil || outcome != providerCancellationConfirmed || posts.Load() != 1 {
					t.Fatalf("reconciliation: %s %v", outcome, err)
				}
			}
		})
	}
}

func TestAutoDLProviderCancellationOnlyForMatchingLiveTask(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	const id = "0123456789abcdef0123456789abcdef"
	var deletes atomic.Int32
	var status atomic.Value
	status.Store("completed")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/videos/"+id || r.Header.Get("Authorization") != "" {
			t.Error("unexpected request", r.URL.Path)
		}
		if r.Method == http.MethodDelete {
			deletes.Add(1)
			status.Store("cancelled")
		}
		json.NewEncoder(w).Encode(map[string]any{"id": id, "status": status.Load()})
	}))
	defer server.Close()
	config := providerConfig{InterfaceType: "autodl-video", BaseURL: server.URL}
	ctx := context.Background()
	if _, err := cancelProviderTask(ctx, config, "../bad"); !supportsProviderCancellation(config.InterfaceType) || err == nil {
		t.Fatal("invalid task ID accepted or cancellation unavailable")
	}
	if _, err := cancelProviderTask(ctx, config, id); err != nil || deletes.Load() != 0 {
		t.Fatal("completed outputs must be preserved", err)
	}
	status.Store("processing")
	if _, err := cancelProviderTask(ctx, config, id); err != nil || deletes.Load() != 1 {
		t.Fatal("live job must be cancelled once", err)
	}
	if result, _, err := queryProviderCancellation(ctx, config, id); err != nil || result != providerCancellationConfirmed {
		t.Fatal("cancel confirmation", result, err)
	}
}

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
			if _, err := cancelProviderTask(context.Background(), config, id); err != nil {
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
	if _, err := cancelProviderTask(context.Background(), config, "operations/video-1"); err != nil {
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
	if _, err := cancelProviderTask(context.Background(), config, "task-1"); err != nil {
		t.Fatal(err)
	}
}
