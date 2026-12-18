package operations

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/canvas/capability"
	"infinite-canvas/backend/internal/generation"
)

const maxNodesPerBatch = 32

// RegisterDefaultOps 注册全部对外操作（手工 UI、CLI、MCP 与内置助手共用）。
// 付费生成只经 canvas.generation.propose 提议、由界面确认后执行；
// 未经参数与费用风险验收的能力明确不注册，而不是提供 stub 伪成功。
func RegisterDefaultOps(r *Registry) {
	registerCreationChatOps(r)
	registerCanvasEditOps(r)
	registerCanvasNodeBindAsset(r)
	registerCanvasStoryboardGroup(r)
	registerCanvasBatchActions(r)
	registerModelCatalogOp(r)
	registerMediaOps(r)
	registerDocumentOp(r)
	registerSkillOps(r)
	registerProjectSearchOps(r)
	registerCanvasTimelineOps(r)
	registerCanvasRenderOps(r)
	registerCanvasNodeConfigureOps(r)
	r.Register(Op{AssistantCanvas: true, ID: "canvas.get", Summary: "读取指定画布的完整内容（节点与连线）", ReadOnly: true, Scope: ScopeCanvas,
		Params:  json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}}},"required":["canvasId"]}`),
		Handler: opCanvasGet})
	r.Register(Op{ID: "canvas.search", Summary: "按关键字分页搜索工作区内的画布", ReadOnly: true, Scope: ScopeWorkspaceRead,
		Params:  json.RawMessage(`{"type":"object","properties":{"page":{"type":"integer"},"pageSize":{"type":"integer"},"query":{"type":"string"},"canvasId":{"type":"string"},"sort":{"type":"string"}}}`),
		Handler: opCanvasSearch})
	r.Register(Op{ID: "asset.list", Summary: "分页列出用户素材库中的素材", ReadOnly: true, Scope: ScopeWorkspaceRead,
		Params:  json.RawMessage(`{"type":"object","properties":{"page":{"type":"integer"},"pageSize":{"type":"integer"},"query":{"type":"string"},"kind":{"type":"string"},"category":{"type":"string"},"favorite":{"type":"boolean"},"recent":{"type":"boolean"},"project":{"type":"string"},"generated":{"type":"boolean"}}}`),
		Handler: opAssetList})
	r.Register(assetGetOperation())
	r.Register(Op{AssistantCanvas: true, ID: "task.get", Summary: "按 ID 查询任务状态与产物引用", ReadOnly: true, Scope: ScopeWorkspaceRead,
		Params:  json.RawMessage(`{"type":"object","properties":{"taskId":{"type":"string"}},"required":["taskId"]}`),
		Handler: opTaskGet})
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.node.update", Summary: "局部修改一个节点（只提交目标字段，其余数据保持原样，带 revision CAS）", Scope: ScopeCanvas,
		Params:  json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"nodeId":{"type":"string"},"expectedRevision":{"type":"integer"},"patch":{"type":"object","properties":{"title":{"type":"string"},"prompt":{"type":"string"},"content":{"type":"string"}}}},"required":["canvasId","nodeId","patch","expectedRevision"]}`),
		Handler: opCanvasNodeUpdate})
	creatableTypes, _ := json.Marshal(canvas.CreatableAgentNodeTypes())
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.nodes.create", Summary: "在画布上批量创建节点（整批校验，带 revision CAS）；回执给出每个节点的实际位置和尺寸", Scope: ScopeCanvas,
		Params: json.RawMessage(fmt.Sprintf(`{"type":"object","properties":{
			"canvasId":{"type":"string"},"expectedRevision":{"type":"integer"},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}},
			"anchorNodeIds":{"type":"array","items":{"type":"string"},"maxItems":64,"description":"本批关联的已有节点或组 ID，程序在附近自动排布。"},
			"layout":{"type":"string","enum":["row","column"]},"edit":%s,
			"nodes":{"type":"array","minItems":1,"maxItems":%d,"items":{"type":"object","properties":{
				"sourceNodeId":{"type":"string","minLength":1,"description":"复制已有节点的可编辑原文，省略 prompt。"},
				"referenceNodeIds":{"type":"array","items":{"type":"string","minLength":1},"maxItems":64,"uniqueItems":true,"description":"从这些已有节点连接到新节点。整批最多 64 条。"},
				"title":{"type":"string"},"type":{"type":"string","enum":%s,"description":"剧本、小说、策划案和分镜描述使用 markdown，纯文本用 text。"},
				"prompt":{"type":"string"},"size":{"type":"string","maxLength":32,"description":"图片或视频的目标宽高比，如 9:16。未指定则省略。"},
				"position":{"type":"object","description":"仅当用户指定左上角的绝对画布坐标时填写。默认就近自动排布。","properties":{"x":{"type":"number"},"y":{"type":"number"}},"required":["x","y"],"additionalProperties":false}
		},"required":["title","type"]}}},"required":["canvasId","nodes","expectedRevision"]}`, textEditSchema, maxNodesPerBatch, creatableTypes)),
		Handler: opCanvasNodesCreate})
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.edge.create", Summary: "连接两个节点（重复连接幂等返回）", Scope: ScopeCanvas,
		Params:  json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"fromNodeId":{"type":"string"},"toNodeId":{"type":"string"},"expectedRevision":{"type":"integer"},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}}},"required":["canvasId","fromNodeId","toNodeId","expectedRevision"]}`),
		Handler: opCanvasEdgeCreate})
	// 分镜脚本节点的行级写入：行 ID 与镜号由服务端分配，字段白名单见 canvas.StoryboardRowDraft。
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.script.rows.append", Summary: "向分镜脚本节点批量追加分镜行（行 ID 与镜号由服务端分配，行结构对齐界面默认值）", Scope: ScopeCanvas,
		Params:  storyboardRowsAppendSchema(),
		Handler: opStoryboardRowsAppend})
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.script.row.update", Summary: "按行 ID 批量局部更新分镜行（只覆盖给出的字段，未知行整批拒绝）", Scope: ScopeCanvas,
		Params:  storyboardRowUpdateSchema(),
		Handler: opStoryboardRowUpdate})
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.script.row.remove", Summary: "按行 ID 批量删除分镜行并重排镜号（未知行整批拒绝）", Scope: ScopeCanvas,
		Params:  storyboardRowRemoveSchema(),
		Handler: opStoryboardRowRemove})
	r.Register(Op{ReplaySafe: true, ID: "canvas.document.commit", Summary: "提交画布字段改动并校验原值", Scope: ScopeCanvas,
		Params:  json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"expectedRevision":{"type":"integer"},"document":{"type":"object"},"changes":{"type":"array","minItems":1,"items":{"type":"object","properties":{"path":{"type":"array","minItems":1,"items":{"type":"string"}},"before":{},"after":{}},"required":["path"],"additionalProperties":false}}},"required":["canvasId","expectedRevision"],"oneOf":[{"required":["document"]},{"required":["changes"]}]}`),
		Handler: opCanvasDocumentCommit})
	// 付费生成只提议不执行：这里校验目标并给出用户要确认的模型，真正的生成由界面在用户确认后发起。
	r.Register(Op{AssistantProposal: true, AssistantCanvas: true, ID: "canvas.generation.propose", Summary: "提议对选中节点做付费图片/视频生成（只登记提议，不生成、不扣费）", ReadOnly: true, Scope: ScopeCanvas,
		Params:  json.RawMessage(fmt.Sprintf(`{"type":"object","properties":{"canvasId":{"type":"string"},"nodeIds":{"type":"array","items":{"type":"string"},"minItems":1,"maxItems":%d},"kind":{"type":"string","enum":["image","video"]},"note":{"type":"string"}},"required":["canvasId","nodeIds","kind"]}`, maxNodesPerBatch)),
		Handler: opCanvasGenerationPropose})
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.task.bind", Summary: "把已交付的任务产物绑定到原画布节点（校验归属与就绪资源，带 revision CAS，幂等回执）", Scope: ScopeCanvas,
		Params:  json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"taskId":{"type":"string"},"nodeId":{"type":"string"},"outputIndex":{"type":"integer"}},"required":["canvasId","taskId","nodeId"]}`),
		Handler: opCanvasTaskBind, ProjectReplay: projectCanvasTaskBindReplay})
	r.Register(Op{ID: "conversation.message.attach", Summary: "把已交付的任务产物绑定到原对话消息（校验归属与就绪资源，带 revision CAS，幂等回执）", Scope: ScopeConversation,
		Params:  json.RawMessage(`{"type":"object","properties":{"conversationId":{"type":"string"},"taskId":{"type":"string"},"messageId":{"type":"string"},"outputIndex":{"type":"integer"}},"required":["conversationId","taskId","messageId"]}`),
		Handler: opConversationMessageAttach, ProjectReplay: projectConversationMessageAttachReplay})
}

func opCanvasGenerationPropose(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID string   `json:"canvasId"`
		NodeIDs  []string `json:"nodeIds"`
		Kind     string   `json:"kind"`
		Note     string   `json:"note"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	if args.Kind != "image" && args.Kind != "video" {
		return nil, InvalidArg("invalid_kind", "kind 只能是 image 或 video")
	}
	if len(args.NodeIDs) == 0 || len(args.NodeIDs) > maxNodesPerBatch {
		return nil, InvalidArg("invalid_batch", fmt.Sprintf("每次可提议 1 到 %d 个节点，超出请分批提交", maxNodesPerBatch))
	}
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, AsError(err)
	}
	owned := map[string]map[string]any{}
	for _, rawNode := range canvasNodes(doc) {
		if node, ok := rawNode.(map[string]any); ok {
			if id, _ := node["id"].(string); id != "" {
				owned[id] = node
			}
		}
	}
	seen := make(map[string]bool, len(args.NodeIDs))
	nodeIDs := make([]string, 0, len(args.NodeIDs))
	for _, id := range args.NodeIDs {
		if _, exists := owned[id]; !exists {
			return nil, InvalidArg("node_not_in_canvas", "节点不属于当前画布: "+id)
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		nodeIDs = append(nodeIDs, id)
	}
	var resolved AssistantGenerationModel
	for _, id := range nodeIDs {
		node := owned[id]
		if err := validateProposalNodeKind(node, args.Kind); err != nil {
			return nil, err
		}
		choice, err := ctx.Domain.ResolveAssistantGenerationModel(args.Kind, nodeSelectedModel(node))
		if err != nil {
			return nil, AsError(err)
		}
		if choice.KindMismatch {
			return nil, InvalidArg("generation_model_kind_mismatch", "这个节点当前的模型不能用来生成"+generationKindLabel(args.Kind))
		}
		if choice.Display == "" || choice.ModelKey == "" {
			if nodeSelectedModel(node) != "" {
				return nil, PreconditionFailed("generation_model_unavailable", "当前节点的模型暂不可用，请重新选择模型后再生成", nil)
			}
			return nil, PreconditionFailed("generation_model_not_configured", "还没有设置默认的"+generationKindLabel(args.Kind)+"模型", nil)
		}
		if resolved.ModelKey == "" {
			resolved = choice
			continue
		}
		if choice.Revision != resolved.Revision {
			return nil, PreconditionFailed("generation_config_changed", "模型配置刚刚有变动，请再提出一次生成", nil)
		}
		if choice.ModelKey != resolved.ModelKey {
			return nil, InvalidArg("mixed_generation_models", "这些节点当前选用了不同的模型，请按模型分开提出生成")
		}
	}
	return map[string]any{
		"proposalId": newProposalID(), "kind": args.Kind, "nodeIds": nodeIDs,
		"model": resolved.Display, "modelKey": resolved.ModelKey, "note": strings.TrimSpace(args.Note),
		"source": map[string]any{"canvasId": args.CanvasID, "canvasRevision": doc["revision"], "modelConfigRevision": resolved.Revision},
	}, nil
}

