package operations

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/canvas/capability"
	"infinite-canvas/backend/internal/modelcatalog"
)

func registerCanvasNodeConfigureOps(r *Registry) {
	properties := map[string]any{}
	for _, kind := range []string{"image", "video", "audio"} {
		descriptor, _ := capability.BuiltinRegistry().Resolve(kind)
		for name, field := range descriptor.PatchFields {
			if name == "title" || name == "content" {
				continue
			}
			if previous, exists := properties[name]; exists {
				previous.(map[string]any)["description"] = previous.(map[string]any)["description"].(string) + "、" + kind
				continue
			}
			properties[name] = map[string]any{"type": field.Kind, "description": field.Description + "；适用 " + kind}
		}
	}
	properties["count"] = map[string]any{"type": "integer", "minimum": 1, "maximum": maxDraftImageCount, "description": "仅 image；总张数，执行时拆成多次单张请求；模型目录中 fixedOutputs 大于 0 的模型只能等于 fixedOutputs"}
	for _, name := range []string{"transparentBackground", "generateAudio", "watermark"} {
		properties[name].(map[string]any)["enum"] = []string{"true", "false"}
	}
	params, _ := json.Marshal(map[string]any{"type": "object", "additionalProperties": false,
		"properties": map[string]any{"canvasId": map[string]any{"type": "string"}, "nodeId": map[string]any{"type": "string"},
			"kind": map[string]any{"type": "string", "enum": []string{"image", "video", "audio"}}, "expectedRevision": map[string]any{"type": "integer", "minimum": 1},
			"patch": map[string]any{"type": "object", "additionalProperties": false, "minProperties": 1, "properties": properties}},
		"required": []string{"canvasId", "nodeId", "kind", "expectedRevision", "patch"}})
	var schema map[string]any
	_ = json.Unmarshal(params, &schema)
	schemaProperties, _ := schema["properties"].(map[string]any)
	schemaProperties["writeBaselines"] = map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}}
	params, _ = json.Marshal(schema)
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.node.configure", Summary: "设置已有媒体节点的生成草稿参数；不生成、不扣费，不改任务或现有成品", Scope: ScopeCanvas, Params: params, Handler: opCanvasNodeConfigure})
}

