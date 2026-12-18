package generation

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/outbound"
)

type videoTestCache string

func (p videoTestCache) PartialPath() string { return string(p) }

func TestVideoDownloadLocalChannelScope(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("download reached another local port")
	}))
	defer other.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/redirect" {
			t.Errorf("unexpected local request: %s", r.URL.Path)
		}
		http.Redirect(w, r, other.URL, http.StatusFound)
	}))
	defer server.Close()
	route, err := outbound.DesktopChannelRoute(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	ctx := route.Bind(context.Background())
	policy := fastPolicy(1, SleepContext)
	for _, target := range []struct {
		ctx context.Context
		url string
	}{{context.Background(), server.URL}, {ctx, other.URL}} {
		if _, _, err := RunVideoDownload(target.ctx, "original", policy, downloadFrom(target.url)); err == nil {
			t.Fatal("accepted local download without a matching channel")
		}
	}
	_, _, err = RunVideoDownload(ctx, "original", policy, downloadFrom(server.URL+"/redirect"))
	var status HTTPError
	if !errors.As(err, &status) || status.StatusCode != http.StatusFound {
		t.Fatalf("channel must stop at the redirect: %v", err)
	}
}

func TestVideoStatusQueryDoesNotConsumeDownloadPartial(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	partial := filepath.Join(t.TempDir(), "video.part")
	retained := []byte("retained video bytes")
	if err := os.WriteFile(partial, retained, 0600); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "" {
			t.Error("status query received video range")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"status":"completed"}`)
	}))
	defer server.Close()
	ctx := context.WithValue(context.Background(), videoDownloadPartialContext{}, partial)
	var status map[string]interface{}
	if err := GetJSON(ctx, Config{BaseURL: server.URL}, "/status", &status); err != nil {
		t.Fatal(err)
	}
	if status["status"] != "completed" {
		t.Fatalf("status = %v", status)
	}
	got, err := os.ReadFile(partial)
	if err != nil || !bytes.Equal(got, retained) {
		t.Fatalf("status query changed partial: %q, %v", got, err)
	}
}

func TestVideoDownloadResumeRetainsAdmissionAndFailureReceipt(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "65536")
		_, _ = w.Write(bytes.Repeat([]byte("v"), 1024))
		w.(http.Flusher).Flush()
	}))
	defer server.Close()
	limits, receipts, progress := &deliveryCircuitLimits{}, &recordingReceipts{}, &fakeDeliveryPort{}
	ctx := WithRuntime(context.Background(), Runtime{
		Limits: limits, Receipts: receipts, Delivery: progress,
		Call: CallMeta{ChannelID: "video", RequestKind: "download"},
	})
	_, _, err := RunVideoDownload(ctx, "original", fastPolicy(1, SleepContext), downloadFrom(server.URL))
	if !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("short read error = %v", err)
	}
	if limits.checks != 0 || limits.results != 0 || limits.acquired != 1 || limits.released != 1 {
		t.Fatalf("download admission = %+v", limits)
	}
	observed := receipts.snapshot()
	if len(observed) != 1 || observed[0].ReceivedBytes != 1024 || !errors.Is(observed[0].Err, io.ErrUnexpectedEOF) {
		t.Fatalf("missing partial read evidence: %+v", observed)
	}
	runtime, _ := RuntimeFromContext(observed[0].Request.Context())
	if runtime.Call.ConcurrencyLimit != 1 {
		t.Fatal("missing admission limit in receipt")
	}
	reports := progress.snapshot()
	last := reports[len(reports)-1]
	if last.DownloadedBytes != 1024 || last.TotalBytes != 65536 {
		t.Fatalf("short read lost progress: %+v", last)
	}
}

func TestVideoDownloadResumesAcrossWorkerAndSignedRedirect(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	payload := bytes.Repeat([]byte("video data\x00"), 32<<10)
	partial := filepath.Join(t.TempDir(), "video.part")
	var offsets []int
	complete := false
	media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("X-Secret") != "" {
			t.Error("gateway credential leaked")
		}
		start := 0
		if value := r.Header.Get("Range"); value != "" {
			start, _ = strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(value, "bytes="), "-"))
			if r.Header.Get("If-Range") != `"v1"` {
				t.Error("missing strong validator")
			}
		}
		offsets = append(offsets, start)
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)-start))
		if start > 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(payload)-1, len(payload)))
			w.WriteHeader(206)
		}
		data := payload[start:]
		if !complete {
			data = data[:16<<10]
		}
		_, _ = w.Write(data)
		w.(http.Flusher).Flush()
	}))
	defer media.Close()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Fatal("result recovery submitted generation")
		}
		http.Redirect(w, r, media.URL+"/original.mp4?signature=changed", 302)
	}))
	defer gateway.Close()
	config := Config{BaseURL: gateway.URL + "/v1", APIKey: "test-key"}
	ctx := WithRuntime(context.Background(), Runtime{DownloadCache: videoTestCache(partial)})
	policy := DefaultVideoPollPolicy()
	policy.MaxDownloadTries = 1
	policy.Sleep = func(context.Context, time.Duration) error { return nil }
	_, _, err := RunVideoDownload(ctx, "original", policy, videoResultDownloader(config, gateway.URL+"/v1/videos/original/content?signature=old", "original"))
	if err == nil {
		t.Fatal("incomplete response succeeded")
	}
	info, err := os.Stat(partial)
	if err != nil || info.Size() != 16<<10 {
		t.Fatalf("partial not retained: info=%v err=%v", info, err)
	}
	sidecar, _ := os.ReadFile(partial + ".json")
	if bytes.Contains(sidecar, []byte("signature=")) {
		t.Fatal("signed query persisted")
	}
	complete = true
	data, _, err := RunVideoDownload(ctx, "original", policy, videoResultDownloader(config, gateway.URL+"/v1/videos/original/content?signature=new", "original"))
	if err != nil || !bytes.Equal(data, payload) {
		t.Fatalf("resume failed: len=%d err=%v", len(data), err)
	}
	if len(offsets) != 2 || offsets[0] != 0 || offsets[1] != 16<<10 {
		t.Fatalf("did not resume across redirect and worker: %v", offsets)
	}
	if _, err = os.Stat(partial); !os.IsNotExist(err) {
		t.Fatal("completed partial not cleaned")
	}
}

func TestVideoDownloadResumesThroughHTTPProxy(t *testing.T) {
	payload := bytes.Repeat([]byte("proxied-video"), 4096)
	requests := 0
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		start := 0
		if value := r.Header.Get("Range"); value != "" {
			start, _ = strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(value, "bytes="), "-"))
		}
		w.Header().Set("ETag", `"proxy-v1"`)
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)-start))
		if start > 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(payload)-1, len(payload)))
			w.WriteHeader(206)
		}
		if requests == 1 {
			_, _ = w.Write(payload[:8192])
			w.(http.Flusher).Flush()
			return
		}
		if start != 8192 {
			t.Errorf("proxy retry started at %d", start)
		}
		_, _ = w.Write(payload[start:])
	}))
	defer proxy.Close()
	t.Setenv("HTTP_PROXY", proxy.URL)
	t.Setenv("http_proxy", proxy.URL)
	t.Setenv("NO_PROXY", "")
	t.Setenv("no_proxy", "")
	policy := DefaultVideoPollPolicy()
	policy.Sleep = func(context.Context, time.Duration) error { return nil }
	data, _, err := RunVideoDownload(context.Background(), "original", policy, videoResultDownloader(Config{}, "http://1.1.1.1/video.mp4", "original"))
	if err != nil || !bytes.Equal(data, payload) || requests != 2 {
		t.Fatalf("proxied resume requests=%d bytes=%d err=%v", requests, len(data), err)
	}
}
