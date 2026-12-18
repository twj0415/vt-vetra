package operations

import (
	"encoding/json"
	"slices"
	"strings"

	"infinite-canvas/backend/internal/canvas/capability"
)

func readCanvasWriteDocument(ctx *Context, canvasID string) (map[string]any, error) {
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, AsError(err)
	}
	return doc, nil
}

func canvasNodeFieldBaselines(node map[string]any) map[string]string {
	if node == nil {
		return nil
	}
	kind, _ := node["type"].(string)
	descriptor, known := capability.BuiltinRegistry().Resolve(kind)
	fields := make(map[string]string, len(descriptor.PatchFields)+1)
	add := func(name, path string) {
		parent := node
		keys := strings.Split(path, ".")
		for _, key := range keys[:len(keys)-1] {
			parent, _ = parent[key].(map[string]any)
		}
		value, present := parent[keys[len(keys)-1]]
		basis := []any{node["id"], kind, name, present, value}
		if path == "metadata.composerContent" && value == nil {
			basis = append(basis, parent["prompt"])
		}
		if name == "size" && (kind == "image" || kind == "video") {
			basis = append(basis, node["width"], node["height"])
		}
		encoded, _ := json.Marshal(basis) // Values came from decoding JSON.
		fields[name] = PayloadHash("canvas.node.field", encoded)
	}
	add("title", "title")
	for name, field := range descriptor.PatchFields {
		if name != "title" {
			add(name, field.Path)
		}
	}
	if !known {
		add("content", "metadata.content")
	}
	return fields
}

func verifyCanvasNodeFieldBaselines(node map[string]any, nodeID string, revision, expected int64, patch map[string]any, baselines map[string]string) error {
	if revision < expected {
		return Conflict("revision_conflict", "画布版本已变化，请重新读取", map[string]any{"currentRevision": revision})
	}
	current := canvasNodeFieldBaselines(node)
	var conflicts []string
	for field := range patch {
		if baselines[field] == "" || baselines[field] != current[field] {
			conflicts = append(conflicts, field)
		}
	}
	if len(conflicts) == 0 {
		return nil
	}
	slices.Sort(conflicts)
	return Conflict("revision_conflict", "目标节点的字段状态已变化，请结束本轮对这些字段的写入并请用户确认", map[string]any{
		"nodeId": nodeID, "fields": conflicts, "currentRevision": revision,
	})
}

func canvasNodeWritePayload(ctx *Context, doc map[string]any, canvasID, nodeID string, revision, expected int64) map[string]any {
	node := findDocNode(doc, nodeID)
	result := map[string]any{"canvasId": canvasID, "nodeId": nodeID, "node": node}
	if revision != expected {
		result["previousRevision"] = revision
	}
	if ctx.Caller.assistantSchema() {
		result["nodeFieldBaselines"] = map[string]map[string]string{nodeID: canvasNodeFieldBaselines(node)}
	}
	return result
}
