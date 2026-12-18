package operations

import (
	"encoding/json"
	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/editing"
	"strings"
)

func registerCanvasTimelineOps(r *Registry) {
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.timeline.update", Summary: "修改当前画布时间线（裁剪、顺序、音量、字幕；仅用已关联素材，带 revision CAS）", Scope: ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"writeBaselines":{"type":"object","additionalProperties":{"type":"string"}},"timeline":{"type":"object","description":"时间线 v2；时间均为毫秒。所有可见 video/image 片段按 startMs 播放且不可重叠（跨轨也一样）；空隙补黑。音频、字幕可与视觉重叠。仅使用当前画布已关联的素材或已保存时间线中的资源。","properties":{"version":{"type":"integer","enum":[2]},"durationMs":{"type":"integer","minimum":0},"tracks":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["video","audio","subtitle","text","image"]},"visible":{"type":"boolean"},"muted":{"type":"boolean"}},"required":["id","kind"]}},"clips":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["video","image","audio","subtitle"]},"nodeId":{"type":"string","description":"媒体片段对应当前画布节点；字幕无需 nodeId"},"directMedia":{"type":"object","description":"也可引用当前画布已关联的资源；不能传路径或任意 URL","properties":{"id":{"type":"string"},"assetId":{"type":"string"},"kind":{"type":"string","enum":["video","image","audio"]},"storageKey":{"type":"string","description":"resource:资源ID"}},"required":["id","kind","storageKey"]},"trackId":{"type":"string"},"startMs":{"type":"integer","minimum":0},"durationMs":{"type":"integer","minimum":1,"description":"播放及裁剪长度；sourceStartMs + durationMs 不得超过素材时长（静态图片除外）"},"sourceStartMs":{"type":"integer","minimum":0,"description":"媒体裁剪起点；默认 0"},"volume":{"type":"number","minimum":0,"description":"默认 1；0 为静音"},"fadeInMs":{"type":"integer","minimum":0,"description":"音频淡入时长；不改变画面"},"fadeOutMs":{"type":"integer","minimum":0,"description":"音频淡出时长；不改变画面"},"text":{"type":"string","description":"字幕内容；仅 kind=subtitle 使用"}},"required":["id","kind","trackId","startMs","durationMs"]}}},"required":["version","tracks","clips","durationMs"]}},"required":["canvasId","expectedRevision","timeline"]}`), Handler: opCanvasTimelineUpdate})
}

