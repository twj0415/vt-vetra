package generation

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/protocol"
)

func TestComfyVideoLifecycle(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	const id = "00000000-0000-4000-a000-000000000001"
	var submits, uploads, queries atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test" {
			t.Error("missing auth", r.URL.Path)
		}
		switch r.URL.Path {
		case "/proxy/object_info":
			nodes := map[string]any{}
			for _, name := range strings.Fields("VHS_LoadVideo VHS_LoadAudioUpload LoadImage CLIPLoader VAELoader UNETLoader MiniMaxH3ReferenceToVideo PathchSageAttentionKJ ModelPatchTorchSettings EasyCache RandomNoise BasicGuider KSamplerSelect BasicScheduler SamplerCustomAdvanced VAEDecode VAEDecodeAudio VHS_VideoCombine") {
				nodes[name] = map[string]any{}
			}
			loader := func(key string, files ...string) map[string]any {
				return map[string]any{"input": map[string]any{"required": map[string]any{key: []any{files}}}}
			}
			nodes["CLIPLoader"] = loader("clip_name", "qwen/qwen3vl_32b_minimax_h3_int8_convrot.safetensors")
			nodes["UNETLoader"] = loader("unet_name", `H3\minimax_h3_ref2va_pruned_int8_convrot.safetensors`)
			nodes["VAELoader"] = loader("vae_name", "H3/minimax_h3_video_vae_fp16.safetensors", "H3/minimax_h3_audio_vae_fp32.safetensors")
			json.NewEncoder(w).Encode(nodes)
		case "/proxy/upload/image":
			file, header, err := r.FormFile("image")
			if err != nil {
				t.Error(err)
				return
			}
			file.Close()
			uploads.Add(1)
			json.NewEncoder(w).Encode(map[string]any{"name": header.Filename, "type": "input", "subfolder": ""})
		case "/proxy/prompt":
			submits.Add(1)
			var payload struct{ Prompt comfyGraph }
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Error(err)
				return
			}
			inputs := payload.Prompt["947"].Inputs
			if payload.Prompt["939"].Inputs["unet_name"] != `H3\minimax_h3_ref2va_pruned_int8_convrot.safetensors` || payload.Prompt["925"].Inputs["steps"] != float64(20) {
				t.Error("expected server weight path and default sampling steps")
			}
			if inputs["prompt"] != "<Picture 1> <Video 1> <Audio 2>" || inputs["length"] != float64(124) || inputs["ref_video_audios.ref_video_audio_0"] == nil || payload.Prompt["media1"].Inputs["video"] == nil {
				t.Errorf("incorrect graph: %v", inputs)
			}
			fmt.Fprintf(w, `{"prompt_id":%q}`, id)
		case "/proxy/history/" + id:
			if queries.Add(1) == 1 {
				fmt.Fprint(w, "{}")
				return
			}
			fmt.Fprintf(w, `{%q:{"status":{"completed":true,"status_str":"success"},"outputs":{"930":{"gifs":[{"filename":"result.mp4","type":"output","subfolder":"dir"}]}}}}`, id)
		case "/proxy/queue":
			fmt.Fprintf(w, `{"queue_running":[[1,%q]],"queue_pending":[]}`, id)
		case "/proxy/view":
			if r.URL.Query().Get("filename") != "result.mp4" || r.URL.Query().Get("subfolder") != "dir" {
				t.Error("wrong view")
			}
			w.Header().Set("Content-Type", "video/mp4")
			w.Write([]byte("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2avc1mp41"))
		default:
			t.Errorf("unexpected route %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	media := func(id, mime string) []Media {
		return []Media{{ID: id, Type: mime, DataURL: "data:" + mime + ";base64,dGVzdA==", Bytes: 4, Width: 640, Height: 640, DurationMs: 5000}}
	}
	input := Input{Mode: "video", Prompt: "@图片1 @视频1 @音频1", Config: Config{InterfaceType: "comfyui-video", Model: "minimax-h3-int8", VideoSeconds: "5", VQuality: "480p", Size: "16:9", BaseURL: server.URL + "/proxy", APIKey: "test"}, Metadata: map[string]any{"videoMode": "reference_to_video", "videoEditOperation": "reference_to_video"}, ReferenceImages: media("i", "image/png"), ReferenceVideos: media("v", "video/mp4"), ReferenceAudios: media("a", "audio/mpeg")}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	route, err := outbound.DesktopChannelRoute(input.Config.BaseURL)
	if err != nil || !route.Local() {
		t.Fatalf("expected a local desktop channel: %v", err)
	}
	ctx = route.Bind(ctx)
	for _, resume := range []string{"", id} {
		result, err := RunVideoTaskWithPolicy(WithCallMeta(ctx, CallMeta{ProviderRequestID: resume}), input, VideoPollPolicy{Interval: time.Millisecond})
		if err != nil || result["video"] == nil {
			t.Fatal(err, result)
		}
	}
	if uploads.Load() != 3 || submits.Load() != 1 || queries.Load() != 3 {
		t.Fatal("resuming duplicated a submission")
	}
}

func TestComfyFrameAndReferenceRoles(t *testing.T) {
	r := protocol.GenerationRequest{Duration: 5, AspectRatio: "16:9", Resolution: "480p", Operation: "text_to_video", Prompt: "lake"}
	graph, err := comfyH3Graph(r, nil, Input{})
	if err != nil || graph["947"].Inputs["first_frame"] != nil || graph["947"].Inputs["width"] != 864 {
		t.Fatal(err, graph)
	}
	r.Operation = "image_to_video"
	r.Images = []protocol.MediaReference{{Kind: "image", Role: "last_frame"}, {Kind: "image", Role: "first_frame"}}
	r.Inputs = r.Images
	graph, err = comfyH3Graph(r, nil, Input{})
	if err != nil || graph["947"].Inputs["first_frame"].([]any)[0] != "media1" {
		t.Fatal(err, graph)
	}
	r.Operation = "reference_to_video"
	r.Prompt = "@音频1"
	r.Images = nil
	r.Videos = []protocol.MediaReference{{Kind: "video", ID: "muted"}}
	r.Audios = []protocol.MediaReference{{Kind: "audio"}}
	r.Inputs = append(r.Videos, r.Audios...)
	graph, err = comfyH3Graph(r, nil, Input{Metadata: map[string]any{"videoMutedInputs": []any{"muted"}}})
	if err != nil || graph["947"].Inputs["ref_video_audios.ref_video_audio_0"] != nil || graph["947"].Inputs["prompt"] != "<Audio 1>" {
		t.Fatal(err, graph)
	}
	r.Prompt = "@视频2 @音频1"
	r.Videos = append(r.Videos, protocol.MediaReference{Kind: "video", ID: "live", Order: 1})
	r.Inputs = append(r.Videos, r.Audios...)
	graph, err = comfyH3Graph(r, nil, Input{Metadata: map[string]any{"videoMutedInputs": []string{"muted"}}})
	if err != nil {
		t.Fatal(err)
	}
	inputs := graph["947"].Inputs
	if inputs["ref_video_audios.ref_video_audio_0"] != nil || !reflect.DeepEqual(inputs["ref_video_audios.ref_video_audio_1"], []any{"media1", 2}) ||
		!reflect.DeepEqual(inputs["ref_audios.ref_audio_0"], []any{"media2", 0}) || inputs["prompt"] != "<Video 2> <Audio 2>" {
		t.Fatalf("soundtrack and standalone reference mismatch: %v", inputs)
	}
}
