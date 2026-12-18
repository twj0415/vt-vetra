package generation

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/protocol"
)

func autoDLInput(operation string) Input {
	return Input{
		Mode: "video", Prompt: "湖面",
		Config: Config{InterfaceType: "autodl-video", Model: "minimax-h3-cloud", VideoSeconds: "5", Size: "9:16", VQuality: "480p"},
		Metadata: map[string]any{
			"videoMode": operation, "videoEditOperation": operation,
			"providerOptions": map[string]any{"autodl-video": map[string]any{"accepted_terms": true, "seed": 0}},
		},
	}
}

func TestAutoDLVideoLifecycle(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	const id = "0123456789abcdef0123456789abcdef"
	var submits, polls, downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer synthetic-key" {
			t.Error("missing gateway auth")
		}
		switch r.Method + " " + r.URL.Path {
		case "POST /gateway/v1/videos":
			submits.Add(1)
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			if r.Header.Get("Idempotency-Key") != "attempt-01" || r.Header.Get("Content-Type") != "application/json" || body["idempotencyKey"] != nil {
				t.Error("invalid submission headers")
			}
			if body["accepted_terms"] != true || body["seed"] != float64(0) || body["duration"] != float64(5) || body["aspect_ratio"] != "9:16" || body["generation_mode"] != "t2va" || body["preset"] != "draft" || body["prompt_mode"] != "jimeng" || body["first_frame"] != nil {
				t.Errorf("unexpected create request: %v", body)
			}
			w.WriteHeader(http.StatusAccepted)
			fmt.Fprintf(w, `{"id":%q,"status":"queued","output_count":1}`, id)
		case "GET /gateway/v1/videos/" + id:
			if polls.Add(1) == 1 {
				fmt.Fprintf(w, `{"id":%q,"status":"running","progress":55}`, id)
				return
			}
			fmt.Fprintf(w, `{"id":%q,"status":"completed","content_url":"/v1/videos/%s/content"}`, id, id)
		case "GET /gateway/v1/videos/" + id + "/content":
			downloads.Add(1)
			w.Header().Set("Content-Type", "video/mp4")
			w.Write([]byte("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2avc1mp41"))
		default:
			t.Errorf("unexpected gateway request %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ctx = WithSubmissionKey(ctx, "attempt-01")
	input := autoDLInput("text_to_video")
	input.Config.BaseURL = server.URL + "/gateway/v1"
	input.Config.APIKey = "synthetic-key"
	route, err := outbound.DesktopChannelRoute(input.Config.BaseURL)
	if err != nil || !route.Local() {
		t.Fatalf("local desktop route: %v", err)
	}
	ctx = route.Bind(ctx)
	for _, resume := range []string{"", id} {
		result, err := RunVideoTaskWithPolicy(WithCallMeta(ctx, CallMeta{ProviderRequestID: resume}), input, VideoPollPolicy{Interval: time.Millisecond})
		if err != nil || result["video"] == nil {
			t.Fatal(err, result)
		}
	}
	if submits.Load() != 1 || polls.Load() != 3 || downloads.Load() != 2 {
		t.Fatal("unexpected submission, poll or download count")
	}
}

func TestAutoDLFramesAndReferences(t *testing.T) {
	ctx := EnsureOfficialProtocolAdapter(context.Background(), "autodl-video")
	adapter, ok := DeclarativeProtocolAdapterForContext(ctx, "autodl-video")
	if !ok {
		t.Fatal("missing AutoDL plugin")
	}
	build := func(input Input) map[string]any {
		t.Helper()
		r := ProtocolRequestFromInput(input)
		if err := prepareModelParameters(ctx, input, adapter.Metadata(), &r); err != nil {
			t.Fatal(err)
		}
		spec, err := adapter.BuildCreate(ctx, protocol.RequestContext{Request: r})
		if err != nil {
			t.Fatal(err)
		}
		return spec.Body.(map[string]any)
	}
	first := Media{ID: "start", DataURL: "data:image/png;base64,QQ=="}
	last := Media{ID: "end", DataURL: "data:image/png;base64,Qg=="}
	for mode, images := range map[string][]Media{"i2va": {first}, "l2va": {last}, "fl2va": {last, first}} {
		input := autoDLInput("image_to_video")
		input.ReferenceImages = images
		input.Config.VideoSeconds = "15"
		input.Config.VQuality = "608p"
		for _, img := range images {
			if img.ID == "start" {
				input.Metadata["videoStartFrameNodeId"] = img.ID
			} else {
				input.Metadata["videoEndFrameNodeId"] = img.ID
			}
		}
		body := build(input)
		if body["generation_mode"] != mode || body["preset"] != "balanced" || body["duration"] != 15 || body["reference_images"] != nil || (body["first_frame"] == first.DataURL) != (mode != "l2va") || (body["last_frame"] == last.DataURL) != (mode != "i2va") {
			t.Fatalf("%s: %v", mode, body)
		}
	}
	input := autoDLInput("reference_to_video")
	input.Config.VQuality = "736p"
	input.ReferenceImages = []Media{first}
	input.ReferenceVideos = []Media{{ID: "silent", DataURL: "data:video/mp4;base64,Qw=="}, {ID: "live", DataURL: "data:video/mp4;base64,RA=="}}
	input.ReferenceAudios = []Media{{ID: "voice", DataURL: "data:audio/wav;base64,RQ=="}}
	input.Metadata["videoMutedInputs"] = []string{"silent"}
	input.Prompt = "@图片1 @视频2 @音频1"
	body := build(input)
	videos := body["reference_videos"].([]any)
	if body["generation_mode"] != "ref2va" || body["preset"] != "quality" || body["prompt"] != "<Picture 1> <Video 2> <Audio 2>" || body["reference_audios"] == nil || body["reference_images"] == nil || videos[0].(map[string]any)["use_audio"] != false || videos[1].(map[string]any)["use_audio"] != true {
		t.Fatal(body)
	}
	input.ReferenceImages, input.ReferenceVideos = nil, nil
	r := ProtocolRequestFromInput(input)
	if err := prepareModelParameters(ctx, input, adapter.Metadata(), &r); err == nil || !strings.Contains(err.Error(), "音频") {
		t.Fatal("audio-only reference should fail", err)
	}
	input = autoDLInput("text_to_video")
	delete(input.Metadata, "providerOptions")
	r = ProtocolRequestFromInput(input)
	if err := prepareModelParameters(ctx, input, adapter.Metadata(), &r); err == nil || !strings.Contains(err.Error(), "使用条款") {
		t.Fatal("missing explicit terms acceptance", err)
	}
}
