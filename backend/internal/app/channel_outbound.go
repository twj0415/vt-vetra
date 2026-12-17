package app

import (
	"strings"

	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/workspace"
)

// Tasks and relay requests may only use the endpoint saved for this channel.
func (s *Service) SavedChannelRoute(id, base string) (outbound.ChannelRoute, error) {
	if !s.IsLocalMode() || strings.TrimSpace(id) == "" {
		return outbound.ChannelRoute{}, nil
	}
	store, err := workspace.NewProviderConfig(s.dataDir)
	if err != nil {
		return outbound.ChannelRoute{}, err
	}
	config, _, err := store.LoadEffectiveModelConfig()
	if err != nil {
		return outbound.ChannelRoute{}, BadAuthRequest("读取模型渠道配置失败")
	}
	if !HasEnabledChannel(config.Config, id, base) {
		return outbound.ChannelRoute{}, nil
	}
	route, err := outbound.DesktopChannelRoute(base)
	return route, mapOutboundError(err)
}

func HasEnabledChannel(config map[string]any, id, base string) bool {
	if strings.TrimSpace(id) == "" || strings.TrimSpace(base) == "" {
		return false
	}
	channels, _ := config["channels"].([]any)
	for _, item := range channels {
		ch, _ := item.(map[string]any)
		if ch["id"] != id || ch["scope"] == "system" || (ch["enabled"] != nil && ch["enabled"] != true) {
			continue
		}
		address, _ := ch["baseUrl"].(string)
		return strings.TrimRight(address, "/") == strings.TrimRight(base, "/")
	}
	return false
}
