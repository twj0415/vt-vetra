package app

import (
	"errors"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

// AssistantOutput identifies an admitted local render. Ready/failed state and
// playable resources still come from the existing owned task API.
type AssistantOutput struct {
	TaskID         string `json:"taskId"`
	Kind           string `json:"kind"`
	SourceRevision *int64 `json:"sourceRevision,omitempty"`
}

func (s *Service) AssistantTurnOutputs(userID, canvasID, turnID string) ([]AssistantOutput, error) {
	refs, err := s.assistantTurnsOrInit().RenderOutputRefs(userID, canvasID, turnID)
	if err != nil {
		return nil, err
	}
	return s.verifiedAssistantOutputs(userID, refs, map[string]bool{})
}

// verifiedAssistantOutputs keeps only renders whose task and canvas the user
// still owns. canvasOwned caches canvas checks across rounds of one page.
func (s *Service) verifiedAssistantOutputs(userID string, refs []assistantturns.RenderOutputRef, canvasOwned map[string]bool) ([]AssistantOutput, error) {
	outputs := []AssistantOutput{}
	seen := map[string]bool{}
	for _, ref := range refs {
		task, err := s.Task(userID, ref.TaskID)
		var appErr *kernel.AppError
		if errors.Is(err, gorm.ErrRecordNotFound) || errors.As(err, &appErr) && appErr.Status == 404 {
			continue
		}
		if err != nil {
			return nil, err
		}
		if task.Type != model.TaskTypeTimelineRender || task.Provider != "local" || task.UserID != userID || task.ProjectID != ref.CanvasID || task.ClientOperationID == nil || *task.ClientOperationID != "assistant-render:"+ref.OperationID || seen[task.ID] {
			continue
		}
		owned, checked := canvasOwned[ref.CanvasID]
		if !checked {
			_, canvasErr := s.UserCanvasProject(userID, ref.CanvasID)
			if canvasErr != nil && !errors.Is(canvasErr, gorm.ErrRecordNotFound) {
				return nil, canvasErr
			}
			owned = canvasErr == nil
			canvasOwned[ref.CanvasID] = owned
		}
		if !owned {
			continue
		}
		seen[task.ID] = true
		outputs = append(outputs, AssistantOutput{TaskID: task.ID, Kind: "video", SourceRevision: ref.SourceRevision})
	}
	return outputs, nil
}
