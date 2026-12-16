package operations

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/canvas"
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
	schemaProperties := map[string]any{
		"canvasId": map[string]any{"type": "string"}, "nodeId": map[string]any{"type": "string"},
		"kind":             map[string]any{"type": "string", "enum": []string{"image", "video", "audio"}},
		"expectedRevision": map[string]any{"type": "integer", "minimum": 1},
		"patch":            map[string]any{"type": "object", "additionalProperties": false, "minProperties": 1, "properties": properties},
		"writeBaselines":   map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}},
	}
	schema := func(target string) json.RawMessage {
		params, _ := json.Marshal(map[string]any{"type": "object", "additionalProperties": false, "properties": schemaProperties,
			"required": []string{"canvasId", target, "kind", "expectedRevision", "patch"}})
		return params
	}
	params := schema("nodeId")
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.node.configure", Summary: "设置已有媒体节点的生成草稿参数；不生成、不扣费，不改任务或现有成品", Scope: ScopeCanvas, Params: params, Handler: opCanvasNodeConfigure})
	delete(schemaProperties, "nodeId")
	schemaProperties["nodeIds"] = map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "minItems": 2, "maxItems": 64, "uniqueItems": true}
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.nodes.configure", Summary: "一次为 2 到 64 个同类型媒体节点设置相同的生成草稿参数。仅修改草稿，整批生效。", Scope: ScopeCanvas, Params: schema("nodeIds"), Handler: opCanvasNodesConfigure})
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
	if nodeLocked(node) {
		return nil, PreconditionFailed("node_locked", "节点已锁定", nil)
	}
	writeRevision := canvasRevision(doc)
	if len(args.FieldBaselines) == 0 && len(args.WriteBaselines) == 0 && writeRevision != args.ExpectedRevision {
		if writeRevision < args.ExpectedRevision || args.ConfigurationBaseline == "" || args.ConfigurationBaseline != mediaConfigurationBaseline(node) {
			return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": writeRevision})
		}
	}
	patch, err := parseDraftPatch(args.Kind, args.Patch)
	if err != nil {
		return nil, err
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
			keys = append(keys, "node.patch:"+args.NodeID+":"+field)
		}
		writeRevision, err = checkCanvasWriteRevision(args.ExpectedRevision, doc, args.WriteBaselines, keys, map[string]any{"nodeId": args.NodeID})
		if err != nil {
			return nil, err
		}
	} else if writeRevision != args.ExpectedRevision && args.ConfigurationBaseline == "" {
		return nil, Conflict("revision_conflict", "媒体参数写入缺少字段基线，请重新读取画布", map[string]any{"currentRevision": writeRevision, "nodeId": args.NodeID})
	}
	if err := resolveDraftPatch(ctx, node, args.Kind, patch); err != nil {
		return nil, err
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

func opCanvasNodesConfigure(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		batchTarget
		NodeIDs []string                   `json:"nodeIds"`
		Kind    string                     `json:"kind"`
		Patch   map[string]json.RawMessage `json:"patch"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if len(args.NodeIDs) < 2 || len(args.NodeIDs) > 64 || !configurableMediaKind(args.Kind) || len(args.Patch) == 0 {
		return nil, InvalidArg("invalid_batch", "请选择 2 到 64 个同类型的媒体节点并填写生成参数")
	}
	patch, err := parseDraftPatch(args.Kind, args.Patch)
	if err != nil {
		return nil, err
	}
	patches := make(map[string]map[string]any, len(args.NodeIDs))
	seen := map[string]bool{}
	for _, id := range args.NodeIDs {
		if id == "" || seen[id] {
			return nil, InvalidArg("invalid_batch", "节点标识为空或重复")
		}
		seen[id] = true
		patches[id] = patch
	}
	doc, err := args.readNodePatches(ctx, patches)
	if err != nil {
		return nil, err
	}
	resized := false
	for _, id := range args.NodeIDs {
		node := findDocNode(doc, id)
		resolved := maps.Clone(patch)
		if err := resolveDraftPatch(ctx, node, args.Kind, resolved); err != nil {
			return nil, err
		}
		width, height := node["width"], node["height"]
		if err := canvas.ApplyNodeFields(node, id, resolved); err != nil {
			return nil, mapDomainError(err)
		}
		resized = resized || width != node["width"] || height != node["height"]
	}
	if resized && args.ExpectedRevision == canvasRevision(doc) {
		if err := ctx.Placement.RepackNewMedia(doc, seen); err != nil {
			return nil, mapDomainError(err)
		}
	}
	return commitBatch(ctx, args.CanvasID, doc, map[string]any{"updatedNodeIds": args.NodeIDs, "draftConfigured": true})
}

func parseDraftPatch(kind string, fields map[string]json.RawMessage) (map[string]any, error) {
	descriptor, _ := capability.BuiltinRegistry().Resolve(kind)
	patch := map[string]any{}
	for name, value := range fields {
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
	return patch, nil
}

func resolveDraftPatch(ctx *Context, node map[string]any, kind string, patch map[string]any) error {
	if node == nil {
		return NotFound("node_not_found", "节点不在当前画布")
	}
	if node["type"] != kind {
		return InvalidArg("node_kind_mismatch", "参数类型与目标节点不一致")
	}
	var imageProfile *modelcatalog.ImageCapabilityConfig
	if selected, exists := patch["model"]; exists {
		choice, err := ctx.Domain.ResolveAssistantGenerationModel(kind, selected.(string))
		if err != nil {
			return mapDomainError(err)
		}
		if choice.KindMismatch {
			return InvalidArg("generation_model_kind_mismatch", "所选模型不支持该媒体类型")
		}
		if choice.ModelKey == "" || choice.Display == "" {
			return PreconditionFailed("generation_model_unavailable", "所选模型当前不可用", nil)
		}
		patch["model"] = choice.ModelKey
		imageProfile = choice.Image
	} else if options := imageDraftOptions(patch); kind == "image" && options != (modelcatalog.ImageDraftOptions{}) {
		// 未改模型时按节点当前模型（未选则默认模型）校验；解析不到能力时交给生成时校验。
		if choice, err := ctx.Domain.ResolveAssistantGenerationModel(kind, nodeSelectedModel(node)); err == nil && !choice.KindMismatch {
			imageProfile = choice.Image
		}
	}
	if kind == "image" {
		if err := modelcatalog.ValidateImageDraftOptions(imageProfile, imageDraftOptions(patch)); err != nil {
			return InvalidArg("unsupported_parameter", err.Error())
		}
	}
	return nil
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
