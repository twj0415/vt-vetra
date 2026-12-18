package canvas

import (
	"math"
	"slices"

	"infinite-canvas/backend/internal/kernel"
)

// CanvasView is the unobstructed editor area in world coordinates at send time.
type CanvasView struct {
	Left   float64 `json:"left"`
	Top    float64 `json:"top"`
	Right  float64 `json:"right"`
	Bottom float64 `json:"bottom"`
}

func (v *CanvasView) Valid() bool {
	return v != nil && v.Right > v.Left && v.Bottom > v.Top && validNodeCoordinate(v.Left) && validNodeCoordinate(v.Top) && validNodeCoordinate(v.Right) && validNodeCoordinate(v.Bottom)
}

type NodePlacement struct {
	View     *CanvasView `json:"view,omitempty"`
	Selected []string    `json:"selected,omitempty"`
	Previous []string    `json:"previous,omitempty"`
	Anchors  []string    `json:"-"`
	Layout   string      `json:"-"`
	center   *NodePosition
}

func layoutObstacles(nodes []any, excluded map[string]bool) []layoutItem {
	byID := make(map[string]map[string]any, len(nodes))
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		if id, _ := node["id"].(string); id != "" {
			byID[id] = node
		}
	}
	items := make([]layoutItem, 0, len(nodes))
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		id, _ := node["id"].(string)
		parent, _ := node["parentId"].(string)
		parentMeta, _ := byID[parent]["metadata"].(map[string]any)
		frame, _ := parentMeta["frame"].(map[string]any)
		meta, _ := node["metadata"].(map[string]any)
		batch, _ := meta["batchRootId"].(string)
		batchMeta, _ := byID[batch]["metadata"].(map[string]any)
		if excluded[id] || excluded[parent] || frame["collapsed"] == true || (byID[batch] != nil && batchMeta["imageBatchExpanded"] != true) {
			continue
		}
		if item, err := readLayoutItem(node); err == nil {
			items = append(items, item)
		}
	}
	return items
}

func (p layoutItem) overlaps(o layoutItem) bool {
	const tolerance = 1e-7 // Widths derived from aspect ratios can be fractional.
	return p.x+p.width+gridColumnGap > o.x+tolerance && o.x+o.width+gridColumnGap > p.x+tolerance &&
		p.y+p.height+gridRowGap > o.y+tolerance && o.y+o.height+gridRowGap > p.y+tolerance
}

// Walk only the obstacles intersecting the candidate, in all four directions.
// A distant node cannot influence the result across a gap that fits the batch.
func nearestVacancy(start layoutItem, obstacles []layoutItem, view *CanvasView) layoutItem {
	best, bestScore := start, math.Inf(1)
	for _, direction := range []string{"down", "right", "up", "left"} {
		p := start
		for pass := 0; pass <= len(obstacles); pass++ {
			before := p
			for _, o := range obstacles {
				if !p.overlaps(o) {
					continue
				}
				switch direction {
				case "down":
					p.y = o.y + o.height + gridRowGap
				case "right":
					p.x = o.x + o.width + gridColumnGap
				case "up":
					p.y = o.y - gridRowGap - p.height
				case "left":
					p.x = o.x - gridColumnGap - p.width
				}
			}
			if p.x == before.x && p.y == before.y {
				break
			}
		}
		score := math.Abs(p.x-start.x) + math.Abs(p.y-start.y)
		if score == 0 {
			return p
		}
		if view.Valid() {
			score += 2 * (max(0, view.Left-p.x) + max(0, p.x+p.width-view.Right) + max(0, view.Top-p.y) + max(0, p.y+p.height-view.Bottom))
		}
		if score < bestScore {
			best, bestScore = p, score
		}
	}
	return best
}

// The same row packing and score are used by the editor for local imports.
func packRows(items []*CreatedNode, columns int) (width, height float64) {
	x, y := 0.0, 0.0
	for i, item := range items {
		if i > 0 && i%columns == 0 {
			x, y = 0, height+gridRowGap
		}
		item.Position = NodePosition{x, y}
		width, height = max(width, x+item.Width), max(height, y+item.Height)
		x += item.Width + gridColumnGap
	}
	return width, height
}

