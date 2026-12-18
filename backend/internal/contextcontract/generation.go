// Package contextcontract defines the private, frozen handoff from the assistant
// host to generation. It contains no provider credentials or media URLs.
package contextcontract

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

type Preferences struct {
	RequestID                 string            `json:"requestId"`
	Model                     string            `json:"model"`
	Count                     int               `json:"count"`
	Options                   map[string]string `json:"options"`
	ImageSizeManuallySelected bool              `json:"imageSizeManuallySelected,omitempty"`
}

const (
	// StatusNotGeneration marks a message sent in image or video mode that is
	// not a generation request; the preparation replies in text instead.
	StatusNotGeneration = "not_generation"
	// NotGenerationReplyMaxBytes bounds the reply; the host caps it at 8000 characters.
	NotGenerationReplyMaxBytes = 32000
)

type Input struct {
	Kind        string      `json:"kind"`
	RawPrompt   string      `json:"rawPrompt"`
	Preferences Preferences `json:"preferences"`
	// Template is the credential-free generation request assembled by the UI at
	// send time, without references. Go completes it from the frozen result and
	// submits on its own, so a closed page cannot strand a prepared request.
	Template *Template `json:"template,omitempty"`
	// Media is the display identity of each attachment sent with the request.
	// Go names reference media with it exactly as the UI does.
	Media []MediaRef `json:"media,omitempty"`
}

// MediaRef identifies one attachment the way the UI's generation request does:
// media id is the asset ID when present, otherwise the resource ID.
type MediaRef struct {
	ResourceID string `json:"resourceId"`
	AssetID    string `json:"assetId,omitempty"`
	Name       string `json:"name,omitempty"`
}

// Template mirrors the creation task request; secrets are stripped by the
// creation task policy allowlist before anything is persisted or executed.
type Template struct {
	Type           string         `json:"type"`
	Operation      string         `json:"operation"`
	Provider       string         `json:"provider,omitempty"`
	Model          string         `json:"model"`
	LogicalModelID string         `json:"logicalModelId,omitempty"`
	Input          map[string]any `json:"input"`
}

var templateSecretKeys = []string{"apiKey", "secretKey", "headers", "baseUrl"}

// ScrubTemplate removes any credential-bearing fields before the template is frozen.
func ScrubTemplate(t *Template) {
	if t == nil || t.Input == nil {
		return
	}
	if config, ok := t.Input["config"].(map[string]any); ok {
		for _, key := range templateSecretKeys {
			delete(config, key)
		}
	}
}

type Constraint struct {
	TurnID string `json:"turnId"`
	Text   string `json:"text"`
}

type Reference struct {
	ResourceID string `json:"resourceId"`
	Role       string `json:"role"`
}

type VideoSelection struct {
	Mode  string   `json:"videoMode"`
	First string   `json:"videoStartFrameNodeId"`
	Last  string   `json:"videoEndFrameNodeId"`
	Muted []string `json:"videoMutedInputs"`
}

