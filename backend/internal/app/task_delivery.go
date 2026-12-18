package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/protocol"
	"infinite-canvas/backend/internal/repository"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/taskdelivery"

	"gorm.io/gorm"
)

const generationDeliveryRecoveryInterval = 5 * time.Second

func (s *Service) DeliverSucceededTask(task model.Task) error {
	err := s.generationDeliverer().Deliver(task)
	if bindErr := s.recoverCanvasTaskBindings(task); bindErr != nil {
		log.Printf("generation canvas bind deferred: task_id=%s error=%v", task.ID, bindErr)
	}
	return err
}

func (s *Service) RecoverIncompleteGenerationDeliveries(limit int) error {
	deliverer := s.generationDeliverer()
	err := deliverer.RecoverIncomplete(limit, func(task model.Task) error {
		deliveryErr := deliverer.Deliver(task)
		if strings.TrimSpace(task.ProjectID) == "" || localtask.ProjectOutputRoleFromInput(task.InputJSON) == "" {
			return deliveryErr
		}
		if err := s.RegisterTaskOutputFromTask(task); err != nil || deliveryErr != nil {
			return errors.Join(deliveryErr, err)
		}
		return deliverer.Deliver(task)
	})
	if bindErr := s.recoverPendingCanvasBindings(limit); bindErr != nil {
		log.Printf("generation canvas bind recovery paused: worker_id=%s error=%v", s.workerID, bindErr)
	}
	return err
}

func (s *Service) CanvasBindingIntents(task model.Task) []localtask.CanvasBindingIntent {
	stored, loadErr := s.generationDeliverer().LoadedOutputs(task.ID)
	proj := taskdelivery.Project(task, stored, loadErr, persistedFailureBlocksRetry(task.Error, task.Stage))
	return localtask.CanvasBindingIntents(task.ID, proj.Outputs)
}

func (s *Service) ensureSucceededTaskDelivery(task *model.Task) error {
	if task == nil || task.Status != model.TaskStatusSucceeded {
		return nil
	}
	stored, err := s.generationDeliverer().LoadedOutputs(task.ID)
	if err != nil {
		return err
	}
	if localtask.DeliveryComplete(task.ResultJSON, stored, task.Type) {
		return nil
	}
	return s.DeliverSucceededTask(*task)
}

func (s *Service) attachTaskDelivery(task *model.Task) {
	if task == nil {
		return
	}
	stored, loadErr := s.generationDeliverer().LoadedOutputs(task.ID)
	proj := taskdelivery.Project(*task, stored, loadErr, persistedFailureBlocksRetry(task.Error, task.Stage))
	task.Outputs = modelTaskOutputs(proj.Outputs)
	task.ResultState = proj.ResultState
	task.State = string(localtask.ProjectLifecycleState(task.Status, task.Stage, task.ResultState, proj.Outputs, persistedFailureBlocksRetry(task.Error, task.Stage)))
	task.Delivery = s.deliveryProgressRegistry().forTask(task.ID)
	task.Execution = s.taskExecutionProgress(*task)
}

func (s *Service) attachTaskSummaryDeliveries(tasks []model.Task, summaries []TaskSummary) {
	if len(tasks) == 0 || len(summaries) == 0 {
		return
	}
	ids := make([]string, 0, len(tasks))
	taskByID := make(map[string]model.Task, len(tasks))
	for _, task := range tasks {
		ids = append(ids, task.ID)
		taskByID[task.ID] = task
	}
	byTask, decodeErrs, loadErr := s.generationDeliverer().LoadedOutputsForTasks(ids)
	for index := range summaries {
		task, ok := taskByID[summaries[index].ID]
		if !ok {
			continue
		}
		summaries[index].CanQueryProviderResult = s.canQueryProviderResult(task)
		taskLoadErr := loadErr
		if taskLoadErr == nil {
			taskLoadErr = decodeErrs[task.ID]
		}
		proj := taskdelivery.Project(task, byTask[task.ID], taskLoadErr, persistedFailureBlocksRetry(task.Error, task.Stage))
		summaries[index].Outputs = proj.Outputs
		summaries[index].ResultState = proj.ResultState
		summaries[index].State = localtask.ProjectLifecycleState(task.Status, task.Stage, proj.ResultState, proj.Outputs, persistedFailureBlocksRetry(task.Error, task.Stage))
		summaries[index].Delivery = s.deliveryProgressRegistry().forTask(task.ID)
		summaries[index].Execution = s.taskExecutionProgress(task)
	}
}

