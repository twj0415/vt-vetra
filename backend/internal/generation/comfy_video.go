package generation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"infinite-canvas/backend/internal/protocol"
)

type comfyNode struct {
	Class  string         `json:"class_type"`
	Inputs map[string]any `json:"inputs"`
}

type comfyGraph map[string]comfyNode

const ComfyJobMissing = "comfy_job_missing"

var errComfyJobMissing = errors.New("当前 ComfyUI 实例查不到原任务")

func (graph comfyGraph) add(id, class string, inputs map[string]any) []any {
	graph[id] = comfyNode{Class: class, Inputs: inputs}
	return []any{id, 0}
}

func comfySpec(config Config, method, endpoint string) protocol.RequestSpec {
	auth := protocol.ManifestAuth{Type: "none"}
	if strings.TrimSpace(config.APIKey) != "" {
		auth = protocol.ManifestAuth{Type: "bearer", Field: "apiKey"}
	}
	// ComfyUI uses unversioned routes, including when a proxy adds a prefix.
	base, err := url.Parse(config.BaseURL)
	if err == nil {
		endpoint = strings.TrimRight(base.Path, "/") + endpoint
	}
	return protocol.RequestSpec{Method: method, Path: endpoint, OriginPath: true, Auth: auth}
}

func runComfyVideo(ctx context.Context, input Input, meta protocol.Metadata, policy VideoPollPolicy) (map[string]any, error) {
	if input.Mode != "video" {
		return nil, errors.New("ComfyUI 视频协议只接受视频任务")
	}
	if policy.Interval == DefaultVideoPollInterval {
		policy.Interval, policy.InitialDelay = 3*time.Second, 2*time.Second
	}
	taskID := ResumedProviderRequestID(ctx)
	if taskID == "" {
		graph, err := prepareComfyGraph(ctx, input, meta)
		if err != nil {
			return nil, RequestPreparationError{Cause: err}
		}
		spec := comfySpec(input.Config, "POST", "/prompt")
		spec.Body = map[string]any{"prompt": graph}
		data, err := ExecuteProtocolRequest(WithRequestKind(ctx, "create"), input.Config, spec)
		if err != nil {
			return nil, UncertainVideoSubmission(ctx, err)
		}
		var created struct {
			ID string `json:"prompt_id"`
		}
		if json.Unmarshal(data, &created) != nil || uuid.Validate(created.ID) != nil {
			return nil, SubmissionUnknownError{Cause: errors.New("ComfyUI 未返回有效任务编号，请核对云端队列")}
		}
		taskID = created.ID
	}
	runtime, _ := RuntimeFromContext(ctx)
	monitor := &comfyMonitor{config: input.Config, id: taskID, stages: runtime.Stages}
	defer monitor.stop()
	policy = NormalizeVideoPollPolicy(policy)
	misses := 0
	return RunVideoPollLoop(ctx, taskID, policy, func(ctx context.Context) (VideoPollOutcome, error) {
		result, status, err := queryComfyVideo(ctx, input.Config, taskID, policy, monitor)
		if status == ComfyJobMissing {
			// Allow the queue-to-history transition to settle before pausing.
			misses++
			if misses >= policy.MaxNotFoundMisses {
				return VideoPollOutcome{}, errComfyJobMissing
			}
		} else {
			misses = 0
		}
		return VideoPollOutcome{Done: result != nil, Result: result}, err
	})
}

func prepareComfyGraph(ctx context.Context, input Input, meta protocol.Metadata) (comfyGraph, error) {
	request := ProtocolRequestFromInput(input)
	var workflow protocol.ManifestWorkflow
	for _, item := range meta.Workflows {
		if item.ID == request.Model && item.Capability == "video" {
			workflow = item
			break
		}
	}
	if workflow.ID == "" || workflow.Defaults["graph"] != "minimax-h3-v11" || meta.ModelCapabilities[request.Model] == nil {
		return nil, errors.New("请选择已安装的 ComfyUI 视频工作流")
	}
	if err := prepareModelParameters(ctx, input, meta, &request); err != nil {
		return nil, err
	}
	if len(request.Inputs) != len(input.ReferenceImages)+len(input.ReferenceVideos)+len(input.ReferenceAudios) {
		return nil, errors.New("部分参考素材无法读取，请重新选择")
	}
	graph, err := comfyH3Graph(request, workflow.Defaults, input)
	if err != nil {
		return nil, err
	}
	if err = checkComfyNodes(ctx, input.Config, graph); err != nil {
		return nil, err
	}
	for i, media := range request.Inputs {
		loader := graph[fmt.Sprintf("media%d", i)]
		if loader.Inputs == nil {
			return nil, errors.New("参考素材缺少对应的工作流输入")
		}
		filename, err := uploadComfyMedia(ctx, input.Config, media)
		if err != nil {
			return nil, err
		}
		loader.Inputs[media.Kind] = filename
	}
	return graph, nil
}