// Apply the user's roles before freezing the result. Only references selected
// by preparation may be rebound, never introduce additional resources here.
func (e Envelope) BindVideoSelection(result *Result) error {
	raw := e.Input.Preferences.Options["videoIntent"]
	if e.Input.Kind != "video" || result.Status != "ready" || raw == "" {
		return nil
	}
	var selection VideoSelection
	invalid := errors.New("视频素材与所选模式不一致，请重新绑定")
	if json.Unmarshal([]byte(raw), &selection) != nil {
		return invalid
	}
	switch selection.Mode {
	case "":
		return nil
	case "text_to_video":
		if len(result.References) != 0 {
			return invalid
		}
		return nil
	case "image_to_video", "reference_to_video":
		if len(result.References) == 0 {
			return invalid
		}
	default:
		return invalid
	}
	if len(result.References) != len(e.Input.Media) {
		return invalid
	}
	byResource := make(map[string]Reference, len(result.References))
	for _, ref := range result.References {
		byResource[ref.ResourceID] = ref
	}
	matchedFirst, matchedLast := selection.First == "", selection.Last == ""
	images := 0
	for i, media := range e.Input.Media {
		ref, ok := byResource[media.ResourceID]
		if !ok {
			return invalid
		}
		delete(byResource, media.ResourceID)
		result.References[i] = ref
		if ref.Role == "motion" || ref.Role == "audio" {
			continue
		}
		id := media.AssetID
		if id == "" {
			id = ref.ResourceID
		}
		images++
		switch {
		case id == selection.First:
			result.References[i].Role, matchedFirst = "first-frame", true
		case id == selection.Last:
			result.References[i].Role, matchedLast = "last-frame", true
		case selection.Mode == "image_to_video":
			return invalid
		case ref.Role == "first-frame" || ref.Role == "last-frame":
			result.References[i].Role = "composition"
		}
	}
	if !matchedFirst || !matchedLast || selection.Mode == "image_to_video" && images == 0 {
		return invalid
	}
	return nil
}

type Result struct {
	ContextSnapshot *Snapshot `json:"contextSnapshot,omitempty"`
	SchemaVersion   int       `json:"schemaVersion,omitempty"`
	Status          string    `json:"status"`
	RawPrompt       string    `json:"rawPrompt,omitempty"`
	Prompt          string    `json:"prompt,omitempty"`
	HistoryRevision string    `json:"historyRevision,omitempty"`
	Operation       string    `json:"operation,omitempty"`
	Question        string    `json:"question,omitempty"`
	// Reply answers a message that is not a generation request (status
	// not_generation); nothing is generated for it.
	Reply       string       `json:"reply,omitempty"`
	Constraints []Constraint `json:"constraints,omitempty"`
	References  []Reference  `json:"references,omitempty"`
}

// BasePrompt is the description sent to the model before reference role lines.
func (r Result) BasePrompt() string {
	return r.Prompt
}

type Envelope struct {
	Input  Input   `json:"input"`
	Result *Result `json:"result,omitempty"`
}

var skillTag = regexp.MustCompile(`@\[skill:[^\]]+\]`)

var allowedOptionKeys = map[string]struct{}{
	"generationParameters": {},
	"videoIntent":          {},
	"size":                 {}, "quality": {}, "transparentBackground": {}, "videoSeconds": {}, "vquality": {},
	"videoGenerateAudio": {}, "videoWatermark": {}, "videoArkPrivateAssetUpload": {},
	"seedreamMode": {}, "seedreamMaxImages": {}, "seedreamOutputFormat": {}, "seedreamOptimize": {}, "seedreamWatermark": {},
	"imageOutputFormat": {}, "gifFrameCount": {}, "gifFrameDurationMs": {},
}

func IsAllowedOption(key string) bool {
	_, ok := allowedOptionKeys[key]
	return ok
}

func ReferenceLimit(kind string) int {
	if kind == "video" {
		return 70
	}
	return 16
}

// Options is the credential-free execution option allowlist, shared with the web composer.
func Options(config map[string]any) map[string]string {
	result := map[string]string{}
	for key := range allowedOptionKeys {
		if value, ok := config[key]; ok && value != nil {
			result[key] = fmt.Sprint(value)
		}
	}
	return result
}

func UserPrompt(text string) string { return skillTag.ReplaceAllString(text, "") }

func Compile(raw string, constraints []Constraint) string {
	parts := []string{strings.TrimSpace(raw)}
	for _, item := range constraints {
		parts = append(parts, "[继承的用户约束] "+item.Text)
	}
	return strings.Join(parts, "\n")
}

