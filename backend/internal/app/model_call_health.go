package app

import (
	"strings"
	"time"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/repository"
)

const (
	modelCallHealthRecentLimit = 10
	modelCallHealthWindow      = 30 * 24 * time.Hour
)

// ModelCallHealth summarizes recorded request outcomes for one channel or one
// channel model. RecentResults runs oldest to newest; true means succeeded.
type ModelCallHealth struct {
	ChannelID       string     `json:"channelId"`
	Model           string     `json:"model,omitempty"`
	RecentResults   []bool     `json:"recentResults"`
	SampleCount24h  int        `json:"sampleCount24h"`
	SuccessCount24h int        `json:"successCount24h"`
	LastCalledAt    *time.Time `json:"lastCalledAt,omitempty"`
	LastFailureCode string     `json:"lastFailureCode,omitempty"`
}

type ModelCallHealthReport struct {
	Models     []ModelCallHealth `json:"models"`
	Channels   []ModelCallHealth `json:"channels"`
	ComputedAt time.Time         `json:"computedAt"`
}

type modelCallHealthKey struct{ channelID, model string }

type modelCallResult struct {
	failureCode string
	key         modelCallHealthKey
	succeeded   bool
	at          time.Time
}

// ModelCallHealth is a read model over the current user's request logs. It
// describes past requests only and does not change channel routing.
func (s *Service) ModelCallHealth(userID string, now time.Time) (*ModelCallHealthReport, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, Unauthorized("请先进入工作区")
	}
	if now.IsZero() {
		now = time.Now()
	}
	now = now.UTC()
	rows, err := s.repo.ModelCallOutcomes(userID, now.Add(-modelCallHealthWindow), now.Add(time.Second))
	if err != nil {
		return nil, err
	}
	models := map[modelCallHealthKey]*ModelCallHealth{}
	channels := map[string]*ModelCallHealth{}
	modelOrder := []modelCallHealthKey{}
	channelOrder := []string{}
	since24h := now.Add(-24 * time.Hour)
	for _, result := range modelCallResults(rows) {
		modelEntry := models[result.key]
		if modelEntry == nil {
			modelEntry = &ModelCallHealth{ChannelID: result.key.channelID, Model: result.key.model}
			models[result.key] = modelEntry
			modelOrder = append(modelOrder, result.key)
		}
		channelEntry := channels[result.key.channelID]
		if channelEntry == nil {
			channelEntry = &ModelCallHealth{ChannelID: result.key.channelID}
			channels[result.key.channelID] = channelEntry
			channelOrder = append(channelOrder, result.key.channelID)
		}
		at := result.at
		for _, entry := range []*ModelCallHealth{modelEntry, channelEntry} {
			entry.RecentResults = appendRecentResult(entry.RecentResults, result.succeeded)
			entry.LastFailureCode = result.failureCode
			entry.LastCalledAt = &at
			if !at.Before(since24h) {
				entry.SampleCount24h++
				if result.succeeded {
					entry.SuccessCount24h++
				}
			}
		}
	}
	report := &ModelCallHealthReport{Models: make([]ModelCallHealth, 0, len(modelOrder)), Channels: make([]ModelCallHealth, 0, len(channelOrder)), ComputedAt: now}
	for _, key := range modelOrder {
		report.Models = append(report.Models, *models[key])
	}
	for _, id := range channelOrder {
		report.Channels = append(report.Channels, *channels[id])
	}
	return report, nil
}

// modelCallResults yields one result per request in attempt order. Attempts
// for the model a task was created with collapse into the task's final state,
// placed at its last attempt: a retried success counts once, and a job the
// upstream accepted but later failed counts as failed. Other attempts keep
// their own outcome.
func modelCallResults(rows []repository.ModelCallOutcome) []modelCallResult {
	keys := make([]modelCallHealthKey, len(rows))
	taskBound := make([]bool, len(rows))
	lastTaskAttempt := map[string]int{}
	for index, row := range rows {
		keys[index], taskBound[index] = modelCallTarget(row)
		if taskBound[index] {
			lastTaskAttempt[row.TaskID] = index
		}
	}
	results := make([]modelCallResult, 0, len(rows))
	for index, row := range rows {
		key := keys[index]
		if key.channelID == "" || key.model == "" || taskBound[index] && lastTaskAttempt[row.TaskID] != index {
			continue
		}
		if succeeded, finished := modelCallOutcome(row, taskBound[index]); finished {
			result := modelCallResult{key: key, succeeded: succeeded, at: row.CreatedAt.UTC()}
			if !succeeded && row.Status == model.ApiCallStatusFailed {
				failure := generation.Failure{Category: generation.FailureCategory(row.ErrorCode), ProviderMessage: row.AssistantParameterError}
				result.failureCode = string(failure.ForAssistant().Category)
			}
			results = append(results, result)
		}
	}
	return results
}

// modelCallOutcome reads a task-bound attempt from its task and any other
// attempt from its own log. Queued, running, cancelled and unknown states are
// not results.
func modelCallOutcome(row repository.ModelCallOutcome, taskBound bool) (succeeded, finished bool) {
	if taskBound {
		switch row.TaskStatus {
		case model.TaskStatusSucceeded:
			return true, true
		case model.TaskStatusFailed:
			return false, true
		}
		return false, false
	}
	switch row.Status {
	case model.ApiCallStatusSucceeded:
		return true, true
	case model.ApiCallStatusFailed:
		return false, true
	}
	return false, false
}

// modelCallTarget resolves the channel and upstream model shown in the model
// picker, and whether the attempt is for the model its task was created with.
// Local channels are not recorded on backend-task logs, so such an attempt
// takes the channel from the task's "channelId::model" key.
func modelCallTarget(row repository.ModelCallOutcome) (modelCallHealthKey, bool) {
	channelID := strings.TrimSpace(row.ChannelID)
	modelName := strings.TrimSpace(row.Model)
	taskChannel, taskModel := modelcatalog.SplitModelKey(row.TaskModel)
	if modelName == "" {
		modelName = taskModel
	}
	taskBound := strings.TrimSpace(row.TaskID) != "" && taskModel != "" && modelName == taskModel &&
		(channelID == "" || taskChannel == "" || channelID == taskChannel)
	if channelID == "" && taskBound {
		channelID = taskChannel
	}
	return modelCallHealthKey{channelID: channelID, model: modelName}, taskBound
}

// Results arrive in ascending time order, so keeping the tail yields the
// latest requests while preserving left-to-right chronology.
func appendRecentResult(results []bool, succeeded bool) []bool {
	results = append(results, succeeded)
	if len(results) > modelCallHealthRecentLimit {
		results = results[len(results)-modelCallHealthRecentLimit:]
	}
	return results
}
