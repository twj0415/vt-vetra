package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestDurableActualHostRestartsAgainstRealGoTurnAndUndo(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const turnID = "112233aabbccdd44"
	env.beginTurn(t, turnID, assistantTurnInput(nil, nil))
	runCanvasHostProbe(t, env, turnID, "restart", nil, 3, 2)
}

func TestDurableActualHostCreatesElevenLinkedDraftsAndUndoesBatch(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const turnID = "112233aabbccdd66"
	env.beginTurn(t, turnID, assistantTurnInput(nil, nil))
	runCanvasHostProbe(t, env, turnID, "linked-drafts", nil, 12, 11)
}

func TestDurableActualHostImportsSixImagesInOneWrite(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const turnID = "112233aabbccdd55"
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	var attachments []map[string]string
	var references []assistantReference
	for i := 1; i <= 6; i++ {
		var data bytes.Buffer
		if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 16+i, 12))); err != nil {
			t.Fatal(err)
		}
		name := fmt.Sprintf("image-%d.png", i)
		resource, err := env.service.UploadResourceFile(owner.ID, name, int64(data.Len()), "image", 16+i, 12, 0, bytes.NewReader(data.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		assetID := fmt.Sprintf("asset-%d", i)
		url := "/api/resources/" + resource.ID + "/file"
		asset, _ := json.Marshal(map[string]any{"id": assetID, "kind": "image", "title": name, "coverUrl": url, "tags": []string{},
			"data": map[string]any{"storageKey": "resource:" + resource.ID, "dataUrl": url, "width": 16 + i, "height": 12, "bytes": data.Len(), "mimeType": "image/png"}})
		if _, err := env.service.UpsertUserAsset(owner.ID, asset); err != nil {
			t.Fatal(err)
		}
		references = append(references, assistantReference{Kind: "asset", ID: assetID})
		attachments = append(attachments, map[string]string{"assetId": assetID, "resourceId": resource.ID, "kind": "image", "name": name})
	}
	env.beginTurn(t, turnID, assistantTurnInput(nil, references))
	runCanvasHostProbe(t, env, turnID, "import", attachments, 7, 0)
}

func runCanvasHostProbe(t *testing.T, env *assistantTestEnv, turnID, scenario string, attachments []map[string]string, nodeCount, edgeCount int) {
	t.Helper()
	backend := httptest.NewServer(env.router)
	defer backend.Close()
	root, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	config, err := json.Marshal(map[string]any{"root": root, "directory": directory, "backend": backend.URL + "/api", "canvasId": env.canvasID, "turnId": turnID, "hostToken": assistantTestHostToken, "attachments": attachments, "scenario": scenario})
	if err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(directory, "config.json")
	if err := os.WriteFile(configPath, config, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", filepath.Join(root, "agent-host/test-support/durable-go-host-probe.mjs"), configPath)
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("real Durable host/Go probe failed: %v\n%s", err, output)
	} else if len(output) > 0 {
		t.Logf("%s", output)
	}
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Nodes []struct {
			Position struct{ X, Y float64 }
			Metadata struct{ ComposerContent string }
		} `json:"nodes"`
		Connections []any `json:"connections"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Nodes) != nodeCount || len(doc.Connections) != edgeCount {
		t.Fatalf("duplicate/missing effects: %s", raw)
	}
	if scenario == "linked-drafts" {
		for index, node := range doc.Nodes[1:] {
			if node.Metadata.ComposerContent != fmt.Sprintf("scene-%d", index) || node.Position.X != doc.Nodes[1].Position.X ||
				index > 0 && node.Position.Y <= doc.Nodes[index].Position.Y {
				t.Fatalf("missing draft or wrong layout for %d: %+v", index, node)
			}
		}
	}
	if _, err := env.service.UndoAssistantTurn(owner.ID, env.canvasID, turnID); err != nil {
		t.Fatal(err)
	}
	raw, err = env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Nodes) != 1 || len(doc.Connections) != 0 {
		t.Fatalf("undo did not restore original: %s", raw)
	}
}