func (s *Service) attachRecoveredProviderTask(task *model.Task) *model.Task {
	if task == nil {
		return nil
	}
	if err := s.DeliverSucceededTask(*task); err != nil {
		_ = s.log(task.UserID, task.ID, "error", "任务恢复成功但结果交付失败", err.Error())
	}
	projected := taskForOutput(*task)
	s.attachTaskDelivery(projected)
	return projected
}

func (s *Service) startGenerationDeliveryRecovery(context.Context) {
	s.runWorkerLoop(func(ctx context.Context) {
		// 只在这一个循环里读写，不需要加锁。
		var lastTurnSweep time.Time
		recoverOnce := func() {
			if ctx.Err() != nil || s.IsDraining() {
				return
			}
			if err := s.RecoverIncompleteGenerationDeliveries(0); err != nil {
				log.Printf("generation delivery recovery paused: worker_id=%s error=%v", s.workerID, err)
			}
			if err := s.RecoverPendingCreationSubmissions(0); err != nil {
				log.Printf("creation submission recovery paused: worker_id=%s error=%v", s.workerID, err)
			}
			if time.Since(lastTurnSweep) >= assistantTurnSweepInterval {
				lastTurnSweep = time.Now()
				if _, err := s.SweepStaleAssistantTurns(assistantTurnStaleAfter, 100); err != nil {
					log.Printf("assistant turn sweep paused: worker_id=%s error=%v", s.workerID, err)
				}
			}
		}
		recoverOnce()
		ticker := time.NewTicker(generationDeliveryRecoveryInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				recoverOnce()
			}
		}
	})
}

func (s *Service) generationDeliverer() *taskdelivery.Deliverer {
	if s == nil {
		return taskdelivery.New(generationDeliveryStore{}, nil)
	}
	s.deliveryMu.Lock()
	defer s.deliveryMu.Unlock()
	if s.generationDelivery == nil {
		// One Deliverer per Service so recovery ticks keep the keyset cursor.
		s.generationDelivery = taskdelivery.New(generationDeliveryStore{repo: s.repo}, s.deliveryMedia())
	}
	return s.generationDelivery
}

func (s *Service) deliveryMedia() taskdelivery.Media {
	if s != nil && s.generationDeliveryMedia != nil {
		return s.generationDeliveryMedia
	}
	if s == nil || (s.platform == nil && strings.TrimSpace(s.dataDir) == "") {
		return nil
	}
	return generationDeliveryMediaAdapter{service: s}
}

func modelTaskOutputs(outputs []localtask.CanonicalOutput) []model.TaskOutput {
	if len(outputs) == 0 {
		return nil
	}
	result := make([]model.TaskOutput, 0, len(outputs))
	for _, output := range outputs {
		item := model.TaskOutput{
			Removed:                  output.Removed,
			OutputIndex:              output.OutputIndex,
			MediaType:                output.MediaType,
			ProviderArtifactRef:      output.ProviderArtifactRef,
			MaterializedAssetID:      output.MaterializedAssetID,
			MaterializationErrorCode: output.MaterializationErrorCode,
			ResourceID:               output.ResourceID,
			EffectKey:                output.EffectKey,
		}
		if output.TargetBinding != nil && !output.TargetBinding.Empty() {
			item.TargetBinding = &model.TaskOutputTarget{
				NodeID:         output.TargetBinding.NodeID,
				MessageID:      output.TargetBinding.MessageID,
				ConversationID: output.TargetBinding.ConversationID,
				Source:         output.TargetBinding.Source,
			}
		}
		result = append(result, item)
	}
	return result
}

