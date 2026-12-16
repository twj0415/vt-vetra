import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { useCanvasThemeStore } from "@/stores/canvas/use-canvas-theme-store";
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
    const [selection, setSelection] = useState<string[]>([]);
    const bulk = new URLSearchParams(location.search).has("bulk");
    const pictures = bulk ? Array.from({ length: 101 }, (_, i) => ({ id: `pic${i}`, nodeId: `pic${i}`, kind: "image" as const,
        label: `镜头${i}`, title: `镜头${i}`, active: true, storageKey: resourceStorageKey(`sample-${i}`) })) : [];
    Object.assign((window as any).assistantInputFixture, { select: setSelection, theme: (theme: "light" | "dark") => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        useCanvasThemeStore.setState({ active: true, theme });
    } });
    const assistant = useCanvasAssistant({ canvasId: "input-canvas", onCanvasChanged: canvasId => { changedCanvases.push(canvasId); } });
    return <><div style={{ height: "100vh", width: "100%", display: "flex" }}><CanvasAssistantSidebar assistant={assistant} canvasTitle="附件流程验证" dockable readOnly={false}
        selectedNodeIds={selection} references={[
            ...pictures,
            { id: "group", nodeId: "group", kind: "text", title: "第一组", label: "第一组", active: true, memberCount: pictures.length, memberIds: pictures.map(pic => pic.id) },
            { id: "node:n1", nodeId: "n1", kind: "image", label: "画布人像", title: "画布人像", active: true, storageKey: resourceStorageKey("existing"), previewUrl: resourceFileUrl("existing") },
            { id: "node:n2", nodeId: "n2", kind: "image", label: "未保存的画布图片", title: "未保存的画布图片", active: false },
        ]}
        onLocateNodes={nodeIds => { locatedNodes.push(nodeIds); }} onRunProposal={() => {}} onOpenModelSettings={() => {}} /></div>
        <button style={{ position: "fixed", right: 4, top: "50%" }} onClick={() => setExternalOpen(true)}>连接外部 Agent</button>
        {externalOpen ? <AgentConnectPanel kind="codex" onClose={() => setExternalOpen(false)} onConfigured={() => {}} verifiedClientIds={[]} onBusyChange={() => {}} /> : null}
    </>;
}
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={appQueryClient}><MemoryRouter initialEntries={["/canvas/input-canvas"]}><App><Harness /></App></MemoryRouter></QueryClientProvider>);
