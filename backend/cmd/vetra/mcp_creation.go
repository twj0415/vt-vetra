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
	switch tool.Method + " " + tool.Path {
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
		if stringValue(name) == "" {
			return args, fmt.Errorf("%s 必须是非空字符串", name)
		}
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
