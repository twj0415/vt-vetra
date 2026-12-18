package handler

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
)

type creationViewRequest struct {
	Ticket         string `json:"ticket"`
	ConversationID string `json:"conversationId"`
	Open           bool   `json:"open"`
	Screenshot     bool   `json:"screenshot"`
	owner          string
	result         chan map[string]any
}

// Only the development desktop mounts this rendezvous. Requests and snapshots
// live for one call, and only the authenticated WebView may claim a ticket.
func RegisterCreationView(api *gin.RouterGroup, svc *app.Service) {
	queue := make(chan *creationViewRequest)
	var pending sync.Map
	requestView := func(c *gin.Context) {
		principal, valid := externalBusiness(c)
		open := c.Request.Method == http.MethodPost
		if !valid || (open && principal.ReadOnly) {
			fail(c, http.StatusForbidden, app.Forbidden("需要已授权的外部连接"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		id := c.Param("id")
		if !open {
			id = c.Query("conversationId")
		}
		if id != "" {
			if _, _, err := svc.ResolveAssistantScope(user.ID, assistantturns.BusinessScope{Kind: "creation", ID: id}); err != nil {
				failService(c, err)
				return
			}
		}
		job := &creationViewRequest{Ticket: newTurnID(), ConversationID: id, Open: open, Screenshot: !open && c.Query("screenshot") == "true", owner: user.ID, result: make(chan map[string]any, 1)}
		pending.Store(job.Ticket, job)
		defer pending.Delete(job.Ticket)
		c.Header("Cache-Control", "no-store")
		select {
		case queue <- job:
		case <-c.Request.Context().Done():
			return
		case <-time.After(3 * time.Second):
			writeFailure(c, 409, 409, "creation_view_offline", "请先打开开发版的创作页")
			return
		}
		select {
		case result := <-job.result:
			if result["error"] != nil || (id != "" && result["conversationId"] != id) {
				writeFailure(c, 409, 409, "creation_view_changed", "请确认当前创作对话，等待页面就绪后重试")
				return
			}
			if !job.Screenshot {
				delete(result, "image")
			}
			ok(c, result)
		case <-c.Request.Context().Done():
			return
		case <-time.After(6 * time.Second):
			writeFailure(c, 504, 504, "creation_view_timeout", "创作页未及时响应，请重新读取页面状态")
		}
	}
	api.GET("/creation-view", requestView)
	api.POST("/creation-conversations/:id/open", requestView)
	ui := api.Group("/desktop/creation-view", func(c *gin.Context) {
		if !trustedDesktopUI(c) {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			c.Abort()
			return
		}
		c.Set("viewOwner", user.ID)
		c.Header("Cache-Control", "no-store")
	})
	ui.GET("/next", func(c *gin.Context) {
		select {
		case job := <-queue:
			if job.owner != c.GetString("viewOwner") {
				job.result <- map[string]any{"error": true}
				ok(c, gin.H{})
				return
			}
			ok(c, job)
		case <-c.Request.Context().Done():
			return
		case <-time.After(10 * time.Second):
			ok(c, gin.H{})
		}
	})
	ui.POST("/reply/:ticket", func(c *gin.Context) {
		raw, found := pending.Load(c.Param("ticket"))
		if !found || raw.(*creationViewRequest).owner != c.GetString("viewOwner") {
			fail(c, 409, app.BadAuthRequest("页面请求已失效"))
			return
		}
		var result map[string]any
		if json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)).Decode(&result) != nil || result == nil {
			fail(c, 400, errInvalidJSON())
			return
		}
		job := raw.(*creationViewRequest)
		if !pending.CompareAndDelete(job.Ticket, job) {
			fail(c, 409, app.BadAuthRequest("页面请求已失效"))
			return
		}
		job.result <- result
		ok(c, gin.H{})
	})
}
