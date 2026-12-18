package generation

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/protocol"
)

type imageReplayProbeTransport func(*http.Request) (*http.Response, error)

func (f imageReplayProbeTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestImageReplayMetadataUsesOnlyMatchingChannelProxy(t *testing.T) {
	var connects atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodConnect || req.Host != "model.invalid:443" {
			t.Errorf("unexpected proxy request: %s %s", req.Method, req.Host)
		}
		connects.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer proxy.Close()
	t.Setenv("HTTPS_PROXY", proxy.URL)
	t.Setenv("NO_PROXY", "excluded.invalid")
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	const base = "https://model.invalid/v1"
	route, err := outbound.DesktopChannelRoute(base)
	if err != nil || !route.Active() {
		t.Fatalf("missing proxy route: %v", err)
	}
	ctx := route.Bind(context.Background())
	other, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://127.0.1.1/v1/images/generations", nil)
	if _, err := NegotiateImageReplay(other); err == nil || !SafeRouteRejection(err) || connects.Load() != 0 {
		t.Fatalf("other origin escaped direct validation: %v", err)
	} else if f := ClassifyError(err); f.Category != CategoryChannelAddress || f.Uncertain || !f.BlocksAutomaticRetry() || !strings.Contains(f.Reason, "未发送") {
		t.Fatalf("address rejection lost its local diagnosis: %+v", f)
	}
	prev := imageReplayProbeRetryDelay
	imageReplayProbeRetryDelay = 0
	defer func() { imageReplayProbeRetryDelay = prev }()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, base+"/images/generations", nil)
	got, err := NegotiateImageReplay(req)
	if err != nil || got != req || connects.Load() != imageReplayProbeAttempts {
		t.Fatalf("expected proxy DNS and normal probe fallback: connects=%d err=%v", connects.Load(), err)
	}
}

func TestImageReplayMetadataFailureStopsBeforePaidPost(t *testing.T) {
	// Only an expired task deadline stops before the POST; a flaky probe falls back.
	expired, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	req, _ := http.NewRequestWithContext(expired, "POST", "https://8.8.8.8/v1/images/generations", nil)
	calls := 0
	client := &http.Client{Transport: imageReplayProbeTransport(func(probe *http.Request) (*http.Response, error) {
		calls++
		if probe.Method != "GET" {
			t.Fatal("paid request dispatched after metadata failure")
		}
		return nil, context.DeadlineExceeded
	})}
	got, err := negotiateImageReplay(req, client)
	if got != nil || !errors.Is(err, context.DeadlineExceeded) || calls != 0 {
		t.Fatalf("probe failure allowed submission: %v %v %d", got, err, calls)
	}
	var preparation RequestPreparationError
	if !errors.As(err, &preparation) || !SafeRouteRejection(err) {
		t.Fatalf("metadata failure lost pre-dispatch evidence: %v", err)
	}
	failure := ClassifyError(err)
	if failure.Category != CategoryRequestNotSent || failure.Uncertain || failure.BlocksManualRetry() {
		t.Fatalf("metadata failure became a paid submission: %+v", failure)
	}
	persisted := ClassifyText(failure.UserMessage())
	if persisted.Category != CategoryRequestNotSent || persisted.Uncertain || persisted.BlocksManualRetry() {
		t.Fatalf("persisted metadata failure lost unsent evidence: %+v", persisted)
	}
}

func TestImageReplayMetadataBudgetAllowsTLSHandshake(t *testing.T) {
	request, _ := http.NewRequest(http.MethodPost, "https://8.8.8.8/v1/images/generations", nil)
	client := &http.Client{Transport: imageReplayProbeTransport(func(probe *http.Request) (*http.Response, error) {
		deadline, ok := probe.Context().Deadline()
		if !ok || time.Until(deadline) <= 15*time.Second || time.Until(deadline) > 20*time.Second {
			t.Fatalf("metadata deadline cuts off the transport TLS budget: %v", deadline)
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("{}")), Request: probe}, nil
	})}
	negotiated, err := negotiateImageReplay(request, client)
	if err != nil || negotiated != request {
		t.Fatalf("metadata negotiation failed: %v", err)
	}
}

func TestImageReplayMetadataNetworkFailureFallsBackToSinglePost(t *testing.T) {
	previous := imageReplayProbeRetryDelay
	imageReplayProbeRetryDelay = 0
	defer func() { imageReplayProbeRetryDelay = previous }()
	for _, cause := range []error{&net.DNSError{Err: "lookup failed", Name: "provider.invalid"}, errors.New("connection reset"), io.EOF} {
		request, _ := http.NewRequest(http.MethodPost, "https://8.8.8.8/v1/images/edits", nil)
		calls := 0
		client := &http.Client{Transport: imageReplayProbeTransport(func(probe *http.Request) (*http.Response, error) {
			calls++
			if probe.Method != http.MethodGet {
				t.Fatal("probe retry dispatched the paid request")
			}
			return nil, cause
		})}
		negotiated, err := negotiateImageReplay(request, client)
		if err != nil || negotiated != request || RecoverableImageEndpoint(negotiated) || calls != imageReplayProbeAttempts {
			t.Fatalf("flaky metadata must fall back to single POST: calls=%d err=%v", calls, err)
		}
	}
}

