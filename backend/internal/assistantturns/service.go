package assistantturns

import (
	"encoding/json"
	"errors"
	"infinite-canvas/backend/internal/contextcontract"
	"infinite-canvas/backend/internal/skills"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"infinite-canvas/backend/internal/model"
)

// Service owns assistant business-round algorithms. pi owns model session
// history; this type never stores a transcript.
type Service struct {
	store          Store
	canvas         CanvasFactory
	jsonDir        string
	now            func() time.Time
	undoMarkerHook func() error
}

// New constructs the domain service. jsonDir is the legacy assistant-turns
// directory; files there are imported on the accessed ID only.
func New(store Store, canvas CanvasFactory, jsonDir string) *Service {
	return &Service{store: store, canvas: canvas, jsonDir: jsonDir, now: func() time.Time { return time.Now().UTC() }}
}

// WithUndoMarkerHook injects a failure after canvas restore and before the
// undone marker is written. Tests use it to prove the shared transaction
// rolls the canvas write back.
func (s *Service) WithUndoMarkerHook(fn func() error) *Service {
	if s == nil {
		return nil
	}
	clone := *s
	clone.undoMarkerHook = fn
	return &clone
}

func (s *Service) storeReady() bool {
	return s != nil && s.store != nil && s.store.Available()
}

func (s *Service) load(tx *gorm.DB, turnID string) (Record, error) {
	id := NormalizeTurnID(turnID)
	if id == "" {
		return Record{}, errInvalidID()
	}
	if s.storeReady() {
		row, err := s.store.Get(tx, id)
		if err == nil {
			return recordFromModel(row)
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return Record{}, err
		}
	}
	rec, err := s.importLegacyIfMissing(tx, id)
	if err != nil {
		return Record{}, err
	}
	return rec, nil
}

func (s *Service) persist(tx *gorm.DB, rec Record) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	return s.store.Save(tx, recordToModel(rec, s.now()))
}

func beginCollision() *Error {
	return &Error{Reason: ReasonIDCollision, Message: "同一轮次标识已用于不同的范围或身份"}
}

// Begin captures the pre-turn canvas document and verified references.
// Replaying the same ID with the same actor and scope returns the original
// snapshot revision. A different scope on that ID is refused. Legacy files
// are read-only migration inputs; this method never writes them.
func (s *Service) Begin(userID, canvasID, turnID string, input Input) (int64, error) {
	receipt, err := s.Admit(userID, canvasID, turnID, input)
	return receipt.RevisionBefore, err
}

type Admission struct {
	RevisionBefore int64
	Replayed       bool
}