type generationDeliveryStore struct {
	repo *repository.Repository
}

func (s generationDeliveryStore) WithTx(fn func(taskdelivery.Store) error) error {
	if s.repo == nil {
		return errors.New("generation delivery store is not initialized")
	}
	return s.repo.Transaction(func(tx *repository.Repository) error {
		return fn(generationDeliveryStore{repo: tx})
	})
}

func (s generationDeliveryStore) GenerationOutputResults(taskID string) ([]model.Result, error) {
	return s.repo.GenerationOutputResults(taskID)
}

func (s generationDeliveryStore) GenerationOutputResultsForTasks(taskIDs []string) ([]model.Result, error) {
	return s.repo.GenerationOutputResultsForTasks(taskIDs)
}

func (s generationDeliveryStore) AssetRepresentationsForTask(taskID string) ([]model.AssetRepresentation, error) {
	return s.repo.AssetRepresentationsForTask(taskID)
}

func (s generationDeliveryStore) ResourceForUser(userID, id string) (*model.Resource, error) {
	resource, err := s.repo.ResourceForUser(userID, id)
	return resource, mapDeliveryStoreErr(err)
}

func (s generationDeliveryStore) Resource(id string) (*model.Resource, error) {
	resource, err := s.repo.Resource(id)
	return resource, mapDeliveryStoreErr(err)
}

func (s generationDeliveryStore) Asset(id string) (*model.Asset, error) {
	asset, err := s.repo.Asset(id)
	return asset, mapDeliveryStoreErr(err)
}

func (s generationDeliveryStore) AssetVersion(id string) (*model.AssetVersion, error) {
	version, err := s.repo.AssetVersion(id)
	return version, mapDeliveryStoreErr(err)
}

func (s generationDeliveryStore) CommitOwned(item taskdelivery.OwnedDelivery) error {
	if err := mapDeliveryStoreErr(s.repo.CommitOwnedGenerationDelivery(repository.GenerationDeliveryItem{
		Result:         item.Result,
		Asset:          item.Asset,
		Version:        item.Version,
		Representation: item.Representation,
	})); err != nil {
		return err
	}
	// A stop can race with the final local commit after all network bytes arrived.
	// Completing every output wins over a now-unnecessary delivery pause.
	task, err := s.repo.Task(item.Result.TaskID)
	if err != nil || (!deliveryPaused(task.Stage) && !strings.Contains(task.InputJSON, `"imageDeliveryCipher"`)) {
		return err
	}
	rows, err := s.repo.GenerationOutputResults(task.ID)
	if err != nil {
		return err
	}
	outputs, err := taskdelivery.DecodeStoredOutputs(rows)
	if err != nil {
		return err
	}
	if localtask.DeliveryComplete(task.ResultJSON, outputs, task.Type) {
		return s.repo.FinishGenerationDelivery(task.UserID, task.ID, task.InputJSON, publicTaskInputJSON(task.InputJSON))
	}
	return nil
}

func (s generationDeliveryStore) SucceededTasksForDelivery(afterID string, limit int) ([]model.Task, error) {
	return s.repo.SucceededTasksForDelivery(afterID, limit)
}

func mapDeliveryStoreErr(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return taskdelivery.ErrNotFound
	}
	if errors.Is(err, repository.ErrAssetOwnedByAnotherUser) {
		return taskdelivery.ErrForeignAsset
	}
	return err
}

type generationDeliveryMediaAdapter struct {
	service *Service
}

