package handler

import (
	"errors"
	"net/http"
	"time"

	"infinite-canvas/backend/internal/app"

	"github.com/gin-gonic/gin"
)

func RegisterChannelModelRoutes(r *gin.RouterGroup, svc *app.Service) {
	r.POST("/ai/models", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.RequireFeature(app.FeatureCustomChannels); err != nil {
			failService(c, err)
			return
		}
		if !enforceRateLimit(c, "channel-models:"+user.ID, 30, time.Minute) {
			return
		}
		var input app.ChannelModelsRequest
		if err := c.ShouldBindJSON(&input); err != nil {
			fail(c, http.StatusBadRequest, errors.New("模型渠道参数格式错误"))
			return
		}
		_, external := externalBusiness(c)
		input.Desktop = !external && trustedDesktopUI(c)
		models, err := svc.FetchChannelModelCatalog(c.Request.Context(), user, input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"models": models})
	})
}
