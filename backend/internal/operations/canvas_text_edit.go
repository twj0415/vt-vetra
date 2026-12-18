package operations

import (
	"strings"
	"unicode/utf8"

	"infinite-canvas/backend/internal/canvas/capability"
)

const textEditSchema = `{"type":"object","additionalProperties":false,"properties":{"mode":{"type":"string","enum":["replaceAll","before","after","append","prepend"]},"match":{"type":"string","description":"原文字面量。before/after 要求唯一匹配。"},"text":{"type":"string","description":"仅填新增或替换的文字，保留需要的空格与换行。"}},"required":["mode","text"]}`

type canvasTextEdit struct {
	Mode  string  `json:"mode"`
	Match string  `json:"match"`
	Text  *string `json:"text"`
}

// Resolve all sources against the same pre-write document, including swaps.
func editedNodeText(node map[string]any, edit *canvasTextEdit, copying bool) (string, error) {
	if node == nil {
		return "", NotFound("node_not_found", "找不到原文节点")
	}
	kind, _ := node["type"].(string)
	meta, _ := node["metadata"].(map[string]any)
	var body any
	switch kind {
	case "image", "video", "audio":
		body = meta["composerContent"]
		if body == nil {
			body = meta["prompt"]
		}
	case "markdown", "text":
		body = meta["content"]
	default:
		return "", InvalidArg("unsupported_node_kind", "请选择文本、Markdown 或媒体节点")
	}
	text, ok := body.(string)
	if (!ok && body != nil) || meta["workflowKind"] == "character" {
		return "", InvalidArg("invalid_text_source", "该节点没有可编辑的普通正文")
	}
	if copying && strings.TrimSpace(text) == "" {
		return "", InvalidArg("empty_text_source", "原文为空，已停止复制")
	}
	if edit == nil {
		return text, nil
	}
	if edit.Text == nil || (*edit.Text == "" && edit.Mode != "replaceAll") {
		return "", InvalidArg("invalid_text_edit", "请填写修改文字")
	}
	insert := *edit.Text
	switch edit.Mode {
	case "append", "prepend":
		if edit.Match != "" {
			return "", InvalidArg("invalid_text_edit", "首尾追加请省略 match")
		}
		if edit.Mode == "prepend" {
			return insert + text, nil
		}
		return text + insert, nil
	case "replaceAll", "before", "after":
		if edit.Match == "" {
			return "", InvalidArg("invalid_text_edit", "请填写要匹配的原文")
		}
		count := strings.Count(text, edit.Match)
		if count == 0 {
			return "", InvalidArg("text_match_missing", "找不到指定原文，整批未修改")
		}
		if edit.Mode != "replaceAll" {
			if count != 1 || strings.Index(text, edit.Match) != strings.LastIndex(text, edit.Match) {
				return "", InvalidArg("text_match_ambiguous", "插入位置不唯一，请提供更长的原文")
			}
			if edit.Mode == "before" {
				insert += edit.Match
			} else {
				insert = edit.Match + insert
			}
		}
		// Bound expansion before allocating the replacement string.
		descriptor, _ := capability.BuiltinRegistry().Resolve(kind)
		size := utf8.RuneCountInString(text) + count*(utf8.RuneCountInString(insert)-utf8.RuneCountInString(edit.Match))
		if size > descriptor.PatchFields["content"].MaxRunes {
			return "", InvalidArg("invalid_text_edit", "替换结果超过节点正文长度限制")
		}
		return strings.ReplaceAll(text, edit.Match, insert), nil
	default:
		return "", InvalidArg("invalid_text_edit", "不支持的文字修改方式")
	}
}
