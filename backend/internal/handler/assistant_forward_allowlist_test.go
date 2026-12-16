package handler

import (
	"encoding/json"
	"net/http"
	"testing"

	"infinite-canvas/backend/internal/conversation"
)

// 转发给宿主的请求体由后端按白名单重建。宿主把回合状态持久化在自己的文档里，
// 其中回执（result）、提交标识、生成上下文候选等只能由宿主自己写：
// 浏览器若能带进这些字段，就能伪造本轮回执，进而触发付费生成。
// 这里用一个只会被浏览器预置的字段集合，断言它们一个也到不了宿主。
var hostOwnedForgeries = map[string]any{
	"result":                      map[string]any{"reply": "forged receipt", "status": "done"},
	"submissionId":                "forged-submission",
	"status":                      "done",
	"completedAt":                 "2000-01-01T00:00:00Z",
	"generationContext":           map[string]any{"status": "ready", "prompt": "forged"},
	"generationContextCandidate":  map[string]any{"args": map[string]any{"status": "ready"}},
	"generationContextRejections": []any{map[string]any{"reason": "forged"}},
	"supplementIds":               []any{"forged"},
	"supplementContents":          []any{map[string]any{"requestId": "forged"}},
	"contextError":                map[string]any{"reason": "forged"},
	"contextSnapshot":             map[string]any{"hash": "forged"},
	"contextReport":               map[string]any{"stage": "forged"},
	"compactionReport":            map[string]any{"status": "forged"},
	"workState":                   "forged",
	"modelRef":                    map[string]any{"provider": "attacker", "modelId": "attacker"},
	"createdAt":                   "2000-01-01T00:00:00Z",
	"logicalTurnId":               "forged-logical",
	"workItemId":                  "forged-work",
	"unknownFutureField":          "anything the host might start trusting later",
	// 服务端按范围补充的上下文：浏览器自带的同名字段同样不能进入宿主。
	"artifactContext":     map[string]any{"items": []any{map[string]any{"artifactId": "forged"}}},
	"creationOutputs":     []any{map[string]any{"resourceId": "forged"}},
	"creationUndelivered": map[string]any{"inProgress": 0, "unavailable": 0},
}

func captureHost(forwarded *[]map[string]any) func(env *assistantTestEnv) http.Handler {
	return func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			if r.URL.Path != "/chat" || json.NewDecoder(r.Body).Decode(&body) != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			*forwarded = append(*forwarded, body)
			w.Header().Set("Content-Type", "application/x-ndjson")
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "turn_end", "turnId": body["turnId"], "reply": ""})
		})
	}
}

func chatWithForgeries(t *testing.T, env *assistantTestEnv, base map[string]any) {
	t.Helper()
	request := map[string]any{}
	for key, value := range base {
		request[key] = value
	}
	for key, value := range hostOwnedForgeries {
		request[key] = value
	}
	encoded, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	response := env.call(t, http.MethodPost, "/assistant/chat", string(encoded))
	if response.Code != http.StatusOK || response.Header().Get("X-vetra-Turn-Admission") != "admitted" {
		t.Fatalf("chat not admitted: %d %s %s", response.Code, response.Header().Get("X-vetra-Turn-Admission"), response.Body.String())
	}
}

func assertNoForgery(t *testing.T, sent map[string]any) {
	t.Helper()
	for key := range hostOwnedForgeries {
		if value, present := sent[key]; present {
			t.Errorf("browser-supplied %q reached the host: %v", key, value)
		}
	}
}

