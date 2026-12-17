package plugins

import (
	"encoding/json"
	"slices"
	"strings"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/protocol"
)

// ProviderCatalogItem is the channel/creation settings projection of a
// protocol provider contribution. Registry metadata overlays Create/Poll
// so host-backed dispatch paths stay out of user-facing catalog consumers.
type ProviderCatalogItem struct {
	ModelCapabilities map[string]json.RawMessage  `json:"modelCapabilities,omitempty"`
	ID                string                      `json:"id"`
	Version           string                      `json:"version"`
	Name              string                      `json:"name"`
	Vendor            string                      `json:"vendor"`
	Origin            string                      `json:"origin"`
	Categories        []protocol.Capability       `json:"categories"`
	Scopes            []protocol.Surface          `json:"scopes"`
	Create            string                      `json:"create,omitempty"`
	Poll              string                      `json:"poll,omitempty"`
	ContentType       string                      `json:"contentType,omitempty"`
	BaseURL           string                      `json:"baseUrl,omitempty"`
	AuthType          string                      `json:"authType,omitempty"`
	Enabled           bool                        `json:"enabled"`
	UnavailableReason string                      `json:"unavailableReason,omitempty"`
	Workflows         []protocol.ManifestWorkflow `json:"workflows,omitempty"`
}

// ProviderCatalog projects provider and workflow contributions from this
// runtime's live registry snapshot. Independent runtimes do not share state.
func (s *Service) ProviderCatalog(scope, capability string, includeUnavailable bool) []ProviderCatalogItem {
	wantScope := protocol.Surface(strings.TrimSpace(scope))
	wantCapability := protocol.Capability(strings.TrimSpace(capability))
	items := make([]ProviderCatalogItem, 0)
	plugins, registry := s.Runtime().listSnapshot()
	for _, plugin := range plugins {
		if !includeUnavailable && plugin.Status != StatusEnabled {
			continue
		}
		workflows := make(map[string][]protocol.ManifestWorkflow)
		for _, workflow := range plugin.Manifest.Contributes.Workflows {
			workflows[workflow.ProviderID] = append(workflows[workflow.ProviderID], workflow)
		}
		for _, provider := range plugin.Manifest.Contributes.Providers {
			if !slices.Contains(provider.Scopes, wantScope) || (wantCapability != "" && !slices.Contains(provider.Capabilities, wantCapability)) {
				continue
			}
			item := ProviderCatalogItem{
				ModelCapabilities: provider.ModelCapabilities,
				ID:                provider.ID, Version: plugin.Manifest.Version, Name: provider.Label, Vendor: plugin.Manifest.Author,
				Origin:     ManagementFromView(plugin).Origin,
				Categories: provider.Capabilities, Scopes: provider.Scopes, BaseURL: provider.BaseURL,
				AuthType: provider.Auth.Type,
				Enabled:  plugin.Status == StatusEnabled, UnavailableReason: plugin.Error,
				Workflows: append([]protocol.ManifestWorkflow{}, workflows[provider.ID]...),
			}
			item.Create, item.Poll, item.ContentType = operationSummary(provider.Create), operationSummaryPtr(provider.Poll), provider.Create.ContentType
			if registry != nil {
				if adapter, ok := registry.Resolve(provider.ID); ok {
					metadata := adapter.Metadata()
					item.Create, item.Poll, item.ContentType = metadata.Create, metadata.Poll, metadata.ContentType
				}
			}
			items = append(items, item)
		}
	}
	return items
}

// ForUser filters the plugin center list. Administrators always see every
// installed plugin; ordinary users only see user-scoped applications when
// system plugins are hidden. The feature flag itself stays a host adapter.
func (s *Service) ForUser(actor *model.User, systemPluginsVisible bool) []View {
	items := s.List()
	if systemPluginsVisible || (actor != nil && actor.Role == model.UserRoleAdmin) {
		return items
	}
	return slices.DeleteFunc(items, func(item View) bool {
		return item.Management.ActivationScope != ScopeUser
	})
}

func operationSummary(operation protocol.ManifestOperation) string {
	path := strings.ReplaceAll(operation.Path, "{{model}}", "{model}")
	path = strings.ReplaceAll(path, "{{taskId}}", "{task_id}")
	return strings.ToUpper(operation.Method) + " " + path
}

func operationSummaryPtr(operation *protocol.ManifestOperation) string {
	if operation == nil {
		return ""
	}
	return operationSummary(*operation)
}
