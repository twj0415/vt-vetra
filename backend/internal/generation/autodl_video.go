package generation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"infinite-canvas/backend/internal/protocol"
)

// Manhua Cloud 1.3 generates job IDs with uuid4().hex.
var autoDLJobID = regexp.MustCompile(`^[0-9a-f]{32}$`)

var autoDLTypes = map[string][]string{
	"image": {"png", "jpeg", "jpg", "webp"},
	"video": {"mp4", "webm", "quicktime", "x-matroska"},
	"audio": {"mpeg", "mp3", "wav", "x-wav", "wave", "ogg", "webm", "mp4", "m4a", "x-m4a", "aac", "flac"},
}

func prepareAutoDLVideo(input Input, request *protocol.GenerationRequest) error {
	options := request.ProviderOptions["autodl-video"]
	if options["accepted_terms"] != true {
		return errors.New("请阅读 MiniMax H3 使用条款，同意后在高级设置中开启对应选项")
	}
	if style, _ := options["style"].(string); utf8.RuneCountInString(style) > 100 {
		return errors.New("AutoDL 视觉风格最多 100 个字符")
	}
	if strings.TrimSpace(request.Prompt) == "" {
		return errors.New("请填写视频提示词")
	}
	if request.Duration < 5 || request.Duration > 15 {
		return errors.New("AutoDL 视频时长须为 5 到 15 秒的整数")
	}
	preset := map[string]string{"480p": "draft", "608p": "balanced", "736p": "quality"}[request.Resolution]
	if preset == "" {
		return errors.New("请选择 AutoDL 支持的画质档位")
	}
	request.Extra["preset"] = preset
	if len(request.Inputs) != len(input.ReferenceImages)+len(input.ReferenceVideos)+len(input.ReferenceAudios) {
		return errors.New("部分参考素材无法读取，请重新选择")
	}
	for _, media := range request.Inputs {
		header, data, _ := strings.Cut(media.DataURL, ",")
		format, typed := strings.CutPrefix(strings.ToLower(header), "data:"+media.Kind+"/")
		ext, base64 := strings.CutSuffix(format, ";base64")
		if !typed || !base64 || data == "" || !slices.Contains(autoDLTypes[media.Kind], ext) {
			return errors.New("AutoDL 需要内嵌的参考素材，请检查素材是否可读和文件格式")
		}
	}
	switch request.Operation {
	case "text_to_video":
		if len(request.Inputs) != 0 {
			return errors.New("文生视频不能带有参考素材")
		}
		request.Extra["generation_mode"] = "t2va"
	case "image_to_video":
		if len(request.Images) == 0 || len(request.Images) > 2 || len(request.Images) != len(request.Inputs) {
			return errors.New("首尾帧需要一至两张图片")
		}
		for _, image := range request.Images {
			if (image.Role != "first_frame" && image.Role != "last_frame") || request.Extra[image.Role] != nil {
				return errors.New("请明确指定首帧和尾帧")
			}
			request.Extra[image.Role] = image.DataURL
		}
		switch {
		case len(request.Images) == 2:
			request.Extra["generation_mode"] = "fl2va"
		case request.Extra["first_frame"] != nil:
			request.Extra["generation_mode"] = "i2va"
		default:
			request.Extra["generation_mode"] = "l2va"
		}
	case "reference_to_video":
		return prepareAutoDLReferences(input, request)
	default:
		return errors.New("请选择 AutoDL 视频生成模式")
	}
	return nil
}

func prepareAutoDLReferences(input Input, request *protocol.GenerationRequest) error {
	if len(request.Images)+len(request.Videos) == 0 || len(request.Inputs) > 12 {
		return errors.New("全能参考至少需要一张图或一段视频，合计最多 12 个文件")
	}
	if metadataString(input.Metadata, "videoStartFrameNodeId") != "" || metadataString(input.Metadata, "videoEndFrameNodeId") != "" {
		return errors.New("全能参考不能同时绑定首尾帧")
	}
	muted, err := h3MutedInputs(input)
	if err != nil {
		return err
	}
	request.Extra["generation_mode"] = "ref2va"
	soundtracks := 0
	groups := map[string][]any{}
	for _, media := range request.Inputs {
		name := strings.TrimSpace(media.Name)
		if name == "" || utf8.RuneCountInString(name) > 120 {
			name = fmt.Sprintf("%s %d", media.Kind, media.Order+1)
		}
		item := map[string]any{"data": media.DataURL, "name": name}
		switch media.Kind {
		case "image":
			item["role"] = "other"
		case "video":
			useAudio := !slices.Contains(muted, media.ID) && (input.VideoCapability == nil || input.VideoCapability.VideoSoundtrack)
			item["use_audio"] = useAudio
			if useAudio {
				soundtracks++
			}
		}
		key := "reference_" + media.Kind + "s"
		groups[key] = append(groups[key], item)
	}
	for key, items := range groups {
		request.Extra[key] = items
	}
	request.Prompt, err = h3Prompt(*request, soundtracks)
	return err
}

// AutoDL's DELETE also removes completed files. Check the exact job and its
// live state first, then let the existing cancellation worker confirm it.
func AutoDLVideoCancellation(ctx context.Context, config Config, id string, cancel bool) (string, error) {
	if !autoDLJobID.MatchString(id) {
		return "", errors.New("AutoDL 任务编号无效")
	}
	ctx = EnsureOfficialProtocolAdapter(config.ChannelRoute.Bind(ctx), "autodl-video")
	adapter, ok := DeclarativeProtocolAdapterForContext(ctx, "autodl-video")
	if !ok {
		return "", errors.New("AutoDL 视频插件未安装")
	}
	job := protocol.PollContext{BaseURL: config.BaseURL, Model: config.Model, TaskID: id}
	read := func(spec protocol.RequestSpec, err error) (string, error) {
		if err != nil {
			return "", err
		}
		body, err := ExecuteProtocolRequest(ctx, config, spec)
		if err != nil {
			return "", err
		}
		var state struct{ ID, Status string }
		if json.Unmarshal(body, &state) != nil || state.ID != id || state.Status == "" {
			return "", errors.New("AutoDL 取消响应缺少状态或任务编号不匹配")
		}
		return state.Status, nil
	}
	status, err := read(adapter.BuildPoll(ctx, job))
	if err != nil || !cancel || (status != "queued" && status != "processing" && status != "running") {
		return status, err
	}
	return read(adapter.BuildCancel(ctx, job))
}
