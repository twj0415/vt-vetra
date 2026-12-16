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

	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/protocol"
)

func metasoSpec(t *testing.T, input Input) (protocol.RequestSpec, error) {
	t.Helper()
	adapter, ok := LoadOfficialFallbackRegistry().Resolve(input.Config.InterfaceType)
	if !ok {
		t.Fatal("missing packaged adapter", input.Config.InterfaceType)
	}
	ctx := context.Background()
	request := ProtocolRequestFromInput(input)
	if err := prepareModelParameters(ctx, input, adapter.Metadata(), &request); err != nil {
		return protocol.RequestSpec{}, err
	}
	request.Extra["idempotencyKey"] = "00000000-0000-4000-a000-000000000001"
	return adapter.BuildCreate(ctx, protocol.RequestContext{Request: request})
}

func TestMetasoPackagedCapabilities(t *testing.T) {
	for _, id := range []string{"metaso-video", "metaso-h3-image"} {
		adapter, ok := LoadOfficialFallbackRegistry().Resolve(id)
		if !ok {
			t.Fatal(id)
		}
		for model, raw := range adapter.Metadata().ModelCapabilities {
			profile, err := modelcatalog.DecodeModelCapabilityConfig(string(raw))
			if err != nil {
				t.Fatal(err)
			}
			kind := string(adapter.Metadata().Categories[0])
			if _, err := modelcatalog.NormalizeModelCapabilityConfigForModel(kind, id, model, profile); err != nil {
				t.Fatal(model, err)
			}
			input := Input{Mode: kind, Prompt: "a static view", Config: Config{Model: model, InterfaceType: id, VideoSeconds: "6", Count: "1"}}
			if profile.Video != nil {
				input.Config.VQuality = profile.Video.DefaultResolution
				input.Config.Size = "16:9"
			}
			spec, err := metasoSpec(t, input)
			if err != nil {
				t.Fatal(model, err)
			}
			body := spec.Body.(map[string]any)
			if spec.Headers["Idempotency-Key"] == "" || body["model"] != model {
				t.Fatal(model, spec)
			}
			if model == "MiniMax-H3" && (body["context_ir_enabled"] != nil || body["generate_audio"] != true) {
				t.Fatal(body)
			}
			if model == "happywan" && (body["generate_audio"] != nil || body["model_parameters"].(map[string]any)["generate_audio"] != true) {
				t.Fatal(body)
			}
			if kind == "image" && body["size"] != "2560x1440" {
				t.Fatal(body)
			}
		}
	}
}

func TestMetasoModelWithoutTemplate(t *testing.T) {
	input := Input{Mode: "video", Prompt: "静止", Config: Config{
		Model: "future-video", InterfaceType: "metaso-video", VideoSeconds: "6", Size: "16:9",
	}}
	spec, err := metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body := spec.Body.(map[string]any)
	if body["model"] != input.Config.Model || body["resolution"] != "720p" || body["source_task_id"] != nil || body["fast_mode"] != nil {
		t.Fatal(body)
	}
	profile := modelcatalog.DefaultModelCapabilityConfigForModel(input.Config.InterfaceType, input.Config.Model)
	profile.Video.Duration.Max = 60
	profile.Video.Resolutions = []string{"4K"}
	profile.Video.DefaultResolution = "4K"
	profile.Video.References.MaxImages = 0
	input.Config.CapabilityConfig = profile
	input.Config.VideoSeconds = "60"
	spec, err = metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body = spec.Body.(map[string]any)
	if body["resolution"] != "4K" || fmt.Sprint(body["duration"]) != "60" {
		t.Fatal(body)
	}
	input.Config.VideoSeconds = "61"
	if _, err := metasoSpec(t, input); err == nil || !strings.Contains(err.Error(), "时长") {
		t.Fatal("ignored channel duration", err)
	}
	input.Config.VideoSeconds = "6"
	input.ReferenceImages = []Media{{ID: "frame", URL: "https://example.com/frame.jpg"}}
	if _, err := metasoSpec(t, input); err == nil || !strings.Contains(err.Error(), "参考图") {
		t.Fatal("ignored channel reference limits", err)
	}
	input.ReferenceImages = nil
	profile.Parameters = map[string]modelcatalog.GenerationParameter{"mode": {Type: "string"}}
	input.Metadata = map[string]any{"providerOptions": map[string]any{"metaso-video": map[string]any{"mode": "regeneration"}}}
	if _, err := metasoSpec(t, input); err == nil || !strings.Contains(err.Error(), "不支持参数") {
		t.Fatal("accepted an undeclared extension", err)
	}
	input = Input{Mode: "image", Prompt: "夕阳", Config: Config{Model: "future-image", InterfaceType: "metaso-h3-image", Count: "1"}}
	spec, err = metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body = spec.Body.(map[string]any)
	if body["model"] != input.Config.Model || body["size"] != "1024x1024" || body["enhance_prompt"] != nil {
		t.Fatal(body)
	}
	input.Config.Model = ""
	if _, err := metasoSpec(t, input); err == nil {
		t.Fatal("accepted an empty model ID")
	}
}

