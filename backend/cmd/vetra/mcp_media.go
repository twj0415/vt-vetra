package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func mediaContent(mime, encoded string) (mcp.Content, error) {
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) == 0 {
		return nil, &cliError{code: exitInternal, reason: "invalid_media_data", msg: "媒体内容为空或编码无效"}
	}
	switch {
	case strings.HasPrefix(mime, "image/"):
		return &mcp.ImageContent{MIMEType: mime, Data: data}, nil
	case strings.HasPrefix(mime, "audio/"):
		return &mcp.AudioContent{MIMEType: mime, Data: data}, nil
	default:
		return &mcp.EmbeddedResource{Resource: &mcp.ResourceContents{
			URI: fmt.Sprintf("vetra://media/%x", sha256.Sum256(data)), MIMEType: mime, Blob: data,
		}}, nil
	}
}

func operationMCPResult(name string, raw json.RawMessage) *mcp.CallToolResult {
	if name != "media.overview" && name != "media.inspect" {
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(raw)}}}
	}
	var envelope map[string]any
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return toolError(err)
	}
	result, _ := envelope["result"].(map[string]any)
	parts, _ := result["content"].([]any)
	// Keep source/version/timing in the first block. Following blocks match
	// the metadata entries in order without duplicating base64 in model text.
	content := make([]mcp.Content, 1, len(parts)+1)
	for _, item := range parts {
		part, _ := item.(map[string]any)
		mime, _ := part["mimeType"].(string)
		encoded, _ := part["data"].(string)
		block, err := mediaContent(mime, encoded)
		if err != nil {
			return toolError(err)
		}
		delete(part, "data")
		content = append(content, block)
	}
	metadata, err := json.Marshal(envelope)
	if err != nil {
		return toolError(err)
	}
	content[0] = &mcp.TextContent{Text: string(metadata)}
	return &mcp.CallToolResult{Content: content}
}

func businessMCPResult(tool businessTool, raw json.RawMessage) *mcp.CallToolResult {
	if tool.Path == "/creation-view" {
		var view map[string]any
		if err := json.Unmarshal(raw, &view); err != nil {
			return toolError(err)
		}
		if image, ok := view["image"].(string); ok && image != "" {
			block, err := mediaContent("image/jpeg", image)
			if err != nil {
				return toolError(err)
			}
			delete(view, "image")
			metadata, err := json.Marshal(view)
			if err != nil {
				return toolError(err)
			}
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(metadata)}, block}}
		}
	}
	if tool.Method == "GET" && tool.Path == "/resources/:id/file" {
		var file struct {
			MIMEType string `json:"mimeType"`
			Data     string `json:"data"`
		}
		if json.Unmarshal(raw, &file) == nil && file.Data != "" {
			block, err := mediaContent(file.MIMEType, file.Data)
			if err != nil {
				return toolError(err)
			}
			return &mcp.CallToolResult{Content: []mcp.Content{block}}
		}
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(raw)}}}
}
