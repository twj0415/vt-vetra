import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createRoot } from "react-dom/client";
import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CanvasNodeStateCard } from "../../src/components/canvas/canvas-node-state-card";
import { canvasNodeStateView } from "../../src/lib/canvas/canvas-node-state-view";
import { canvasThemes } from "../../src/lib/canvas-theme";
import type { ModelCapabilityConfig } from "../../src/lib/model-capabilities";
import metaso from "../../../plugin-packages/metaso/manifest.json";
import { useCanvasGeneration } from "../../src/pages/canvas/use-canvas-generation";
import { useCanvasGenerationExecutor } from "../../src/pages/canvas/use-canvas-generation-executor";
import { setActiveUserScope } from "../../src/lib/user-scope";
import { recordConfirmedCanvasCommit } from "../../src/services/canvas-operation-journal";
import { cacheResourceObjectUrl } from "../../src/services/resource-blob-cache";
import { createModelChannel, defaultConfig, encodeChannelModel, useConfigStore } from "../../src/stores/use-config-store";
import { useCanvasStore } from "../../src/stores/canvas/use-canvas-store";
import { useUserStore } from "../../src/stores/use-user-store";
import type { CanvasNodeData } from "../../src/types/canvas";
import { customerGenerationProject, type CustomerGenerationScenario } from "./customer-generation-scenarios";

const params = new URLSearchParams(location.search);
const scenario = (params.get("scenario") || "five-images") as CustomerGenerationScenario;
const project = (window as any).__customerProject || customerGenerationProject(scenario);
const noop = () => {};
setActiveUserScope("synthetic-customer");
useUserStore.getState().setHydrated(true);
useUserStore.getState().setStorageMode("local");
const profile = scenario === "audio-over-limit" ? {
    model: "MiniMax-H3",
    protocol: "metaso-video",
    capabilityConfig: metaso.contributes.providers.find(provider => provider.id === "metaso-video")!.modelCapabilities["MiniMax-H3"] as ModelCapabilityConfig,
} : params.has("incompatible-model") ? { model: "kling-v2.6", protocol: "novita-video" } : { model: "seedance-2.5", protocol: "newapi-channel-2" };
const channel = createModelChannel({
    id: "synthetic", name: "Synthetic", baseUrl: location.origin + "/upstream", apiKey: "synthetic-not-a-secret",
    interfaceType: profile.protocol, models: [profile.model], modelProfiles: [{ ...profile, capability: "video" }],
});
const model = encodeChannelModel(channel.id, profile.model);
useConfigStore.getState().replaceConfig({ ...defaultConfig, channels: [channel], model, videoModel: model, videoModels: [model], models: [model], videoSeconds: "5", size: "16:9" });
await recordConfirmedCanvasCommit(project);
useCanvasStore.setState({ projects: [project], hydrated: true });
const harness = (window as any).__customer = { settled: false, error: "", messages: [] as string[], controller: undefined as AbortController | undefined, nodes: project.nodes, blocked: [] as Promise<string>[], generate: noop, edit: noop, cancel: noop };
new MutationObserver(changes => {
    for (const change of changes) for (const node of change.addedNodes) {
        if (node instanceof HTMLElement && (node.classList.contains("ant-message-notice") || node.querySelector(".ant-message-notice"))) harness.messages.push(node.textContent || "");
    }
}).observe(document.body, { childList: true, subtree: true });

function Harness() {
    const [nodes, setNodesState] = useState<CanvasNodeData[]>(project.nodes);
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const connectionsRef = useRef(project.connections);
    const setNodes = useCallback<Dispatch<SetStateAction<CanvasNodeData[]>>>(update => setNodesState(current => {
        const next = typeof update === "function" ? update(current) : update;
        nodesRef.current = next;
        harness.nodes = next;
        useCanvasStore.getState().updateProject(project.id, { nodes: next });
        return next;
    }), []);
    const generation = useCanvasGeneration({ projectId: project.id, domainProjectId: "synthetic-domain", projectLoaded: params.has("recover"), nodes, nodesRef, setNodes });
    const generate = useCanvasGenerationExecutor({ projectId: project.id, domainProjectId: "synthetic-domain", addedSkills: [], assets: [], nodesRef, connectionsRef, setNodes, setConnections: noop, setSelectedNodeIds: noop, setSelectedConnectionId: noop, setDialogNodeId: noop,
        setRunningNodeId: generation.setRunningNodeId, startGenerationRequest: generation.startGenerationRequest, finishGenerationRequest: generation.finishGenerationRequest, bindGenerationTask: generation.bindGenerationTask, applyGenerationTaskResult: generation.applyGenerationTaskResult });
    harness.generate = async () => {
        harness.settled = false;
        harness.controller = new AbortController();
        const prompt = nodesRef.current.find(node => node.id === "target")!.metadata!.composerContent!;
        try { await generate("target", "video", prompt, { controller: harness.controller }); }
        catch (error) { harness.error = error instanceof Error ? error.message : String(error); }
        finally { harness.settled = true; }
    };
    harness.edit = () => setNodes(current => current.map(node => node.id === "target" ? { ...node, title: "准备期间改过的标题", metadata: { ...node.metadata, composerContent: "准备期间修改的新提示词" } } : node));
    harness.cancel = () => harness.controller?.abort();
    const target = nodes.find(node => node.id === "target")!;
    const view = canvasNodeStateView(target);
    return <>
        <button onClick={() => void harness.generate()}>生成视频</button>
        <button onClick={() => harness.edit()}>准备期间修改画布</button>
        <button onClick={() => harness.cancel()}>取消准备</button>
        <output data-testid="stage">{target.metadata?.taskStage || "尚未提交"}</output>
        {view && <CanvasNodeStateCard node={target} theme={canvasThemes.light} view={view} handlers={{ onOpenTaskDetails: generation.openNodeTaskDetails }} />}
        <pre data-testid="snapshot">{JSON.stringify(nodes)}</pre>
    </>;
}
if (params.has("block-cache")) {
    // Queue 16 requests and hold the actual shared scheduler's download slots.
    harness.blocked = Array.from({ length: 16 }, (_, index) => cacheResourceObjectUrl(`resource:blocker-${index}`).catch(() => ""));
}
createRoot(document.getElementById("root")!).render(<App><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Harness /></QueryClientProvider></App>);
