package operations_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"infinite-canvas/backend/internal/operations"
)

func TestBatchCopyAndEditElevenDrafts(t *testing.T) {
	h := newHarness(t)
	nodes := make([]map[string]any, 11)
	for i := range nodes {
		nodes[i] = map[string]any{"type": "video", "title": fmt.Sprintf("原稿%02d", i), "prompt": fmt.Sprintf("原稿 %d\n[Shot 1] 固定机位。", i)}
	}
	create := func(id string, params map[string]any) []string {
		t.Helper()
		params["canvasId"] = h.canvasID
		params["expectedRevision"] = h.revisionNow(t)
		result, err := h.execute(t, h.assistant(), "canvas.nodes.create", id, params)
		if err != nil {
			t.Fatal(err)
		}
		var receipt struct {
			Created        []struct{ ID string }
			CreatedEdgeIDs []string
		}
		raw, _ := json.Marshal(result.Result)
		if json.Unmarshal(raw, &receipt) != nil || len(receipt.Created) != 11 || id == "copies" && len(receipt.CreatedEdgeIDs) != 11 {
			t.Fatalf("unexpected %s receipt", id)
		}
		ids := make([]string, 11)
		for i, node := range receipt.Created {
			ids[i] = node.ID
		}
		return ids
	}
	originals := create("originals", map[string]any{"nodes": nodes})
	for i, source := range originals {
		nodes[i] = map[string]any{"type": "video", "title": fmt.Sprintf("副本%02d", i), "sourceNodeId": source, "referenceNodeIds": []string{"n1"}}
	}
	copies := create("copies", map[string]any{"nodes": nodes, "layout": "column", "edit": map[string]string{"mode": "append", "text": "待改"}})
	updates := make([]map[string]any, 11)
	for i, source := range originals {
		updates[i] = map[string]any{"nodeId": copies[i], "sourceNodeId": source}
	}
	base := h.revisionNow(t)
	params := map[string]any{"canvasId": h.canvasID, "expectedRevision": base, "updates": updates,
		"edit": map[string]string{"mode": "before", "match": "\n[Shot 1]", "text": "，彩旗轻摆。"}}
	updates[10]["edit"] = map[string]string{"mode": "after", "match": "缺失", "text": "错误"}
	_, err := h.execute(t, h.assistant(), "canvas.nodes.update", "missing", params)
	if opErr(t, err).Reason != "text_match_missing" || h.revisionNow(t) != base {
		t.Fatal("missing anchor must abort the whole batch")
	}
	delete(updates[10], "edit")
	for _, replay := range []bool{false, true} {
		result, err := h.execute(t, h.assistant(), "canvas.nodes.update", "paired", params)
		if err != nil || result.Replayed != replay || h.revisionNow(t) != base+1 {
			t.Fatalf("unexpected batch result: %v", err)
		}
	}
	raw, err := h.service.UserCanvasProject(h.userID, h.canvasID)
	var doc struct {
		Nodes []struct {
			ID       string
			Position struct{ X, Y float64 }
			Metadata struct{ ComposerContent, Prompt string }
		}
		Connections []any
	}
	if err != nil || json.Unmarshal(raw, &doc) != nil || len(doc.Connections) != 11 || len(doc.Nodes) != 24 {
		t.Fatalf("invalid document: %v", err)
	}
	for i := range originals {
		original, copy := doc.Nodes[2+i], doc.Nodes[13+i]
		if original.Metadata.ComposerContent != fmt.Sprintf("原稿 %d\n[Shot 1] 固定机位。", i) ||
			copy.Metadata.ComposerContent != fmt.Sprintf("原稿 %d，彩旗轻摆。\n[Shot 1] 固定机位。", i) ||
			copy.Metadata.Prompt != original.Metadata.ComposerContent+"待改" || copy.Position.X != doc.Nodes[13].Position.X ||
			i > 0 && copy.Position.Y <= doc.Nodes[12+i].Position.Y {
			t.Fatalf("unexpected content or layout at %d: %+v", i, copy)
		}
	}
	nodes[10]["referenceNodeIds"] = []string{"missing"}
	_, err = h.execute(t, h.assistant(), "canvas.nodes.create", "invalid-reference", map[string]any{"canvasId": h.canvasID, "expectedRevision": base + 1, "nodes": nodes})
	if err == nil || h.revisionNow(t) != base+1 {
		t.Fatal("failed reference must roll back all nodes and connections")
	}
}