func generationKindLabel(kind string) string {
	if kind == "video" {
		return "视频"
	}
	return "图片"
}

func nodeSelectedModel(node map[string]any) string {
	metadata, _ := node["metadata"].(map[string]any)
	if metadata == nil {
		return ""
	}
	model, _ := metadata["model"].(string)
	return strings.TrimSpace(model)
}

func nodeGenerationKind(node map[string]any) string {
	if metadata, _ := node["metadata"].(map[string]any); metadata != nil {
		if mode, _ := metadata["generationMode"].(string); strings.TrimSpace(mode) != "" {
			return strings.ToLower(strings.TrimSpace(mode))
		}
	}
	nodeType, _ := node["type"].(string)
	if descriptor, ok := capability.BuiltinRegistry().Resolve(nodeType); ok {
		return descriptor.GenerationMode
	}
	return ""
}

func validateProposalNodeKind(node map[string]any, kind string) error {
	nodeKind := nodeGenerationKind(node)
	if nodeKind != "" && nodeKind != kind {
		return InvalidArg("generation_kind_mismatch", "这个节点不能用来生成"+generationKindLabel(kind))
	}
	return nil
}

func newProposalID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("gp-%d", time.Now().UnixNano())
	}
	return "gp-" + hex.EncodeToString(buf)
}

