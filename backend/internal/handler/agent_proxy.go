package handler

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistant"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/contextcontract"
	"infinite-canvas/backend/internal/skills"
	httptransport "infinite-canvas/backend/internal/transport/http"
)

// Client input and the enriched internal host envelope have separate bounds.
const agentProxyMaxBody = 64 << 10
const agentHostMaxBody = 256 << 10

// hostStartGrace 是宿主从拉起到健康的宽限期：这段时间里状态是「正在启动」而不是「不可达」。
const hostStartGrace = 20 * time.Second

// agentHostStreamIdle 是宿主对话流两行之间允许的最长静默。宿主单次媒体操作与模型流空闲上限都约 95 秒，
// 这里留足余量：只截断真正卡住的流，不再按总时长截断仍在推进的长轮次。
// 是 var 只为让测试能缩短它；生产代码不修改。
var agentHostStreamIdle = 5 * time.Minute

// hostStartFailureReason 区分「宿主起来了但模型不可用」和真正的启动失败：
// 前者带宿主给出的机器可读原因（界面引导去配置），后者才是 host_start_failed。
func hostStartFailureReason(err error) string {
	if reason := assistantruntime.ProviderUnavailableReason(err); reason != "" {
		return reason
	}
	return "host_start_failed"
}

// writeHostTransportFailure 区分宿主「连不上」与「在运行但没在时限内回应」：后者结果尚未确认，
// 不能告诉用户宿主没有运行（例如停止要等进行中的工具结束，可能超过请求时限）。
func writeHostTransportFailure(c *gin.Context, err error) {
	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
		c.JSON(http.StatusGatewayTimeout, gin.H{"code": http.StatusGatewayTimeout, "reason": "host_timeout",
			"msg": "内置创作助手宿主没有在时限内回应，结果尚未确认"})
		return
	}
	c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
		"msg": "内置创作助手宿主未运行"})
}

// agentHostClient 不跟随重定向：避免宿主凭据被转发到其他地址。
func agentHostClient(timeout time.Duration) *http.Client {
	return &http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
}