// Fill gaps at the ends of earlier rows before growing the batch. Only the new
// rectangle moves, so a later call cannot shift nodes already being edited.
func continueRows(previous []layoutItem, left, top, right, bottom, width, height, aspect float64) NodePosition {
	best := NodePosition{left, bottom + gridRowGap}
	bestScore := math.Max(max(right-left, width)/aspect, best.Y+height-top)
	for _, item := range previous {
		x, y := item.x+item.width+gridColumnGap, item.y
		score := max((max(right, x+width)-left)/aspect, max(bottom, y+height)-top)
		if score > bestScore || score == bestScore && y >= best.Y {
			continue
		}
		candidate := layoutItem{x: x, y: y, width: width, height: height}
		if !slices.ContainsFunc(previous, candidate.overlaps) {
			best, bestScore = NodePosition{x, y}, score
		}
	}
	return best
}

func (placement NodePlacement) origin(obstacles []layoutItem, width, height, aspect float64) NodePosition {
	if placement.center != nil {
		return NodePosition{placement.center.X - width/2, placement.center.Y - height/2}
	}
	for _, source := range []struct {
		ids    []string
		resume bool
	}{{placement.Anchors, false}, {placement.Previous, true}, {placement.Selected, false}} {
		ids := source.ids
		if len(ids) == 0 {
			continue
		}
		wanted := make(map[string]bool, len(ids))
		for _, id := range ids {
			wanted[id] = true
		}
		for _, item := range obstacles {
			if parent, _ := item.node["parentId"].(string); wanted[item.id] && parent != "" {
				wanted[parent] = true
			}
		}
		left, top, right, bottom := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
		var matches []layoutItem
		for _, item := range obstacles {
			parent, _ := item.node["parentId"].(string)
			if !wanted[item.id] || wanted[parent] {
				continue
			}
			matches = append(matches, item)
			left, top = min(left, item.x), min(top, item.y)
			right, bottom = max(right, item.x+item.width), max(bottom, item.y+item.height)
		}
		if len(matches) > 0 {
			if source.resume {
				return continueRows(matches, left, top, right, bottom, width, height, aspect)
			}
			// Continue the previous batch if it already occupies this anchor's output slot.
			if len(placement.Previous) > 0 && slices.ContainsFunc(obstacles, func(item layoutItem) bool {
				return item.x == right+gridColumnGap && item.y == top && slices.Contains(placement.Previous, item.id)
			}) {
				continue
			}
			return NodePosition{right + gridColumnGap, top}
		}
	}
	if v := placement.View; v.Valid() {
		cx, cy := (v.Left+v.Right)/2, (v.Top+v.Bottom)/2
		var nearest layoutItem
		distance := math.Inf(1)
		for _, item := range obstacles {
			if item.x >= v.Right || item.y >= v.Bottom || item.x+item.width <= v.Left || item.y+item.height <= v.Top {
				continue
			}
			d := math.Hypot(max(item.x-cx, cx-item.x-item.width, 0), max(item.y-cy, cy-item.y-item.height, 0))
			if d < distance {
				nearest, distance = item, d
			}
		}
		// At overview zoom the viewport center can be many screens from any work.
		if !math.IsInf(distance, 1) && distance > max(nearest.width, nearest.height) {
			x := nearest.x + nearest.width + gridColumnGap
			if cx < nearest.x {
				x = nearest.x - width - gridColumnGap
			}
			return NodePosition{x, nearest.y}
		}
		return NodePosition{cx - width/2, cy - height/2}
	}
	if len(obstacles) == 0 {
		return NodePosition{120, 160}
	}
	// Headless writes have no live viewport. Use an actual node near the median,
	// not a synthetic center between distant islands or the document origin.
	xs, ys := make([]float64, 0, len(obstacles)), make([]float64, 0, len(obstacles))
	for _, o := range obstacles {
		xs, ys = append(xs, o.x+o.width/2), append(ys, o.y+o.height/2)
	}
	slices.Sort(xs)
	slices.Sort(ys)
	anchor, distance := obstacles[0], math.Inf(1)
	for _, o := range obstacles {
		d := math.Hypot(o.x+o.width/2-xs[len(xs)/2], o.y+o.height/2-ys[len(ys)/2])
		if d < distance {
			anchor, distance = o, d
		}
	}
	return NodePosition{anchor.x + anchor.width + gridColumnGap, anchor.y}
}