func opCanvasGet(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID string `json:"canvasId"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	doc, err := readCanvasWriteDocument(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	result := map[string]any{"canvasId": args.CanvasID, "canvas": sanitizeForClient(doc)}
	if ctx.Caller.assistantSchema() {
		baselines := map[string]map[string]string{}
		for _, rawNode := range canvasNodes(doc) {
			node, _ := rawNode.(map[string]any)
			if id, ok := node["id"].(string); ok && id != "" {
				baselines[id] = canvasNodeFieldBaselines(node)
			}
		}
		result["nodeFieldBaselines"] = baselines
		result["writeBaselines"] = canvasWriteBaselines(doc)
	}
	return result, nil
}

func opCanvasSearch(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		Page     int    `json:"page"`
		PageSize int    `json:"pageSize"`
		Query    string `json:"query"`
		CanvasID string `json:"canvasId"`
		Sort     string `json:"sort"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	page := args.Page
	if page <= 0 {
		page = 1
	}
	size := args.PageSize
	if size <= 0 {
		size = 20
	}
	if size > 100 {
		size = 100
	}
	result, err := ctx.Domain.UserCanvasProjectsPage(ctx.UserID, page, size, args.CanvasID, args.Query, args.Sort)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return sanitizeForClient(result), nil
}

