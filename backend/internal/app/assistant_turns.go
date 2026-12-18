package app

import (
	"encoding/json"
	"errors"
	"log"
	"path/filepath"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/contextcontract"
	"infinite-canvas/backend/internal/operations"

	"gorm.io/gorm"
)

const (
	AssistantTurnReasonNotFound      = assistantturns.ReasonNotFound
	AssistantTurnReasonNoChange      = assistantturns.ReasonNoChange
	AssistantTurnReasonAlreadyUndone = assistantturns.ReasonAlreadyUndone
	AssistantTurnReasonCanvasChanged = assistantturns.ReasonCanvasChanged
	AssistantTurnReasonUndone        = assistantturns.ReasonUndone
)

type (
	AssistantTurnError  = assistantturns.Error
	AssistantTurnChange = assistantturns.Change
	AssistantTurnInput  = assistantturns.Input
	AssistantTurnScope  = assistantturns.Scope
	assistantTurnRecord = assistantturns.Record
)

const (
	assistantTurnStateOpen    = assistantturns.StateOpen
	assistantTurnStateSettled = assistantturns.StateSettled
)

func ValidAssistantTurnID(turnID string) bool {
	return assistantturns.ValidTurnID(turnID)
}

func (s *Service) assistantTurnDir() string {
	if s == nil {
		return ""
	}
	return filepath.Join(s.dataDir, "assistant-turns")
}

func (s *Service) assistantTurnsOrInit() *assistantturns.Service {
	if s == nil {
		return nil
	}
	if s.assistantTurns != nil {
		return s.assistantTurns
	}
	return assistantturns.New(assistantturns.NewStore(s.repo), assistantCanvasFactory{s}, s.assistantTurnDir())
}

func (s *Service) BeginAssistantTurn(userID, canvasID, turnID string, input AssistantTurnInput) (int64, error) {
	return s.assistantTurnsOrInit().Begin(userID, canvasID, turnID, input)
}

func (s *Service) AdmitAssistantTurn(userID, canvasID, turnID string, input AssistantTurnInput) (assistantturns.Admission, error) {
	return s.assistantTurnsOrInit().Admit(userID, canvasID, turnID, input)
}

func (s *Service) AssistantTurnScopeForHost(userID, turnID string) (AssistantTurnScope, bool, error) {
	return s.assistantTurnsOrInit().ScopeForHost(userID, turnID)
}

// OwnsAssistantDurableTurn verifies that a durable turn is bound to the
// requested user, business scope, and session before serving private history.
func (s *Service) OwnsAssistantDurableTurn(userID, turnID, scopeKind, scopeID, sessionID string) (bool, error) {
	if !ValidAssistantTurnID(turnID) || userID == "" || scopeKind == "" || scopeID == "" || sessionID == "" {
		return false, nil
	}
	rec, err := s.loadAssistantTurn(turnID)
	if err != nil {
		return false, err
	}
	return rec.UserID == userID && rec.ScopeKind == scopeKind && rec.ScopeID == scopeID && rec.DurableSessionID == sessionID, nil
}

func (s *Service) FinalizeAssistantTurn(turnID string) error {
	if err := s.assistantTurnsOrInit().Finalize(turnID); err != nil {
		return err
	}
	rec, err := s.loadAssistantTurn(turnID)
	if err != nil {
		return err
	}
	return s.repo.SettleAssistantRequestLogs(rec.UserID, turnID, time.Now())
}

func (s *Service) AssistantGenerationContext(userID, turnID string) (*contextcontract.Envelope, error) {
	rec, err := s.loadAssistantTurn(turnID)
	if err != nil {
		return nil, err
	}
	if rec.UserID != userID || rec.Undone {
		return nil, Forbidden("生成上下文不可用")
	}
	if rec.ContextJSON == "" {
		return nil, nil
	}
	envelope, err := contextcontract.Decode(rec.ContextJSON)
	return &envelope, err
}

