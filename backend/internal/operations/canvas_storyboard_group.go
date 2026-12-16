package operations

import (
	"encoding/json"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"infinite-canvas/backend/internal/canvas"
)

func registerCanvasStoryboardGroup(r *Registry) {
	r.Register(Op{
		ID: "canvas.assets.import", Scope: ScopeCanvas, AssistantCanvas: true, ReplaySafe: true,
		Summary: "一次导入 1 到 16 个素材为独立节点，按 items 顺序自动排版，支持图片、视频、音频和原文转 Markdown 的 TXT/MD。默认复用已导入的同一资源，明确要求复制才传 duplicate=true。",
		Params: json.RawMessage(`{
			"type":"object","additionalProperties":false,
			"properties":{
				"canvasId":{"type":"string"},"expectedRevision":{"type":"integer","minimum":1},"duplicate":{"type":"boolean"},
				"items":{"type":"array","minItems":1,"maxItems":16,"items":{
					"type":"object","additionalProperties":false,
					"properties":{"assetId":{"type":"string"},"resourceId":{"type":"string"}},
					"required":["assetId","resourceId"]
				}}
			},"required":["canvasId","expectedRevision","items"]
		}`), Handler: opCanvasAssetsImport,
	})
	r.Register(Op{
		ID: "canvas.storyboard_group.create", Scope: ScopeCanvas, AssistantCanvas: true, ReplaySafe: true,
		Summary: "用 2 到 16 张已上传的图片素材一次创建图片节点和分镜组，按 images 顺序排版并编号。直接传附件的 assetId 和 resourceId，无需预建节点或生成图片。",
		Params: json.RawMessage(`{
			"type":"object","additionalProperties":false,
			"properties":{
				"canvasId":{"type":"string"},"expectedRevision":{"type":"integer","minimum":1},
				"title":{"type":"string","description":"分镜组名称"},"duplicate":{"type":"boolean","description":"明确要求复制同一组时设为 true"},
				"images":{"type":"array","minItems":2,"maxItems":16,"items":{
					"type":"object","additionalProperties":false,
					"properties":{"assetId":{"type":"string"},"resourceId":{"type":"string"}},
					"required":["assetId","resourceId"]
				}}
			},"required":["canvasId","expectedRevision","images"]
		}`),
		Handler: opCanvasStoryboardGroup,
	})
}

type importRef struct {
	AssetID    string `json:"assetId"`
	ResourceID string `json:"resourceId"`
}

func opCanvasAssetsImport(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string      `json:"canvasId"`
		ExpectedRevision int64       `json:"expectedRevision"`
		Items            []importRef `json:"items"`
		Duplicate        bool        `json:"duplicate"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	return importCanvasAssets(ctx, args.CanvasID, args.ExpectedRevision, args.Items, nil, args.Duplicate)
}

func opCanvasStoryboardGroup(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string      `json:"canvasId"`
		ExpectedRevision int64       `json:"expectedRevision"`
		Title            string      `json:"title"`
		Images           []importRef `json:"images"`
		Duplicate        bool        `json:"duplicate"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if len(args.Images) < 2 || len(args.Images) > 16 {
		return nil, InvalidArg("invalid_batch", "请提供 2 到 16 张分镜图片")
	}
	return importCanvasAssets(ctx, args.CanvasID, args.ExpectedRevision, args.Images, &args.Title, args.Duplicate)
}

func matchingStoryboard(doc map[string]any, title string, refs []importRef) (string, []string) {
	groups := map[string][]string{}
	for _, raw := range canvasNodes(doc) {
		node, _ := raw.(map[string]any)
		meta, _ := node["metadata"].(map[string]any)
		id, _ := node["id"].(string)
		if id != "" && node["type"] == "frame" && meta["workflowKind"] == "storyboard" && (title == "" || node["title"] == title) {
			groups[id] = make([]string, len(refs))
		}
	}
	for _, raw := range canvasNodes(doc) {
		node, _ := raw.(map[string]any)
		parent, _ := node["parentId"].(string)
		shots := groups[parent]
		if shots == nil {
			continue
		}
		meta, _ := node["metadata"].(map[string]any)
		index, _ := meta["shotIndex"].(float64)
		shot := int(index)
		if float64(shot) != index || shot < 1 || shot > len(refs) || shots[shot-1] != "" || node["type"] != "image" || meta["workflowKind"] != "shot" ||
			meta["assetId"] != refs[shot-1].AssetID || meta["storageKey"] != "resource:"+refs[shot-1].ResourceID {
			delete(groups, parent)
			continue
		}
		shots[shot-1], _ = node["id"].(string)
	}
	for _, raw := range canvasNodes(doc) {
		node, _ := raw.(map[string]any)
		id, _ := node["id"].(string)
		if shots := groups[id]; shots != nil && !slices.Contains(shots, "") {
			return id, shots
		}
	}
	return "", nil
}

