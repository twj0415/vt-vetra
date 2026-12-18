package generation

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
)

func TestComfyQueueOrderAndEventIsolation(t *testing.T) {
	queue := []byte(`{"queue_running":[[1,"active",{},{}]],"queue_pending":[[2,"a",{}],[5,"d",{}],[3,"b",{}],[4,"c",{}]]}`)
	if got, valid := comfyQueueProgress(queue, "c"); !valid || got.Phase != "queued" || got.Ahead != 3 {
		t.Fatalf("heap order leaked into queue position: %+v", got)
	}
	active, valid := comfyQueueProgress(queue, "active")
	missing, known := comfyQueueProgress(queue, "unknown")
	if !valid || active.Phase != "running" || !known || missing.Phase != "" {
		t.Fatal("wrong prompt matched")
	}
	if _, valid := comfyQueueProgress([]byte(`{"queue_running":[[]],"queue_pending":[]}`), "unknown"); valid {
		t.Fatal("invalid queue treated as empty")
	}
	for _, body := range []string{
		`{"type":"progress","data":{"prompt_id":"other","node":"921","value":5,"max":20}}`,
		`{"type":"progress","data":{"prompt_id":"active","node":"930","value":5,"max":20}}`,
		`{"type":"progress","data":{"prompt_id":"active","node":"921","value":21,"max":20}}`,
		`{"type":"executing","data":{"node":"930"}}`,
	} {
		if got := comfyEventProgress([]byte(body), "active"); got.Phase != "" {
			t.Fatalf("unexpected progress: %+v", got)
		}
	}
}

type comfyStages struct {
	updates  []model.TaskExecutionProgress
	finished atomic.Bool
}

func (s *comfyStages) SetStage(context.Context, string) error { return nil }

func (s *comfyStages) SetExecution(_ context.Context, progress model.TaskExecutionProgress) error {
	s.updates = append(s.updates, progress)
	if progress.Phase == "combining" {
		s.finished.Store(true)
	}
	return nil
}

func TestComfyResumeQueueAndSocketThroughChannel(t *testing.T) {
	const id = "00000000-0000-4000-a000-000000000002"
	var queues atomic.Int32
	stages := &comfyStages{}
	closed := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test" || r.URL.RawQuery != "" && r.URL.Path != "/prefix/view" {
			t.Error("invalid credential transport", r.URL.Path)
		}
		switch r.URL.Path {
		case "/prefix/history/" + id:
			if !stages.finished.Load() {
				fmt.Fprint(w, "{}")
				return
			}
			fmt.Fprintf(w, `{%q:{"status":{"completed":true,"status_str":"success"},"outputs":{"930":{"videos":[{"filename":"result.mp4","type":"output"}]}}}}`, id)
		case "/prefix/queue":
			switch queues.Add(1) {
			case 1:
				w.WriteHeader(http.StatusBadGateway)
			case 2:
				fmt.Fprintf(w, `{"queue_running":[[8,"other"]],"queue_pending":[[9,%q]]}`, id)
			default:
				fmt.Fprintf(w, `{"queue_running":[[9,%q]],"queue_pending":[]}`, id)
			}
		case "/prefix/ws":
			conn, err := websocket.Accept(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer close(closed)
			defer conn.CloseNow()
			for _, message := range []string{
				`{"type":"progress_state","data":{"prompt_id":%q,"nodes":{"921":{"state":"running","value":6,"max":20}}}}`,
				`{"type":"progress","data":{"prompt_id":%q,"node":"921","value":6,"max":20}}`,
				`{"type":"progress","data":{"prompt_id":%q,"node":"921","value":5,"max":20}}`,
				`{"type":"progress","data":{"prompt_id":%q,"node":"921","value":7,"max":20}}`,
				`{"type":"executing","data":{"prompt_id":%q,"node":"928"}}`,
				`{"type":"executing","data":{"prompt_id":%q,"node":"930"}}`,
			} {
				if err := conn.Write(r.Context(), websocket.MessageText, []byte(fmt.Sprintf(message, id))); err != nil {
					t.Error(err)
					return
				}
			}
			_, _, _ = conn.Read(r.Context())
		case "/prefix/view":
			w.Header().Set("Content-Type", "video/mp4")
			w.Write([]byte("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2avc1mp41"))
		default:
			t.Errorf("unexpected request on resume: %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	config := Config{BaseURL: server.URL + "/prefix", APIKey: "test", InterfaceType: "comfyui-video", Model: "minimax-h3-int8"}
	route, err := outbound.DesktopChannelRoute(config.BaseURL)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	ctx = WithRuntime(route.Bind(ctx), Runtime{Stages: stages, Call: CallMeta{ProviderRequestID: id}})
	result, err := RunVideoTaskWithPolicy(ctx, Input{Mode: "video", Config: config}, VideoPollPolicy{Interval: 10 * time.Millisecond})
	if err != nil || result["video"] == nil {
		t.Fatalf("resume: %v, updates: %+v", err, stages.updates)
	}
	select {
	case <-closed:
	case <-ctx.Done():
		t.Fatal("socket still open after download")
	}
	want := []string{"syncing", "queued", "running", "sampling", "sampling", "decoding", "combining"}
	if len(stages.updates) != len(want) || stages.updates[1].Ahead != 1 || stages.updates[3].Step != 6 || stages.updates[4].Step != 7 {
		t.Fatalf("wrong queue/sampling updates: %+v", stages.updates)
	}
	for i, phase := range want {
		u := stages.updates[i]
		if u.Phase != phase || (i < 2 && u.StartedAt != nil) || (i >= 2 && (u.StartedAt == nil || u.StartedAt != stages.updates[2].StartedAt)) {
			t.Fatalf("phase %s: %+v", phase, u)
		}
	}
}