func checkComfyNodes(ctx context.Context, config Config, graph comfyGraph) error {
	data, err := ExecuteProtocolRequest(WithRequestKind(ctx, "probe"), config, comfySpec(config, "GET", "/object_info"))
	if err != nil {
		return err
	}
	var catalog map[string]json.RawMessage
	if json.Unmarshal(data, &catalog) != nil || len(catalog) == 0 {
		return errors.New("无法读取 ComfyUI 节点清单，请检查服务地址及鉴权")
	}
	for _, node := range graph {
		detail, ok := catalog[node.Class]
		if !ok {
			return fmt.Errorf("ComfyUI 缺少工作流节点 %s", node.Class)
		}
		for _, key := range []string{"unet_name", "clip_name", "vae_name"} {
			weight, ok := node.Inputs[key].(string)
			if !ok {
				continue
			}
			var schema struct {
				Input struct{ Required map[string][]json.RawMessage }
			}
			if json.Unmarshal(detail, &schema) != nil {
				return errors.New("ComfyUI 模型清单无效")
			}
			field := schema.Input.Required[key]
			var names []string
			if len(field) == 0 || json.Unmarshal(field[0], &names) != nil {
				return fmt.Errorf("无法读取 ComfyUI 节点 %s 的模型列表 %s", node.Class, key)
			}
			found := false
			for _, name := range names {
				if strings.ReplaceAll(name, `\`, "/") == weight {
					node.Inputs[key] = name
					found = true
					break
				}
			}
			if !found {
				return fmt.Errorf("ComfyUI 缺少模型 %s", weight)
			}
		}
	}
	return nil
}

var comfyExtensions = map[string]string{
	"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
	"video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov",
	"audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/x-wav": ".wav", "audio/wav": ".wav", "audio/mp4": ".m4a", "audio/flac": ".flac", "audio/ogg": ".ogg",
}

func uploadComfyMedia(ctx context.Context, config Config, media protocol.MediaReference) (string, error) {
	mimeType := strings.ToLower(strings.TrimSpace(strings.Split(media.MIMEType, ";")[0]))
	if mimeType == "" && strings.HasPrefix(media.DataURL, "data:") {
		mimeType, _, _ = strings.Cut(strings.TrimPrefix(media.DataURL, "data:"), ";")
	}
	ext := comfyExtensions[mimeType]
	if ext == "" || !strings.HasPrefix(mimeType, media.Kind+"/") {
		return "", errors.New("ComfyUI 参考素材格式不支持，请使用 PNG、JPEG、MP4、MP3 或 WAV")
	}
	spec := comfySpec(config, "POST", "/upload/image")
	spec.ContentType = "multipart/form-data"
	spec.Files = []protocol.RequestFilePart{{Name: "image", Filename: uuid.NewString() + ext, MIMEType: mimeType, Reference: media}}
	data, err := ExecuteProtocolRequest(WithRequestKind(ctx, "upload"), config, spec)
	if err != nil {
		return "", err
	}
	var file struct{ Name, Subfolder, Type string }
	if json.Unmarshal(data, &file) != nil || file.Type != "input" || file.Subfolder != "" || file.Name != spec.Files[0].Filename {
		return "", errors.New("ComfyUI 上传响应与输入文件不一致")
	}
	return file.Name, nil
}

type comfyOutput struct{ Filename, Subfolder, Type string }
type comfyHistory struct {
	Status struct {
		Completed bool
		State     string `json:"status_str"`
		Messages  json.RawMessage
	}
	Outputs map[string]struct {
		Gifs   []comfyOutput
		Videos []comfyOutput
	}
}

func comfyUnfinishedStatus(ctx context.Context, config Config, id string, historyPresent bool, monitor *comfyMonitor) string {
	if monitor != nil && monitor.cancel != nil {
		return string(protocol.StatusProcessing)
	}
	progress, valid := readComfyQueue(ctx, config, id)
	if monitor != nil && monitor.stages != nil {
		monitor.observe(ctx, progress)
	}
	if progress.Phase == "queued" {
		return string(protocol.StatusPending)
	}
	if historyPresent || progress.Phase == "running" {
		return string(protocol.StatusProcessing)
	}
	// Empty history alone is normal while generating. Require a readable
	// queue and the specific per-job receipt, never a generic proxy 404.
	if valid {
		probe, cancel := context.WithTimeout(WithoutCallAccounting(ctx), 3*time.Second)
		defer cancel()
		status, err := queryComfyJob(probe, config, id)
		if comfyJobNotFound(err) {
			return ComfyJobMissing
		}
		switch status {
		case "pending":
			return string(protocol.StatusPending)
		case "in_progress":
			return string(protocol.StatusProcessing)
		}
	}
	return "status_unavailable"
}

func queryComfyVideo(ctx context.Context, config Config, taskID string, policy VideoPollPolicy, monitor *comfyMonitor) (map[string]any, string, error) {
	if uuid.Validate(taskID) != nil {
		return nil, "", errors.New("ComfyUI 任务编号无效")
	}
	spec := comfySpec(config, "GET", "/history/"+taskID)
	body, err := ExecuteProtocolRequest(WithRequestKind(ctx, "poll"), config, spec)
	if err != nil {
		if monitor != nil {
			monitor.syncing(ctx)
		}
		return nil, "", err
	}
	var history map[string]comfyHistory
	if json.Unmarshal(body, &history) != nil || history == nil {
		return nil, "", errors.New("ComfyUI 历史记录无效")
	}
	state, ok := history[taskID]
	if !ok && len(history) > 0 {
		return nil, "", errors.New("ComfyUI 返回的任务编号不一致")
	}
	if state.Status.State == "error" || state.Status.State == "failed" || state.Status.State == "interrupted" {
		detail := strings.ToLower(string(state.Status.Messages))
		if strings.Contains(detail, "out of memory") || strings.Contains(detail, "outofmemory") {
			return nil, "failed", errors.New("ComfyUI 显存不足，请降低分辨率、时长或参考素材数量")
		}
		return nil, "failed", errors.New("ComfyUI 工作流执行失败或中断，请检查云端节点日志")
	}
	if !state.Status.Completed {
		return nil, comfyUnfinishedStatus(ctx, config, taskID, ok, monitor), nil
	}
	if monitor != nil {
		monitor.stop()
	}
	output := state.Outputs["930"]
	for _, file := range append(output.Gifs, output.Videos...) {
		if file.Type != "output" || path.Base(file.Filename) != file.Filename || !strings.HasSuffix(strings.ToLower(file.Filename), ".mp4") || strings.ContainsAny(file.Filename+file.Subfolder, "\\\x00\r\n") || strings.Contains(file.Subfolder, "..") || strings.HasPrefix(file.Subfolder, "/") {
			continue
		}
		view := comfySpec(config, "GET", "/view")
		view.Query = url.Values{"filename": {file.Filename}, "subfolder": {file.Subfolder}, "type": {"output"}}
		endpoint, err := ProtocolRequestURL(config.BaseURL, view)
		if err != nil {
			return nil, "", err
		}
		ctx = context.WithValue(ctx, videoProtocolAuthContext{}, view.Auth)
		result, err := FinishProtocolResult(ctx, config, "video", taskID, &protocol.Result{Videos: []protocol.MediaReference{{URL: endpoint}}}, policy)
		return result, string(protocol.StatusSucceeded), err
	}
	return nil, "failed", errors.New("ComfyUI 已完成，输出节点没有可下载的 MP4")
}
