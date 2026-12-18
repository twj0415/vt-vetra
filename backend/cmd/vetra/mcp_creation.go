package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Only project routes actually advertised by this workspace. The full HTTP
// schema remains available in --all-tools; the default uses business fields.
func creationTool(tool businessTool) *mcp.Tool {
	fields := map[string]any{}
	params := map[string]any{"type": "object", "properties": fields, "additionalProperties": false}
	props, _ := tool.Params["properties"].(map[string]any)
	text := map[string]any{"type": "string", "minLength": 1}
	pageSize := map[string]any{"type": "integer", "minimum": 1}
	entry := &mcp.Tool{InputSchema: params, Annotations: &mcp.ToolAnnotations{ReadOnlyHint: tool.ReadOnly}}
	if strings.HasPrefix(tool.Path, "/creation-conversations") {
		return conversationTool(tool, entry, params, fields, props)
	}
	switch tool.Method + " " + tool.Path {
	case "GET /creation-view":
		entry.Name, entry.Description = "creation.ui", "读取开发版当前创作页的控件、滚动位置和状态。可指定 conversationId 校验页面，screenshot=true 附脱敏页面预览。"
		fields["conversationId"], fields["screenshot"] = text, map[string]any{"type": "boolean"}
	case "GET /projects":
		entry.Name = "project.list"
		entry.Description = "分页列出工作区作品，取得 projectId 后用 project.get 查看详情。"
		fields["page"], fields["pageSize"] = pageSize, pageSize
	case "GET /projects/:id":
		entry.Name = "project.get"
		entry.Description = "按作品 ID 读取作品详情。读取画布节点和连线用 canvas.get。"
		fields["projectId"] = text
		params["required"] = []string{"projectId"}
	case "POST /projects", "POST /tasks", "POST /resources":
		body, _ := props["body"].(map[string]any)
		bodyFields, _ := body["properties"].(map[string]any)
		if len(bodyFields) == 0 {
			return nil
		}
		for name, field := range bodyFields {
			fields[name] = field
		}
		switch tool.Path {
		case "/projects":
			entry.Name = "project.create"
			entry.Description = "按名称创建作品，支持 type、aspectRatio 和 description。结果未知时先用 project.list 确认，避免重复创建。"
			fields["name"] = text
			params["required"] = []string{"name"}
		case "/tasks":
			entry.Name = "generation.submit"
			entry.Description = "提交生成任务，按所选渠道计费，由外部调用方审批。先用 model.catalog 确认模型。返回任务后用 task.get 查询，提交结果未知时用 task.find_by_operation 查原编号。"
			fields["operationId"] = props["operationId"]
			params["required"] = []string{"operationId", "type", "prompt"}
			entry.Annotations.IdempotentHint = true
		case "/resources":
			entry.Name = "resource.upload"
			entry.Description = "上传文件并返回 resource。filePath 和 Base64 文件 file 二选一。将 resource.id 传给 asset.save 入库，再用 canvas.assets.import 导入画布。"
			fields["filePath"], fields["file"], fields["operationId"] = props["filePath"], props["file"], props["operationId"]
			params["oneOf"] = []any{map[string]any{"required": []string{"filePath"}}, map[string]any{"required": []string{"file"}}}
		}
	case "PUT /assets/:id":
		entry.Name = "asset.save"
		entry.Description = "把已上传的媒体资源保存为素材，已有 assetId 会覆盖原记录。新增时使用唯一 assetId，resourceId 取自 resource.upload 返回的 resource.id。"
		fields["assetId"], fields["resourceId"], fields["title"] = text, text, text
		fields["kind"] = map[string]any{"type": "string", "enum": []string{"image", "video", "audio"}}
		params["required"] = []string{"assetId", "resourceId", "title", "kind"}
	case "PUT /canvas-projects/:id":
		entry.Name = "canvas.create"
		entry.Description = "用新的唯一 canvasId 和标题创建空画布。重试前先用 canvas.get 读取该 ID，已有画布用节点或分镜工具编辑。"
		fields["canvasId"], fields["title"] = text, text
		params["required"] = []string{"canvasId", "title"}
	case "GET /tasks":
		entry.Name = "task.list"
		entry.Description = "列出最近任务。projectId 按画布 ID 筛选，activeOnly 只列进行中的任务。"
		fields["projectId"], fields["pageSize"], fields["activeOnly"] = text, pageSize, map[string]any{"type": "boolean"}
	case "GET /tasks/by-operation/:operationId":
		entry.Name = "task.find_by_operation"
		entry.Description = "按提交时的 operationId 和 projectId 查原任务。画布任务传原画布 ID，独立任务省略 projectId。暂时查不到时保留原编号，避免重复计费。"
		fields["operationId"], fields["projectId"] = text, text
		params["required"] = []string{"operationId"}
	case "POST /tasks/:id/cancel":
		entry.Name = "task.cancel"
		entry.Description = "请求取消指定任务。用 task.get 确认最终状态，已提交上游的任务可能仍会计费。"
		fields["taskId"] = text
		params["required"] = []string{"taskId"}
	default:
		return nil
	}
	return entry
}

