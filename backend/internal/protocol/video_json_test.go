package protocol

import (
	"context"
	"testing"
)

func TestOpenAIVideosVariantOptions(t *testing.T) {
	adapter := officialPackageAdapter(t, "openai-videos.vetra-plugin", "openai-video")
	for _, tc := range []struct {
		options map[string]map[string]any
		want    float64
	}{
		{map[string]map[string]any{"newapi": {"variants": 2}}, 2},
		{map[string]map[string]any{"openai-video": {"variants": 3}, "newapi": {"variants": 2}}, 3},
	} {
		spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: GenerationRequest{
			Capability: CapabilityVideo, Model: "sora-2", Prompt: "move", ProviderOptions: tc.options,
		}})
		if err != nil {
			t.Fatal(err)
		}
		if got := manifestTestBody(t, spec)["variants"]; got != tc.want {
			t.Fatalf("options=%v variants=%v, want %v", tc.options, got, tc.want)
		}
	}
}

func TestOpenAIVideosRejectsMediaItCannotSend(t *testing.T) {
	a := officialPackageAdapter(t, "openai-videos.vetra-plugin", "openai-video")
	for name, request := range map[string]GenerationRequest{
		"two images": {Images: []MediaReference{{URL: "https://example.com/a.png"}, {URL: "https://example.com/b.png"}}},
		"video":      {Videos: []MediaReference{{URL: "https://example.com/a.mp4"}}},
		"audio":      {Audios: []MediaReference{{URL: "https://example.com/a.wav"}}},
		"last frame": {Images: []MediaReference{{URL: "https://example.com/a.png", Role: "last_frame"}}},
		"mask":       {Images: []MediaReference{{URL: "https://example.com/a.png", Role: "mask"}}},
	} {
		t.Run(name, func(t *testing.T) {
			request.Capability, request.Model, request.Prompt = CapabilityVideo, "seedance-2.5", "move"
			if _, err := a.BuildCreate(context.Background(), RequestContext{Request: request}); err == nil {
				t.Fatal("unsupported media was silently dropped")
			}
		})
	}
	for _, images := range [][]MediaReference{nil, {{URL: "https://example.com/a.png"}}} {
		spec, err := a.BuildCreate(context.Background(), RequestContext{Request: GenerationRequest{Model: "sora-2", Prompt: "move", Images: images}})
		if err != nil || spec.ContentType != "multipart/form-data" || len(spec.Files) != len(images) {
			t.Fatalf("spec=%+v err=%v", spec, err)
		}
	}
}
