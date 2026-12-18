package generation

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/playback"
	"infinite-canvas/backend/internal/protocol"
)

// A channel can narrow the installed contract. Validate the actual request
// against the plugin too, including callers without a saved local profile.
func prepareModelParameters(ctx context.Context, input Input, metadata protocol.Metadata, request *protocol.GenerationRequest) error {
	contracts := metadata.ModelCapabilities
	if metadata.ID == "autodl-video" && (input.Mode != "video" || request.Model != "minimax-h3-cloud" || contracts[request.Model] == nil) {
		return errors.New("AutoDL 请选择视频模型 minimax-h3-cloud")
	}
	ir := metadata.ID == "metaso-h3-ir"
	if ir {
		adapter, ok := ProtocolAdapterForContext(EnsureOfficialProtocolAdapter(ctx, "metaso-video"), "metaso-video")
		if !ok || input.Config.Model != "MiniMax-H3" {
			return errors.New("请使用秘塔视频协议并选择 MiniMax-H3 模型进行提示词增强")
		}
		contracts = adapter.Metadata().ModelCapabilities
	}
	if len(contracts) == 0 && !ir {
		return nil
	}
	if strings.TrimSpace(request.Model) == "" || request.Model != strings.TrimSpace(request.Model) {
		return errors.New("请填写有效的模型 ID")
	}
	var template ModelCapabilityConfig
	if raw, listed := contracts[request.Model]; listed {
		if err := json.Unmarshal(raw, &template); err != nil {
			return fmt.Errorf("模型能力模板无效: %w", err)
		}
	} else if ir {
		return errors.New("缺少 MiniMax-H3 提示词增强所需的视频模板")
	} else {
		// Model templates describe optional features. Explicit model restrictions
		// are checked by the provider's validations in BuildCreate.
		basic, err := basicModelCapabilities(input, metadata.ID)
		if err != nil {
			return err
		}
		template = basic
	}
	if ir {
		template.Parameters = map[string]modelcatalog.GenerationParameter{"callback_url": template.Parameters["callback_url"], "file_ids": template.Parameters["file_ids"]}
		fileIDs := template.Parameters["file_ids"]
		fileIDs.When = nil
		template.Parameters["file_ids"] = fileIDs
	}
	options := maps.Clone(request.ProviderOptions[metadata.ID])
	if options == nil {
		options = map[string]any{}
	}
	var configured map[string]modelcatalog.GenerationParameter
	if input.Config.CapabilityConfig != nil {
		configured = input.Config.CapabilityConfig.Parameters
	}
	for key := range options {
		if _, ok := template.Parameters[key]; !ok {
			return fmt.Errorf("当前模型不支持参数 %s", key)
		}
	}
	for key, field := range template.Parameters {
		setting, exists := configured[key]
		if exists && setting.Enabled != nil && !*setting.Enabled {
			if _, supplied := options[key]; supplied {
				return fmt.Errorf("%s 已在渠道设置中停用", field.Label)
			}
			if key == "mode" && metadata.ID == "metaso-video" {
				options[key] = "generation"
			}
			continue
		}
		if _, set := options[key]; !set {
			if setting.Default != nil {
				options[key] = setting.Default
			} else if field.Default != nil {
				options[key] = field.Default
			}
		}
	}
	for key, value := range options {
		field := template.Parameters[key]
		for dependency, choices := range field.When {
			if !slices.Contains(choices, fmt.Sprint(options[dependency])) {
				delete(options, key)
				break
			}
		}
		if _, present := options[key]; present && !validGenerationParameter(field, value) {
			return fmt.Errorf("%s 参数无效", field.Label)
		}
	}
	request.ProviderOptions[metadata.ID] = options
	task := taskInputFromCanvas(input)
	if strings.HasPrefix(metadata.ID, "metaso-") {
		if callback, ok := options["callback_url"].(string); ok {
			if err := outbound.ValidatePublicCallback(ctx, callback); err != nil {
				return err
			}
		}
		if err := prepareMetasoFiles(request, input, template, options); err != nil {
			return err
		}
	}
	if template.Image != nil {
		if metadata.ID == "metaso-h3-image" {
			task.Prompt = metasoPictureSlot.ReplaceAllStringFunc(input.Prompt, func(slot string) string {
				index := strings.TrimPrefix(strings.TrimPrefix(slot, "@"), "图片")
				if number, err := strconv.Atoi(index); err == nil && number >= 1 && number <= len(request.Images) {
					return "<Picture " + index + ">"
				}
				return slot
			})
			request.Prompt = WithSystemPrompt(input.Config, task.Prompt)
			task.Config.ComposedPromptBytes = len(request.Prompt)
			if strings.TrimSpace(request.Prompt) == "" {
				return errors.New("请填写图片提示词")
			}
			for i, media := range task.ReferenceImages {
				limits := modelcatalog.VideoReferenceConfig{MinImageWidth: 256, MinImageHeight: 256, MaxImageWidth: 5760, MaxImageHeight: 5760, MinImageAspect: 0.4, MaxImageAspect: 2.5}
				if err := modelcatalog.ValidateVideoReferenceImage(limits, i, media); err != nil {
					return err
				}
			}
		}
		if request.AspectRatio == "" {
			request.AspectRatio = template.Image.Size.Default
		}
		if err := modelcatalog.ValidateImageTask(template.Image, task); err != nil {
			return err
		}
	}
	if template.Video != nil {
		video := template.Video
		if ir {
			task.Config.VQuality = ""
			if request.Duration == 0 && task.Config.VideoSeconds == "" {
				request.Duration, task.Config.VideoSeconds = video.Duration.Default, fmt.Sprint(video.Duration.Default)
			}
		}
		if (metadata.ID == "metaso-video" || ir) && request.Duration <= 0 {
			return errors.New("视频时长必须为正整数")
		}
		if err := modelcatalog.ValidateVideoTask(video, task); err != nil {
			return err
		}
		request.Resolution = firstNonEmpty(videoResolutionNameRequest(video, request.Resolution), video.DefaultResolution)
		request.AspectRatio = firstNonEmpty(request.AspectRatio, video.DefaultRatio)
		request.GenerateAudio = video.GenerateAudio.Supported && ParseBool(input.Config.VideoGenerateAudio, video.GenerateAudio.Default)
		request.Watermark = video.Watermark.Supported && request.Watermark
		if input.VideoCapability != nil {
			request.GenerateAudio = input.VideoCapability.GenerateAudio.Supported && request.GenerateAudio
			request.Watermark = input.VideoCapability.Watermark.Supported && request.Watermark
		}
		if metadata.ID == "metaso-video" || ir {
			return prepareMetasoVideo(ctx, input, request, video, options)
		}
		if metadata.ID == "autodl-video" {
			return prepareAutoDLVideo(input, request)
		}
	}
	return nil
}

