package operations

import (
	"crypto/rand"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"infinite-canvas/backend/internal/canvas"
)

func registerCanvasBatchActions(r *Registry) {
	const common = `"canvasId":{"type":"string"},"expectedRevision":{"type":"integer","minimum":1}`
	const ids = `{"type":"array","items":{"type":"string"},"minItems":2,"maxItems":200,"uniqueItems":true}`
	const resource = `{"type":"object","additionalProperties":false,"properties":{"assetId":{"type":"string"},"resourceId":{"type":"string"}},"required":["assetId","resourceId"]}`
	for _, action := range []struct {
		id, summary, fields, required string
		handler                       Handler
	}{
		{"canvas.nodes.arrange", "按 nodeIds 顺序横排、竖排、宫格排版，或原地编组独立节点。选择组时整组移动。",
			`"nodeIds":` + ids + `,"mode":{"type":"string","enum":["row","column","grid","group"]},"title":{"type":"string"}`, `,"nodeIds","mode"`, opArrangeNodes},
		{"canvas.nodes.update", "批量修改标题、正文、提示词、视频时长。局部修改用 edit，按原稿复制用 sourceNodeId，均省略 content。整批提交。",
			`"edit":` + textEditSchema + `,"updates":{"type":"array","minItems":1,"maxItems":32,"items":{"type":"object","additionalProperties":false,"properties":{"nodeId":{"type":"string"},"sourceNodeId":{"type":"string","minLength":1},"title":{"type":"string"},"content":{"type":"string"},"seconds":{"type":"string"},"edit":` + textEditSchema + `},"required":["nodeId"]}}`, `,"updates"`, opUpdateNodes},
		{"canvas.edges.create", "一次连接最多 64 对节点，跳过已有连线，任一连接无效则整批取消。",
			`"edges":{"type":"array","minItems":1,"maxItems":64,"items":{"type":"object","additionalProperties":false,"properties":{"fromNodeId":{"type":"string"},"toNodeId":{"type":"string"}},"required":["fromNodeId","toNodeId"]}}`, `,"edges"`, opCreateEdges},
		{"canvas.character.save", "新建画布角色卡时提供 name，编辑已有画布角色卡时提供 nodeId 和要改的字段。可选参考图 image。",
			`"nodeId":{"type":"string"},"name":{"type":"string","maxLength":100},"appearance":{"type":"string"},"personality":{"type":"string"},"image":` + resource + `,"removeImage":{"type":"boolean"}`, "", opSaveCharacter},
		{"canvas.batch.rows.append", "向已有批量创作表追加 1 至 32 行，inputNodeIds 按参考图列填写真实图片节点 ID。仅编辑表格。",
			`"nodeId":{"type":"string"},"rows":{"type":"array","minItems":1,"maxItems":32,"items":{"type":"object","additionalProperties":false,"properties":{"inputNodeIds":{"type":"array","maxItems":6,"items":{"type":"string"}},"prompt":{"type":"string"}},"required":["inputNodeIds","prompt"]}}`, `,"nodeId","rows"`, opBatchRowsAppend},
	} {
		schema := `{"type":"object","additionalProperties":false,"properties":{` + common + `,"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}},` + action.fields + `},"required":["canvasId","expectedRevision"` + action.required + `]}`
		r.Register(Op{ID: action.id, Summary: action.summary, Scope: ScopeCanvas, AssistantCanvas: true, ReplaySafe: true, Params: json.RawMessage(schema), Handler: action.handler})
	}
}

type batchTarget struct {
	CanvasID         string            `json:"canvasId"`
	ExpectedRevision int64             `json:"expectedRevision"`
	WriteBaselines   map[string]string `json:"writeBaselines"`
}

func (target batchTarget) read(ctx *Context, keys []string) (map[string]any, error) {
	if strings.TrimSpace(target.CanvasID) == "" || target.ExpectedRevision < 1 {
		return nil, InvalidArg("invalid_params", "画布和版本必填")
	}
	doc, err := readCanvasWriteDocument(ctx, target.CanvasID)
	if err != nil {
		return nil, err
	}
	if !ctx.Caller.assistantSchema() {
		target.WriteBaselines = nil
	}
	if len(keys) == 0 && ctx.Caller.assistantSchema() && target.ExpectedRevision <= canvasRevision(doc) && len(target.WriteBaselines) > 0 {
		return doc, nil
	}
	_, err = checkCanvasWriteRevision(target.ExpectedRevision, doc, target.WriteBaselines, keys, nil)
	return doc, err
}