func opCanvasTimelineUpdate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string            `json:"canvasId"`
		ExpectedRevision *int64            `json:"expectedRevision"`
		WriteBaselines   map[string]string `json:"writeBaselines"`
		Timeline         editing.Project   `json:"timeline"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "canvasId、expectedRevision 和 timeline 必填")
	}
	raw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err = json.Unmarshal(raw, &doc); err != nil {
		return nil, AsError(err)
	}
	revision := canvasRevision(doc)
	if revision != *args.ExpectedRevision {
		if ctx.WriteBaselineKeys == nil {
			return nil, Conflict("revision_conflict", "时间线写入缺少原值基线，请重新读取画布", map[string]any{"currentRevision": revision})
		}
		revision, err = checkCanvasWriteRevision(*args.ExpectedRevision, doc, args.WriteBaselines, []string{"timeline", "timeline.bound_sources"}, map[string]any{"field": "timeline"})
		if err != nil {
			return nil, err
		}
	}
	if len(args.WriteBaselines) > 0 && ctx.WriteBaselineKeys == nil {
		return nil, Conflict("revision_conflict", "时间线写入缺少原值基线，请重新读取画布", map[string]any{"field": "timeline"})
	}
	sources, err := timelineSources(ctx, doc, &args.Timeline)
	if err != nil {
		return nil, err
	}
	if _, err = editing.Compile(args.Timeline, sources, editing.DefaultOptions()); err != nil {
		return nil, InvalidArg("invalid_timeline", err.Error())
	}
	// Encode the typed timeline; unknown fields can never introduce paths or URLs.
	timeline, err := json.Marshal(args.Timeline)
	if err != nil {
		return nil, AsError(err)
	}
	var value any
	if err = json.Unmarshal(timeline, &value); err != nil {
		return nil, AsError(err)
	}
	doc["timeline"] = value
	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, revision, encoded)
	if err != nil {
		return nil, mapDomainError(err)
	}
	result := map[string]any{"canvasId": args.CanvasID, "revision": summary.Revision, "timelineUpdated": true}
	if revision != *args.ExpectedRevision {
		result["previousRevision"] = revision
	}
	return result, nil
}

func timelineSources(ctx *Context, doc map[string]any, project *editing.Project) ([]editing.SourceMeta, error) {
	currentByNode := map[string]string{}
	referencesByNode := map[string]map[string]bool{}
	allowed := map[string]bool{}
	assetForResource := map[string]string{}
	for _, raw := range canvasNodes(doc) {
		node, _ := raw.(map[string]any)
		nodeID, _ := node["id"].(string)
		ids := map[string]bool{}
		collectMediaResourceIDs(node, ids)
		referencesByNode[nodeID] = ids
		current := currentMediaResourceID(node, ids)
		metadata, _ := node["metadata"].(map[string]any)
		versions, _ := metadata["mediaVersions"].([]any)
		for id := range ids {
			allowed[id] = true
		}
		currentByNode[nodeID] = current
		if assetID, _ := metadata["assetId"].(string); current != "" && assetID != "" {
			assetForResource[current] = assetID
		}
		for _, version := range versions {
			item, _ := version.(map[string]any)
			media, _ := item["media"].(map[string]any)
			assetID, _ := media["assetId"].(string)
			if id := primaryResourceID(media); id != "" && assetID != "" && assetForResource[id] == "" {
				assetForResource[id] = assetID
			}
		}
	}
	// Direct resource references already saved in this owned document are also usable.
	var previous editing.Project
	previousClips := map[string]editing.Clip{}
	if raw, err := json.Marshal(doc["timeline"]); err == nil && json.Unmarshal(raw, &previous) == nil {
		for _, clip := range previous.Clips {
			previousClips[clip.ID] = clip
			if id, ok := editing.MediaResourceID(clip); ok {
				allowed[id] = true
				if clip.DirectMedia.AssetID != "" && assetForResource[id] == "" {
					assetForResource[id] = clip.DirectMedia.AssetID
				}
			}
		}
	}
	sources := []editing.SourceMeta{}
	seen := map[string]bool{}
	for index := range project.Clips {
		// A timeline edit can move a clip while its verified dialogue source stays attached.
		project.Clips[index].DialogueSource = nil
		if saved, ok := previousClips[project.Clips[index].ID]; ok && saved.Kind == project.Clips[index].Kind {
			project.Clips[index].DialogueSource = saved.DialogueSource
		}
		clip := project.Clips[index]
		if clip.Kind == editing.KindSubtitle {
			continue
		}
		resourceID, direct := editing.MediaResourceID(clip)
		if clip.DirectMedia != nil && !direct {
			return nil, PermissionDenied("timeline_source_not_authorized", "时间线只接受已关联的资源引用")
		}
		if clip.NodeID != "" {
			current, ok := currentByNode[clip.NodeID]
			if !ok {
				return nil, PermissionDenied("node_not_in_canvas", "时间线节点不属于当前画布")
			}
			if !direct {
				if current == "" {
					return nil, InvalidArg("timeline_resource_required", "时间线节点须明确关联一个资源")
				}
				resourceID = current
			} else if !referencesByNode[clip.NodeID][resourceID] {
				return nil, PermissionDenied("timeline_source_not_authorized", "节点与时间线资源不一致")
			}
		} else if !direct {
			return nil, InvalidArg("timeline_resource_required", "时间线片段需要节点或资源引用")
		}
		if !allowed[resourceID] {
			return nil, PermissionDenied("timeline_source_not_authorized", "不能在时间线中加入未关联的资源")
		}
		resource, err := ctx.Domain.OwnedReadyResource(ctx.UserID, resourceID)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if resource == nil {
			return nil, PreconditionFailed("timeline_source_not_ready", "时间线素材尚未就绪", nil)
		}
		assetID := assetForResource[resourceID]
		if assetID == "" {
			return nil, PreconditionFailed("timeline_asset_not_linked", "素材尚未关联素材库，请先同步", nil)
		}
		asset, err := ctx.Domain.OwnedAsset(ctx.UserID, assetID)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if asset == nil {
			return nil, PermissionDenied("timeline_asset_not_owned", "素材不属于当前工作区")
		}
		if _, linked := assets.DocumentReferencedIDs(asset.PayloadJSON, map[string]struct{}{resourceID: {}})[resourceID]; !linked {
			return nil, PermissionDenied("timeline_asset_not_linked", "素材与资源引用不一致")
		}
		kind := ""
		switch {
		case strings.HasPrefix(resource.MimeType, "video/"):
			kind = editing.KindVideo
		case strings.HasPrefix(resource.MimeType, "audio/"):
			kind = editing.KindAudio
		case strings.HasPrefix(resource.MimeType, "image/"):
			kind = editing.KindImage
		}
		if kind == "" || (clip.Kind != kind && !(clip.Kind == editing.KindAudio && kind == editing.KindVideo)) {
			return nil, InvalidArg("timeline_source_kind", "时间线片段与素材类型不匹配")
		}
		project.Clips[index].DirectMedia = &editing.DirectMedia{ID: resourceID, AssetID: assetID, Kind: kind, StorageKey: "resource:" + resourceID}
		for _, id := range []string{clip.NodeID, resourceID, "resource:" + resourceID} {
			if id != "" && !seen[id] {
				sources = append(sources, editing.SourceMeta{ID: id, Kind: kind, DurationMs: resource.DurationMs})
				seen[id] = true
			}
		}
	}
	return sources, nil
}