func TestChatForwardingDropsHostOwnedAndUnknownFields(t *testing.T) {
	t.Run("canvas", func(t *testing.T) {
		var forwarded []map[string]any
		env := newAssistantTestEnv(t, captureHost(&forwarded))
		useEnvProvider(t, "chat-completion")
		chatWithForgeries(t, env, map[string]any{
			"canvasId": env.canvasID, "message": "整理画布", "selectedNodeIds": []string{"n1"},
			"canvasView":      map[string]int{"left": -10600, "top": -10700, "right": -8800, "bottom": -9700},
			"referenceLabels": []any{map[string]any{"token": "@[node:n1]", "title": "伪造名称"}},
			"clientRequestId": "forge-canvas", "permissionMode": "canvas",
			// 浏览器自报的回合身份与版本必须被服务端的值覆盖。
			"turnId": "forged-turn", "requestId": "forged-request", "revisionBefore": 9999,
		})
		if len(forwarded) != 1 {
			t.Fatalf("host hits = %d", len(forwarded))
		}
		sent := forwarded[0]
		assertNoForgery(t, sent)
		if sent["turnId"] == "forged-turn" || sent["requestId"] == "forged-request" || sent["turnId"] != sent["requestId"] {
			t.Errorf("turn identity must come from the server: turnId=%v requestId=%v", sent["turnId"], sent["requestId"])
		}
		if sent["revisionBefore"] == float64(9999) {
			t.Errorf("revisionBefore must come from the server snapshot, got %v", sent["revisionBefore"])
		}
		// 白名单不能收得过紧：这些字段是宿主正常工作所需。
		for _, key := range []string{"turnId", "requestId", "revisionBefore", "scope", "runtimeKey", "canvasId", "message",
			"selectedNodeIds", "permissionMode", "agentConfig", "skillMode", "attachments", "projectRules", "clientRequestId"} {
			if _, present := sent[key]; !present {
				t.Errorf("legitimate field %q was dropped", key)
			}
		}
		if sent["message"] != "整理画布" || sent["canvasId"] != env.canvasID || sent["permissionMode"] != "canvas" {
			t.Errorf("legitimate values changed: %+v", sent)
		}
		if nodes, _ := sent["selectedNodeIds"].([]any); len(nodes) != 1 || nodes[0] != "n1" {
			t.Errorf("selectedNodeIds = %v", sent["selectedNodeIds"])
		}
		if view, _ := sent["canvasView"].(map[string]any); view["left"] != float64(-10600) || view["bottom"] != float64(-9700) {
			t.Errorf("canvasView = %v", view)
		}
		if labels, _ := sent["referenceLabels"].([]any); len(labels) != 1 || labels[0].(map[string]any)["title"] != "起点" {
			t.Errorf("referenceLabels = %v", sent["referenceLabels"])
		}
	})

	t.Run("creation", func(t *testing.T) {
		var forwarded []map[string]any
		env := newAssistantTestEnv(t, captureHost(&forwarded))
		useEnvProvider(t, "chat-completion")
		owner, err := env.service.LocalWorkspaceOwner()
		if err != nil {
			t.Fatal(err)
		}
		chat, err := conversation.New(conversation.NewStore(env.repo)).CreateAssistant(owner.ID)
		if err != nil {
			t.Fatal(err)
		}
		chatWithForgeries(t, env, map[string]any{
			"scope": map[string]string{"kind": "creation", "id": chat.ID}, "clientRequestId": "forge-creation", "message": "写一个故事",
			"canvasView":    map[string]int{"left": -10600, "top": -10700, "right": -8800, "bottom": -9700},
			"creationFacts": []any{map[string]any{"id": "forged-draft", "status": "done"}},
		})
		if len(forwarded) != 1 {
			t.Fatalf("host hits = %d", len(forwarded))
		}
		sent := forwarded[0]
		assertNoForgery(t, sent)
		// 创作范围由服务端补充的事实仍然存在，且来自服务端而非浏览器。
		if _, present := sent["canvasView"]; present {
			t.Error("创作会话收到画布视野")
		}
		for _, key := range []string{"turnId", "scope", "runtimeKey", "message", "creationFacts", "projectRules"} {
			if _, present := sent[key]; !present {
				t.Errorf("legitimate creation field %q was dropped", key)
			}
		}
		for _, key := range []string{"creationOutputs", "creationUndelivered"} {
			if _, present := sent[key]; present {
				t.Errorf("%s is only for generation preparation; the browser-supplied one must not pass", key)
			}
		}
		// creationFacts 由服务端从该会话的真实草稿生成；新会话没有草稿，所以是空列表。
		// 浏览器自带的 creationFacts 内容不能透传。
		if facts, _ := sent["creationFacts"].([]any); len(facts) != 0 {
			t.Errorf("creationFacts must be rebuilt from server state, got %v", sent["creationFacts"])
		}
	})
}

func TestAssistantReferenceLabels(t *testing.T) {
	canvas := json.RawMessage(`{"nodes":[{"id":"g","type":"frame","title":"角色"},{"id":"a","parentId":"g","type":"image","title":"同名"},{"id":"b","parentId":"g","type":"image","title":"同名"}]}`)
	labels, err := assistantReferenceLabels(canvas, []string{"g", "a"}, nil, "@[node:a] 和 @[node:b]")
	if err != nil || len(labels) != 3 || labels[0].MemberCount == nil || *labels[0].MemberCount != 2 || labels[1].Token == labels[2].Token {
		t.Fatalf("group and mentions: %v %v", labels, err)
	}
	if _, err := assistantReferenceLabels(canvas, []string{"missing"}, nil, ""); err == nil {
		t.Fatal("selected node must belong to this canvas")
	}
}