func TestMetasoChannelOptionsAndFrameRules(t *testing.T) {
	options := map[string]any{"context_ir_enabled": "off", "fast_mode": true}
	input := Input{Mode: "video", Prompt: "a static view", Config: Config{Model: "MiniMax-H3", InterfaceType: "metaso-video", VideoSeconds: "30", VQuality: "768", Size: "16:9", VideoGenerateAudio: "false"}, Metadata: map[string]any{"providerOptions": map[string]any{"metaso-video": options}, "videoStartFrameNodeId": "a", "videoEditOperation": "reference_to_video"}, ReferenceImages: []Media{{ID: "a", URL: "https://example.com/a.jpg"}, {ID: "b", URL: "https://example.com/b.jpg"}}}
	spec, err := metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body := spec.Body.(map[string]any)
	content := body["content"].([]any)
	if body["resolution"] != "768P" || body["generate_audio"] != false || body["context_ir_enabled"] != false || body["fast_mode"] != true || content[1].(map[string]any)["role"] != "first_frame" || content[2].(map[string]any)["role"] != "reference_image" {
		t.Fatal(body)
	}
	input.Config.VQuality = "2K"
	if _, err = metasoSpec(t, input); err == nil {
		t.Fatal("accepted 30s at 2K")
	}
	input.Config.Model, input.Config.VQuality, input.Metadata["providerOptions"] = "happywan", "720p", nil
	if _, err = metasoSpec(t, input); err == nil {
		t.Fatal("accepted happywan mixed references")
	}
	input.ReferenceImages = nil
	input.Metadata = map[string]any{"providerOptions": map[string]any{"metaso-video": map[string]any{"seed": float64(0)}}}
	spec, err = metasoSpec(t, input)
	if err != nil || spec.Body.(map[string]any)["model_parameters"].(map[string]any)["seed"] != float64(0) {
		t.Fatal(err, spec.Body)
	}
}

func TestMetasoFileFrameRoles(t *testing.T) {
	options := map[string]any{"file_ids": "first_frame:123,last_frame:456,789"}
	input := Input{Mode: "video", Prompt: "转场", Config: Config{InterfaceType: "metaso-video", Model: "MiniMax-H3", VideoSeconds: "6", Size: "16:9"}, Metadata: map[string]any{"providerOptions": map[string]any{"metaso-video": options}}}
	spec, err := metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	blocks := spec.Body.(map[string]any)["content"].([]any)
	for i, role := range []string{"first_frame", "last_frame", "reference_image"} {
		if blocks[i+1].(map[string]any)["role"] != role {
			t.Fatal(blocks)
		}
	}
	input.Metadata["videoStartFrameNodeId"] = "a"
	input.ReferenceImages = []Media{{ID: "a", URL: "https://example.com/a.jpg"}}
	if _, err = metasoSpec(t, input); err == nil || !strings.Contains(err.Error(), "各限一张") {
		t.Fatal("duplicate first frame", err)
	}
	options["file_ids"] = "last_frame:456"
	if _, err = metasoSpec(t, input); err != nil {
		t.Fatal(err)
	}
}

func TestMetasoImageSlots(t *testing.T) {
	input := Input{Mode: "image", Prompt: "用@图片1的颜色调整图片2，保留图片10", Config: Config{InterfaceType: "metaso-h3-image", Model: "MiniMax-H3-Image", Size: "2560x1440", SystemPrompt: "水彩"}, Metadata: map[string]any{"providerOptions": map[string]any{"metaso-h3-image": map[string]any{"file_ids": "1,2"}}}}
	spec, err := metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	if prompt := spec.Body.(map[string]any)["prompt"]; prompt != "水彩\n\n用<Picture 1>的颜色调整<Picture 2>，保留图片10" {
		t.Fatal(prompt)
	}
	input.Prompt = strings.Repeat("图", 1992) + "@图片1"
	if _, err = metasoSpec(t, input); err == nil {
		t.Fatal("accepted more than 2000 characters after slot replacement")
	}
}

