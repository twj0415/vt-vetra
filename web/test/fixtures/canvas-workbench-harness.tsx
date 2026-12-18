import "../../src/styles/globals.css";
import "../../src/styles/collection-page.css";
import "../../src/styles/workspace-product.css";
import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { App, Button, ConfigProvider } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { CanvasAssistantLauncher } from "../../src/pages/canvas/canvas-assistant-launcher";
import { CanvasAssistantWindow } from "../../src/pages/canvas/canvas-assistant-window";
import { CanvasFreeformEmptyState } from "../../src/components/canvas/canvas-empty-state";
import { CanvasNode } from "../../src/components/canvas/canvas-node";
import { CanvasDocumentReader } from "../../src/components/canvas/canvas-document-reader";
import { CanvasNodeActionContext } from "../../src/components/canvas/canvas-node-action-context";
import { useCanvasSelectionController } from "../../src/pages/canvas/use-canvas-selection-controller";
import { CanvasFrameNode } from "../../src/components/canvas/canvas-frame-node";
import { CanvasProjectSelectionToolbar } from "../../src/pages/canvas/canvas-project-selection-toolbar";
import { useCanvasNodeOperations } from "../../src/pages/canvas/use-canvas-node-operations";
import { useCanvasNodeEditor } from "../../src/pages/canvas/use-canvas-node-editor";
import { useCanvasNodeToolbarHover } from "../../src/pages/canvas/use-canvas-pointer-chrome";
import { useCanvasViewportController } from "../../src/pages/canvas/use-canvas-viewport-controller";
import { useCanvasKeyboard } from "../../src/pages/canvas/use-canvas-keyboard";
import { useCanvasRenderModel } from "../../src/pages/canvas/use-canvas-render-model";
import { CanvasNodeToolbar } from "../../src/components/canvas/canvas-node-toolbar";
import { CanvasNodePromptPanel } from "../../src/components/canvas/canvas-node-prompt-panel";
import { CanvasMediaVersionModal } from "../../src/components/canvas/canvas-media-version-modal";
import type { CanvasViewControls } from "../../src/components/canvas/canvas-zoom-controls";
import { CanvasNodeContextMenu } from "../../src/components/canvas/canvas-context-menu";
import { CanvasOverlayLayerProvider } from "../../src/components/canvas/canvas-overlay-layer";
import { CanvasConnectionCreateMenu, CanvasNodePanelOverlay } from "../../src/components/canvas/canvas-workspace-overlays";
import { canOpenCanvasNodePromptPanel } from "../../src/lib/canvas/canvas-node-semantics";
import { CanvasToolbar } from "../../src/components/canvas/canvas-toolbar";
import { CanvasStylePickerModal } from "../../src/components/canvas/canvas-style-picker-modal";
import { CanvasTopBar } from "../../src/pages/canvas/canvas-project-top-bar";
import { CanvasCharacterCardEditor, type CanvasCharacterCardFields } from "../../src/pages/canvas/canvas-character-card-editor";
import { useCanvasUpload } from "../../src/pages/canvas/use-canvas-upload";
import { useCanvasConnectionController } from "../../src/pages/canvas/use-canvas-connection-controller";
import { CanvasSidePanels } from "../../src/components/canvas/panels/canvas-side-panels";
import type { CanvasSidePanelActions, CanvasSidePanelId } from "../../src/components/canvas/panels/canvas-side-panel-types";
import { InfiniteCanvas } from "../../src/components/canvas/infinite-canvas";
import { getAntThemeConfig } from "../../src/lib/app-theme";
import { DEFAULT_DRAWING_ENGINE } from "../../src/lib/canvas/canvas-drawing-engine";
import { fitFrameToChildren } from "../../src/lib/canvas/canvas-frame";
import { createStoryboardRow } from "../../src/lib/canvas/canvas-project-domain";
import { compileCharacterReferencePrompt } from "../../src/lib/canvas/canvas-character-reference";
import { setImageBlob, uploadImage } from "../../src/services/image-storage";
import { setActiveUserScope } from "../../src/lib/user-scope";
import { useCanvasAssistantWindowStore } from "../../src/stores/canvas/use-canvas-assistant-window-store";
import { useCanvasThemeStore, useCanvasThemeScope } from "../../src/stores/canvas/use-canvas-theme-store";
import { canvasThemes, darkCanvasWorkbenchColors } from "../../src/lib/canvas-theme";
import { useUserStore } from "../../src/stores/use-user-store";
import { useConfigStore } from "../../src/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ContextMenuState } from "../../src/types/canvas";
import "../../src/pages/canvas/canvas-assistant-sidebar.css";
import "../../src/pages/canvas/canvas-workbench.css";

