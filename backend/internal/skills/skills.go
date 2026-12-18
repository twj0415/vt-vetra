package skills

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"gorm.io/gorm"
)

const (
	skillStatusEnabled       = 1
	maxSkillNameRunes        = 80
	maxSkillDescriptionRunes = 500
)

var skillCategoryLabels = map[string]string{
	"drama":     "短剧影视",
	"ecommerce": "电商营销",
	"creative":  "创意设计",
	"social":    "社媒内容",
	"others":    "其他",
}

type SkillItem struct {
	ManagedBy     string    `json:"managedBy"`
	PluginID      string    `json:"pluginId,omitempty"`
	PluginVersion string    `json:"pluginVersion,omitempty"`
	Disabled      bool      `json:"disabled"`
	SkillID       string    `json:"skillId"`
	SkillName     string    `json:"skillName"`
	Description   string    `json:"description"`
	Instruction   string    `json:"instruction,omitempty"`
	VersionID     string    `json:"versionId"`
	Version       string    `json:"version"`
	ContentHash   string    `json:"contentHash"`
	FileCount     int       `json:"fileCount"`
	TotalBytes    int64     `json:"totalBytes"`
	SourceType    string    `json:"sourceType"`
	SourceURL     string    `json:"sourceUrl,omitempty"`
	SourceRef     string    `json:"sourceRef,omitempty"`
	SourceSubdir  string    `json:"sourceSubdir,omitempty"`
	SourceCommit  string    `json:"sourceCommit,omitempty"`
	Status        int       `json:"status"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
	Tag           string    `json:"tag"`
	IsOwner       bool      `json:"isOwner"`
}

type SkillGitHubInstallRequest struct {
	URL    string `json:"url"`
	Ref    string `json:"ref"`
	Subdir string `json:"subdir"`
	Tag    string `json:"tag"`
}

type SkillCategory struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type SkillListRequest struct {
	Page     int
	PageSize int
	Search   string
	Tag      string
}

type SkillList struct {
	Skills     []SkillItem     `json:"skills"`
	TotalCount int64           `json:"totalCount"`
	HasMore    bool            `json:"hasMore"`
	NextOffset int             `json:"nextOffset"`
	Page       int             `json:"page"`
	PageSize   int             `json:"pageSize"`
	Categories []SkillCategory `json:"categories"`
}

type SkillMutationRequest struct {
	SkillName   string `json:"skillName"`
	Description string `json:"description"`
	Instruction string `json:"instruction"`
	Tag         string `json:"tag"`
}

func (s *Service) Skills(userID string, req SkillListRequest) (*SkillList, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, kernel.Forbidden("无法读取当前工作区技能")
	}
	req = normalizeSkillListRequest(req)
	rows, total, err := s.repo.Skills(repository.SkillListFilter{
		UserID: userID,
		Search: req.Search,
		Tag:    req.Tag,
		Limit:  req.PageSize,
		Offset: (req.Page - 1) * req.PageSize,
	})
	if err != nil {
		return nil, err
	}
	items, err := s.skillItems(userID, rows, false)
	if err != nil {
		return nil, err
	}
	nextOffset := req.Page * req.PageSize
	if int64(nextOffset) >= total {
		nextOffset = 0
	}
	return &SkillList{
		Skills:     items,
		TotalCount: total,
		HasMore:    int64(req.Page*req.PageSize) < total,
		NextOffset: nextOffset,
		Page:       req.Page,
		PageSize:   req.PageSize,
		Categories: skillCategories(),
	}, nil
}

func (s *Service) AvailableSkills(userID string) ([]SkillItem, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, kernel.Forbidden("无法读取当前工作区技能")
	}
	rows, _, err := s.repo.Skills(repository.SkillListFilter{UserID: userID, Limit: -1})
	if err != nil {
		return nil, err
	}
	return s.skillItems(userID, rows, false)
}

func (s *Service) SkillDetail(userID string, id string) (*SkillItem, error) {
	skill, err := s.visibleSkill(userID, id)
	if err != nil {
		return nil, err
	}
	items, err := s.skillItems(userID, []model.Skill{*skill}, true)
	if err != nil {
		return nil, err
	}
	return &items[0], nil
}

func (s *Service) CreateSkill(userID string, req SkillMutationRequest) (*SkillItem, error) {
	normalized, err := normalizeSkillMutationRequest(req, true)
	if err != nil {
		return nil, err
	}
	return s.createSingleMarkdownSkill(userID, normalized)
}

func (s *Service) UpdateSkill(userID string, id string, req SkillMutationRequest) (*SkillItem, error) {
	skill, err := s.ownedSkill(userID, id)
	if err != nil {
		return nil, err
	}
	requireInstruction := skill.SourceType == "markdown" || skill.SourceType == "builtin" || skill.SourceType == ""
	normalized, err := normalizeSkillMutationRequest(req, requireInstruction)
	if err != nil {
		return nil, err
	}
	skill.Name = normalized.SkillName
	skill.Description = normalized.Description
	skill.Tag = normalized.Tag
	if skill.SourceType == "markdown" || skill.SourceType == "builtin" || skill.SourceType == "" {
		if err := s.updateSingleMarkdownSkill(skill, normalized); err != nil {
			return nil, err
		}
	} else if err := s.repo.SaveSkill(skill); err != nil {
		return nil, err
	}
	return s.SkillDetail(userID, skill.ID)
}

func (s *Service) DeleteSkill(userID string, id string) error {
	skill, err := s.ownedSkill(userID, id)
	if err != nil {
		return err
	}
	// Keep immutable packages for existing round pins; remove only discovery.
	return s.repo.DB().Transaction(func(tx *gorm.DB) error {
		if err := tx.Delete(&model.UserSkillPreference{}, "skill_id = ?", id).Error; err != nil {
			return err
		}
		return tx.Model(skill).Update("status", 0).Error
	})
}

func (s *Service) skillItems(userID string, skills []model.Skill, includeInstruction bool) ([]SkillItem, error) {
	items := make([]SkillItem, 0, len(skills))
	preferences := []model.UserSkillPreference{}
	if err := s.repo.DB().Where("user_id = ?", userID).Find(&preferences).Error; err != nil {
		return nil, err
	}
	disabled := map[string]bool{}
	for _, p := range preferences {
		disabled[p.SkillID] = p.Disabled
	}
	for _, skill := range skills {
		instruction := ""
		if includeInstruction {
			instruction = skill.Instruction
		}
		items = append(items, SkillItem{
			ManagedBy: skillMaintainer(skill), PluginID: skill.PluginID, PluginVersion: skill.PluginVersion, Disabled: disabled[skill.ID],
			SkillID: skill.ID, SkillName: skill.Name, Description: skill.Description, Instruction: instruction,
			VersionID: skill.CurrentVersionID, Version: skill.VersionLabel, ContentHash: skill.ContentHash, FileCount: skill.FileCount, TotalBytes: skill.TotalBytes,
			SourceType: skill.SourceType, Status: skill.Status, CreatedAt: skill.CreatedAt, UpdatedAt: skill.UpdatedAt,
			SourceURL: skill.SourceURL, SourceRef: skill.SourceRef, SourceSubdir: skill.SourceSubdir, SourceCommit: skill.SourceCommit,
			Tag: skill.Tag, IsOwner: skill.OwnerID == userID && skill.SourceType != "builtin" && skill.ManagedBy != "plugin",
		})
	}
	return items, nil
}

// 所有技能文件与正文读取共用归属边界；内置技能可用，用户技能仅限当前工作区。
func (s *Service) visibleSkill(userID string, id string) (*model.Skill, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, kernel.Forbidden("无法读取当前工作区技能")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, kernel.BadAuthRequest("技能 ID 不能为空")
	}
	skill, err := s.repo.Skill(id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, kernel.BadAuthRequest("技能不存在或已删除")
	}
	if err != nil {
		return nil, err
	}
	if skill.SourceType != "builtin" && skill.ManagedBy != "plugin" && skill.OwnerID != userID {
		return nil, kernel.Forbidden("无法访问其他工作区的技能")
	}
	return skill, nil
}

func (s *Service) ownedSkill(userID string, id string) (*model.Skill, error) {
	skill, err := s.visibleSkill(userID, id)
	if err != nil {
		return nil, err
	}
	if skill.SourceType == "builtin" || skill.ManagedBy == "plugin" || skill.OwnerID != userID {
		return nil, kernel.Forbidden("只能修改或删除当前工作区创建或导入的技能")
	}
	return skill, nil
}

func normalizeSkillListRequest(req SkillListRequest) SkillListRequest {
	if req.Page <= 0 {
		req.Page = 1
	}
	if req.PageSize <= 0 {
		req.PageSize = 20
	}
	if req.PageSize > 80 {
		req.PageSize = 80
	}
	req.Search = strings.TrimSpace(req.Search)
	req.Tag = strings.TrimSpace(req.Tag)
	if req.Tag != "" {
		if _, ok := skillCategoryLabels[req.Tag]; !ok {
			req.Tag = ""
		}
	}
	return req
}

func normalizeSkillMutationRequest(req SkillMutationRequest, requireInstruction bool) (SkillMutationRequest, error) {
	req.SkillName = strings.TrimSpace(req.SkillName)
	req.Description = strings.TrimSpace(req.Description)
	req.Instruction = strings.TrimSpace(req.Instruction)
	req.Tag = strings.TrimSpace(req.Tag)
	if req.SkillName == "" || utf8.RuneCountInString(req.SkillName) > maxSkillNameRunes {
		return req, kernel.BadAuthRequest("技能名称必须为 1-80 个字符")
	}
	if req.Description == "" || utf8.RuneCountInString(req.Description) > maxSkillDescriptionRunes {
		return req, kernel.BadAuthRequest("技能简介必须为 1-500 个字符")
	}
	if (requireInstruction && req.Instruction == "") || utf8.RuneCountInString(req.Instruction) > 100000 {
		return req, kernel.BadAuthRequest("技能指令必须为 1-100000 个字符")
	}
	if _, ok := skillCategoryLabels[req.Tag]; !ok {
		return req, kernel.BadAuthRequest("请选择有效的技能分类")
	}
	return req, nil
}

func skillCategories() []SkillCategory {
	return []SkillCategory{
		{Value: "drama", Label: skillCategoryLabels["drama"]},
		{Value: "ecommerce", Label: skillCategoryLabels["ecommerce"]},
		{Value: "creative", Label: skillCategoryLabels["creative"]},
		{Value: "social", Label: skillCategoryLabels["social"]},
		{Value: "others", Label: skillCategoryLabels["others"]},
	}
}