// Only hash the targeted nodes. Even at the expected revision a previous
// assistant write may have advanced past an intervening edit to these fields.
func (target batchTarget) readNodePatches(ctx *Context, patches map[string]map[string]any) (map[string]any, error) {
	doc, err := target.read(ctx, nil)
	if err != nil || !ctx.Caller.assistantSchema() {
		return doc, err
	}
	if target.ExpectedRevision == canvasRevision(doc) && len(target.WriteBaselines) == 0 {
		return doc, nil
	}
	current := make(map[string]string)
	var keys []string
	for id, patch := range patches {
		fields := canvasNodeFieldBaselines(findDocNode(doc, id))
		for field := range patch {
			key := "node.patch:" + id + ":" + field
			keys = append(keys, key)
			current[key] = fields[field]
		}
	}
	return doc, verifyCanvasWriteBaselines(target.WriteBaselines, current, keys, nil)
}

// A single canvas commit and receipt cover all objects changed by the action.
func commitBatch(ctx *Context, id string, doc map[string]any, result map[string]any) (any, error) {
	base := canvasRevision(doc)
	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, after, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, id, base, encoded)
	if err != nil {
		return nil, mapDomainError(err)
	}
	revision := summary.Revision
	result["canvasId"], result["previousRevision"], result["revision"] = id, base, revision
	if ctx.Caller.assistantSchema() && revision > base {
		var saved map[string]any
		if err := json.Unmarshal(after, &saved); err != nil {
			return nil, AsError(err)
		}
		result["writeBaselines"] = canvasWriteBaselines(saved)
	}
	return result, nil
}

func opUpdateNodes(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		batchTarget
		Edit    *canvasTextEdit `json:"edit"`
		Updates []struct {
			NodeID       string          `json:"nodeId"`
			SourceNodeID *string         `json:"sourceNodeId"`
			Edit         *canvasTextEdit `json:"edit"`
			Title        *string         `json:"title"`
			Content      *string         `json:"content"`
			Seconds      *string         `json:"seconds"`
		} `json:"updates"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if len(args.Updates) < 1 || len(args.Updates) > 32 {
		return nil, InvalidArg("invalid_batch", "请提供 1 到 32 个节点的修改")
	}
	patches := make(map[string]map[string]any, len(args.Updates))
	var ids []string
	for _, update := range args.Updates {
		id := update.NodeID
		if strings.TrimSpace(id) == "" || patches[id] != nil {
			return nil, InvalidArg("invalid_batch", "节点标识为空或重复")
		}
		patch := map[string]any{}
		if update.Title != nil {
			patch["title"] = *update.Title
		}
		if update.Content != nil {
			patch["content"] = *update.Content
		}
		if update.SourceNodeID != nil || update.Edit != nil || args.Edit != nil {
			if update.Content != nil || update.SourceNodeID != nil && strings.TrimSpace(*update.SourceNodeID) == "" {
				return nil, InvalidArg("invalid_text_edit", "复制或局部修改时请提供有效来源并省略 content")
			}
			patch["content"] = nil
		}
		if update.Seconds != nil {
			if err := validateDraftValue("seconds", *update.Seconds); err != nil {
				return nil, err
			}
			patch["seconds"] = *update.Seconds
		}
		if len(patch) == 0 {
			return nil, InvalidArg("empty_patch", "每个节点至少需要一个修改字段")
		}
		ids = append(ids, id)
		patches[id] = patch
	}
	// Protect both sides of a copy without turning the source into a write.
	proofs := make(map[string]map[string]any, len(patches))
	for id, patch := range patches {
		proofs[id] = patch
	}
	for _, update := range args.Updates {
		if update.SourceNodeID != nil {
			id := *update.SourceNodeID
			proof := map[string]any{"content": nil}
			for field := range proofs[id] {
				proof[field] = nil
			}
			proofs[id] = proof
		}
	}
	doc, err := args.readNodePatches(ctx, proofs)
	if err != nil {
		return nil, err
	}
	for _, update := range args.Updates {
		edit := update.Edit
		if edit == nil {
			edit = args.Edit
		}
		if update.SourceNodeID == nil && edit == nil {
			continue
		}
		source := update.NodeID
		if update.SourceNodeID != nil {
			source = *update.SourceNodeID
		}
		text, err := editedNodeText(findDocNode(doc, source), edit, update.SourceNodeID != nil)
		if err != nil {
			return nil, err
		}
		patches[update.NodeID]["content"] = text
	}
	for _, id := range ids {
		node := findDocNode(doc, id)
		if node == nil {
			return nil, NotFound("node_not_found", "节点不在当前画布")
		}
		if patches[id]["seconds"] != nil && node["type"] != "video" {
			return nil, InvalidArg("node_kind_mismatch", "仅视频节点可设置视频时长")
		}
		if err := canvas.ApplyNodeFields(node, id, patches[id]); err != nil {
			return nil, mapDomainError(err)
		}
	}
	return commitBatch(ctx, args.CanvasID, doc, map[string]any{"updatedNodeIds": ids})
}

func opArrangeNodes(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		batchTarget
		NodeIDs []string `json:"nodeIds"`
		Mode    string   `json:"mode"`
		Title   string   `json:"title"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if len(args.NodeIDs) < 2 || len(args.NodeIDs) > 200 {
		return nil, InvalidArg("invalid_batch", "请选择 2 到 200 个节点")
	}
	switch args.Mode {
	case "row", "column", "grid", "group":
	default:
		return nil, InvalidArg("invalid_mode", "排版方式无效")
	}
	keys := []string{}
	for _, id := range args.NodeIDs {
		keys = append(keys, "node.layout:"+id)
	}
	doc, err := args.read(ctx, keys)
	if err != nil {
		return nil, err
	}
	group, updated, err := canvas.ArrangeNodes(doc, args.NodeIDs, args.Mode, args.Title)
	if err != nil {
		return nil, mapDomainError(err)
	}
	result := map[string]any{"updatedNodeIds": updated}
	if group != "" {
		result["createdNodeIds"] = []string{group}
	}
	return commitBatch(ctx, args.CanvasID, doc, result)
}