func opAssetList(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		Page      int    `json:"page"`
		PageSize  int    `json:"pageSize"`
		Query     string `json:"query"`
		Kind      string `json:"kind"`
		Category  string `json:"category"`
		Favorite  bool   `json:"favorite"`
		Recent    bool   `json:"recent"`
		Project   string `json:"project"`
		Generated bool   `json:"generated"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	page := args.Page
	if page <= 0 {
		page = 1
	}
	size := args.PageSize
	if size <= 0 {
		size = 40
	}
	if size > 100 {
		size = 100
	}
	result, err := ctx.Domain.UserAssetsPage(ctx.UserID, page, size, canvas.UserAssetPageFilter{
		Kind: args.Kind, Category: args.Category, Query: args.Query,
		Favorite: args.Favorite, Recent: args.Recent, Project: args.Project, Generated: args.Generated,
	})
	if err != nil {
		return nil, mapDomainError(err)
	}
	return sanitizeForClient(result), nil
}

// Binding and direct reads must authorize against the same operation definition.
func assetGetOperation() Op {
	return Op{AssistantCanvas: true, ID: "asset.get", Summary: "按 ID 读取单个素材", ReadOnly: true, Scope: ScopeWorkspaceRead,
		Params:  json.RawMessage(`{"type":"object","properties":{"assetId":{"type":"string"}},"required":["assetId"]}`),
		Handler: opAssetGet}
}

func opAssetGet(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		AssetID string `json:"assetId"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.AssetID) == "" {
		return nil, InvalidArg("invalid_params", "assetId 必填")
	}
	raw, err := ctx.Domain.UserAsset(ctx.UserID, args.AssetID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var asset any
	if err := json.Unmarshal(raw, &asset); err != nil {
		return nil, AsError(err)
	}
	return map[string]any{"assetId": args.AssetID, "asset": sanitizeForClient(asset)}, nil
}

