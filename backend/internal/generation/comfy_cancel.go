package generation

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"infinite-canvas/backend/internal/protocol"
)

func queryComfyJob(ctx context.Context, config Config, id string) (string, error) {
	ctx = context.WithValue(ctx, binaryNoRedirectContext{}, true)
	body, err := ExecuteProtocolRequest(ctx, config, comfySpec(config, "GET", "/api/jobs/"+id))
	if err != nil {
		return "", err
	}
	var job struct{ ID, Status string }
	if json.Unmarshal(body, &job) != nil || job.ID != id {
		return "", errors.New("ComfyUI 查询返回的任务编号不一致")
	}
	switch job.Status {
	case "pending", "in_progress", "cancelled", "completed", "failed":
		return job.Status, nil
	default:
		return "", errors.New("ComfyUI 查询缺少有效状态")
	}
}

func comfyJobNotFound(err error) bool {
	var failure HTTPError
	var missing struct{ Error string }
	return errors.As(err, &failure) && failure.StatusCode == http.StatusNotFound &&
		json.Unmarshal([]byte(failure.Body), &missing) == nil && missing.Error == "Job not found"
}

// ComfyUI's job endpoint targets one prompt even when it starts running
// between the status check and the cancellation request.
func ComfyVideoCancellation(ctx context.Context, config Config, id string, cancel bool) (string, error) {
	if len(id) != 36 || uuid.Validate(id) != nil {
		return "", errors.New("ComfyUI 任务编号无效")
	}
	ctx = EnsureOfficialProtocolAdapter(config.ChannelRoute.Bind(ctx), "comfyui-video")
	adapter, ok := DeclarativeProtocolAdapterForContext(ctx, "comfyui-video")
	if !ok {
		return "", errors.New("ComfyUI 视频插件未安装")
	}
	ctx = context.WithValue(ctx, binaryNoRedirectContext{}, true)
	path := "/api/jobs/" + id
	queryCtx := WithRequestKind(ctx, "cancel-query")
	status, err := queryComfyJob(queryCtx, config, id)
	if err != nil || !cancel || (status != "pending" && status != "in_progress") {
		return status, err
	}
	spec, err := adapter.BuildCancel(ctx, protocol.PollContext{BaseURL: config.BaseURL, Model: config.Model, TaskID: id})
	if err != nil || spec.Method != "POST" || spec.Path != path+"/cancel" {
		return "", errors.New("请更新 ComfyUI 视频插件以支持按任务取消")
	}
	body, err := ExecuteProtocolRequest(ctx, config, comfySpec(config, spec.Method, spec.Path))
	if err != nil {
		return "", err
	}
	var ack struct{ Cancelled *bool }
	if json.Unmarshal(body, &ack) != nil || ack.Cancelled == nil {
		return "", errors.New("ComfyUI 未返回有效的取消回执")
	}
	current, err := queryComfyJob(queryCtx, config, id)
	// Removed pending jobs have no history. Only accept their disappearance
	// after a positive receipt for the same previously observed queued ID.
	if status == "pending" && *ack.Cancelled && comfyJobNotFound(err) {
		return "cancelled", nil
	}
	return current, err
}