// generationDeliveryObservation is deliberately process-local diagnostic data.
// It never contains the provider URL or request headers; its purpose is to
// separate upstream waiting, transfer, decoding and local recovery time in
// logs when a generated result is slow or only partly delivered.
type generationDeliveryObservation struct {
	sourceKind           string
	downloadStartedAt    time.Time
	firstDataAt          time.Time
	transferPipelineTime time.Duration
	decodeDuration       time.Duration
	recoveryDuration     time.Duration
	bytes                int64
	attempts             int
	upstreamStatus       int
	failureStage         string
	errorCode            string
	progressAttempt      int
	progressBaseline     int64
	progressBaselineSet  bool
}

func (o *generationDeliveryObservation) recordProgress(update outbound.ResumableProgress) {
	if o == nil {
		return
	}
	if update.Attempt > o.attempts {
		o.attempts = update.Attempt
	}
	if update.DownloadedBytes > o.bytes {
		o.bytes = update.DownloadedBytes
	}
	if update.State != "downloading" {
		return
	}
	if !o.progressBaselineSet || update.Attempt != o.progressAttempt {
		o.progressAttempt = update.Attempt
		o.progressBaseline = update.DownloadedBytes
		o.progressBaselineSet = true
		return
	}
	if o.firstDataAt.IsZero() && update.DownloadedBytes > o.progressBaseline {
		o.firstDataAt = time.Now()
	}
}

func (o *generationDeliveryObservation) recordFirstData(downloadedBytes int64) {
	if o == nil {
		return
	}
	if o.firstDataAt.IsZero() {
		o.firstDataAt = time.Now()
	}
	if downloadedBytes > o.bytes {
		o.bytes = downloadedBytes
	}
}

func (a generationDeliveryMediaAdapter) PersistRemoteArtifact(userID, mediaType, artifactURL, identity string) (*model.Resource, error) {
	if a.service == nil {
		return nil, errors.New("generation media adapter is not initialized")
	}
	userID = strings.TrimSpace(userID)
	artifactURL = strings.TrimSpace(artifactURL)
	identity = strings.TrimSpace(identity)
	if userID == "" || artifactURL == "" || identity == "" {
		return nil, fmt.Errorf("generation artifact identity is incomplete")
	}
	observation := &generationDeliveryObservation{sourceKind: generationArtifactSourceKind(artifactURL), failureStage: "recovery"}
	recoveryStarted := time.Now()
	resource, persistErr := a.service.resourceDomain().RecoverOwned(userID, identity, func() (localasset.RecoveredArtifact, error) {
		kind, data, mimeType, fileName, width, height, durationMs, err := a.decodeGenerationArtifactObserved(userID, identity, mediaType, artifactURL, observation)
		if err != nil {
			return localasset.RecoveredArtifact{}, err
		}
		observation.bytes = int64(len(data))
		observation.failureStage = "persist"
		return localasset.RecoveredArtifact{
			Kind: kind, FileName: fileName, MimeType: mimeType,
			Size: int64(len(data)), Width: width, Height: height, DurationMs: durationMs,
			Body: bytes.NewReader(data),
		}, nil
	})
	observation.recoveryDuration = time.Since(recoveryStarted)
	if persistErr == nil {
		observation.failureStage = "none"
	}
	logGenerationDeliveryObservation(identity, observation, resource, persistErr)
	return resource, persistErr
}

func (a generationDeliveryMediaAdapter) decodeGenerationArtifact(userID, identity, mediaType, artifactURL string) (kind string, data []byte, mimeType, fileName string, width, height int, durationMs int64, err error) {
	return a.decodeGenerationArtifactObserved(userID, identity, mediaType, artifactURL, nil)
}