func opTaskGet(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		TaskID string `json:"taskId"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.TaskID) == "" {
		return nil, InvalidArg("invalid_params", "taskId 必填")
	}
	task, err := ctx.Domain.Task(ctx.UserID, args.TaskID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	if task == nil {
		return nil, NotFound("task_not_found", "任务不存在")
	}
	result := map[string]any{
		"taskId": task.ID, "type": task.Type, "status": task.Status, "progress": task.Progress,
		"outputs": task.Outputs, "resultState": task.ResultState,
		"createdAt": task.CreatedAt, "updatedAt": task.UpdatedAt,
	}
	if task.Status == "failed" {
		failure := generation.ClassifyText(task.Error)
		if task.Stage == "submission_unknown" {
			failure = generation.Failure{Category: generation.CategorySubmissionUncertain, Uncertain: true}
		}
		uncertain := failure.Uncertain || failure.Category == generation.CategorySubmissionUncertain
		result["submissionUncertain"] = uncertain
		result["retryBlocked"] = task.ResultState == "FAILED_PERMANENT" || uncertain
		result["providerTaskAvailable"] = strings.TrimSpace(task.ProviderRequestID) != ""
		failureDetail := map[string]any{"category": failure.ErrorCode(), "message": failure.UserMessage()}
		if evidence := task.FailureDiagnostics; evidence != nil && evidence.HTTPStatus >= 400 && evidence.HTTPStatus <= 599 {
			failureDetail["httpStatus"] = evidence.HTTPStatus
		}
		result["failure"] = failureDetail
	}
	return result, nil
}

func canvasRevision(doc map[string]any) int64 {
	switch v := doc["revision"].(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return n
		}
	}
	return 0
}

func canvasNodes(doc map[string]any) []any {
	if nodes, ok := doc["nodes"].([]any); ok {
		return nodes
	}
	return []any{}
}

func opCanvasNodeUpdate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string            `json:"canvasId"`
		NodeID           string            `json:"nodeId"`
		ExpectedRevision int64             `json:"expectedRevision"`
		FieldBaselines   map[string]string `json:"fieldBaselines"`
		WriteBaselines   map[string]string `json:"writeBaselines"`
		Patch            struct {
			Title   *string `json:"title"`
			Prompt  *string `json:"prompt"`
			Content *string `json:"content"`
		} `json:"patch"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 与 nodeId 必填")
	}
	patch := map[string]any{}
	if args.Patch.Title != nil {
		patch["title"] = *args.Patch.Title
	}
	if args.Patch.Prompt != nil {
		patch["prompt"] = *args.Patch.Prompt
	}
	if args.Patch.Content != nil {
		patch["content"] = *args.Patch.Content
	}
	if len(patch) == 0 {
		return nil, InvalidArg("empty_patch", "patch 至少要有一个字段")
	}
	writeRevision := args.ExpectedRevision
	if len(args.FieldBaselines) != 0 || len(args.WriteBaselines) != 0 {
		if !ctx.Caller.assistantSchema() || writeRevision <= 0 {
			return nil, InvalidArg("invalid_params", "字段基线需要助手身份和有效画布版本")
		}
		doc, err := readCanvasWriteDocument(ctx, args.CanvasID)
		if err != nil {
			return nil, err
		}
		if len(args.FieldBaselines) != 0 {
			writeRevision = canvasRevision(doc)
			if err := verifyCanvasNodeFieldBaselines(findDocNode(doc, args.NodeID), args.NodeID, writeRevision, args.ExpectedRevision, patch, args.FieldBaselines); err != nil {
				return nil, err
			}
		} else {
			if ctx.WriteBaselineKeys == nil {
				return nil, Conflict("revision_conflict", "画布写入缺少字段基线，请重新读取画布", map[string]any{"nodeId": args.NodeID})
			}
			keys := make([]string, 0, len(patch))
			for field := range patch {
				keys = append(keys, "node.patch:"+args.NodeID+":"+field)
			}
			writeRevision, err = checkCanvasWriteRevision(args.ExpectedRevision, doc, args.WriteBaselines, keys, map[string]any{"nodeId": args.NodeID})
			if err != nil {
				return nil, err
			}
		}
	}
	if _, err := ctx.Domain.UpdateUserCanvasNodeFields(ctx.UserID, args.CanvasID, args.NodeID, patch, writeRevision); err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		return canvasNodeWritePayload(ctx, doc, args.CanvasID, args.NodeID, writeRevision, args.ExpectedRevision)
	})
}