func (s *Service) Admit(userID, canvasID, turnID string, input Input) (Admission, error) {
	if len(input.SkillPins) > 4 {
		return Admission{}, errors.New("每轮最多选择 4 个技能")
	}
	seenSkill := map[string]bool{}
	for _, pin := range input.SkillPins {
		if err := skills.ValidatePin(pin); err != nil {
			return Admission{}, err
		}
		if seenSkill[pin.SkillID] {
			return Admission{}, errors.New("技能版本选择重复")
		}
		seenSkill[pin.SkillID] = true
	}
	businessScope := input.BusinessScope
	if businessScope.Kind == "" {
		businessScope = BusinessScope{Kind: "canvas", ID: canvasID}
	}
	if !businessScope.Valid() || strings.TrimSpace(userID) == "" || (businessScope.Kind == "canvas" && businessScope.ID != canvasID) || (businessScope.Kind == "creation" && (canvasID != "" || len(input.SelectedNodeIDs) != 0)) {
		return Admission{}, &Error{Reason: ReasonIdentity, Message: "助手业务范围无效"}
	}
	input.BusinessScope = businessScope
	if err := requireActor(userID, businessScope.ID); err != nil {
		return Admission{}, err
	}
	id := NormalizeTurnID(turnID)
	if id == "" {
		return Admission{}, errInvalidID()
	}
	if s.canvas == nil && businessScope.Kind == "canvas" {
		return Admission{}, errors.New("画布存储不可用")
	}
	if !s.storeReady() {
		return Admission{}, storeUnavailable()
	}
	var rec Record
	var inserted bool
	if !ValidMode(input.PermissionMode) {
		return Admission{}, &Error{Reason: "invalid_permission_mode", Message: "助手权限无效"}
	}
	err := s.store.DB().Transaction(func(tx *gorm.DB) error {
		existing, found, resolveErr := s.resolveIdentity(tx, id)
		if resolveErr != nil {
			return resolveErr
		}
		if found {
			if !existing.sameBeginScope(userID, canvasID, input) {
				return beginCollision()
			}
			if _, getErr := s.store.Get(tx, id); errors.Is(getErr, gorm.ErrRecordNotFound) {
				if _, insErr := s.store.Insert(tx, recordToModel(existing, s.now())); insErr != nil {
					return insErr
				}
			} else if getErr != nil {
				return getErr
			}
			rec = existing
			return nil
		}
		var raw json.RawMessage
		var doc map[string]any
		if businessScope.Kind == "canvas" {
			var canvasErr error
			raw, canvasErr = s.canvas.BoundTo(tx).UserCanvasProject(userID, canvasID)
			if canvasErr != nil {
				return canvasErr
			}
			if err := json.Unmarshal(raw, &doc); err != nil {
				return err
			}
		} else {
			var conversation model.CreationConversation
			if err := tx.Where("user_id = ? AND conversation_id = ? AND deleted = ? AND runtime_kind = ?", userID, businessScope.ID, false, "durable").First(&conversation).Error; err != nil {
				return errNotFound()
			}
		}
		associatedAssets, associatedTasks := AssociatedReferences(raw)
		rec = Record{
			ScopeKind: businessScope.Kind, ScopeID: businessScope.ID, ClientRequestID: input.ClientRequestID, RequestHash: input.RequestHash, ContextJSON: input.ContextJSON,
			PermissionMode:      Mode(input.PermissionMode),
			TurnID:              id,
			UserID:              userID,
			CanvasID:            canvasID,
			RevisionBefore:      DocumentRevision(doc),
			CreatedAt:           s.now(),
			State:               StateOpen,
			Document:            raw,
			SelectedNodeIDs:     uniqueSorted(input.SelectedNodeIDs),
			ReferencedAssetIDs:  uniqueSorted(input.AssetIDs),
			ReferencedCanvasIDs: uniqueSorted(input.CanvasIDs),
			AssociatedAssetIDs:  associatedAssets,
			AssociatedTaskIDs:   associatedTasks,
			SkillPins:           SortedSkillPins(input.SkillPins),
		}
		var insErr error
		inserted, insErr = s.store.Insert(tx, recordToModel(rec, s.now()))
		if insErr != nil {
			return insErr
		}
		if inserted {
			return nil
		}
		existingRow, getErr := s.store.Get(tx, id)
		if getErr != nil {
			return getErr
		}
		existingRec, recErr := recordFromModel(existingRow)
		if recErr != nil {
			return recErr
		}
		if !existingRec.sameBeginScope(userID, canvasID, input) {
			return beginCollision()
		}
		rec = existingRec
		return nil
	})
	if err != nil {
		return Admission{}, err
	}
	s.prune()
	return Admission{RevisionBefore: rec.RevisionBefore, Replayed: !inserted}, nil
}

// ScopeForHost returns the verified range for an open, non-undone round
// owned by userID. ok is false when the round is missing, foreign, settled,
// or already undone.
func (s *Service) ScopeForHost(userID, turnID string) (Scope, bool, error) {
	if strings.TrimSpace(userID) == "" {
		return Scope{}, false, nil
	}
	if NormalizeTurnID(turnID) == "" {
		return Scope{}, false, nil
	}
	rec, err := s.load(nil, turnID)
	if err != nil {
		if isMissing(err) {
			return Scope{}, false, nil
		}
		var turnErr *Error
		if errors.As(err, &turnErr) && turnErr.Reason == ReasonNotFound {
			return Scope{}, false, nil
		}
		return Scope{}, false, err
	}
	if rec.UserID != userID || rec.Undone || rec.effectiveState() != StateOpen {
		return Scope{}, false, nil
	}
	if _, err := s.RuntimeState(userID, turnID); err != nil {
		return Scope{}, false, err
	}
	taskIDs := append([]string{}, rec.AssociatedTaskIDs...)
	assetIDs := uniqueSorted(append(append([]string{}, rec.ReferencedAssetIDs...), rec.AssociatedAssetIDs...))
	if rec.BusinessScope().Kind == "creation" {
		previousAssets, previousTasks, contextErr := s.creationContext(rec)
		if contextErr != nil {
			return Scope{}, false, contextErr
		}
		assetIDs = uniqueSorted(append(assetIDs, previousAssets...))
		taskIDs = append(taskIDs, previousTasks...)
	}
	receipts, err := s.store.SucceededByTurn(nil, rec.UserID, rec.TurnID)
	if err != nil {
		return Scope{}, false, err
	}
	for _, receipt := range receipts {
		if receipt.Op != "canvas.timeline.render" {
			continue
		}
		var result struct {
			CanvasID string `json:"canvasId"`
			TaskID   string `json:"taskId"`
		}
		if json.Unmarshal([]byte(receipt.ResultJSON), &result) != nil {
			return Scope{}, false, errors.New("本地渲染回执损坏")
		}
		if (result.CanvasID == rec.CanvasID || Mode(rec.PermissionMode) == PermissionFullAccess) && strings.TrimSpace(result.TaskID) != "" {
			taskIDs = append(taskIDs, result.TaskID)
		}
	}
	sessionPins, err := s.sessionSkillPins(rec)
	if err != nil {
		return Scope{}, false, err
	}
	return Scope{
		BusinessScope:    rec.BusinessScope(),
		PermissionMode:   Mode(rec.PermissionMode),
		CanvasID:         rec.CanvasID,
		AssetIDs:         assetIDs,
		CanvasIDs:        uniqueSorted(rec.ReferencedCanvasIDs),
		TaskIDs:          uniqueSorted(taskIDs),
		SkillPins:        SortedSkillPins(append(append([]skills.Pin{}, rec.SkillPins...), rec.LoadedSkillPins...)),
		SessionSkillPins: sessionPins,
	}, true, nil
}