func importCanvasAssets(ctx *Context, canvasID string, expected int64, refs []importRef, groupTitle *string, duplicate bool) (any, error) {
	if strings.TrimSpace(canvasID) == "" || expected < 1 {
		return nil, InvalidArg("invalid_params", "画布和当前版本必填")
	}
	if len(refs) < 1 || len(refs) > 16 {
		return nil, InvalidArg("invalid_batch", "请提供 1 到 16 份素材")
	}
	doc, err := readCanvasWriteDocument(ctx, canvasID)
	if err != nil {
		return nil, err
	}
	// 仅助手的纯追加允许使用事务内最新画布重新排布，外部调用保留严格版本检查。
	base := canvasRevision(doc)
	if !ctx.Caller.assistantSchema() || expected > base {
		if _, err := checkCanvasWriteRevision(expected, doc, nil, nil, nil); err != nil {
			return nil, err
		}
	}
	existing := map[importRef]string{}
	if !duplicate && groupTitle == nil {
		for _, raw := range canvasNodes(doc) {
			node, _ := raw.(map[string]any)
			meta, _ := node["metadata"].(map[string]any)
			asset, _ := meta["assetId"].(string)
			storage, _ := meta["storageKey"].(string)
			if asset != "" && strings.HasPrefix(storage, "resource:") {
				id, _ := node["id"].(string)
				existing[importRef{asset, strings.TrimPrefix(storage, "resource:")}] = id
			}
		}
	}
	items := make([]canvas.ImportedNode, 0, len(refs))
	var reused []string
	ordered := make([]string, len(refs))
	newIndexes := make([]int, 0, len(refs))
	first := map[importRef]int{}
	var imageIndexes []int
	for i, ref := range refs {
		if strings.TrimSpace(ref.AssetID) == "" || strings.TrimSpace(ref.ResourceID) == "" {
			return nil, InvalidArg("invalid_params", "每项都需要素材和资源标识")
		}
		binding, err := resolveCanvasResource(ctx, ref.AssetID, ref.ResourceID)
		if err != nil {
			return nil, err
		}
		if groupTitle != nil && binding.asset.Kind != "image" {
			return nil, InvalidArg("node_kind_mismatch", "分镜组只支持图片素材")
		}
		if binding.asset.Kind == "image" {
			imageIndexes = append(imageIndexes, i)
		}
		if _, seen := first[ref]; seen && !duplicate && groupTitle == nil {
			continue
		}
		first[ref] = i
		item, err := binding.importedNode(ctx)
		if err != nil {
			return nil, err
		}
		if id := existing[ref]; id != "" && findDocNode(doc, id)["type"] == item.Type {
			reused = append(reused, id)
			ordered[i] = id
			continue
		}
		newIndexes = append(newIndexes, i)
		items = append(items, item)
	}
	result := map[string]any{"canvasId": canvasID, "revision": base, "previousRevision": base, "created": []canvas.CreatedNode{}}
	if groupTitle != nil && !duplicate {
		if group, shots := matchingStoryboard(doc, strings.TrimSpace(*groupTitle), refs); group != "" {
			result["reusedNodeIds"] = append(shots, group)
			result["imageNodeIds"] = shots
			return result, nil
		}
	}
	if len(reused) > 0 {
		result["reusedNodeIds"] = reused
	}
	if len(items) > 0 {
		created, err := canvas.AppendImportedNodes(doc, items, groupTitle, ctx.Placement)
		if err != nil {
			return nil, mapDomainError(err)
		}
		result["created"] = created
		for i, index := range newIndexes {
			ordered[index] = created[i].ID
		}
	}
	images := make([]string, 0, len(imageIndexes))
	for _, index := range imageIndexes {
		id := ordered[index]
		if id == "" {
			id = ordered[first[refs[index]]]
		}
		images = append(images, id)
	}
	result["imageNodeIds"] = images
	if len(items) == 0 {
		return result, nil
	}
	return commitBatch(ctx, canvasID, doc, result)
}

func (binding *canvasAssetBinding) importedNode(ctx *Context) (canvas.ImportedNode, error) {
	asset, resource := binding.asset, binding.resource
	item := canvas.ImportedNode{Type: asset.Kind, Title: asset.Title, Width: resource.Width, Height: resource.Height, Metadata: map[string]any{}}
	if asset.Kind != "text" {
		if err := binding.validateMedia(); err != nil {
			return item, err
		}
		binding.apply(item.Metadata)
		return item, nil
	}
	ext := strings.ToLower(filepath.Ext(resource.ObjectKey))
	if resource.Kind != "file" || (ext != ".txt" && ext != ".md" && ext != ".markdown") {
		return item, InvalidArg("unsupported_document", "只支持导入 TXT 或 Markdown 文档")
	}
	opener, ok := ctx.Domain.(MediaSourceOpener)
	if !ok {
		return item, PreconditionFailed("document_unavailable", "文件读取端口不可用", nil)
	}
	body, err := opener.OpenMediaResource(ctx.Context, ctx.UserID, resource.ID)
	if err != nil {
		return item, err
	}
	defer body.Close()
	const limit = 256 << 10
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return item, err
	}
	if len(data) > limit || !utf8.Valid(data) {
		return item, InvalidArg("invalid_document", "需使用 256 KiB 以内的 UTF-8 原文")
	}
	item.Type = "markdown"
	item.Metadata = map[string]any{"content": string(data), "status": "idle", "assetId": asset.ID, "storageKey": "resource:" + resource.ID}
	return item, nil
}