func opCanvasNodesCreate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		AnchorNodeIDs    []string          `json:"anchorNodeIds"`
		Layout           string            `json:"layout"`
		Edit             *canvasTextEdit   `json:"edit"`
		CanvasID         string            `json:"canvasId"`
		ExpectedRevision int64             `json:"expectedRevision"`
		WriteBaselines   map[string]string `json:"writeBaselines"`
		Nodes            []struct {
			Title            string   `json:"title"`
			Type             string   `json:"type"`
			Prompt           *string  `json:"prompt"`
			SourceNodeID     *string  `json:"sourceNodeId"`
			ReferenceNodeIDs []string `json:"referenceNodeIds"`
			Size             string   `json:"size"`
			Position         *struct {
				X *float64 `json:"x"`
				Y *float64 `json:"y"`
			} `json:"position"`
		} `json:"nodes"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	if len(args.Nodes) == 0 || len(args.Nodes) > maxNodesPerBatch {
		return nil, InvalidArg("invalid_batch", fmt.Sprintf("每次可创建 1 到 %d 个节点，超出请分批提交", maxNodesPerBatch))
	}
	if len(args.AnchorNodeIDs) > 64 {
		return nil, InvalidArg("invalid_batch", "最多指定 64 个关联节点")
	}
	if args.Layout != "" && args.Layout != "row" && args.Layout != "column" {
		return nil, InvalidArg("invalid_mode", "请选择横排或竖排")
	}
	var dependencies []string
	refCount := 0
	drafts := make([]canvas.NodeDraft, 0, len(args.Nodes))
	allowedTypes := canvas.CreatableAgentNodeTypes()
	autoPlace := true
	for _, node := range args.Nodes {
		if ctx.Caller.assistantSchema() && !slices.Contains(allowedTypes, strings.ToLower(strings.TrimSpace(node.Type))) {
			return nil, newError(CodeInvalidArgument, "unsupported_node_type", "剧本和文档请使用 markdown。支持类型 "+strings.Join(allowedTypes, "、"), map[string]any{"allowedTypes": allowedTypes})
		}
		draft := canvas.NodeDraft{Title: node.Title, Type: node.Type, Size: strings.TrimSpace(node.Size), ReferenceNodeIDs: node.ReferenceNodeIDs}
		if node.Prompt != nil {
			draft.Prompt = *node.Prompt
		}
		if node.SourceNodeID != nil {
			if strings.TrimSpace(*node.SourceNodeID) == "" || node.Prompt != nil {
				return nil, InvalidArg("invalid_text_edit", "复制时请提供来源并省略 prompt")
			}
			dependencies = append(dependencies, "node.patch:"+*node.SourceNodeID+":content")
		} else if args.Edit != nil {
			return nil, InvalidArg("invalid_text_edit", "批量修改原稿时每个新节点都需要 sourceNodeId")
		}
		for i, id := range node.ReferenceNodeIDs {
			refCount++
			if refCount > 64 || strings.TrimSpace(id) == "" || slices.Contains(node.ReferenceNodeIDs[:i], id) {
				return nil, InvalidArg("invalid_batch", "参考节点不能为空或重复，每批最多连接 64 条")
			}
			dependencies = append(dependencies, "node.identity:"+id)
		}
		if draft.Size != "" {
			if len(draft.Size) > 32 || (draft.Type != "image" && draft.Type != "video") {
				return nil, InvalidArg("invalid_parameter", "仅图片和视频可指定宽高比")
			}
			if err := resolveDraftPatch(ctx, map[string]any{"type": draft.Type}, draft.Type, map[string]any{"size": draft.Size}); err != nil {
				return nil, err
			}
		}
		if node.Position != nil {
			autoPlace = false
			if node.Position.X == nil || node.Position.Y == nil || !finitePosition(*node.Position.X) || !finitePosition(*node.Position.Y) {
				return nil, InvalidArg("invalid_position", "position.x 和 position.y 必须是有效坐标")
			}
			draft.Position = &canvas.NodePosition{X: *node.Position.X, Y: *node.Position.Y}
		}
		drafts = append(drafts, draft)
	}
	writeRevision := args.ExpectedRevision
	if args.Layout != "" && !autoPlace {
		return nil, InvalidArg("invalid_position", "自动排列时请省略绝对坐标")
	}
	if len(dependencies) > 0 || ctx.Caller.assistantSchema() && autoPlace && writeRevision > 0 {
		current, err := readCanvasWriteDocument(ctx, args.CanvasID)
		if err != nil {
			return nil, err
		}
		currentRevision := canvasRevision(current)
		if currentRevision < writeRevision || writeRevision < 1 || ((!autoPlace || !ctx.Caller.assistantSchema()) && currentRevision != writeRevision) {
			return nil, Conflict("revision_conflict", "画布版本已变化，请重新读取", map[string]any{"currentRevision": currentRevision})
		}
		if len(dependencies) > 0 && currentRevision != writeRevision && len(args.WriteBaselines) == 0 {
			return nil, Conflict("revision_conflict", "画布版本已变化，请重新读取", map[string]any{"currentRevision": currentRevision})
		}
		if len(dependencies) > 0 && len(args.WriteBaselines) > 0 {
			if err := verifyCanvasWriteBaselines(args.WriteBaselines, canvasWriteBaselines(current), dependencies, nil); err != nil {
				return nil, err
			}
		}
		for i, node := range args.Nodes {
			if node.SourceNodeID == nil {
				continue
			}
			text, err := editedNodeText(findDocNode(current, *node.SourceNodeID), args.Edit, true)
			if err != nil {
				return nil, err
			}
			descriptor, _ := capability.BuiltinRegistry().Resolve(node.Type)
			if descriptor.PatchFields["content"].MaxRunes == 0 || len([]rune(text)) > descriptor.PatchFields["content"].MaxRunes {
				return nil, InvalidArg("invalid_text_edit", "该节点无法容纳复制的正文")
			}
			drafts[i].Prompt = text
		}
		if currentRevision > writeRevision {
			// Auto-placement only appends new nodes. Recompute positions against the
			// latest document so unrelated edits do not block the append. Explicit
			// coordinates continue to use the strict revision check above.
			writeRevision = currentRevision
		}
		if ctx.Caller.assistantSchema() && autoPlace {
			used := map[string]bool{}
			for _, raw := range canvasNodes(current) {
				node, _ := raw.(map[string]any)
				title, _ := node["title"].(string)
				used[strings.TrimSpace(title)] = true
			}
			for i := range drafts {
				title := strings.TrimSpace(drafts[i].Title)
				if title == "" {
					continue
				}
				candidate := title
				for n := 2; used[candidate]; n++ {
					candidate = fmt.Sprintf("%s (%d)", title, n)
				}
				if candidate != title {
					drafts[i].Title = candidate
				}
				used[candidate] = true
			}
		}
	}
	ctx.Placement.Layout = args.Layout
	ctx.Placement.Anchors = args.AnchorNodeIDs
	_, createdNodes, err := ctx.Domain.CreateUserCanvasNodes(ctx.UserID, args.CanvasID, drafts, writeRevision, ctx.Placement)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		created := make([]map[string]any, 0, len(createdNodes))
		for _, node := range createdNodes {
			item := map[string]any{"id": node.ID, "title": node.Title, "type": node.Type,
				"position": map[string]any{"x": node.Position.X, "y": node.Position.Y}, "width": node.Width, "height": node.Height}
			if ctx.Caller.assistantSchema() {
				saved := findDocNode(doc, node.ID)
				item["fieldBaselines"] = canvasNodeFieldBaselines(saved)
				if configurableMediaKind(node.Type) {
					item["configurationBaseline"] = mediaConfigurationBaseline(saved)
				}
			}
			created = append(created, item)
		}
		result := map[string]any{"canvasId": args.CanvasID, "created": created}
		if refCount > 0 {
			var edges []string
			for _, node := range createdNodes {
				edges = append(edges, node.CreatedEdgeIDs...)
			}
			result["createdEdgeIds"] = edges
		}
		if writeRevision != args.ExpectedRevision {
			result["previousRevision"] = writeRevision
		}
		return result
	})
}

func opCanvasDocumentCommit(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string                     `json:"canvasId"`
		ExpectedRevision *int64                     `json:"expectedRevision"`
		Document         json.RawMessage            `json:"document"`
		Changes          []canvas.CanvasFieldChange `json:"changes"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	if args.ExpectedRevision == nil {
		return nil, InvalidArg("invalid_params", "expectedRevision 必填")
	}
	if *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "expectedRevision 无效")
	}
	if (len(args.Document) > 0) == (args.Changes != nil) || (args.Changes != nil && len(args.Changes) == 0) {
		return nil, InvalidArg("invalid_params", "请提交 document 或非空 changes，二者只能选一项")
	}
	summary, after, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, *args.ExpectedRevision, args.Document, args.Changes...)
	if err != nil {
		var conflict *canvas.CanvasFieldConflict
		if errors.As(err, &conflict) {
			return nil, Conflict("revision_conflict", conflict.Error(), map[string]any{"path": conflict.Path, "currentRevision": conflict.CurrentRevision})
		}
		return nil, mapDomainError(err)
	}
	result := map[string]any{
		"canvasId":  args.CanvasID,
		"revision":  summary.Revision,
		"title":     summary.Title,
		"updatedAt": summary.UpdatedAt,
	}
	if args.Changes != nil {
		result["canvas"] = after
	}
	return result, nil
}