func (a generationDeliveryMediaAdapter) decodeGenerationArtifactObserved(userID, identity, mediaType, artifactURL string, observation *generationDeliveryObservation) (kind string, data []byte, mimeType, fileName string, width, height int, durationMs int64, err error) {
	kind = strings.TrimSpace(mediaType)
	switch {
	case strings.HasPrefix(artifactURL, "data:"):
		if observation != nil {
			observation.failureStage = "decode"
		}
		decodeStarted := time.Now()
		decodedType, decoded, decodeErr := a.service.decodeDataURL(artifactURL)
		if observation != nil {
			observation.decodeDuration = time.Since(decodeStarted)
		}
		if decodeErr != nil {
			return "", nil, "", "", 0, 0, 0, decodeErr
		}
		mimeType, data = decodedType, decoded
		kind = normalizeResourceKind(kind, mimeType)
		fileName = "generated." + extensionFromMimeType(mimeType)
		if kind == "image" {
			width, height = imageDimensions(data)
		}
		if kind == "video" {
			width, height, durationMs = probeGeneratedVideoMedia(data)
		}
		return kind, data, mimeType, fileName, width, height, durationMs, nil
	case strings.HasPrefix(artifactURL, "http://") || strings.HasPrefix(artifactURL, "https://"):
		if observation != nil {
			observation.failureStage = "prepare"
		}
		ctx, finish, contextErr := a.service.beginGenerationDownload(userID, identity, generationDownloadTimeout)
		if contextErr != nil {
			return "", nil, "", "", 0, 0, 0, contextErr
		}
		defer func() { finish(err == nil) }()
		if _, urlErr := validateRemoteResourceURL(artifactURL); urlErr != nil {
			return "", nil, "", "", 0, 0, 0, urlErr
		}
		policy, policyErr := a.service.RuntimePolicy()
		if policyErr != nil {
			return "", nil, "", "", 0, 0, 0, policyErr
		}
		maxBytes := megabytes(policy.Resource.GeneratedFileMB) + 1
		progress := a.service.deliveryProgressRegistry()
		headers, headerErr := a.imageDownloadHeaders(userID, identity, kind, artifactURL)
		if headerErr != nil {
			return "", nil, "", "", 0, 0, 0, headerErr
		}
		downloadStarted := time.Now()
		if observation != nil {
			observation.failureStage = "download"
			observation.downloadStartedAt = downloadStarted
		}
		result, downloadErr := outbound.DownloadResumable(ctx, artifactURL, outbound.ResumableOptions{
			PartialPath: a.artifactDownloadPartialPath(userID, identity),
			Headers:     headers,
			MaxBytes:    maxBytes,
			OnProgress: func(update outbound.ResumableProgress) {
				if observation != nil {
					observation.recordProgress(update)
				}
				progress.record(identity, deliveryProgressFromOutbound(identity, update))
			},
			OnFirstData: func(downloadedBytes int64) {
				if observation != nil {
					observation.recordFirstData(downloadedBytes)
				}
			},
		})
		if observation != nil {
			var statusErr *outbound.HTTPStatusError
			if errors.As(downloadErr, &statusErr) {
				observation.upstreamStatus = statusErr.StatusCode
			}
		}
		if observation != nil {
			observation.transferPipelineTime = time.Since(downloadStarted)
		}
		progress.clear(identity)
		if downloadErr != nil {
			if errors.Is(downloadErr, outbound.ErrResourceTooLarge) {
				if observation != nil {
					observation.errorCode = "resource_too_large"
				}
				return "", nil, "", "", 0, 0, 0, BadAuthRequest(fmt.Sprintf("远程资源必须小于 %s", formatStorageLimit(maxBytes)))
			}
			return "", nil, "", "", 0, 0, 0, downloadErr
		}
		if observation != nil {
			observation.failureStage = "decode"
		}
		decodeStarted := time.Now()
		mimeType, data = result.MimeType, result.Data
		kind = normalizeResourceKind(kind, mimeType)
		fileName = result.FileName
		if fileName == "" {
			fileName = "resource." + extensionFromMimeType(mimeType)
		}
		if kind == "image" {
			width, height = imageDimensions(data)
		}
		if kind == "video" {
			probedWidth, probedHeight, probedDurationMs := probeGeneratedVideoMedia(data)
			if width <= 0 {
				width = probedWidth
			}
			if height <= 0 {
				height = probedHeight
			}
			if durationMs <= 0 {
				durationMs = probedDurationMs
			}
		}
		if observation != nil {
			observation.decodeDuration = time.Since(decodeStarted)
			observation.bytes = int64(len(data))
		}
		return kind, data, mimeType, fileName, width, height, durationMs, nil
	default:
		if observation != nil {
			observation.failureStage = "prepare"
			observation.errorCode = "invalid_artifact"
		}
		return "", nil, "", "", 0, 0, 0, fmt.Errorf("unsupported generation artifact %q", artifactURL)
	}
}

