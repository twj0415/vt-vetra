package creation

import (
	"encoding/json"
	"fmt"
	"infinite-canvas/backend/internal/contextcontract"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"strings"
)

// ChatDraft is editable intent, never task admission authority.
type ChatDraft struct {
	ID               string                `json:"id,omitempty"`
	ConversationID   string                `json:"conversationId"`
	ExpectedRevision int64                 `json:"expectedRevision,omitempty"`
	Kind             string                `json:"kind"`
	Prompt           string                `json:"prompt"`
	Model            string                `json:"model,omitempty"`
	Count            int                   `json:"count"`
	UseDefaultCount  bool                  `json:"useDefaultCount,omitempty"`
	Options          map[string]string     `json:"options,omitempty"`
	References       []string              `json:"references,omitempty"`
	Intent           *ChatGenerationIntent `json:"intent,omitempty"`
}

type ChatApproval struct {
	Revision     int64       `json:"revision"`
	Count        int         `json:"count"`
	Request      TaskRequest `json:"request"`
	SnapshotHash string      `json:"snapshotHash,omitempty"`
}

func (s *Service) chatConversation(userID, id string) error {
	row, err := s.repo.CreationConversation(nil, userID, id)
	if err != nil {
		return MapError(err)
	}
	if row.Deleted || row.RuntimeKind != "durable" {
		return Conflict("创作对话已删除或不是助手对话")
	}
	return nil
}

// SaveChatDraft is called on the operation receipt's transaction repository.
func (s *Service) SaveChatDraft(userID, turnID, operationID string, draft ChatDraft) (*Detail, error) {
	if err := s.chatConversation(userID, draft.ConversationID); err != nil {
		return nil, err
	}
	if turnID != "" {
		allowed, err := s.repo.ChatReferencedResources(userID, draft.ConversationID)
		if err != nil {
			return nil, err
		}
		for _, id := range draft.References {
			if !allowed[id] {
				return nil, kernel.BadAuthRequest("助手只能引用当前对话明确上传或选择的资源")
			}
		}
	}
	return s.saveChatDraft(userID, turnID, operationID, draft)
}

// UI submissions validate their own references; a linked turn only groups their results.
func (s *Service) saveChatDraft(userID, turnID, operationID string, draft ChatDraft) (*Detail, error) {
	if draft.Kind != "image" && draft.Kind != "video" {
		return nil, kernel.BadAuthRequest("草稿类型只能是图片或视频")
	}
	if draft.UseDefaultCount && (draft.Kind != "image" || draft.Count != 1) {
		return nil, kernel.BadAuthRequest("默认数量仅适用于未指定张数的图片草稿")
	}
	draft.Prompt = strings.TrimSpace(draft.Prompt)
	if draft.Prompt == "" || len(draft.Prompt) > 24000 || draft.Count < 1 || draft.Count > 15 || (draft.Kind == "video" && draft.Count != 1) || len(draft.References) > contextcontract.ReferenceLimit(draft.Kind) {
		return nil, kernel.BadAuthRequest("草稿提示词、数量或引用无效")
	}
	if err := ValidateJSON(draft); err != nil {
		return nil, err
	}
	for key := range draft.Options {
		if !contextcontract.IsAllowedOption(key) {
			return nil, kernel.BadAuthRequest("草稿包含不支持的参数")
		}
	}
	if _, err := s.chatDraftReferences(userID, draft); err != nil {
		return nil, err
	}
	previousBytes := 0
	var run *model.CreationRun
	var err error
	if draft.ID == "" {
		run = &model.CreationRun{ID: s.deps.newID(), UserID: userID, ConversationID: draft.ConversationID, OriginTurnID: turnID, ClientKey: "chat:" + operationID, Revision: 1, Status: "draft"}
	} else {
		run, err = s.repo.CreationRun(userID, draft.ID)
		if err != nil {
			return nil, MapError(err)
		}
		if run.ConversationID != draft.ConversationID || run.Revision != draft.ExpectedRevision || run.Status != "draft" {
			return nil, Conflict("草稿已变化或已提交，请重新读取")
		}
		previousBytes = len(run.StateJSON)
		if err = s.repo.RevokeCreationSubmissions(run.ID); err != nil {
			return nil, err
		}
		run.Revision++
	}
	draft.ID = run.ID
	draft.ExpectedRevision = run.Revision
	raw, _ := json.Marshal(draft)
	run.StateJSON = string(raw)
	run.CreateHash = Hash(draft)
	if err = s.validateRunQuota(userID, s.repo, draft.ExpectedRevision == 1, int64(len(raw)-previousBytes)); err != nil {
		return nil, err
	}
	if err = s.repo.SaveChatCreationRun(run); err != nil {
		return nil, err
	}
	return s.Get(userID, run.ID)
}