func opCanvasEdgeCreate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string            `json:"canvasId"`
		FromNodeID       string            `json:"fromNodeId"`
		ToNodeID         string            `json:"toNodeId"`
		ExpectedRevision int64             `json:"expectedRevision"`
		WriteBaselines   map[string]string `json:"writeBaselines"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.FromNodeID) == "" || strings.TrimSpace(args.ToNodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId、fromNodeId、toNodeId 必填")
	}
	if args.FromNodeID == args.ToNodeID {
		return nil, InvalidArg("self_loop", "不能把节点连接到自身")
	}
	writeRevision := args.ExpectedRevision
	if len(args.WriteBaselines) > 0 {
		doc, err := readCanvasWriteDocument(ctx, args.CanvasID)
		if err != nil {
			return nil, err
		}
		writeRevision, err = checkCanvasWriteRevision(args.ExpectedRevision, doc, args.WriteBaselines,
			[]string{"node.exists:" + args.FromNodeID, "node.exists:" + args.ToNodeID}, map[string]any{"nodeIds": []string{args.FromNodeID, args.ToNodeID}})
		if err != nil {
			return nil, err
		}
	}
	summary, err := ctx.Domain.ConnectUserCanvasNodesAtRevision(ctx.UserID, args.CanvasID, args.FromNodeID, args.ToNodeID, writeRevision)
	if err != nil {
		return nil, mapDomainError(err)
	}
	created := summary.Revision != writeRevision
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		result := map[string]any{"canvasId": args.CanvasID, "duplicate": !created, "revision": summary.Revision,
			"edgeId": findDocEdgeID(doc, args.FromNodeID, args.ToNodeID), "created": created}
		if writeRevision != args.ExpectedRevision {
			result["previousRevision"] = writeRevision
		}
		return result
	})
}

func canvasWriteResult(ctx *Context, canvasID string, build func(doc map[string]any) map[string]any) (any, error) {
	doc, err := readCanvasWriteDocument(ctx, canvasID)
	if err != nil {
		return nil, err
	}
	payload := build(doc)
	payload["revision"] = canvasRevision(doc)
	if ctx.Caller.assistantSchema() {
		payload["writeBaselines"] = canvasWriteBaselines(doc)
	}
	return payload, nil
}

func findDocNode(doc map[string]any, nodeID string) map[string]any {
	if nodes, ok := doc["nodes"].([]any); ok {
		for _, rawNode := range nodes {
			if node, ok := rawNode.(map[string]any); ok {
				if id, _ := node["id"].(string); id == nodeID {
					return node
				}
			}
		}
	}
	return nil
}

func findDocEdgeID(doc map[string]any, fromNodeID, toNodeID string) string {
	connections, _ := doc["connections"].([]any)
	for _, rawEdge := range connections {
		edge, ok := rawEdge.(map[string]any)
		if !ok {
			continue
		}
		from, _ := edge["fromNodeId"].(string)
		to, _ := edge["toNodeId"].(string)
		if from == fromNodeID && to == toNodeID {
			id, _ := edge["id"].(string)
			return id
		}
	}
	return ""
}
