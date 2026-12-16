import { createRoot } from "react-dom/client";
import { App, ConfigProvider } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router";

import SettingsPage from "@/pages/settings";
import { WorkspaceSidebarNav } from "@/components/layout/workspace-sidebar-nav";
import { getAntThemeConfig, getWorkspaceAntThemeConfig } from "@/lib/app-theme";
import { configureApiRuntime } from "./browser-api-runtime";
import { commitModelConfig, hydrateModelConfig, flushModelConfig } from "@/services/model-config-repository";
import { createModelChannel, defaultConfig, normalizeConfigSnapshot, useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

const params = new URLSearchParams(location.search);
useUserStore.getState().setUser({ id: "fixture-user", username: "fixture", displayName: "测试用户", role: "user", status: "active" });
const dark = params.has("dark");
document.documentElement.classList.toggle("dark", dark);
document.body.classList.add("app-user-overlays", "app-product-overlays");
const calls = { storageReads: 0, storageSaves: 0, storageTests: 0 };
let reference = { enabled: true, endpoint: "https://s3.example.com", bucket: "studio-media", region: "auto", accessKeyId: "fixture-key", publicBaseURL: "https://media.example.com", hasSecret: true };
if (!params.has("browser")) Object.assign(window, { desktopFixture: {
    RuntimeConfig: async () => ({ baseURL: location.origin + "/api", launchToken: "fixture" }),
    StorageSettings: async () => { calls.storageReads++; return { dataDir: "D:\\vetra", usedBytes: 1024 ** 3, freeBytes: 40 * 1024 ** 3 }; },
    MigrateStorage: async () => { throw Error("fixture migration blocked"); },
    ChooseStorageDirectory: async () => "E:\\vetra",
    ReferenceStorageSettings: async () => reference,
    SaveReferenceStorage: async value => { calls.storageSaves++; const { secretAccessKey, ...config } = value; reference = { ...config, hasSecret: Boolean(secretAccessKey) || reference.hasSecret }; return reference; },
    TestReferenceStorage: async () => { calls.storageTests++; },
} });
configureApiRuntime(location.origin + "/api", "fixture");
await hydrateModelConfig();
useConfigStore.getState().replaceConfig(params.has("empty") ? defaultConfig : normalizeConfigSnapshot({ config: { ...defaultConfig, channels: [createModelChannel({ id: "studio", name: "工作室渠道", baseUrl: "https://api.example.com", apiKey: "fixture-key", models: ["chat-a", "chat-b", "image-a"], modelProfiles: [
    { model: "chat-a", capability: "text", protocol: "chat-completion" },
    { model: "chat-b", capability: "text", protocol: "chat-completion" },
    { model: "image-a", capability: "image", protocol: "openai-image" },
] })], textModel: "studio::chat-a", imageModel: "studio::image-a" } }).config);
await flushModelConfig();
// Match the workspace hydrator's subscription without loading the entire app shell.
useConfigStore.subscribe(state => { void commitModelConfig(state.config); });
Object.assign(window, { settingsFixture: { calls, config: () => useConfigStore.getState().config } });
const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
const entry = "/settings" + location.search;
createRoot(document.getElementById("root")!).render(
    <ConfigProvider theme={getAntThemeConfig(dark)}><ConfigProvider theme={getWorkspaceAntThemeConfig()}><App>
        <QueryClientProvider client={client}><MemoryRouter initialEntries={["/creation-origin", entry]}>
            {params.has("diagnosticLink") && <Link to="/settings?section=diagnostics">打开诊断链接</Link>}
            <div className="app-user-workspace app-product-workspace" style={{ display: "flex", height: "100dvh" }}>
                <aside className="app-workspace-sidebar"><WorkspaceSidebarNav collapsed={params.has("collapsed")} onNavigate={() => {}} onOpenSearch={() => {}} /></aside>
                <div className="app-workspace-stage relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                    <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
                    <Routes><Route path="/settings" element={<SettingsPage />} /><Route path="/creation-origin" element={<p>已返回创作</p>} /><Route path="*" element={<Link to="/settings">进入设置</Link>} /></Routes>
                    </div>
                </div>
            </div>
        </MemoryRouter></QueryClientProvider>
    </App></ConfigProvider></ConfigProvider>,
);
