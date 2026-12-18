package generation

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/protocol"
)

var h3Mention = regexp.MustCompile(`@?(图片|视频|音频)([0-9]+)`)

func h3Prompt(request protocol.GenerationRequest, soundtracks int) (string, error) {
	tags := map[string]string{"图片": "Picture", "视频": "Video", "音频": "Audio"}
	counts := map[string]int{"图片": len(request.Images), "视频": len(request.Videos), "音频": len(request.Audios)}
	var invalid string
	value := h3Mention.ReplaceAllStringFunc(request.Prompt, func(raw string) string {
		match := h3Mention.FindStringSubmatch(raw)
		index, err := strconv.Atoi(match[2])
		if err != nil || index < 1 || index > counts[match[1]] {
			invalid = raw
			return raw
		}
		if match[1] == "音频" {
			index += soundtracks
		}
		return fmt.Sprintf("<%s %d>", tags[match[1]], index)
	})
	if invalid != "" {
		return "", fmt.Errorf("请检查参考素材编号 %s", invalid)
	}
	return value, nil
}

func h3Dimensions(ratio, resolution string) (int, int, error) {
	sizes := map[string][2]int{"16:9": {864, 480}, "9:16": {480, 864}, "1:1": {640, 640}, "4:3": {736, 544}, "3:4": {544, 736}, "21:9": {960, 416}}
	if strings.EqualFold(resolution, "768p") {
		sizes = map[string][2]int{"16:9": {1344, 768}, "9:16": {768, 1344}, "1:1": {768, 768}, "4:3": {1024, 768}, "3:4": {768, 1024}, "21:9": {1536, 672}}
	} else if !strings.EqualFold(resolution, "480p") {
		return 0, 0, errors.New("H3 分辨率无效")
	}
	size, ok := sizes[ratio]
	if !ok {
		return 0, 0, errors.New("H3 比例无效")
	}
	return size[0], size[1], nil
}

