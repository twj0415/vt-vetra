package operations

import (
	"encoding/json"
	"slices"
	"strings"

	"infinite-canvas/backend/internal/canvas"
)

// storyboardRowFieldSchemas 是分镜行可写字段的白名单（与 canvas.StoryboardRowDraft 一一对应）。
// append 与 update 的 JSON Schema 共用这份字段表，避免两处定义漂移。
var storyboardRowFieldSchemas = map[string]map[string]any{
	"durationSeconds":       {"type": "number", "minimum": canvas.StoryboardMinShotSeconds, "maximum": canvas.StoryboardMaxShotSeconds, "description": "镜头时长（秒），缺省 6"},
	"plotDescription":       {"type": "string", "description": "本镜剧情描述"},
	"dialogue":              {"type": "string", "description": "本镜台词"},
	"narrativeIntent":       {"type": "string", "description": "叙事意图"},
	"viewerPOV":             {"type": "string", "description": "观众视角"},
	"performanceBlocking":   {"type": "string", "description": "表演与走位"},
	"shotSize":              {"type": "string", "description": "景别（远景/全景/中景/近景/特写等）"},
	"emotion":               {"type": "string", "description": "情绪基调"},
	"lightingAndAtmosphere": {"type": "string", "description": "灯光与氛围"},
	"audioEffects":          {"type": "string", "description": "音效要求"},
	"camera":                {"type": "string", "description": "机位与焦段"},
	"motion":                {"type": "string", "description": "镜头运动"},
	"timeBeats":             {"type": "string", "description": "时间节拍"},
	"imageGenerationPrompt": {"type": "string", "description": "首帧图片生成提示词"},
	"videoMotionPrompt":     {"type": "string", "description": "视频运动提示词"},
	"mustHave":              {"type": "array", "items": map[string]any{"type": "string"}, "description": "画面必须出现的要素"},
	"optionalDetails":       {"type": "array", "items": map[string]any{"type": "string"}, "description": "可选细节"},
	"continuityOut":         {"type": "string", "description": "本镜结束时保留到下一镜的连续性要素"},
	"negativePrompt":        {"type": "string", "description": "反向提示词"},
}

// storyboardTargetSchema 组装定位参数（canvasId/nodeId/expectedRevision + 一个批次字段）。
func storyboardTargetSchema(field string, itemSchema map[string]any, required []string) json.RawMessage {
	properties := map[string]any{
		"canvasId":         map[string]any{"type": "string"},
		"nodeId":           map[string]any{"type": "string"},
		"expectedRevision": map[string]any{"type": "integer", "description": "读取画布时拿到的 revision，写入做 CAS 校验"},
		"writeBaselines":   map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}},
		field:              itemSchema,
	}
	encoded, err := json.Marshal(map[string]any{
		"type": "object", "properties": properties,
		"required": append([]string{"canvasId", "nodeId", "expectedRevision"}, required...),
	})
	if err != nil {
		return json.RawMessage(`{"type":"object"}`)
	}
	return encoded
}

func storyboardRowsAppendSchema() json.RawMessage {
	return storyboardTargetSchema("rows", storyboardDraftsSchema(), []string{"rows"})
}

func storyboardDraftsSchema() map[string]any {
	return map[string]any{
		"type": "array", "minItems": 1, "maxItems": 32,
		"items": map[string]any{
			"type":        "object",
			"properties":  storyboardRowFieldSchemas,
			"description": "行 ID 与镜号由服务端分配（镜号从现有行数 +1 递增）",
		},
	}
}

func storyboardRowUpdateSchema() json.RawMessage {
	return storyboardTargetSchema("patches", map[string]any{
		"type": "array", "minItems": 1, "maxItems": 32,
		"items": map[string]any{
			"type": "object",
			"properties": func() map[string]any {
				properties := map[string]any{"rowId": map[string]any{"type": "string"}}
				for name, schema := range storyboardRowFieldSchemas {
					properties[name] = schema
				}
				return properties
			}(),
			"required":    []string{"rowId"},
			"description": "只覆盖给出的字段；任何一个 rowId 不存在则整批拒绝",
		},
	}, []string{"patches"})
}

