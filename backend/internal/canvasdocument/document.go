package canvasdocument

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"infinite-canvas/backend/internal/kernel"
	"strings"
)

// NodeBaseline fingerprints the persisted node for conditional writes and selective undo.
func NodeBaseline(node map[string]any) string {
	raw, err := json.Marshal(node)
	if err != nil || node == nil {
		return ""
	}
	sum := sha256.Sum256(append([]byte("canvas.write.baseline\x00"), raw...))
	return hex.EncodeToString(sum[:])
}

// Nodes validates the shared canvas structure before writes or task targeting.
func Nodes(raw []byte) (map[string]map[string]any, error) {
	doc := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &doc); err != nil {
			return nil, err
		}
	}
	if doc == nil {
		return nil, kernel.BadAuthRequest("画布必须是对象")
	}
	list, ok := doc["nodes"].([]any)
	if !ok && doc["nodes"] != nil {
		return nil, kernel.BadAuthRequest("节点列表无效")
	}
	result := map[string]map[string]any{}
	for _, value := range list {
		node, ok := value.(map[string]any)
		if !ok {
			return nil, kernel.BadAuthRequest("节点必须是对象")
		}
		id, _ := node["id"].(string)
		if strings.TrimSpace(id) == "" || result[id] != nil {
			return nil, kernel.BadAuthRequest("节点标识缺失或重复")
		}
		result[id] = node
	}
	return result, nil
}

func Validate(before, after []byte) error {
	old, err := Nodes(before)
	if err != nil {
		return err
	}
	next, err := Nodes(after)
	if err != nil {
		return err
	}
	// 普通打组与未开放的独立背板共用 frame，只有整份文档能证明成员归属。
	groups := map[string]bool{}
	for _, node := range next {
		kind, _ := node["type"].(string)
		if parent, _ := node["parentId"].(string); parent != "" && kind != "" && kind != "frame" {
			groups[parent] = true
		}
	}
	for id, node := range next {
		if old[id] != nil {
			continue
		}
		kind, _ := node["type"].(string)
		meta, _ := node["metadata"].(map[string]any)
		_, hasFrame := meta["frame"].(map[string]any)
		if kind == "frame" && hasFrame && groups[id] && meta["workflowKind"] == nil {
			continue
		}
		// A populated script created through the row builder can be restored and edited.
		if kind == "script" && meta["workflowKind"] == "script" && populatedStoryboard(meta) {
			continue
		}
		if err := ValidateNodeCreation(kind, meta); err != nil {
			return err
		}
	}
	return nil
}

func populatedStoryboard(meta map[string]any) bool {
	board, _ := meta["storyboard"].(map[string]any)
	rows, _ := board["rows"].([]any)
	columns, _ := board["visibleColumns"].([]any)
	_, references := board["referenceNodeIds"].([]any)
	if len(rows) == 0 || len(columns) == 0 || !references {
		return false
	}
	seen := map[string]bool{}
	for i, raw := range rows {
		row, _ := raw.(map[string]any)
		id, _ := row["id"].(string)
		seconds, _ := row["durationSeconds"].(float64)
		if id == "" || seen[id] || row["shotNumber"] != float64(i+1) || seconds < 1 || seconds > 60 {
			return false
		}
		seen[id] = true
	}
	return true
}

func ValidateNodeCreation(kind string, meta map[string]any) error {
	if kind == "script" || kind == "media-conversion" {
		return unavailable("此节点的新建功能仍在开发中")
	}
	if kind == "frame" && meta["folder"] == nil && meta["workflowKind"] != "reference_set" && meta["workflowKind"] != "storyboard" {
		return unavailable("逐帧拉片仍在开发中，请使用打组、文件夹、引用组或分镜组")
	}
	return nil
}

func unavailable(message string) error {
	return &kernel.AppError{Status: 403, Code: 403, Reason: "node_creation_unavailable", Message: message}
}
