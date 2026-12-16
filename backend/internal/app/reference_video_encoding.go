package app

import (
	"fmt"
	"math"
	"net/url"
	"strings"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/playback"
)

func referenceVideoEncoding(data []byte) (codec string, fps float64) {
	codec, fps, _ = playback.ReferenceVideoEncoding(data)
	return codec, fps
}

func seedanceFrameRatePreflight(config providerConfig) bool {
	if model.IsVolcengineArkVideoProtocol(model.ChannelInterfaceType(config.InterfaceType)) {
		return isSeedance2Family(config.InterfaceType, config.Model)
	}
	u, err := url.Parse(config.BaseURL)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	// Hosted routing is checked by the gateway, where the actual
	// upstream is known. Direct WhatsToken still validates locally.
	return host == "whatstoken.ai" || host == "www.whatstoken.ai"
}

func referenceVideoFrameRateError(config providerConfig, index int, fps float64) error {
	if !seedanceFrameRatePreflight(config) {
		return nil
	}
	if fps <= 0 || math.IsNaN(fps) || math.IsInf(fps, 0) {
		return BadAuthRequest(fmt.Sprintf("第 %d 个参考视频帧率无法读取，请重新导出 MP4/MOV 后上传", index+1))
	}
	if fps > 0 && (fps < 24-1e-6 || fps > 60+1e-6) {
		return BadAuthRequest(fmt.Sprintf("第 %d 个参考视频平均帧率为 %.3f FPS，需要 24–60 FPS；请将参考视频重新导出为 24–60 FPS 后再提交", index+1, fps))
	}
	return nil
}
