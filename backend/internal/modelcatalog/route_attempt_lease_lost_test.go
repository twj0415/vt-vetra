package modelcatalog

import (
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestDecideExistingAttemptAfterLeaseLoss(t *testing.T) {
	task := &model.Task{Type: "canvas_image", LogicalModelID: "lm"}
	for _, state := range []string{"submission_unknown", "accepted"} {
		attempts := []model.RouteAttempt{{ID: "attempt-1", DispatchState: state}}
		decision := DecideExistingAttempt(task, attempts, ImageSubmissionView{})
		if decision.Action != AttemptUncertain || !IsDispatchUncertain(decision.Error) {
			t.Fatalf("%s without a receipt allowed dispatch: %+v", state, decision)
		}
		for _, count := range []int{0, 1} {
			decision = DecideExistingAttempt(task, attempts, ImageSubmissionView{Found: true, SendCount: count})
			if decision.Action != AttemptReuse || decision.Attempt != &attempts[0] {
				t.Fatalf("%s with %d sends lost the original attempt: %+v", state, count, decision)
			}
		}
	}

	unknownWithID := []model.RouteAttempt{{DispatchState: "submission_unknown", ProviderRequestID: "upstream-123"}}
	decision := DecideExistingAttempt(task, unknownWithID, ImageSubmissionView{})
	if decision.Action != AttemptReuseAccepted || !decision.MarkAccepted || !decision.SyncProviderRequest {
		t.Fatalf("missing provider request recovery: %+v", decision)
	}
}

func TestDecideExistingAttemptNonImageSubmissionUnknown(t *testing.T) {
	unknown := []model.RouteAttempt{{DispatchState: "submission_unknown"}}
	for _, kind := range []string{"canvas_text", "canvas_video"} {
		decision := DecideExistingAttempt(&model.Task{Type: kind}, unknown, ImageSubmissionView{})
		if decision.Action != AttemptUncertain || !IsDispatchUncertain(decision.Error) {
			t.Fatalf("%s allowed dispatch after lease expiry: %+v", kind, decision)
		}
	}
}
