package operations

import (
	"encoding/json"
	"infinite-canvas/backend/internal/canvasdocument"
	"infinite-canvas/backend/internal/editing"
	"slices"
)

func canvasWriteBaselines(doc map[string]any) map[string]string {
	baselines := map[string]string{}
	nodes := canvasNodes(doc)
	children := map[string][]any{}
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		if parent, _ := node["parentId"].(string); parent != "" {
			children[parent] = append(children[parent], []any{node["id"], node["position"], nodeLocked(node)})
		}
	}
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		id, _ := node["id"].(string)
		if id == "" {
			continue
		}
		baselines["node.exists:"+id] = canvasValueBaseline([]any{id, true})
		baselines["node:"+id] = canvasdocument.NodeBaseline(node)
		baselines["node.identity:"+id] = canvasValueBaseline([]any{id, node["type"]})
		baselines["node.position:"+id] = canvasValueBaseline(node["position"])
		baselines["node.layout:"+id] = canvasValueBaseline([]any{node["position"], node["parentId"], node["width"], node["height"], nodeLocked(node), children[id]})
		baselines["node.binding:"+id] = canvasNodeBindingBaseline(node)
		baselines["node.edges:"+id] = canvasAttachedEdgesBaseline(doc, id)
		for field, hash := range canvasNodeFieldBaselines(node) {
			baselines["node.patch:"+id+":"+field] = hash
		}
		if metadata, _ := node["metadata"].(map[string]any); metadata != nil {
			storyboard, _ := metadata["storyboard"].(map[string]any)
			rows, _ := storyboard["rows"].([]any)
			for _, rawRow := range rows {
				row, _ := rawRow.(map[string]any)
				rowID, _ := row["id"].(string)
				if rowID == "" {
					continue
				}
				baselines["storyboard.edges:"+id+":"+rowID] = canvasStoryboardEdgesBaseline(doc, id, rowID)
				baselines["storyboard.exists:"+id+":"+rowID] = canvasValueBaseline([]any{id, rowID, true})
				baselines["storyboard.row:"+id+":"+rowID] = canvasValueBaseline(row)
				for field, value := range row {
					baselines["storyboard-field:"+id+":"+rowID+":"+field] = canvasValueBaseline([]any{id, rowID, field, true, value})
				}
				for _, field := range []string{"id", "shotNumber", "durationSeconds", "plotDescription", "dialogue", "narrativeIntent", "viewerPOV", "performanceBlocking", "shotSize", "emotion", "lightingAndAtmosphere", "audioEffects", "camera", "motion", "timeBeats", "imageGenerationPrompt", "videoMotionPrompt", "mustHave", "optionalDetails", "continuityOut", "negativePrompt"} {
					if _, exists := row[field]; !exists {
						baselines["storyboard-field:"+id+":"+rowID+":"+field] = canvasValueBaseline([]any{id, rowID, field, false, nil})
					}
				}
			}
		}
		baselines["node.binding.exists:"+id] = canvasNodeBindingBaseline(node)
	}
	connections, _ := doc["connections"].([]any)
	for _, raw := range connections {
		edge, _ := raw.(map[string]any)
		id, _ := edge["id"].(string)
		if id != "" {
			baselines["edge.exists:"+id] = canvasValueBaseline([]any{id, true})
			baselines["edge:"+id] = canvasValueBaseline(edge)
		}
	}
	baselines["edges.all"] = canvasValueBaseline(connections)
	baselines["timeline"] = canvasValueBaselineWithPresence(doc, "timeline")
	baselines["timeline.bound_sources"] = canvasTimelineSourceBaseline(doc)
	positions := make([]any, 0, len(nodes))
	for _, node := range nodes {
		entry, _ := node.(map[string]any)
		id, _ := entry["id"].(string)
		positions = append(positions, []any{id, entry["position"]})
		metadata, _ := entry["metadata"].(map[string]any)
		storyboard, _ := metadata["storyboard"].(map[string]any)
		rows, present := storyboard["rows"]
		baselines["storyboard.rows:"+id] = canvasValueBaseline([]any{present, rows})
		rowItems, _ := rows.([]any)
		order := make([]any, 0, len(rowItems))
		for _, rawRow := range rowItems {
			row, _ := rawRow.(map[string]any)
			order = append(order, []any{row["id"], row["shotNumber"]})
		}
		baselines["storyboard.order:"+id] = canvasValueBaseline(order)
	}
	baselines["nodes.layout"] = canvasValueBaseline(positions)
	return baselines
}

