import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { App } from "antd";
import { AgentConnectPanel } from "@/pages/agents/agent-connect-panel";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import { configureApiRuntime } from "./browser-api-runtime";
import { setupAssistantModel } from "./assistant-model-config";
import { resourceFileUrl, resourceStorageKey } from "@/services/api/resources";
import { useAssetStore } from "@/stores/use-asset-store";
import { captureUserScope } from "@/lib/user-scope-guard";
import { setActiveUserScope } from "@/lib/user-scope";
import { appQueryClient } from "@/lib/query-client";
import { assetLibraryQueryKey } from "@/components/assets/asset-view-session";
import { isNativeDesktopRuntime } from "@/lib/runtime-mode";
import { desktopRuntimeSession, type RuntimeBootstrap } from "@/services/desktop/runtime-session";
import { readAssistantInputDraft } from "@/services/assistant-attachments";
import "@/pages/canvas/canvas-assistant-sidebar.css";

const bootstrap = (window as Window & { assistantFixtureBootstrap?: RuntimeBootstrap }).assistantFixtureBootstrap;
if (bootstrap) desktopRuntimeSession.install(bootstrap);
configureApiRuntime(
    bootstrap?.baseURL ?? location.origin + "/api",
    bootstrap?.launchToken ?? "synthetic-desktop-preview",
    bootstrap?.uiBootstrapToken,
);
await setupAssistantModel();
const initialAssetQuery = assetLibraryQueryKey(captureUserScope(), "fixture");
const changedCanvases: string[] = [], locatedNodes: string[][] = [];
appQueryClient.setQueryData(initialAssetQuery, { total: 0 });
Object.assign(window, { assistantInputFixture: {
    assets: () => useAssetStore.getState().assets.map(asset => ({ id: asset.id, title: asset.title, kind: asset.kind, data: asset.data })),
    draft: () => readAssistantInputDraft("input-canvas", captureUserScope()),
    nativeLocal: isNativeDesktopRuntime,
    libraryInvalidated: () => appQueryClient.getQueryState(initialAssetQuery)?.isInvalidated,
    changedCanvases: () => [...changedCanvases],
    locatedNodes: () => [...locatedNodes],
    switchScope: async (scope = "other-workspace") => { await fetch("/test/asset-scope", { method: "POST", body: JSON.stringify({ scope }) }); setActiveUserScope(scope); useAssetStore.setState({ assets: [] }); },
} });
function Harness() {
    const [externalOpen, setExternalOpen] = useState(false);
    const assistant = useCanvasAssistant({ canvasId: "input-canvas", onCanvasChanged: canvasId => { changedCanvases.push(canvasId); } });
    return <App><div style={{ height: "100vh", width: "100%", display: "flex" }}><CanvasAssistantSidebar assistant={assistant} canvasTitle="附件流程验证" dockable readOnly={false}
        selectedNodeIds={[]} references={[{ id: "node:n1", nodeId: "n1", kind: "image", label: "画布人像", title: "画布人像", active: true, storageKey: resourceStorageKey("existing"), previewUrl: resourceFileUrl("existing") }]}
        onLocateNodes={nodeIds => { locatedNodes.push(nodeIds); }} onRunProposal={() => {}} onOpenModelSettings={() => {}} /></div>
        <button style={{ position: "fixed", left: 4, top: 4 }} onClick={() => setExternalOpen(true)}>连接外部 Agent</button>
        {externalOpen ? <AgentConnectPanel kind="codex" onClose={() => setExternalOpen(false)} onConfigured={() => {}} verifiedClientIds={[]} onBusyChange={() => {}} /> : null}
    </App>;
}
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={appQueryClient}><MemoryRouter initialEntries={["/canvas/input-canvas"]}><Harness /></MemoryRouter></QueryClientProvider>);
