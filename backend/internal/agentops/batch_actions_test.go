package agentops_test

import (
	"reflect"
	"testing"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/operations"
)

func TestAssistantFreeformScriptDocument(t *testing.T) {
	h := newHarness(t)
	before := h.canvas(t)
	const turn = "a1234569"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	const source = "00:00 雨夜\n甲：出发！\n转场：淡出\n\n## 镜头 1\n| 画面 | 台词 |"
	node := map[string]any{"title": "剧本", "type": "script", "prompt": source}
	args := map[string]any{"canvasId": h.canvasID, "expectedRevision": before["revision"], "nodes": []any{node}}
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.nodes.create", "legacy", args); err == nil || operations.AsError(err).Reason != "unsupported_node_type" || !reflect.DeepEqual(before, h.canvas(t)) {
		t.Fatalf("unexpected legacy script creation: %v", err)
	}
	node["type"] = "markdown"
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.nodes.create", "doc", args); err != nil {
		t.Fatal(err)
	}
	after := h.canvas(t)
	saved := after["nodes"].([]any)
	if len(saved) != 3 || !reflect.DeepEqual(after["connections"], before["connections"]) || !reflect.DeepEqual(saved[:2], before["nodes"]) {
		t.Fatal("unexpected changes to existing nodes or connections")
	}
	document := saved[2].(map[string]any)
	metadata := document["metadata"].(map[string]any)
	if document["type"] != "markdown" || metadata["content"] != source || metadata["storyboard"] != nil {
		t.Fatal("expected an unmodified Markdown document")
	}
	const edited = "    00:03 雨停\n甲：到了。\n"
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.node.update", "edit", map[string]any{
		"canvasId": h.canvasID, "nodeId": document["id"], "expectedRevision": after["revision"],
		"patch": map[string]any{"content": edited},
	}); err != nil {
		t.Fatal(err)
	}
	updated := h.canvas(t)["nodes"].([]any)[2].(map[string]any)["metadata"].(map[string]any)
	if updated["content"] != edited || updated["prompt"] != edited {
		t.Fatal("expected the edited document in both copies of the source")
	}
}

func TestAssistantBatchActionsProtectConcurrentEdits(t *testing.T) {
	h := newHarness(t)
	legacy := h.canvas(t)
	oldScript := legacy["nodes"].([]any)[1].(map[string]any)
	oldScript["type"] = "script"
	oldScript["metadata"] = map[string]any{"storyboard": map[string]any{"rows": []any{}}}
	if _, err := h.service.UpsertUserCanvasProject(h.userID, mustRaw(t, legacy)); err != nil {
		t.Fatal(err)
	}
	const turn = "a1234567"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	created, err := accessWrite(t, h, turn, "canvas", "canvas.script.rows.append", "append", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": h.canvas(t)["revision"], "nodeId": "n2", "rows": []any{map[string]any{"dialogue": "初稿"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	baselines := created.Result.(map[string]any)["writeBaselines"]
	doc := h.canvas(t)
	nodes := doc["nodes"].([]any)
	nodes[0].(map[string]any)["metadata"].(map[string]any)["composerContent"] = "用户填写"
	script := nodes[1].(map[string]any)
	row := script["metadata"].(map[string]any)["storyboard"].(map[string]any)["rows"].([]any)[0].(map[string]any)
	row["dialogue"] = "用户修改台词"
	if _, err := h.service.UpsertUserCanvasProject(h.userID, mustRaw(t, doc)); err != nil {
		t.Fatal(err)
	}
	before := h.canvas(t)
	for op, args := range map[string]map[string]any{
		"canvas.node.update":       {"nodeId": "n1", "patch": map[string]any{"content": "旧要求"}},
		"canvas.nodes.update":      {"updates": []any{map[string]any{"nodeId": "n2", "title": "新名称"}, map[string]any{"nodeId": "n1", "content": "旧要求"}}},
		"canvas.node.delete":       {"nodeId": "n1"},
		"canvas.script.row.remove": {"nodeId": script["id"], "rowIds": []any{row["id"]}},
	} {
		args["canvasId"], args["expectedRevision"], args["writeBaselines"] = h.canvasID, created.Revision, baselines
		if _, err := accessWrite(t, h, turn, "canvas", op, "stale-"+op, args); err == nil || operations.AsError(err).Reason != "revision_conflict" {
			t.Fatalf("%s: %v", op, err)
		}
	}
	if err := h.service.FinalizeAssistantTurn(turn); err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.UndoAssistantTurn(h.userID, h.canvasID, turn); err == nil || !reflect.DeepEqual(h.canvas(t), before) {
		t.Fatalf("undo removed user changes: %v", err)
	}
}

func TestAssistantBatchActionsUndoPreservesLaterReference(t *testing.T) {
	h := newHarness(t)
	const turn = "a1234568"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	card, err := accessWrite(t, h, turn, "canvas", "canvas.character.save", "card", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": h.revision, "name": "角色",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.service.FinalizeAssistantTurn(turn); err != nil {
		t.Fatal(err)
	}
	cardID := card.Result.(map[string]any)["createdNodeIds"].([]any)[0]
	if _, err := h.run(t, "canvas.edge.create", "later-edge", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": card.Revision, "fromNodeId": cardID, "toNodeId": "n1",
	}, false); err != nil {
		t.Fatal(err)
	}
	before := h.canvas(t)
	if _, err := h.service.UndoAssistantTurn(h.userID, h.canvasID, turn); err == nil || !reflect.DeepEqual(h.canvas(t), before) {
		t.Fatalf("undo removed user connection: %v", err)
	}
}