func opCreateEdges(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		batchTarget
		Edges []struct {
			From string `json:"fromNodeId"`
			To   string `json:"toNodeId"`
		} `json:"edges"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if len(args.Edges) < 1 || len(args.Edges) > 64 {
		return nil, InvalidArg("invalid_batch", "请提供 1 到 64 对节点")
	}
	keys := []string{}
	for _, edge := range args.Edges {
		keys = append(keys, "node.identity:"+edge.From, "node.identity:"+edge.To)
	}
	doc, err := args.read(ctx, keys)
	if err != nil {
		return nil, err
	}
	created := []string{}
	for _, edge := range args.Edges {
		id, err := canvas.AppendReferenceConnection(doc, edge.From, edge.To)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if id != "" {
			created = append(created, id)
		}
	}
	return commitBatch(ctx, args.CanvasID, doc, map[string]any{"createdEdgeIds": created, "duplicates": len(args.Edges) - len(created)})
}

func opSaveCharacter(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		batchTarget
		NodeID      *string    `json:"nodeId"`
		Name        *string    `json:"name"`
		Appearance  *string    `json:"appearance"`
		Personality *string    `json:"personality"`
		Image       *importRef `json:"image"`
		RemoveImage bool       `json:"removeImage"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	var keys []string
	if args.NodeID != nil {
		keys = []string{"node:" + *args.NodeID}
	}
	doc, err := args.read(ctx, keys)
	if err != nil {
		return nil, err
	}
	name := ""
	meta := map[string]any{"workflowKind": "character", "status": "success"}
	definition := map[string]any{"appearance": "", "personality": ""}
	var node map[string]any
	if args.NodeID != nil {
		node = findDocNode(doc, *args.NodeID)
		meta, _ = node["metadata"].(map[string]any)
		if node["type"] != "text" || meta["workflowKind"] != "character" || meta["characterAssetId"] != nil {
			return nil, InvalidArg("invalid_character", "只能编辑当前画布手动创建的角色卡")
		}
		if nodeLocked(node) {
			return nil, PreconditionFailed("node_locked", "角色卡已锁定", nil)
		}
		name, _ = node["title"].(string)
		if old, ok := meta["characterDefinition"].(map[string]any); ok {
			definition = old
		}
	}
	if args.Name != nil {
		name = strings.TrimSpace(*args.Name)
	}
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return nil, InvalidArg("invalid_character", "角色名称需要 1 到 100 个字符")
	}
	if args.Appearance != nil {
		definition["appearance"] = strings.TrimSpace(*args.Appearance)
	}
	if args.Personality != nil {
		definition["personality"] = strings.TrimSpace(*args.Personality)
	}
	if args.Image != nil {
		if args.RemoveImage || args.Image.ResourceID == "" {
			return nil, InvalidArg("invalid_image", "请指定唯一参考图")
		}
		binding, err := resolveCanvasAsset(ctx, args.Image.AssetID, args.Image.ResourceID)
		if err != nil {
			return nil, err
		}
		if binding.asset.Kind != "image" {
			return nil, InvalidArg("node_kind_mismatch", "角色参考图需要图片")
		}
		meta["characterImage"] = map[string]any{"storageKey": "resource:" + binding.resource.ID, "mimeType": binding.resource.MimeType}
	} else if args.RemoveImage {
		delete(meta, "characterImage")
	}
	meta["characterDefinition"] = definition
	meta["content"] = canvas.CharacterPrompt(name, definition)
	if node != nil {
		node["title"] = name
		return commitBatch(ctx, args.CanvasID, doc, map[string]any{"updatedNodeIds": []string{*args.NodeID}})
	}
	return appendStructuredNode(ctx, args.CanvasID, doc, "text", name, meta)
}

