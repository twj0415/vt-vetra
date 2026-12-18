package creation

import (
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/contextcontract"
	"infinite-canvas/backend/internal/kernel"
)

var referenceGroups = map[string]string{"image": "referenceImages", "video": "referenceVideos", "audio": "referenceAudios"}

// AutoGeneration builds the generation command from a settled preparation turn
// and its frozen request template. It produces exactly what the UI would have
// sent, so GenerateChat applies the same frozen-context checks to it.
func (s *Service) AutoGeneration(userID, conversationID, turnID string, envelope contextcontract.Envelope) (ChatGeneration, error) {
	result, template := envelope.Result, envelope.Input.Template
	if result == nil || result.Status != "ready" || template == nil {
		return ChatGeneration{}, kernel.BadAuthRequest("生成准备尚未完成或缺少请求模板")
	}
	draft := ChatDraft{ConversationID: conversationID, Kind: envelope.Input.Kind, Model: envelope.Input.Preferences.Model,
		Count: envelope.Input.Preferences.Count, Options: envelope.Input.Preferences.Options,
		// An empty, non-nil reference list hashes like the UI's draft, so a UI
		// submission over a draft Go left behind converges on the same run.
		Intent: &ChatGenerationIntent{Operation: result.Operation, References: []ChatGenerationReference{}}}
	for _, ref := range result.References {
		draft.References = append(draft.References, ref.ResourceID)
		draft.Intent.References = append(draft.Intent.References, ChatGenerationReference{ResourceID: ref.ResourceID, Role: ref.Role})
	}
	resources, err := s.chatDraftReferences(userID, draft)
	if err != nil {
		return ChatGeneration{}, err
	}
	kinds := map[string]string{}
	for id, resource := range resources {
		kinds[id] = chatResourceKind(resource)
	}
	draft.Prompt = contextcontract.ExecutionPrompt(*result, kinds)

	input, err := cloneMap(template.Input)
	if err != nil {
		return ChatGeneration{}, err
	}
	input["prompt"] = draft.Prompt
	metadata, _ := input["metadata"].(map[string]any)
	if metadata == nil {
		metadata = map[string]any{}
	}
	metadata["source"], metadata["conversationId"] = "creation-chat", conversationID
	metadata["generationIntent"] = map[string]any{"operation": draft.Intent.Operation, "references": draft.Intent.References}
	delete(metadata, "videoStartFrameNodeId")
	delete(metadata, "videoEndFrameNodeId")
	groups := map[string][]any{}
	identities := map[string]contextcontract.MediaRef{}
	for _, item := range envelope.Input.Media {
		identities[item.ResourceID] = item
	}
	for _, ref := range result.References {
		resource := resources[ref.ResourceID]
		kind := kinds[ref.ResourceID]
		// Same id and name as the UI's request, so both submissions of one
		// request identity hash alike.
		identity := identities[ref.ResourceID]
		mediaID := identity.AssetID
		if mediaID == "" {
			mediaID = ref.ResourceID
		}
		media := map[string]any{"id": mediaID, "name": identity.Name, "type": resource.MimeType, "storageKey": "resource:" + ref.ResourceID, "url": "", "bytes": resource.Size}
		if kind == "image" {
			media["dataUrl"] = ""
		}
		if resource.DurationMs > 0 {
			media["durationMs"] = resource.DurationMs
		}
		groups[referenceGroups[kind]] = append(groups[referenceGroups[kind]], media)
		if draft.Kind == "video" && ref.Role == "first-frame" {
			metadata["videoStartFrameNodeId"] = mediaID
		}
		if draft.Kind == "video" && ref.Role == "last-frame" {
			metadata["videoEndFrameNodeId"] = mediaID
		}
	}
	for _, key := range referenceGroups {
		input[key] = groups[key]
		if groups[key] == nil {
			input[key] = []any{}
		}
	}
	input["metadata"] = metadata
	operation := template.Operation
	if draft.Kind == "video" {
		var selection contextcontract.VideoSelection
		if raw := draft.Options["videoIntent"]; raw != "" {
			if json.Unmarshal([]byte(raw), &selection) != nil {
				return ChatGeneration{}, kernel.BadAuthRequest("视频模式无效")
			}
		}
		images, videos, audios := len(groups["referenceImages"]), len(groups["referenceVideos"]), len(groups["referenceAudios"])
		operation = videoOperation(images, videos, audios, stringValue(metadata["videoEditOperation"]))
		if selection.Mode != "" {
			operation = selection.Mode
			metadata["videoMode"] = selection.Mode
			if operation == "reference_to_video" && images+videos == 0 && audios > 0 {
				operation = "audio_to_video"
			}
		}
		metadata["videoEditOperation"] = operation
		if len(selection.Muted) > 0 {
			metadata["videoMutedInputs"] = selection.Muted
		}
	}
	return ChatGeneration{ClientRequestID: envelope.Input.Preferences.RequestID, OriginTurnID: turnID, Draft: draft,
		Request: TaskRequest{Type: template.Type, Operation: operation, Prompt: draft.Prompt, Provider: template.Provider,
			Model: template.Model, LogicalModelID: template.LogicalModelID, Input: input}}, nil
}

// videoOperation mirrors web/src/lib/model-selection.ts resolveVideoOperation.
func videoOperation(images, videos, audios int, stored string) string {
	switch {
	case stored == "reference_to_video" && images+videos+audios > 0, stored == "extend" && videos > 0:
		return stored
	case stored != "" && !strings.Contains(" text_to_video image_to_video audio_to_video extend reference_to_video ", " "+stored+" "):
		return stored
	case videos > 0 || images > 2:
		return "reference_to_video"
	case images > 0:
		return "image_to_video"
	case audios > 0:
		return "audio_to_video"
	}
	return "text_to_video"
}

func cloneMap(value map[string]any) (map[string]any, error) {
	if value == nil {
		return map[string]any{}, nil
	}
	cloned, err := cloneJSON(value)
	return cloned, err
}