func TestCopyProtectsFallbackSourceAndDestination(t *testing.T) {
	h := newHarness(t)
	read, err := h.execute(t, h.assistant(), "canvas.get", "", map[string]any{"canvasId": h.canvasID})
	if err != nil {
		t.Fatal(err)
	}
	var snapshot struct{ WriteBaselines map[string]string }
	encoded, _ := json.Marshal(read.Result)
	if json.Unmarshal(encoded, &snapshot) != nil || snapshot.WriteBaselines["node.patch:n1:content"] == "" {
		t.Fatal("missing source proof")
	}
	params := map[string]any{"canvasId": h.canvasID, "expectedRevision": h.revision, "writeBaselines": snapshot.WriteBaselines,
		"updates": []any{map[string]string{"nodeId": "n2", "sourceNodeId": "n1"}}}
	manualEdit := func(field, value string) {
		t.Helper()
		_, err := h.execute(t, operations.ManualCaller(false), "canvas.node.update", "manual-"+field, map[string]any{
			"canvasId": h.canvasID, "nodeId": "n1", "expectedRevision": h.revisionNow(t), "patch": map[string]string{field: value},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	manualEdit("title", "重命名")
	if _, err := h.execute(t, h.assistant(), "canvas.nodes.update", "renamed", params); err != nil {
		t.Fatal(err)
	}
	read, err = h.execute(t, h.assistant(), "canvas.get", "", map[string]any{"canvasId": h.canvasID})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(read.Result)
	if err := json.Unmarshal(encoded, &snapshot); err != nil {
		t.Fatal(err)
	}
	params["expectedRevision"] = h.revisionNow(t)
	params["writeBaselines"] = snapshot.WriteBaselines
	manualEdit("prompt", "新原稿")
	_, err = h.execute(t, h.assistant(), "canvas.nodes.update", "changed", params)
	if opErr(t, err).Reason != "revision_conflict" {
		t.Fatal("fallback source changed")
	}
	_, err = h.execute(t, h.assistant(), "canvas.nodes.create", "changed-copy", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": params["expectedRevision"], "writeBaselines": snapshot.WriteBaselines,
		"nodes": []any{map[string]string{"title": "副本", "type": "video", "sourceNodeId": "n1"}},
	})
	if opErr(t, err).Reason != "revision_conflict" {
		t.Fatal("copy-on-create must reject a changed source")
	}
}

func TestLocalDraftEditsPreserveClearedSourcesAndRequireUniqueInsertion(t *testing.T) {
	h := newHarness(t)
	write := func(id string, update map[string]any) error {
		t.Helper()
		_, err := h.execute(t, h.assistant(), "canvas.nodes.update", id, map[string]any{
			"canvasId": h.canvasID, "expectedRevision": h.revisionNow(t), "updates": []any{update},
		})
		return err
	}
	if err := write("clear", map[string]any{"nodeId": "n1", "content": ""}); err != nil {
		t.Fatal(err)
	}
	appendText := map[string]string{"mode": "append", "text": "哈哈哈"}
	base := h.revisionNow(t)
	err := write("empty-copy", map[string]any{"nodeId": "n2", "sourceNodeId": "n1", "edit": appendText})
	if opErr(t, err).Reason != "empty_text_source" || h.revisionNow(t) != base {
		t.Fatal("an empty source must not overwrite a target, even with an edit")
	}
	if err := write("append", map[string]any{"nodeId": "n1", "edit": appendText}); err != nil {
		t.Fatal(err)
	}
	err = write("overlap", map[string]any{"nodeId": "n1", "edit": map[string]string{"mode": "before", "text": "啊", "match": "哈哈"}})
	if opErr(t, err).Reason != "text_match_ambiguous" || h.revisionNow(t) != base+1 {
		t.Fatal("overlapping anchors are ambiguous")
	}
}