func basicModelCapabilities(input Input, provider string) (ModelCapabilityConfig, error) {
	// Only media limits come from the channel. Never use client-provided
	// parameter definitions to authorize a plugin-specific option.
	configured := cmp.Or(input.Config.CapabilityConfig, &ModelCapabilityConfig{})
	profile := ModelCapabilityConfig{Version: 1}
	switch input.Mode {
	case "video":
		profile.Video = cmp.Or(input.VideoCapability, configured.Video)
		if profile.Video == nil {
			profile.Video = modelcatalog.DefaultModelCapabilityConfigForModel(provider, input.Config.Model).Video
		}
	case "image":
		profile.Image = cmp.Or(input.ImageCapability, configured.Image)
		if profile.Image == nil {
			profile.Image = modelcatalog.DefaultImageCapabilityConfig(provider, input.Config.Model)
		}
	default:
		return ModelCapabilityConfig{}, nil
	}
	normalized, err := modelcatalog.NormalizeModelCapabilityConfigForModel(input.Mode, provider, input.Config.Model, &profile)
	if err != nil {
		return ModelCapabilityConfig{}, err
	}
	return *normalized, nil
}

var metasoID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
var metasoPictureSlot = regexp.MustCompile(`@?图片[0-9]+`)

func prepareMetasoFiles(request *protocol.GenerationRequest, input Input, template ModelCapabilityConfig, options map[string]any) error {
	ids, _ := options["file_ids"].(string)
	if ids == "" {
		return nil
	}
	seen := map[string]bool{}
	for _, token := range strings.FieldsFunc(ids, func(r rune) bool { return r == ',' || r == '，' || r == ' ' || r == '\n' }) {
		kind, id, typed := strings.Cut(token, ":")
		if !typed {
			kind, id = "image", token
		}
		if !metasoID.MatchString(id) || seen[id] {
			return errors.New("请填写有效且不重复的秘塔文件 ID，多个 ID 用逗号分隔")
		}
		seen[id] = true
		media := protocol.MediaReference{Kind: kind, URL: "mm_file://" + id, Role: "reference_" + kind}
		switch {
		case (kind == "first_frame" || kind == "last_frame") && template.Video != nil:
			media.Kind, media.Role = "image", kind
			request.Images = append(request.Images, media)
		case kind == "image":
			request.Images = append(request.Images, media)
		case kind == "video" && template.Video != nil:
			request.Videos = append(request.Videos, media)
		case kind == "audio" && template.Video != nil:
			request.Audios = append(request.Audios, media)
		default:
			return errors.New("秘塔素材 ID 类型不受支持")
		}
		request.Inputs = append(request.Inputs, media)
	}
	if len(seen) == 0 {
		return errors.New("请填写秘塔文件 ID")
	}
	profiles := []*ModelCapabilityConfig{&template, input.Config.CapabilityConfig}
	for _, profile := range profiles {
		if profile == nil {
			continue
		}
		if template.Image != nil && profile.Image != nil && len(request.Images) > profile.Image.References.MaxImages {
			return errors.New("秘塔文件与本地图片总数超过模型上限")
		}
		if template.Video != nil && profile.Video != nil {
			refs := profile.Video.References
			videos := len(request.Videos)
			if options["mode"] == "base_video" {
				videos--
			}
			if len(request.Images) > refs.MaxImages || videos > refs.MaxVideos || len(request.Audios) > refs.MaxAudios {
				return errors.New("秘塔文件与本地素材总数超过模型上限")
			}
			if len(request.Audios) > 0 && len(request.Images)+videos == 0 && !modelcatalog.VideoCapabilityAllowsAudioOnly(profile.Video) {
				return errors.New("当前模型不支持纯音频参考")
			}
		}
	}
	return nil
}