func storyboardRowRemoveSchema() json.RawMessage {
	return storyboardTargetSchema("rowIds", map[string]any{
		"type": "array", "minItems": 1, "maxItems": 32,
		"items":       map[string]any{"type": "string"},
		"description": "删除后剩余行镜号自动重排为 1..n；任何一个行 ID 不存在则整批拒绝",
	}, []string{"rowIds"})
}

func opStoryboardRowsAppend(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string                      `json:"canvasId"`
		NodeID           string                      `json:"nodeId"`
		ExpectedRevision int64                       `json:"expectedRevision"`
		WriteBaselines   map[string]string           `json:"writeBaselines"`
		Rows             []canvas.StoryboardRowDraft `json:"rows"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 与 nodeId 必填")
	}
	writeRevision := args.ExpectedRevision
	if len(args.WriteBaselines) > 0 {
		doc, err := readCanvasWriteDocument(ctx, args.CanvasID)
		if err != nil {
			return nil, err
		}
		if canvasRevision(doc) != args.ExpectedRevision && ctx.WriteBaselineKeys == nil {
			return nil, Conflict("revision_conflict", "分镜节点已有更新，请重新读取画布", nil)
		}
		writeRevision, err = checkCanvasWriteRevision(args.ExpectedRevision, doc, args.WriteBaselines,
			[]string{"node.identity:" + args.NodeID, "storyboard.order:" + args.NodeID}, map[string]any{"nodeId": args.NodeID})
		if err != nil {
			return nil, err
		}
	}
	if len(args.WriteBaselines) > 0 && ctx.WriteBaselineKeys == nil {
		return nil, Conflict("revision_conflict", "分镜写入缺少原值基线，请重新读取画布", map[string]any{"nodeId": args.NodeID})
	}
	_, created, err := ctx.Domain.AppendUserCanvasStoryboardRows(ctx.UserID, args.CanvasID, args.NodeID, args.Rows, writeRevision)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		return map[string]any{"canvasId": args.CanvasID, "nodeId": args.NodeID, "created": created, "rowCount": len(docStoryboardRows(doc, args.NodeID))}
	})
}

func opStoryboardRowUpdate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string                      `json:"canvasId"`
		NodeID           string                      `json:"nodeId"`
		ExpectedRevision int64                       `json:"expectedRevision"`
		WriteBaselines   map[string]string           `json:"writeBaselines"`
		Patches          []canvas.StoryboardRowPatch `json:"patches"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 与 nodeId 必填")
	}
	writeRevision := args.ExpectedRevision
	if len(args.WriteBaselines) > 0 {
		doc, err := readCanvasWriteDocument(ctx, args.CanvasID)
		if err != nil {
			return nil, err
		}
		if canvasRevision(doc) != args.ExpectedRevision && ctx.WriteBaselineKeys == nil {
			return nil, Conflict("revision_conflict", "分镜行已有更新，请重新读取画布", nil)
		}
		keys, err := storyboardUpdateBaselineKeys(args.NodeID, args.Patches)
		if err != nil {
			return nil, AsError(err)
		}
		keys = append(keys, "node.identity:"+args.NodeID)
		for _, patch := range args.Patches {
			keys = append(keys, "storyboard.exists:"+args.NodeID+":"+patch.RowID)
		}
		writeRevision, err = checkCanvasWriteRevision(args.ExpectedRevision, doc, args.WriteBaselines, keys, map[string]any{"nodeId": args.NodeID})
		if err != nil {
			return nil, err
		}
	}
	if len(args.WriteBaselines) > 0 && ctx.WriteBaselineKeys == nil {
		return nil, Conflict("revision_conflict", "分镜写入缺少原值基线，请重新读取画布", map[string]any{"nodeId": args.NodeID})
	}
	_, updated, err := ctx.Domain.UpdateUserCanvasStoryboardRows(ctx.UserID, args.CanvasID, args.NodeID, args.Patches, writeRevision)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		return map[string]any{"canvasId": args.CanvasID, "nodeId": args.NodeID, "updated": updated, "rowCount": len(docStoryboardRows(doc, args.NodeID))}
	})
}