func generationArtifactSourceKind(artifactURL string) string {
	switch {
	case strings.HasPrefix(artifactURL, "data:"):
		return "data_url"
	case strings.HasPrefix(artifactURL, "http://") || strings.HasPrefix(artifactURL, "https://"):
		return "remote_http"
	default:
		return "unsupported"
	}
}

func generationDeliveryErrorCodeAtStage(err error, stage string) string {
	if err == nil {
		return "ok"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "timeout"
	}
	if errors.Is(err, context.Canceled) {
		return "cancelled"
	}
	if errors.Is(err, outbound.ErrResourceTooLarge) {
		return "resource_too_large"
	}
	if errors.Is(err, outbound.ErrResumeRestart) {
		return "resume_restart"
	}
	var statusErr *outbound.HTTPStatusError
	if errors.As(err, &statusErr) && statusErr.StatusCode > 0 {
		return fmt.Sprintf("upstream_http_%d", statusErr.StatusCode)
	}
	var networkErr net.Error
	if errors.As(err, &networkErr) {
		if networkErr.Timeout() {
			return "network_timeout"
		}
		return "network_error"
	}
	switch stage {
	case "prepare":
		return "preparation_failed"
	case "download":
		return "download_failed"
	case "decode":
		return "decode_failed"
	case "persist":
		return "persist_failed"
	default:
		return "recovery_failed"
	}
}

func logGenerationDeliveryObservation(identity string, observation *generationDeliveryObservation, resource *model.Resource, err error) {
	if observation == nil {
		return
	}
	taskID, outputIndex := generationDeliveryIdentityForLog(identity)
	firstDataMS := int64(-1)
	if !observation.firstDataAt.IsZero() && !observation.downloadStartedAt.IsZero() {
		firstDataMS = observation.firstDataAt.Sub(observation.downloadStartedAt).Milliseconds()
	}
	errorCode := observation.errorCode
	if errorCode == "" {
		errorCode = generationDeliveryErrorCodeAtStage(err, observation.failureStage)
	}
	resourceStatus := "unknown"
	if resource != nil {
		resourceStatus = safeGenerationDeliveryLogField(string(resource.Status))
	}
	log.Printf("generation delivery observation: task_id=%s output_index=%d source=%s status=%s resource_status=%s upstream_status=%d bytes=%d attempts=%d first_data_ms=%d transfer_pipeline_ms=%d decode_ms=%d recovery_total_ms=%d failure_stage=%s error_code=%s", taskID, outputIndex, safeGenerationDeliveryLogField(observation.sourceKind), deliveryObservationStatus(err), resourceStatus, observation.upstreamStatus, observation.bytes, observation.attempts, firstDataMS, observation.transferPipelineTime.Milliseconds(), observation.decodeDuration.Milliseconds(), observation.recoveryDuration.Milliseconds(), safeGenerationDeliveryLogField(observation.failureStage), safeGenerationDeliveryLogField(errorCode))
}

func generationDeliveryIdentityForLog(identity string) (string, int) {
	separator := strings.LastIndex(identity, ":")
	if separator <= 0 {
		return "unknown", 0
	}
	outputIndex, err := strconv.Atoi(identity[separator+1:])
	if err != nil || outputIndex < 0 {
		return "unknown", 0
	}
	taskID := safeGenerationDeliveryLogField(identity[:separator])
	if taskID == "" || taskID == "unknown" {
		return "unknown", 0
	}
	return taskID, outputIndex
}

