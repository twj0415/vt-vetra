package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"math"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/operations"
)

func TestAssistantStoryboardGroupFromSevenAttachments(t *testing.T) {
	svc, canvasID, revision := newAssistantTurnService(t)
	// The pre-send save includes a plain group created in the editor.
	before, _ := json.Marshal(map[string]any{
		"id": canvasID, "revision": revision, "title": "分镜测试", "connections": []any{},
		"nodes": []any{
			map[string]any{"id": "a", "type": "text", "parentId": "g"},
			map[string]any{"id": "b", "type": "text", "parentId": "g"},
			map[string]any{"id": "g", "type": "frame", "position": map[string]int{"x": 120, "y": 0}, "width": 900,
				"metadata": map[string]any{"frame": map[string]any{"collapsed": false, "expandedWidth": 900, "expandedHeight": 500}}},
		},
	})
	saved, err := svc.UpsertUserCanvasProject("local", before)
	if err != nil {
		t.Fatal(err)
	}
	revision = saved.Revision
	scope := &agentops.AssistantScope{CanvasID: canvasID, AssetIDs: map[string]bool{}}
	var images []map[string]string
	for i := 1; i <= 7; i++ {
		width, height := 8+i, 12
		var buf bytes.Buffer
		if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, width, height))); err != nil {
			t.Fatal(err)
		}
		title := fmt.Sprintf("分镜%d.png", i)
		resource, err := svc.UploadResourceFile("local", title, int64(buf.Len()), "image", width, height, 0, bytes.NewReader(buf.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		assetID := fmt.Sprintf("shot-%d", i)
		url := "/api/resources/" + resource.ID + "/file"
		asset, _ := json.Marshal(map[string]any{"id": assetID, "kind": "image", "title": title, "coverUrl": url, "tags": []string{},
			"data": map[string]any{"storageKey": "resource:" + resource.ID, "dataUrl": url,
				"width": width, "height": height, "bytes": buf.Len(), "mimeType": "image/png"}})
		if _, err := svc.UpsertUserAsset("local", asset); err != nil {
			t.Fatal(err)
		}
		scope.AssetIDs[assetID] = true
		images = append(images, map[string]string{"assetId": assetID, "resourceId": resource.ID})
	}
	registry := operations.NewRegistry(svc, operations.NewStore(svc.repo.DB()))
	operations.RegisterDefaultOps(registry)
	const turn = "0123456789abcdef0123456789abcdef"
	if _, err := svc.BeginAssistantTurn("local", canvasID, turn, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	run := func(id string, expected int64, readOnly bool) (operations.Result, error) {
		params, _ := json.Marshal(map[string]any{"canvasId": canvasID, "expectedRevision": expected, "title": "分镜", "images": images})
		return registry.Execute(operations.Request{UserID: "local", Caller: operations.AssistantCaller(scope, readOnly),
			Op: "canvas.storyboard_group.create", OpID: id, TurnID: turn, Params: params})
	}
	if _, err := run("readonly", revision, true); err == nil {
		t.Fatal("read-only write accepted")
	}
	if _, err := run("future", revision+1, false); err == nil || operations.AsError(err).Reason != "revision_conflict" {
		t.Fatalf("future write: %v", err)
	}
	delete(scope.AssetIDs, "shot-7")
	if _, err := run("group", revision, false); err == nil || operations.AsError(err).Reason != "scope_denied" {
		t.Fatalf("unreferenced last image: %v", err)
	}
	scope.AssetIDs["shot-7"] = true
	lastResource := images[6]["resourceId"]
	images[6]["resourceId"] = images[0]["resourceId"]
	if _, err := run("group", revision, false); err == nil || operations.AsError(err).Reason != "asset_resource_mismatch" {
		t.Fatalf("mismatched last image: %v", err)
	}
	if canvasRevisionOf(t, svc, canvasID) != revision || len(nodeIDs(t, svc, canvasID)) != 3 {
		t.Fatal("invalid image caused a partial write")
	}
	images[6]["resourceId"] = lastResource
	first, err := run("group", revision-1, false)
	if err != nil || first.Revision != revision+1 {
		t.Fatalf("create: %+v %v", first, err)
	}
	replay, err := run("group", revision-1, false)
	if err != nil || !replay.Replayed || replay.Revision != first.Revision {
		t.Fatalf("replay: %+v %v", replay, err)
	}
	if again, err := run("resume-group", revision, false); err != nil || again.Revision != first.Revision {
		t.Fatalf("resume group: %v", err)
	}
	raw, err := svc.UserCanvasProject("local", canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Connections []any
		Nodes       []struct {
			ID, ParentID, Type, Title string
			Width, Height             float64
			Position                  struct{ X, Y float64 }
			Metadata                  map[string]any
		}
	}
	if err := json.Unmarshal(raw, &doc); err != nil || len(doc.Nodes) != 11 {
		t.Fatalf("readback: %v, %d nodes", err, len(doc.Nodes))
	}
	group := doc.Nodes[10]
	if group.Type != "frame" || group.Title != "分镜" || group.Metadata["workflowKind"] != "storyboard" || group.Position.X <= 1020 {
		t.Fatalf("invalid group: %+v", group)
	}
	shots := doc.Nodes[3:10]
	if shots[0].Position.Y-group.Position.Y != 128 {
		t.Fatalf("invalid group header inset: %+v", group)
	}
	for i, shot := range shots {
		if shot.Type != "image" || shot.ParentID != group.ID || shot.Metadata["shotIndex"] != float64(i+1) ||
			shot.Metadata["workflowKind"] != "shot" || shot.Metadata["content"] != "/api/resources/"+images[i]["resourceId"]+"/file" ||
			shot.Metadata["assetId"] != images[i]["assetId"] || shot.Metadata["storageKey"] != "resource:"+images[i]["resourceId"] ||
			math.Abs(shot.Width/shot.Height-float64(9+i)/12) > 1e-6 || shot.Position.X < group.Position.X || shot.Position.Y < group.Position.Y ||
			shot.Position.X+shot.Width > group.Position.X+group.Width || shot.Position.Y+shot.Height > group.Position.Y+group.Height {
			t.Fatalf("invalid shot %d: %+v", i+1, shot)
		}
		if shot.Position.X != shots[i%3].Position.X || shot.Position.Y != shots[i/3*3].Position.Y {
			t.Fatalf("expected 3 + 3 + 1 aligned shots, got shot %d at %+v", i+1, shot.Position)
		}
		if i%3 != 0 && shot.Position.X < shots[i-1].Position.X+shots[i-1].Width+72 {
			t.Fatalf("shot %d leaves no room for the connection handles", i+1)
		}
		if i >= 3 && shot.Position.Y < shots[i-3].Position.Y+shots[i-3].Height+72 {
			t.Fatalf("shot %d leaves no room for the title", i+1)
		}
	}
	if err := svc.FinalizeAssistantTurn(turn); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UndoAssistantTurn("local", canvasID, turn); err != nil {
		t.Fatal(err)
	}
	if ids := nodeIDs(t, svc, canvasID); len(ids) != 3 || ids[2] != "g" {
		t.Fatalf("undo: %v", ids)
	}

	const script = "第一镜 雨夜\r\n第二镜 晴天\n"
	file, err := svc.UploadResourceFile("local", "分镜.txt", int64(len(script)), "file", 0, 0, 0, strings.NewReader(script))
	if err != nil {
		t.Fatal(err)
	}
	text, _ := json.Marshal(map[string]any{"id": "script-source", "kind": "text", "title": "分镜.txt", "coverUrl": "", "tags": []string{}, "data": map[string]any{"storageKey": "resource:" + file.ID, "content": script, "mimeType": "text/plain", "bytes": len(script)}})
	if _, err := svc.UpsertUserAsset("local", text); err != nil {
		t.Fatal(err)
	}
	items := append(images, map[string]string{"assetId": "script-source", "resourceId": file.ID})
	db, err := svc.repo.DB().DB()
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	const importTurn = "1123456789abcdef0123456789abcdef"
	if _, err := svc.BeginAssistantTurn("local", canvasID, importTurn, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	start := canvasRevisionOf(t, svc, canvasID)
	appendNode(t, svc, canvasID, "user-edit")
	base := appendNode(t, svc, canvasID, "user-edit-2")
	params, _ := json.Marshal(map[string]any{"canvasId": canvasID, "expectedRevision": start, "items": items})
	importAll := func(id string, caller operations.Caller) (operations.Result, error) {
		return registry.Execute(operations.Request{UserID: "local", Caller: caller, Op: "canvas.assets.import", OpID: id, TurnID: importTurn, Params: params})
	}
	if _, err := importAll("external", operations.ExternalCaller(false)); err == nil {
		t.Fatal("stale external import accepted")
	}
	caller := operations.AssistantCaller(scope, false)
	if _, err := importAll("import", caller); err == nil || operations.AsError(err).Reason != "scope_denied" || canvasRevisionOf(t, svc, canvasID) != base {
		t.Fatalf("unauthorized document: %v", err)
	}
	scope.AssetIDs["script-source"] = true
	imported, err := importAll("import", caller)
	if err != nil || imported.Revision != base+1 {
		t.Fatalf("mixed import: %v, %v", imported.Revision, err)
	}
	if again, err := importAll("import", caller); err != nil || !again.Replayed {
		t.Fatalf("replay: %v", err)
	}
	if again, err := importAll("continue", caller); err != nil || again.Revision != imported.Revision {
		t.Fatalf("resume: %v", err)
	}
	raw, err = svc.UserCanvasProject("local", canvasID)
	if err != nil {
		t.Fatal(err)
	}
	doc.Nodes = nil
	if err := json.Unmarshal(raw, &doc); err != nil || len(doc.Nodes) != 13 {
		t.Fatalf("mixed import readback: %v %d", err, len(doc.Nodes))
	}
	for i, node := range doc.Nodes[5:12] {
		if node.ParentID != "" || node.Type != "image" || node.Metadata["assetId"] != images[i]["assetId"] {
			t.Fatalf("unexpected image %d: %v", i, node)
		}
	}
	if node := doc.Nodes[12]; node.Type != "markdown" || node.Metadata["content"] != script {
		t.Fatalf("script: %v", node)
	}
	var imageIDs []string
	for _, node := range doc.Nodes[5:12] {
		imageIDs = append(imageIDs, node.ID)
	}
	if len(doc.Connections) != 0 || doc.Nodes[12].Metadata["storyboard"] != nil {
		t.Fatal("import should keep the original document and images independent")
	}
	params, _ = json.Marshal(map[string]any{"canvasId": canvasID, "expectedRevision": start, "items": []any{images[2], images[0], images[2]}})
	reordered, err := importAll("reorder", caller)
	if err != nil || fmt.Sprint(reordered.Result.(map[string]any)["imageNodeIds"]) != fmt.Sprint([]string{imageIDs[2], imageIDs[0], imageIDs[2]}) {
		t.Fatalf("reused image order: %v", err)
	}
	if err := svc.FinalizeAssistantTurn(importTurn); err != nil {
		t.Fatal(err)
	}
	appendNode(t, svc, canvasID, "later-edit")
	if _, err := svc.UndoAssistantTurn("local", canvasID, importTurn); err != nil {
		t.Fatal(err)
	}
	if ids := nodeIDs(t, svc, canvasID); strings.Join(ids, ",") != "a,b,g,user-edit,user-edit-2,later-edit" {
		t.Fatalf("undo removed unrelated edits: %v", ids)
	}
	const partialTurn = "2123456789abcdef0123456789abcdef"
	if _, err := svc.BeginAssistantTurn("local", canvasID, partialTurn, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	importImages := func(key string, refs []map[string]string) map[string]any {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"canvasId": canvasID, "expectedRevision": canvasRevisionOf(t, svc, canvasID), "items": refs})
		result, err := registry.Execute(operations.Request{UserID: "local", Caller: caller, Op: "canvas.assets.import", OpID: key, TurnID: partialTurn, Params: body})
		if err != nil {
			t.Fatal(err)
		}
		return result.Result.(map[string]any)
	}
	partial := importImages("partial", images[1:2])
	mixed := importImages("finish", images)
	ordered := mixed["imageNodeIds"].([]any)
	if len(ordered) != 7 || len(mixed["created"].([]any)) != 6 || ordered[1] != partial["imageNodeIds"].([]any)[0] {
		t.Fatalf("partial import lost original order: %v", ordered)
	}
	if err := svc.FinalizeAssistantTurn(partialTurn); err != nil {
		t.Fatal(err)
	}
}
