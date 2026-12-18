package handler

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/skills"
)

const creationAssistantPath = "/creation-conversations/:id/assistant"

func assistantHistoryScope(c *gin.Context) (string, assistantturns.BusinessScope) {
	if id := c.Param("id"); id != "" {
		return "", assistantturns.BusinessScope{Kind: "creation", ID: id}
	}
	return strings.TrimSpace(c.Query("canvasId")), assistantturns.BusinessScope{Kind: c.Query("scopeKind"), ID: c.Query("scopeId")}
}

type creationMessage struct {
	ClientRequestID string                    `json:"clientRequestId"`
	Message         string                    `json:"message"`
	RetryOfTurnID   string                    `json:"retryOfTurnId,omitempty"`
	Attachments     []app.AssistantAttachment `json:"attachments,omitempty"`
	References      []assistantReference      `json:"references,omitempty"`
	Skills          []skills.Pin              `json:"skills,omitempty"`
	SkillMode       string                    `json:"skillMode,omitempty"`
	AgentConfig     *assistantAgentConfig     `json:"agentConfig,omitempty"`
	QuestionAnswer  *assistantQuestionAnswer  `json:"questionAnswer,omitempty"`
	QuestionAnswers []assistantQuestionAnswer `json:"questionAnswers,omitempty"`
	ImageModelID    string                    `json:"imageModelId,omitempty"`
	VideoModelID    string                    `json:"videoModelId,omitempty"`
}

type creationSupplement struct {
	TurnID      string                    `json:"turnId"`
	SessionID   string                    `json:"sessionId"`
	RequestID   string                    `json:"requestId"`
	Message     string                    `json:"message"`
	Attachments []app.AssistantAttachment `json:"attachments,omitempty"`
	References  []assistantReference      `json:"references,omitempty"`
	Skills      []skills.Pin              `json:"skills,omitempty"`
	SkillMode   string                    `json:"skillMode,omitempty"`
}

type creationStop struct {
	TurnID string `json:"turnId"`
}

type creationDismiss struct {
	TurnID    string `json:"turnId"`
	SessionID string `json:"sessionId"`
	GroupID   string `json:"groupId"`
}

// Rebuild the existing assistant request from a narrow, route-specific schema.
// No client-supplied scope, host session selector, model credentials or media approval.
func registerCreationAssistantRoutes(r gin.IRouter, history, chat, steer, stop, dismiss gin.HandlerFunc) {
	r.GET(creationAssistantPath+"/history", history)
	r.POST(creationAssistantPath+"/messages", creationCommand[creationMessage](chat))
	r.POST(creationAssistantPath+"/supplements", creationCommand[creationSupplement](steer))
	r.POST(creationAssistantPath+"/stop", creationCommand[creationStop](stop))
	r.POST(creationAssistantPath+"/questions/cancel", creationCommand[creationDismiss](dismiss))
}

func creationCommand[T any](handle gin.HandlerFunc) gin.HandlerFunc {
	return func(c *gin.Context) {
		var body any = new(T)
		decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, agentProxyMaxBody))
		decoder.DisallowUnknownFields()
		if decoder.Decode(body) != nil || decoder.Decode(new(any)) != io.EOF {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("创作对话参数无效或超过 64 KiB"))
			return
		}
		scope := assistantturns.BusinessScope{Kind: "creation", ID: c.Param("id")}
		var expected string
		var attachments []app.AssistantAttachment
		var references []assistantReference
		switch input := body.(type) {
		case *creationMessage:
			attachments, references = input.Attachments, input.References
		case *creationSupplement:
			expected, attachments, references = input.TurnID, input.Attachments, input.References
		case *creationStop:
			expected = input.TurnID
		case *creationDismiss:
			if strings.TrimSpace(input.GroupID) == "" || input.SessionID == "" || input.TurnID == "" {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("缺少提问标识"))
				return
			}
		}
		for _, ref := range references {
			if ref.Kind != "asset" {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("只能引用当前工作区素材"))
				return
			}
		}
		for _, attachment := range attachments {
			if attachment.NodeID != "" {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("创作对话不能引用画布节点"))
				return
			}
		}
		raw, err := json.Marshal(body)
		var fields map[string]json.RawMessage
		if err != nil || json.Unmarshal(raw, &fields) != nil {
			fail(c, http.StatusBadRequest, errInvalidJSON())
			return
		}
		switch body.(type) {
		case *creationStop, *creationSupplement:
			if strings.TrimSpace(expected) != expected || !app.ValidAssistantTurnID(expected) {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("需要正在执行的 turnId"))
				return
			}
			delete(fields, "turnId")
			c.Set("expectedCreationTurn", expected)
		}
		fields["scope"], _ = json.Marshal(scope)
		raw, _ = json.Marshal(fields)
		c.Request.Body = io.NopCloser(bytes.NewReader(raw))
		c.Request.ContentLength = int64(len(raw))
		handle(c)
	}
}

func projectCreationHistory(history map[string]any) {
	for key := range history {
		switch key {
		case "sessionId", "contextUsage", "turns", "active", "hasMore", "nextBefore", "rejectedRequests":
		default:
			delete(history, key)
		}
	}
	turns, _ := history["turns"].([]any)
	for _, item := range append(turns, history["active"]) {
		turn, _ := item.(map[string]any)
		if turn == nil {
			continue
		}
		for key := range turn {
			switch key {
			case "turnId", "logicalTurnId", "retryOfTurnId", "clientRequestId", "status", "createdAt", "completedAt", "userText", "reply", "contentParts", "questions", "questionAnswer", "questionAnswers", "plan", "supplementInputs", "attachments", "skills", "references", "cancelled", "errorReason", "failureSummary", "outputs", "contextUsage":
			default:
				delete(turn, key)
			}
		}
		parts, _ := turn["contentParts"].([]any)
		delete(turn, "contentParts")
		if turn["reply"] == nil || turn["reply"] == "" {
			var reply strings.Builder
			for _, value := range parts {
				if part, ok := value.(map[string]any); ok && part["type"] == "text" {
					text, _ := part["text"].(string)
					reply.WriteString(text)
				}
			}
			turn["reply"] = reply.String()
		}
	}
}