func validGenerationParameter(field modelcatalog.GenerationParameter, value any) bool {
	switch field.Type {
	case "boolean":
		_, ok := value.(bool)
		return ok
	case "integer":
		number, ok := value.(float64)
		if n, integer := value.(int); integer {
			number, ok = float64(n), true
		}
		return ok && math.Trunc(number) == number && (field.Min == nil || number >= float64(*field.Min)) && (field.Max == nil || number <= float64(*field.Max))
	case "select":
		choice, ok := value.(string)
		_, listed := field.Choices[choice]
		return ok && listed
	case "string":
		text, ok := value.(string)
		return ok && strings.TrimSpace(text) != "" && len(text) <= 2048
	}
	return false
}

func prepareMetasoVideo(ctx context.Context, input Input, request *protocol.GenerationRequest, video *VideoCapabilityConfig, options map[string]any) error {
	mode, _ := options["mode"].(string)
	maxSeconds := video.MaxDurationByResolution["2K"]
	if mode == "base_video" || mode == "regeneration" {
		if channel := input.VideoCapability; channel != nil {
			if !slices.Contains(channel.Resolutions, "2K") {
				return errors.New("所选渠道已停用 2K 分辨率")
			}
			if limit := channel.MaxDurationByResolution["2K"]; limit > 0 {
				maxSeconds = min(maxSeconds, limit)
			}
			if channel.Duration.Selection == "range" && channel.Duration.Max > 0 {
				maxSeconds = min(maxSeconds, channel.Duration.Max)
			}
		}
	}
	if mode != "regeneration" && strings.TrimSpace(request.Prompt) == "" {
		return errors.New("请填写视频提示词")
	}
	if mode == "regeneration" {
		if len(request.Inputs) != 0 {
			return errors.New("按任务 ID 升级时请移除参考素材")
		}
		id, _ := options["source_task_id"].(string)
		return validateMetasoSourceTask(ctx, input.Config, id, maxSeconds)
	}
	refs := len(request.Videos)
	if mode == "base_video" {
		baseIndex := len(input.ReferenceVideos) - 1
		if baseIndex < 0 || baseIndex >= refs {
			return errors.New("请将原 768P 有声视频放在视频引用的最后一位")
		}
		refs--
		if err := validateMetasoBaseVideo(input.ReferenceVideos[baseIndex], maxSeconds); err != nil {
			return err
		}
		request.Videos[baseIndex].Role = "base_video"
		// File-ID references are appended after local media. The base must be last.
		if baseIndex != len(request.Videos)-1 {
			source := request.Videos[baseIndex]
			copy(request.Videos[baseIndex:], request.Videos[baseIndex+1:])
			request.Videos[len(request.Videos)-1] = source
		}
	}
	if request.AspectRatio == "adaptive" && len(request.Inputs) == 0 && request.Model != "happywan" {
		return errors.New("纯文生视频请选择固定比例")
	}
	first, last := metadataString(input.Metadata, "videoStartFrameNodeId"), metadataString(input.Metadata, "videoEndFrameNodeId")
	if first != "" && first == last {
		return errors.New("首帧和尾帧需要选择不同的图片")
	}
	firstCount, lastCount := 0, 0
	foundFirst, foundLast := first == "", last == ""
	for i := range request.Images {
		image := &request.Images[i]
		switch {
		case first != "" && image.ID == first:
			image.Role, foundFirst = "first_frame", true
		case last != "" && image.ID == last:
			image.Role, foundLast = "last_frame", true
		}
		switch image.Role {
		case "first_frame":
			firstCount++
		case "last_frame":
			lastCount++
		}
	}
	if !foundFirst || !foundLast {
		return errors.New("请检查首尾帧是否仍在参考图中")
	}
	frames := firstCount + lastCount
	if frames == 0 {
		return nil
	}
	if firstCount > 1 || lastCount > 1 {
		return errors.New("首帧和尾帧各限一张，请检查本地图片和秘塔素材 ID")
	}
	if firstCount == 0 && (!video.LastFrameOnly || input.VideoCapability != nil && !input.VideoCapability.LastFrameOnly) {
		return errors.New("当前模型需要同时指定首帧")
	}
	mixed := video.MixedFrameReferences && (input.VideoCapability == nil || input.VideoCapability.MixedFrameReferences)
	if refs > 0 || len(request.Audios) > 0 || (!mixed && len(request.Images) > frames) {
		return errors.New("当前模型不支持首尾帧与这些参考素材混用")
	}
	return nil
}