func TestAssistantBatchActionsUpdateIndividualDrafts(t *testing.T) {
	h := newHarness(t)
	doc := h.canvas(t)
	for _, raw := range doc["nodes"].([]any) {
		raw.(map[string]any)["type"] = "video"
	}
	if _, err := h.service.UpsertUserCanvasProject(h.userID, mustRaw(t, doc)); err != nil {
		t.Fatal(err)
	}
	before := h.canvas(t)
	const turn = "a1234571"
	revision, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{})
	if err != nil {
		t.Fatal(err)
	}
	second := map[string]any{"nodeId": "missing", "content": "远景", "seconds": "14"}
	args := map[string]any{"canvasId": h.canvasID, "expectedRevision": revision, "updates": []any{
		map[string]any{"nodeId": "n1", "title": "镜头一", "content": "近景", "seconds": "8"}, second,
	}}
	if _, err := accessWrite(t, h, turn, "canvas", "canvas.nodes.update", "invalid", args); err == nil || !reflect.DeepEqual(h.canvas(t), before) {
		t.Fatalf("invalid last target partially committed: %v", err)
	}
	second["nodeId"] = "n2"
	for attempt := 0; attempt < 2; attempt++ {
		result, err := accessWrite(t, h, turn, "canvas", "canvas.nodes.update", "drafts", args)
		if err != nil || result.Revision != revision+1 || result.Replayed != (attempt == 1) {
			t.Fatalf("batch attempt %d: %v, revision %d", attempt, err, result.Revision)
		}
	}
	nodes := h.canvas(t)["nodes"].([]any)
	for i, raw := range nodes {
		meta := raw.(map[string]any)["metadata"].(map[string]any)
		if meta["composerContent"] != []string{"近景", "远景"}[i] || meta["seconds"] != []string{"8", "14"}[i] || meta["prompt"] != []string{"原始1", "原始2"}[i] {
			t.Fatalf("incorrect draft %d: %v", i, meta)
		}
	}
	saved := h.canvas(t)
	for op, input := range map[string]map[string]any{
		"canvas.nodes.update":    {"updates": []any{map[string]any{"nodeId": "n1", "seconds": "12"}}},
		"canvas.nodes.configure": {"nodeIds": []string{"n1", "n2"}, "kind": "video", "patch": map[string]any{"seconds": "12"}},
	} {
		input["canvasId"], input["expectedRevision"] = h.canvasID, saved["revision"]
		input["writeBaselines"] = map[string]string{"node.patch:n1:seconds": "outdated"}
		if _, err := accessWrite(t, h, turn, "canvas", op, "conflict-"+op, input); err == nil || operations.AsError(err).Reason != "revision_conflict" || !reflect.DeepEqual(h.canvas(t), saved) {
			t.Fatalf("%s accepted a stale field at the current revision: %v", op, err)
		}
	}
	if err := h.service.FinalizeAssistantTurn(turn); err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.UndoAssistantTurn(h.userID, h.canvasID, turn); err != nil || !reflect.DeepEqual(before["nodes"], h.canvas(t)["nodes"]) {
		t.Fatalf("cannot undo batch: %v", err)
	}
}

