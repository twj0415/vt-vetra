package plugins

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/protocol"
)

func TestDesktopProtocolCatalog(t *testing.T) {
	const archives = "../../../plugin-packages"
	raw, err := os.ReadFile(filepath.Join(archives, "desktop-protocols.json"))
	if err != nil {
		t.Fatal(err)
	}
	var roster map[string]string
	if err := json.Unmarshal(raw, &roster); err != nil {
		t.Fatal(err)
	}
	manifests, err := filepath.Glob(filepath.Join(archives, "*", "manifest.json"))
	if err != nil || len(manifests) != 14 || len(roster) != 14 {
		t.Fatalf("desktop source packages = %d, roster = %d, err = %v", len(manifests), len(roster), err)
	}
	for _, manifest := range manifests {
		name := filepath.Base(filepath.Dir(manifest))
		if _, ok := roster[name]; !ok {
			t.Fatalf("unexpected source package %q", name)
		}
		if _, err := os.Stat(filepath.Join(archives, name+protocol.PluginPackageExtension)); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", archives)
	runtime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := New(runtime, nil)
	catalog := svc.ProviderCatalog(string(protocol.SurfaceUserCustomChannel), "", false)
	if len(catalog) != len(roster) {
		t.Fatalf("desktop protocol count = %d, want %d", len(catalog), len(roster))
	}
	for _, id := range roster {
		if item := findProvider(catalog, id); item == nil || item.Origin != OriginOfficial {
			t.Fatalf("preinstalled provider %q missing from desktop catalog: %#v", id, item)
		}
	}
	if err := svc.Uninstall("openai-videos"); err == nil {
		t.Fatal("built-in OpenAI Videos could be uninstalled")
	}
}

func TestProviderCatalogUsesCurrentMediaProtocolNames(t *testing.T) {
	runtime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	catalog := New(runtime, nil).ProviderCatalog(string(protocol.SurfaceUserCustomChannel), "", false)
	for id, name := range map[string]string{
		"volcengine-ark-image": "火山方舟 · Seedream",
		"volcengine-ark-video": "火山方舟 · Seedance",
		"openai-video":         "OpenAI Videos",
		"autodl-video":         "AutoDL",
		"comfyui-video":        "优云智算 ComfyUI",
	} {
		if item := findProvider(catalog, id); item == nil || item.Name != name {
			t.Fatalf("expected %s to be listed as %q", id, name)
		}
	}
	for _, alias := range []string{"newapi", "openai-videos"} {
		if findProvider(catalog, alias) != nil {
			t.Fatalf("legacy alias %s leaked into the protocol list", alias)
		}
	}
}

func TestProviderCatalogOverlaysOfficialRegistry(t *testing.T) {
	runtime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := New(runtime, nil)
	catalog := svc.ProviderCatalog(string(protocol.SurfaceAdminSystemChannel), string(protocol.CapabilityVideo), false)
	if video := findProvider(catalog, "openai-video"); video == nil || video.Create != "POST /v1/videos" || !video.Enabled {
		t.Fatalf("OpenAI Videos catalog = %#v", video)
	}
}

func TestProviderCatalogHidesDisabledPlugins(t *testing.T) {
	runtime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := New(runtime, nil)
	if _, err := svc.SetEnabled("openai-videos", false); err != nil {
		t.Fatal(err)
	}
	hidden := svc.ProviderCatalog(string(protocol.SurfaceAdminSystemChannel), string(protocol.CapabilityVideo), false)
	for _, item := range hidden {
		if item.ID == "openai-video" {
			t.Fatalf("disabled plugin remained in catalog: %#v", item)
		}
	}
	visible := svc.ProviderCatalog(string(protocol.SurfaceAdminSystemChannel), string(protocol.CapabilityVideo), true)
	found := false
	for _, item := range visible {
		if item.ID == "openai-video" {
			found = true
			if item.Enabled {
				t.Fatalf("disabled plugin reported enabled: %#v", item)
			}
		}
	}
	if !found {
		t.Fatal("includeUnavailable omitted disabled OpenAI Videos plugin")
	}
}

func TestProviderCatalogUsesPerRuntimeRegistry(t *testing.T) {
	leftRuntime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	rightRuntime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	left := New(leftRuntime, nil)
	right := New(rightRuntime, nil)
	if _, err := left.SetEnabled("openai-videos", false); err != nil {
		t.Fatal(err)
	}
	if item := findProvider(left.ProviderCatalog(string(protocol.SurfaceAdminSystemChannel), string(protocol.CapabilityVideo), false), "openai-video"); item != nil {
		t.Fatalf("left runtime still exposed disabled plugin: %#v", item)
	}
	if item := findProvider(right.ProviderCatalog(string(protocol.SurfaceAdminSystemChannel), string(protocol.CapabilityVideo), false), "openai-video"); item == nil || !item.Enabled {
		t.Fatalf("right runtime lost independent OpenAI Videos catalog: %#v", item)
	}
}

func TestForUserHidesSystemPluginsWhenFeatureDisabled(t *testing.T) {
	svc := New(RuntimeForTest(map[string]Record{
		"bundled":  {Source: "bundled", Metadata: protocol.Metadata{ID: "bundled", Name: "系统协议", Version: "1"}},
		"uploaded": {Source: OriginUploaded, Metadata: protocol.Metadata{ID: "uploaded", Name: "自定义协议", Version: "1"}},
		"app":      {Source: "bundled", Metadata: protocol.Metadata{ID: WorkflowRunningHub, Name: "官方应用", Version: "1"}},
	}), nil)
	user := &model.User{ID: "user-1", Role: model.UserRoleUser}
	visible := svc.ForUser(user, false)
	if len(visible) != 1 || visible[0].Manifest.ID != WorkflowRunningHub {
		t.Fatalf("ForUser(user, hidden) = %#v", visible)
	}
	admin := svc.ForUser(&model.User{ID: "admin-1", Role: model.UserRoleAdmin}, false)
	if len(admin) != 3 {
		t.Fatalf("ForUser(admin) = %#v", admin)
	}
	all := svc.ForUser(user, true)
	if len(all) != 3 {
		t.Fatalf("ForUser(user, visible) = %#v", all)
	}
}

func TestProviderCatalogCustomPluginUsesManifestUntilRegistryOverlay(t *testing.T) {
	runtime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := New(runtime, nil)
	plugin, err := svc.Install(testPluginPackage(t, testManifest("catalog-custom-video", "1.0.0")), "catalog-custom-video.vetra-plugin")
	if err != nil {
		t.Fatal(err)
	}
	if plugin.Status != StatusEnabled {
		t.Fatalf("custom plugin status = %#v", plugin)
	}
	catalog := svc.ProviderCatalog(string(protocol.SurfaceCanvas), string(protocol.CapabilityVideo), false)
	item := findProvider(catalog, "catalog-custom-video")
	if item == nil || item.Create != "POST /tasks" || !item.Enabled {
		t.Fatalf("custom catalog = %#v", item)
	}
	if adapter, ok := svc.Registry().Resolve("catalog-custom-video"); !ok {
		t.Fatal("custom plugin missing from runtime registry")
	} else if metadata := adapter.Metadata(); item.Create != metadata.Create {
		t.Fatalf("catalog create %q != registry %q", item.Create, metadata.Create)
	}
}

func TestProviderCatalogProjectsAuthType(t *testing.T) {
	runtime, err := NewRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := New(runtime, nil)
	raw := []byte(`{"apiVersion":"vetra.plugin/v1","id":"catalog-auth-none","version":"1.0.0","name":"catalog-auth-none","author":"Test","documentation":"# catalog-auth-none","contributes":{"providers":[{"id":"catalog-auth-none","label":"catalog-auth-none","capabilities":["text"],"scopes":["canvas"],"auth":{"type":"none","field":"apiKey"},"create":{"method":"POST","path":"/api/chat","fields":{"prompt":"request.prompt"}},"response":{"statusPaths":["status"]}}]}}`)
	if _, err := svc.Install(testPluginPackage(t, raw), "catalog-auth-none.vetra-plugin"); err != nil {
		t.Fatal(err)
	}
	item := findProvider(svc.ProviderCatalog(string(protocol.SurfaceCanvas), string(protocol.CapabilityText), false), "catalog-auth-none")
	if item == nil || item.AuthType != "none" {
		t.Fatalf("auth catalog = %#v", item)
	}
}

func findProvider(items []ProviderCatalogItem, id string) *ProviderCatalogItem {
	for index := range items {
		if items[index].ID == id {
			return &items[index]
		}
	}
	return nil
}