func opStoryboardRowRemove(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string            `json:"canvasId"`
		NodeID           string            `json:"nodeId"`
		ExpectedRevision int64             `json:"expectedRevision"`
		WriteBaselines   map[string]string `json:"writeBaselines"`
		RowIDs           []string          `json:"rowIds"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 与 nodeId 必填")
	}
	before, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var previous map[string]any
	if err := json.Unmarshal(before, &previous); err != nil {
		return nil, AsError(err)
	}
	writeRevision := args.ExpectedRevision
	if canvasRevision(previous) != args.ExpectedRevision && len(args.WriteBaselines) > 0 && ctx.WriteBaselineKeys == nil {
		return nil, Conflict("revision_conflict", "本次读取缺少分镜原值基线，请重新读取画布", map[string]any{"nodeId": args.NodeID})
	}
	if len(args.WriteBaselines) > 0 {
		if canvasRevision(previous) != args.ExpectedRevision && ctx.WriteBaselineKeys == nil {
			return nil, Conflict("revision_conflict", "分镜行已有更新，请重新读取画布", nil)
		}
		keys := []string{"node.identity:" + args.NodeID, "storyboard.order:" + args.NodeID}
		for _, id := range args.RowIDs {
			keys = append(keys, "storyboard.row:"+args.NodeID+":"+id, "storyboard.edges:"+args.NodeID+":"+id)
		}
		writeRevision, err = checkCanvasWriteRevision(args.ExpectedRevision, previous, args.WriteBaselines, keys, map[string]any{"nodeId": args.NodeID, "rowIds": args.RowIDs})
		if err != nil {
			return nil, err
		}
	}
	if len(args.WriteBaselines) > 0 && ctx.WriteBaselineKeys == nil {
		return nil, Conflict("revision_conflict", "分镜删除缺少原值基线，请重新读取画布", map[string]any{"nodeId": args.NodeID})
	}
	timeline, _ := previous["timeline"].(map[string]any)
	clips, _ := timeline["clips"].([]any)
	for _, raw := range clips {
		clip, _ := raw.(map[string]any)
		source, _ := clip["dialogueSource"].(map[string]any)
		rowID, _ := source["rowId"].(string)
		if source["scriptNodeId"] == args.NodeID && slices.Contains(args.RowIDs, rowID) {
			return nil, PreconditionFailed("node_in_use", "时间线正在引用这行分镜的台词，请先解除引用", nil)
		}
	}
	_, remaining, err := ctx.Domain.RemoveUserCanvasStoryboardRows(ctx.UserID, args.CanvasID, args.NodeID, args.RowIDs, writeRevision)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		current := map[string]bool{}
		connections, _ := doc["connections"].([]any)
		for _, raw := range connections {
			if edge, ok := raw.(map[string]any); ok {
				if id, ok := edge["id"].(string); ok {
					current[id] = true
				}
			}
		}
		deleted, _ := removeCanvasEdges(previous, func(edge map[string]any) bool { id, _ := edge["id"].(string); return !current[id] })
		return map[string]any{"canvasId": args.CanvasID, "nodeId": args.NodeID, "removed": len(args.RowIDs), "rowCount": remaining, "deletedEdgeIds": deleted}
	})
}

func storyboardUpdateBaselineKeys(nodeID string, patches []canvas.StoryboardRowPatch) ([]string, error) {
	encoded, err := json.Marshal(patches)
	if err != nil {
		return nil, err
	}
	var rows []map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &rows); err != nil {
		return nil, err
	}
	keys := []string{}
	for _, row := range rows {
		rowID, _ := jsonString(row["rowId"])
		for field, value := range row {
			if field != "rowId" && string(value) != "null" {
				keys = append(keys, "storyboard-field:"+nodeID+":"+rowID+":"+field)
			}
		}
	}
	return keys, nil
}

func jsonString(raw json.RawMessage) (string, bool) {
	var value string
	if len(raw) == 0 || json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	return value, true
}

// docStoryboardRows 从写入后的画布文档里取目标分镜节点的当前行数，用于回执里的行数投影。
func docStoryboardRows(doc map[string]any, nodeID string) []any {
	for _, rawNode := range canvasNodes(doc) {
		node, ok := rawNode.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := node["id"].(string); id != nodeID {
			continue
		}
		metadata, _ := node["metadata"].(map[string]any)
		if metadata == nil {
			return nil
		}
		storyboard, _ := metadata["storyboard"].(map[string]any)
		if storyboard == nil {
			return nil
		}
		rows, _ := storyboard["rows"].([]any)
		return rows
	}
	return nil
}
