package bootstrap

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/task"
)

func TestExternalCLIAndMCPRealBusinessUpload(t *testing.T) {
	h := newDesktopHarness(t)
	owner, canvas, rev := seedOpsAcceptanceCanvas(t, h)
	reg, token, err := agentops.NewClientRegistry(h.dataDir).Register("external-fixture", "")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(h.rt.Handler())
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	dir := t.TempDir()
	bin := filepath.Join(dir, "vetra")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	build := exec.CommandContext(ctx, "go", "build", "-o", bin, "./cmd/vetra")
	build.Dir = filepath.Join("..", "..")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	env := append(os.Environ(), "VETRA_BASE_URL="+server.URL+"/api", "VETRA_CLIENT_ID="+reg.ID, "VETRA_CLIENT_TOKEN="+token, "VETRA_OWNER_TOKEN=", "VETRA_DESKTOP_TOKEN=")
	run := func(args ...string) []byte {
		command := exec.CommandContext(ctx, bin, args...)
		command.Env = env
		out, err := command.CombinedOutput()
		if err != nil {
			t.Fatal(args, err, string(out))
		}
		return out
	}
	discovery := run("business", "discover")
	if !bytes.Contains(discovery, []byte("business_post_tasks")) || !bytes.Contains(discovery, []byte("business_post_plugins")) {
		t.Fatal("missing business capability discovery")
	}
	move := run("ops", "call", "canvas.node.move", "--operation-id", "cli-generic-move", "--params", acceptanceJSON(t, map[string]any{"canvasId": canvas, "nodeId": "n1", "expectedRevision": rev, "position": map[string]any{"x": 20, "y": 40}}))
	if !bytes.Contains(move, []byte("revision")) {
		t.Fatal("generic op did not execute")
	}
	var imageBytes bytes.Buffer
	_ = png.Encode(&imageBytes, image.NewRGBA(image.Rect(0, 0, 32, 32)))
	pngPath := filepath.Join(dir, "reference.png")
	if err = os.WriteFile(pngPath, imageBytes.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	ffmpeg, err := editing.ResolveFFmpegBinary()
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{"image": pngPath, "audio": filepath.Join(dir, "reference.wav"), "video": filepath.Join(dir, "reference.mp4")}
	fixtures := [][]string{{"-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "pcm_s16le", files["audio"]}, {"-f", "lavfi", "-i", "testsrc2=size=64x64:rate=8:duration=1", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", files["video"]}}
	for _, args := range fixtures {
		out, err := exec.CommandContext(ctx, ffmpeg, append([]string{"-nostdin", "-v", "error", "-y"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatal(err, string(out))
		}
	}
	for _, kind := range []string{"image", "audio", "video"} {
		out := run("business", "upload", "--file", files[kind], "--params", acceptanceJSON(t, map[string]any{"body": map[string]any{"kind": kind}}))
		var response map[string]any
		if json.Unmarshal(out, &response) != nil || response["resource"] == nil {
			t.Fatal("real upload failed", kind, string(out))
		}
		resource := response["resource"].(map[string]any)
		if resource["mimeType"] == "" {
			t.Fatal("not actual media")
		}
	}
	command := exec.Command(bin, "mcp", "serve")
	command.Env = env
	client := mcp.NewClient(&mcp.Implementation{Name: "business-fixture", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.CommandTransport{Command: command}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	tools, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("默认目录：%d 个工具", len(tools.Tools))
	found := map[string]bool{}
	for _, tool := range tools.Tools {
		if strings.HasPrefix(tool.Name, "business_") || found[tool.Name] {
			t.Fatal("duplicate or raw business tool in default catalog", tool.Name)
		}
		found[tool.Name] = true
		if strings.Contains(tool.Name, "agent_clients") || strings.Contains(tool.Name, "assistant_host") {
			t.Fatal("sensitive MCP tool exposed")
		}
	}
	for _, name := range []string{"canvas.get", "canvas.create", "project.create", "project.list", "project.get", "resource.upload", "generation.submit", "task.find_by_operation", "task.list", "task.cancel"} {
		if !found[name] {
			t.Fatal("missing MCP tool", name)
		}
	}
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "resource.upload", Arguments: map[string]any{"filePath": pngPath, "kind": "image", "operationId": "test-mcp-upload"}})
	if err != nil || result.IsError {
		t.Fatalf("official MCP real upload err=%v result=%+v", err, result)
	}
	var upload struct{ Resource model.Resource }
	if len(result.Content) == 0 || json.Unmarshal([]byte(result.Content[0].(*mcp.TextContent).Text), &upload) != nil || upload.Resource.ID == "" {
		t.Fatal("missing uploaded resource")
	}
	call := func(name string, fields map[string]any) *mcp.CallToolResult {
		t.Helper()
		reply, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: fields})
		if err != nil || len(reply.Content) == 0 {
			t.Fatalf("%s: missing response, err=%v", name, err)
		}
		if reply.IsError {
			t.Fatalf("%s: %s", name, reply.Content[0].(*mcp.TextContent).Text)
		}
		return reply
	}
	call("canvas.create", map[string]any{"canvasId": "mcp-blank", "title": "New canvas"})
	call("asset.save", map[string]any{"assetId": "pic", "resourceId": upload.Resource.ID, "title": "Picture", "kind": "image"})
	call("canvas.assets.import", map[string]any{"canvasId": "mcp-blank", "expectedRevision": 1, "operationId": "test-mcp-import",
		"items": []any{map[string]any{"assetId": "pic", "resourceId": upload.Resource.ID}}})
	doc := call("canvas.get", map[string]any{"canvasId": "mcp-blank"})
	var snapshot struct {
		Result struct {
			Canvas struct{ Nodes []struct{ ID string } }
		}
	}
	if json.Unmarshal([]byte(doc.Content[0].(*mcp.TextContent).Text), &snapshot) != nil || len(snapshot.Result.Canvas.Nodes) != 1 {
		t.Fatal("expected one imported node")
	}
	preview := call("media.overview", map[string]any{"canvasId": "mcp-blank", "nodeId": snapshot.Result.Canvas.Nodes[0].ID})
	if len(preview.Content) != 2 {
		t.Fatalf("expected metadata and image, got %d blocks", len(preview.Content))
	}
	metadata := preview.Content[0].(*mcp.TextContent).Text
	imageBlock, ok := preview.Content[1].(*mcp.ImageContent)
	if !ok || imageBlock.MIMEType != "image/png" || !bytes.Equal(imageBlock.Data, imageBytes.Bytes()) || strings.Contains(metadata, `"data":`) || !strings.Contains(metadata, `"version":`) {
		t.Fatal("image bytes, version or metadata mismatch")
	}

	// Seed the original submission so replay exercises real admission without a provider.
	key := "mcp-submit-replay"
	request := task.CreateRequest{ProjectID: canvas, Type: "canvas_image", Prompt: "a cat", Input: map[string]any{"metadata": map[string]any{"clientOperationId": key}}}
	hash, err := task.ClientOperationHash(request)
	if err != nil {
		t.Fatal(err)
	}
	original := model.Task{ID: "test-mcp-original", UserID: owner, ProjectID: canvas, Type: request.Type, Prompt: request.Prompt,
		Status: model.TaskStatusQueued, ClientOperationID: &key, ClientOperationHash: hash}
	if err := h.rt.db.Create(&original).Error; err != nil {
		t.Fatal(err)
	}
	fields := map[string]any{"type": request.Type, "prompt": request.Prompt, "operationId": key, "projectId": canvas}
	for _, reply := range []*mcp.CallToolResult{
		call("generation.submit", fields),
		call("task.find_by_operation", map[string]any{"operationId": key, "projectId": canvas}),
	} {
		var got model.Task
		if json.Unmarshal([]byte(reply.Content[0].(*mcp.TextContent).Text), &got) != nil || got.ID != original.ID {
			t.Fatal("task identity lost on replay or lookup")
		}
	}
	fields["input"] = map[string]any{"metadata": map[string]any{"clientOperationId": "another-key"}}
	conflict, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "generation.submit", Arguments: fields})
	if err != nil || !conflict.IsError || !strings.Contains(conflict.Content[0].(*mcp.TextContent).Text, "operation_id_conflict") {
		t.Fatal("conflicting operation IDs accepted", err)
	}
	reader, readToken, err := agentops.NewClientRegistry(h.dataDir).Register("reader", agentops.ClientReadOnly)
	if err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"default", "all-tools"} {
		t.Run("readonly-"+mode, func(t *testing.T) {
			args := []string{"mcp", "serve"}
			if mode == "all-tools" {
				args = append(args, "--all-tools")
			}
			cmd := exec.CommandContext(ctx, bin, args...)
			cmd.Env = append(env, "VETRA_CLIENT_ID="+reader.ID, "VETRA_CLIENT_TOKEN="+readToken)
			readSession, err := client.Connect(ctx, &mcp.CommandTransport{Command: cmd}, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer readSession.Close()
			listed, err := readSession.ListTools(ctx, nil)
			if err != nil || len(listed.Tools) == 0 {
				t.Fatal("missing read-only catalog", err)
			}
			for _, tool := range listed.Tools {
				if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
					t.Fatal("write tool in read-only catalog", tool.Name)
				}
			}
		})
	}
}