func conversationTool(tool businessTool, entry *mcp.Tool, params, fields, props map[string]any) *mcp.Tool {
	const assistant = "/creation-conversations/:id/assistant"
	text := map[string]any{"type": "string", "minLength": 1}
	entry.Description = tool.Summary
	switch tool.Method + " " + tool.Path {
	case "GET /creation-conversations":
		entry.Name, entry.Description = "creation.list", "列出创作对话，返回 id、标题、归档与运行状态。"
	case "POST /creation-conversations":
		entry.Name, entry.Description = "creation.create", "创建可在创作页历史中打开的对话，使用返回的 id 作为 conversationId。"
	case "GET /creation-conversations/:id":
		entry.Name, entry.Description = "creation.get", "读取对话标题、revision 和状态。消息正文使用 creation.history。"
	case "PATCH /creation-conversations/:id":
		entry.Name, entry.Description = "creation.rename", "用 creation.get 返回的 revision 作为 expectedRevision 修改标题。"
	case "POST /creation-conversations/:id/read":
		entry.Name, entry.Description = "creation.read", "标记指定对话已读。"
	case "POST /creation-conversations/:id/open":
		entry.Name, entry.Description = "creation.open", "在已打开的开发版创作页切换到指定对话。通过 creation.ui 确认页面加载完成。"
	case "POST /creation-conversations/:id/archive":
		entry.Name, entry.Description = "creation.archive", "归档已结束的对话。"
	case "POST /creation-conversations/:id/unarchive":
		entry.Name, entry.Description = "creation.unarchive", "恢复已归档的对话。"
	case "GET " + assistant + "/history":
		entry.Name, entry.Description = "creation.history", "读取最近 40 轮和生成中的 active。hasMore 时把 nextBefore 传给 beforeTurnId。"
		fields["beforeTurnId"] = text
	case "POST " + assistant + "/messages":
		entry.Name = "creation.send"
		entry.Description += " 传 message 或附件。追问沿用 conversationId 并换新编号。回答附 questionAnswers，重试附 retryOfTurnId 和原输入。"
		entry.Annotations.IdempotentHint = true
	case "POST " + assistant + "/supplements":
		entry.Name = "creation.supplement"
	case "POST " + assistant + "/stop":
		entry.Name = "creation.stop"
	case "POST " + assistant + "/questions/cancel":
		entry.Name = "creation.questions.cancel"
	default:
		return nil
	}
	if strings.Contains(tool.Path, "/:id") {
		fields["conversationId"] = text
		required := []string{"conversationId"}
		if tool.Method == "PATCH" || tool.Method == "POST" && strings.HasPrefix(tool.Path, assistant+"/") {
			body, _ := props["body"].(map[string]any)
			bodyFields, _ := body["properties"].(map[string]any)
			if len(bodyFields) == 0 {
				return nil
			}
			for name, field := range bodyFields {
				fields[name] = field
			}
			keys, _ := body["required"].([]any)
			for _, key := range keys {
				if name, ok := key.(string); ok {
					required = append(required, name)
				}
			}
		}
		params["required"] = required
	}
	return entry
}

