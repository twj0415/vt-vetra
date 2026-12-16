package operations

import (
	"encoding/json"
	"math"
	"strings"
)

func registerCanvasEditOps(r *Registry) {
	for _, action := range []struct{ id, summary, properties, required string }{
		{"canvas.node.move", "移动一个节点，保留节点内容、参数和素材", `"nodeId":{"type":"string"},"position":{"type":"object","properties":{"x":{"type":"number"},"y":{"type":"number"}},"required":["x","y"],"additionalProperties":false},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}}`, `"nodeId","position"`},
		{"canvas.node.delete", "移除一个画布节点及连接；保留素材库原件和任务", `"nodeId":{"type":"string"},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}}`, `"nodeId"`},
		{"canvas.edge.delete", "移除指定连接，保留两个节点及素材", `"edgeId":{"type":"string"},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}}`, `"edgeId"`},
	} {
		id := action.id
		r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: id, Summary: action.summary, Scope: ScopeCanvas,
			Params:  json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},` + action.properties + `},"required":["canvasId","expectedRevision",` + action.required + `],"additionalProperties":false}`),
			Handler: func(ctx *Context, params json.RawMessage) (any, error) { return editCanvas(ctx, params, id) },
		})
	}
}

type canvasEditParams struct {
	CanvasID         string            `json:"canvasId"`
	NodeID           string            `json:"nodeId"`
	EdgeID           string            `json:"edgeId"`
	ExpectedRevision *int64            `json:"expectedRevision"`
	WriteBaselines   map[string]string `json:"writeBaselines"`
	Position         *struct {
		X *float64 `json:"x"`
		Y *float64 `json:"y"`
	} `json:"position"`
}

func editCanvas(ctx *Context, params json.RawMessage, action string) (any, error) {
	var args canvasEditParams
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "canvasId 和有效 expectedRevision 必填")
	}
	if action == "canvas.edge.delete" {
		if strings.TrimSpace(args.EdgeID) == "" {
			return nil, InvalidArg("invalid_params", "edgeId 必填")
		}
	} else if strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "nodeId 必填")
	}
	if action == "canvas.node.move" {
		if args.Position == nil || args.Position.X == nil || args.Position.Y == nil || !finitePosition(*args.Position.X) || !finitePosition(*args.Position.Y) {
			return nil, InvalidArg("invalid_position", "position.x 和 position.y 必须是有效坐标")
		}
	}
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, AsError(err)
	}
	writeRevision := canvasRevision(doc)
	keys, target := canvasEditBaselineKeys(doc, args, action)
	if writeRevision != *args.ExpectedRevision || len(args.WriteBaselines) > 0 {
		if ctx.WriteBaselineKeys == nil {
			return nil, Conflict("revision_conflict", "画布写入缺少对象基线，请重新读取画布", target)
		}
		writeRevision, err = checkCanvasWriteRevision(*args.ExpectedRevision, doc, args.WriteBaselines, keys, target)
		if err != nil {
			return nil, err
		}
	}
	result, err := applyCanvasEdit(doc, args, action)
	if err != nil {
		return nil, err
	}
	revision, err := commitCanvasEdit(ctx, args.CanvasID, writeRevision, doc)
	if err != nil {
		return nil, err
	}
	result["canvasId"] = args.CanvasID
	result["revision"] = revision
	if writeRevision != *args.ExpectedRevision {
		result["previousRevision"] = writeRevision
	}
	return result, nil
}

func canvasEditBaselineKeys(doc map[string]any, args canvasEditParams, action string) ([]string, map[string]any) {
	keys := []string{}
	target := map[string]any{"canvasId": args.CanvasID}
	if action == "canvas.edge.delete" {
		keys = append(keys, "edge.exists:"+args.EdgeID, "edge:"+args.EdgeID)
		target["edgeId"] = args.EdgeID
		return keys, target
	}
	target["nodeId"] = args.NodeID
	if action == "canvas.node.move" {
		return []string{"node.layout:" + args.NodeID}, target
	}
	keys = append(keys, "node:"+args.NodeID, "node.edges:"+args.NodeID, "node.layout:"+args.NodeID)
	return keys, target
}

func canvasAttachedEdges(doc map[string]any, nodeID string) []map[string]any {
	connections, _ := doc["connections"].([]any)
	result := make([]map[string]any, 0)
	for _, raw := range connections {
		edge, _ := raw.(map[string]any)
		if edge["fromNodeId"] == nodeID || edge["toNodeId"] == nodeID {
			result = append(result, edge)
		}
	}
	return result
}

func applyCanvasEdit(doc map[string]any, args canvasEditParams, action string) (map[string]any, error) {
	if action == "canvas.edge.delete" {
		edges, found := removeCanvasEdges(doc, func(edge map[string]any) bool { return edge["id"] == args.EdgeID })
		if !found {
			return nil, NotFound("edge_not_found", "连接不属于这个画布")
		}
		return map[string]any{"deletedEdgeIds": edges}, nil
	}
	nodes := canvasNodes(doc)
	next := make([]any, 0, len(nodes))
	target := findDocNode(doc, args.NodeID)
	if target == nil {
		return nil, NotFound("node_not_in_canvas", "节点不属于这个画布")
	}
	if nodeLocked(target) {
		return nil, PreconditionFailed("node_locked", "节点已锁定", nil)
	}
	move := action == "canvas.node.move"
	if !move && canvasNodeInUse(doc, args.NodeID) {
		return nil, PreconditionFailed("node_in_use", "分镜脚本、批量表或时间线正在引用这个节点，请先解除引用", nil)
	}
	var changed []string
	old, _ := target["position"].(map[string]any)
	for _, item := range nodes {
		node, ok := item.(map[string]any)
		if ok && node["parentId"] == args.NodeID {
			if nodeLocked(node) {
				return nil, PreconditionFailed("node_locked", "组内有已锁定的节点", nil)
			}
			if move {
				pos, _ := node["position"].(map[string]any)
				x, xOK := pos["x"].(float64)
				y, yOK := pos["y"].(float64)
				ox, oxOK := old["x"].(float64)
				oy, oyOK := old["y"].(float64)
				x, y = x+*args.Position.X-ox, y+*args.Position.Y-oy
				if !xOK || !yOK || !oxOK || !oyOK || !finitePosition(x) || !finitePosition(y) {
					return nil, InvalidArg("invalid_position", "组内节点位置无效")
				}
				node["position"] = map[string]any{"x": x, "y": y}
			} else {
				delete(node, "parentId")
				metadata, _ := node["metadata"].(map[string]any)
				if metadata["referenceSetId"] == args.NodeID {
					delete(metadata, "referenceSetId")
				}
			}
			id, _ := node["id"].(string)
			changed = append(changed, id)
		}
		if !ok || node["id"] != args.NodeID {
			next = append(next, item)
			continue
		}
		if move {
			node["position"] = map[string]any{"x": *args.Position.X, "y": *args.Position.Y}
			next = append(next, node)
		}
	}
	doc["nodes"] = next
	if move {
		return map[string]any{"nodeId": args.NodeID, "updatedNodeIds": changed}, nil
	}
	edges, _ := removeCanvasEdges(doc, func(edge map[string]any) bool {
		return edge["fromNodeId"] == args.NodeID || edge["toNodeId"] == args.NodeID
	})
	return map[string]any{"deletedNodeIds": []string{args.NodeID}, "deletedEdgeIds": edges, "updatedNodeIds": changed}, nil
}

func canvasNodeInUse(doc map[string]any, id string) bool {
	for _, raw := range canvasNodes(doc) {
		node, _ := raw.(map[string]any)
		if node["id"] == id {
			continue
		}
		metadata, _ := node["metadata"].(map[string]any)
		if referencesNode(metadata["storyboard"], id) || referencesNode(metadata["batchTable"], id) {
			return true
		}
	}
	return referencesNode(doc["timeline"], id)
}

// Only inspect structured references. Text and prompt fields may contain the same string.
func referencesNode(value any, id string) bool {
	switch typed := value.(type) {
	case map[string]any:
		for field, child := range typed {
			switch field {
			case "nodeId", "imageNodeId", "videoNodeId", "outputNodeId", "scriptNodeId":
				if child == id {
					return true
				}
			case "referenceNodeIds", "inputNodeIds":
				ids, _ := child.([]any)
				for _, ref := range ids {
					if ref == id {
						return true
					}
				}
			default:
				if referencesNode(child, id) {
					return true
				}
			}
		}
	case []any:
		for _, child := range typed {
			if referencesNode(child, id) {
				return true
			}
		}
	}
	return false
}

func nodeLocked(node map[string]any) bool {
	metadata, _ := node["metadata"].(map[string]any)
	return metadata["locked"] == true
}

func commitCanvasEdit(ctx *Context, canvasID string, expectedRevision int64, doc map[string]any) (int64, error) {
	encoded, err := json.Marshal(doc)
	if err != nil {
		return 0, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, canvasID, expectedRevision, encoded)
	if err != nil {
		return 0, mapDomainError(err)
	}
	return summary.Revision, nil
}

func finitePosition(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && math.Abs(value) <= 1e7
}

func removeCanvasEdges(doc map[string]any, matches func(map[string]any) bool) ([]string, bool) {
	items, _ := doc["connections"].([]any)
	kept := make([]any, 0, len(items))
	removed := []string{}
	for _, item := range items {
		edge, ok := item.(map[string]any)
		if ok && matches(edge) {
			id, _ := edge["id"].(string)
			removed = append(removed, id)
		} else {
			kept = append(kept, item)
		}
	}
	doc["connections"] = kept
	return removed, len(removed) > 0
}
