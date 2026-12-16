package canvas

import (
	"fmt"
	"math"
	"strings"

	"infinite-canvas/backend/internal/kernel"
)

// 与编辑器 canvas-frame.ts、canvas-layout.ts 的标准排列一致。
const (
	groupPadding  = 24.0
	groupTopInset = 128.0
	gridColumnGap = 72.0
	gridRowGap    = 72.0
)

type nodeGrid struct {
	columns               int
	cellWidth, cellHeight float64
}

func newNodeGrid(count int) nodeGrid {
	return nodeGrid{columns: int(math.Ceil(math.Sqrt(float64(count))))}
}

func (g *nodeGrid) include(width, height float64) {
	g.cellWidth = max(g.cellWidth, width+gridColumnGap)
	g.cellHeight = max(g.cellHeight, height+gridRowGap)
}

func (g nodeGrid) position(index int) NodePosition {
	return NodePosition{X: float64(index%g.columns) * g.cellWidth, Y: float64(index/g.columns) * g.cellHeight}
}

// CharacterPrompt follows compileCharacterReferencePrompt in the editor.
func CharacterPrompt(title string, definition map[string]any) string {
	parts := []string{"【角色卡：" + title + "】"}
	for _, key := range []string{"role", "appearance", "physique", "clothing", "personality", "props", "consistencyPrompt"} {
		if text, _ := definition[key].(string); strings.TrimSpace(text) != "" {
			parts = append(parts, strings.TrimSpace(text))
		}
	}
	return strings.Join(parts, "\n")
}

type layoutItem struct {
	id                  string
	node                map[string]any
	x, y, width, height float64
}

func readLayoutItem(node map[string]any) (layoutItem, error) {
	position, _ := node["position"].(map[string]any)
	x, xOK := position["x"].(float64)
	y, yOK := position["y"].(float64)
	if placed, ok := node["position"].(NodePosition); ok {
		x, y, xOK, yOK = placed.X, placed.Y, true, true
	}
	width, _ := node["width"].(float64)
	height, _ := node["height"].(float64)
	id, _ := node["id"].(string)
	if !xOK || !yOK || id == "" {
		return layoutItem{}, kernel.BadAuthRequest("节点缺少位置或标识")
	}
	defaults, _ := canvasCapabilityRegistry.Resolve(canvasNodeType(node))
	if width <= 0 {
		width = defaults.DefaultWidth
	}
	if height <= 0 {
		height = defaults.DefaultHeight
	}
	if width <= 0 || height <= 0 {
		return layoutItem{}, kernel.BadAuthRequest("节点缺少尺寸")
	}
	return layoutItem{id, node, x, y, width, height}, nil
}

// ArrangeNodes works on the transaction's private document. A group uses the
// editor's 128px top inset and 24px padding, preserving member coordinates.
func ArrangeNodes(doc map[string]any, ids []string, mode, title string) (string, []string, error) {
	nodes := canvasDocNodes(doc)
	byID := make(map[string]map[string]any, len(nodes))
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		id, _ := node["id"].(string)
		byID[id] = node
	}
	items := make([]layoutItem, 0, len(ids))
	selected := map[string]bool{}
	left, top, right, bottom := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	grid := newNodeGrid(len(ids))
	for _, id := range ids {
		node := byID[id]
		if node == nil || selected[id] {
			return "", nil, kernel.BadAuthRequest("节点不存在或重复")
		}
		if parent, _ := node["parentId"].(string); parent != "" || mode == "group" && node["type"] == "frame" {
			return "", nil, kernel.BadAuthRequest("请先选择独立节点或整个组，不能嵌套编组")
		}
		if nodeMetadata(node)["locked"] == true {
			return "", nil, lockedNodeError()
		}
		item, err := readLayoutItem(node)
		if err != nil {
			return "", nil, err
		}
		selected[id] = true
		items = append(items, item)
		left, top = min(left, item.x), min(top, item.y)
		right, bottom = max(right, item.x+item.width), max(bottom, item.y+item.height)
		grid.include(item.width, item.height)
	}
	if mode == "group" {
		if !validNodeCoordinate(left-groupPadding) || !validNodeCoordinate(top-groupTopInset) {
			return "", nil, kernel.BadAuthRequest("分组超出画布范围")
		}
		groupID := newCanvasNodeID()
		if strings.TrimSpace(title) == "" {
			titles := map[string]bool{}
			for _, node := range byID {
				if name, ok := node["title"].(string); ok {
					titles[name] = true
				}
			}
			for n := 1; ; n++ {
				title = fmt.Sprintf("分组 %d", n)
				if !titles[title] {
					break
				}
			}
		}
		for _, item := range items {
			item.node["parentId"] = groupID
		}
		width, height := right-left+2*groupPadding, bottom-top+groupTopInset+groupPadding
		doc["nodes"] = append(nodes, map[string]any{"id": groupID, "type": "frame", "title": title, "position": NodePosition{left - groupPadding, top - groupTopInset}, "width": width, "height": height,
			"metadata": map[string]any{"frame": map[string]any{"collapsed": false, "expandedWidth": width, "expandedHeight": height}}})
		return groupID, ids, nil
	}
	x, y := left, top
	right, bottom = left, top
	offsets := map[string]NodePosition{}
	for index, item := range items {
		if mode == "grid" {
			cell := grid.position(index)
			x, y = left+cell.X, top+cell.Y
		}
		offsets[item.id] = NodePosition{x - item.x, y - item.y}
		right, bottom = max(right, x+item.width), max(bottom, y+item.height)
		if mode == "row" {
			x += item.width + gridColumnGap
		}
		if mode == "column" {
			y += item.height + gridRowGap
		}
	}
	origin := nearestVacancy(layoutItem{x: left, y: top, width: right - left, height: bottom - top}, layoutObstacles(nodes, selected), nil)
	updated := []string{}
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		id, _ := node["id"].(string)
		parent, _ := node["parentId"].(string)
		delta, ok := offsets[id]
		if !ok {
			delta, ok = offsets[parent]
		}
		delta.X += origin.x - left
		delta.Y += origin.y - top
		if !ok || delta == (NodePosition{}) {
			continue
		}
		if nodeMetadata(node)["locked"] == true {
			return "", nil, lockedNodeError()
		}
		item, err := readLayoutItem(node)
		if err != nil {
			return "", nil, err
		}
		position := NodePosition{item.x + delta.X, item.y + delta.Y}
		if !validNodeCoordinate(position.X) || !validNodeCoordinate(position.Y) {
			return "", nil, kernel.BadAuthRequest("排版超出画布范围")
		}
		node["position"] = position
		updated = append(updated, id)
	}
	return "", updated, nil
}

func lockedNodeError() error {
	return &kernel.AppError{Status: 412, Code: 412, Reason: "node_locked", Message: "节点已锁定"}
}