// sessionSkillPins returns the exact pins of other rounds bound to the same
// Durable conversation and owner. Undone rounds still count: their skill text
// remains in the conversation transcript.
func (s *Service) sessionSkillPins(rec Record) ([]skills.Pin, error) {
	if strings.TrimSpace(rec.DurableSessionID) == "" || s.store.DB() == nil {
		return nil, nil
	}
	var rows []model.AssistantTurn
	if err := s.store.DB().Select("turn_id", "skill_pins_json", "loaded_skill_pins_json").
		Where("user_id = ? AND durable_session_id = ? AND turn_id <> ?", rec.UserID, rec.DurableSessionID, rec.TurnID).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	seen := map[skills.Pin]bool{}
	pins := []skills.Pin{}
	for _, row := range rows {
		var stored []skills.Pin
		if row.SkillPinsJSON != "" && json.Unmarshal([]byte(row.SkillPinsJSON), &stored) != nil {
			return nil, errCorruptStored()
		}
		var loaded []skills.Pin
		if row.LoadedSkillPinsJSON != "" && json.Unmarshal([]byte(row.LoadedSkillPinsJSON), &loaded) != nil {
			return nil, errCorruptStored()
		}
		stored = append(stored, loaded...)
		for _, pin := range stored {
			if identity := pin.Identity(); !seen[identity] {
				seen[identity] = true
				pins = append(pins, pin)
			}
		}
	}
	return SortedSkillPins(pins), nil
}

// CompleteGenerationContext freezes the host-validated result before settling.
// A late callback cannot replace a failed or previously completed preparation.
func (s *Service) CompleteGenerationContext(userID, turnID string, result contextcontract.Result) error {
	if !s.storeReady() {
		return storeUnavailable()
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		var locked model.AssistantTurn
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("turn_id = ?", turnID).Find(&locked).Error; err != nil {
			return err
		}
		rec, err := s.load(tx, turnID)
		if err != nil {
			return err
		}
		conflict := &Error{Reason: ReasonContext, Message: "生成上下文无效或已结算"}
		if rec.UserID != userID || rec.ScopeKind != "creation" || rec.Undone || rec.ContextJSON == "" {
			return conflict
		}
		envelope, err := contextcontract.Decode(rec.ContextJSON)
		if err != nil {
			return err
		}
		if err := envelope.BindVideoSelection(&result); err != nil {
			return &Error{Reason: ReasonContext, Message: err.Error()}
		}
		if err := envelope.ValidateResult(result); err != nil {
			return conflict
		}
		if result.ContextSnapshot != nil {
			if rec.DurableSessionID == "" || result.ContextSnapshot.Validate(rec.BusinessScope().RuntimeKey(userID), rec.DurableSessionID) != nil {
				return conflict
			}
			sources, sourceErr := result.ContextSnapshot.SourceTurns(result.Constraints)
			if sourceErr != nil {
				return conflict
			}
			for _, sourceID := range sources {
				source, err := s.load(tx, sourceID)
				if err != nil || source.UserID != userID || source.Undone || source.BusinessScope() != rec.BusinessScope() || source.DurableSessionID != rec.DurableSessionID {
					return conflict
				}
			}
		}
		if rec.effectiveState() == StateSettled {
			old, _ := json.Marshal(envelope.Result)
			next, _ := json.Marshal(result)
			if string(old) == string(next) {
				return nil
			}
			return conflict
		}
		if rec.effectiveState() != StateOpen {
			return conflict
		}
		envelope.Result = &result
		raw, err := json.Marshal(envelope)
		if err != nil {
			return err
		}
		rec.ContextJSON = string(raw)
		rec.State = StateSettled
		return s.persist(tx, rec)
	})
}