func (s *Service) CompleteAssistantGenerationContext(userID, turnID string, result contextcontract.Result) error {
	if err := s.assistantTurnsOrInit().CompleteGenerationContext(userID, turnID, result); err != nil {
		return err
	}
	if err := s.FinalizeAssistantTurn(turnID); err != nil {
		return err
	}
	// Submission failures stay on the turn's run receipt; they must not make
	// the host retry a preparation that already settled correctly.
	if result.Status == "ready" {
		if _, err := s.AutoSubmitCreationGeneration(userID, turnID); err != nil {
			log.Printf("creation_auto_submit_failed turn=%q error_type=%T", turnID, err)
		}
	}
	return nil
}

func (s *Service) AssistantTurnRuntimeState(userID, turnID string) (*assistantturns.RuntimeState, error) {
	state, err := s.assistantTurnsOrInit().RuntimeState(userID, turnID)
	if err != nil {
		return nil, err
	}
	state.ProjectRules, err = s.AssistantProjectRules(userID, state.Scope)
	return state, err
}

func (s *Service) ExtendAssistantTurn(userID, canvasID, turnID string, input AssistantTurnInput) error {
	return s.assistantTurnsOrInit().Extend(userID, canvasID, turnID, input)
}

func (s *Service) AssistantTurnUndone(userID, canvasID, turnID string) bool {
	return s.assistantTurnsOrInit().Undone(userID, canvasID, turnID)
}

func (s *Service) UndoAssistantTurn(userID, canvasID, turnID string) (int64, error) {
	return s.assistantTurnsOrInit().Undo(userID, canvasID, turnID)
}

// VerifyOpenAssistantTurnInTx is the operation-transaction contract for Lead
// and the common-ops worker. Call it inside the same *gorm.DB transaction that
// writes AgentOpRecord and the canvas mutation. ScopeForHost preflight does
// not close the settle/write race.
//
//	func (s *app.Service) VerifyOpenAssistantTurnInTx(tx *gorm.DB, userID, turnID, canvasID string) error
func (s *Service) VerifyOpenAssistantTurnInTx(tx *gorm.DB, userID, turnID, canvasID string) error {
	err := s.assistantTurnsOrInit().VerifyOpenTurnInTx(tx, userID, turnID, canvasID)
	var turnErr *assistantturns.Error
	if errors.As(err, &turnErr) {
		return operations.PreconditionFailed(turnErr.Reason, turnErr.Message, nil)
	}
	return err
}

func canvasAssociatedReferences(raw json.RawMessage) ([]string, []string) {
	return assistantturns.AssociatedReferences(raw)
}

func assistantDocRevision(doc map[string]any) int64 {
	return assistantturns.DocumentRevision(doc)
}

func assistantTurnMatchesChange(before, after map[string]any, change *AssistantTurnChange) bool {
	return assistantturns.MatchesChange(before, after, change)
}

func (s *Service) assistantTurnChangeFromReceipts(record assistantTurnRecord) (*AssistantTurnChange, error) {
	return s.assistantTurnsOrInit().ChangeFromReceipts(record)
}

func (s *Service) loadAssistantTurn(turnID string) (assistantTurnRecord, error) {
	return s.assistantTurnsOrInit().Load(turnID)
}

type assistantCanvasFactory struct{ service *Service }

func (f assistantCanvasFactory) BoundTo(tx *gorm.DB) assistantturns.CanvasSession {
	if f.service == nil {
		return nil
	}
	if tx == nil {
		return assistantCanvasSession{canvas: f.service.canvasDomain()}
	}
	return assistantCanvasSession{canvas: f.service.canvasDomainWithTx(tx)}
}

type assistantCanvasSession struct{ canvas *canvas.Service }

func (s assistantCanvasSession) UserCanvasProject(userID, canvasID string) (json.RawMessage, error) {
	return s.canvas.UserCanvasProject(userID, canvasID)
}

func (s assistantCanvasSession) UpsertUserCanvasProject(userID string, raw json.RawMessage) (int64, error) {
	summary, err := s.canvas.UpsertUserCanvasProject(userID, raw)
	if err != nil {
		return 0, err
	}
	return summary.Revision, nil
}