func validateMetasoBaseVideo(base Media, maxSeconds int) error {
	width, height := base.Width, base.Height
	seconds := float64(base.DurationMs) / 1000
	if strings.HasPrefix(base.DataURL, "data:") || strings.HasPrefix(base.URL, "data:") {
		data, _, err := MediaBytes(base)
		if err != nil {
			return err
		}
		moov := playback.FirstPayload(data, 0, len(data), "moov")
		hasAudio := slices.ContainsFunc(playback.Payloads(moov, "trak"), func(track []byte) bool {
			return playback.TrackHandler(track) == "soun"
		})
		if !hasAudio {
			return errors.New("源视频必须包含音轨，请选择有声的 768P 原视频")
		}
		_, fps, frames := playback.ReferenceVideoEncoding(data)
		if math.Abs(fps-24) > 1e-6 || frames < 107 || frames > 362 || math.Mod(frames-107, 17) != 0 {
			return errors.New("源视频须为 24 fps，帧数从 107 到 362，每档递增 17 帧")
		}
		seconds = frames / fps
		width, height, _ = playback.ProbeGeneratedVideoMedia(data)
		if width <= 0 || height <= 0 {
			return errors.New("无法读取源视频尺寸，请使用原始 768P 视频")
		}
	}
	// The longest allowed 15-second clip has 362 frames at 24 fps.
	if seconds > float64(maxSeconds)+2.0/24+0.001 {
		return fmt.Errorf("当前渠道 2K 视频最长支持 %d 秒", maxSeconds)
	}
	pixels := int64(width) * int64(height)
	if width > 0 && height > 0 && (width%32 != 0 || height%32 != 0 || pixels < 768*768 || pixels > 768*1344) {
		return errors.New("源视频尺寸不符合 H3 768P 规格")
	}
	return nil
}

func validateMetasoSourceTask(ctx context.Context, config Config, id string, maxSeconds int) error {
	if !metasoID.MatchString(id) {
		return errors.New("请填写秘塔原 768P 任务 ID")
	}
	var result struct {
		Task struct {
			ID         string  `json:"id"`
			Status     string  `json:"status"`
			Model      string  `json:"model"`
			Resolution string  `json:"resolution"`
			Duration   float64 `json:"duration"`
			CreatedAt  int64   `json:"created_at"`
		} `json:"task"`
	}
	if err := GetJSON(WithRequestKind(ctx, "poll"), config, "/v2/query/video_generation/"+url.PathEscape(id), &result); err != nil {
		return err
	}
	source := result.Task
	if source.ID != id || source.Status != "succeeded" || source.Model != "MiniMax-H3" || source.Resolution != "768P" || source.Duration <= 0 || source.Duration > float64(maxSeconds) || time.Since(time.Unix(source.CreatedAt, 0)) > 7*24*time.Hour {
		return fmt.Errorf("请使用当前账号 7 天内成功的 MiniMax-H3 768P 任务，时长最多 %d 秒", maxSeconds)
	}
	return nil
}

// The optional JPEG shares the MP4 signature. A missed frame must never
// trigger another paid create or lose an already downloaded video.
func attachMetasoTailFrame(ctx context.Context, config Config, raw string, output map[string]any) {
	output["tailFrameError"] = "尾帧下载失败，可在任务中心重新获取结果"
	address, err := url.Parse(raw)
	if err != nil || !strings.HasSuffix(address.Path, "/content") {
		return
	}
	address.Path = strings.TrimSuffix(address.Path, "/content") + "/last-frame"
	data, _, err := GetProviderExternalBinary(WithRequestKind(ctx, "download"), config, address.String())
	if err != nil || http.DetectContentType(data) != "image/jpeg" {
		return
	}
	delete(output, "tailFrameError")
	output["tailFrame"] = map[string]any{"mimeType": "image/jpeg", "dataUrl": DataURL("image/jpeg", data)}
}
