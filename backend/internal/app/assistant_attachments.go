package app

import (
	"errors"
	"math"
	"strings"

	"infinite-canvas/backend/internal/contextcontract"
	"infinite-canvas/backend/internal/operations"
)

type AssistantAttachment struct {
	ResourceID string   `json:"resourceId"`
	Kind       string   `json:"kind"`
	Name       string   `json:"name"`
	MimeType   string   `json:"mimeType"`
	Bytes      int64    `json:"bytes"`
	Width      int      `json:"width,omitempty"`
	Height     int      `json:"height,omitempty"`
	DurationMs int64    `json:"durationMs,omitempty"`
	Purpose    string   `json:"purpose"`
	Start      *float64 `json:"start,omitempty"`
	End        *float64 `json:"end,omitempty"`
	NodeID     string   `json:"nodeId,omitempty"`
	AssetID    string   `json:"assetId,omitempty"`
}

// CanonicalAssistantAttachments preserves user intent while trusting stored media facts.
func (s *Service) CanonicalAssistantAttachments(userID, canvasID string, items []AssistantAttachment) ([]AssistantAttachment, error) {
	return s.CanonicalGenerationAttachments(userID, canvasID, items, "")
}

func (s *Service) CanonicalGenerationAttachments(userID, canvasID string, items []AssistantAttachment, kind string) ([]AssistantAttachment, error) {
	if err := s.validateAttachments(userID, canvasID, items, kind); err != nil {
		return nil, err
	}
	result := append([]AssistantAttachment{}, items...)
	for i := range result {
		resource, err := s.repo.ResourceForUser(userID, result[i].ResourceID)
		if err != nil {
			return nil, err
		}
		result[i].MimeType, result[i].Bytes, result[i].Width, result[i].Height, result[i].DurationMs = resource.MimeType, resource.Size, resource.Width, resource.Height, resource.DurationMs
	}
	return result, nil
}

func (s *Service) ValidateAssistantAttachments(userID, canvasID string, items []AssistantAttachment) error {
	return s.validateAttachments(userID, canvasID, items, "")
}

func (s *Service) validateAttachments(userID, canvasID string, items []AssistantAttachment, kind string) error {
	if len(items) > contextcontract.ReferenceLimit(kind) {
		if kind == "video" {
			return BadAuthRequest("视频生成最多添加 70 个素材")
		}
		return BadAuthRequest("一次最多添加 16 个素材")
	}
	purposes := map[string]bool{"analysis": true, "character": true, "scene": true, "style": true, "motion": true, "first-frame": true, "last-frame": true, "rhythm": true, "sound": true}
	for _, a := range items {
		if a.ResourceID == "" || !purposes[a.Purpose] || len(a.Name) > 512 {
			return BadAuthRequest("素材信息不完整")
		}
		if a.Kind != "image" && a.Kind != "video" && a.Kind != "audio" && a.Kind != "file" {
			return BadAuthRequest("不支持的素材类型")
		}
		for _, n := range []*float64{a.Start, a.End} {
			if n != nil && (math.IsNaN(*n) || math.IsInf(*n, 0) || *n < 0 || *n > 86400) {
				return BadAuthRequest("素材片段时间无效")
			}
		}
		if a.Start != nil && a.End != nil && *a.End <= *a.Start {
			return BadAuthRequest("片段结束时间必须晚于开始时间")
		}
		mime, err := operations.ValidateMediaReference(s.BindDomain(nil), userID, canvasID, a.NodeID, a.AssetID, a.ResourceID)
		if err != nil {
			var opErr *operations.Error
			if errors.As(err, &opErr) && opErr.Code != operations.CodeInternal {
				status := operations.HTTPStatus(opErr.Code)
				return &AppError{Status: status, Code: status, Reason: ErrorReason(opErr.Reason), Message: opErr.Message, Cause: err}
			}
			return err
		}
		if a.Kind == "file" {
			if a.Purpose != "analysis" || a.Start != nil || a.End != nil || strings.HasPrefix(mime, "image/") || strings.HasPrefix(mime, "video/") || strings.HasPrefix(mime, "audio/") {
				return BadAuthRequest("文档只能作为文本分析参考")
			}
		} else if !strings.HasPrefix(mime, a.Kind+"/") {
			return BadAuthRequest("素材类型与实际文件不一致")
		}
	}
	return nil
}
