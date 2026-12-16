package canvas

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	"infinite-canvas/backend/internal/kernel"
)

func connectFixture(t *testing.T) (*Service, string, int64) {
	t.Helper()
	svc := newCanvasHistoryTestService(t)
	created, err := svc.UpsertUserCanvasProject("owner", json.RawMessage(`{
		"id":"canvas-connect","revision":0,"title":"连线方向",
		"nodes":[
			{"id":"txt","type":"text","title":"文本","metadata":{"content":"正文"}},
			{"id":"draft","type":"text","title":"草稿","metadata":{"content":"下游正文"}},
			{"id":"img","type":"image","title":"图片","metadata":{"prompt":"p","composerContent":"p"}},
			{"id":"aud","type":"audio","title":"音频","metadata":{"prompt":"p","composerContent":"p"}}
		],"connections":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	return svc, "canvas-connect", created.Revision
}

// 参考连线方向必须按「来源可作输入、目标可接收、类型被目标放行」判定。
// 旧实现拿来源描述符去校验目标类型，方向正好相反。
func TestConnectUserCanvasNodesEnforcesReferenceDirection(t *testing.T) {
	svc, canvasID, revision := connectFixture(t)

	// text -> image 合法：图片接受文本输入。
	summary, err := svc.ConnectUserCanvasNodesAtRevision("owner", canvasID, "txt", "img", revision)
	if err != nil {
		t.Fatalf("text -> image 应被接受，实际 %v", err)
	}
	if summary.Revision != revision+1 {
		t.Fatalf("连线后 revision = %d", summary.Revision)
	}

	textEdge, err := svc.ConnectUserCanvasNodesAtRevision("owner", canvasID, "txt", "draft", summary.Revision)
	if err != nil {
		t.Fatalf("text -> text 应被接受，实际 %v", err)
	}
	if textEdge.Revision != summary.Revision+1 {
		t.Fatalf("文本连线后 revision = %d", textEdge.Revision)
	}
	duplicate, err := svc.ConnectUserCanvasNodesAtRevision("owner", canvasID, "txt", "draft", textEdge.Revision)
	if err != nil || duplicate.Revision != textEdge.Revision {
		t.Fatalf("重复文本连线应保持版本 %d，实际 %#v，错误 %v", textEdge.Revision, duplicate, err)
	}

	// 助手的文本节点连线只接受文本来源。
	_, err = svc.ConnectUserCanvasNodesAtRevision("owner", canvasID, "img", "txt", textEdge.Revision)
	var appError *kernel.AppError
	if !errors.As(err, &appError) || appError.Status != http.StatusBadRequest {
		t.Fatalf("image -> text 应被拒绝，实际 %v", err)
	}

	// image -> audio 非法：音频只接受文本输入。
	if _, err = svc.ConnectUserCanvasNodesAtRevision("owner", canvasID, "img", "aud", textEdge.Revision); err == nil {
		t.Fatal("image -> audio 应被拒绝")
	}
}

// 目标类型声明的输入上限必须生效（音频只允许一个输入）。
func TestConnectUserCanvasNodesEnforcesInputCapacity(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	created, err := svc.UpsertUserCanvasProject("owner", json.RawMessage(`{
		"id":"canvas-capacity","revision":0,"title":"输入上限",
		"nodes":[
			{"id":"t1","type":"text","title":"文本1","metadata":{"content":"a"}},
			{"id":"t2","type":"text","title":"文本2","metadata":{"content":"b"}},
			{"id":"aud","type":"audio","title":"音频","metadata":{"prompt":"p","composerContent":"p"}}
		],"connections":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	first, err := svc.ConnectUserCanvasNodesAtRevision("owner", "canvas-capacity", "t1", "aud", created.Revision)
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.ConnectUserCanvasNodesAtRevision("owner", "canvas-capacity", "t2", "aud", first.Revision)
	var appError *kernel.AppError
	if !errors.As(err, &appError) || appError.Status != http.StatusBadRequest {
		t.Fatalf("第二个输入应被输入上限拒绝，实际 %v", err)
	}
}

// 混合比例按实际宽高排布，允许换行。
func TestCreateUserCanvasNodesLayoutDoesNotOverlap(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	created, err := svc.UpsertUserCanvasProject("owner", json.RawMessage(`{"id":"canvas-layout","revision":0,"title":"排布","nodes":[],"connections":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.CreateUserCanvasNodes("owner", "canvas-layout", []NodeDraft{
		{Title: "文本", Type: "text"},
		{Title: "图片", Type: "image", Size: "9:16"},
		{Title: "音频", Type: "audio"},
	}, created.Revision, NodePlacement{}); err != nil {
		t.Fatal(err)
	}
	raw, err := svc.UserCanvasProject("owner", "canvas-layout")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Nodes []CreatedNode `json:"nodes"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Nodes) != 3 {
		t.Fatalf("节点数 = %d", len(doc.Nodes))
	}
	if doc.Nodes[1].Width != 405 || doc.Nodes[1].Height != 720 {
		t.Fatalf("竖图占位尺寸错误: %+v", doc.Nodes[1])
	}
	for i, a := range doc.Nodes {
		for _, b := range doc.Nodes[:i] {
			if a.Position.X < b.Position.X+b.Width && a.Position.Y < b.Position.Y+b.Height {
				t.Fatalf("%s 与 %s 重叠", a.Title, b.Title)
			}
		}
	}
}

func TestPlacementContinuesNearAnchorAtOverviewZoom(t *testing.T) {
	items := []layoutItem{{id: "source", x: -9800, y: -10100, width: 720, height: 405}}
	placement := NodePlacement{View: &CanvasView{Left: -12000, Top: -13000, Right: 12000, Bottom: 2000}}
	for i, id := range []string{"a", "b", "c", "d", "e", "f", "g", "h"} {
		node := &CreatedNode{ID: id, Width: 720, Height: 405}
		box, err := placeNewNodes([]*CreatedNode{node}, items, placement, false)
		if err != nil {
			t.Fatal(err)
		}
		if box.x < -9008 || box.x > -9008+2*792 || box.y < -10100 || box.y > -10100+2*477 {
			t.Fatalf("第 %d 个节点未紧凑续排 %+v", i+1, box)
		}
		for _, other := range items {
			if box.overlaps(other) {
				t.Fatalf("续排碰撞 %+v %+v", box, other)
			}
		}
		box.id = id
		items = append(items, box)
		placement.Anchors = []string{"source"}
		placement.Previous = append(placement.Previous, id)
	}
}

func TestCreateUserCanvasNodesStaysNearActiveView(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	created, err := svc.UpsertUserCanvasProject("owner", json.RawMessage(`{"id":"canvas-existing-layout","revision":0,"title":"已有画布","nodes":[
		{"id":"wide","type":"image","title":"宽节点","position":{"x":600,"y":160},"width":900,"height":220},
		{"id":"left","type":"text","title":"左侧节点","position":{"x":-9810,"y":-10278},"width":320,"height":220,"metadata":{"locked":true}}
	],"connections":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	placement := NodePlacement{View: &CanvasView{Left: -10600, Right: -8800, Top: -10700, Bottom: -9700}}
	first, batch, err := svc.CreateUserCanvasNodes("owner", created.ID, []NodeDraft{{Title: "新图片", Type: "image"}, {Title: "新文本", Type: "text"}}, created.Revision, placement)
	if err != nil {
		t.Fatal(err)
	}
	placement.Previous = []string{batch[0].ID, batch[1].ID}
	if _, _, err := svc.CreateUserCanvasNodes("owner", created.ID, []NodeDraft{{Title: "下一批", Type: "text"}}, first.Revision, placement); err != nil {
		t.Fatal(err)
	}
	doc, err := svc.loadCanvasDoc("owner", created.ID)
	if err != nil {
		t.Fatal(err)
	}
	nodes := canvasDocNodes(doc)
	if len(nodes) != 5 {
		t.Fatalf("node count = %d", len(nodes))
	}
	items := layoutObstacles(nodes, nil)
	for i, item := range items {
		if i < 2 {
			continue
		}
		if item.x < -11500 || item.x > -7800 || item.y < -11700 || item.y > -8600 {
			t.Fatalf("节点远离负坐标工作区: %+v", item)
		}
		if p := nearestVacancy(item, items[:i], nil); p.x != item.x || p.y != item.y {
			t.Fatalf("节点与之前的内容重叠: %+v", item)
		}
	}
}