func (c *client) creationArgs(ctx context.Context, entry *mcp.Tool, raw json.RawMessage) (businessArgs, error) {
	var args businessArgs
	var values map[string]json.RawMessage
	if err := json.Unmarshal(raw, &values); err != nil || values == nil {
		return args, fmt.Errorf("参数必须是 JSON 对象")
	}
	schema := entry.InputSchema.(map[string]any)
	properties := schema["properties"].(map[string]any)
	for name := range values {
		if _, allowed := properties[name]; !allowed {
			return args, fmt.Errorf("%s 不接受参数 %s", entry.Name, name)
		}
	}
	stringValue := func(name string) string {
		var value string
		_ = json.Unmarshal(values[name], &value)
		return strings.TrimSpace(value)
	}
	required, _ := schema["required"].([]string)
	for _, name := range required {
		if name == "expectedRevision" {
			if n, err := strconv.ParseInt(string(values[name]), 10, 64); err != nil || n < 1 {
				return args, fmt.Errorf("expectedRevision 必须是正整数")
			}
			continue
		}
		if stringValue(name) == "" {
			return args, fmt.Errorf("%s 必须是非空字符串", name)
		}
	}
	if entry.Name == "creation.ui" {
		args.Query = map[string]string{"screenshot": strconv.FormatBool(string(values["screenshot"]) == "true")}
		if id := stringValue("conversationId"); id != "" {
			args.Query["conversationId"] = id
		}
		return args, nil
	}
	if strings.HasPrefix(entry.Name, "creation.") {
		if _, ok := values["conversationId"]; ok {
			args.Path = map[string]string{"id": stringValue("conversationId")}
			delete(values, "conversationId")
		}
		if entry.Name == "creation.history" {
			if before := stringValue("beforeTurnId"); before != "" {
				args.Query = map[string]string{"beforeTurnId": before}
			}
		} else if len(values) > 0 {
			body, err := json.Marshal(values)
			args.Body = body
			return args, err
		}
		return args, nil
	}
	switch entry.Name {
	case "task.list", "project.list", "task.find_by_operation":
		if entry.Name == "task.find_by_operation" {
			args.Path = map[string]string{"operationId": stringValue("operationId")}
			delete(values, "operationId")
		}
		args.Query = map[string]string{}
		for key, value := range values {
			switch key {
			case "projectId":
				if stringValue(key) == "" {
					return args, fmt.Errorf("projectId 必须是非空字符串")
				}
				args.Query[key] = stringValue(key)
			case "activeOnly":
				if string(value) != "true" && string(value) != "false" {
					return args, fmt.Errorf("activeOnly 必须是布尔值")
				}
				args.Query[key] = string(value)
			default:
				if n, err := strconv.Atoi(string(value)); err != nil || n < 1 {
					return args, fmt.Errorf("%s 必须是正整数", key)
				}
				args.Query[key] = string(value)
			}
		}
	case "project.get":
		args.Path = map[string]string{"id": stringValue("projectId")}
	case "task.cancel":
		args.Path = map[string]string{"id": stringValue("taskId")}
	case "asset.save":
		id, resourceID := stringValue("assetId"), stringValue("resourceId")
		kind := stringValue("kind")
		if kind != "image" && kind != "audio" && kind != "video" {
			return args, fmt.Errorf("kind 必须是 image、video 或 audio")
		}
		info, err := c.callBusiness(ctx, businessTool{Method: "GET", Path: "/resources/:id"}, businessArgs{Path: map[string]string{"id": resourceID}})
		if err != nil {
			return args, err
		}
		var response struct {
			Resource struct {
				ID, MimeType                    string
				Size, Width, Height, DurationMs int64
			}
		}
		if err := json.Unmarshal(info, &response); err != nil {
			return args, err
		}
		resource := response.Resource
		if resource.ID != resourceID || !strings.HasPrefix(resource.MimeType, kind+"/") {
			return args, fmt.Errorf("资源 ID 或媒体类型不匹配")
		}
		args.Path = map[string]string{"id": id}
		data := map[string]any{"storageKey": "resource:" + resourceID, "mimeType": resource.MimeType,
			"bytes": resource.Size, "width": resource.Width, "height": resource.Height, "durationMs": resource.DurationMs}
		asset := map[string]any{"id": id, "resourceId": resourceID, "title": stringValue("title"), "kind": kind,
			"coverUrl": "", "tags": []string{}, "data": data}
		body, err := json.Marshal(map[string]any{"asset": asset})
		args.Body = body
		return args, err
	case "canvas.create":
		id := stringValue("canvasId")
		args.Path = map[string]string{"id": id}
		project := map[string]any{"id": id, "title": stringValue("title"), "revision": 0, "nodes": []any{}, "connections": []any{}}
		body, err := json.Marshal(map[string]any{"project": project})
		args.Body = body
		return args, err
	case "project.create", "generation.submit", "resource.upload":
		if err := json.Unmarshal(raw, &args); err != nil {
			return args, err
		}
		if entry.Name == "resource.upload" && (args.FilePath == "") == (args.File == nil) {
			return args, fmt.Errorf("filePath 和 file 必须提供且只能提供一个")
		}
		delete(values, "filePath")
		delete(values, "file")
		delete(values, "operationId")
		body, err := json.Marshal(values)
		args.Body = body
		return args, err
	default:
		return args, fmt.Errorf("未知创作工具 %s", entry.Name)
	}
	return args, nil
}
