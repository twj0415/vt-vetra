package handler

import (
	"encoding/json"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/conversation"
	"net/http"
	"strings"
	"testing"
)

func TestCreationAssistantHistoryAfterCompletion(t *testing.T) {
	history := map[string]any{"active": nil, "turns": []any{map[string]any{
		"contentParts": []any{map[string]any{"type": "thinking", "text": "private"}, map[string]any{"type": "text", "text": "reply"}},
	}}, "loadedSkills": "private"}
	projectCreationHistory(history)
	data, err := json.Marshal(history)
	if err != nil || strings.Contains(string(data), "private") || !strings.Contains(string(data), `"reply":"reply"`) {
		t.Fatalf("unexpected public history: %s (%v)", data, err)
	}
}

func TestCreationAssistantHTTPUsesVerifiedScopeAndRequestIdentity(t *testing.T) {
	var forwarded []map[string]any
	env := newAssistantTestEnv(t, func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/history" {
				turn := map[string]any{"turnId": forwarded[0]["turnId"], "clientRequestId": "untrusted-host-identity"}
				_ = json.NewEncoder(w).Encode(map[string]any{"sessionId": "session", "turns": []any{turn, map[string]any{"turnId": "missing", "clientRequestId": "untrusted-host-identity"}}, "active": turn})
				return
			}
			if r.URL.Path == "/health" {
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "busy": false, "instance": assistantInstanceProof()})
				return
			}
			if r.URL.Path != "/chat" {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			forwarded = append(forwarded, body)
			w.Header().Set("Content-Type", "application/x-ndjson")
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "session", "sessionId": "session", "turnId": body["turnId"]})
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "turn_end", "turnId": body["turnId"], "reply": "已收到", "completedAt": "2026-10-20T05:54:11Z"})
		})
	})
	useEnvProvider(t, "chat-completion")
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	chat, err := conversation.New(conversation.NewStore(env.repo)).CreateAssistant(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(map[string]any{"scope": map[string]string{"kind": "creation", "id": chat.ID}, "clientRequestId": "request-1", "message": "一个30岁女性"})
	if err != nil {
		t.Fatal(err)
	}
	body := string(encoded)
	first := env.call(t, http.MethodPost, "/assistant/chat", body)
	if first.Code != http.StatusOK {
		t.Fatalf("first: %d %s", first.Code, first.Body.String())
	}
	if !strings.Contains(first.Body.String(), `"completedAt":"2026-10-20T05:54:11Z"`) {
		t.Fatal("completion timestamp was not preserved by the assistant proxy")
	}
	if len(forwarded) != 1 || forwarded[0]["canvasId"] != "" || !strings.HasPrefix(forwarded[0]["runtimeKey"].(string), "creation:") {
		t.Fatalf("scope envelope: %+v", forwarded)
	}
	if first.Header().Get("X-vetra-Turn-Admission") != "admitted" || first.Header().Get("X-vetra-Turn-Id") != forwarded[0]["turnId"] {
		t.Fatal("admission header must identify the persisted business turn")
	}
	history := decodeEnvelope(t, env.call(t, http.MethodGet, "/assistant/history?scopeKind=creation&scopeId="+chat.ID, ""))
	turns := history["turns"].([]any)
	if turns[0].(map[string]any)["clientRequestId"] != "request-1" || history["active"].(map[string]any)["clientRequestId"] != "request-1" {
		t.Fatal("history must recover the original input identity from the owned business receipt")
	}
	if _, exists := turns[1].(map[string]any)["clientRequestId"]; exists {
		t.Fatal("history trusted a host identity without an owned business receipt")
	}
	repeated := env.call(t, http.MethodPost, "/assistant/chat", body)
	if repeated.Code != http.StatusOK {
		t.Fatalf("repeat: %d %s", repeated.Code, repeated.Body.String())
	}
	if len(forwarded) != 2 || forwarded[0]["turnId"] != forwarded[1]["turnId"] {
		t.Fatal("repeat changed durable request identity")
	}
	changed := env.call(t, http.MethodPost, "/assistant/chat", strings.Replace(body, "一个30岁女性", "不同要求", 1))
	if changed.Code != http.StatusConflict || len(forwarded) != 2 || decodeFailureEnvelope(t, changed).Reason != "turn_id_conflict" || changed.Header().Get("X-vetra-Turn-Admission") != "rejected" {
		t.Fatalf("changed payload must reject without hiding its reason: %d %s", changed.Code, changed.Body.String())
	}
	var conflict struct {
		Details struct {
			Turn struct {
				ID    string `json:"turnId"`
				State string `json:"state"`
			} `json:"conflictingTurn"`
		} `json:"details"`
	}
	if err := json.Unmarshal(changed.Body.Bytes(), &conflict); err != nil || conflict.Details.Turn.ID != forwarded[0]["turnId"] || conflict.Details.Turn.State != "settled" {
		t.Fatalf("conflict must identify the owned original receipt: %s", changed.Body.String())
	}
	openBody := strings.Replace(body, "request-1", "request-open", 1)
	scope := assistantturns.BusinessScope{Kind: "creation", ID: chat.ID}
	openID, openHash, err := assistantRequestIdentity(owner.ID, scope, "request-open", []byte(openBody))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.service.BeginAssistantTurn(owner.ID, "", openID, app.AssistantTurnInput{BusinessScope: scope, ClientRequestID: "request-open", RequestHash: openHash}); err != nil {
		t.Fatal(err)
	}
	openConflict := env.call(t, http.MethodPost, "/assistant/chat", strings.Replace(openBody, "一个30岁女性", "另一条要求", 1))
	if err := json.Unmarshal(openConflict.Body.Bytes(), &conflict); err != nil || openConflict.Code != http.StatusConflict || conflict.Details.Turn.ID != openID || conflict.Details.Turn.State != "open" || len(forwarded) != 2 {
		t.Fatalf("open original must remain open without forwarding: %d %s", openConflict.Code, openConflict.Body.String())
	}
	foreign := env.call(t, http.MethodPost, "/assistant/chat", strings.Replace(body, chat.ID, "foreign", 1))
	if foreign.Code < 400 || len(forwarded) != 2 {
		t.Fatal("unowned scope reached host")
	}
}