// newTurnID 是一轮对话的稳定标识：按轮撤销与历史都用它对齐。
func newTurnID() string {
	buf := make([]byte, 12)
	// Go 1.24+ 的 rand.Read 不返回错误：系统随机源不可用时进程直接终止，不会产出弱 ID。
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

// RegisterAgentProxyRoutes 让浏览器通过同源后端使用内置创作助手：
// 页面只发业务消息，宿主凭据由后端注入；宿主不可用时返回明确状态而不是空回复。
func RegisterAgentProxyRoutes(r gin.IRouter, svc *app.Service, clients *agentops.ClientRegistry, ui *uiSessionStore, host *assistantruntime.Host) {
	client := agentHostClient(10 * time.Minute)
	// 对话流的时长由 agentHostStreamIdle 按静默时间约束，客户端本身不设总超时。
	streamClient := agentHostClient(0)
	registerAssistantRuntimeRoutes(r, svc)

	guard := func(c *gin.Context, requireWrite bool) bool {
		// 与 /agent-ops 完全相同的来源校验：Host/RemoteAddr/Origin 都必须是本机且同源。
		if !isLoopbackRequest(c.Request) {
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "forbidden", "msg": "内置助手入口只接受本机同源请求"})
			return false
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return false
		}
		c.Set("agentUserId", user.ID)
		// 身份层：必须是内置 UI 会话或已登记客户端；CSRF 层只是附加约束。
		readOnly, identity, authed, reason := resolveAgentCapability(c, svc, clients, ui, user.ID)
		if !authed {
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "unauthenticated", "msg": reason})
			return false
		}
		c.Set("agentIdentity", identity)
		if requireWrite && readOnly {
			// 已登记的只读客户端（或声明只读的调用）不能借代理拿到宿主写权限。
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "read_only_client", "msg": "只读客户端不能通过内置助手发起写操作"})
			return false
		}
		return true
	}

	// hostOpsURL 用请求自身的 Host 推导操作层基址：桌面形态监听随机端口，猜端口会指向别处。
	hostOpsURL := func(c *gin.Context) string { return "http://" + c.Request.Host + "/api" }
	launchToken := func(c *gin.Context) string { return strings.TrimSpace(c.GetHeader(httptransport.LaunchTokenHeader)) }

	unavailable := func(c *gin.Context, reason string) {
		ok(c, gin.H{"available": false, "reason": reason})
	}

	status := func(c *gin.Context) {
		if host == nil {
			unavailable(c, "host_unreachable")
			return
		}
		provider, reason := host.ResolveProvider()
		if reason != "" {
			unavailable(c, reason)
			return
		}
		modelInfo := gin.H{"id": provider.Model, "channelId": provider.ChannelID, "channelName": provider.ChannelName}
		health := host.Probe(c.Request.Context())
		state := host.State()
		if health.OK {
			if state.Fingerprint != "" && state.Fingerprint != provider.Fingerprint() {
				if health.Busy {
					ok(c, gin.H{"available": false, "reason": "host_busy", "model": gin.H{"id": health.Model}})
					return
				}
				if err := host.Restart(provider, hostOpsURL(c), launchToken(c)); err != nil {
					ok(c, gin.H{"available": false, "reason": hostStartFailureReason(err), "model": modelInfo})
					return
				}
				ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
				return
			}
			ok(c, gin.H{"available": true, "model": modelInfo})
			return
		}
		if state.Running {
			// 探测超时或失败不是空闲证据，不能授权杀掉仍在跑的子进程。
			// 用户显式 POST /assistant/host/restart 才是重试。
			if time.Since(state.LaunchedAt) < hostStartGrace {
				ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
				return
			}
			ok(c, gin.H{"available": false, "reason": "host_unreachable", "model": modelInfo})
			return
		}
		launched, err := host.Ensure(provider, hostOpsURL(c), launchToken(c), true)
		if err != nil {
			ok(c, gin.H{"available": false, "reason": hostStartFailureReason(err), "model": modelInfo})
			return
		}
		// Ensure 会等子进程就绪，或发现别的请求已经拉起了它。按调用后的最新状态回答：
		// 调用前读到的 state 在这里一定是未运行，沿用它会让并发请求误报不可达。
		if host.Probe(c.Request.Context()).OK {
			ok(c, gin.H{"available": true, "model": modelInfo})
			return
		}
		if current := host.State(); launched || (current.Running && time.Since(current.LaunchedAt) < hostStartGrace) {
			ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
			return
		}
		ok(c, gin.H{"available": false, "reason": "host_unreachable", "model": modelInfo})
	}
	guardedStatus := func(c *gin.Context) {
		// 状态查询不含任何凭据，只做本机同源校验：面板需要它在未签发会话时也能显示"未就绪"。
		if !isLoopbackRequest(c.Request) {
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "forbidden"})
			return
		}
		status(c)
	}
	r.GET("/assistant/status", guardedStatus)
	r.GET("/assistant/health", guardedStatus)

	r.POST("/assistant/host/restart", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		if missingAssistantHost(c, host) {
			return
		}
		provider, reason := host.ResolveProvider()
		if reason != "" {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": reason,
				"msg": "助手模型或凭据还没准备好"})
			return
		}
		if err := host.Restart(provider, hostOpsURL(c), launchToken(c)); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": hostStartFailureReason(err), "msg": err.Error()})
			return
		}
		ok(c, gin.H{"restarted": true})
	})

	// hostJSON 把一次 JSON 请求转给宿主并原样回传业务结果；宿主凭据只在这里注入。
	hostJSON := func(c *gin.Context, method, path string, body []byte) {
		if host == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		var reader io.Reader
		if body != nil {
			reader = strings.NewReader(string(body))
		}
		upstream, err := host.NewChildRequest(c.Request.Context(), method, path, reader)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		upstream.Header.Set("Content-Type", "application/json")
		resp, err := agentHostClient(30 * time.Second).Do(upstream)
		if err != nil {
			writeHostTransportFailure(c, err)
			return
		}
		defer resp.Body.Close()
		payload, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		var decoded any
		if err := json.Unmarshal(payload, &decoded); err != nil {
			fail(c, http.StatusBadGateway, app.BadAuthRequest("宿主返回的不是合法 JSON"))
			return
		}
		if resp.StatusCode/100 != 2 {
			reason := "host_unreachable"
			if body, isObject := decoded.(map[string]any); isObject {
				if value, found := body["reason"].(string); found && value != "" {
					reason = value
				}
			}
			message := "内置创作助手宿主拒绝了该请求"
			if reason == "turn_unconfirmed" {
				message = "宿主尚未确认该消息，请先核对历史。若上次明确被拒绝，请用新编号发送"
			} else if reason == "session_not_running" {
				message = "原轮次已结束，请重新读取对话"
			}
			writeFailure(c, resp.StatusCode, resp.StatusCode, app.ErrorReason(reason), message)
			return
		}
		if strings.HasPrefix(path, "/creation-receipt?") {
			ok(c, gin.H{"conversationId": c.Param("id"), "turnId": c.Writer.Header().Get("X-vetra-Turn-Id"), "clientRequestId": c.GetString("replayRequestId"), "replayed": true})
			return
		}
		if strings.HasPrefix(path, "/history?") {
			if history, ok := decoded.(map[string]any); ok {
				canvasID, scope := assistantHistoryScope(c)
				// Rejection receipts are separate from the transcript. Resolve input
				// identities only from records owned by this exact business scope.
				rejected, _ := history["rejectedRequests"].([]any)
				verified := make([]any, 0, len(rejected))
				for _, value := range rejected {
					receipt, valid := value.(map[string]any)
					if !valid {
						continue
					}
					turnID, _ := receipt["turnId"].(string)
					state, err := svc.ReadAssistantTurnHistoryState(c.GetString("agentUserId"), canvasID, turnID)
					if err != nil {
						failService(c, err)
						return
					}
					if state == nil || state.ClientRequestID == "" {
						continue
					}
					runtime, err := svc.AssistantTurnRuntimeState(c.GetString("agentUserId"), turnID)
					if err != nil {
						failService(c, err)
						return
					}
					if runtime.Scope.Kind != scope.Kind || runtime.Scope.ID != scope.ID {
						continue
					}
					verified = append(verified, gin.H{"turnId": turnID, "clientRequestId": state.ClientRequestID, "errorReason": receipt["errorReason"], "completedAt": receipt["completedAt"]})
				}
				history["rejectedRequests"] = verified
				installed := installedSkillLabels(svc, c.GetString("agentUserId"))
				turns, _ := history["turns"].([]any)
				active, hasActive := history["active"].(map[string]any)
				// One batch read for the whole page instead of several queries per turn.
				turnIDs := make([]string, 0, len(turns)+1)
				for _, value := range turns {
					if turn, ok := value.(map[string]any); ok {
						turnID, _ := turn["turnId"].(string)
						turnIDs = append(turnIDs, turnID)
					}
				}
				if hasActive {
					turnID, _ := active["turnId"].(string)
					turnIDs = append(turnIDs, turnID)
				}
				views, err := svc.AssistantTurnHistoryViews(c.GetString("agentUserId"), canvasID, turnIDs)
				if err != nil {
					failService(c, err)
					return
				}
				for _, value := range turns {
					if turn, ok := value.(map[string]any); ok {
						delete(turn, "clientRequestId")
						turnID, _ := turn["turnId"].(string)
						attachAssistantFailureSummary(turn, svc, c.GetString("agentUserId"), turnID)
						view := views[turnID]
						outputs := view.Outputs
						if outputs == nil {
							outputs = []app.AssistantOutput{}
						}
						turn["outputs"] = outputs
						var pins []skills.Pin
						if state := view.State; state != nil {
							turn["undone"] = state.Undone
							turn["change"] = state.Change
							turn["permissionMode"] = state.PermissionMode
							turn["clientRequestId"] = state.ClientRequestID
							pins = state.SkillPins
						}
						labelAssistantSkills(turn, pins, installed)
					}
				}
				if hasActive {
					delete(active, "clientRequestId")
					turnID, _ := active["turnId"].(string)
					var pins []skills.Pin
					if state := views[turnID].State; state != nil {
						active["clientRequestId"] = state.ClientRequestID
						pins = state.SkillPins
					}
					labelAssistantSkills(active, pins, installed)
				}
			}
		}
		if c.Param("id") != "" && strings.HasPrefix(path, "/history?") {
			if history, valid := decoded.(map[string]any); valid {
				projectCreationHistory(history)
			}
		}
		ok(c, decoded)
	}

	// requireOwnedCanvas 先验证 scope：只能操作当前用户确实拥有的画布，再转发给宿主。
	requireOwnedCanvas := func(c *gin.Context, canvasID string) (json.RawMessage, bool) {
		if strings.TrimSpace(canvasID) == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("canvasId 必填"))
			return nil, false
		}
		raw, err := svc.UserCanvasProject(c.GetString("agentUserId"), canvasID)
		if err != nil {
			fail(c, http.StatusNotFound, app.BadAuthRequest("画布不存在或不属于当前工作区"))
			return nil, false
		}
		return raw, true
	}
	requireOwnedScope := func(c *gin.Context, canvasID string, scope assistantturns.BusinessScope) (assistantturns.BusinessScope, json.RawMessage, string, bool) {
		scope, err := assistantBusinessScope(canvasID, scope)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return scope, nil, "", false
		}
		raw, key, err := svc.ResolveAssistantScope(c.GetString("agentUserId"), scope)
		if err != nil {
			fail(c, http.StatusNotFound, err)
			return scope, nil, "", false
		}
		return scope, raw, key, true
	}

	r.GET("/assistant/sessions", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		scope, _, key, allowed := requireOwnedScope(c, c.Query("canvasId"), assistantturns.BusinessScope{Kind: c.Query("scopeKind"), ID: c.Query("scopeId")})
		if !allowed {
			return
		}
		hostJSON(c, http.MethodGet, "/sessions?runtimeKey="+url.QueryEscape(key)+"&profile="+scope.Kind, nil)
	})

	r.POST("/assistant/sessions", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID string                       `json:"canvasId"`
			Scope    assistantturns.BusinessScope `json:"scope"`
		}{})
		if !valid {
			return
		}
		scope, _, key, allowed := requireOwnedScope(c, payload.CanvasID, payload.Scope)
		if !allowed {
			return
		}
		body, _ := json.Marshal(map[string]any{"runtimeKey": key, "profile": scope.Kind})
		hostJSON(c, http.MethodPost, "/sessions", body)
	})

	r.POST("/assistant/sessions/activate", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		body, payload, valid := readAssistantBody(c, struct {
			CanvasID  string `json:"canvasId"`
			SessionID string `json:"sessionId"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		hostJSON(c, http.MethodPost, "/sessions/activate", body)
	})

	history := func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		canvasID, requested := assistantHistoryScope(c)
		scope, _, key, allowed := requireOwnedScope(c, canvasID, requested)
		if !allowed {
			return
		}
		query := "/history?runtimeKey=" + url.QueryEscape(key) + "&profile=" + scope.Kind
		if scope.Kind == "creation" {
			query += "&limit=40&beforeTurnId=" + url.QueryEscape(c.Query("beforeTurnId"))
		}
		if sessionID := strings.TrimSpace(c.Query("sessionId")); c.Param("id") == "" && sessionID != "" {
			query += "&sessionId=" + url.QueryEscape(sessionID)
		}
		hostJSON(c, http.MethodGet, query, nil)
	}
	r.GET("/assistant/history", history)

	r.GET("/assistant/turns/:conversationId/:turnId/thinking", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		conversationID := c.Param("conversationId")
		turnID := c.Param("turnId")
		if conversationID == "" || turnID == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("会话或轮次标识无效"))
			return
		}
		// 验证用户对该会话的访问权限
		// conversationId 格式通常是 canvasId@sessionId 或 creation:conversationId@sessionId
		parts := strings.Split(conversationID, "@")
		if len(parts) != 2 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("会话标识格式无效"))
			return
		}
		scopeKey := parts[0]
		var scope assistantturns.BusinessScope
		if strings.HasPrefix(scopeKey, "creation:") {
			scope = assistantturns.BusinessScope{Kind: "creation", ID: strings.TrimPrefix(scopeKey, "creation:")}
		} else {
			scope = assistantturns.BusinessScope{Kind: "canvas", ID: scopeKey}
		}
		scope, _, runtimeKey, allowed := requireOwnedScope(c, "", scope)
		if !allowed {
			return
		}
		sessionID := parts[1]
		owned, ownerErr := svc.OwnsAssistantDurableTurn(c.GetString("agentUserId"), turnID, scope.Kind, scope.ID, sessionID)
		if ownerErr != nil {
			failService(c, ownerErr)
			return
		}
		if !owned {
			fail(c, http.StatusForbidden, app.Forbidden("思考记录不属于当前对话"))
			return
		}
		hostConversationID := runtimeKey + "@" + sessionID
		query := "/turns/" + url.PathEscape(hostConversationID) + "/" + url.PathEscape(turnID) + "/thinking"
		hostJSON(c, http.MethodGet, query, nil)
	})

	r.POST("/assistant/turns/:turnId/undo", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID string `json:"canvasId"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		revision, err := svc.UndoAssistantTurn(c.GetString("agentUserId"), payload.CanvasID, c.Param("turnId"))
		if err != nil {
			var turnErr *app.AssistantTurnError
			if errors.As(err, &turnErr) {
				status := http.StatusConflict
				if turnErr.Reason == app.AssistantTurnReasonNotFound {
					status = http.StatusNotFound
				}
				c.JSON(status, gin.H{"code": status, "reason": turnErr.Reason, "msg": turnErr.Error()})
				return
			}
			failService(c, err)
			return
		}
		ok(c, gin.H{"revision": revision})
	})

	// 生成建议在画布既有生成链路执行；开始前先由这里确认所属的一轮还有效，
	// 已撤销的一轮不能再开始付费生成。
	r.POST("/assistant/turns/:turnId/proposals/:proposalId/run", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID string `json:"canvasId"`
		}{})
		if !valid {
			return
		}
		if !assistantProposalIDPattern.MatchString(c.Param("proposalId")) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("生成建议标识无效"))
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		if err := svc.CheckAssistantProposalRunnable(c.GetString("agentUserId"), payload.CanvasID, c.Param("turnId")); err != nil {
			var turnErr *app.AssistantTurnError
			if errors.As(err, &turnErr) {
				status := http.StatusConflict
				if turnErr.Reason == app.AssistantTurnReasonNotFound {
					status = http.StatusNotFound
				}
				c.JSON(status, gin.H{"code": status, "reason": turnErr.Reason, "msg": turnErr.Error()})
				return
			}
			failService(c, err)
			return
		}
		ok(c, gin.H{"runnable": true})
	})

	chat := func(c *gin.Context) {
		// Only failures before BeginAssistantTurn prove no business turn was admitted.
		c.Header("X-vetra-Turn-Admission", "rejected")
		if !guard(c, true) {
			return
		}
		if host == nil || host.Endpoint() == "" {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		body, err := io.ReadAll(io.LimitReader(c.Request.Body, agentProxyMaxBody+1))
		if err != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("请求体读取失败"))
			return
		}
		if int64(len(body)) > agentProxyMaxBody {
			fail(c, http.StatusRequestEntityTooLarge, app.BadAuthRequest("请求体超过限制"))
			return
		}
		var payload struct {
			Scope                 assistantturns.BusinessScope `json:"scope"`
			ClientRequestID       string                       `json:"clientRequestId"`
			RetryOfTurnID         string                       `json:"retryOfTurnId,omitempty"`
			AgentConfig           *assistantAgentConfig        `json:"agentConfig,omitempty"`
			SkillMode             string                       `json:"skillMode,omitempty"`
			GenerationPreparation string                       `json:"generationPreparation,omitempty"`
			GenerationPreferences *contextcontract.Preferences `json:"generationPreferences,omitempty"`
			GenerationTemplate    *contextcontract.Template    `json:"generationTemplate,omitempty"`
			// The question an earlier preparation asked and the user's answer. It
			// resolves references only; the prompt stays the original request.
			GenerationClarification *struct {
				Question   string `json:"question"`
				Answer     string `json:"answer"`
				FromTurnID string `json:"fromTurnId,omitempty"`
			} `json:"generationClarification,omitempty"`
			// The user chose to generate after an earlier preparation answered the
			// same message in text; the host may no longer return not_generation.
			GenerationConfirmation *struct {
				FromTurnID string `json:"fromTurnId"`
			} `json:"generationConfirmation,omitempty"`
			QuestionAnswer  *assistantQuestionAnswer  `json:"questionAnswer,omitempty"`
			QuestionAnswers []assistantQuestionAnswer `json:"questionAnswers,omitempty"`
			PermissionMode  string                    `json:"permissionMode"`
			CanvasID        string                    `json:"canvasId"`
			Message         string                    `json:"message"`
			SelectedNodeIDs []string                  `json:"selectedNodeIds"`
			CanvasView      *canvas.CanvasView        `json:"canvasView"`
			SessionID       string                    `json:"sessionId"`
			References      []assistantReference      `json:"references"`
			Attachments     []app.AssistantAttachment `json:"attachments"`
			Skills          []skills.Pin              `json:"skills"`
			ImageModelID    string                    `json:"imageModelId,omitempty"`
			VideoModelID    string                    `json:"videoModelId,omitempty"`
		}
		if err := json.Unmarshal(body, &payload); err != nil || (strings.TrimSpace(payload.Message) == "" && len(payload.Attachments) == 0) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("业务范围与 message 必填"))
			return
		}
		agentConfig, configValid := normalizeAssistantAgentConfig(payload.AgentConfig)
		if !configValid || !validAssistantSkillMode(payload.SkillMode, len(payload.Skills)) {
			writeFailure(c, http.StatusBadRequest, http.StatusBadRequest, "invalid_agent_config", "Agent 配置或本轮技能选择无效，请检查后重试")
			return
		}
		if payload.SkillMode == "" {
			payload.SkillMode = "default"
		}
		scope, canvasRaw, runtimeKey, allowed := requireOwnedScope(c, payload.CanvasID, payload.Scope)
		if !allowed {
			return
		}
		if scope.Kind == "canvas" {
			payload.CanvasID = scope.ID
		}
		if payload.RetryOfTurnID != "" {
			original, err := svc.AssistantTurnRuntimeState(c.GetString("agentUserId"), payload.RetryOfTurnID)
			if err != nil || original == nil || original.Scope != scope || original.Open {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("重试来源消息无效或尚未完成"))
				return
			}
			frozen, err := svc.AssistantGenerationContext(c.GetString("agentUserId"), payload.RetryOfTurnID)
			if err != nil {
				failService(c, err)
				return
			}
			if frozen != nil {
				if c.Param("id") != "" {
					fail(c, http.StatusBadRequest, app.BadAuthRequest("文本对话只能重试文本轮次"))
					return
				}
				payload.GenerationPreparation = frozen.Input.Kind
				payload.GenerationPreferences = &frozen.Input.Preferences
				payload.GenerationTemplate = frozen.Input.Template
				payload.Message = frozen.Input.RawPrompt
			} else if payload.GenerationPreparation != "" || payload.GenerationPreferences != nil {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("重试来源没有生成上下文"))
				return
			}
		}
		if !validAssistantQuestionAnswers(payload.Message, payload.QuestionAnswer, payload.QuestionAnswers) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("澄清回答信息无效"))
			return
		}
		if scope.Kind == "creation" && (payload.ClientRequestID == "" || len(payload.SelectedNodeIDs) > 0) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("创作对话需要请求标识且不能选择画布节点"))
			return
		}
		if payload.GenerationPreparation != "" {
			if scope.Kind != "creation" || (payload.GenerationPreparation != "image" && payload.GenerationPreparation != "video") || payload.QuestionAnswer != nil || len(payload.QuestionAnswers) > 0 || payload.GenerationPreferences == nil {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("生成上下文准备信息无效"))
				return
			}
			if clarification := payload.GenerationClarification; clarification != nil {
				if strings.TrimSpace(clarification.Question) == "" || strings.TrimSpace(clarification.Answer) == "" || utf8.RuneCountInString(clarification.Question) > 2000 || utf8.RuneCountInString(clarification.Answer) > 2000 {
					fail(c, http.StatusBadRequest, app.BadAuthRequest("澄清回答信息无效"))
					return
				}
			}
			if confirmation := payload.GenerationConfirmation; confirmation != nil && (strings.TrimSpace(confirmation.FromTurnID) == "" || len(confirmation.FromTurnID) > 128) {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("生成确认信息无效"))
				return
			}
			payload.PermissionMode = assistant.PermissionReadOnly
		} else if payload.GenerationConfirmation != nil {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("生成确认信息无效"))
			return
		}
		if preferences := payload.GenerationPreferences; preferences != nil {
			if payload.GenerationPreparation == "" || preferences.RequestID == "" || len(preferences.RequestID) > 80 || len(preferences.Model) > 256 || preferences.Model == "" || preferences.Count < 1 || preferences.Count > 15 || (payload.RetryOfTurnID == "" && payload.ClientRequestID != "context:"+preferences.RequestID) {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("原生成参数无效"))
				return
			}
			for key, value := range preferences.Options {
				limit := 256
				if key == "generationParameters" || key == "videoIntent" {
					limit = 8192
				}
				if !contextcontract.IsAllowedOption(key) || len(value) > limit {
					fail(c, http.StatusBadRequest, app.BadAuthRequest("原生成参数无效"))
					return
				}
			}
		}
		if !assistantturns.ValidMode(payload.PermissionMode) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("助手权限无效"))
			return
		}
		canonicalAttachments, attachmentErr := svc.CanonicalGenerationAttachments(c.GetString("agentUserId"), payload.CanvasID, payload.Attachments, payload.GenerationPreparation)
		if attachmentErr != nil {
			failService(c, attachmentErr)
			return
		}
		payload.Attachments = canonicalAttachments
		for _, attachment := range payload.Attachments {
			if attachment.AssetID != "" {
				payload.References = append(payload.References, assistantReference{Kind: "asset", ID: attachment.AssetID})
			}
		}
		// 额外素材/画布引用必须由界面明确请求：这里校验归属，校验不过就整轮拒绝，
		// 不把「模型说可以读」当成授权。
		references, refErr := normalizeGenerationReferences(svc, c.GetString("agentUserId"), payload.References, contextcontract.ReferenceLimit(payload.GenerationPreparation))
		if refErr != nil {
			writeFailure(c, http.StatusBadRequest, http.StatusBadRequest, "assistant_reference_invalid", "引用素材无法使用，请重新选择素材")
			return
		}
		var labels []assistantReferenceLabel
		if scope.Kind == "canvas" {
			// 校验选中对象归属时，一并记录消息显示名。
			var labelErr error
			labels, labelErr = assistantReferenceLabels(canvasRaw, payload.SelectedNodeIDs, references, payload.Message)
			if labelErr != nil {
				failService(c, labelErr)
				return
			}
		}
		// 轮前快照在转发之前就落盘：宿主没有画布持久化通道，这个前提只能由后端建立，
		// 否则撤销会拿不到「这轮开始之前」的文档。范围也只在这里验证并持久化：
		// 之后的操作入口按这条记录读授权，宿主与模型都无法自报。
		turnID, requestHash, identityErr := assistantRequestIdentity(c.GetString("agentUserId"), scope, payload.ClientRequestID, body)
		if identityErr != nil {
			fail(c, http.StatusBadRequest, identityErr)
			return
		}
		pins, pinErr := svc.ValidateAgentSkills(c.GetString("agentUserId"), payload.Skills)
		if pinErr != nil {
			failService(c, pinErr)
			return
		}
		input := assistantTurnInput(payload.SelectedNodeIDs, references)
		input.PermissionMode = assistantturns.Mode(payload.PermissionMode)
		input.BusinessScope = scope
		input.ClientRequestID = payload.ClientRequestID
		input.RequestHash = requestHash
		input.SkillPins = pins
		if payload.GenerationTemplate != nil {
			template := payload.GenerationTemplate
			if payload.GenerationPreparation == "" || template.Type != "canvas_"+payload.GenerationPreparation || template.Model == "" || template.Input == nil {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("生成请求模板无效"))
				return
			}
			contextcontract.ScrubTemplate(template)
		}
		if payload.GenerationPreparation != "" {
			media := make([]contextcontract.MediaRef, 0, len(payload.Attachments))
			for _, attachment := range payload.Attachments {
				media = append(media, contextcontract.MediaRef{ResourceID: attachment.ResourceID, AssetID: attachment.AssetID, Name: attachment.Name})
			}
			frozen, marshalErr := json.Marshal(contextcontract.Envelope{Input: contextcontract.Input{Kind: payload.GenerationPreparation, RawPrompt: contextcontract.UserPrompt(payload.Message), Preferences: *payload.GenerationPreferences, Template: payload.GenerationTemplate, Media: media}})
			if marshalErr != nil {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("生成上下文无法保存"))
				return
			}
			input.ContextJSON = string(frozen)
		}
		c.Header("X-vetra-Turn-Admission", "unknown")
		receipt, snapshotErr := svc.AdmitAssistantTurn(c.GetString("agentUserId"), payload.CanvasID, turnID, input)
		if snapshotErr != nil {
			// This payload has not reached the host. An identity conflict may
			// still refer to an earlier admitted request.
			c.Header("X-vetra-Turn-Admission", "rejected")
			var turnErr *assistantturns.Error
			if scope.Kind == "creation" && errors.As(snapshotErr, &turnErr) && turnErr.Reason == assistantturns.ReasonIDCollision {
				// Only the owned original receipt may release a stale input identity.
				state, stateErr := svc.AssistantTurnRuntimeState(c.GetString("agentUserId"), turnID)
				if stateErr == nil && state != nil && state.Scope == scope {
					requestState := "settled"
					if state.Open {
						requestState = "open"
					}
					logHandlerError(c, http.StatusConflict, snapshotErr)
					writeFailure(c, http.StatusConflict, http.StatusConflict, app.ErrorReason(turnErr.Reason), "这条请求已使用不同内容提交，请先核对原回复", map[string]any{"conflictingTurn": map[string]any{"turnId": turnID, "state": requestState}})
					return
				}
			}
			failService(c, snapshotErr)
			return
		}
		c.Header("X-vetra-Turn-Admission", "admitted")
		c.Header("X-vetra-Turn-Id", turnID)
		if c.Param("id") != "" && receipt.Replayed {
			c.Set("replayRequestId", payload.ClientRequestID)
			hostJSON(c, http.MethodGet, "/creation-receipt?runtimeKey="+url.QueryEscape(runtimeKey)+"&turnId="+url.QueryEscape(turnID), nil)
			return
		}
		// 回合状态由自己的回执结算，和浏览器流是两件事：无论下面走哪条返回路径
		// （宿主不可达、宿主拒绝、浏览器中途断开、正常结束），都已经落地的操作都要可追溯。
		settle := false
		defer func() {
			if settle {
				settleAssistantTurn(turnID, svc)
			}
		}()
		// 宿主还没收到这一轮就失败：Go 结算这一轮并明确告诉浏览器未受理，界面直接显示真实原因，
		// 不进入「结果未知」的恢复等待，也不会把确定的拒绝说成未确认送达。
		rejectBeforeHost := func() {
			settle = true
			c.Header("X-vetra-Turn-Admission", "rejected")
		}
		// 转发体按白名单从已校验的字段重建：浏览器多带的字段不进宿主，
		// 宿主自己持有的回合状态（回执、生成上下文、上下文快照等）不能由客户端预置。
		selectedNodeIDs := payload.SelectedNodeIDs
		if selectedNodeIDs == nil {
			selectedNodeIDs = []string{}
		}
		trusted := map[string]any{
			"turnId":                turnID,
			"requestId":             turnID,
			"revisionBefore":        receipt.RevisionBefore,
			"scope":                 scope,
			"runtimeKey":            runtimeKey,
			"canvasId":              payload.CanvasID,
			"message":               payload.Message,
			"selectedNodeIds":       selectedNodeIDs,
			"permissionMode":        input.PermissionMode,
			"agentConfig":           agentConfig,
			"skillMode":             payload.SkillMode,
			"attachments":           canonicalAttachments,
			"generationPreferences": payload.GenerationPreferences,
			"generationPreparation": payload.GenerationPreparation,
			"questionAnswer":        payload.QuestionAnswer,
		}
		if scope.Kind == "canvas" && payload.CanvasView.Valid() {
			trusted["canvasView"] = payload.CanvasView
		}
		if len(references) > 0 {
			trusted["references"] = references
		}
		if len(labels) > 0 {
			trusted["referenceLabels"] = labels
		}
		if payload.ClientRequestID != "" {
			trusted["clientRequestId"] = payload.ClientRequestID
		}
		if payload.RetryOfTurnID != "" {
			trusted["retryOfTurnId"] = payload.RetryOfTurnID
		}
		if payload.SessionID != "" {
			trusted["sessionId"] = payload.SessionID
		}
		if len(payload.Skills) > 0 {
			trusted["skills"] = payload.Skills
		}
		if payload.GenerationClarification != nil && payload.GenerationPreparation != "" {
			trusted["generationClarification"] = payload.GenerationClarification
		}
		if payload.GenerationConfirmation != nil && payload.GenerationPreparation != "" {
			trusted["generationConfirmation"] = payload.GenerationConfirmation
		}
		if len(payload.QuestionAnswers) > 0 {
			trusted["questionAnswers"] = payload.QuestionAnswers
		}
		projectRules, rulesErr := svc.AssistantProjectRules(c.GetString("agentUserId"), scope)
		if rulesErr != nil {
			rejectBeforeHost()
			failService(c, rulesErr)
			return
		}
		trusted["projectRules"] = projectRules
		if scope.Kind == "creation" {
			if payload.GenerationPreparation != "" {
				generated, outputErr := svc.CreationChatGenerationContext(c.GetString("agentUserId"), scope.ID)
				if outputErr != nil {
					rejectBeforeHost()
					failService(c, outputErr)
					return
				}
				trusted["creationOutputs"] = generated.Outputs
				// Generations without a usable work yet: preparation must not treat
				// "nothing to edit" as "nothing to decide".
				trusted["creationUndelivered"] = generated.Undelivered
			}
			drafts, draftErr := svc.CreationChatDrafts(c.GetString("agentUserId"), scope.ID)
			if draftErr != nil {
				rejectBeforeHost()
				failService(c, draftErr)
				return
			}
			facts := []any{}
			start := len(drafts) - 8
			if start < 0 {
				start = 0
			}
			for _, draft := range drafts[start:] {
				facts = append(facts, map[string]any{"id": draft.Run.ID, "revision": draft.Run.Revision, "status": draft.Run.Status, "kind": draft.Run.State["kind"], "taskIds": func() []string {
					ids := []string{}
					for _, item := range draft.Submissions {
						if item.TaskID != nil {
							ids = append(ids, *item.TaskID)
						}
					}
					return ids
				}()})
			}
			// Inject explicit status for both modes so unavailable profiles remain unknown, not implicit support.
			capabilities := map[string]any{
				"image": map[string]any{"status": "not-selected"},
				"video": map[string]any{"status": "not-selected"},
			}
			if imageModelID := strings.TrimSpace(payload.ImageModelID); imageModelID != "" {
				imageCapability := map[string]any{"status": "unknown"}
				if imageConfig, capErr := svc.ResolveGenerationModelCapability("image", imageModelID); capErr == nil && imageConfig != nil {
					imageCapability = map[string]any{"status": "profile-resolved", "config": imageConfig}
				}
				capabilities["image"] = imageCapability
			}
			if videoModelID := strings.TrimSpace(payload.VideoModelID); videoModelID != "" {
				videoCapability := map[string]any{"status": "unknown"}
				if videoConfig, capErr := svc.ResolveGenerationModelCapability("video", videoModelID); capErr == nil && videoConfig != nil {
					videoCapability = map[string]any{"status": "profile-resolved", "config": videoConfig}
				}
				capabilities["video"] = videoCapability
			}
			if payload.GenerationPreparation != "" {
				if _, ok := capabilities[payload.GenerationPreparation]; ok {
					if capability, ok := capabilities[payload.GenerationPreparation].(map[string]any); ok && capability["status"] == "not-selected" {
						capabilities[payload.GenerationPreparation] = map[string]any{"status": "unknown"}
					}
				}
			}
			trusted["creationFacts"] = facts
			trusted["creationModelCapabilities"] = capabilities
		}
		forwarded, err := json.Marshal(trusted)
		// 仅用于历史展示的名称快照不能挤占大批量选中对象的请求空间。
		if len(forwarded) > agentHostMaxBody && len(labels) > 0 {
			delete(trusted, "referenceLabels")
			forwarded, err = json.Marshal(trusted)
		}
		if err != nil {
			rejectBeforeHost()
			fail(c, http.StatusBadRequest, app.BadAuthRequest("请求体不是合法 JSON"))
			return
		}
		// 上游请求与浏览器连接解耦：用户中途关页面/点停止不能让已经落地的写入丢掉回合归属。
		if len(forwarded) > agentHostMaxBody {
			rejectBeforeHost()
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"code": http.StatusRequestEntityTooLarge, "reason": "assistant_context_too_large", "msg": "当前上下文过大，请缩小本轮引用范围"})
			return
		}
		streamCtx, stopStream := context.WithCancel(context.WithoutCancel(c.Request.Context()))
		defer stopStream()
		idle := time.AfterFunc(agentHostStreamIdle, stopStream)
		defer idle.Stop()
		upstream, err := host.NewChildRequest(streamCtx, http.MethodPost, "/chat",
			strings.NewReader(string(forwarded)))
		if err != nil {
			rejectBeforeHost()
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		upstream.Header.Set("Content-Type", "application/json")
		resp, err := streamClient.Do(upstream)
		if err != nil {
			// 连接没建立时宿主不可能收到这一轮：按未执行结算，并明确告诉浏览器未受理。
			// 否则浏览器会一直等一个宿主从未见过的轮次，Go 侧这一轮也会一直停在 open。
			var dialErr *net.OpError
			if errors.As(err, &dialErr) && dialErr.Op == "dial" {
				rejectBeforeHost()
			}
			// 只有空闲计时会取消 streamCtx：宿主收下了请求却长时间没有回应，结果尚未确认，不能说它没在运行。
			if streamCtx.Err() != nil {
				c.JSON(http.StatusGatewayTimeout, gin.H{"code": http.StatusGatewayTimeout, "reason": "host_timeout",
					"msg": "内置创作助手宿主没有在时限内回应，结果尚未确认"})
				return
			}
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			settle = true
			// 宿主拒绝这次对话时没有流可转：按统一失败信封回，reason 保持宿主给的机器可读原因。
			payload, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
			var rejection struct {
				Reason string `json:"reason"`
			}
			_ = json.Unmarshal(payload, &rejection)
			reason := strings.TrimSpace(rejection.Reason)
			// The host can prove it rejected the body before reading a turn or
			// executing any operation. Preserve uncertainty for other failures.
			if resp.Header.Get("X-vetra-Turn-Admission") == "rejected" || resp.StatusCode == http.StatusRequestEntityTooLarge && reason == "body_too_large" {
				c.Header("X-vetra-Turn-Admission", "rejected")
			}
			if reason == "" {
				reason = "host_unreachable"
			}
			message := "内置创作助手宿主拒绝了这次对话"
			if c.Param("id") != "" && reason == "session_busy" {
				message = "当前对话正在生成。请补充到当前轮次，或在结束后使用新请求编号发送"
			}
			writeFailure(c, resp.StatusCode, resp.StatusCode, app.ErrorReason(reason), message)
			return
		}
		if c.Param("id") != "" {
			// Durable owns execution after the stream opens. Flush the receipt now and
			// drain the original stream below, including late preparation failures.
			data, _ := json.Marshal(gin.H{"code": 0, "msg": "ok", "data": gin.H{"conversationId": scope.ID, "turnId": turnID, "clientRequestId": payload.ClientRequestID, "replayed": false}})
			c.Header("Connection", "close")
			c.Header("Content-Length", strconv.Itoa(len(data)))
			c.Data(http.StatusOK, "application/json; charset=utf-8", data)
			c.Writer.Flush()
		} else {
			c.Status(resp.StatusCode)
			c.Header("Content-Type", resp.Header.Get("Content-Type"))
			c.Writer.WriteHeaderNow()
		}
		// 按行转发 NDJSON：写不回浏览器只停止转发，不停止读取与回合结算。
		reader := bufio.NewReaderSize(resp.Body, 32<<10)
		clientGone := c.Param("id") != ""
		for {
			line, readErr := reader.ReadBytes('\n')
			idle.Reset(agentHostStreamIdle)
			// EOF is an observer failure, not proof that the durable task ended.
			// A matching terminal receipt or the host-only completion endpoint settles.
			if assistantTerminalLine(line, turnID) {
				settle = true
			}
			if len(line) > 0 && !clientGone {
				line = assistantOutputsLine(line, svc, c.GetString("agentUserId"), payload.CanvasID, turnID)
				if _, writeErr := c.Writer.Write(line); writeErr != nil {
					clientGone = true
				} else {
					c.Writer.Flush()
				}
			}
			if readErr != nil {
				return
			}
		}
	}
	r.POST("/assistant/chat", chat)
	cancelQuestions := func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID  string                       `json:"canvasId"`
			Scope     assistantturns.BusinessScope `json:"scope"`
			SessionID string                       `json:"sessionId"`
			TurnID    string                       `json:"turnId"`
			GroupID   string                       `json:"groupId"`
		}{})
		if !valid {
			return
		}
		_, _, key, allowed := requireOwnedScope(c, payload.CanvasID, payload.Scope)
		if !allowed {
			return
		}
		body, _ := json.Marshal(map[string]string{
			"runtimeKey": key, "sessionId": payload.SessionID, "turnId": payload.TurnID, "groupId": payload.GroupID,
		})
		hostJSON(c, http.MethodPost, "/questions/cancel", body)
	}
	r.POST("/assistant/questions/cancel", cancelQuestions)
	cancelTurn := func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		_, payload, valid := readAssistantBody(c, struct {
			CanvasID string                       `json:"canvasId"`
			Scope    assistantturns.BusinessScope `json:"scope"`
		}{})
		if !valid {
			return
		}
		_, _, key, allowed := requireOwnedScope(c, payload.CanvasID, payload.Scope)
		if !allowed {
			return
		}
		command := map[string]any{"runtimeKey": key}
		if expected := c.GetString("expectedCreationTurn"); expected != "" {
			command["expectedTurnId"] = expected
		}
		body, _ := json.Marshal(command)
		hostJSON(c, http.MethodPost, "/cancel", body)
	}
	r.POST("/assistant/cancel", cancelTurn)
	steer := func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		body, payload, valid := readAssistantBody(c, struct {
			Scope       assistantturns.BusinessScope `json:"scope"`
			CanvasID    string                       `json:"canvasId"`
			SessionID   string                       `json:"sessionId"`
			Message     string                       `json:"message"`
			Attachments []app.AssistantAttachment    `json:"attachments"`
			References  []assistantReference         `json:"references"`
			RequestID   string                       `json:"requestId"`
			Skills      []skills.Pin                 `json:"skills"`
			SkillMode   string                       `json:"skillMode,omitempty"`
		}{})
		if !valid {
			return
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(body, &fields) != nil {
			return
		}
		for key := range fields {
			if key != "scope" && key != "canvasId" && key != "sessionId" && key != "message" && key != "attachments" && key != "references" && key != "requestId" && key != "skills" && key != "skillMode" {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("补充消息包含不支持的信息"))
				return
			}
		}
		if !validAssistantSkillMode(payload.SkillMode, len(payload.Skills)) {
			writeFailure(c, http.StatusBadRequest, http.StatusBadRequest, "invalid_skill_selection", "本轮技能选择无效，请重新选择")
			return
		}
		if strings.TrimSpace(payload.SessionID) == "" || (strings.TrimSpace(payload.Message) == "" && len(payload.Attachments) == 0) || len(payload.Message) > 20000 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("sessionId 与 message 必填，补充消息不能超过 20000 字节"))
			return
		}
		scope, canvasRaw, runtimeKey, allowed := requireOwnedScope(c, payload.CanvasID, payload.Scope)
		if !allowed {
			return
		}
		if scope.Kind == "canvas" {
			payload.CanvasID = scope.ID
		}
		if scope.Kind == "creation" && (strings.TrimSpace(payload.RequestID) == "" || strings.TrimSpace(payload.RequestID) != payload.RequestID || len(payload.RequestID) > 80) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("创作补充消息需要有效的请求标识"))
			return
		}
		if err := svc.ValidateAssistantAttachments(c.GetString("agentUserId"), payload.CanvasID, payload.Attachments); err != nil {
			failService(c, err)
			return
		}
		for _, a := range payload.Attachments {
			if a.AssetID != "" {
				payload.References = append(payload.References, assistantReference{Kind: "asset", ID: a.AssetID})
			}
		}
		refs, err := normalizeAssistantReferences(svc, c.GetString("agentUserId"), payload.References)
		if err != nil {
			writeFailure(c, http.StatusBadRequest, http.StatusBadRequest, "assistant_reference_invalid", "引用素材无法使用，请重新选择素材")
			return
		}
		pins, pinErr := svc.ValidateAgentSkills(c.GetString("agentUserId"), payload.Skills)
		if pinErr != nil {
			failService(c, pinErr)
			return
		}
		if scope.Kind == "creation" {
			for _, ref := range refs {
				if ref.Kind != "asset" {
					fail(c, http.StatusBadRequest, app.BadAuthRequest("创作补充消息不能引用其他画布"))
					return
				}
			}
		}
		if scope.Kind == "canvas" {
			labels, err := assistantReferenceLabels(canvasRaw, nil, refs, payload.Message)
			if err != nil {
				failService(c, err)
				return
			}
			if len(labels) > 0 {
				fields["referenceLabels"], _ = json.Marshal(labels)
				if enriched, err := json.Marshal(fields); err == nil && len(enriched) <= agentHostMaxBody {
					body = enriched
				}
			}
		}
		if scope.Kind == "creation" || len(refs) > 0 || len(pins) > 0 {
			if missingAssistantHost(c, host) {
				return
			}
			query := url.Values{"canvasId": {payload.CanvasID}, "sessionId": {payload.SessionID}}
			if scope.Kind == "creation" {
				query.Del("canvasId")
				query.Set("runtimeKey", runtimeKey)
			}
			request, err := host.NewChildRequest(c.Request.Context(), http.MethodGet, "/active?"+query.Encode(), nil)
			if err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
					"msg": "内置创作助手宿主未运行"})
				return
			}
			response, err := client.Do(request)
			if err != nil {
				writeHostTransportFailure(c, err)
				return
			}
			var active struct {
				SessionID string `json:"sessionId"`
				TurnID    string `json:"turnId"`
				Busy      bool   `json:"busy"`
				Reason    string `json:"reason"`
			}
			decodeErr := json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&active)
			response.Body.Close()
			// 宿主出错和「这一轮已经结束」是两回事：前者按宿主给的原因返回，不能说成轮次已结束。
			if response.StatusCode != http.StatusOK || decodeErr != nil {
				status, reason := response.StatusCode, strings.TrimSpace(active.Reason)
				if status < http.StatusBadRequest {
					status = http.StatusBadGateway
				}
				if reason == "" {
					reason = string(app.ReasonForStatus(status))
				}
				c.JSON(status, gin.H{"code": status, "reason": reason, "msg": "无法确认助手正在执行的任务"})
				return
			}
			if active.SessionID != payload.SessionID {
				c.JSON(http.StatusConflict, gin.H{"code": http.StatusConflict, "reason": "session_not_current", "msg": "已经换到别的对话，请重新发送"})
				return
			}
			if expected := c.GetString("expectedCreationTurn"); expected != "" {
				if active.TurnID != expected {
					writeFailure(c, http.StatusConflict, http.StatusConflict, "session_not_running", "原轮次已结束，请重新读取对话")
					return
				}
				fields["expectedTurnId"], _ = json.Marshal(expected)
			}
			if !active.Busy || active.TurnID == "" {
				c.JSON(http.StatusConflict, gin.H{"code": http.StatusConflict, "reason": "session_not_running", "msg": "这一轮已经结束，请发送新消息"})
				return
			}
			input := assistantTurnInput(nil, refs)
			input.BusinessScope = scope
			input.SkillPins = pins
			if err := svc.ExtendAssistantTurn(c.GetString("agentUserId"), payload.CanvasID, active.TurnID, input); err != nil {
				failService(c, err)
				return
			}
		}
		if scope.Kind == "creation" {
			fields["runtimeKey"], _ = json.Marshal(runtimeKey)
			body, _ = json.Marshal(fields)
		}
		hostJSON(c, http.MethodPost, "/steer", body)
	}
	r.POST("/assistant/steer", steer)
	registerCreationAssistantRoutes(r, history, chat, steer, cancelTurn, cancelQuestions)
}

var assistantProposalIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)

type assistantQuestionAnswer struct {
	TurnID     string `json:"turnId"`
	QuestionID string `json:"questionId"`
	WorkItemID string `json:"workItemId,omitempty"`
	Revision   *int   `json:"revision,omitempty"`
	OptionID   string `json:"optionId,omitempty"`
	Text       string `json:"text"`
}

// 一次提交一组问题的全部回答：同一来源轮次、问题不重复、最多 3 个；
// message 是按顺序拼好的回答，宿主再按问题逐一校验归属与有效期。
func validAssistantQuestionAnswers(message string, single *assistantQuestionAnswer, group []assistantQuestionAnswer) bool {
	if single != nil && len(group) > 0 {
		return false
	}
	answers := group
	if single != nil {
		answers = []assistantQuestionAnswer{*single}
	}
	if len(answers) == 0 {
		return true
	}
	if len(answers) > 3 {
		return false
	}
	seen := map[string]bool{}
	for _, answer := range answers {
		if answer.TurnID == "" || answer.TurnID != answers[0].TurnID || answer.QuestionID == "" || seen[answer.QuestionID] || strings.TrimSpace(answer.Text) == "" || len(answer.Text) > 16000 {
			return false
		}
		seen[answer.QuestionID] = true
	}
	if single != nil {
		return message == single.Text
	}
	return strings.TrimSpace(message) != "" && len(message) <= 16000
}