// CancelChat revokes an unsubmitted draft without cancelling any media task.
func (s *Service) CancelChat(userID, id string, revision int64) (*Detail, error) {
	err := s.repo.MutateCreationRun(userID, id, func(run *model.CreationRun, repo *repository.Repository) error {
		domain := New(repo, s.deps)
		if err := domain.chatConversation(userID, run.ConversationID); err != nil {
			return err
		}
		if run.Status == "cancelled" && run.Revision == revision+1 {
			return nil
		}
		if run.Status != "draft" || run.Revision != revision {
			return Conflict("草稿已变化或已提交，请重新读取")
		}
		if err := repo.RevokeCreationSubmissions(id); err != nil {
			return err
		}
		run.Status = "cancelled"
		run.Revision++
		return nil
	})
	if err != nil {
		return nil, MapError(err)
	}
	return s.Get(userID, id)
}

func (s *Service) ChatDrafts(userID, conversationID string, beforeID ...string) ([]Detail, error) {
	if err := s.chatConversation(userID, conversationID); err != nil {
		return nil, err
	}
	rows, err := s.repo.ChatCreationRuns(userID, conversationID, beforeID...)
	if err != nil {
		return nil, err
	}
	items, err := s.repo.ChatCreationSubmissions(userID, conversationID, beforeID...)
	if err != nil {
		return nil, err
	}
	byRun := map[string][]SubmissionOutput{}
	for _, item := range items {
		byRun[item.RunID] = append(byRun[item.RunID], SubmissionView(item))
	}
	out := []Detail{}
	for _, row := range rows {
		submissions := byRun[row.ID]
		if submissions == nil {
			submissions = []SubmissionOutput{}
		}
		out = append(out, Detail{Run: RunView(row), Submissions: submissions})
	}
	return out, nil
}

func (s *Service) quoteChat(userID string, run *model.CreationRun, cmd ChatApproval) (*PreparedTask, string, string, error) {
	if run.Status != "draft" && run.Status != "submitted" {
		return nil, "", "", Conflict("草稿已取消，请重新准备草稿")
	}
	if err := s.chatConversation(userID, run.ConversationID); err != nil {
		return nil, "", "", err
	}
	if run.Revision != cmd.Revision {
		return nil, "", "", Conflict("草稿版本已变化，请重新准备")
	}
	var draft ChatDraft
	if err := json.Unmarshal([]byte(run.StateJSON), &draft); err != nil {
		return nil, "", "", err
	}
	req, err := cloneJSON(cmd.Request)
	if err != nil {
		return nil, "", "", err
	}
	req.TraceID, req.RequestID = cmd.Request.TraceID, cmd.Request.RequestID
	if cmd.Count != draft.Count || req.Type != "canvas_"+draft.Kind || req.Prompt != draft.Prompt || stringValue(req.Input["mode"]) != draft.Kind || stringValue(req.Input["prompt"]) != draft.Prompt || req.ProjectID != "" || req.Input["agentRequests"] != nil || req.Input["mask"] != nil {
		return nil, "", "", kernel.BadAuthRequest("执行请求必须与当前草稿一致")
	}
	config, _ := req.Input["config"].(map[string]any)
	execution, _ := req.Input["execution"].(map[string]any)
	workflow := req.Provider == "runninghub" && stringValue(execution["provider"]) == "runninghub"
	if draft.Model != "" && req.Model != draft.Model && !workflow {
		return nil, "", "", Conflict("生成模型与草稿不同")
	}
	for key, value := range draft.Options {
		if stringValue(config[key]) != value {
			return nil, "", "", Conflict("生成参数与草稿不同")
		}
	}
	if value := stringValue(config["count"]); value != "" && value != "1" {
		return nil, "", "", kernel.BadAuthRequest("每个批次项只生成一个产物")
	}
	if err = s.validateChatRequestReferences(userID, draft, req.Input); err != nil {
		return nil, "", "", err
	}
	if s.deps.Tasks == nil {
		return nil, "", "", kernel.NewAppError(kernel.CodeInternal, "任务准备端口不可用")
	}
	prepared, err := s.deps.Tasks.Prepare(userID, req)
	if err != nil {
		return nil, "", "", err
	}
	if prepared == nil || prepared.Task == nil {
		return nil, "", "", kernel.NewAppError(kernel.CodeInternal, "任务准备结果为空")
	}
	signature := Hash(prepared.Config)
	if prepared.Task.ChannelModelID != "" || stringValue(prepared.Config["channelId"]) != "" {
		signature, err = s.repo.CreationConfigSignature(prepared.Task, stringValue(prepared.Config["channelId"]), stringValue(prepared.Config["model"]))
		if err != nil {
			return nil, "", "", err
		}
	}
	hash := Hash([]any{run.ID, run.Revision, cmd.Count, req, signature})
	return prepared, signature, hash, nil
}