func TestImageReplayMetadataRetrySucceedsOnTransientFailure(t *testing.T) {
	previous := imageReplayProbeRetryDelay
	imageReplayProbeRetryDelay = 0
	defer func() { imageReplayProbeRetryDelay = previous }()
	request, _ := http.NewRequest(http.MethodPost, "https://8.8.8.8/v1/images/generations", nil)
	calls := 0
	client := &http.Client{Transport: imageReplayProbeTransport(func(probe *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return nil, io.EOF
		}
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"X-Image-Submission-Protocol": []string{ImageReplayProtocol}}, Body: io.NopCloser(strings.NewReader("{}")), Request: probe}, nil
	})}
	negotiated, err := negotiateImageReplay(request, client)
	if err != nil || calls != 2 || !RecoverableImageEndpoint(negotiated) {
		t.Fatalf("transient probe failure lost the replay protocol: calls=%d err=%v", calls, err)
	}
}

func TestGatewayQueueFullIsDefiniteRejection(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		want   bool
	}{
		{503, `image queue is full, please retry later (request id: 20261103100837572665453ZshWQ4Gs)`, true},
		{503, `{"error":{"message":"video queue is full, please retry later","code":"video_queue_full"}}`, true},
		{503, `{"error":{"code":"video_queue_full"}}`, true},
		{503, `{"error":{"message":"Upstream service temporarily unavailable"}}`, false},
		{503, `{"error":{"message":"queue is full, please retry later"},"task_id":"job-1"}`, false},
		{503, `<html><body>queue is full</body></html>`, false},
		{502, `queue is full, please retry later`, false},
	} {
		if got := GatewayQueueFull(tc.status, tc.body); got != tc.want {
			t.Fatalf("GatewayQueueFull(%d, %q) = %v", tc.status, tc.body, got)
		}
	}
}

func TestReferenceStorageNetworkFailureKeepsStorageDiagnosis(t *testing.T) {
	failure := ClassifyError(RequestPreparationError{Cause: ReferenceStoragePreparationError{Cause: context.DeadlineExceeded}})
	if failure.Category != CategoryProviderUnavailable || failure.ProviderCode != "reference_media_upload_failed" || failure.Uncertain || !failure.BlocksAutomaticRetry() {
		t.Fatalf("storage timeout lost storage-specific diagnosis: %+v", failure)
	}
}

func TestImageReplayNegotiatesProtocolWithoutHostList(t *testing.T) {
	for _, version := range []string{ImageReplayProtocol, "", "unknown-version"} {
		t.Run(version, func(t *testing.T) {
			req, _ := http.NewRequest("POST", "https://8.8.8.8/custom/v1/images/edits", strings.NewReader("image body"))
			req.Header.Set("Authorization", "Bearer fixture")
			req.Header.Set("Idempotency-Key", "original-key")
			calls := 0
			client := &http.Client{Transport: imageReplayProbeTransport(func(probe *http.Request) (*http.Response, error) {
				calls++
				if probe.Method != "GET" || probe.URL.String() != "https://8.8.8.8/custom/v1/models" || probe.Header.Get("Idempotency-Key") != "" || probe.Header.Get("Authorization") != "Bearer fixture" {
					t.Fatal("invalid metadata probe")
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"X-Image-Submission-Protocol": []string{version}}, Body: io.NopCloser(strings.NewReader(`{}`)), Request: probe}, nil
			})}
			negotiated, err := negotiateImageReplay(req, client)
			if err != nil || calls != 1 || RecoverableImageEndpoint(negotiated) != (version == ImageReplayProtocol) {
				t.Fatalf("negotiation: calls=%d err=%v", calls, err)
			}
			if req.Header.Get("Idempotency-Key") != "original-key" || RecoverableImageEndpoint(req) {
				t.Fatal("probe changed original request")
			}
		})
	}
}

func TestImageReplayMetadataRedirectNeverReceivesCredential(t *testing.T) {
	req, _ := http.NewRequest("POST", "https://8.8.8.8/v1/images/generations", nil)
	req.Header.Set("Authorization", "Bearer fixture")
	calls := 0
	client := &http.Client{Transport: imageReplayProbeTransport(func(probe *http.Request) (*http.Response, error) {
		calls++
		if calls > 1 {
			t.Fatal("credentialed metadata followed redirect")
		}
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": []string{"https://1.1.1.1/models"}}, Body: io.NopCloser(strings.NewReader("")), Request: probe}, nil
	})}
	got, err := negotiateImageReplay(req, client)
	if err != nil || calls != 1 || RecoverableImageEndpoint(got) {
		t.Fatalf("redirect negotiation: %v", err)
	}
}

func TestProtocolImageURLIsSavedBeforeAnyDownload(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	gets := 0
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { gets++ }))
	defer srv.Close()
	url := srv.URL + "/original.png"
	result, err := FinishProtocolResult(context.Background(), Config{}, "image", "original", &protocol.Result{Images: []protocol.MediaReference{{URL: url, Kind: "image"}}}, DefaultVideoPollPolicy())
	if err != nil || gets != 0 {
		t.Fatalf("image result downloaded before durable delivery: gets=%d err=%v", gets, err)
	}
	items := result["images"].([]interface{})
	if items[0].(map[string]interface{})["url"] != url {
		t.Fatalf("original image identity lost: %#v", result)
	}
}