func (e Envelope) ValidateResult(result Result) error {
	invalid := errors.New("生成上下文与原始准备请求不一致")
	if result.ContextSnapshot != nil {
		if err := result.ContextSnapshot.Validate("", ""); err != nil {
			return invalid
		}
	}
	if (e.Input.Kind != "image" && e.Input.Kind != "video") || e.Input.Preferences.RequestID == "" || e.Input.Preferences.Model == "" || e.Input.Preferences.Count < 1 || e.Input.Preferences.Count > 15 {
		return invalid
	}
	if result.Status == "needs_clarification" {
		if strings.TrimSpace(result.Question) == "" || len(result.Question) > 16000 || result.Reply != "" || result.Prompt != "" || len(result.References) != 0 || len(result.Constraints) != 0 {
			return invalid
		}
		return nil
	}
	if result.Status == StatusNotGeneration {
		if strings.TrimSpace(result.Reply) == "" || len(result.Reply) > NotGenerationReplyMaxBytes || result.Question != "" || result.Prompt != "" || result.Operation != "" || len(result.References) != 0 || len(result.Constraints) != 0 {
			return invalid
		}
		return nil
	}
	if result.SchemaVersion != 1 || result.Status != "ready" || result.Question != "" || result.Reply != "" || result.RawPrompt != e.Input.RawPrompt || result.HistoryRevision == "" || len(result.HistoryRevision) > 128 || len(result.Constraints) > 32 || len(result.References) > ReferenceLimit(e.Input.Kind) || result.Prompt != Compile(result.RawPrompt, result.Constraints) || len(result.Prompt) > 24000 || strings.TrimSpace(result.Prompt) == "" {
		return invalid
	}
	seen := map[Constraint]bool{}
	if result.ContextSnapshot != nil {
		if _, err := result.ContextSnapshot.SourceTurns(result.Constraints); err != nil {
			return invalid
		}
	}
	for _, item := range result.Constraints {
		if item.TurnID == "" || strings.TrimSpace(item.Text) == "" || seen[item] {
			return invalid
		}
		seen[item] = true
	}
	if result.Operation != "create" && result.Operation != "edit" && result.Operation != "reference" {
		return invalid
	}
	resources := map[string]bool{}
	roles := map[string]int{}
	for _, reference := range result.References {
		if strings.TrimSpace(reference.ResourceID) == "" || resources[reference.ResourceID] {
			return invalid
		}
		resources[reference.ResourceID] = true
		switch reference.Role {
		case "edit-target", "identity", "style", "composition", "first-frame", "last-frame", "motion", "audio":
			roles[reference.Role]++
		default:
			return invalid
		}
		if e.Input.Kind == "image" && (reference.Role == "first-frame" || reference.Role == "last-frame") {
			return invalid
		}
	}
	if roles["edit-target"] > 1 || roles["first-frame"] > 1 || roles["last-frame"] > 1 {
		return invalid
	}
	switch result.Operation {
	case "create":
		if len(result.References) != 0 {
			return invalid
		}
	case "edit":
		if e.Input.Kind != "image" || roles["edit-target"] != 1 {
			return invalid
		}
	case "reference":
		if len(result.References) == 0 || roles["edit-target"] != 0 {
			return invalid
		}
	}
	return nil
}

func Decode(raw string) (Envelope, error) {
	var e Envelope
	err := json.Unmarshal([]byte(raw), &e)
	return e, err
}

// ExecutionPrompt uses the same ordered role descriptions as the composer.
func ExecutionPrompt(result Result, kinds map[string]string) string {
	labels := map[string]string{"edit-target": "修改对象，保留未要求修改的内容", "identity": "主体一致性参考", "style": "风格参考", "composition": "构图参考", "first-frame": "首帧", "last-frame": "尾帧", "motion": "动作参考", "audio": "声音参考"}
	names := map[string]string{"image": "图片", "video": "视频", "audio": "音频", "file": "文档"}
	counts := map[string]int{}
	parts := []string{strings.TrimSpace(result.BasePrompt())}
	for _, ref := range result.References {
		kind := kinds[ref.ResourceID]
		counts[kind]++
		parts = append(parts, names[kind]+strconv.Itoa(counts[kind])+"："+labels[ref.Role])
	}
	return strings.Join(parts, "\n")
}