func TestMetasoImageAndRegeneration(t *testing.T) {
	input := Input{Mode: "image", Prompt: "<Picture 1>", Config: Config{InterfaceType: "metaso-h3-image", Model: "MiniMax-H3-Image", Size: "5472x3072"}, ReferenceImages: []Media{{URL: "https://example.com/a.jpg"}}, Metadata: map[string]any{"providerOptions": map[string]any{"metaso-h3-image": map[string]any{"output_format": "png", "enhance_prompt": false}}}}
	spec, err := metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body := spec.Body.(map[string]any)
	if body["output_compression"] != nil || body["enhance_prompt"] != false || body["images"].([]any)[0].(map[string]any)["image_url"] != "https://example.com/a.jpg" {
		t.Fatal(body)
	}
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/minimax/v2/query/video_generation/123" {
			t.Error(r.Method, r.URL.Path)
		}
		fmt.Fprintf(w, `{"task":{"id":"123","model":"MiniMax-H3","resolution":"768P","status":"succeeded","created_at":%d,"duration":15}}`, time.Now().Unix())
	}))
	defer server.Close()
	input = Input{Mode: "video", Prompt: "升级", Config: Config{InterfaceType: "metaso-video", BaseURL: server.URL + "/api/minimax", Model: "MiniMax-H3", VideoSeconds: "6", Size: "16:9"}, Metadata: map[string]any{"providerOptions": map[string]any{"metaso-video": map[string]any{"mode": "regeneration", "source_task_id": "123"}}}}
	spec, err = metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body = spec.Body.(map[string]any)
	if spec.Path != "/v2/video_regeneration" || body["content"] != nil || body["source_task_id"] != "123" || body["resolution"] != "2K" || body["fast_mode"] != nil || body["duration"] != nil {
		t.Fatal(spec)
	}
	input.VideoCapability = &VideoCapabilityConfig{Resolutions: []string{"2K"}, MaxDurationByResolution: map[string]int{"2K": 10}}
	if _, err = metasoSpec(t, input); err == nil || !strings.Contains(err.Error(), "10 秒") {
		t.Fatal("channel duration limit was ignored", err)
	}
	input.VideoCapability = nil
	input.Metadata = map[string]any{"providerOptions": map[string]any{"metaso-video": map[string]any{"mode": "base_video"}}}
	input.ReferenceVideos = []Media{{URL: "https://example.com/base.mp4", Width: 1344, Height: 768, DurationMs: 6000}}
	spec, err = metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body = spec.Body.(map[string]any)
	if body["source_task_id"] != nil || body["content"].([]any)[1].(map[string]any)["role"] != "base_video" {
		t.Fatal(body)
	}
}

func TestMetasoPollAndTail(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	video := unifiedVideoPayload(t)
	var endpoint string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/minimax/v2/video_generation":
			if r.Header.Get("Idempotency-Key") == "" {
				t.Error("missing idempotency key")
			}
			fmt.Fprint(w, `{"task_id":"123"}`)
		case "/api/minimax/v2/query/video_generation/123":
			if r.URL.Query().Get("return_result_prompt") != "true" {
				t.Error(r.URL)
			}
			fmt.Fprintf(w, `{"task":{"id":"123","content":{"url":"%s/123/content?signature=abc"},"status":"succeeded","result_prompt":"final","usage":{"total_seconds":6}}}`, endpoint)
		case "/123/content":
			w.Header().Set("Content-Type", "video/mp4")
			w.Write(video)
		case "/123/last-frame":
			if r.URL.Query().Get("signature") != "abc" {
				t.Error("signature missing")
			}
			w.Write([]byte{0xff, 0xd8, 0xff, 0x01})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	endpoint = server.URL
	input := Input{Mode: "video", Prompt: "静止", Config: Config{InterfaceType: "metaso-video", BaseURL: endpoint + "/api/minimax", Model: "MiniMax-H3", VideoSeconds: "6", Size: "16:9"}, Metadata: map[string]any{"providerOptions": map[string]any{"metaso-video": map[string]any{"generate_tail_frame": true}}}}
	policy := DefaultVideoPollPolicy()
	policy.InitialDelay = 0
	policy.Interval = time.Millisecond
	result, err := RunVideoTaskWithPolicy(context.Background(), input, policy)
	if err != nil {
		t.Fatal(err)
	}
	if result["resultPrompt"] != "final" || result["tailFrame"] == nil || result["usage"] == nil {
		delete(result, "video")
		data, _ := json.Marshal(result)
		t.Fatal(string(data))
	}
}

