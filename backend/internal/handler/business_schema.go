package handler

import (
	"fmt"
	yaml "github.com/goccy/go-yaml"
	"infinite-canvas/backend/internal/project"
	"infinite-canvas/backend/internal/task"
	"reflect"
	"strings"
)

// The mounted route graph owns availability; OpenAPI contributes schemas only.
// Legacy hosted paths in the document cannot become external tools by themselves.
func enrichBusinessSchemas(catalog *BusinessCatalog) {
	var spec map[string]any
	if yaml.Unmarshal(openAPISpec, &spec) != nil {
		return
	}
	paths, _ := spec["paths"].(map[string]any)
	var resolve func(any, int) any
	resolve = func(value any, depth int) any {
		if depth > 12 {
			return map[string]any{"type": "object"}
		}
		switch v := value.(type) {
		case map[string]any:
			if ref, ok := v["$ref"].(string); ok && strings.HasPrefix(ref, "#/") {
				var target any = spec
				for _, part := range strings.Split(ref[2:], "/") {
					m, ok := target.(map[string]any)
					if !ok {
						return map[string]any{}
					}
					target = m[part]
				}
				return resolve(target, depth+1)
			}
			out := map[string]any{}
			for k, x := range v {
				out[k] = resolve(x, depth+1)
			}
			return out
		case []any:
			out := make([]any, len(v))
			for i, x := range v {
				out[i] = resolve(x, depth+1)
			}
			return out
		default:
			return v
		}
	}
	for i := range catalog.Tools {
		t := &catalog.Tools[i]
		parts := strings.Split(t.Path, "/")
		for n, p := range parts {
			if strings.HasPrefix(p, ":") {
				parts[n] = "{" + p[1:] + "}"
			}
		}
		path, _ := paths[strings.Join(parts, "/")].(map[string]any)
		operation, _ := path[strings.ToLower(t.Method)].(map[string]any)
		if operation == nil {
			continue
		}
		if summary, ok := operation["summary"].(string); ok {
			t.Summary = summary + " (" + t.Method + " " + t.Path + ")"
		}
		for _, container := range []map[string]any{path, operation} {
			parameters, _ := container["parameters"].([]any)
			for _, raw := range parameters {
				parameter, _ := resolve(raw, 0).(map[string]any)
				if parameter["in"] != "query" {
					continue
				}
				name, _ := parameter["name"].(string)
				if name == "" {
					continue
				}
				properties := t.Params["properties"].(map[string]any)
				query := properties["query"].(map[string]any)
				fields, _ := query["properties"].(map[string]any)
				if fields == nil {
					fields = map[string]any{}
					query["properties"] = fields
				}
				description, _ := parameter["description"].(string)
				schema, _ := resolve(parameter["schema"], 0).(map[string]any)
				fields[name] = map[string]any{"type": "string", "description": description, "x-value-schema": schema}
				if schema["default"] != nil {
					fields[name].(map[string]any)["default"] = fmt.Sprint(schema["default"])
				}
				if parameter["required"] == true {
					required, _ := query["required"].([]string)
					query["required"] = append(required, name)
				}
			}
		}
		request, _ := operation["requestBody"].(map[string]any)
		content, _ := request["content"].(map[string]any)
		jsonBody, _ := content["application/json"].(map[string]any)
		if schema, ok := jsonBody["schema"]; ok {
			if request["required"] == true {
				t.require("body")
			}
			properties, _ := t.Params["properties"].(map[string]any)
			properties["body"] = resolve(schema, 0)
		}
	}
	for i := range catalog.Tools {
		t := &catalog.Tools[i]
		enrichBusinessQueries(t)
		var request any
		switch t.Method + " " + t.Path {
		case "POST " + creationAssistantPath + "/messages":
			request = creationMessage{}
			t.Summary = "发送创作文本或回答澄清，按当前助手模型计费。使用 clientRequestId 去重，按 turnId 查询历史。"
			t.SubmitsGeneration, t.Cost = true, "selected-channel"
		case "POST " + creationAssistantPath + "/supplements":
			request = creationSupplement{}
			t.Summary = "向正在执行的文本轮次补充要求，同一次补充复用 requestId。"
		case "POST " + creationAssistantPath + "/stop":
			request = creationStop{}
			t.Summary = "停止指定的创作文本轮次，最终状态以历史为准。"
		case "POST " + creationAssistantPath + "/questions/cancel":
			request = creationDismiss{}
			t.Summary = "取消指定轮次的一组待回答问题。"
		case "PATCH /creation-conversations/:id":
			request = struct {
				ExpectedRevision int64  `json:"expectedRevision"`
				Title            string `json:"title"`
			}{}
		case "POST /projects":
			request = project.CreateProjectRequest{}
			t.require("body")
		case "POST /tasks":
			request = task.CreateRequest{}
		case "POST /timeline/renders":
			request = task.TimelineRenderCreateRequest{}
		case "POST /timeline/transcriptions":
			request = task.TimelineTranscriptionCreateRequest{}
		case "PUT /workspace/model-config":
			request = struct {
				Config           map[string]any `json:"config"`
				ExpectedRevision int64          `json:"expectedRevision"`
			}{}
		case "POST /resources":
			request = struct {
				Kind       string `json:"kind"`
				Width      int    `json:"width"`
				Height     int    `json:"height"`
				DurationMs int64  `json:"durationMs"`
			}{}
		}
		if request != nil {
			properties, _ := t.Params["properties"].(map[string]any)
			body := businessGoSchema(reflect.TypeOf(request), 0)
			fields := body["properties"].(map[string]any)
			if t.Method == "PATCH" && t.Path == "/creation-conversations/:id" {
				t.require("body")
				body["required"] = []string{"expectedRevision", "title"}
			}
			if strings.HasPrefix(t.Path, creationAssistantPath+"/") {
				t.require("body")
			}
			switch request.(type) {
			case creationMessage:
				body["required"] = []string{"clientRequestId"}
				fields["clientRequestId"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 80, "description": "每条新消息使用新编号，重发同一请求复用原编号。"}
			case creationSupplement:
				body["required"] = []string{"sessionId", "turnId", "requestId"}
			case creationStop:
				body["required"] = []string{"turnId"}
			case creationDismiss:
				body["required"] = []string{"sessionId", "turnId", "groupId"}
			case project.CreateProjectRequest:
				body["required"] = []string{"name"}
			case task.CreateRequest:
				body["required"] = []string{"type", "prompt"}
				fields["type"] = map[string]any{"type": "string", "pattern": "^(text|canvas_(text|image|video|audio)|video_.+)$", "description": "画布任务使用 canvas_text、canvas_image、canvas_video 或 canvas_audio。"}
				fields["prompt"] = map[string]any{"type": "string", "minLength": 1}
				fields["projectId"] = map[string]any{"type": "string", "description": "画布任务填写画布 ID。"}
				fields["input"] = map[string]any{"type": "object", "description": "模型输入参数，工具会将 operationId 写入 metadata.clientOperationId。"}
			}
			properties["body"] = body
		}
	}
}

func businessGoSchema(t reflect.Type, depth int) map[string]any {
	if depth > 8 {
		return map[string]any{"type": "object"}
	}
	if t.Kind() == reflect.Pointer {
		return businessGoSchema(t.Elem(), depth+1)
	}
	switch t.Kind() {
	case reflect.Struct:
		props := map[string]any{}
		for i := 0; i < t.NumField(); i++ {
			field := t.Field(i)
			if !field.IsExported() {
				continue
			}
			name := strings.Split(field.Tag.Get("json"), ",")[0]
			if name == "-" {
				continue
			}
			if name == "" {
				name = field.Name
			}
			props[name] = businessGoSchema(field.Type, depth+1)
		}
		return map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	case reflect.String:
		return map[string]any{"type": "string"}
	case reflect.Bool:
		return map[string]any{"type": "boolean"}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return map[string]any{"type": "integer"}
	case reflect.Float32, reflect.Float64:
		return map[string]any{"type": "number"}
	case reflect.Array, reflect.Slice:
		return map[string]any{"type": "array", "items": businessGoSchema(t.Elem(), depth+1)}
	case reflect.Map:
		return map[string]any{"type": "object", "additionalProperties": true}
	default:
		return map[string]any{}
	}
}
