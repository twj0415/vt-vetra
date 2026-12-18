package generation

import (
	"context"
	"errors"
	"infinite-canvas/backend/internal/outbound"
	"net"
	"net/http"
	"strings"
	"time"
)

// ErrImageOwnerMissing is returned when a recoverable image POST has
// no Images port or the port declined to take ownership. Callers must not
// open a new upstream request.
var ErrImageOwnerMissing = errors.New("图片请求缺少恢复所有者")

const ImageReplayProtocol = "idempotency-key-v1"
const imageReplayProbeTimeout = 20 * time.Second
const imageReplayProbeAttempts = 3

// imageReplayProbeRetryDelay is a variable so tests can skip the backoff.
var imageReplayProbeRetryDelay = time.Second

type imageReplayProtocolContext struct{}

func WithImageReplayProtocol(ctx context.Context, protocol string) context.Context {
	return context.WithValue(ctx, imageReplayProtocolContext{}, protocol)
}

func imageSubmissionURL(req *http.Request) bool {
	return req != nil && req.URL != nil && req.Method == http.MethodPost && req.URL.Scheme == "https" && req.URL.Hostname() != "" && req.URL.User == nil && req.URL.RawQuery == "" && req.URL.Fragment == "" && (strings.HasSuffix(req.URL.Path, "/images/generations") || strings.HasSuffix(req.URL.Path, "/images/edits"))
}

// The endpoint advertises its replay contract; a hostname never grants it.
// Probe only metadata on the same origin and never forward credentials across
// a redirect. Unsupported endpoints keep their existing single-POST path.
func NegotiateImageReplay(req *http.Request) (*http.Request, error) {
	return negotiateImageReplay(req, nil)
}

func negotiateImageReplay(req *http.Request, configured *http.Client) (negotiated *http.Request, resultErr error) {
	defer func() {
		if resultErr != nil {
			var networkError net.Error
			if errors.Is(resultErr, context.DeadlineExceeded) || errors.As(resultErr, &networkError) {
				resultErr = RequestNotSentError{Cause: resultErr}
			}
			resultErr = RequestPreparationError{Cause: resultErr}
		}
	}()
	if !imageSubmissionURL(req) || RecoverableImageEndpoint(req) {
		return req, nil
	}
	if err := req.Context().Err(); err != nil {
		return nil, err
	}
	if configured == nil {
		client, err := generationHTTPClient(req, imageReplayProbeTimeout)
		if err != nil {
			return nil, err
		}
		configured = client
	}
	u := *req.URL
	if strings.HasSuffix(u.Path, "/images/generations") {
		u.Path = strings.TrimSuffix(u.Path, "/images/generations") + "/models"
	} else {
		u.Path = strings.TrimSuffix(u.Path, "/images/edits") + "/models"
	}
	u.RawPath = ""
	client := *configured
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	// The probe is only metadata; it never creates paid work. A flaky gateway
	// must not fail the generation: retry the probe, then fall back to the
	// single-POST path that every endpoint without the advertised protocol uses.
	for attempt := 1; ; attempt++ {
		supported, err := probeImageReplay(req, &client, u.String())
		if err == nil {
			if supported {
				return req.WithContext(WithImageReplayProtocol(req.Context(), ImageReplayProtocol)), nil
			}
			return req, nil
		}
		if req.Context().Err() != nil {
			return nil, req.Context().Err()
		}
		if attempt >= imageReplayProbeAttempts {
			return req, nil
		}
		timer := time.NewTimer(imageReplayProbeRetryDelay * time.Duration(attempt))
		select {
		case <-req.Context().Done():
			timer.Stop()
			return nil, req.Context().Err()
		case <-timer.C:
		}
	}
}

func probeImageReplay(req *http.Request, client *http.Client, metadataURL string) (bool, error) {
	ctx, cancel := context.WithTimeout(req.Context(), imageReplayProbeTimeout)
	defer cancel()
	probe, err := http.NewRequestWithContext(ctx, http.MethodGet, metadataURL, nil)
	if err != nil {
		return false, err
	}
	probe.Header = req.Header.Clone()
	for _, name := range []string{"Content-Type", "Content-Length", "Transfer-Encoding", "Idempotency-Key", "X-Idempotency-Key"} {
		probe.Header.Del(name)
	}
	outbound.ApplyDefaultOutboundHeaders(probe)
	resp, err := client.Do(probe)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300 && resp.Header.Get("X-Image-Submission-Protocol") == ImageReplayProtocol, nil
}

// RecoverableImageEndpoint requires an advertised protocol and a matching
// image submission URL. Unsupported providers stay on the single-POST path.
func RecoverableImageEndpoint(req *http.Request) bool {
	if !imageSubmissionURL(req) {
		return false
	}
	protocol, _ := req.Context().Value(imageReplayProtocolContext{}).(string)
	return protocol == ImageReplayProtocol
}