func canvasTimelineSourceBaseline(doc map[string]any) string {
	allowed := map[string]bool{}
	assetForResource := map[string]string{}
	for _, raw := range canvasNodes(doc) {
		node, _ := raw.(map[string]any)
		resourceIDs := map[string]bool{}
		collectMediaResourceIDs(node, resourceIDs)
		metadata, _ := node["metadata"].(map[string]any)
		assetID, _ := metadata["assetId"].(string)
		for id := range resourceIDs {
			allowed[id] = true
			if assetID != "" {
				assetForResource[id] = assetID
			}
		}
	}
	var previous editing.Project
	if raw, err := json.Marshal(doc["timeline"]); err == nil && json.Unmarshal(raw, &previous) == nil {
		for _, clip := range previous.Clips {
			if id, ok := editing.MediaResourceID(clip); ok {
				allowed[id] = true
				if clip.DirectMedia.AssetID != "" {
					assetForResource[id] = clip.DirectMedia.AssetID
				}
			}
		}
	}
	ids := make([]string, 0, len(allowed))
	for id := range allowed {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	projection := make([]any, 0, len(ids))
	for _, id := range ids {
		projection = append(projection, []any{id, assetForResource[id]})
	}
	return canvasValueBaseline(projection)
}

func canvasStoryboardEdgesBaseline(doc map[string]any, nodeID, rowID string) string {
	connections, _ := doc["connections"].([]any)
	attached := make([]map[string]any, 0)
	for _, raw := range connections {
		edge, _ := raw.(map[string]any)
		row, _ := edge["storyboardRowId"].(string)
		fromHandle, _ := edge["fromHandleId"].(string)
		toHandle, _ := edge["toHandleId"].(string)
		from, to := edge["fromNodeId"] == nodeID, edge["toNodeId"] == nodeID
		if (from || to) && row == rowID || from && fromHandle == "row:"+rowID || to && toHandle == "row:"+rowID {
			attached = append(attached, edge)
		}
	}
	slices.SortFunc(attached, func(left, right map[string]any) int {
		return compareCanvasIDs(left["id"], right["id"])
	})
	return canvasValueBaseline(attached)
}

func canvasNodeBindingBaseline(node map[string]any) string {
	metadata, _ := node["metadata"].(map[string]any)
	fields := []string{"assetId", "storageKey", "content", "nodeRole", "resultOrigin", "status", "mimeType", "bytes",
		"width", "height", "naturalWidth", "naturalHeight", "durationMs", "previewContent", "fileUpload", "taskId"}
	projection := map[string]any{"id": node["id"], "type": node["type"]}
	for _, field := range fields {
		value, exists := metadata[field]
		projection[field] = []any{exists, value}
	}
	return canvasValueBaseline(projection)
}

func canvasAttachedEdgesBaseline(doc map[string]any, nodeID string) string {
	connections, _ := doc["connections"].([]any)
	attached := make([]map[string]any, 0)
	for _, raw := range connections {
		edge, _ := raw.(map[string]any)
		if edge["fromNodeId"] == nodeID || edge["toNodeId"] == nodeID {
			attached = append(attached, edge)
		}
	}
	slices.SortFunc(attached, func(left, right map[string]any) int {
		return compareCanvasIDs(left["id"], right["id"])
	})
	return canvasValueBaseline(attached)
}

func compareCanvasIDs(left, right any) int {
	leftID, _ := left.(string)
	rightID, _ := right.(string)
	if leftID < rightID {
		return -1
	}
	if leftID > rightID {
		return 1
	}
	return 0
}

func canvasValueBaseline(value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return PayloadHash("canvas.write.baseline", encoded)
}

func canvasValueBaselineWithPresence(doc map[string]any, key string) string {
	value, present := doc[key]
	return canvasValueBaseline([]any{present, value})
}

func verifyCanvasWriteBaselines(expected, current map[string]string, keys []string, details map[string]any) error {
	conflicts := make([]string, 0)
	for _, key := range keys {
		if expected[key] == "" || expected[key] != current[key] {
			conflicts = append(conflicts, key)
		}
	}
	if len(conflicts) == 0 {
		return nil
	}
	slices.Sort(conflicts)
	if details == nil {
		details = map[string]any{}
	}
	details["fields"] = conflicts
	return Conflict("revision_conflict", "目标画布对象已变化，已保留现有内容", details)
}

func checkCanvasWriteRevision(expected int64, doc map[string]any, baselines map[string]string, keys []string, details map[string]any) (int64, error) {
	currentRevision := canvasRevision(doc)
	if expected > currentRevision {
		return 0, Conflict("revision_conflict", "画布版本已变化，请重新读取", map[string]any{"currentRevision": currentRevision})
	}
	if expected == currentRevision {
		return currentRevision, nil
	}
	if len(baselines) == 0 || len(keys) == 0 {
		return 0, Conflict("revision_conflict", "画布版本已变化，请重新读取", map[string]any{"currentRevision": currentRevision})
	}
	if err := verifyCanvasWriteBaselines(baselines, canvasWriteBaselines(doc), keys, details); err != nil {
		return 0, err
	}
	return currentRevision, nil
}