func TestMetasoContextIRAndOwnedFiles(t *testing.T) {
	options := map[string]any{"file_ids": "123,video:456,audio:789"}
	input := Input{Mode: "text", Prompt: "夕阳", Config: Config{Model: "MiniMax-H3", InterfaceType: "metaso-h3-ir", VideoSeconds: "30", Size: "9:16", VQuality: "2K"}, Metadata: map[string]any{"providerOptions": map[string]any{"metaso-h3-ir": options}}}
	spec, err := metasoSpec(t, input)
	if err != nil {
		t.Fatal(err)
	}
	body := spec.Body.(map[string]any)
	if body["resolution"] != nil || body["fast_mode"] != nil || spec.Path != "/v2/h3_context_ir" || body["ratio"] != "9:16" || fmt.Sprint(body["duration"]) != "30" {
		t.Fatal(body)
	}
	blocks := body["content"].([]any)
	if len(blocks) != 4 || blocks[1].(map[string]any)["image_url"].(map[string]any)["url"] != "mm_file://123" || blocks[3].(map[string]any)["role"] != "reference_audio" {
		t.Fatal(blocks)
	}
	options["callback_url"] = "https://127.0.0.1/private"
	if _, err = metasoSpec(t, input); err == nil {
		t.Fatal("accepted non-public callback")
	}
	delete(options, "callback_url")
	options["file_ids"] = "1,2,3,4,5,6,7,8,9,10"
	if _, err = metasoSpec(t, input); err == nil {
		t.Fatal("accepted 10 images")
	}
	options["file_ids"] = "1,2"
	input.Config.VideoSeconds = "31"
	if _, err = metasoSpec(t, input); err == nil {
		t.Fatal("accepted 31 seconds")
	}
}

func TestMetasoImageAndIRPolling(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	var imagePolls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/minimax/v2/image_generation", "/api/minimax/v2/h3_context_ir":
			if r.Method != http.MethodPost || r.Header.Get("Idempotency-Key") == "" {
				t.Error("invalid create", r.Method, r.URL.Path)
			}
			fmt.Fprint(w, `{"task_id":"123"}`)
		case "/api/minimax/v2/query/image_generation/123":
			if imagePolls.Add(1) == 1 {
				fmt.Fprint(w, `{"task":{"status":"pending","enhanced_prompt":"partial"}}`)
				return
			}
			fmt.Fprint(w, `{"task":{"status":"succeeded","enhanced_prompt":"sunset","seed":42,"content":{"url":"https://example.com/image?signature=abc","file_id":"321"}}}`)
		case "/api/minimax/v2/query/video_generation/123":
			fmt.Fprint(w, `{"task":{"status":"succeeded","content":{"prompt":"warm sunset"}}}`)
		default:
			t.Error(r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	policy := DefaultVideoPollPolicy()
	policy.InitialDelay = 0
	policy.Interval = time.Millisecond
	for _, input := range []Input{
		{Mode: "image", Config: Config{Model: "MiniMax-H3-Image", InterfaceType: "metaso-h3-image"}},
		{Mode: "text", Config: Config{Model: "MiniMax-H3", InterfaceType: "metaso-h3-ir", VideoSeconds: "6", Size: "16:9"}},
	} {
		input.Config.BaseURL = server.URL + "/api/minimax/v1"
		input.Prompt = "sunset"
		adapter, ok := LoadOfficialFallbackRegistry().Resolve(input.Config.InterfaceType)
		if !ok {
			t.Fatal(input.Config.InterfaceType)
		}
		output, err := RunProtocolAdapterTaskWithPolicy(context.Background(), input, adapter, policy)
		if err != nil || output["providerRequestId"] != "123" {
			t.Fatal(err, output)
		}
		if input.Mode == "text" {
			if output["text"] != "warm sunset" {
				t.Fatal(output)
			}
			continue
		}
		usage, _ := output["usage"].(map[string]any)
		if imagePolls.Load() != 2 || output["resultPrompt"] != "sunset" || usage["fileId"] != "321" || fmt.Sprint(usage["seed"]) != "42" {
			t.Fatal(output)
		}
		if output["images"].([]any)[0].(map[string]any)["url"] != "https://example.com/image?signature=abc" {
			t.Fatal(output)
		}
	}
}

func TestMetasoBaseVideoPreflight(t *testing.T) {
	if validateMetasoBaseVideo(Media{Width: 1345, Height: 768}, 15) == nil {
		t.Fatal("accepted unaligned source")
	}
	if validateMetasoBaseVideo(Media{DurationMs: 15083}, 15) != nil || validateMetasoBaseVideo(Media{DurationMs: 15083}, 10) == nil {
		t.Fatal("invalid source duration handling")
	}
	if validateMetasoBaseVideo(Media{DataURL: DataURL("video/mp4", []byte("invalid"))}, 15) == nil {
		t.Fatal("accepted source without audio")
	}
}