func (s *Service) PrepareChat(userID, id string, cmd ChatApproval) (map[string]any, error) {
	run, err := s.repo.CreationRun(userID, id)
	if err != nil {
		return nil, MapError(err)
	}
	prepared, signature, hash, err := s.quoteChat(userID, run, cmd)
	if err != nil {
		return nil, err
	}
	err = s.repo.MutateCreationRun(userID, id, func(current *model.CreationRun, repo *repository.Repository) error {
		if current.Revision != cmd.Revision || current.Status != "draft" {
			return Conflict("草稿已变化或已提交")
		}
		if err := New(repo, s.deps).chatConversation(userID, current.ConversationID); err != nil {
			return err
		}
		if err := hydrateResourceStats(userID, repo, cmd.Request.Input); err != nil {
			return err
		}
		if err := repo.RevokeCreationSubmissions(id); err != nil {
			return err
		}
		execution := executionFor(prepared.Task, signature)
		execution.ConfigHash = hash
		raw, _ := json.Marshal(execution)
		items, e := repo.CreationSubmissions(userID, id)
		if e != nil {
			return e
		}
		for i := 0; i < cmd.Count; i++ {
			key := fmt.Sprintf("chat:%d:%s:%02d", cmd.Revision, hash, i)
			var item *model.CreationSubmission
			for j := range items {
				if items[j].ItemKey == key {
					item = &items[j]
					break
				}
			}
			if item == nil {
				item = &model.CreationSubmission{ID: s.deps.newID(), UserID: userID, RunID: id, ItemKey: key, ProposalVersion: cmd.Revision, RequestHash: hash, RequestJSON: "{}", ExecutionJSON: string(raw), ConfigSignature: signature}
				if err := s.validateRunQuota(userID, repo, false, int64(2+len(raw)+len(signature))); err != nil {
					return err
				}
			}
			item.RevokedAt = nil
			if err = repo.SaveCreationSubmission(item); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, MapError(err)
	}
	return map[string]any{"snapshotHash": hash, "revision": run.Revision, "count": cmd.Count, "model": prepared.Task.Model, "fee": nil, "feeNote": "当前渠道未提供可确认的费用，实际费用以渠道账单为准"}, nil
}

// ConfirmChat is reachable only from the trusted UI. Quote is pure; all task
// admissions and receipts commit atomically on the existing run transaction.
func (s *Service) ConfirmChat(userID, id string, cmd ChatApproval) ([]*model.Task, error) {
	run, err := s.repo.CreationRun(userID, id)
	if err != nil {
		return nil, MapError(err)
	}
	_, signature, hash, err := s.quoteChat(userID, run, cmd)
	if err != nil {
		return nil, err
	}
	if cmd.SnapshotHash == "" || hash != cmd.SnapshotHash {
		return nil, Conflict("执行配置已变化，请重新准备并确认")
	}
	tasks := make([]*PreparedTask, cmd.Count)
	for i := range tasks {
		tasks[i], _, _, err = s.quoteChat(userID, run, cmd)
		if err != nil {
			return nil, err
		}
		if s.deps.Secrets == nil {
			return nil, kernel.NewAppError(kernel.CodeInternal, "密钥保护不可用")
		}
		if err = s.deps.Secrets.Protect(tasks[i].Input); err != nil {
			return nil, err
		}
		raw, e := json.Marshal(tasks[i].Input)
		if e != nil {
			return nil, e
		}
		tasks[i].Task.InputJSON = string(raw)
	}
	out := []*model.Task{}
	err = s.repo.MutateCreationRun(userID, id, func(current *model.CreationRun, repo *repository.Repository) error {
		if current.Revision != cmd.Revision || (current.Status != "draft" && current.Status != "submitted") {
			return Conflict("草稿已变化")
		}
		conversation, e := repo.CreationConversation(nil, userID, current.ConversationID)
		if e != nil {
			return e
		}
		if conversation.Deleted {
			return Conflict("对话已删除")
		}
		if err := hydrateResourceStats(userID, repo, cmd.Request.Input); err != nil {
			return err
		}
		items, e := repo.CreationSubmissions(userID, id)
		if e != nil {
			return e
		}
		matches := []model.CreationSubmission{}
		for _, item := range items {
			if item.RequestHash == hash && item.ProposalVersion == cmd.Revision && item.RevokedAt == nil {
				matches = append(matches, item)
			}
		}
		if len(matches) != cmd.Count {
			return Conflict("准备快照不存在或已失效")
		}
		for i := range matches {
			item := &matches[i]
			if item.ConfigSignature != signature {
				return Conflict("模型配置已变化")
			}
			if tasks[i].Task.ChannelModelID != "" || stringValue(tasks[i].Config["channelId"]) != "" {
				if e = checkConfigSignature(repo, tasks[i].Task, signature); e != nil {
					return e
				}
			}
			if item.TaskID != nil {
				existing, e := repo.TaskForUser(userID, *item.TaskID)
				if e != nil {
					return e
				}
				out = append(out, existing)
				continue
			}
			tasks[i].Task.CreationSubmissionID = &item.ID
			admitted, e := s.deps.Tasks.Admit(userID, repo, tasks[i].Task)
			if e != nil {
				return e
			}
			if admitted == nil || admitted.ID == "" {
				return kernel.NewAppError(kernel.CodeInternal, "任务准入未返回任务")
			}
			now := s.deps.now()
			item.ApprovedAt = &now
			item.TaskID = &admitted.ID
			if e = repo.SaveCreationSubmission(item); e != nil {
				return e
			}
			out = append(out, admitted)
		}
		current.Status = "submitted"
		return nil
	})
	return out, MapError(err)
}
