package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
)

// processTask binds the decrypted task to its execution context before attempting recovery or generation.
func (s *Service) processTask(ctx context.Context, task model.Task) (map[string]interface{}, []map[string]interface{}, error) {
	if err := validateTaskType(task.Type); err != nil {
		return nil, nil, err
	}
	decryptedInput, err := s.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return nil, nil, err
	}
	task.InputJSON = decryptedInput
	ctx = s.taskGenerationContext(ctx, task)
	defer s.taskExecutions.Delete(taskExecutionKey{task.ID, task.Attempts})
	if result, recovered, err := s.recoverImageSubmission(ctx, task); recovered {
		return result, nil, err
	}
	if err := validateGenerationExecution(task); err != nil {
		return nil, nil, err
	}
	result, err := s.processCanvasGenerationTask(ctx, task.UserID, task.ProjectID, task.Type, task.Prompt, task.InputJSON)
	return result, nil, err
}

func (s *Service) taskGenerationContext(ctx context.Context, task model.Task) context.Context {
	ctx = withTaskExecutionID(ctx, task.ID)
	ctx = withProviderAnalytics(ctx, s, task)
	runtime, _ := generation.RuntimeFromContext(ctx)
	runtime.Stages = appTaskStagePort{service: s, task: task}
	runtime.Delivery = appTaskDeliveryPort{service: s, taskID: task.ID}
	ctx = generation.WithRuntime(ctx, runtime)
	return context.WithValue(ctx, imageTaskContext{}, task)
}

func validateGenerationExecution(task model.Task) error {
	switch task.Type {
	case "canvas_text", "canvas_image", "canvas_video", "canvas_audio":
		return nil
	}
	if strings.HasPrefix(task.Type, "video_") {
		if !canRunProviderTask(task) {
			return errors.New("视频任务缺少可执行的模型配置")
		}
		return nil
	}
	return errors.New("任务类型没有可用的执行分支")
}

func canRunProviderTask(task model.Task) bool {
	if !strings.HasPrefix(task.Type, "video_") || strings.TrimSpace(task.InputJSON) == "" {
		return false
	}
	var input map[string]any
	if err := json.Unmarshal([]byte(task.InputJSON), &input); err != nil {
		return false
	}
	return modelcatalog.HasExecutableVideoConfig(input)
}