func safeGenerationDeliveryLogField(value string) string {
	if value == "" {
		return "unknown"
	}
	var safe strings.Builder
	for _, character := range value {
		if (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9') || character == '-' || character == '_' {
			safe.WriteRune(character)
		} else {
			safe.WriteByte('_')
		}
		if safe.Len() >= 80 {
			break
		}
	}
	return safe.String()
}

func deliveryObservationStatus(err error) string {
	if err == nil {
		return "ready"
	}
	return "failed"
}

// Retain same-origin provider authentication for deferred image downloads.
// Headers are request-local and never written to a download sidecar.
func (a generationDeliveryMediaAdapter) imageDownloadHeaders(userID, identity, kind, artifactURL string) (http.Header, error) {
	if kind != "image" {
		return nil, nil
	}
	taskID, _, ok := strings.Cut(identity, ":")
	if !ok {
		return nil, errors.New("generation artifact identity is incomplete")
	}
	task, err := a.service.repo.TaskForUser(userID, taskID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(task.InputJSON) == "" {
		return nil, nil
	}
	plain, err := a.service.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return nil, err
	}
	var input canvasGenerationInput
	if err := json.Unmarshal([]byte(plain), &input); err != nil {
		return nil, err
	}
	var retained struct {
		Cipher string `json:"imageDeliveryCipher"`
	}
	if err := json.Unmarshal([]byte(plain), &retained); err != nil {
		return nil, err
	}
	if retained.Cipher != "" {
		configJSON, err := a.service.decryptSettingSecret(retained.Cipher)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(configJSON), &input.Config); err != nil {
			return nil, err
		}
	}
	if input.Config.BaseURL == "" && input.Config.ChannelID == "" {
		return nil, nil
	}
	config, err := a.service.resolveProviderConfig(input.Config)
	if err != nil {
		return nil, err
	}
	if !generation.SameProviderOrigin(config.BaseURL, artifactURL) {
		return nil, nil
	}
	req, err := http.NewRequest(http.MethodGet, artifactURL, nil)
	if err != nil {
		return nil, err
	}
	if adapter, ok := a.service.protocolRegistry().Resolve(config.InterfaceType); ok {
		if auth, ok := adapter.(protocol.MediaAuthAdapter); ok {
			if err := generation.ApplyProtocolAuth(req, config, auth.MediaAuth()); err != nil {
				return nil, err
			}
		} else {
			generation.ApplyAuth(req, config)
		}
	} else {
		generation.ApplyAuth(req, config)
	}
	outbound.ApplyOutboundHeaders(req, config.Headers)
	return req.Header, nil
}

// artifactDownloadPartialPath keeps the resumable .part file per delivery
// identity so the 5s recovery loop and the success coordinator resume the same
// transfer instead of racing from byte zero.
func (a generationDeliveryMediaAdapter) artifactDownloadPartialPath(userID, identity string) string {
	sum := sha256.Sum256([]byte(userID + "\x00" + identity))
	return filepath.Join(a.service.dataDir, "cache", "artifact-downloads", hex.EncodeToString(sum[:])+".part")
}

// generationLocalArtifactPresent checks the same FileStore path storeResourceObject
// writes. asset.Service.validateLocalResource and any future Retry lock stay in
// the resource-worker domain; this adapter does not edit that package.
func (s *Service) generationLocalArtifactPresent(resource *model.Resource) bool {
	if s == nil || resource == nil || strings.TrimSpace(resource.ObjectKey) == "" {
		return false
	}
	body, err := localasset.NewFileStore(s.dataDir).Open(resource.ObjectKey)
	if err != nil {
		return false
	}
	_ = body.Close()
	return true
}
