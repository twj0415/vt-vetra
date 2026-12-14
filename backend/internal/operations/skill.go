package operations

import (
	"encoding/json"
	"infinite-canvas/backend/internal/skills"
	"unicode/utf8"
)

type SkillResources interface {
	AgentSkillVersion(string, skills.Pin) (*skills.AgentResource, error)
	AgentSkillFile(string, skills.Pin, string) (*skills.AgentFile, error)
}

type skillReadRecorder interface {
	RecordAgentSkillRead(userID, turnID string, pin skills.Pin) error
}

func recordSkillRead(ctx *Context, pin skills.Pin) error {
	if ctx.TurnID == "" {
		return nil
	}
	port, ok := ctx.Domain.(skillReadRecorder)
	if !ok {
		return PreconditionFailed("skill_pin_unavailable", "技能版本记录不可用", nil)
	}
	return mapDomainError(port.RecordAgentSkillRead(ctx.UserID, ctx.TurnID, pin))
}

// SkillCatalog lists the caller's installed skills at their current versions.
type SkillCatalog interface {
	AgentSkillCatalog(string) ([]skills.AgentCatalogItem, error)
}

type availableSkillCatalog interface {
	AgentAvailableSkillCatalog(string) ([]skills.AgentCatalogItem, error)
}

// SkillCatalogLimit and SkillDescriptionLimit keep the advertised catalog
// bounded; the full instructions are loaded only on demand.
const (
	SkillCatalogLimit     = 50
	SkillDescriptionLimit = 300
)

func truncateSkillDescription(value string) string {
	if utf8.RuneCountInString(value) <= SkillDescriptionLimit {
		return value
	}
	runes := []rune(value)
	return string(runes[:SkillDescriptionLimit]) + "…"
}

func registerSkillOps(r *Registry) {
	r.Register(Op{AssistantCanvas: true, ID: "skill.catalog", Summary: "列出当前用户常用技能的名称、说明和当前版本；不含正文", ReadOnly: true, Scope: ScopeWorkspaceRead,
		Params: json.RawMessage(`{"type":"object","properties":{"available":{"type":"boolean"}},"additionalProperties":false}`),
		Handler: func(ctx *Context, raw json.RawMessage) (any, error) {
			var args struct {
				Available bool `json:"available"`
			}
			if err := decodeParams(raw, &args); err != nil {
				return nil, err
			}
			port, ok := ctx.Domain.(SkillCatalog)
			if !ok {
				return nil, Unsupported("skill_unavailable", "当前工作区无法读取技能")
			}
			var items []skills.AgentCatalogItem
			var err error
			if args.Available {
				available, ok := ctx.Domain.(availableSkillCatalog)
				if !ok {
					return nil, Unsupported("skill_unavailable", "当前工作区无法读取可用技能")
				}
				items, err = available.AgentAvailableSkillCatalog(ctx.UserID)
			} else {
				items, err = port.AgentSkillCatalog(ctx.UserID)
			}
			if err != nil {
				return nil, mapDomainError(err)
			}
			total := len(items)
			if len(items) > SkillCatalogLimit {
				items = items[:SkillCatalogLimit]
			}
			for i := range items {
				items[i].Description = truncateSkillDescription(items[i].Description)
			}
			return map[string]any{"skills": items, "total": total}, nil
		}})
	for _, id := range []string{"skill.get", "skill.file"} {
		operation := id
		r.Register(Op{AssistantCanvas: true, ID: operation, Summary: "读取当前对话选定技能的固定版本正文或包内辅助文本；不执行脚本", ReadOnly: true, Scope: ScopeCanvas,
			Params: json.RawMessage(`{"type":"object","properties":{"skillId":{"type":"string"},"versionId":{"type":"string"},"contentHash":{"type":"string"},"path":{"type":"string"}},"required":["skillId","versionId","contentHash"]}`),
			Handler: func(ctx *Context, raw json.RawMessage) (any, error) {
				var args struct {
					skills.Pin
					Path string `json:"path"`
				}
				if err := decodeParams(raw, &args); err != nil {
					return nil, err
				}
				port, ok := ctx.Domain.(SkillResources)
				if !ok {
					return nil, Unsupported("skill_unavailable", "当前工作区无法读取技能")
				}
				if operation == "skill.get" {
					if args.Path != "" {
						return nil, InvalidArg("unexpected_path", "正文读取不接收文件路径")
					}
					result, err := port.AgentSkillVersion(ctx.UserID, args.Pin)
					if err != nil {
						return nil, mapDomainError(err)
					}
					return result, recordSkillRead(ctx, result.Pin)
				}
				if args.Path == "" {
					return nil, InvalidArg("skill_path_required", "辅助文件读取需要包内路径")
				}
				result, err := port.AgentSkillFile(ctx.UserID, args.Pin, args.Path)
				if err != nil {
					return nil, mapDomainError(err)
				}
				return result, recordSkillRead(ctx, result.Pin)
			}})
	}
}