func appendStructuredNode(ctx *Context, canvasID string, doc map[string]any, kind, title string, meta map[string]any) (any, error) {
	created, err := canvas.AppendImportedNodes(doc, []canvas.ImportedNode{{Type: kind, Title: title, Metadata: meta}}, nil, ctx.Placement)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return commitBatch(ctx, canvasID, doc, map[string]any{"created": created, "createdNodeIds": []string{created[0].ID}})
}

func hasCanvasImage(doc map[string]any, id string) bool {
	node := findDocNode(doc, id)
	meta, _ := node["metadata"].(map[string]any)
	content, _ := meta["content"].(string)
	storage, _ := meta["storageKey"].(string)
	return id != "" && node["type"] == "image" && (content != "" || storage != "")
}

func opBatchRowsAppend(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		batchTarget
		NodeID string `json:"nodeId"`
		Rows   []struct {
			Inputs []string `json:"inputNodeIds"`
			Prompt *string  `json:"prompt"`
		} `json:"rows"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if args.NodeID == "" || len(args.Rows) < 1 || len(args.Rows) > 32 {
		return nil, InvalidArg("invalid_batch", "请选择批量表并提供 1 到 32 行")
	}
	keys := []string{"node:" + args.NodeID}
	for _, row := range args.Rows {
		for _, id := range row.Inputs {
			keys = append(keys, "node.binding:"+id)
		}
	}
	doc, err := args.read(ctx, keys)
	if err != nil {
		return nil, err
	}
	node := findDocNode(doc, args.NodeID)
	meta, _ := node["metadata"].(map[string]any)
	table, _ := meta["batchTable"].(map[string]any)
	rows, ok := table["rows"].([]any)
	if node["type"] != "batch-table" || !ok {
		return nil, InvalidArg("invalid_batch", "目标不是可编辑的批量创作表")
	}
	if nodeLocked(node) {
		return nil, PreconditionFailed("node_locked", "批量表已锁定", nil)
	}
	columns, _ := table["referenceColumns"].([]any)
	limit := len(columns)
	if limit == 0 {
		limit = 3
	}
	for _, row := range args.Rows {
		if row.Inputs == nil || len(row.Inputs) > min(6, limit) || row.Prompt == nil {
			return nil, InvalidArg("invalid_batch", "请提供提示词并检查参考图列数")
		}
		for _, id := range row.Inputs {
			if !hasCanvasImage(doc, id) {
				return nil, InvalidArg("invalid_image", "批量表只能引用已有图片节点")
			}
		}
		rows = append(rows, map[string]any{"id": "batch-row-" + rand.Text(), "enabled": true, "prompt": *row.Prompt, "inputNodeIds": row.Inputs})
	}
	table["rows"] = rows
	return commitBatch(ctx, args.CanvasID, doc, map[string]any{"updatedNodeIds": []string{args.NodeID}, "appended": len(args.Rows)})
}