// Finalize settles an open round from this round's succeeded receipts.
// Receipt query failure keeps the snapshot. Already settled or undone rounds
// are left unchanged.
func (s *Service) Finalize(turnID string) error {
	id := NormalizeTurnID(turnID)
	if id == "" {
		return nil
	}
	if !s.storeReady() {
		_, err := s.readLegacyFile(id)
		if isMissing(err) {
			return nil
		}
		if err != nil {
			return err
		}
		return storeUnavailable()
	}
	return s.store.DB().Transaction(func(tx *gorm.DB) error {
		// Share the operation guard's root-row lock before reading receipts.
		var locked model.AssistantTurn
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("turn_id = ?", id).Find(&locked).Error; err != nil {
			return err
		}
		rec, err := s.load(tx, id)
		if err != nil {
			if isMissing(err) {
				return nil
			}
			var turnErr *Error
			if errors.As(err, &turnErr) && (turnErr.Reason == ReasonNotFound || turnErr.Reason == ReasonCorruptFile) {
				if turnErr.Reason == ReasonCorruptFile {
					return err
				}
				return nil
			}
			return err
		}
		if rec.Undone || rec.effectiveState() == StateSettled {
			return nil
		}
		if rec.BusinessScope().Kind == "creation" {
			rec.State = StateSettled
			return s.persist(tx, rec)
		}
		receipts, err := s.store.SucceededByTurn(tx, rec.UserID, rec.TurnID)
		if err != nil {
			return err
		}
		change, err := changeFromReceipts(rec, receipts)
		if err != nil {
			return err
		}
		rec.State = StateSettled
		if err := s.declareDocumentChanges(tx, rec, change); err != nil {
			return err
		}
		rec.Change = change
		if change == nil {
			rec.Document = nil
			rec.CanvasSnapshots = nil
		}
		return s.persist(tx, rec)
	})
}

// History projects durable receipts for an owner-scoped round. Open rounds
// reconstruct change from receipts without settling.
func (s *Service) History(userID, canvasID, turnID string) (*HistoryState, error) {
	if NormalizeTurnID(turnID) == "" {
		return nil, nil
	}
	if strings.TrimSpace(userID) == "" {
		return nil, nil
	}
	rec, err := s.load(nil, turnID)
	if err != nil {
		if isMissing(err) {
			return nil, nil
		}
		var turnErr *Error
		if errors.As(err, &turnErr) && turnErr.Reason == ReasonNotFound {
			return nil, nil
		}
		return nil, err
	}
	return s.historyState(rec, userID, canvasID, func() ([]model.AgentOpRecord, error) {
		return s.store.SucceededByTurn(nil, rec.UserID, rec.TurnID)
	})
}

// historyNeedsReceipts reports whether historyState reconstructs change from receipts.
func historyNeedsReceipts(rec Record, userID, canvasID string) bool {
	return rec.UserID == userID && rec.CanvasID == canvasID && rec.BusinessScope().Kind != "creation" &&
		rec.effectiveState() == StateOpen && !rec.Undone
}

// historyState projects one loaded round; receipts is called only for an open round.
func (s *Service) historyState(rec Record, userID, canvasID string, receipts func() ([]model.AgentOpRecord, error)) (*HistoryState, error) {
	if rec.UserID != userID || rec.CanvasID != canvasID {
		return nil, nil
	}
	if rec.BusinessScope().Kind == "creation" {
		return &HistoryState{ClientRequestID: rec.ClientRequestID, PermissionMode: Mode(rec.PermissionMode), SkillPins: SortedSkillPins(rec.SkillPins)}, nil
	}
	change := rec.Change
	if historyNeedsReceipts(rec, userID, canvasID) {
		if !s.storeReady() {
			return nil, storeUnavailable()
		}
		rows, err := receipts()
		if err != nil {
			return nil, err
		}
		change, err = changeFromReceipts(rec, rows)
		if err != nil {
			return nil, err
		}
	}
	return &HistoryState{Change: change, Undone: rec.Undone, PermissionMode: Mode(rec.PermissionMode), SkillPins: SortedSkillPins(rec.SkillPins)}, nil
}

