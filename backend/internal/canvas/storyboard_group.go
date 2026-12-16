package canvas

import (
	"fmt"
	"strings"

	"infinite-canvas/backend/internal/kernel"
)

// ImportedNode carries metadata built from a verified resource.
type ImportedNode struct {
	Type     string
	Title    string
	Width    int
	Height   int
	Metadata map[string]any
}

// A non-nil title requests a storyboard frame and absolute child coordinates.
func AppendImportedNodes(doc map[string]any, items []ImportedNode, groupTitle *string, placement NodePlacement) ([]CreatedNode, error) {
	if len(items) == 0 {
		return nil, kernel.BadAuthRequest("缺少导入素材")
	}
	if groupTitle != nil && len(items) < 2 {
		return nil, kernel.BadAuthRequest("分镜组至少需要两张图片")
	}
	nodes := canvasDocNodes(doc)
	shots := make([]CreatedNode, len(items))
	batch := make([]*CreatedNode, len(items))
	for i, item := range items {
		descriptor, ok := canvasCapabilityRegistry.Resolve(item.Type)
		if !ok || item.Metadata == nil || groupTitle != nil && item.Type != "image" {
			return nil, kernel.BadAuthRequest("素材类型或内容无效")
		}
		w, h := descriptor.DefaultWidth, descriptor.DefaultHeight
		if item.Metadata["workflowKind"] == "character" {
			w, h = 320, 260
		}
		if (item.Type == "image" || item.Type == "video") && item.Width > 0 && item.Height > 0 {
			w, h = fitMediaNodeSize(float64(item.Width), float64(item.Height))
		}
		name := strings.TrimSpace(item.Title)
		if name == "" {
			name = fmt.Sprintf("%s %d", descriptor.Label, i+1)
		}
		shots[i] = CreatedNode{ID: newCanvasNodeID(), Title: name, Type: item.Type, Width: w, Height: h}
		batch[i] = &shots[i]
	}
	box, err := placeNewNodes(batch, layoutObstacles(nodes, nil), placement, groupTitle != nil)
	if err != nil {
		return nil, err
	}
	left, top, width, height := box.x, box.y, box.width, box.height
	var group CreatedNode
	if groupTitle != nil {
		title := strings.TrimSpace(*groupTitle)
		if title == "" {
			title = fmt.Sprintf("分镜组 · %d 镜", len(items))
		}
		group = CreatedNode{ID: newCanvasNodeID(), Type: "frame", Title: title, Position: NodePosition{X: left, Y: top}, Width: width, Height: height}
	}
	for i := range shots {
		shot := &shots[i]
		metadata := items[i].Metadata
		node := map[string]any{
			"id": shot.ID, "type": shot.Type, "title": shot.Title,
			"position": shot.Position, "width": shot.Width, "height": shot.Height, "metadata": metadata,
		}
		if groupTitle != nil {
			node["parentId"] = group.ID
			metadata["workflowKind"], metadata["shotIndex"] = "shot", i+1
		}
		nodes = append(nodes, node)
	}
	if groupTitle == nil {
		doc["nodes"] = nodes
		return shots, nil
	}
	doc["nodes"] = append(nodes, map[string]any{
		"id": group.ID, "type": group.Type, "title": group.Title,
		"position": group.Position, "width": width, "height": height,
		"metadata": map[string]any{
			"workflowKind": "storyboard", "workflowTitle": "分镜组",
			"frame": map[string]any{"collapsed": false, "expandedWidth": width, "expandedHeight": height},
		},
	})
	return append(shots, group), nil
}