setActiveUserScope("canvas-window-a");
const query = new URLSearchParams(location.search);
useCanvasThemeStore.getState().setTheme(query.has("light") ? "light" : "dark");
const noop = () => {};
const keyboardDefaults = {
    selectedConnectionId: null, setSelectedConnectionId: noop, setContextMenu: noop,
    setShortcutRequestNonce: noop, setInfoNodeId: noop, setCropNodeId: noop, setMaskEditNodeId: noop, setAnnotationNodeId: noop,
    saveCanvasProject: noop, zoomToActualSize: noop, fitCanvasContent: noop, fitCanvasSelection: noop, undoCanvas: noop, redoCanvas: noop,
    cancelSelectionBox: noop, copySelectedNodes: noop, pasteCopiedNodes: () => false, restoreCopiedNodesFromText: () => false,
    shouldPreferCopiedNodes: () => false, pasteSystemClipboard: () => false, deleteNodes: noop, deleteConnection: noop,
    deselectCanvas: noop, zoomCanvasIn: noop, zoomCanvasOut: noop, autoArrangeCanvasNodes: noop, focusMode: false,
    exitFocusMode: noop, toggleFocusMode: noop, onOpenSearch: noop, beginBatchConnection: noop,
};
const noSelection = new Set<string>();
const noScriptScroll = {};
const imageFixture = (color: string, height = 400) => "data:image/svg+xml," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="${height}" viewBox="0 0 640 ${height}"><rect width="640" height="400" fill="${color}"/><circle cx="490" cy="112" r="46" fill="#ffd28f"/><path d="M0 390 210 125 385 340 490 210 640 380V400H0Z" fill="#27384e"/></svg>`,
);
const firstImage = imageFixture("#6c8cac");
const secondImage = imageFixture("#8d728e");
const imageNode: CanvasNodeData = {
    id: "sample-image", type: CanvasNodeType.Image, title: "场景参考", width: 320, height: 200,
    position: { x: 44, y: 185 },
    metadata: {
        content: firstImage,
        currentMediaVersionId: "sample-image-v1",
        mediaVersions: [
            { id: "sample-image-v1", number: 1, createdAt: "2026-01-01T00:00:00Z", source: "upload", media: { content: firstImage } },
            { id: "sample-image-v2", number: 2, createdAt: "2026-01-02T00:00:00Z", source: "generate", media: { content: secondImage } },
        ],
    },
};
const nodeToolbarActions = {
    onKeep: noop, onLeave: noop, onInfo: noop, onOpenNode: noop, onDecreaseFont: noop, onIncreaseFont: noop,
    onToggleDialog: noop, onAnnotate: noop, onGenerateImage: noop, onUpload: noop, onDownload: noop, onSaveAsset: noop,
    onMaskEdit: noop, onDecomposeLayers: noop, onEmotion: noop, onPortraitTexture: noop, onCrop: noop, onSplit: noop,
    onUpscale: noop, onSuperResolve: noop, onAngle: noop, onLighting: noop, onPanorama: noop,
    onExtractVideoFrames: noop, onExtractAudioFromVideo: noop, onTrimVideoSegments: noop, onSubtitles: noop,
    onTimeline: noop, onReversePrompt: noop, onRetry: noop, onToggleFreeResize: noop, onToggleLocked: noop, onDelete: noop,
    extractingVideoFrames: false, extractingAudio: false, trimmingVideo: false,
} satisfies Omit<ComponentProps<typeof CanvasNodeToolbar>, "node" | "viewport" | "containerRef">;
const sidePanelActions: CanvasSidePanelActions = {
    locateNode: noop,
    renameNode: noop,
    retryNode: noop,
    reloadNodeResource: noop,
    openNodeTaskDetails: noop,
    cancelNodeTask: noop,
    cancelTask: noop,
    restoreTask: async () => {},
    insertAssets: async () => [],
    uploadFiles: noop,
    addProjectChapter: noop,
    locateProjectStyle: noop,
};
function UploadableImageComposer({ node, onNodeChange, onCommand }: {
    node: CanvasNodeData;
    onNodeChange: (node: CanvasNodeData) => void;
    onCommand: (command: string) => void;
}) {
    const [nodes, setNodes] = useState([node]);
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const selectedNodeIdsRef = useRef(new Set([node.id]));
    const { imageInputRef, handleUploadRequest, handleReferenceUploadRequest, handleImageInputChange } = useCanvasUpload({
        canvasId: "workbench-fixture",
        nodesRef,
        selectedNodeIdsRef,
        getCanvasCenter: () => node.position,
        screenToCanvas: (x, y) => ({ x, y }),
        setNodes,
        setSelectedNodeIds: noop,
        setSelectedConnectionId: noop,
        setContextMenu: noop,
        setDialogNodeId: noop,
        onUploadedReference: (sourceId, targetId) => {
            if (targetId === node.id && nodesRef.current.some(item => item.id === sourceId && item.metadata?.content)) {
                onCommand("reference-uploaded");
            }
        },
    });
    useEffect(() => onNodeChange(nodes[0]), [nodes, onNodeChange]);

    return <>
        <input type="file" ref={imageInputRef} onChange={handleImageInputChange} hidden />
        <CanvasNodePromptPanel projectId="workbench-fixture" node={node} isRunning={false}
            onPromptChange={noop} onConfigChange={noop} onGenerate={noop}
            onImagePreset={(_, preset) => onCommand(preset)}
            onUploadImage={nodeId => handleUploadRequest(nodeId, undefined, true)}
            onUploadReference={handleReferenceUploadRequest} />
    </>;
}

const localPreviewKey = "image:canvas-window-a:group-preview";

type FixtureMenu = ContextMenuState & Partial<Pick<ComponentProps<typeof CanvasNodeContextMenu>, "node" | "onUngroup">>;

function FixtureToolbar({ view, selectedCount = 0, ...overrides }: Partial<React.ComponentProps<typeof CanvasToolbar>> & { view: CanvasViewControls }) {
    const theme = useCanvasThemeStore(state => state.theme);
    const [snap, setSnap] = useState(false);
    const [connections, setConnections] = useState(true);
    const [map, setMap] = useState(false);
    return <CanvasToolbar view={view} selectedCount={selectedCount} workspaceMode="professional" canvasTool="move" onToolChange={noop}
        isProjectLinked={false} canUndo={false} canRedo={false} appearance={{ mode: theme }} backgroundMode="dots"
        onAddImage={noop} onAddVideo={noop} onAddText={noop} onAddAudio={noop} onAddCharacter={noop} onChooseStyle={noop}
        onAddFolder={noop} onAddDrawing={noop} onAddExtensionNode={noop} onAddWorkflow={noop} onUndo={noop} onRedo={noop}
        onUpload={noop} onDelete={noop} onClear={noop} onDeselect={noop} onAppearanceChange={noop} onSaveAppearanceDefault={noop}
        onBackgroundModeChange={noop} snapToGrid={snap} onSnapToGridChange={setSnap} showConnections={connections}
        onShowConnectionsChange={setConnections} isMiniMapOpen={map} onMiniMapChange={setMap} onShowImageInfoChange={noop}
        onOpenMyAssets={noop} onOpenProjectCharacters={noop} onOpenGenerationHistory={noop} {...overrides} />;
}

function SelectionFixture({ openMenu }: { openMenu: (menu: FixtureMenu) => void }) {
    const resourceImages = query.has("resourceImages") ? [
        { storageKey: "resource:group-preview", content: "/api/resources/group-preview/file" },
        { storageKey: "resource:group-preview" },
        { content: "blob:expired", previewContent: secondImage },
        { content: "/api/resources/group-preview/file" },
        { storageKey: localPreviewKey, content: "blob:expired" },
    ] : [];
    const legacy = query.has("legacyStoryboard");
    const linked = query.has("linkedStoryboard");
    const [nodes, setNodes] = useState<CanvasNodeData[]>(() => {
        if (query.has("seven") || legacy || linked) {
            const shots: CanvasNodeData[] = Array.from({ length: 7 }, (_, index) => ({
                id: `n${index}`, type: CanvasNodeType.Image, title: `分镜${index + 1}.jpeg`, width: 720, height: 405,
                position: { x: (index % 3) * 744, y: Math.floor(index / 3) * 429 },
                metadata: { content: imageFixture("#447688", 360), naturalWidth: 640, naturalHeight: 360 },
            }));
            if (!legacy && !linked) return shots;
            shots.forEach((shot, index) => {
                shot.parentId = "old";
                shot.metadata = { ...shot.metadata, workflowKind: "shot", shotIndex: index + 1 };
            });
            const frame: CanvasNodeData = {
                id: "old", type: CanvasNodeType.Frame, title: "原分镜", position: { x: -24, y: -60 }, width: 2256, height: 1347,
                metadata: { workflowKind: "storyboard", workflowTitle: "分镜组", frame: { collapsed: false, expandedWidth: 2256, expandedHeight: 1347 } },
            };
            if (legacy) {
                [shots[0].position, shots[6].position] = [shots[6].position, shots[0].position];
                if (query.has("neighbors")) {
                    // 标准宫格高 1511，上下分别留 48 和 64，小于新节点默认避让距离。
                    const neighbors = [[-1619, 1511], [1515, 720]].map(([y, height], index) => ({
                        id: `neighbor-${index}`, type: CanvasNodeType.Image, title: index ? "下方素材" : "上方素材",
                        position: { x: -144, y }, width: 2600, height,
                        metadata: { content: imageFixture("#625487", height * 640 / 2600), naturalWidth: 2600, naturalHeight: height },
                    }));
                    return [...shots, frame, ...neighbors];
                }
                return [...shots, frame];
            }
            const script: CanvasNodeData = {
                id: "script", type: CanvasNodeType.Script, title: "分镜脚本", position: { x: 2500, y: 0 }, width: 640, height: 520,
                metadata: { workflowKind: "script", storyboard: {
                    rows: [createStoryboardRow(1, { id: "row1", imageNodeId: "n0" })], visibleColumns: ["shotNumber"], referenceNodeIds: ["n1"],
                } },
            };
            return [...shots, script, fitFrameToChildren(frame, shots)];
        }
        return Array.from({ length: query.has("eighteen") ? 18 : 9 }, (_, index) => ({
            id: `n${index}`, type: CanvasNodeType.Image, title: `角色 ${index + 1}`, width: 320, height: 200,
            position: { x: (index % 5) * 380, y: Math.floor(index / 5) * 300 },
            metadata: { ...(resourceImages[index] ?? { content: imageFixture("#447688") }), naturalWidth: 640, naturalHeight: 400 },
        }));
    });
    const [connections, setConnections] = useState<CanvasConnection[]>(linked ? [
        { id: "output", fromNodeId: "script", fromHandleId: "row:row1", toNodeId: "n0", relation: "storyboard-output", storyboardRowId: "row1" },
        { id: "reference", fromNodeId: "n1", toNodeId: "script", toHandleId: "storyboard:context" },
    ] : [{ id: "link", fromNodeId: "n0", toNodeId: "n1" }]);
    const [selectedNodeIds, setSelectedNodeIds] = useState(() => new Set(legacy || linked ? ["old"] : nodes.map((node) => node.id)));
    const [viewport, setViewport] = useState({ x: 50, y: 160, k: Number(query.get("selectionZoom")) || 0.6 });
    const nodesRef = useRef(nodes), connectionsRef = useRef(connections), selectedNodeIdsRef = useRef(selectedNodeIds), viewportRef = useRef(viewport);
    nodesRef.current = nodes;
    connectionsRef.current = connections;
    selectedNodeIdsRef.current = selectedNodeIds;
    const anchorRef = useRef<HTMLDivElement>(null), containerRef = useRef<HTMLDivElement>(null);
    const size = { width: innerWidth, height: innerHeight - 48 };
    const shared = { nodesRef, setNodes, selectedNodeIdsRef, setSelectedNodeIds, setDialogNodeId: noop, setSelectedConnectionId: noop, setContextMenu: noop, setToolbarNodeId: noop };
    const { fitArrangement, fitCanvasContent, getCanvasCenter, getCanvasView, captureView, revealNewNodes, focusNodeContent, restoreNodeFocus } = useCanvasViewportController({ ...shared, size, viewportRef, setViewport, containerRef });
    useCanvasKeyboard({
        ...keyboardDefaults, ...shared, enabled: query.has("mediaFocus"), exitNodeInteraction: restoreNodeFocus, fitCanvasContent,
    });
    const ops = useCanvasNodeOperations({ ...shared, fitArrangement, getCanvasView, revealNewNodes, getCanvasCenter, projectId: "selection", connectionsRef, setConnections, defaultDrawingEngine: DEFAULT_DRAWING_ENGINE, onNodesDeleted: noop });
    const editor = useCanvasNodeEditor({ ...shared, canvasId: "selection", canvasTitle: "排列测试", setHoveredNodeId: noop });
    const { selectedGroup: group, selectedNodes, selectedNodeBounds: bounds, canDetachSelection, frameChildrenById, visibleNodes } = useCanvasRenderModel({
        nodes, connections, selectedNodeIds, viewport, viewportSize: size, assets: [], addedSkills: [], collapsingBatchIds: new Set(),
        mediaPerformanceMode: "auto", hoveredNodeId: null, dragPreview: null, infoNodeId: null, maskEditNodeId: null, annotationNodeId: null,
        splitNodeId: null, upscaleNodeId: null, superResolveNodeId: null, angleNodeId: null, lightingNodeId: null, emotionNodeId: null,
        previewNodeId: null, contextMenu: null, versionCompareRootId: null, scriptEditorNodeId: null, dialogNodeId: null,
    });
    const members = group ? frameChildrenById.get(group.id) ?? [] : selectedNodes;
    Object.assign(window, { selectionState: { nodes, connections, viewport } });
    if (query.has("placement")) Object.assign(window, { captureView, revealNewNodes });
    // 此夹具没有独立的 raster 层，实时视口和 React 都把完整倍率写在 world 层。
    return <div ref={containerRef} data-canvas-multiselect={selectedNodeIds.size > 1 || undefined} style={{ ...size, position: "relative", "--canvas-live-scale": viewport.k, "--canvas-committed-scale": 1 } as React.CSSProperties}>
        <div data-canvas-world-layer style={{ transformOrigin: "0 0", transform: `translate(${viewport.x}px,${viewport.y}px) scale(${viewport.k})` }}>
            {group && <CanvasFrameNode data={group} childNodes={members} isSelected isDropTarget={false} scale={viewport.k} onMouseDown={noop}
                onContextMenu={(event, nodeId) => {
                    event.preventDefault();
                    openMenu({ type: "node", nodeId, x: event.clientX, y: event.clientY, node: group, onUngroup: ops.ungroup });
                }}
                onResize={editor.handleNodeResize} onTitleChange={editor.handleNodeTitleChange} onFolderStyleChange={noop} onToggleCollapsed={editor.toggleFrameCollapsed} />}
            <CanvasNodeActionContext.Provider value={query.has("mediaFocus") ? { openNode: (node, action) => { if (action === "focus") focusNodeContent(node); } } : {}}>
            {visibleNodes.filter((node) => node.type === CanvasNodeType.Image).map((node) => <CanvasNode key={node.id} data={node} scale={viewport.k} isSelected={selectedNodeIds.has(node.id)}
                isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false} onHoverStart={noop} onHoverEnd={noop}
                onMouseDown={(event, id) => setSelectedNodeIds(event.shiftKey ? new Set([...selectedNodeIds, id]) : new Set([id]))}
                onConnectStart={noop} onResize={noop} onContentChange={noop} onContextMenu={noop} onTitleChange={noop} />)}
            </CanvasNodeActionContext.Provider>
            {bounds && <div ref={anchorRef} style={{ position: "absolute", pointerEvents: "none", left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height }} />}
        </div>
        {query.has("placement") && <button style={{ position: "absolute", right: 10, top: 10 }} onClick={() => ops.createNode(CanvasNodeType.Image)}>新建图片</button>}
        {query.has("autoArrange") && <FixtureToolbar selectedCount={selectedNodeIds.size} view={{
            scale: viewport.k, onScaleChange: noop, onFitContent: fitCanvasContent, containerRef,
            onAutoArrange: ops.autoArrangeCanvasNodes, assistantNodeIds: nodes.map(node => node.id),
        }} />}
        {bounds && <CanvasProjectSelectionToolbar key={group?.id ?? "selection"} anchorRef={anchorRef} containerRef={containerRef} nodes={members} group={group}
            selectedVideoCount={0} mergingVideos={false} savingSelection={false} onArrange={ops.arrangeSelectedNodes} onGroup={ops.createGroup}
            onDuplicateSelection={ops.duplicateSelection} onChangeBackground={(value) => group && ops.changeGroupBackground(group.id, value)}
            onDetach={canDetachSelection ? ops.detachSelectedNodes : undefined} onOpenGroup={noop}
            onToggleGroup={() => group && editor.toggleFrameCollapsed(group.id)} onUngroup={() => group && ops.ungroup(group.id)} onFitGroup={() => group && ops.fitGroup(group)}
            onDeleteGroup={() => group && ops.deleteGroup(group)} onCreateStoryboard={ops.createStoryboardGroup} onCreateReferenceGroup={ops.createReferenceGroup}
            onBatchConnect={noop} onMergeVideos={noop} onAskAssistant={noop} onSaveSelection={group ? undefined : noop} onDownloadSelection={noop} />}
    </div>;
}

function VideoInteractionHarness() {
    const [nodes, setNodes] = useState<CanvasNodeData[]>([{
        id: "clip", title: "分镜03", type: CanvasNodeType.Video, position: { x: 240, y: 120 }, width: 480, height: 270,
        metadata: query.has("trim") ? {
            content: "/video.mp4", nodeRole: "result", resultOrigin: "derived", videoTrimSourceNodeId: "parent", status: "success",
        } : {
            content: "/video.mp4", nodeRole: "result", resultOrigin: "upload", composerContent: "镜头拉远",
            // 旧画布从上传的 V4 切回生成的 V3 后，节点仍带着 V4 的来源。
            currentMediaVersionId: "v3",
            mediaVersions: [
                { id: "v3", number: 3, createdAt: "2026-01-03", source: "generate", media: { content: "/video.mp4" } },
                { id: "v4", number: 4, createdAt: "2026-01-04", source: "upload", media: { content: "/other.mp4" } },
            ],
        },
    }]);
    const [selected, setSelected] = useState(new Set<string>());
    const [mediaActive, setMediaActive] = useState(false);
    const [panelOpen, setPanelOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const nodesRef = useRef(nodes);
    const selectedNodeIdsRef = useRef(selected);
    const historyPausedRef = useRef(false);
    const viewportRef = useRef({ x: 0, y: 0, k: 1 });
    nodesRef.current = nodes;
    selectedNodeIdsRef.current = selected;
    const ctrl = useCanvasSelectionController({
        containerRef, nodesRef, viewportRef, selectedNodeIdsRef, historyPausedRef, setNodes, setSelectedNodeIds: setSelected,
        screenToCanvas: (x, y) => ({ x, y }), setSelectedConnectionId: noop, cancelPendingConnectionCreate: noop,
        onCanvasSelectionStart: noop, onNodeInteractionStart: noop, onDeselect: () => setPanelOpen(false),
        onNodeClick: node => setPanelOpen(canOpenCanvasNodePromptPanel(node)),
    });
    useCanvasKeyboard({
        ...keyboardDefaults, nodesRef, selectedNodeIdsRef, setSelectedNodeIds: setSelected,
        deleteNodes: ids => setNodes(current => current.filter(node => !ids.has(node.id))),
    });
    const node = nodes[0];
    if (!node) return null;
    return <div className="canvas-workbench-theme absolute inset-0">
        <InfiniteCanvas containerRef={containerRef} viewport={viewportRef.current} onViewportChange={noop} onCanvasDeselect={ctrl.deselectCanvas}>
            <CanvasNode data={node} scale={1} isSelected={selected.has(node.id)} isRelated={false} isFocusRelated={false} isConnectionTarget={false}
                mediaActive={mediaActive} onMediaPlayRequest={() => setMediaActive(true)} onMouseDown={ctrl.handleNodeMouseDown}
                onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop} onResize={noop} onContentChange={noop} onContextMenu={noop} onTitleChange={noop} />
        </InfiniteCanvas>
        {panelOpen && <CanvasNodePanelOverlay node={node} viewport={viewportRef.current} containerRef={containerRef} keepBelowNode>
            <CanvasNodePromptPanel projectId="workbench-fixture" node={node} isRunning={false} onPromptChange={noop} onGenerate={noop} onConfigChange={noop} />
        </CanvasNodePanelOverlay>}
    </div>;
}

function DocumentHarness() {
    const source = "# 晨光\n\n## 分镜 01 · 开场\n\n**图片提示词：** 阳光\n\n" + "窗前的树叶。\n\n".repeat(30) + "## 分镜 02 · 收尾\n\n**视频提示词：** 镜头拉远";
    const [nodes, setNodes] = useState<CanvasNodeData[]>([
        { id: "doc", type: CanvasNodeType.Markdown, title: "原稿", width: query.has("large") ? 1629 : 440, height: query.has("large") ? 1313 : 280, position: { x: 120, y: 120 },
            metadata: { locked: query.has("locked"), content: source, prompt: source } },
        { ...imageNode, id: "image", title: "分镜1.jpeg" },
        { ...imageNode, id: "video", title: "分镜02 · 收尾", type: CanvasNodeType.Video, metadata: { prompt: "原视频提示词" } },
    ]);
    const [selected, setSelected] = useState(new Set<string>());
    const [reading, setReading] = useState(false);
    const [toolbarNodeId, setToolbarNodeId] = useState<string | null>(null);
    const scrollPositions = useRef(new Map<string, number>());
    const selectedNodeIdsRef = useRef(selected);
    const containerRef = useRef<HTMLDivElement>(null);
    const nodesRef = useRef(nodes);
    const historyPausedRef = useRef(false);
    const scale = query.has("small") ? 0.21 : 1;
    const viewportRef = useRef({ x: 0, y: 0, k: scale });
    nodesRef.current = nodes;
    selectedNodeIdsRef.current = selected;
    const props = { nodesRef, viewportRef, setNodes, setSelectedNodeIds: setSelected, setSelectedConnectionId: noop, screenToCanvas: (x: number, y: number) => ({ x: x / scale, y: y / scale }) };
    const editor = useCanvasNodeEditor({ ...props, canvasId: "doc", canvasTitle: "原稿", setDialogNodeId: noop, setToolbarNodeId: noop, setHoveredNodeId: noop });
    const ctrl = useCanvasSelectionController({ ...props, containerRef, selectedNodeIdsRef, historyPausedRef, cancelPendingConnectionCreate: noop,
        onCanvasSelectionStart: noop, onNodeInteractionStart: noop, onNodeClick: noop, onDeselect: noop });
    const hover = useCanvasNodeToolbarHover({ nodeDraggingRef: ctrl.nodeDraggingRef, nodeImageSettingsOpen: false, setHoveredNodeId: noop, setToolbarNodeId });
    const doc = nodes[0];
    const readOnly = query.has("readonly");
    const showToolbar = readOnly ? toolbarNodeId === doc.id : selected.has(doc.id);
    const openNode: ComponentProps<typeof CanvasNodeToolbar>["onOpenNode"] = (_, action) => setReading(action === "reader");
    return <div ref={containerRef} className="canvas-workbench-theme absolute inset-0" data-canvas-readonly={readOnly}>
        <div className="canvas-world-layer" style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }}>
            <CanvasNodeActionContext.Provider value={{ openNode }}>
                <CanvasNode data={doc} scale={scale} isSelected={selected.has(doc.id)} isRelated={false} isFocusRelated={false} isConnectionTarget={false}
                    readOnly={readOnly} dragOffset={ctrl.dragPreview ?? undefined} onMouseDown={ctrl.handleNodeMouseDown} onHoverStart={hover.handleCanvasNodeHoverStart} onHoverEnd={hover.handleCanvasNodeHoverEnd}
                    onConnectStart={noop} onResize={noop} onContentChange={noop} onContextMenu={noop} onTitleChange={noop} />
            </CanvasNodeActionContext.Provider>
        </div>
        <CanvasNodeToolbar {...nodeToolbarActions} node={showToolbar && !ctrl.dragPreview ? doc : null} viewport={viewportRef.current} containerRef={containerRef}
            onKeep={hover.keepNodeToolbar} onLeave={hover.hideNodeToolbar} readOnly={readOnly} onOpenNode={openNode} />
        {reading && <CanvasDocumentReader node={doc} source={doc.metadata!.content!} readOnly={readOnly || Boolean(doc.metadata?.locked)}
            scrollPositions={scrollPositions.current} onClose={() => setReading(false)}
            onSave={content => editor.handleNodeContentChange(doc.id, content)} />}
        <output hidden id="doc-result">{JSON.stringify({ position: doc.position, content: doc.metadata?.content, prompt: doc.metadata?.prompt, video: nodes[2].metadata?.prompt, count: nodes.length })}</output>
    </div>;
}

function Harness() {
    useCanvasThemeScope();
    const theme = useCanvasThemeStore(state => state.theme);
    const [open, setOpen] = useState(!query.has("empty"));
    const [dockable, setDockable] = useState(window.innerWidth >= 1050);
    const [width, setWidth] = useState(400);
    const [draft, setDraft] = useState("");
    const [created, setCreated] = useState("");
    const [addSlot, setAddSlot] = useState<HTMLDivElement | null>(null);
    const [styleOpen, setStyleOpen] = useState(false);
    const [characterEditor, setCharacterEditor] = useState<"add" | "edit">();
    const [character, setCharacter] = useState<CanvasNodeData>();
    const openCharacterEditor = () => setCharacterEditor("add");
    const saveCharacter = async ({ name, ...definition }: CanvasCharacterCardFields, file: File | null | undefined) => {
        const image = file ? await uploadImage(file) : undefined;
        setCharacter({ id: "manual-character", type: CanvasNodeType.Text, title: name, width: 320, height: 260,
            position: { x: 250, y: 150 }, metadata: { workflowKind: "character", characterDefinition: definition, content: compileCharacterReferencePrompt(name, definition),
                characterImage: image ? { storageKey: image.storageKey, mimeType: image.mimeType } : file === undefined ? character?.metadata?.characterImage : undefined } });
        setCharacterEditor(undefined);
    };
    const [contextMenu, setContextMenu] = useState<FixtureMenu | null>(null);
    const [canvasTool, setCanvasTool] = useState<"move" | "box-select">("move");
    const [sidePanel, setSidePanel] = useState<CanvasSidePanelId | null>(null);
    const [showMediaVersions, setShowMediaVersions] = useState(query.has("versions"));
    const containerRef = useRef<HTMLDivElement>(null);
    const [viewport, setViewport] = useState({ x: 0, y: 0, k: 1 });
    const blankImage = query.has("blank-image");
    const hasImage = query.has("image") || blankImage;
    const hasVideo = query.has("video");
    const hasNode = query.has("nodes") || hasImage || hasVideo;
    const [node, setNode] = useState<CanvasNodeData>(() => {
        if (hasVideo) return { ...imageNode, type: CanvasNodeType.Video, id: "sample-video", metadata: { content: "video.mp4" } };
        if (hasImage) return blankImage ? { ...imageNode, metadata: {} } : imageNode;
        return { id: "sample-text", type: CanvasNodeType.Text, title: "故事梗概", width: 320, height: 200, position: { x: 100, y: 160 }, metadata: { content: "在这里继续创作。", workflowKind: "story_input" } };
    });
    const connectionNodesRef = useRef([node]);
    connectionNodesRef.current = [node];
    const [shortcutRequestNonce, setShortcutRequestNonce] = useState(0);
    useCanvasKeyboard({ ...keyboardDefaults, enabled: query.has("shortcuts"), setShortcutRequestNonce,
        nodesRef: connectionNodesRef, selectedNodeIdsRef: { current: noSelection }, setSelectedNodeIds: noop });
    const connectionsRef = useRef<CanvasConnection[]>([]);
    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const bounds = containerRef.current?.getBoundingClientRect();
        const { x, y, k } = viewportRef.current;
        return { x: (clientX - (bounds?.left ?? 0) - x) / k, y: (clientY - (bounds?.top ?? 0) - y) / k };
    }, []);
    const connectionController = useCanvasConnectionController({
        projectId: "workbench-fixture",
        config: useConfigStore(state => state.config),
        defaultDrawingEngine: DEFAULT_DRAWING_ENGINE,
        nodesRef: connectionNodesRef,
        connectionsRef,
        viewportRef,
        scriptScrollTopById: noScriptScroll,
        screenToCanvas,
        setNodes: noop,
        setConnections: noop,
        setSelectedNodeIds: noop,
        setSelectedConnectionId: noop,
        setContextMenu,
        setDialogNodeId: noop,
        setDrawingNodeId: noop,
    });
    const { pendingConnectionCreate } = connectionController;
    useEffect(() => {
        const update = () => setDockable(window.innerWidth >= 1050);
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, []);
    useEffect(() => { document.documentElement.classList.toggle("dark", theme === "dark"); }, [theme]);
    Object.assign(window, { canvasWorkbenchFixture: {
        setActiveUserScope,
        setTheme: useCanvasThemeStore.getState().setTheme,
        setOpen,
        getPreference: () => ({ mode: useCanvasAssistantWindowStore.getState().mode, rect: useCanvasAssistantWindowStore.getState().rect }),
        setAssistantRect: useCanvasAssistantWindowStore.getState().setRect,
        getViewport: () => viewport,
        setViewport,
    } });
    const emptyState = query.has("selection") ? null : <CanvasFreeformEmptyState />;
    const nodeContent = <CanvasNode data={node} scale={viewport.k} isSelected isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false} readOnly={query.has("readonly")} onMouseDown={noop} onHoverStart={noop} onHoverEnd={noop} onConnectStart={connectionController.handleConnectStart} onConnectionRailActivate={connectionController.handleConnectionRailActivate} openConnectionRail={pendingConnectionCreate?.quick ? pendingConnectionCreate.connection.handleType : undefined} onResize={noop} onContentChange={noop} onContextMenu={noop} onTitleChange={(_, title) => setNode(value => ({ ...value, title }))} renderNodeContent={hasImage ? undefined : () => <p style={{ padding: 16 }}>{node.metadata?.content}</p>} />;
    return <MemoryRouter><ConfigProvider theme={getAntThemeConfig(theme === "dark")}><App>
        <div id="outside-canvas" className="app-user-workspace" style={{ height: 48 }}>工作台样式探针 <output aria-label="已执行命令">{created}</output></div>
        <main className="canvas-workbench-theme" data-canvas-theme={theme} data-canvas-occlusion-root style={{ ...(theme === "dark" ? darkCanvasWorkbenchColors : undefined), position: "relative", display: "flex", height: "calc(100vh - 48px)", overflow: "hidden", background: canvasThemes[theme].canvas.background }}>
            <CanvasOverlayLayerProvider>
                <div data-canvas-editor style={{ position: "relative", flex: 1, minWidth: 0 }}>
                    {query.has("selection") && <SelectionFixture openMenu={setContextMenu} />}
                    {query.has("chrome") ? <>
                        <CanvasTopBar workspaceView="workflow" onWorkspaceViewChange={noop} title="未命名工作区" titleDraft="未命名工作区" isTitleEditing={false} onTitleDraftChange={noop} onStartTitleEditing={noop} onFinishTitleEditing={noop} onCancelTitleEditing={noop} canUndo={false} canRedo={false} onCreateCanvas={noop} onSave={noop} onForceSave={noop} onImportImage={noop} onImportLibTV={noop} onImportTapNow={noop} onUndo={noop} onRedo={noop} mediaPerformanceMode="auto" onMediaPerformanceModeChange={noop} onOpenSearch={noop} onEnterFocusMode={noop} localOnly />
                        <FixtureToolbar addSlot={addSlot} canvasTool={canvasTool} onToolChange={setCanvasTool} readOnly={query.has("readonly")}
                            onAddImage={() => setCreated("image")} onAddVideo={() => setCreated("video")} onAddText={() => setCreated("text")}
                            onAddAudio={() => setCreated("audio")} onAddCharacter={openCharacterEditor}
                            view={{ scale: viewport.k, containerRef, onScaleChange: k => setViewport(value => ({ ...value, k })),
                                onFitContent: noop, onAutoArrange: query.has("readonly") ? undefined : noop }} />
                        <CanvasSidePanels addSlotRef={setAddSlot} onChooseStyle={() => setStyleOpen(true)} panel={sidePanel} onPanelChange={setSidePanel} compact={false} theme={theme} projectId="workbench-fixture" nodes={[]} selectedNodeIds={noSelection} activeTasks={[]} personalAssets={[]} readOnly={query.has("readonly")} actions={sidePanelActions} onToggleVersions={() => setCreated("canvas-versions")} shortcutRequestNonce={shortcutRequestNonce} />
                        {styleOpen && <CanvasStylePickerModal open onClose={() => setStyleOpen(false)} onSelect={preset => { setCreated(preset.title); setStyleOpen(false); }} />}
                    </> : null}
                    {query.has("chrome") ? <InfiniteCanvas
                        containerRef={containerRef}
                        viewport={viewport}
                        appearance={{ mode: theme }}
                        backgroundMode="dots"
                        onViewportChange={setViewport}
                        boxSelectEnabled={canvasTool === "box-select"}
                        graphicsLayer={hasNode || character ? undefined : emptyState}
                        onCanvasDoubleClick={({ clientX: x, clientY: y }) => setContextMenu({ type: "canvas", x, y, position: { x, y }, createOpen: true })}
                    >
                        {hasNode ? nodeContent : null}
                        {character ? <CanvasNode data={character} scale={viewport.k} isSelected isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false} readOnly={false} onMouseDown={noop} onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop} onResize={noop} onContentChange={noop} onContextMenu={noop} onOpenTextEditor={() => setCharacterEditor("edit")} /> : null}
                    </InfiniteCanvas> : hasNode ? nodeContent : emptyState}
                    {pendingConnectionCreate && <CanvasConnectionCreateMenu
                        pending={pendingConnectionCreate}
                        viewport={viewport}
                        viewportSize={{ width: containerRef.current?.clientWidth ?? window.innerWidth, height: containerRef.current?.clientHeight ?? window.innerHeight }}
                        containerRef={containerRef}
                        getDisabledReason={type => connectionController.getConnectionCreateDisabledReason(type, pendingConnectionCreate)}
                        onCreate={type => setCreated(type)}
                        onClose={connectionController.cancelPendingConnectionCreate}
                    />}
                    {hasImage || hasVideo ? <>
                        <CanvasNodeToolbar {...nodeToolbarActions} node={node} viewport={viewport} containerRef={containerRef} promptPanelNodeId={query.has("composer") ? node.id : undefined}
                            onOpenNode={(target, action) => setCreated(`${action}:${target.id}`)} onImagePreset={(_, preset) => setCreated(preset)} onOpenVersions={() => setShowMediaVersions(true)} onSplit={(_, { rows, columns }) => setCreated(`${rows}x${columns}`)} />
                        {query.has("composer") ? (
                            <CanvasNodePanelOverlay node={node} viewport={viewport} containerRef={containerRef} panelWidth={668} panelHeight={236} allowOverflow avoidBottomDock>
                                {blankImage ? <UploadableImageComposer node={node} onNodeChange={setNode} onCommand={setCreated} /> : (
                                    <CanvasNodePromptPanel projectId="workbench-fixture" node={node} isRunning={false} onGenerate={noop}
                                        onPromptChange={(_, composerContent) => setNode(current => ({ ...current, metadata: { ...current.metadata, composerContent } }))}
                                        onConfigChange={(_, patch) => setNode(current => ({ ...current, metadata: { ...current.metadata, ...patch } }))}
                                        onChooseStyle={() => setStyleOpen(true)} onImagePreset={(_, preset) => setCreated(preset)} />
                                )}
                            </CanvasNodePanelOverlay>
                        ) : null}
                    </> : null}
                    <CanvasMediaVersionModal node={showMediaVersions ? imageNode : null} onClose={() => setShowMediaVersions(false)} onAdopt={async () => true} onExtract={async () => true} onDelete={() => true} />
                    {contextMenu ? <CanvasNodeContextMenu
                        menu={contextMenu}
                        node={contextMenu.node}
                        onUngroup={contextMenu.onUngroup ?? noop}
                        onClose={() => setContextMenu(null)}
                        onAddNode={setCreated}
                        canUndo={false}
                        canRedo={false}
                        canPaste={false}
                        onAddFolder={noop}
                        onChooseStyle={noop}
                        onUpload={noop}
                        onOpenAssets={noop}
                        onOpenProjectCharacters={noop}
                        onAddCharacter={openCharacterEditor}
                        onOpenGenerationHistory={noop}
                        onUndo={noop}
                        onRedo={noop}
                        onPaste={noop}
                        onCopyNode={noop}
                        onCreateGenerationCopy={noop}
                        onDuplicate={noop}
                        onDelete={noop}
                        onSaveAsset={noop}
                        onViewMedia={noop}
                        onEditText={noop}
                        onOpenDrawing={noop}
                        onGenerateImage={noop}
                        onCopyContent={noop}
                        onCopyMediaUrl={noop}
                        onUploadToArkPrivateAsset={noop}
                        onSetAssetCategory={noop}
                        onToggleFrame={noop}
                    /> : null}
                    {characterEditor ? <CanvasCharacterCardEditor node={characterEditor === "edit" ? character : undefined} onClose={() => setCharacterEditor(undefined)} onSave={saveCharacter} /> : null}
                    {query.has("chrome") ? <CanvasAssistantLauncher hidden={open} onOpen={() => setOpen(true)} /> : null}
                </div>
                <CanvasAssistantWindow open={open} dockable={dockable} width={width} onWidthChange={next => setWidth(Math.max(320, Math.min(560, next)))} onClose={() => setOpen(false)}>
                    {(controls, onHeaderPointerDown) => <div className="canvas-assistant-panel">
                        <header className="canvas-assistant-header" onPointerDown={onHeaderPointerDown}><h2 className="canvas-assistant-heading">画布助手</h2>{controls}<Button aria-label="关闭画布助手" onClick={() => setOpen(false)}>关闭</Button></header>
                        <div className="canvas-assistant-log"><p>让助手辅助你的创作</p><p>这份夹具验证窗口和内容状态，不调用模型。</p></div>
                        <div className="canvas-assistant-composer canvas-assistant-composer-chat">
                            <div className="canvas-assistant-input"><textarea aria-label="创作草稿" value={draft} onChange={event => setDraft(event.target.value)} style={{ width: "100%", minHeight: 80, color: "inherit", background: "transparent" }} /></div>
                            <div className="canvas-assistant-composer-footer">
                                <div className="canvas-assistant-composer-settings">
                                    <div className="canvas-assistant-composer-tools"><Button aria-label="添加参考素材" /></div>
                                    <span className="canvas-assistant-model">模型</span>
                                    <span className="canvas-assistant-permission">当前画布</span>
                                </div>
                                <div className="canvas-assistant-composer-actions"><Button aria-label="发送" /></div>
                            </div>
                        </div>
                    </div>}
                </CanvasAssistantWindow>
            </CanvasOverlayLayerProvider>
        </main>
    </App></ConfigProvider></MemoryRouter>;
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
if (query.has("resourceImages")) {
    const svg = decodeURIComponent(firstImage.slice(firstImage.indexOf(",") + 1));
    await setImageBlob(localPreviewKey, new Blob([svg], { type: "image/svg+xml" }));
}
createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}>{query.has("document") || query.has("video-interaction") ? (
        <MemoryRouter><App>{query.has("video-interaction") ? <VideoInteractionHarness /> : <DocumentHarness />}</App></MemoryRouter>
    ) : <Harness />}</QueryClientProvider>,
);
