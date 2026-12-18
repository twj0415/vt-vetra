package generation

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"infinite-canvas/backend/internal/platform"
)

type SubmissionUnknownError struct{ Cause error }

// RequestNotSentError proves the provider never received the complete
// generation request: metadata negotiation failed first, no HTTP connection
// was acquired during the write request (including any redirects), or the
// connection ended before an in-memory request was fully written and before
// any response byte arrived.
type RequestNotSentError struct{ Cause error }

func (e RequestNotSentError) Error() string { return e.Cause.Error() }
func (e RequestNotSentError) Unwrap() error { return e.Cause }

// RequestPreparationError proves that the create request was not dispatched.
// Reference downloads may fail after their own HTTP calls, before a paid POST.
type RequestPreparationError struct {
	Cause         error
	ChannelConfig bool
}

func (e RequestPreparationError) Error() string {
	return fmt.Sprintf("本次请求准备失败：%v", e.Cause)
}
func (e RequestPreparationError) Unwrap() error { return e.Cause }

// ReferenceStoragePreparationError is local object-storage work that failed
// before model dispatch, even if that work acquired its own HTTP connection.
type ReferenceStoragePreparationError struct{ Cause error }

func (e ReferenceStoragePreparationError) Error() string {
	return fmt.Sprintf("参考素材对象存储准备失败：%v", e.Cause)
}
func (e ReferenceStoragePreparationError) Unwrap() error { return e.Cause }

func (e SubmissionUnknownError) Error() string {
	return fmt.Sprintf("提交结果尚未确认：%v", e.Cause)
}

func (e SubmissionUnknownError) Unwrap() error { return e.Cause }

// ExplicitRouteRejection identifies a structured rejection declared by the
// catalog, including gateway errors returned with a 5xx HTTP status.
func ExplicitRouteRejection(upstream HTTPError) bool {
	if upstream.IdempotencyReplayed || upstream.StatusCode < 400 || strings.Contains(upstream.Body, "upstream_task_id:") {
		return false
	}
	fields := extractProviderFields(upstream.Body)
	entry, ok := catalogCode(fields.Code)
	return ok && entry.Rejected && fields.TaskID == ""
}

func SafeRouteRejection(err error) bool {
	if err == nil {
		return false
	}
	var unknown SubmissionUnknownError
	if errors.As(err, &unknown) {
		return false
	}
	var preparation RequestPreparationError
	if errors.As(err, &preparation) {
		return true
	}
	if code, _ := platform.ChannelSlotFailureDetails(err); code != "" {
		return true
	}
	var upstream HTTPError
	if errors.As(err, &upstream) {
		// Codes marked "rejected" in error_catalog.json reject the request before
		// a task is created, even as HTTP 503. Generic 5xx responses and transport
		// failures still cannot prove non-submission.
		if GatewayQueueFull(upstream.StatusCode, upstream.Body) {
			return true
		}
		if ExplicitRouteRejection(upstream) {
			return true
		}
		switch upstream.StatusCode {
		case http.StatusUnauthorized, http.StatusPaymentRequired, http.StatusForbidden, http.StatusNotFound, http.StatusTooManyRequests:
			return true
		}
	}
	return false
}

func UncertainVideoSubmission(ctx context.Context, err error) error {
	var notSent RequestNotSentError
	var unknown SubmissionUnknownError
	if errors.As(err, &notSent) || errors.As(err, &unknown) {
		return err
	}
	var preparation RequestPreparationError
	if errors.As(err, &preparation) {
		return err
	}
	if err == nil || errors.Is(err, context.Canceled) || SafeRouteRejection(err) {
		return err
	}
	var circuit CircuitOpenError
	if errors.As(err, &circuit) {
		return err
	}
	if retry, _ := RetryableVideoPollError(context.Background(), err); retry {
		return SubmissionUnknownError{Cause: err}
	}
	return err
}