func TestAssistantBatchActionsAndUndo(t *testing.T) {
	h := newHarness(t)
	before := h.canvas(t)
	const turn = "123abc45"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turn, app.AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	run := func(op, id string, p map[string]any) map[string]any {
		t.Helper()
		p["canvasId"] = h.canvasID
		p["expectedRevision"] = h.canvas(t)["revision"]
		first, err := accessWrite(t, h, turn, "canvas", op, id, p)
		if err != nil {
			t.Fatalf("%s: %v", op, err)
		}
		again, err := accessWrite(t, h, turn, "canvas", op, id, p)
		if err != nil || !again.Replayed || first.Revision != again.Revision {
			t.Fatalf("%s replay: %v", op, err)
		}
		return first.Result.(map[string]any)
	}
	created := run("canvas.nodes.create", "table", map[string]any{"nodes": []any{map[string]any{"type": "batch-table", "title": "原镜头1"}}})
	table := created["created"].([]any)[0].(map[string]any)
	if table["title"] != "原镜头1 (2)" {
		t.Fatalf("unexpected title %v", table["title"])
	}
	run("canvas.batch.rows.append", "row", map[string]any{"nodeId": table["id"], "rows": []any{map[string]any{"inputNodeIds": []string{}, "prompt": "夕阳"}}})
	card := run("canvas.character.save", "card", map[string]any{"name": "小雨", "appearance": "蓝衣"})
	cardID := card["createdNodeIds"].([]any)[0]
	run("canvas.character.save", "edit-card", map[string]any{"nodeId": cardID, "personality": "开朗"})
	result := run("canvas.edges.create", "edges", map[string]any{"edges": []any{map[string]any{"fromNodeId": cardID, "toNodeId": "n1"}, map[string]any{"fromNodeId": "n1", "toNodeId": "n2"}}})
	if len(result["createdEdgeIds"].([]any)) != 1 {
		t.Fatal("duplicate edge")
	}
	ids := []string{"n1", "n2"}
	beforePatch := h.canvas(t)
	_, err := accessWrite(t, h, turn, "canvas", "canvas.nodes.configure", "invalid-config", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": beforePatch["revision"], "kind": "image", "nodeIds": []any{"n1", table["id"]}, "patch": map[string]any{"count": 2},
	})
	if err == nil || !reflect.DeepEqual(h.canvas(t), beforePatch) {
		t.Fatalf("invalid target partially configured: %v", err)
	}
	run("canvas.nodes.configure", "configure", map[string]any{"nodeIds": ids, "kind": "image", "patch": map[string]any{"count": 2}})
	for _, raw := range h.canvas(t)["nodes"].([]any)[:2] {
		if raw.(map[string]any)["metadata"].(map[string]any)["count"] != float64(2) {
			t.Fatal("missing draft count")
		}
	}
	run("canvas.nodes.arrange", "arrange", map[string]any{"mode": "row", "nodeIds": ids})
	arranged := h.canvas(t)["nodes"].([]any)
	for _, raw := range arranged[:2] {
		node := raw.(map[string]any)
		position := node["position"].(map[string]any)
		x, y := position["x"].(float64), position["y"].(float64)
		for _, other := range arranged[2:] {
			obstacle := other.(map[string]any)
			p := obstacle["position"].(map[string]any)
			left, top := p["x"].(float64), p["y"].(float64)
			if x < left+obstacle["width"].(float64) && x+node["width"].(float64) > left &&
				y < top+obstacle["height"].(float64) && y+node["height"].(float64) > top {
				t.Fatal("arrangement overlaps other nodes")
			}
		}
	}
	group := run("canvas.nodes.arrange", "group", map[string]any{"mode": "group", "nodeIds": ids})
	groupID := group["createdNodeIds"].([]any)[0]
	run("canvas.node.move", "move", map[string]any{"nodeId": groupID, "position": map[string]any{"x": 100, "y": 200}})
	nodes := h.canvas(t)["nodes"].([]any)
	member := nodes[0].(map[string]any)
	if member["parentId"] != groupID || member["position"].(map[string]any)["x"] != float64(124) {
		t.Fatalf("member: %v", member)
	}
	if nodes[3].(map[string]any)["metadata"].(map[string]any)["content"] != "【角色卡：小雨】\n蓝衣\n开朗" {
		t.Fatal("lost character fields")
	}
	run("canvas.node.delete", "ungroup", map[string]any{"nodeId": groupID})
	if h.canvas(t)["nodes"].([]any)[0].(map[string]any)["parentId"] != nil {
		t.Fatal("dangling parent")
	}
	if err := h.service.FinalizeAssistantTurn(turn); err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.UndoAssistantTurn(h.userID, h.canvasID, turn); err != nil {
		t.Fatal(err)
	}
	after := h.canvas(t)
	if !reflect.DeepEqual(before["nodes"], after["nodes"]) || !reflect.DeepEqual(before["connections"], after["connections"]) {
		t.Fatal("batch undo incomplete")
	}
}