func opCanvasNodeConfigure(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID              string                     `json:"canvasId"`
		NodeID                string                     `json:"nodeId"`
		Kind                  string                     `json:"kind"`
		ExpectedRevision      int64                      `json:"expectedRevision"`
		Patch                 map[string]json.RawMessage `json:"patch"`
		ConfigurationBaseline string                     `json:"configurationBaseline"`
		FieldBaselines        map[string]string          `json:"fieldBaselines"`
		WriteBaselines        map[string]string          `json:"writeBaselines"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if args.CanvasID == "" || args.NodeID == "" || args.ExpectedRevision < 0 || len(args.Patch) == 0 {
		return nil, InvalidArg("invalid_params", "需要画布、节点、类型、当前版本和参数")
	}
	if !configurableMediaKind(args.Kind) {
		return nil, InvalidArg("unsupported_node_kind", "仅媒体生成节点支持参数配置")
	}
	if (args.ConfigurationBaseline != "" || len(args.FieldBaselines) != 0) && !ctx.Caller.assistantSchema() {
		return nil, InvalidArg("unknown_field", "字段基线仅限助手调用")
	}
	doc, err := readCanvasWriteDocument(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	node := findDocNode(doc, args.NodeID)
	writeRevision := canvasRevision(doc)
	if len(args.FieldBaselines) == 0 && len(args.WriteBaselines) == 0 && writeRevision != args.ExpectedRevision {
		if writeRevision < args.ExpectedRevision || args.ConfigurationBaseline == "" || args.ConfigurationBaseline != mediaConfigurationBaseline(node) {
			return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": writeRevision})
		}
	}
	descriptor, _ := capability.BuiltinRegistry().Resolve(args.Kind)
	patch := map[string]any{}
	for name, value := range args.Patch {
		field, ok := descriptor.PatchFields[name]
		if !ok || name == "title" || name == "content" {
			return nil, InvalidArg("unsupported_field", "该类型不支持参数 "+name)
		}
		if name == "count" {
			var count int
			if err := json.Unmarshal(value, &count); err != nil || count < 1 || count > maxDraftImageCount {
				return nil, InvalidArg("invalid_parameter", fmt.Sprintf("count 必须是 1..%d 的整数", maxDraftImageCount))
			}
			patch[name] = float64(count)
			continue
		}
		var text string
		if string(value) == "null" || json.Unmarshal(value, &text) != nil || len([]rune(text)) > field.MaxRunes {
			return nil, InvalidArg("invalid_parameter", name+" 必须是长度有限的字符串")
		}
		if err := validateDraftValue(name, text); err != nil {
			return nil, err
		}
		patch[name] = text
	}
	if len(args.FieldBaselines) != 0 {
		if err := verifyCanvasNodeFieldBaselines(node, args.NodeID, writeRevision, args.ExpectedRevision, patch, args.FieldBaselines); err != nil {
			return nil, err
		}
	} else if len(args.WriteBaselines) != 0 {
		if ctx.WriteBaselineKeys == nil {
			return nil, Conflict("revision_conflict", "画布写入缺少字段基线，请重新读取画布", map[string]any{"nodeId": args.NodeID})
		}
		keys := make([]string, 0, len(patch))
		for field := range patch {
			keys = append(keys, "node.field:"+args.NodeID+":"+field)
		}
		writeRevision, err = checkCanvasWriteRevision(args.ExpectedRevision, doc, args.WriteBaselines, keys, map[string]any{"nodeId": args.NodeID})
		if err != nil {
			return nil, err
		}
	} else if writeRevision != args.ExpectedRevision && args.ConfigurationBaseline == "" {
		return nil, Conflict("revision_conflict", "媒体参数写入缺少字段基线，请重新读取画布", map[string]any{"currentRevision": writeRevision, "nodeId": args.NodeID})
	}
	if node == nil {
		return nil, NotFound("node_not_found", "节点不在当前画布")
	}
	if node["type"] != args.Kind {
		return nil, InvalidArg("node_kind_mismatch", "参数类型与目标节点不一致")
	}
	var imageProfile *modelcatalog.ImageCapabilityConfig
	if selected, exists := patch["model"]; exists {
		choice, err := ctx.Domain.ResolveAssistantGenerationModel(args.Kind, selected.(string))
		if err != nil {
			return nil, mapDomainError(err)
		}
		if choice.KindMismatch {
			return nil, InvalidArg("generation_model_kind_mismatch", "所选模型不支持该媒体类型")
		}
		if choice.ModelKey == "" || choice.Display == "" {
			return nil, PreconditionFailed("generation_model_unavailable", "所选模型当前不可用", nil)
		}
		patch["model"] = choice.ModelKey
		imageProfile = choice.Image
	} else if options := imageDraftOptions(patch); args.Kind == "image" && options != (modelcatalog.ImageDraftOptions{}) {
		// 未改模型时按节点当前模型（未选则默认模型）校验；解析不到能力时交给生成时校验。
		if choice, err := ctx.Domain.ResolveAssistantGenerationModel(args.Kind, nodeSelectedModel(node)); err == nil && !choice.KindMismatch {
			imageProfile = choice.Image
		}
	}
	if args.Kind == "image" {
		if err := modelcatalog.ValidateImageDraftOptions(imageProfile, imageDraftOptions(patch)); err != nil {
			return nil, InvalidArg("unsupported_parameter", err.Error())
		}
	}
	if _, err := ctx.Domain.UpdateUserCanvasNodeFields(ctx.UserID, args.CanvasID, args.NodeID, patch, writeRevision); err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		result := canvasNodeWritePayload(ctx, doc, args.CanvasID, args.NodeID, writeRevision, args.ExpectedRevision)
		result["draftConfigured"] = true
		return result
	})
}

func configurableMediaKind(kind string) bool {
	return kind == "image" || kind == "video" || kind == "audio"
}

func mediaConfigurationBaseline(node map[string]any) string {
	if node == nil {
		return ""
	}
	encoded, err := json.Marshal([]any{node["id"], node["type"], node["metadata"]})
	if err != nil {
		return ""
	}
	return PayloadHash("canvas.node.configure", encoded)
}

// maxDraftImageCount 与画布执行器 getGenerationCount 的上限一致；模型自身上限另按能力配置校验。
const maxDraftImageCount = 15

func imageDraftOptions(patch map[string]any) modelcatalog.ImageDraftOptions {
	text := func(name string) string { value, _ := patch[name].(string); return value }
	count, _ := patch["count"].(float64)
	return modelcatalog.ImageDraftOptions{Size: text("size"), Quality: text("quality"), TransparentBackground: text("transparentBackground"), Count: int(count)}
}

func validateDraftValue(name, value string) error {
	invalid := func() error { return InvalidArg("invalid_parameter", name+" 的值无效") }
	switch name {
	case "generateAudio", "watermark", "transparentBackground":
		if value != "true" && value != "false" {
			return invalid()
		}
	case "seconds", "audioSpeed", "audioPitch", "audioVolume":
		number, err := strconv.ParseFloat(value, 64)
		if err != nil || math.IsNaN(number) || math.IsInf(number, 0) {
			return invalid()
		}
		if (name == "seconds" && (number <= 0 || number > 600)) || (name == "audioSpeed" && (number < 0.25 || number > 4)) ||
			(name == "audioPitch" && (number < -12 || number > 12)) || (name == "audioVolume" && (number < 0 || number > 1)) {
			return invalid()
		}
	case "audioFormat":
		if !strings.Contains("|mp3|wav|pcm|flac|aac|opus|ogg|m4a|", "|"+value+"|") {
			return invalid()
		}
	case "size", "quality", "vquality", "audioVoice":
		if strings.TrimSpace(value) == "" {
			return invalid()
		}
	}
	return nil
}