func assistantTerminalLine(line []byte, turnID string) bool {
	var event struct {
		Type   string `json:"type"`
		TurnID string `json:"turnId"`
	}
	return json.Unmarshal(line, &event) == nil && event.Type == "turn_end" && event.TurnID == turnID
}

// readAssistantBody 读取并解析小型 JSON 请求体，返回原文与解析结果（原文用于原样转给宿主）。
func readAssistantBody[T any](c *gin.Context, shape T) ([]byte, T, bool) {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, agentProxyMaxBody+1))
	if err != nil {
		fail(c, http.StatusBadRequest, app.BadAuthRequest("请求体读取失败"))
		return nil, shape, false
	}
	if int64(len(body)) > agentProxyMaxBody {
		fail(c, http.StatusRequestEntityTooLarge, app.BadAuthRequest("请求体超过限制"))
		return nil, shape, false
	}
	if len(strings.TrimSpace(string(body))) == 0 {
		body = []byte("{}")
	}
	if err := json.Unmarshal(body, &shape); err != nil {
		fail(c, http.StatusBadRequest, app.BadAuthRequest("请求体不是合法 JSON"))
		return nil, shape, false
	}
	return body, shape, true
}

// settleAssistantTurn 结算一轮对话：回合状态完全由后端自己的操作回执重建，
// 因此不依赖浏览器是否还连着、也不依赖宿主最后一条消息是否读到。
func settleAssistantTurn(turnID string, svc *app.Service) {
	if err := svc.FinalizeAssistantTurn(turnID); err != nil {
		log.Printf("assistant_turn_settle_failed turn=%q error_type=%T", turnID, err)
	}
}