func packNewNodes(items []*CreatedNode, aspect float64, grouped bool) (width, height float64) {
	// 分镜组按固定宫格对齐，避免窗口比例和素材宽高改变每行镜数。
	if grouped {
		grid := newNodeGrid(len(items))
		for _, item := range items {
			grid.include(item.Width, item.Height)
		}
		for index, item := range items {
			item.Position = grid.position(index)
			width = max(width, item.Position.X+item.Width)
			height = max(height, item.Position.Y+item.Height)
		}
		return width, height
	}
	columns, best := 1, math.Inf(1)
	for count := 1; count <= len(items); count++ {
		w, h := packRows(items, count)
		score := max(w/aspect, h)
		if score < best {
			columns, best = count, score
		}
	}
	return packRows(items, columns)
}

// RepackNewMedia handles a ratio chosen immediately after creating a batch.
// Keep the batch near its current center and preserve the creation order.
func (placement NodePlacement) RepackNewMedia(doc map[string]any, targets map[string]bool) error {
	if len(targets) == 0 || len(placement.Previous) != len(targets) {
		return nil
	}
	nodes := canvasDocNodes(doc)
	byID := make(map[string]map[string]any, len(targets))
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		if id := nodeString(node, "id"); targets[id] {
			byID[id] = node
		}
	}
	items := make([]*CreatedNode, 0, len(targets))
	left, top, right, bottom := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, id := range placement.Previous {
		node := byID[id]
		if node == nil {
			return nil
		}
		meta := nodeMetadata(node)
		if nodeString(node, "parentId") != "" || nodeString(meta, "content") != "" || meta["manualSize"] == true || meta["freeResize"] == true || meta["locked"] == true {
			return nil
		}
		item, err := readLayoutItem(node)
		if err != nil {
			return err
		}
		left, top = min(left, item.x), min(top, item.y)
		right, bottom = max(right, item.x+item.width), max(bottom, item.y+item.height)
		items = append(items, &CreatedNode{ID: id, Width: item.width, Height: item.height})
	}
	placement.center = &NodePosition{(left + right) / 2, (top + bottom) / 2}
	if _, err := placeNewNodes(items, layoutObstacles(nodes, targets), placement, false); err != nil {
		return err
	}
	for _, item := range items {
		byID[item.ID]["position"] = item.Position
	}
	return nil
}

func placeNewNodes(items []*CreatedNode, obstacles []layoutItem, placement NodePlacement, grouped bool) (layoutItem, error) {
	aspect := 1.6
	if v := placement.View; v.Valid() {
		aspect = min(3, max(0.5, (v.Right-v.Left)/(v.Bottom-v.Top)))
	}
	var w, h float64
	switch placement.Layout {
	case "column":
		w, h = packRows(items, 1)
	case "row":
		w, h = packRows(items, len(items))
	default:
		w, h = packNewNodes(items, aspect, grouped)
	}
	pad, inset := 0.0, 0.0
	if grouped {
		pad, inset = groupPadding, groupTopInset
		w, h = w+2*pad, h+inset+pad
	}
	origin := placement.origin(obstacles, w, h, aspect)
	box := nearestVacancy(layoutItem{x: origin.X, y: origin.Y, width: w, height: h}, obstacles, placement.View)
	if !validNodeCoordinate(box.x) || !validNodeCoordinate(box.y) || !validNodeCoordinate(box.x+w) || !validNodeCoordinate(box.y+h) {
		return layoutItem{}, kernel.BadAuthRequest("新增区域超出画布坐标范围")
	}
	for _, item := range items {
		item.Position.X += box.x + pad
		item.Position.Y += box.y + inset
	}
	return box, nil
}
