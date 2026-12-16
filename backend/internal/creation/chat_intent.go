package creation

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"strings"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/contextcontract"
	"infinite-canvas/backend/internal/model"
)

type ChatGenerationReference struct {
	ResourceID string `json:"resourceId"`
	Role       string `json:"role"`
}

// ChatGenerationIntent freezes reference roles alongside the editable draft.
type ChatGenerationIntent struct {
	Operation  string                    `json:"operation"`
	References []ChatGenerationReference `json:"references"`
}

func (s *Service) chatDraftReferences(userID string, draft ChatDraft) (map[string]*model.Resource, error) {
	resources := make(map[string]*model.Resource, len(draft.References))
	if len(draft.References) > contextcontract.ReferenceLimit(draft.Kind) {
		return nil, kernel.BadAuthRequest("参考素材数量超过限制")
	}
	for _, id := range draft.References {
		if id == "" || strings.TrimSpace(id) != id || resources[id] != nil {
			return nil, kernel.BadAuthRequest("参考素材 ID 缺失或重复")
		}
		resource, err := s.repo.ResourceForUser(userID, id)
		if err != nil {
			return nil, MapError(err)
		}
		if resource.Status != model.ResourceStatusReady {
			return nil, kernel.BadAuthRequest("参考素材尚未就绪")
		}
		kind := chatResourceKind(resource)
		if kind == "" || (draft.Kind == "image" && kind != "image") {
			return nil, kernel.BadAuthRequest("参考素材类型不适用于当前生成任务")
		}
		resources[id] = resource
	}
	intent := draft.Intent
	if intent == nil {
		return resources, nil
	}
	if len(intent.References) != len(draft.References) {
		return nil, kernel.BadAuthRequest("生成意图与草稿参考素材不一致")
	}
	roles := map[string]int{}
	for i, ref := range intent.References {
		if ref.ResourceID != draft.References[i] {
			return nil, kernel.BadAuthRequest("生成意图与草稿参考素材顺序不一致")
		}
		kind := "image"
		switch ref.Role {
		case "edit-target", "identity", "style", "composition", "first-frame", "last-frame":
		case "motion":
			kind = "video"
		case "audio":
			kind = "audio"
		default:
			return nil, kernel.BadAuthRequest("参考素材用途无效")
		}
		if kind != chatResourceKind(resources[ref.ResourceID]) {
			return nil, kernel.BadAuthRequest("参考素材类型与用途不一致")
		}
		roles[ref.Role]++
	}
	if roles["first-frame"] > 1 || roles["last-frame"] > 1 || (draft.Kind == "image" && roles["first-frame"]+roles["last-frame"] != 0) {
		return nil, kernel.BadAuthRequest("首尾帧用途或数量无效")
	}
	switch intent.Operation {
	case "create":
		if len(intent.References) != 0 {
			return nil, kernel.BadAuthRequest("全新生成不能携带参考素材")
		}
	case "edit":
		if draft.Kind != "image" || roles["edit-target"] != 1 {
			return nil, kernel.BadAuthRequest("图片修改必须明确一个修改对象")
		}
	case "reference":
		if len(intent.References) == 0 || roles["edit-target"] != 0 {
			return nil, kernel.BadAuthRequest("参考生成必须明确参考素材用途")
		}
	default:
		return nil, kernel.BadAuthRequest("生成意图无效")
	}
	return resources, nil
}

func chatResourceKind(resource *model.Resource) string {
	mediaType, _, err := mime.ParseMediaType(resource.MimeType)
	if err != nil {
		return ""
	}
	kind, _, _ := strings.Cut(mediaType, "/")
	if kind != "image" && kind != "video" && kind != "audio" {
		return ""
	}
	return kind
}

func (s *Service) validateChatRequestReferences(userID string, draft ChatDraft, input map[string]any) error {
	resources, err := s.chatDraftReferences(userID, draft)
	if err != nil {
		return err
	}
	metadata := map[string]any{}
	if rawMetadata, ok := input["metadata"]; ok {
		var valid bool
		metadata, valid = rawMetadata.(map[string]any)
		if !valid {
			return kernel.BadAuthRequest("生成请求元数据格式无效")
		}
	}
	rawIntent, hasIntent := metadata["generationIntent"]
	if hasIntent != (draft.Intent != nil) {
		return Conflict("生成意图与当前草稿不同")
	}
	if hasIntent {
		raw, err := json.Marshal(rawIntent)
		if err != nil {
			return kernel.BadAuthRequest("生成意图格式无效")
		}
		var intent *ChatGenerationIntent
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&intent) != nil || decoder.Decode(&struct{}{}) != io.EOF || intent == nil || intent.Operation != draft.Intent.Operation || len(intent.References) != len(draft.Intent.References) {
			return Conflict("生成意图与当前草稿不同")
		}
		for i, ref := range intent.References {
			if ref != draft.Intent.References[i] {
				return Conflict("参考素材用途与当前草稿不同")
			}
		}
	}
	mediaByResource := map[string]map[string]any{}
	for _, group := range []struct{ key, kind string }{{"referenceImages", "image"}, {"referenceVideos", "video"}, {"referenceAudios", "audio"}} {
		expected := []string{}
		for _, id := range draft.References {
			if chatResourceKind(resources[id]) == group.kind {
				expected = append(expected, id)
			}
		}
		var list []any
		if raw := input[group.key]; raw != nil {
			var ok bool
			list, ok = raw.([]any)
			if !ok {
				return kernel.BadAuthRequest("参考素材列表格式无效")
			}
		}
		if len(list) != len(expected) {
			return Conflict("参考素材与当前草稿不同")
		}
		for i, raw := range list {
			media, ok := raw.(map[string]any)
			if !ok || media["storageKey"] != "resource:"+expected[i] {
				return Conflict("参考素材顺序或类型与当前草稿不同")
			}
			resource := resources[expected[i]]
			delete(media, "url")
			delete(media, "dataUrl")
			media["type"], media["bytes"], media["durationMs"] = resource.MimeType, resource.Size, resource.DurationMs
			mediaByResource[expected[i]] = media
		}
	}
	if draft.Intent != nil {
		for role, key := range map[string]string{"first-frame": "videoStartFrameNodeId", "last-frame": "videoEndFrameNodeId"} {
			var expected any
			for _, ref := range draft.Intent.References {
				if ref.Role == role {
					id, ok := mediaByResource[ref.ResourceID]["id"].(string)
					if !ok || strings.TrimSpace(id) == "" {
						return kernel.BadAuthRequest("首尾帧标识无效")
					}
					expected = id
				}
			}
			if metadata[key] != expected {
				return Conflict("首尾帧与当前草稿用途不同")
			}
		}
	}
	return nil
}
