package generation

import (
	"context"
	"errors"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/protocol"
)

type rejectedChannelConfig struct{ ConfigPort }

func (rejectedChannelConfig) Resolve(Config) (Config, error) {
	return Config{}, errors.New("系统渠道不存在或已停用")
}

func TestConfigPreparationOnlyProvesNewRequestUnsent(t *testing.T) {
	for _, requestID := range []string{"", "existing"} {
		ctx := WithRuntime(context.Background(), Runtime{Config: rejectedChannelConfig{}, Call: CallMeta{ProviderRequestID: requestID}})
		_, err := Execute(ctx, Input{Mode: "image", Prompt: "test"})
		if err == nil || SafeRouteRejection(err) != (requestID == "") || ClassifyError(err).Category == CategoryInputInaccessible {
			t.Fatalf("channel error with request ID %q: %v, %+v", requestID, err, ClassifyError(err))
		}
	}
}

func TestProtocolValidationIsConfirmedBeforeDispatch(t *testing.T) {
	adapter, ok := LoadOfficialFallbackRegistry().Resolve("agnes-image")
	if !ok {
		t.Fatal("Agnes image protocol is unavailable")
	}
	_, err := RunProtocolAdapterTaskWithPolicy(context.Background(), Input{
		Mode: "image",
		Config: Config{
			Model:         "agnes-image",
			InterfaceType: "agnes-image",
			Size:          "9:21",
			BaseURL:       "https://provider.invalid",
		},
	}, adapter, VideoPollPolicy{})
	var preparation RequestPreparationError
	if !errors.As(err, &preparation) || !strings.Contains(err.Error(), "比例") {
		t.Fatalf("expected unsupported aspect ratio to fail before dispatch: %v", err)
	}
	if failure := ClassifyError(err); failure.Uncertain || !SafeRouteRejection(err) {
		t.Fatalf("local validation was classified as uncertain submission: %#v", failure)
	}
}

func TestAgnesLocalReferenceHydratesWithoutUpload(t *testing.T) {
	registry := LoadOfficialFallbackRegistry()
	adapter, ok := registry.Resolve("agnes-image")
	if !ok {
		t.Fatal("Agnes image protocol is unavailable")
	}
	var events []string
	storage := &referenceStorageFixture{}
	ctx := WithProtocolRegistry(context.Background(), registry)
	ctx = WithRuntime(ctx, Runtime{Resources: stageResources{events: &events}, ReferenceStorage: storage})
	input := Input{
		Mode:            "image",
		Config:          Config{InterfaceType: "agnes-image", Model: "agnes-image", BaseURL: "https://provider.invalid"},
		ReferenceImages: []Media{{StorageKey: "resource:one"}},
	}
	if err := ValidateMediaTransport(ctx, input); err != nil {
		t.Fatal(err)
	}
	if err := HydrateMedia(ctx, "owner", &input, MediaHydrationPolicyFor(ctx, input)); err != nil {
		t.Fatal(err)
	}
	if storage.uploads != 0 {
		t.Fatalf("inline reference triggered %d public uploads", storage.uploads)
	}
	if len(events) != 1 || events[0] != "hydrate" {
		t.Fatalf("local resource was not read: %v", events)
	}
	spec, err := adapter.BuildCreate(ctx, protocol.RequestContext{Request: ProtocolRequestFromInput(input)})
	if err != nil {
		t.Fatal(err)
	}
	extra := ProtocolBodyObject(ProtocolBodyObject(spec.Body)["extra_body"])
	if images, ok := extra["image"].([]any); !ok || len(images) != 1 || images[0] != "data:image/png;base64,aW1hZ2U=" {
		t.Fatalf("image = %#v, want inline local image", extra["image"])
	}
}

func TestMultipartPreparationCannotBeAnUncertainPaidSubmission(t *testing.T) {
	_, _, err := ExecuteProtocolBinaryRequest(context.Background(), Config{}, protocol.RequestSpec{Method: "POST", Path: "/videos", ContentType: "multipart/form-data", Files: []protocol.RequestFilePart{{Name: "input_reference", Reference: protocol.MediaReference{DataURL: "data:image/png;base64,invalid"}}}})
	var preparation RequestPreparationError
	if !errors.As(err, &preparation) {
		t.Fatalf("expected pre-dispatch preparation error: %v", err)
	}
	classified := ClassifyError(UncertainVideoSubmission(context.Background(), err))
	if classified.Uncertain || classified.Category == CategorySubmissionUncertain {
		t.Fatalf("unsent POST classified as paid uncertainty: %#v", classified)
	}
}

func TestBlockedMultipartReferenceIsNotAChannelAddressFailure(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	_, _, err := ExecuteProtocolBinaryRequest(context.Background(), Config{}, protocol.RequestSpec{
		Method: "POST", Path: "/videos", ContentType: "multipart/form-data",
		Files: []protocol.RequestFilePart{{Name: "input_reference", Reference: protocol.MediaReference{URL: "https://127.0.1.1/reference.png"}}},
	})
	if failure := ClassifyError(err); failure.Category != CategoryInputInaccessible || !strings.Contains(err.Error(), "不允许访问") {
		t.Fatalf("blocked reference should identify the input: %v (%+v)", err, failure)
	}
}
