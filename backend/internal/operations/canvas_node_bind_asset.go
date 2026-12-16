package operations

import (
	"encoding/json"
	"slices"
	"strings"

	"infinite-canvas/backend/internal/model"
)

func registerCanvasNodeBindAsset(r *Registry) {
	r.Register(Op{AssistantCanvas: true, ID: "canvas.node.bind_asset", Summary: "把已上传的素材库图片/视频/音频绑定到已有同类型参考节点；写入真实资源与素材身份，不生成不付费，再用 edge.create 连接生成节点", Scope: ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"canvasId":{"type":"string"},"nodeId":{"type":"string"},"assetId":{"type":"string"},"resourceId":{"type":"string","description":"可省略；素材包含多个资源时必填，只能选择该素材已有资源"},"expectedRevision":{"type":"integer","minimum":0},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}}},"required":["canvasId","nodeId","assetId","expectedRevision"]}`), Handler: opCanvasNodeBindAsset})
}

func opCanvasNodeBindAsset(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string            `json:"canvasId"`
		NodeID           string            `json:"nodeId"`
		AssetID          string            `json:"assetId"`
		ResourceID       string            `json:"resourceId"`
		ExpectedRevision *int64            `json:"expectedRevision"`
		WriteBaselines   map[string]string `json:"writeBaselines"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" || strings.TrimSpace(args.AssetID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "画布、节点、素材和当前版本必填")
	}
	binding, err := resolveCanvasAsset(ctx, args.AssetID, args.ResourceID)
	if err != nil {
		return nil, err
	}
	doc, err := readCanvasWriteDocument(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	revision := canvasRevision(doc)
	if revision != *args.ExpectedRevision || len(args.WriteBaselines) > 0 {
		if ctx.WriteBaselineKeys == nil {
			return nil, Conflict("revision_conflict", "素材绑定缺少目标节点基线，请重新读取画布", map[string]any{"nodeId": args.NodeID})
		}
		revision, err = checkCanvasWriteRevision(*args.ExpectedRevision, doc, args.WriteBaselines, []string{"node.binding.exists:" + args.NodeID}, map[string]any{"nodeId": args.NodeID})
		if err != nil {
			return nil, err
		}
	}
	node := findDocNode(doc, args.NodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "节点不属于指定画布")
	}
	if nodeLocked(node) {
		return nil, PreconditionFailed("node_locked", "节点已锁定", nil)
	}
	if node["type"] != binding.asset.Kind {
		return nil, InvalidArg("node_kind_mismatch", "素材与参考节点类型不一致")
	}
	metadata, _ := node["metadata"].(map[string]any)
	if metadata == nil {
		metadata = map[string]any{}
		node["metadata"] = metadata
	}
	if taskID, _ := metadata["taskId"].(string); taskID != "" {
		return nil, PreconditionFailed("node_has_task", "请使用独立参考节点，不覆盖已有任务节点", nil)
	}
	binding.apply(metadata)
	committedRevision, err := commitCanvasEdit(ctx, args.CanvasID, revision, doc)
	if err != nil {
		return nil, err
	}
	result := map[string]any{"canvasId": args.CanvasID, "nodeId": args.NodeID, "assetId": binding.asset.ID, "resourceId": binding.resource.ID, "node": node, "revision": committedRevision, "referenceBound": true}
	if revision != *args.ExpectedRevision {
		result["previousRevision"] = revision
	}
	return result, nil
}

type canvasAssetBinding struct {
	asset    *model.Asset
	resource *model.Resource
}

func resolveCanvasResource(ctx *Context, assetID, resourceID string) (*canvasAssetBinding, error) {
	if strings.TrimSpace(assetID) == "" {
		return nil, InvalidArg("invalid_asset", "缺少素材标识")
	}
	// Binding is also an asset read: canvas mode cannot turn a guessed owned ID
	// into a new authorization. The scope resolver rechecks project membership.
	if ctx.Caller.Scope != nil {
		p, _ := json.Marshal(map[string]string{"assetId": assetID})
		read := assetGetOperation()
		if err := ctx.Caller.Scope.Allows(&read, p); err != nil {
			return nil, err
		}
	}
	asset, err := ctx.Domain.OwnedAsset(ctx.UserID, assetID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	if asset == nil {
		return nil, NotFound("asset_not_found", "素材不存在")
	}
	ids, err := ReferencedMediaResourceIDs(json.RawMessage(asset.PayloadJSON))
	if err != nil {
		return nil, InvalidArg("invalid_asset", "素材资源记录无效")
	}
	if resourceID == "" {
		if len(ids) != 1 {
			return nil, InvalidArg("ambiguous_asset_resource", "素材没有唯一资源，请选择该素材中的 resourceId")
		}
		resourceID = ids[0]
	}
	if !slices.Contains(ids, resourceID) {
		return nil, InvalidArg("asset_resource_mismatch", "资源不属于指定素材")
	}
	resource, err := ctx.Domain.OwnedReadyResource(ctx.UserID, resourceID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	if resource == nil {
		return nil, NotFound("resource_not_found", "素材资源不存在")
	}
	return &canvasAssetBinding{asset: asset, resource: resource}, nil
}

func resolveCanvasAsset(ctx *Context, assetID, resourceID string) (*canvasAssetBinding, error) {
	binding, err := resolveCanvasResource(ctx, assetID, resourceID)
	if err != nil {
		return nil, err
	}
	return binding, binding.validateMedia()
}

func (binding *canvasAssetBinding) validateMedia() error {
	kind := binding.asset.Kind
	if kind != "image" && kind != "video" && kind != "audio" {
		return InvalidArg("unsupported_asset_kind", "只能绑定图片、视频或音频素材")
	}
	if !strings.HasPrefix(strings.ToLower(binding.resource.MimeType), kind+"/") {
		return InvalidArg("asset_resource_kind_mismatch", "素材类型与资源类型不一致")
	}
	return nil
}

func (binding *canvasAssetBinding) apply(metadata map[string]any) {
	resource := binding.resource
	metadata["assetId"] = binding.asset.ID
	metadata["storageKey"] = "resource:" + resource.ID
	metadata["content"] = "/api/resources/" + resource.ID + "/file"
	metadata["nodeRole"] = "result"
	metadata["resultOrigin"] = "library"
	metadata["status"] = "success"
	metadata["mimeType"] = resource.MimeType
	metadata["bytes"] = resource.Size
	for _, key := range []string{"width", "height", "naturalWidth", "naturalHeight", "durationMs"} {
		delete(metadata, key)
	}
	if resource.Width > 0 {
		metadata["width"] = resource.Width
		metadata["naturalWidth"] = resource.Width
	}
	if resource.Height > 0 {
		metadata["height"] = resource.Height
		metadata["naturalHeight"] = resource.Height
	}
	if resource.DurationMs > 0 {
		metadata["durationMs"] = resource.DurationMs
	}
	delete(metadata, "previewContent")
	delete(metadata, "fileUpload")
}