func comfyH3Graph(request protocol.GenerationRequest, weights map[string]any, input Input) (comfyGraph, error) {
	width, height, err := h3Dimensions(request.AspectRatio, request.Resolution)
	if err != nil {
		return nil, err
	}
	if request.Duration < 4 || request.Duration > 15 || len(request.Inputs) > 12 || len(request.Images) > 9 || len(request.Videos) > 3 || len(request.Audios) > 3 {
		return nil, errors.New("H3 视频时长或参考素材数量超出范围")
	}
	options := request.ProviderOptions["comfyui-video"]
	steps := options["steps"]
	if steps == nil {
		// A disabled parameter still needs a value for BasicScheduler.
		steps = 20
	}
	seed, err := strconv.Atoi(fmt.Sprint(options["seed"]))
	if err != nil || seed == -1 {
		number, err := rand.Int(rand.Reader, big.NewInt(1<<31))
		if err != nil {
			return nil, err
		}
		seed = int(number.Int64())
	}
	graph := comfyGraph{}
	frames := 5 + ((request.Duration*24-5+16)/17)*17
	clip := graph.add("926", "CLIPLoader", map[string]any{"clip_name": weights["clip"], "type": "minimax", "device": "default"})
	vae := graph.add("931", "VAELoader", map[string]any{"vae_name": weights["videoVae"]})
	audioVAE := graph.add("927", "VAELoader", map[string]any{"vae_name": weights["audioVae"]})
	inputs := map[string]any{"clip": clip, "vae": vae, "length": frames, "width": width, "height": height, "prompt": request.Prompt}
	class, weight, scheduler := "MiniMaxH3ImageToVideo", "frames", "simple"
	switch request.Operation {
	case "text_to_video":
		if len(request.Inputs) != 0 {
			return nil, errors.New("文生视频不能带有参考素材")
		}
	case "image_to_video":
		if len(request.Images) == 0 || len(request.Images) > 2 || len(request.Images) != len(request.Inputs) {
			return nil, errors.New("H3 首尾帧只支持一至两张图片")
		}
		for i, image := range request.Images {
			if (image.Role != "first_frame" && image.Role != "last_frame") || inputs[image.Role] != nil {
				return nil, errors.New("请明确指定首帧和尾帧")
			}
			inputs[image.Role] = graph.add(fmt.Sprintf("media%d", i), "LoadImage", map[string]any{})
		}
	case "reference_to_video", "audio_to_video":
		if len(request.Inputs) == 0 || metadataString(input.Metadata, "videoStartFrameNodeId") != "" || metadataString(input.Metadata, "videoEndFrameNodeId") != "" {
			return nil, errors.New("H3 全能参考需要参考素材，且不能同时绑定首尾帧")
		}
		class, weight, scheduler = "MiniMaxH3ReferenceToVideo", "references", "beta"
		inputs["audio_vae"], inputs["ref_image_size"] = audioVAE, "match"
		if err := addH3References(graph, inputs, request, input); err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("请指定 ComfyUI 视频生成模式")
	}
	conditioning := graph.add("947", class, inputs)
	model := graph.add("939", "UNETLoader", map[string]any{"unet_name": weights[weight], "weight_dtype": "default"})
	sage := graph.add("944", "PathchSageAttentionKJ", map[string]any{"model": model, "sage_attention": "auto", "allow_compile": true})
	patch := graph.add("945", "ModelPatchTorchSettings", map[string]any{"model": sage, "enable_fp16_accumulation": true})
	cache := graph.add("946", "EasyCache", map[string]any{"model": patch, "reuse_threshold": 0.3, "start_percent": 0.2, "end_percent": 0.9, "verbose": false})
	noise := graph.add("923", "RandomNoise", map[string]any{"noise_seed": seed})
	guider := graph.add("922", "BasicGuider", map[string]any{"conditioning": conditioning, "model": cache})
	sampler := graph.add("924", "KSamplerSelect", map[string]any{"sampler_name": "res_multistep"})
	sigmas := graph.add("925", "BasicScheduler", map[string]any{"scheduler": scheduler, "steps": steps, "denoise": 1, "model": model})
	samples := graph.add("921", "SamplerCustomAdvanced", map[string]any{"noise": noise, "guider": guider, "sampler": sampler, "sigmas": sigmas, "latent_image": []any{"947", 1}})
	images := graph.add("928", "VAEDecode", map[string]any{"samples": samples, "vae": vae})
	output := map[string]any{"images": images, "frame_rate": 24, "loop_count": 0, "filename_prefix": "vetra_h3", "format": "video/h264-mp4", "pix_fmt": "yuv420p", "crf": 19, "save_metadata": false, "trim_to_audio": false, "pingpong": false, "save_output": true}
	if request.GenerateAudio {
		output["audio"] = graph.add("929", "VAEDecodeAudio", map[string]any{"samples": samples, "vae": audioVAE})
	}
	graph.add("930", "VHS_VideoCombine", output)
	return graph, nil
}

func h3MutedInputs(input Input) ([]string, error) {
	var muted []string
	if raw := input.Metadata["videoMutedInputs"]; raw != nil {
		data, err := json.Marshal(raw)
		if err != nil || json.Unmarshal(data, &muted) != nil {
			return nil, errors.New("参考视频原声设置无效")
		}
	}
	return muted, nil
}

func addH3References(graph comfyGraph, inputs map[string]any, request protocol.GenerationRequest, input Input) error {
	muted, err := h3MutedInputs(input)
	if err != nil {
		return err
	}
	soundtracks := 0
	for i, media := range request.Inputs {
		id := fmt.Sprintf("media%d", i)
		switch media.Kind {
		case "image":
			inputs[fmt.Sprintf("ref_images.ref_image_%d", media.Order)] = graph.add(id, "LoadImage", map[string]any{})
		case "video":
			inputs[fmt.Sprintf("ref_videos.ref_video_%d", media.Order)] = graph.add(id, "VHS_LoadVideo", map[string]any{"force_rate": 24, "custom_width": 0, "custom_height": 0, "frame_load_cap": request.Duration * 24, "skip_first_frames": 0, "select_every_nth": 1, "format": "AnimateDiff"})
			if !slices.Contains(muted, media.ID) && (input.VideoCapability == nil || input.VideoCapability.VideoSoundtrack) {
				inputs[fmt.Sprintf("ref_video_audios.ref_video_audio_%d", media.Order)] = []any{id, 2}
				soundtracks++
			}
		case "audio":
			inputs[fmt.Sprintf("ref_audios.ref_audio_%d", media.Order)] = graph.add(id, "VHS_LoadAudioUpload", map[string]any{"start_time": 0, "duration": 0})
		}
	}
	prompt, err := h3Prompt(request, soundtracks)
	inputs["prompt"] = prompt
	return err
}