// CheckProposalRunnable is the server gate before a generation the round
// suggested is started: an undone round must not start paid generation for
// nodes it no longer owns. Missing or foreign rounds read as not found.
func (s *Service) CheckProposalRunnable(userID, canvasID, turnID string) error {
	if err := requireActor(userID, canvasID); err != nil {
		return err
	}
	if NormalizeTurnID(turnID) == "" {
		return errNotFound()
	}
	rec, err := s.load(nil, turnID)
	if err != nil {
		if isMissing(err) {
			return errNotFound()
		}
		return err
	}
	if rec.UserID != userID || rec.CanvasID != canvasID {
		return errNotFound()
	}
	if rec.Undone {
		return &Error{Reason: ReasonUndone, Message: "这一轮已撤销，不会生成。"}
	}
	return nil
}

// Undone reports whether the owner-scoped round carries a durable undo marker.
func (s *Service) Undone(userID, canvasID, turnID string) bool {
	if err := requireActor(userID, canvasID); err != nil {
		return false
	}
	if NormalizeTurnID(turnID) == "" {
		return false
	}
	rec, err := s.load(nil, turnID)
	return err == nil && rec.UserID == userID && rec.CanvasID == canvasID && rec.Undone
}

// ChangeFromReceipts is the receipt reconstruction used by Finalize and Undo.
func (s *Service) ChangeFromReceipts(rec Record) (*Change, error) {
	if strings.TrimSpace(rec.TurnID) == "" {
		return nil, errors.New("助手操作回执不可用，已保留撤销快照")
	}
	if !s.storeReady() {
		return nil, storeUnavailable()
	}
	receipts, err := s.store.SucceededByTurn(nil, rec.UserID, rec.TurnID)
	if err != nil {
		return nil, err
	}
	return changeFromReceipts(rec, receipts)
}

func (s *Service) prune() {
	if !s.storeReady() {
		return
	}
	ids, err := s.store.ListPrunable(nil, retainSettled)
	if err != nil || len(ids) == 0 {
		return
	}
	_ = s.store.CompactDocuments(nil, ids)
}

// Load is used by app tests that previously inspected JSON files.
func (s *Service) Load(turnID string) (Record, error) {
	return s.load(nil, turnID)
}

// VerifyOpenTurnInTx must run INSIDE the operation transaction that writes
// the canvas mutation and AgentOpRecord. An external ScopeForHost preflight
// does not close the settle/write race: Finalize can settle between preflight
// and the operation commit.
//
// Signature for Lead / common-ops:
//
//	func (s *assistantturns.Service) VerifyOpenTurnInTx(tx *gorm.DB, userID, turnID, canvasID string) error
//
// Call with the same tx used to insert agent_op_records. Empty turnID means
// the write is not turn-attributed (CLI/MCP) and is allowed. A non-empty
// turnID takes a write lock on the round row and refuses settled, undone,
// foreign, or canvas-mismatched rounds.
func (s *Service) VerifyOpenTurnInTx(tx *gorm.DB, userID, turnID, canvasID string) error {
	if strings.TrimSpace(turnID) == "" {
		return nil
	}
	if tx == nil {
		return errors.New("助手回合校验必须在操作事务内执行")
	}
	if err := requireActor(userID, canvasID); err != nil {
		return err
	}
	id := NormalizeTurnID(turnID)
	if id == "" {
		return errInvalidID()
	}
	if !s.storeReady() {
		return storeUnavailable()
	}
	rec, err := s.lockOpenTurn(tx, userID, turnID, canvasID)
	if err != nil {
		return err
	}
	if rec.BusinessScope().Kind != "canvas" {
		return &Error{Reason: "scope_denied", Message: "创作会话不能修改画布"}
	}
	if Mode(rec.PermissionMode) == PermissionReadOnly {
		return &Error{Reason: "scope_denied", Message: "本轮助手只能读取"}
	}
	if rec.CanvasSnapshots == nil {
		rec.CanvasSnapshots = map[string]CanvasSnapshot{}
	}
	if _, exists := rec.CanvasSnapshots[canvasID]; !exists {
		raw, err := s.canvas.BoundTo(tx).UserCanvasProject(userID, canvasID)
		if err != nil {
			return err
		}
		var doc map[string]any
		if json.Unmarshal(raw, &doc) != nil {
			return errCorruptStored()
		}
		if canvasID == rec.CanvasID {
			raw = rec.Document
			rec.CanvasSnapshots[canvasID] = CanvasSnapshot{rec.RevisionBefore, raw}
		} else {
			rec.CanvasSnapshots[canvasID] = CanvasSnapshot{DocumentRevision(doc), raw}
		}
		return s.persist(tx, rec)
	}
	return nil
}
