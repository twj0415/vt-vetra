package generation

import (
	"context"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/protocol"
)

func TestVideoJSONMissingPluginDoesNotSubmit(t *testing.T) {
	registry, _ := protocol.NewRegistry()
	ctx := WithProtocolRegistry(context.Background(), registry)
	for _, name := range []string{"seedance-2.5", "other-video"} {
		_, err := RunVideoTask(ctx, Input{Mode: "video", Config: Config{BaseURL: "https://example.invalid", InterfaceType: "video-generations-json", Model: name}})
		if err == nil || !strings.Contains(err.Error(), "插件未安装") {
			t.Fatalf("model=%s err=%v", name, err)
		}
	}
}
