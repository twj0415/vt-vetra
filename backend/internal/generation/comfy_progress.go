package generation

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
)

// Only the running prompt opens a socket. History remains authoritative for
// completion, even when the queue or WebSocket is unavailable through a proxy.
type comfyMonitor struct {
	config Config
	id     string
	stages StagePort
	last   model.TaskExecutionProgress
	cancel context.CancelFunc
	done   chan struct{}
}

func (m *comfyMonitor) report(ctx context.Context, progress model.TaskExecutionProgress) {
	if m.stages == nil || progress == m.last || ctx.Err() != nil {
		return
	}
	if m.stages.SetExecution(ctx, progress) == nil {
		m.last = progress
	}
}

func (m *comfyMonitor) syncing(ctx context.Context) {
	m.stop()
	m.report(ctx, model.TaskExecutionProgress{Phase: "syncing"})
}

func readComfyQueue(ctx context.Context, config Config, id string) (model.TaskExecutionProgress, bool) {
	// The queue contains unrelated prompts. Keep it out of task receipts,
	// diagnostics and billing, including on malformed responses.
	probe, cancel := context.WithTimeout(WithoutCallAccounting(ctx), 3*time.Second)
	defer cancel()
	probe = context.WithValue(probe, binaryNoRedirectContext{}, true)
	body, err := ExecuteProtocolRequest(probe, config, comfySpec(config, "GET", "/queue"))
	if err != nil {
		return model.TaskExecutionProgress{}, false
	}
	return comfyQueueProgress(body, id)
}

func (m *comfyMonitor) observe(ctx context.Context, progress model.TaskExecutionProgress) {
	if progress.Phase == "" {
		m.syncing(ctx)
		return
	}
	if progress.Phase == "queued" {
		m.report(ctx, progress)
		return
	}
	started := time.Now()
	progress.StartedAt = &started
	m.report(ctx, progress)
	stream, stop := context.WithCancel(ctx)
	m.cancel, m.done = stop, make(chan struct{})
	go func() {
		defer close(m.done)
		for delay := 3 * time.Second; stream.Err() == nil; delay = min(30*time.Second, delay*2) {
			m.readEvents(stream, &started)
			m.report(stream, progress)
			if SleepContext(stream, delay) != nil {
				return
			}
		}
	}()
}

func (m *comfyMonitor) stop() {
	if m.cancel != nil {
		m.cancel()
		<-m.done
		m.cancel = nil
	}
}

// /queue returns a heap. Only the first two tuple elements (priority and
// prompt ID) participate in ordering. Discard the workflow and input data.
// The boolean distinguishes a verified absence from an unreadable queue.
func comfyQueueProgress(body []byte, id string) (model.TaskExecutionProgress, bool) {
	var queue struct {
		Running [][2]json.RawMessage `json:"queue_running"`
		Pending [][2]json.RawMessage `json:"queue_pending"`
	}
	var unknown model.TaskExecutionProgress
	if json.Unmarshal(body, &queue) != nil || queue.Running == nil || queue.Pending == nil {
		return unknown, false
	}
	for _, item := range queue.Running {
		var prompt string
		if json.Unmarshal(item[1], &prompt) != nil || prompt == "" {
			return unknown, false
		}
		if prompt == id {
			return model.TaskExecutionProgress{Phase: "running"}, true
		}
	}
	type entry struct {
		priority float64
		id       string
	}
	pending := make([]entry, len(queue.Pending))
	var target *entry
	for i, item := range queue.Pending {
		job := &pending[i]
		if json.Unmarshal(item[0], &job.priority) != nil || json.Unmarshal(item[1], &job.id) != nil || job.id == "" {
			return unknown, false
		}
		if job.id == id {
			target = job
		}
	}
	if target == nil {
		return unknown, true
	}
	ahead := len(queue.Running)
	for _, job := range pending {
		if job.priority < target.priority || (job.priority == target.priority && job.id < target.id) {
			ahead++
		}
	}
	return model.TaskExecutionProgress{Phase: "queued", Ahead: ahead}, true
}

func (m *comfyMonitor) readEvents(ctx context.Context, started *time.Time) {
	spec := comfySpec(m.config, "GET", "/ws")
	endpoint, err := ProtocolRequestURL(m.config.BaseURL, spec)
	if err != nil {
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	outbound.ApplyOutboundHeaders(req, m.config.Headers)
	if ApplyProtocolAuth(req, m.config, spec.Auth) != nil {
		return
	}
	client, err := generationHTTPClient(req, 5*time.Second)
	if err != nil {
		return
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	conn, _, err := websocket.Dial(ctx, endpoint, &websocket.DialOptions{HTTPClient: client, HTTPHeader: req.Header})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(2 << 20)
	for {
		read, cancel := context.WithTimeout(ctx, 90*time.Second)
		kind, body, err := conn.Read(read)
		cancel()
		if err != nil {
			return
		}
		if kind != websocket.MessageText {
			continue
		}
		progress := comfyEventProgress(body, m.id)
		if progress.Phase == "" {
			continue
		}
		if progress.Phase == "sampling" && (m.last.Phase == "decoding" || m.last.Phase == "combining" || progress.Step < m.last.Step) {
			continue
		}
		progress.StartedAt = started
		m.report(ctx, progress)
	}
}

func comfyEventProgress(body []byte, id string) model.TaskExecutionProgress {
	var event struct {
		Type string
		Data struct {
			PromptID string `json:"prompt_id"`
			Node     string
			Value    int
			Max      int
			Nodes    map[string]struct {
				State string
				Value int
				Max   int
			}
		}
	}
	var unknown model.TaskExecutionProgress
	if json.Unmarshal(body, &event) != nil || event.Data.PromptID != id {
		return unknown
	}
	d := event.Data
	switch event.Type {
	case "executing":
		switch d.Node {
		case "928", "929":
			return model.TaskExecutionProgress{Phase: "decoding"}
		case "930":
			return model.TaskExecutionProgress{Phase: "combining"}
		}
		return unknown
	case "progress_state":
		node := d.Nodes["921"]
		if node.State != "running" {
			return unknown
		}
		d.Value, d.Max = node.Value, node.Max
	case "progress":
		if d.Node != "921" {
			return unknown
		}
	default:
		return unknown
	}
	if d.Max < 1 || d.Max > 60 || d.Value < 0 || d.Value > d.Max {
		return unknown
	}
	return model.TaskExecutionProgress{Phase: "sampling", Step: d.Value, Steps: d.Max}
}
