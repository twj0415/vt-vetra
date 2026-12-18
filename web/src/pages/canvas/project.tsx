import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { CanvasAssistantSidebar } from "./canvas-assistant-sidebar";
import { CanvasAssistantLauncher } from "./canvas-assistant-launcher";
import { useCanvasAssistantWindowStore } from "@/stores/canvas/use-canvas-assistant-window-store";
import "./canvas-workbench.css";
import { assistantNodeTargets, highlightAssistantNodes } from "./canvas-assistant-highlight";
import { assistantChangedNodeIds } from "./canvas-assistant-copy";
import { useCanvasAssistant, useCanvasAssistantDockable } from "./use-canvas-assistant";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, MouseEvent as ReactMouseEvent, SetStateAction } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { appHref } from "@/lib/app-routing";
import { isWebsiteDemoMode, workspaceCapabilities } from "@/services/workspace-mode";
import { queryGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { getActiveUserScope, scopedLocalStorage } from "@/lib/user-scope";
import { assertUserScope, captureUserScope, isUserScopeAbandonedError, userScopeMatches, type CapturedUserScope } from "@/lib/user-scope-guard";
import { resourceFileUrl, resourceIdFromStorageKey, syncResourceToArkPrivateAsset } from "@/services/api/resources";
import { uploadImage } from "@/services/image-storage";
import { imageMetadata } from "@/lib/canvas/canvas-generation-task-sync";
import { isCanvasImageSourceNode } from "@/lib/canvas/canvas-image-source";
import { canOpenCanvasNodePromptPanel, isCanvasCharacterCard, isManualCanvasCharacterCard } from "@/lib/canvas/canvas-node-semantics";
import { isNodeHiddenByCollapsedFrame } from "@/lib/canvas/canvas-frame";
import { isHiddenBatchChild } from "@/lib/canvas/canvas-project-domain";
import copyToClipboard from "copy-to-clipboard";
import { nanoid } from "nanoid";
import { canvasAppearanceBaseTheme, canvasAppearanceForTheme, DEFAULT_CANVAS_BACKGROUND_MODE, normalizeCanvasAppearance, resolveCanvasAppearance, writeCanvasAppearanceDefault, type CanvasAppearance } from "@/lib/canvas/canvas-appearance";
import { canvasThemes, darkCanvasWorkbenchColors, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { persistCanvasMediaPerformanceMode, readCanvasMediaPerformanceMode } from "@/lib/canvas/canvas-performance-mode";
import { filterCanvasDisplayConnections } from "@/lib/canvas/canvas-connection-visibility";
import { summarizeCanvasContext } from "@/lib/canvas/canvas-context-summary";
import { DEFAULT_DRAWING_ENGINE } from "@/lib/canvas/canvas-drawing-engine";
import { useAssetStore } from "@/stores/use-asset-store";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { canvasAssetSaveFilter, ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import { useCanvasSurface, useCanvasThemeStore, useCanvasThemeScope } from "@/stores/canvas/use-canvas-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { App, Button } from "antd";
import { ArrowLeftRight } from "lucide-react";
import { AppModal, appConfirm } from "@/components/ui/product/app-modal";
import { CanvasDeleteConfirmation } from "@/components/canvas/canvas-delete-confirmation";
import { CanvasConfigComposer } from "@/components/canvas/canvas-config-composer";
import { CanvasConfigNodePanel } from "@/components/canvas/canvas-config-node-panel";
import { CanvasSidePanels } from "@/components/canvas/panels/canvas-side-panels";
import type { CanvasSidePanelActions } from "@/components/canvas/panels/canvas-side-panel-types";
import { assertCanvasGenerationHistoryTaskForInsert } from "@/lib/canvas/canvas-generation-history";
import { compileCharacterReferencePrompt } from "@/lib/canvas/canvas-character-reference";
import { refreshCanvasAudioDurations } from "@/lib/canvas/canvas-node-asset";
import { CanvasNodeToolbar } from "@/components/canvas/canvas-node-toolbar";
import { CanvasVideoInlineTrimOverlay } from "@/components/canvas/canvas-video-inline-trim";
import { syncNodeSubtitlesToTimeline } from "@/lib/timeline/timeline-build";
import { CanvasNodeAnglePanel } from "@/components/canvas/canvas-node-angle-dialog";
import { CanvasNodeLightingPanel } from "@/components/canvas/canvas-node-lighting-dialog";
import { CanvasFileDropOverlay } from "@/components/canvas/canvas-file-drop-overlay";
import { InfiniteCanvas } from "@/components/canvas/infinite-canvas";
import { Minimap } from "@/components/canvas/canvas-mini-map";
import { CanvasNodePromptPanel } from "@/components/canvas/canvas-node-prompt-panel";
import { CanvasToolbar } from "@/components/canvas/canvas-toolbar";
import { CanvasScriptNodeContent } from "@/components/canvas/canvas-script-node";
import { CanvasBatchTableNodeContent } from "@/components/canvas/canvas-batch-table-node";
import { storyboardMinNodeHeight } from "@/lib/canvas/canvas-storyboard-layout";
import { findStoryboardAssetReferences, storyboardComposerContent } from "@/lib/canvas/canvas-storyboard-materializer";
import { storyboardPromptTemplateMetadata } from "@/lib/canvas/canvas-project-domain";
import { useFocusMode } from "@/hooks/use-focus-mode";
import { connectCanvasTextMention } from "@/lib/canvas/canvas-text-mention";
import { writeCanvasNodePrompt } from "@/lib/canvas/canvas-node-prompt";
import { uploadNodeType } from "@/lib/canvas/canvas-file-upload";
import { assignVideoFrame, videoFramePair, type VideoFrameRole } from "@/lib/video-mode";
import type { VideoMaterialActions } from "@/components/video-mode-picker";
import type { InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import {
    applyCanvasConnectionPromptSync,
    buildCanvasAgentMentionReferences,
    buildCanvasNodeMentionReferenceMap,
    buildCanvasResourceReferences,
    getContextResourceNodes,
    reorderCanvasResourceConnections,
    replaceCanvasReferenceMentions,
    type CanvasResourceReference,
} from "@/lib/canvas/canvas-resource-references";
import { CanvasConnectionCreateMenu, CanvasNodePanelOverlay } from "@/components/canvas/canvas-workspace-overlays";
import { CanvasOverlayLayerProvider } from "@/components/canvas/canvas-overlay-layer";
import { CanvasLeaferGraphicsLayer } from "@/components/canvas/canvas-leafer-graphics-layer";
import { CanvasConnectionDrafts } from "@/components/canvas/canvas-connection-drafts";
import { CanvasFreeformEmptyState, CanvasLinkedProjectEmptyState, CanvasStoryInputNodeContent, CanvasStylePlaceholderNodeContent } from "@/components/canvas/canvas-empty-state";
import { getInputSummary } from "@/lib/canvas/canvas-project-domain";
import { canvasWorkspaceProjectId, listCanvasWorkspaceProjectCanvases } from "@/lib/canvas/canvas-workspace-project";
import { deleteWorkspaceCanvasProjects } from "@/services/workspace-project-repository";
import { stampCanvasNodeChanges } from "@/lib/canvas/canvas-node-timestamps";
import { batchSourceRestriction } from "@/lib/canvas/canvas-batch-connection";
import { deriveStoryboardPipelineProgress } from "@/lib/canvas/canvas-storyboard-progress";
import { CanvasSyncStatus } from "./canvas-sync-status";
import { CanvasVersionHistory, useCanvasVersionHistory } from "./canvas-version-history";
import { CanvasVersionPreview } from "./canvas-version-preview";
import { CanvasTopBar } from "./canvas-project-top-bar";
import { CanvasFocusModeBar } from "@/components/canvas/canvas-focus-mode-bar";
import { CanvasProjectContextMenu } from "./canvas-project-context-menu";
import { CanvasProjectEditorDialogs } from "./canvas-project-editor-dialogs";
import { CanvasDocumentReader } from "@/components/canvas/canvas-document-reader";
import { CanvasExpandedNode } from "@/components/canvas/canvas-expanded-node";
import { canvasDocumentSource } from "@/lib/canvas/canvas-document-source";
import type { NodeOpenAction } from "@/lib/canvas/node-registry";
import { CanvasCharacterCardEditor, type CanvasCharacterCardFields } from "./canvas-character-card-editor";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import { CanvasProjectSelectionToolbar } from "./canvas-project-selection-toolbar";
import { CanvasProjectWorldLayers } from "./canvas-project-world-layers";
import { CanvasProjectConnections } from "./canvas-project-connections";
import { CanvasNodeActionContext, type CanvasNodeActionContextValue } from "@/components/canvas/canvas-node-action-context";
import { bringCanvasNodeToFront, type CanvasNodeStackOrder } from "@/lib/canvas/canvas-node-stack-order";
import { CanvasNodeGraphContext, type CanvasNodeGraphContextValue } from "@/components/canvas/canvas-node-graph-context";
import { CanvasRefreshShell } from "./canvas-refresh-shell";
import type { CanvasImageEmotionPayload } from "@/components/canvas/canvas-node-emotion-panel";
import { CanvasEmotionWorkspace } from "@/components/canvas/canvas-emotion-workspace";
import { removeCanvasDrawing } from "@/lib/canvas/canvas-drawing-storage";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import { persistCanvasTimeline, refreshLocalCanvasProjectIfChanged } from "@/services/local-workspace-repository";
import { subscribeCanvasProjectUpdates } from "@/services/api/canvas-project-events";
import { CanvasUploadModal } from "@/components/canvas/canvas-upload-modal";
import { CanvasMediaVersionModal } from "@/components/canvas/canvas-media-version-modal";
import { syncLocalCanvasSnapshot } from "@/services/local-workspace-sync";
import { registerDesktopUpdatePreparation } from "@/services/desktop-update-preparation";
import { isNativeDesktopRuntime } from "@/lib/runtime-mode";
import { useCanvasConnectionController } from "./use-canvas-connection-controller";
import { useCanvasActiveTasks } from "./use-canvas-active-tasks";
import { useCanvasStyleWorkflow } from "./use-canvas-style-workflow";
import { useCanvasHistory } from "./use-canvas-history";
import { useCanvasKeyboard } from "./use-canvas-keyboard";
import { useCanvasMediaTools } from "./use-canvas-media-tools";
import { useCanvasMediaVersions } from "./use-canvas-media-versions";
import { getErrorMessage } from "@/lib/errors";
import { DEFAULT_NAMES } from "@/constants/default-names";
import { STORAGE_KEYS } from "@/constants/storage-keys";
import { canvasPath, ROUTES, settingsPath } from "@/constants/routes";
const ImageLayersDialog = lazy(() => import("@/components/image-layers/image-layers-dialog"));
import { useCanvasNodeEditor } from "./use-canvas-node-editor";
import { useCanvasImageWheelResize } from "./use-canvas-image-wheel-resize";
import { canDownloadCanvasNodeMedia } from "@/lib/canvas/canvas-media-download";
import { useCanvasNodeOperations } from "./use-canvas-node-operations";
import { useCanvasProjectLifecycle } from "./use-canvas-project-lifecycle";
import { useCanvasRenderModel } from "./use-canvas-render-model";
import { useCanvasSelectionController } from "./use-canvas-selection-controller";
import { useCanvasSidePanel } from "./use-canvas-side-panel";
import { useCanvasUpload } from "./use-canvas-upload";
import { useCanvasTimelineAssetInsert } from "./use-canvas-timeline-asset-insert";
import { useCanvasViewportController } from "./use-canvas-viewport-controller";
import { copyImageToSystemClipboard } from "./canvas-project-clipboard";
import { canvasNodeRetryPlan } from "./canvas-generation-orchestration";
import { linkedFolderPresentation } from "./canvas-resource-handoff-plan";
import { useCanvasAssistantProposal } from "./use-canvas-assistant-proposal";
import { useCanvasGenerationOrchestration } from "./use-canvas-generation-orchestration";
import { useCanvasNodeContent } from "./use-canvas-node-content";
import { useCanvasPointerSelectionChrome, useCanvasNodeToolbarHover } from "./use-canvas-pointer-chrome";
import { useCanvasProjectDialogs } from "./use-canvas-project-dialogs";
import { useCanvasResourceHandoff } from "./use-canvas-resource-handoff";
import {
    CanvasNodeType,
    type CanvasAssistantSession,
    type CanvasConnection,
    type CanvasNodeData,
    type CanvasNodeMetadata,
    type CanvasMediaPerformanceMode,
    type StoryboardShotCount,
    type StoryboardShotDuration,
    type CanvasWorkspaceMode,
    type CanvasToolMode,
    type ContextMenuState,
    type Position,
    type ViewportTransform,
} from "@/types/canvas";
import { ART_CRITIQUE_NODE_TYPE } from "@/lib/art-critique/contracts";

const EMPTY_RESOURCE_REFERENCES: CanvasResourceReference[] = [];

function isCanvasTextEditingTarget(target: EventTarget | null) {
    return target instanceof Element && Boolean(target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])"));
}

function visibleGenerationBatch(node: CanvasNodeData) {
    const batches = node.metadata?.generationBatches || [];
    for (let index = batches.length - 1; index >= 0; index -= 1) {
        if (batches[index].status === "queued" || batches[index].status === "running") return batches[index];
    }
    return batches.at(-1);
}

export default function CanvasPage() {
    useCanvasThemeScope();
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    if (!mounted) return <CanvasRefreshShell />;

    return <InfiniteCanvasPage />;
}

function InfiniteCanvasPage() {
    // 命令式确认必须走 App.useApp().modal；静态 Modal.confirm 拿不到主题和 App 上下文。
    const { message, modal } = App.useApp();
    const params = useParams<{ id: string }>();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const projectId = params.id || "";
    const readOnly = searchParams.get("readonly") === "1" || searchParams.get("mode") === "readonly";
    const canvasStorageScope = getActiveUserScope();
    const canvasCapturedScope = captureUserScope();
    const containerRef = useRef<HTMLDivElement>(null);
    const didInitialCenterRef = useRef(false);

    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const assets = usePersonalAssetLibrary();
    const assetsHydrated = useAssetStore((state) => state.hydrated);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const colorTheme = useCanvasThemeStore((state) => state.theme);
    const setTheme = useCanvasThemeStore((state) => state.setTheme);
    const theme = canvasThemes[colorTheme];
    const defaultDrawingEngine = DEFAULT_DRAWING_ENGINE;
    const shortDramaEnabled = useUserStore((state) => state.features.shortDramaEnabled);
    const storageMode = useUserStore((state) => state.storageMode);
    const user = useUserStore((state) => state.user);
    const localOnly = workspaceCapabilities().local || import.meta.env.VITE_CANVAS_LOCAL_MODE !== "false";
    const importCanvasProject = useCanvasStore((state) => state.importProject);
    const storedCanvasProjects = useCanvasStore((state) => state.projects);
    const workspaceCanvases = useMemo(
        () => listCanvasWorkspaceProjectCanvases(storedCanvasProjects, projectId),
        [projectId, storedCanvasProjects],
    );
    const workspaceProject = workspaceCanvases[0] || null;
    // 项目库仍保留“未命名项目”，画布顶栏和助手窗口把它显示成“未命名工作区”。
    const workspaceTitle = workspaceProject?.title && workspaceProject.title !== DEFAULT_NAMES.project ? workspaceProject.title : DEFAULT_NAMES.workspace;
    const canvasProjects = useMemo(
        () => workspaceCanvases.map((project, index) => ({
            id: project.id,
            title: project.canvasTitle?.trim() || `画布 ${index + 1}`,
        })),
        [workspaceCanvases],
    );
    const nodesRef = useRef<CanvasNodeData[]>([]);
    const [nodes, setNodesState] = useState<CanvasNodeData[]>([]);
    const setNodes = useCallback<Dispatch<SetStateAction<CanvasNodeData[]>>>((value) => {
        if (typeof value === "function") {
            setNodesState((current) => {
                const next = stampCanvasNodeChanges(current, value(current));
                nodesRef.current = next;
                return next;
            });
            return;
        }
        const next = stampCanvasNodeChanges(nodesRef.current, value);
        nodesRef.current = next;
        setNodesState(next);
    }, []);
    useEffect(() => {
        if (!projectId || !workspaceCapabilities().local) return;
        let disposed = false;
        const check = () => {
            if (disposed) return;
            // 应用到本地后由本地工作区同步层通知编辑器（subscribeCanvasRefresh），
            // 这里不再重复写节点状态，避免两套投影互相覆盖。
            void refreshLocalCanvasProjectIfChanged(projectId);
        };
        // 助手回合结束与外部改动画布都要立刻可见：助手回合回调会直接调 check，
        // 这里的定时器只作为外部客户端改动的兜底。
        const timer = window.setInterval(check, 4000);
        return () => { disposed = true; window.clearInterval(timer); };
    }, [projectId, setNodes]);
    useEffect(() => {
        if (!projectId || !workspaceCapabilities().local || isWebsiteDemoMode()) return;
        return subscribeCanvasProjectUpdates(projectId, () => {
            void refreshLocalCanvasProjectIfChanged(projectId).then((project) => {
                if (project) { setNodes(project.nodes || []); setConnections(project.connections || []); }
            });
        });
    }, [projectId, setNodes]);
    const [nodeStackOrder, setNodeStackOrder] = useState<CanvasNodeStackOrder>([]);
    const bringNodeToFront = useCallback((nodeId: string) => {
        setNodeStackOrder((current) => bringCanvasNodeToFront(current, nodeId));
    }, []);
    const [connections, setConnections] = useState<CanvasConnection[]>([]);
    const [chatSessions, setChatSessions] = useState<CanvasAssistantSession[]>([]);
    const [activeChatId, setActiveChatId] = useState<string | null>(null);
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    // 选中项保存的是节点 id，切到另一个画布后这些 id 并不属于新画布：
    // 不清空会同时污染选中高亮和创作助手请求的归属校验（后端按画布校验选中对象）。
    useEffect(() => {
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
    }, [projectId]);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [assistantScriptFocus, setAssistantScriptFocus] = useState<{ nodeId: string; rowId: string }>();
    const [storyboardReference, setStoryboardReference] = useState<{ canvasId: string; nodeId: string }>();
    const [expanded, setExpanded] = useState<{ projectId: string; id: string; action: NodeOpenAction }>();
    const documentScrollPositions = useMemo(() => new Map<string, number>(), [projectId]);
    const referenceAssetId = storyboardReference?.canvasId === projectId ? storyboardReference.nodeId : undefined;
    const storyboardReferences = useMemo(() => referenceAssetId ? findStoryboardAssetReferences(referenceAssetId, nodes, connections) : [], [referenceAssetId, nodes, connections]);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [isMiniMapOpen, setIsMiniMapOpen] = useState(() => scopedLocalStorage.getItem(STORAGE_KEYS.canvasMinimap) === "1");
    const [canvasAppearance, setCanvasAppearance] = useState<CanvasAppearance>(() => canvasAppearanceForTheme(colorTheme));
    const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>(DEFAULT_CANVAS_BACKGROUND_MODE);
    const [showImageInfo, setShowImageInfo] = useState(false);
    const [snapToGrid, setSnapToGrid] = useState(() => scopedLocalStorage.getItem(STORAGE_KEYS.canvasSnapToGrid) === "1");
    const [showConnections, setShowConnections] = useState(() => scopedLocalStorage.getItem(STORAGE_KEYS.canvasShowConnections) !== "0");
    const [canvasTool, setCanvasTool] = useState<CanvasToolMode>("box-select");
    const [mediaPerformanceMode, setMediaPerformanceMode] = useState<CanvasMediaPerformanceMode>(readCanvasMediaPerformanceMode);
    const [projectLoaded, setProjectLoaded] = useState(false);
    const workspaceMode: CanvasWorkspaceMode = "professional";
    const {
        clearConfirmOpen,
        setClearConfirmOpen,
        generationHistoryOpen,
        setGenerationHistoryOpen,
        tapNowImportOpen,
        setTapNowImportOpen,
        nodeSearchOpen,
        setNodeSearchOpen,
        stylePickerOpen,
        setStylePickerOpen,
        libTVImportOpen,
        setLibTVImportOpen,
        textEditorNodeId,
        setTextEditorNodeId,
        characterReferenceNodeId,
        setCharacterReferenceNodeId,
        drawingNodeId,
        setDrawingNodeId,
        infoNodeId,
        setInfoNodeId,
        subtitleNodeId,
        setSubtitleNodeId,
        timelineNodeId,
        setTimelineNodeId,
        superResolveNodeId,
        setSuperResolveNodeId,
        previewNodeId,
        setPreviewNodeId,
        scriptEditorNodeId,
        setScriptEditorNodeId,
        artCritiqueNodeId,
        setArtCritiqueNodeId,
        artCritiqueRunningRef,
        artCritiqueStartRequest,
        versionCompareRootId,
        setVersionCompareRootId,
        clearDeletedNodeIds,
        resetForClearCanvas,
    } = useCanvasProjectDialogs();
    const [toolbarNodeId, setToolbarNodeId] = useState<string | null>(null);
    const [characterEditor, setCharacterEditor] = useState<{ canvasId: string; scope: CapturedUserScope; nodeId?: string; position?: Position }>();
    const characterEditorOwner = useCanvasOwnerLifetime(projectId);
    const liveEditor = useRef({ projectId, readOnly, preview: false });
    const [arkPrivateAssetUploadNodeId, setArkPrivateAssetUploadNodeId] = useState<string | null>(null);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const [scriptScrollTopById, setScriptScrollTopById] = useState<Record<string, number>>({});
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [shortcutRequestNonce, setShortcutRequestNonce] = useState(0);
    const [workspaceView, setWorkspaceView] = useState<"workflow" | "storyboard">("workflow");

    const { tasks: activeTasks } = useCanvasActiveTasks(projectId, projectLoaded);
    const { focusMode, enterFocusMode, exitFocusMode, toggleFocusMode } = useFocusMode();
    const [focusDockRevealed, setFocusDockRevealed] = useState(false);
    const [addSlot, setAddSlot] = useState<HTMLDivElement | null>(null);
    const chooseProjectStyle = useCallback(() => setStylePickerOpen(true), [setStylePickerOpen]);

    useEffect(() => {
        persistCanvasMediaPerformanceMode(mediaPerformanceMode);
    }, [mediaPerformanceMode]);

    useEffect(() => {
        didInitialCenterRef.current = false;
        setNodeStackOrder([]);
    }, [projectId]);

    useEffect(() => {
        const nodeIds = new Set(nodes.map((node) => node.id));
        setNodeStackOrder((current) => {
            const next = current.filter((nodeId) => nodeIds.has(nodeId));
            return next.length === current.length ? current : next;
        });
    }, [nodes]);

    const connectionsRef = useRef(connections);
    const chatSessionsRef = useRef(chatSessions);
    const activeChatIdRef = useRef(activeChatId);
    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const viewportRef = useRef(viewport);

    const resolvedCanvasAppearance = useMemo(() => resolveCanvasAppearance(canvasAppearance, colorTheme), [canvasAppearance, colorTheme]);
    useCanvasSurface(resolvedCanvasAppearance.background);
    const applyCanvasAppearance = useCallback(
        (next: CanvasAppearance) => {
            const fallback = canvasAppearanceBaseTheme(next, colorTheme);
            const normalized = normalizeCanvasAppearance(next, fallback);
            setCanvasAppearance(normalized);
            setTheme(canvasAppearanceBaseTheme(normalized, fallback));
        },
        [colorTheme, setTheme],
    );
    const saveCanvasAppearanceDefault = useCallback(
        (next: CanvasAppearance) => {
            writeCanvasAppearanceDefault({ appearance: next, backgroundMode });
            message.success("已保存为当前账号在本机的新建画布默认外观");
        },
        [backgroundMode, message],
    );

    const { adoptExternalSnapshot, getHistoryCleanupContext, historyPausedRef, historyState, redoCanvas, resetHistory, undoCanvas } = useCanvasHistory({
        projectLoaded,
        nodes,
        connections,
        chatSessions,
        activeChatId,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        setNodes,
        setConnections,
        setChatSessions,
        setActiveChatId,
        applyCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setContextMenu,
    });

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            cleanupAssetImages({ extra, ...getHistoryCleanupContext() });
        },
        [cleanupAssetImages, getHistoryCleanupContext],
    );

    const { loadError, retryLoad, addedSkills, clearCanvasFiles, createAndOpenCanvas, currentProject, deleteCurrentProject, renameCurrentProject, reloadLatestCanvasProject, restoreCanvasProjectVersion, persistLocalEdits, saveCanvasProject, forceSaveCanvasProject, updateProject } = useCanvasProjectLifecycle({
        projectId,
        projectLoaded,
        nodes,
        connections,
        chatSessions,
        activeChatId,
        canvasAppearance,
        backgroundMode,
        showImageInfo,
        viewport,
        nodesRef,
        connectionsRef,
        chatSessionsRef,
        activeChatIdRef,
        viewportRef,
        historyPausedRef,
        setNodes,
        setConnections,
        setChatSessions,
        setActiveChatId,
        setCanvasAppearance,
        setBackgroundMode,
        setShowImageInfo,
        setViewport,
        setProjectLoaded,
        resetHistory,
        adoptExternalSnapshot,
        cleanupAssetImages,
        cleanupCanvasFiles,
    });

    const duplicateCurrentProject = useCallback(async () => {
        if (!currentProject) return;
        const now = new Date().toISOString();
        const id = importCanvasProject({
            ...currentProject,
            title: `${currentProject.title || DEFAULT_NAMES.canvas} 副本`,
            revision: 0,
            remoteContentHash: undefined,
            createdAt: now,
            updatedAt: now,
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            chatSessions: chatSessionsRef.current,
            activeChatId: activeChatIdRef.current,
            viewport: viewportRef.current,
        });
        await flushCanvasStorePersistence();
        navigate(canvasPath(id));
    }, [currentProject, importCanvasProject, navigate]);

    const openCanvasInNewWindow = useCallback((canvasId: string) => {
        window.open(appHref(canvasPath(canvasId)), "_blank", "noopener,noreferrer");
    }, []);

    const renameCanvasFromMenu = useCallback(async (canvasId: string, canvasTitle: string) => {
        updateProject(canvasId, { canvasTitle });
        await flushCanvasStorePersistence();
    }, [message, updateProject]);

    const duplicateCanvasFromMenu = useCallback(async (canvasId: string) => {
        const source = useCanvasStore.getState().openProject(canvasId);
        if (!source) {
            message.error("画布不存在或已被删除");
            return;
        }
        const sourceSnapshot = canvasId === projectId ? {
            ...source,
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            chatSessions: chatSessionsRef.current,
            activeChatId: activeChatIdRef.current,
            viewport: viewportRef.current,
        } : source;
        const fallbackTitle = canvasProjects.find((canvas) => canvas.id === canvasId)?.title || "画布";
        const now = new Date().toISOString();
        importCanvasProject({
            ...sourceSnapshot,
            canvasTitle: `${sourceSnapshot.canvasTitle?.trim() || fallbackTitle} 副本`,
            revision: 0,
            remoteContentHash: undefined,
            createdAt: now,
            updatedAt: now,
        }, canvasWorkspaceProjectId(sourceSnapshot));
        await flushCanvasStorePersistence();
        message.success("画布副本已创建");
    }, [canvasProjects, importCanvasProject, message, projectId]);

    const [deletingCanvas, setDeletingCanvas] = useState<{ id: string; scope: CapturedUserScope } | null>(null);
    const deleteCanvasFromMenu = useCallback((id: string) => setDeletingCanvas({ id, scope: captureUserScope() }), []);

    const versions = useCanvasVersionHistory(projectId, restoreCanvasProjectVersion, currentProject);
    liveEditor.current = { projectId, readOnly: readOnly || Boolean(versions.preview), preview: Boolean(versions.preview) };
    useEffect(() => {
        if (!projectLoaded || readOnly || versions.preview || !assets.length) return;
        setNodes((current) => refreshCanvasAudioDurations(current, assets));
    }, [assets, projectLoaded, projectId, readOnly, versions.preview, setNodes]);

    const {
        captureView, fitArrangement, fitCanvasContent, fitCanvasSelection, focusCanvasImageNode, focusCanvasNode, focusNodeContent, restoreNodeFocus,
        getCanvasCenter, getCanvasView, revealNewNodes, handleCanvasDoubleClick, handleViewportChange,
        handleViewportPreviewChange, previewViewport, screenToCanvas, setZoomScale, zoomCanvasIn, zoomCanvasOut, zoomToActualSize,
    } = useCanvasViewportController({
        containerRef, size, viewportRef, nodesRef, selectedNodeIdsRef, setViewport, setSelectedNodeIds,
        setSelectedConnectionId, setContextMenu, setDialogNodeId, setToolbarNodeId,
    });
    const assistantViewKey = `assistant-view-${projectId}`;
    useEffect(() => () => message.destroy(assistantViewKey), [assistantViewKey, message]);
    const showAssistantNodes = useCallback((ids: string[], follow = true, highlightIds = ids) => {
        const scope = captureUserScope();
        const wanted = new Set(ids);
        const locate = () => {
            if (!containerRef.current || !userScopeMatches(scope) || liveEditor.current.projectId !== projectId || liveEditor.current.preview) return;
            const current = nodesRef.current;
            const present = current.filter(node => wanted.has(node.id) && !isNodeHiddenByCollapsedFrame(node, current) && !isHiddenBatchChild(node, current));
            message.destroy(assistantViewKey);
            highlightAssistantNodes(containerRef.current, highlightIds);
            const restore = revealNewNodes(present);
            if (restore) message.info({ key: assistantViewKey, duration: 8, content: <Button type="link" size="small" onClick={() => {
                message.destroy(assistantViewKey);
                if (userScopeMatches(scope) && liveEditor.current.projectId === projectId) restore();
            }}>返回原视野</Button> });
        };
        if (follow) locate();
        else {
            highlightAssistantNodes(containerRef.current, highlightIds);
            message.info({ key: assistantViewKey, duration: 8, content: <Button type="link" size="small" onClick={locate}>定位新增节点</Button> });
        }
    }, [assistantViewKey, message, projectId, revealNewNodes]);
    // 画布右侧只有一个栏位：助手和版本记录互斥，谁被打开另一个就让位。
    const assistant = useCanvasAssistant({
        canvasId: projectId,
        captureView,
        persistCanvasEdits: () => persistLocalEdits({ requireCurrentEditor: true }),
        onCanvasChanged: (canvasId, changedNodeIds, createdIds, stillCurrent) => {
            if (canvasId !== projectId) return;
            const scope = captureUserScope();
            void refreshLocalCanvasProjectIfChanged(canvasId, scope).then(() => {
                if (!containerRef.current || !userScopeMatches(scope) || liveEditor.current.projectId !== canvasId) return;
                if (!createdIds?.length) return highlightAssistantNodes(containerRef.current, changedNodeIds);
                const follow = Boolean(stillCurrent?.()) && !historyPausedRef.current && !nodeDraggingRef.current;
                showAssistantNodes(createdIds, follow, changedNodeIds);
            });
        },
    });
    const lastCreatedIds = useMemo(() => {
        const turn = assistant.turns.at(-1);
        if (!turn || assistant.turnStatus[turn.turnId]?.undone) return [];
        const change = turn.change?.canvasChanges?.length ? turn.change.canvasChanges.find(item => item.canvasId === projectId) : turn.change;
        const ids = new Set(assistantChangedNodeIds(change, true));
        return ids.size ? nodes.filter(node => ids.has(node.id)).map(node => node.id) : [];
    }, [assistant.turns, assistant.turnStatus, nodes, projectId]);
    const canvasMainRef = useRef<HTMLElement>(null);
    const assistantDockable = useCanvasAssistantDockable(canvasMainRef);
    const assistantWindowMode = useCanvasAssistantWindowStore((state) => state.mode);
    // 版本记录在左侧浮层（与节点/素材库/任务面板同位置、互斥），右侧只剩助手一个栏位。
    const assistantPanelOpen = assistant.open;
    const openVersions = () => { sidePanel.setPanel(null); setVersionCompareRootId(null); versions.show(); };
    const toggleVersions = () => {
        if (!versions.open) sidePanel.setPanel(null);
        setVersionCompareRootId(null);
        versions.toggle();
    };
    const toggleAssistant = useCallback(() => {
        const next = !assistant.open;
        assistant.setOpen(next);
    }, [assistant]);
    const openAssistant = useCallback(() => {
        exitFocusMode();
        assistant.setOpen(true);
    }, [assistant, exitFocusMode]);
    // 修复素材关联仍遵守当前画布版本，不能替用户确认覆盖云端的新内容。
    const confirmForceSaveCanvas = useCallback(() => {
        modal.confirm({
            title: "修复素材关联并保存？",
            content: "核对画布媒体与素材库的关联，补齐缺失素材后保存。若云端已有新版本，会保留本地草稿并提示加载最新版。",
            okText: "修复并保存",
            cancelText: "取消",
            onOk: () => forceSaveCanvasProject(),
        });
    }, [forceSaveCanvasProject, modal]);

    const applyLibTVImport = useCallback(
        async (importedNodes: CanvasNodeData[], importedConnections: CanvasConnection[]) => {
            const previousNodes = nodesRef.current;
            const previousConnections = connectionsRef.current;
            const nextNodes = [...nodesRef.current, ...importedNodes];
            const nextConnections = [...connectionsRef.current, ...importedConnections];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            const saved = await saveCanvasProject({ requireRemote: false });
            if (!saved) {
                nodesRef.current = previousNodes;
                connectionsRef.current = previousConnections;
                setNodes(previousNodes);
                setConnections(previousConnections);
                throw new Error("画布保存失败，已撤销本次 LibTV 导入");
            }
        },
        [saveCanvasProject, setConnections, setNodes],
    );
    const applyTapNowImport = useCallback(
        async (importedNodes: CanvasNodeData[], importedConnections: CanvasConnection[]) => {
            const previousNodes = nodesRef.current;
            const previousConnections = connectionsRef.current;
            const nextNodes = [...nodesRef.current, ...importedNodes];
            const nextConnections = [...connectionsRef.current, ...importedConnections];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            const saved = await saveCanvasProject({ requireRemote: false });
            if (!saved) {
                nodesRef.current = previousNodes;
                connectionsRef.current = previousConnections;
                setNodes(previousNodes);
                setConnections(previousConnections);
                throw new Error("画布保存失败，已撤销本次 TapNow 导入");
            }
        },
        [saveCanvasProject, setConnections, setNodes],
    );
    const linkedProjectId = shortDramaEnabled ? currentProject?.projectId || "" : "";
    const sidePanel = useCanvasSidePanel(Boolean(linkedProjectId));
    // 助手的 @ 菜单覆盖整张画布，而不是只覆盖能当生成输入的资源节点。
    const assistantMentionReferences = useMemo(() => buildCanvasAgentMentionReferences(nodes), [nodes]);
    // 扩展节点（对比/图表/调色）要读自己的上游才能渲染，经 Context 下发；
    // 取上游复用 canvas-resource-references 的实现，别在这里另写一份。必须 memo——
    // 每帧新对象会让所有节点跟着重渲染，错题本里多条崩溃都出在画布高频更新。
    const nodeGraphContext = useMemo<CanvasNodeGraphContextValue>(() => ({ getUpstreamNodes: (nodeId: string) => getContextResourceNodes(nodeId, nodes, connections) }), [connections, nodes]);

    // 旧内置 Agent 的深链参数（?agent=1 / ?conversation=）仍然存在于历史书签里。
    // 画布不再有 Agent 停靠面板，这里只把参数剥离，让旧链接落到正常可用的画布，
    // 画布会话数据本身保留在项目记录中。
    useEffect(() => {
        if (!projectLoaded) return;
        if (!searchParams.has("agent") && !searchParams.has("conversation")) return;
        const next = new URLSearchParams(searchParams);
        next.delete("agent");
        next.delete("conversation");
        setSearchParams(next, { replace: true });
    }, [projectLoaded, searchParams, setSearchParams]);

    // 沉浸专注进入时收起小地图、重置 Dock 唤出态；仅响应「进入」瞬间。
    const prevFocusModeRef = useRef(focusMode);
    useEffect(() => {
        const enteredFocus = focusMode && !prevFocusModeRef.current;
        prevFocusModeRef.current = focusMode;
        if (!enteredFocus) return;
        setIsMiniMapOpen(false);
        setFocusDockRevealed(false);
    }, [focusMode]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        connectionsRef.current = connections;
        chatSessionsRef.current = chatSessions;
        activeChatIdRef.current = activeChatId;
        selectedNodeIdsRef.current = selectedNodeIds;
        viewportRef.current = viewport;
    }, [activeChatId, chatSessions, nodes, connections, selectedNodeIds, viewport]);

    // 停靠栏挤压画布时补偿一半位移：用户正在看的那块内容留在原处，视野不跳。
    const dockedAssistantWidth = assistantPanelOpen && assistantDockable && assistantWindowMode === "docked" && !focusMode && !versions.preview ? assistant.width : 0;
    const previousDockedAssistantWidth = useRef(dockedAssistantWidth);
    useEffect(() => {
        const delta = dockedAssistantWidth - previousDockedAssistantWidth.current;
        previousDockedAssistantWidth.current = dockedAssistantWidth;
        if (!delta) return;
        const next = { ...viewportRef.current, x: viewportRef.current.x - delta / 2 };
        viewportRef.current = next;
        setViewport(next);
    }, [dockedAssistantWidth]);

    useEffect(() => {
        if (!projectLoaded) return;
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize((current) => (current.width === rect.width && current.height === rect.height ? current : { width: rect.width, height: rect.height }));
            if (!didInitialCenterRef.current) {
                didInitialCenterRef.current = true;
                const current = viewportRef.current;
                if (current.x === 0 && current.y === 0 && current.k === 1) {
                    const centered = { x: rect.width / 2, y: rect.height / 2, k: 1 };
                    viewportRef.current = centered;
                    setViewport(centered);
                }
            }
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, [projectLoaded]);

    const {
        applyGenerationTaskResult,
        bindGenerationTask,
        finishGenerationRequest,
        openNodeTaskDetails,
        retrieveTaskResult,
        retrieveNodeProviderResult,
        retrievingTaskId,
        runningNodeId,
        setRunningNodeId,
        setTaskDetail,
        startGenerationRequest,
        taskDetail,
        taskDetailLoading,
        taskDetailError,
        taskDetailLogs,
        handleGenerateNode,
        handleRetryNode,
        cancelCanvasTask,
        insertGenerationHistoryTask,
        retryFailedBatchItems,
        stopRemainingBatchItems,
        addBatchReferenceColumn,
        addBatchRow,
        fillRowsFromConnections,
        generateBatchRows,
        moveBatchReferenceCell,
        patchBatchTable,
        removeBatchReferenceColumn,
        removeBatchRow,
        reorderBatchReferenceColumns,
        updateBatchRow,
        addScriptRow,
        createAndGenerateScriptVideos,
        createScriptActionBoards,
        createScriptImageNodes,
        createScriptVideoNodes,
        generateScriptImages,
        generateScriptRows,
        generateScriptVideos,
        removeScriptRow,
        replaceScriptRows,
        updateScriptRow,
        reconcileImageBatchRootNode,
        retryImageBatchChildren,
        generateImageFromTextNode,
    } = useCanvasGenerationOrchestration({
        projectId,
        linkedProjectId,
        domainProjectId: currentProject?.projectId,
        projectLoaded,
        localOnly,
        addedSkills,
        assets,
        nodes,
        connections,
        nodesRef,
        connectionsRef,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setDialogNodeId,
        setGenerationHistoryOpen,
        getCanvasCenter,
        getCanvasView,
        revealNewNodes,
    });

    const { runAssistantProposal, assistantProposalFeedback, runningProposalIds } = useCanvasAssistantProposal({
        projectId,
        addedSkills,
        nodesRef,
        connectionsRef,
        handledProposals: assistant.handledProposals,
        markProposalHandled: assistant.markProposalHandled,
        handleGenerateNode,
    });

    const handleUploadedCanvasReference = useCallback((sourceNodeId: string, targetNodeId: string) => {
        const currentNodes = nodesRef.current;
        if (!currentNodes.some((node) => node.id === targetNodeId) || !currentNodes.some((node) => node.id === sourceNodeId)) return;

        const currentConnections = connectionsRef.current;
        const configNodeId = currentConnections.find((connection) =>
            connection.fromNodeId === targetNodeId && currentNodes.some((node) => node.id === connection.toNodeId && node.type === CanvasNodeType.Config)
        )?.toNodeId;
        const nextConnections = [...currentConnections, { id: nanoid(), fromNodeId: sourceNodeId, toNodeId: configNodeId ?? targetNodeId }];
        connectionsRef.current = nextConnections;
        setConnections(nextConnections);
    }, [connectionsRef, nodesRef, setConnections]);

    const {
        assetPickerOpen,
        uploadModalOpen,
        closeUploadModal,
        handleImportUrl,
        closeAssetPicker,
        createVideoNodeFromBlob,
        createAssetPayloadNodes,
        fileDropActive,
        handleAssetsInsert,
        insertAssetsAt,
        handleDrop,
        handleFileDragEnter,
        handleFileDragLeave,
        handleFileDragOver,
        handleImageInputChange,
        handleProjectAssetsInsert,
        handleProjectChapterInsert,
        handleReferenceUploadRequest,
        handleUploadFiles,
        handleUploadRequest,
        imageInputRef,
        openAssetsAtPosition,
        pasteSystemClipboard,
        replaceNodeMedia,
        createFileNode,
        startUploadStatus,
        uploadTimelineMedia,
    } = useCanvasUpload({
        canvasId: projectId,
        getCanvasView,
        revealNewNodes,
        domainProjectId: linkedProjectId,
        nodesRef,
        selectedNodeIdsRef,
        getCanvasCenter,
        screenToCanvas,
        setNodes,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setContextMenu,
        setDialogNodeId,
        onUploadedReference: handleUploadedCanvasReference,
    });
    const replaceCanvasNodeMedia = useCallback((node: CanvasNodeData) => handleUploadRequest(node.id), [handleUploadRequest]);
    const { linkedProjectQuery, refetchLinkedProject, archiveNodesToLinkedFolder, reloadCanvasNodeResource } = useCanvasResourceHandoff({
        projectId,
        linkedProjectId,
        projectLoaded,
        assets,
        assetsHydrated,
        nodesRef,
        searchParams,
        setSearchParams,
        setNodes,
        getCanvasCenter,
        createHandoffNodes: createAssetPayloadNodes,
        applyGenerationTaskResult,
    });
    const canvasContext = useMemo(() => summarizeCanvasContext(nodes, selectedNodeIds, linkedProjectQuery.data?.units), [linkedProjectQuery.data?.units, nodes, selectedNodeIds]);
    const {
        timelineAddNodeRef,
        timelineMediaAddRef,
        assetInsertScope,
        projectAssetScope,
        projectAssetOpen,
        projectAssetInitialCategory,
        projectAssetInitialFolderId,
        projectAssetInsertPosition,
        handleLibraryAssetsInsert,
        handleTimelineProjectAssetsInsert,
        openProjectAssets,
        openCanvasAssetLibrary,
        openTimelineAssetLibrary,
        closeProjectAssets,
    } = useCanvasTimelineAssetInsert({
        linkedProjectId,
        refetchLinkedProject,
        handleAssetsInsert,
        handleProjectAssetsInsert,
        openAssetsAtPosition,
    });

    const {
        angleNodeId,
        lightingNodeId,
        emotionNodeId,
        annotationNodeId,
        createImageReversePromptNodes,
        openPortraitTextureEditor,
        openLayerDecompositionEditor,
        layerEditor,
        closeLayerEditor,
        applyLayerWork,
        extractLayerNodes,
        cropImageNode,
        cropNodeId,
        rotateImageNode,
        rotatingImageNodeId,
        openImagePreset,
        cropVideoNode,
        videoCropNodeId,
        closeFrameDialog,
        extractAudioFromVideo,
        extractVideoFrameAt,
        extractVideoFrames,
        extractingVideoFramesNodeId,
        frameDialogNodeId,
        generateAngleNode,
        generateLightingNode,
        openPanoramaConfig,
        createPanoramaViewerWithConfig,
        addPanoramaCaptureNode,
        panoramaConfigNodeId,
        setPanoramaConfigNodeId,
        generateEmotionNode,
        editImageNode,
        maskEditNodeId,
        regionEditNodeId,
        setRegionEditNodeId,
        textEditNodeId,
        setTextEditNodeId,
        detectImageText,
        editImageText,
        backgroundRemovalNodeId,
        setBackgroundRemovalNodeId,
        removeImageBackground,
        mergeSelectedVideos,
        mergeVideosByIds,
        mergeVideoProgress,
        saveAnnotatedImageNode,
        segmentRunningMode,
        inlineTrimNodeId,
        inlineTrimRunning,
        setInlineTrimNodeId,
        openInlineVideoTrim,
        openVideoCrop,
        closeInlineVideoTrim,
        confirmInlineVideoTrim,
        setFrameDialogNodeId,
        setAngleNodeId,
        setLightingNodeId,
        setEmotionNodeId,
        setAnnotationNodeId,
        setCropNodeId,
        setVideoCropNodeId,
        setMaskEditNodeId,
        setUpscaleNodeId,
        splitImageNode,
        upscaleImageNode,
        upscaleNodeId,
    } = useCanvasMediaTools({
        projectId,
        readOnly,
        domainProjectId: linkedProjectId,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setDialogNodeId,
        setContextMenu,
        setHoveredNodeId,
        setToolbarNodeId,
        setRunningNodeId,
        startUploadStatus,
        startGenerationRequest,
        finishGenerationRequest,
        bindGenerationTask,
    });

    const { mediaVersionNodeId, setMediaVersionNodeId, adoptVersion: adoptMediaVersion, deleteVersion: deleteMediaVersion, extractVersion: extractMediaVersion } = useCanvasMediaVersions({
        readOnly,
        nodesRef,
        setNodes,
        setSelectedNodeIds,
        setSelectedConnectionId,
    });


    const handleNodesDeleted = useCallback(
        (removedIds: Set<string>, nextNodes: CanvasNodeData[], removedNodes: CanvasNodeData[]) => {
            const clearDeletedId = (current: string | null) => (current && removedIds.has(current) ? null : current);
            setHoveredNodeId(clearDeletedId);
            setToolbarNodeId(clearDeletedId);
            setDialogNodeId(clearDeletedId);
            clearDeletedNodeIds(removedIds);
            setFrameDialogNodeId(clearDeletedId);
            setInlineTrimNodeId(clearDeletedId);
            setCropNodeId(clearDeletedId);
            setMaskEditNodeId(clearDeletedId);
            setRegionEditNodeId(clearDeletedId);
            setTextEditNodeId(clearDeletedId);
            setBackgroundRemovalNodeId(clearDeletedId);
            setMediaVersionNodeId(clearDeletedId);
            setAnnotationNodeId(clearDeletedId);
            setUpscaleNodeId(clearDeletedId);
            setAngleNodeId(clearDeletedId);
            setLightingNodeId(clearDeletedId);
            setEmotionNodeId(clearDeletedId);
            setRunningNodeId(clearDeletedId);
            setScriptScrollTopById((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !removedIds.has(id))));
            setContextMenu((current) => (current?.type === "node" && removedIds.has(current.nodeId) ? null : current));
            const removedDrawingIds = removedNodes.flatMap((node) => (node.type === CanvasNodeType.Drawing && node.metadata?.drawingId ? [node.metadata.drawingId] : []));
            if (removedDrawingIds.length) {
                void Promise.all(removedDrawingIds.map((drawingId) => removeCanvasDrawing(projectId, drawingId))).catch(() => recordDiagnosticEvent({ category: "action", level: "warning", code: "drawing_cache_cleanup_failed", canvasId: projectId, message: "绘图节点已删除，但本地绘图缓存清理失败" }));
            }
            cleanupCanvasFiles({ projectId, nodes: nextNodes, chatSessions });
            // Node operations update the local store synchronously, but the
            // Go repository is the source read by MCP/SSE. Persist the exact
            // post-delete snapshot immediately so a later refresh cannot
            // restore the removed node from a stale backend revision.
            if (workspaceCapabilities().local) {
                void syncLocalCanvasSnapshot(projectId, { nodes: nextNodes, connections: connectionsRef.current })
                    .catch((error) => console.error("删除节点后的本地后端同步失败", error));
            }
        },
        [
            chatSessions,
            cleanupCanvasFiles,
            clearDeletedNodeIds,
            message,
            projectId,
            setAngleNodeId,
            setAnnotationNodeId,
            setCropNodeId,
            setEmotionNodeId,
            setFrameDialogNodeId,
            setLightingNodeId,
            setMaskEditNodeId,
            setRegionEditNodeId,
            setTextEditNodeId,
            setBackgroundRemovalNodeId,
            setMediaVersionNodeId,
            setInlineTrimNodeId,
            setUpscaleNodeId,
            setRunningNodeId,
        ],
    );

    const {
        addCharacterNode,
        createGroup,
        changeGroupBackground,
        deleteGroup,
        fitGroup,
        detachSelectedNodes,
        duplicateSelection,
        ungroup,
        autoArrangeCanvasNodes,
        arrangeSelectedNodes,
        spreadSelectedNodes,
        copyNodesToClipboard,
        copySelectedNodes,
        createFolder,
        createNode,
        createReferenceGroup,
        createStoryboardGroup,
        deleteConnection,
        deleteNodes,
        duplicateNode,
        hasCopiedNodes,
        pasteCopiedNodes,
        restoreCopiedNodesFromText,
        releaseCopiedNodesPastePriority,
        setPrimaryVersion,
        shouldPreferCopiedNodes,
        toggleNodeLocked,
    } = useCanvasNodeOperations({
        projectId,
        fitArrangement,
        getCanvasView,
        revealNewNodes,
        defaultDrawingEngine,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        getCanvasCenter,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setContextMenu,
        setDialogNodeId,
        onNodesDeleted: handleNodesDeleted,
    });

    // Capability cards can request a starter node while opening a fresh local
    // canvas. Consume the query once so refreshes do not duplicate it.
    useEffect(() => {
        if (!projectLoaded) return;
        const requestedType = searchParams.get("add");
        const nodeType = requestedType === "video" ? CanvasNodeType.Video : requestedType === "image" ? CanvasNodeType.Image : requestedType === "audio" ? CanvasNodeType.Audio : null;
        if (!nodeType) return;
        let frame = 0;
        const insertWhenCanvasIsLaidOut = () => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect || rect.width <= 0 || rect.height <= 0) {
                frame = requestAnimationFrame(insertWhenCanvasIsLaidOut);
                return;
            }
            const shouldCreate = !nodesRef.current.some((node) => node.type === nodeType);
            if (shouldCreate) createNode(nodeType);
            const next = new URLSearchParams(searchParams);
            next.delete("add");
            setSearchParams(next, { replace: true });
        };
        frame = requestAnimationFrame(insertWhenCanvasIsLaidOut);
        return () => cancelAnimationFrame(frame);
    }, [containerRef, createNode, nodesRef, projectLoaded, searchParams, setSearchParams]);

    const handleReplaceNodeReference = useCallback(
        (targetNodeId: string, oldReference: { id: string; nodeId?: string; label?: string; title?: string }, sourceNodeId: string) => {
            const sourceNode = nodesRef.current.find((n) => n.id === sourceNodeId);
            if (!sourceNode || sourceNode.id === oldReference.nodeId) return;

            const previousNodes = nodesRef.current;
            const previousConnections = connectionsRef.current;

            const configNodeId = previousConnections.find((c) => c.fromNodeId === targetNodeId && previousNodes.find((n) => n.id === c.toNodeId)?.type === CanvasNodeType.Config)?.toNodeId;
            const receiverId = configNodeId || targetNodeId;

            let rewired = false;
            const nextConnections = previousConnections.map((c) => {
                if (!rewired && c.fromNodeId === oldReference.nodeId && (c.toNodeId === targetNodeId || c.toNodeId === configNodeId)) {
                    rewired = true;
                    return { ...c, fromNodeId: sourceNodeId };
                }
                return c;
            });

            if (!rewired) {
                nextConnections.push({
                    id: nanoid(),
                    fromNodeId: sourceNodeId,
                    toNodeId: receiverId,
                });
            }

            const nextReferencesMap = buildCanvasNodeMentionReferenceMap(previousNodes, nextConnections, previousNodes);
            const targetNextReferences = nextReferencesMap.get(targetNodeId) || [];
            const newRef = targetNextReferences.find((r) => r.nodeId === sourceNodeId);

            const targetNode = previousNodes.find((n) => n.id === targetNodeId);
            let nextNodes = previousNodes;
            if (targetNode && newRef) {
                const currentPrompt = targetNode.metadata?.composerContent ?? targetNode.metadata?.prompt ?? "";
                const replacementToken = `@${newRef.label}`;
                const updatedPrompt = replaceCanvasReferenceMentions(currentPrompt, oldReference, replacementToken, sourceNode.title ? sourceNode.title : newRef.label);

                nextNodes = previousNodes.map((n) => (n.id === targetNodeId ? writeCanvasNodePrompt(n, updatedPrompt) : n));
            }

            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
        },
        [connectionsRef, message, nodesRef, setConnections, setNodes],
    );

    const handleReplaceNodeReferenceFiles = useCallback(
        (_targetNodeId: string, oldReference: { id: string; nodeId?: string; label?: string; title?: string }, files: File[]) => {
            const file = files.find((f) => f.type.startsWith("image/"));
            if (!file || !oldReference.nodeId) return;
            void replaceNodeMedia(oldReference.nodeId, file);
        },
        [replaceNodeMedia],
    );

    const {
        cancelPendingConnectionCreate,
        closeConnectionCreateMenu,
        connectionTargetNodeId,
        connectionTargetHandleId,
        connectionApproach,
        connectionReplaceHover,
        connectingParams,
        createConnectedNode,
        getConnectionCreateDisabledReason,
        handleConnectStart,
        handleConnectionRailActivate,
        handleConnectDrop,
        handleBatchConnectionTargetClick,
        batchConnectionPreview,
        beginBatchConnectionMode,
        startBatchConnection,
        mouseWorld,
        pendingConnectionCreate,
    } = useCanvasConnectionController({
        projectId,
        config: effectiveConfig,
        defaultDrawingEngine,
        nodesRef,
        connectionsRef,
        viewportRef,
        scriptScrollTopById,
        screenToCanvas,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setContextMenu,
        setDialogNodeId,
        setDrawingNodeId,
        onConnectedNodeCreated: (node) => revealNewNodes([node]),
        onReplaceReference: handleReplaceNodeReference,
    });

    const batchSourceNodeIds = useMemo(() => nodes.filter((node) => selectedNodeIds.has(node.id) && !batchSourceRestriction(node)).map((node) => node.id), [nodes, selectedNodeIds]);

    const {
        handleCanvasSelectionStart,
        handleNodeInteractionStart,
        handleNodeDragEnd,
        handleCanvasDeselect,
    } = useCanvasPointerSelectionChrome({
        nodesRef,
        segmentRunningMode,
        setContextMenu,
        setHoveredNodeId,
        setToolbarNodeId,
        setDialogNodeId,
    });

    const handleSelectedNodeClick = useCallback(
        (node: CanvasNodeData) => {
            if (segmentRunningMode === "audio") return;
            // Selection is transient, but the LibTV-style paint order survives
            // deselection so a clicked lower node stays above its neighbours.
            if (node.type !== CanvasNodeType.Frame) bringNodeToFront(node.id);
            if (node.metadata?.locked || node.type === CanvasNodeType.Drawing || node.type === CanvasNodeType.Markdown || node.type === CanvasNodeType.Script) {
                setDialogNodeId(null);
            } else if (node.type === CanvasNodeType.Text) {
                setDialogNodeId(node.id);
            } else if (node.type === CanvasNodeType.Frame) {
                setDialogNodeId((current) => (current === node.id ? current : null));
            } else if (node.type === ART_CRITIQUE_NODE_TYPE) {
                setDialogNodeId(null);
                setArtCritiqueNodeId(node.id);
            } else if (node.type === CanvasNodeType.Panorama) {
                // 全景节点是纯查看器，没有可编辑提示词，不弹提示词面板。
                setDialogNodeId(null);
            } else if (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) {
                // Media generators own the composer; results from any origin own the media toolbar.
                if (canOpenCanvasNodePromptPanel(node)) {
                    setToolbarNodeId(null);
                    setDialogNodeId(node.id);
                } else {
                    setDialogNodeId(null);
                    setToolbarNodeId(node.id);
                }
            } else {
                // 选择参考媒体时保留当前工作流配置面板，避免点击图片后配置“返回/消失”。
                // 没有工作流配置面板时，媒体节点仍按原逻辑打开自己的面板。
                setDialogNodeId((current) => {
                    const currentNode = current ? nodesRef.current.find((item) => item.id === current) : undefined;
                    return currentNode?.type === CanvasNodeType.Config ? current : node.id;
                });
            }
        },
        [bringNodeToFront, nodesRef, segmentRunningMode],
    );

    const handleNodeBringToFront = useCallback(
        (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (node && node.type !== CanvasNodeType.Frame) bringNodeToFront(nodeId);
        },
        [bringNodeToFront, nodesRef],
    );

    const { alignmentGuides, cancelSelectionBox, deselectCanvas, replaceCanvasSelection, dragPreview, frameDropTargetId, handleCanvasMouseDown, handleNodeMouseDown, isNodeDragging, nodeDraggingRef, selectionBoundsElementRef, selectionBox } = useCanvasSelectionController({
        containerRef,
        nodesRef,
        viewportRef,
        selectedNodeIdsRef,
        historyPausedRef,
        screenToCanvas,
        setNodes,
        setSelectedNodeIds,
        setSelectedConnectionId,
        cancelPendingConnectionCreate,
        onCanvasSelectionStart: handleCanvasSelectionStart,
        onNodeInteractionStart: handleNodeInteractionStart,
        onNodeBringToFront: handleNodeBringToFront,
        onNodeClick: handleSelectedNodeClick,
        onNodeDragEnd: handleNodeDragEnd,
        onBatchConnectionTarget: handleBatchConnectionTargetClick,
        onLinkedFolderDrop: archiveNodesToLinkedFolder,
        onDeselect: handleCanvasDeselect,
        snapToGrid,
    });

    const {
        keepNodeToolbar,
        hideNodeToolbar,
        handleCanvasNodeHoverStart,
        handleCanvasNodeHoverEnd,
    } = useCanvasNodeToolbarHover({
        nodeDraggingRef,
        nodeImageSettingsOpen,
        setHoveredNodeId,
        setToolbarNodeId,
    });

    const {
        collapsingBatchIds,
        downloadNodeImage,
        downloadNodesMedia,
        handleConfigNodeChange,
        handleFolderStyleChange,
        handleFolderThemeChange,
        handleFontSizeChange,
        handleNodeContentChange,
        handleNodePromptChange,
        handleNodeResize,
        handleNodeTitleChange,
        openingBatchIds,
        saveNodeAsset,
        saveSelectionAssets,
        savingSelection,
        setBatchPrimary,
        toggleBatchExpanded,
        toggleFrameCollapsed,
        toggleNodeFreeResize,
    } = useCanvasNodeEditor({
        canvasId: projectId,
        canvasTitle: currentProject?.title || DEFAULT_NAMES.canvas,
        domainProjectId: linkedProjectId,
        nodesRef,
        setNodes,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setDialogNodeId,
        setToolbarNodeId,
        setHoveredNodeId,
    });
    const handleSelectedImageWheel = useCanvasImageWheelResize({ projectId, nodesRef, selectedNodeIdsRef, historyPausedRef, setNodes, onResize: handleNodeResize });

    const handleRemoveNodeReference = useCallback(
        (targetNodeId: string, reference: CanvasResourceReference) => {
            const referenceNodeId = reference.nodeId;
            if (!referenceNodeId) return;
            // 生成节点可能通过配置节点接收参考，只移除参考来源边，保留目标到配置节点的主链。
            const previousNodes = nodesRef.current;
            const previousConnections = connectionsRef.current;
            const configNodeId = previousConnections.find((connection) => {
                if (connection.fromNodeId !== targetNodeId) return false;
                return previousNodes.find((node) => node.id === connection.toNodeId)?.type === CanvasNodeType.Config;
            })?.toNodeId;
            const removedConnectionIds = new Set(previousConnections.filter((connection) => connection.fromNodeId === referenceNodeId && (connection.toNodeId === targetNodeId || connection.toNodeId === configNodeId)).map((connection) => connection.id));
            if (!removedConnectionIds.size) return;
            const nextConnections = previousConnections.filter((connection) => !removedConnectionIds.has(connection.id));
            const promptSyncedNodes = applyCanvasConnectionPromptSync(previousNodes, previousConnections, previousNodes, nextConnections);
            const targetNode = promptSyncedNodes.find((node) => node.id === targetNodeId);
            const referenceAssetNodeIds = targetNode?.metadata?.referenceAssetNodeIds;
            const nextNodes = targetNode?.metadata?.workflowKind === "shot" && referenceAssetNodeIds?.includes(referenceNodeId)
                ? promptSyncedNodes.map((node) => node.id === targetNodeId ? { ...node, metadata: { ...node.metadata, referenceAssetNodeIds: referenceAssetNodeIds.filter((id) => id !== referenceNodeId) } } : node)
                : promptSyncedNodes;
            if (nextNodes !== previousNodes) {
                nodesRef.current = nextNodes;
                setNodes(nextNodes);
            }
            connectionsRef.current = nextConnections;
            setConnections(nextConnections);
            setSelectedConnectionId((current) => (current && removedConnectionIds.has(current) ? null : current));
        },
        [connectionsRef, nodesRef, setConnections, setNodes, setSelectedConnectionId],
    );

    const handleReorderNodeReferences = useCallback(
        (targetNodeId: string, orderedNodeIds: string[]) => {
            const previousNodes = nodesRef.current;
            const previousConnections = connectionsRef.current;
            const nextConnections = reorderCanvasResourceConnections(targetNodeId, orderedNodeIds, previousNodes, previousConnections);
            if (nextConnections === previousConnections) return;
            const nextNodes = applyCanvasConnectionPromptSync(previousNodes, previousConnections, previousNodes, nextConnections);
            if (nextNodes !== previousNodes) {
                nodesRef.current = nextNodes;
                setNodes(nextNodes);
            }
            connectionsRef.current = nextConnections;
            setConnections(nextConnections);
        },
        [connectionsRef, nodesRef, setConnections, setNodes],
    );

    const handleProjectFolderInsert = useCallback(
        (folderId: string, expectedScope: CapturedUserScope) => {
            assertUserScope(expectedScope);
            const folder = linkedProjectQuery.data?.assetFolders.find((item) => item.id === folderId);
            if (!folder || !linkedProjectId) throw new Error("素材文件夹已不存在，请刷新后重试");
            const { style, theme } = linkedFolderPresentation(folder);
            createFolder(projectAssetInsertPosition, { id: folder.id, projectId: linkedProjectId, title: folder.name, style, theme, createdAt: folder.createdAt });
        },
        [createFolder, linkedProjectId, linkedProjectQuery.data?.assetFolders, projectAssetInsertPosition],
    );

    const handleFrameToggle = useCallback(
        (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            const linkedFolderId = node?.metadata?.folder?.assetFolderId;
            if (linkedFolderId) {
                openProjectAssets("all", node ? { x: node.position.x + node.width + 40, y: node.position.y } : undefined, "canvas", linkedFolderId);
                return;
            }
            toggleFrameCollapsed(nodeId);
        },
        [nodesRef, openProjectAssets, toggleFrameCollapsed],
    );

    const needsAssetSave = useMemo(() => canvasAssetSaveFilter(assets, linkedProjectId ? linkedProjectQuery.data?.assets ?? [] : undefined),
        [assets, linkedProjectId, linkedProjectQuery.data?.assets]);
    const linkedFolderPreviewNodesById = useMemo(() => {
        const result = new Map<string, CanvasNodeData[]>();
        const localById = new Map(assets.map((asset) => [asset.id, asset]));
        for (const asset of linkedProjectQuery.data?.assets || []) {
            if (!asset.folderId) continue;
            const local = localById.get(asset.id);
            const characterCover = asset.character?.representations.find((item) => item.role === "turnaround_sheet") || asset.character?.representations.find((item) => item.role === "primary") || asset.character?.representations[0];
            const type = asset.category === "character" || asset.mediaType === "image" ? CanvasNodeType.Image : asset.mediaType === "video" ? CanvasNodeType.Video : asset.mediaType === "audio" ? CanvasNodeType.Audio : CanvasNodeType.Text;
            const remoteResourceId = resourceIdFromStorageKey(asset.storageKey);
            const content = characterCover
                ? resourceFileUrl(characterCover.resourceId)
                : local?.kind === "image"
                  ? local.data.dataUrl || local.coverUrl
                  : local?.kind === "video" || local?.kind === "audio"
                    ? local.data.url
                    : local?.kind === "text"
                      ? local.data.content
                      : remoteResourceId
                        ? resourceFileUrl(remoteResourceId)
                        : asset.previewText || "";
            const preview: CanvasNodeData = { id: asset.id, type, title: asset.title, position: { x: 0, y: 0 }, width: 240, height: 160, metadata: { assetId: asset.id, content } };
            const current = result.get(asset.folderId) || [];
            current.push(preview);
            result.set(asset.folderId, current);
        }
        return result;
    }, [assets, linkedProjectQuery.data?.assets]);

    const {
        activeNodeId,
        activeScriptNode,
        activeStylePresetId,
        angleNode,
        lightingNode,
        emotionNode,
        batchChildCountById,
        batchMotionById,
        configInputsById,
        contextMenuNode,
        displayConnections,
        frameChildrenById,
        infoNode,
        maskEditNode,
        immediateRenderNodeIds,
        mentionReferencesByNodeId,
        nodeById,
        nodeRenderLODById,
        previewNode,
        reduceMediaEffects,
        renderViewBounds,
        relatedHighlight,
        resourceReferenceByNodeId,
        selectedNodeBounds,
        canDetachSelection,
        selectedGroup,
        selectedNodes,
        selectedVideoNodes,
        skillMentionReferences,
        superResolveNode,
        toolbarNode,
        upscaleNode,
        versionCompareNodes,
        visibleNodes,
    } = useCanvasRenderModel({
        nodes,
        connections,
        assets,
        viewport,
        viewportSize: size,
        mediaPerformanceMode,
        selectedNodeIds,
        hoveredNodeId,
        dragPreview,
        collapsingBatchIds,
        addedSkills,
        infoNodeId,
        maskEditNodeId,
        annotationNodeId,
        splitNodeId: null,
        upscaleNodeId,
        superResolveNodeId,
        angleNodeId,
        lightingNodeId,
        emotionNodeId,
        previewNodeId,
        contextMenu,
        versionCompareRootId,
        scriptEditorNodeId,
        dialogNodeId,
    });
    // 只引用当前画布实际选中的节点，切换画布或删除节点时过滤已失效的 ID。
    const assistantSelectedNodeIds = useMemo(() => selectedNodes.map(node => node.id), [selectedNodes]);
    const selectionMembers = selectedGroup ? frameChildrenById.get(selectedGroup.id) ?? [] : selectedNodes;
    const unsavedSelection = useMemo(() => selectedGroup ? [] : selectedNodes.filter(needsAssetSave), [needsAssetSave, selectedGroup, selectedNodes]);
    // 隐藏连线时仍保留悬停、选中节点的直接连线，用户能看到当前节点接了谁。
    const renderedConnections = useMemo(
        () => filterCanvasDisplayConnections(displayConnections, { hidden: !showConnections, hoveredNodeId, selectedNodeIds, activeNodeId, selectedConnectionId }),
        [activeNodeId, displayConnections, hoveredNodeId, selectedConnectionId, selectedNodeIds, showConnections],
    );
    const dialogNodeCandidate = dialogNodeId ? nodeById.get(dialogNodeId) || null : null;
    const dialogNode = canOpenCanvasNodePromptPanel(dialogNodeCandidate) ? dialogNodeCandidate : null;
    const imageComposerNode = dialogNode?.type === CanvasNodeType.Image && !isCanvasImageSourceNode(dialogNode) && !dialogNode.metadata?.fileUpload ? dialogNode : null;
    const actionNode = readOnly ? nodeById.get(toolbarNodeId ?? "") ?? null : imageComposerNode || toolbarNode;
    // dragPreview is published on the same pointer-down frame as isNodeDragging.
    // Treat either signal as moving so floating editors disappear before the
    // first preview transform is painted and never affect drag layout.
    const isCanvasNodeMoving = isNodeDragging || Boolean(dragPreview?.nodeIds.size);
    const subtitleNode = subtitleNodeId ? nodeById.get(subtitleNodeId) || null : null;
    const timelineNode = timelineNodeId ? nodeById.get(timelineNodeId) || null : null;
    const frameNode = frameDialogNodeId ? nodeById.get(frameDialogNodeId) || null : null;
    const inlineTrimNode = inlineTrimNodeId ? nodeById.get(inlineTrimNodeId) || null : null;
    const textEditorNode = textEditorNodeId ? nodeById.get(textEditorNodeId) || null : null;
    const characterReferenceNode = characterReferenceNodeId ? nodeById.get(characterReferenceNodeId) || null : null;
    const drawingNode = drawingNodeId ? nodeById.get(drawingNodeId) || null : null;
    const expandedNode = expanded?.projectId === projectId ? nodeById.get(expanded.id) : undefined;
    const expandedReadOnly = readOnly || Boolean(versions.preview || expandedNode?.metadata?.locked);
    const folderId = expandedNode?.metadata?.folder?.assetFolderId;
    const originalDocument = activeScriptNode ? connections
        .filter(edge => edge.toNodeId === activeScriptNode.id && edge.toHandleId === "storyboard:context")
        .map(edge => nodeById.get(edge.fromNodeId)).find(node => node?.type === CanvasNodeType.Markdown || node?.type === CanvasNodeType.Text) : undefined;
    const artCritiqueNode = artCritiqueNodeId ? nodeById.get(artCritiqueNodeId) || null : null;
    const artCritiqueInputs = artCritiqueNode
        ? connections
              .filter((connection) => connection.toNodeId === artCritiqueNode.id)
              .sort((left, right) => left.id.localeCompare(right.id))
              .map((connection) => nodeById.get(connection.fromNodeId))
              .filter((node): node is CanvasNodeData => Boolean(node))
        : [];

    const openCharacterEditor = useCallback((position?: Position, nodeId?: string) => {
        if (liveEditor.current.readOnly) return;
        setCharacterEditor({ canvasId: projectId, scope: captureUserScope(), position, nodeId });
    }, [projectId]);

    const saveCharacterCard = async (fields: CanvasCharacterCardFields, file: File | null | undefined) => {
        if (!characterEditor) return;
        const { canvasId, scope, nodeId, position } = characterEditor;
        const { lifetime } = characterEditorOwner;
        const owner = lifetime.capture(canvasId);
        assertUserScope(scope);
        if (liveEditor.current.readOnly || !lifetime.matches(owner, liveEditor.current.projectId)) return;
        const uploaded = file ? await uploadImage(file, undefined, scope) : undefined;
        assertUserScope(scope);
        if (liveEditor.current.readOnly || !lifetime.matches(owner, liveEditor.current.projectId)) return;
        if (uploaded?.pendingRemoteUpload) throw new Error(uploaded.remoteUploadError || "参考图未能保存到工作区");

        const { name, ...definition } = fields;
        const metadata: CanvasNodeMetadata = {
            workflowKind: "character",
            characterDefinition: definition,
            content: compileCharacterReferencePrompt(name, definition),
            status: "success",
        };
        const image = uploaded ? { storageKey: uploaded.storageKey, mimeType: uploaded.mimeType } : undefined;
        if (nodeId) {
            setNodes((nodes) => {
                const next = nodes.map((node) => node.id === nodeId && isManualCanvasCharacterCard(node) && !node.metadata?.locked
                    ? { ...node, title: name, metadata: { ...node.metadata, ...metadata, characterImage: file === undefined ? node.metadata?.characterImage : image } }
                    : node);
                return file === undefined ? next : applyCanvasConnectionPromptSync(nodes, connectionsRef.current, next, connectionsRef.current);
            });
        } else {
            addCharacterNode(name, { ...metadata, characterImage: image }, position);
        }
        setCharacterEditor(undefined);
    };

    const openTextNodeEditor = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Text && !isCanvasCharacterCard(node)) return;
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(null);
        setToolbarNodeId(null);
        if (isManualCanvasCharacterCard(node) && !node.metadata?.locked && !liveEditor.current.readOnly) {
            openCharacterEditor(undefined, node.id);
            return;
        }
        if (isCanvasCharacterCard(node)) {
            setCharacterReferenceNodeId(node.id);
            return;
        }
        setTextEditorNodeId(node.id);
    }, [openCharacterEditor]);

    const openDrawingNode = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Drawing) return;
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(null);
        setToolbarNodeId(null);
        setDrawingNodeId(node.id);
    }, []);

    const openArtCritique = useCallback((node: CanvasNodeData) => {
        if (node.type !== ART_CRITIQUE_NODE_TYPE) return;
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(null);
        setToolbarNodeId(null);
        setArtCritiqueNodeId(node.id);
    }, []);
    const duplicateNodeFromContent = useCallback((node: CanvasNodeData) => duplicateNode(node.id), [duplicateNode]);
    const deleteNodeFromContent = useCallback((node: CanvasNodeData) => deleteNodes(new Set([node.id])), [deleteNodes]);
    const { updateNodeFromContent, updateMediaNodeFromContent, updateNodeMetadataFromContent } = useCanvasNodeContent({
        nodesRef,
        setNodesState,
    });
    const openNode = useCallback((node: CanvasNodeData, action: NodeOpenAction, selectNode = true) => {
        const viewOnly = liveEditor.current.readOnly || Boolean(node.metadata?.locked);
        if (selectNode && !liveEditor.current.readOnly) {
            const selection = new Set([node.id]);
            selectedNodeIdsRef.current = selection;
            setSelectedNodeIds(selection);
            setSelectedConnectionId(null);
        }
        setContextMenu(null);
        setDialogNodeId(null);
        setToolbarNodeId(null);
        setExpanded(undefined);
        if (action === "focus" && liveEditor.current.readOnly) action = node.metadata?.content || node.metadata?.storageKey ? "media" : "generator";
        if (action === "focus") return focusNodeContent(node);
        if (action === "media") return setPreviewNodeId(node.id);
        if (action === "text" && (!viewOnly || isCanvasCharacterCard(node))) return openTextNodeEditor(node);
        if (action === "drawing" && !viewOnly) return openDrawingNode(node);
        if (action === "script" && !viewOnly) return setScriptEditorNodeId(node.id);
        if (node.type === ART_CRITIQUE_NODE_TYPE && !viewOnly) return openArtCritique(node);
        setExpanded({ projectId, id: node.id, action: action === "text" ? "reader" : action });
    }, [focusNodeContent, openArtCritique, openDrawingNode, openTextNodeEditor, projectId, selectedNodeIdsRef, setContextMenu, setDialogNodeId, setPreviewNodeId, setScriptEditorNodeId, setSelectedConnectionId, setSelectedNodeIds, setToolbarNodeId]);
    const canvasNodeActions = useMemo<CanvasNodeActionContextValue>(
        () => ({
            openNode,
            upload: readOnly ? undefined : replaceCanvasNodeMedia,
            download: downloadNodeImage,
            duplicate: duplicateNodeFromContent,
            deleteNode: deleteNodeFromContent,
            updateMetadata: updateNodeMetadataFromContent,
            updateNode: updateNodeFromContent,
            updateMediaNode: updateMediaNodeFromContent,
            openArtCritique,
            addPanoramaCaptureNode,
            retrieveProviderResult: readOnly ? undefined : retrieveNodeProviderResult,
            openPromptPanel: readOnly ? undefined : (node: CanvasNodeData) => {
                if (liveEditor.current.readOnly || node.metadata?.locked) return;
                const selection = new Set([node.id]);
                selectedNodeIdsRef.current = selection;
                setSelectedNodeIds(selection);
                setSelectedConnectionId(null);
                setDialogNodeId(node.id);
            },
        }),
        [addPanoramaCaptureNode, deleteNodeFromContent, downloadNodeImage, duplicateNodeFromContent, openNode, openArtCritique, readOnly, replaceCanvasNodeMedia, retrieveNodeProviderResult, selectedNodeIdsRef, setDialogNodeId, setSelectedConnectionId, setSelectedNodeIds, updateMediaNodeFromContent, updateNodeFromContent, updateNodeMetadataFromContent],
    );
    const { selectCanvasStyle, styleApplying } = useCanvasStyleWorkflow({
        canvasId: projectId,
        domainProjectId: currentProject?.projectId,
        nodesRef,
        selectedNodeIdsRef,
        getCanvasCenter,
        setNodes,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setDialogNodeId,
        setStylePickerOpen,
    });

    useEffect(() => {
        const starter = searchParams.get("start");
        if (!projectLoaded || starter !== "agent") return;

        let frame = 0;
        const startWhenCanvasIsLaidOut = () => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect || rect.width <= 0 || rect.height <= 0) {
                frame = requestAnimationFrame(startWhenCanvasIsLaidOut);
                return;
            }

            openAssistant();

            const next = new URLSearchParams(searchParams);
            next.delete("start");
            setSearchParams(next, { replace: true });
        };
        frame = requestAnimationFrame(startWhenCanvasIsLaidOut);
        return () => cancelAnimationFrame(frame);
    }, [containerRef, openAssistant, projectLoaded, searchParams, setSearchParams]);

    const clearCanvas = useCallback(() => {
        const drawingIds = nodesRef.current.flatMap((node) => (node.type === CanvasNodeType.Drawing && node.metadata?.drawingId ? [node.metadata.drawingId] : []));
        if (drawingIds.length) {
            void Promise.all(drawingIds.map((drawingId) => removeCanvasDrawing(projectId, drawingId))).catch(() => recordDiagnosticEvent({ category: "action", level: "warning", code: "drawing_cache_cleanup_failed", canvasId: projectId, message: "画布已清空，但部分本地绘图缓存清理失败" }));
        }
        setNodes([]);
        setConnections([]);
        resetForClearCanvas();
        setCropNodeId(null);
        setMaskEditNodeId(null);
        setRegionEditNodeId(null);
        setTextEditNodeId(null);
        setBackgroundRemovalNodeId(null);
        setMediaVersionNodeId(null);
        setAnnotationNodeId(null);
        setAngleNodeId(null);
        setLightingNodeId(null);
        setEmotionNodeId(null);
        setRunningNodeId(null);
        deselectCanvas();
        clearCanvasFiles();
    }, [clearCanvasFiles, deselectCanvas, message, nodesRef, projectId, resetForClearCanvas, setEmotionNodeId]);

    useCanvasKeyboard({
        enabled: projectLoaded && !readOnly && !versions.preview && !expandedNode && !activeScriptNode && !previewNode,
        exitNodeInteraction: () => {
            if (!connectingParams && !batchConnectionPreview && !pendingConnectionCreate) return restoreNodeFocus();
            cancelPendingConnectionCreate();
            return true;
        },
        onToggleAssistant: focusMode ? undefined : toggleAssistant,
        nodesRef,
        selectedNodeIdsRef,
        selectedConnectionId,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setContextMenu,
        setShortcutRequestNonce,
        setInfoNodeId,
        setCropNodeId,
        setMaskEditNodeId,
        setAnnotationNodeId,
        saveCanvasProject,
        zoomToActualSize,
        fitCanvasContent,
        fitCanvasSelection,
        undoCanvas,
        redoCanvas,
        cancelSelectionBox,
        copySelectedNodes,
        pasteCopiedNodes,
        restoreCopiedNodesFromText,
        shouldPreferCopiedNodes,
        pasteSystemClipboard,
        deleteNodes,
        deleteConnection,
        deselectCanvas,
        zoomCanvasIn,
        zoomCanvasOut,
        autoArrangeCanvasNodes,
        focusMode,
        exitFocusMode,
        toggleFocusMode,
        onOpenSearch: () => setNodeSearchOpen(true),
        beginBatchConnection: () => beginBatchConnectionMode(Array.from(selectedNodeIdsRef.current)),
    });

    const startTitleEditing = useCallback(() => {
        setTitleDraft(workspaceProject?.title || DEFAULT_NAMES.workspace);
        setTitleEditing(true);
    }, [workspaceProject?.title]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameCurrentProject(nextTitle);
        setTitleEditing(false);
    }, [renameCurrentProject, titleDraft]);

    useLayoutEffect(() => {
        if (!isNativeDesktopRuntime() || !projectLoaded || readOnly) return;
        return registerDesktopUpdatePreparation(async () => {
            if (titleEditing) finishTitleEditing();
            await persistLocalEdits();
        });
    }, [finishTitleEditing, persistLocalEdits, projectLoaded, readOnly, titleEditing]);

    const pasteAtPosition = useCallback(
        (position: Position) => {
            if (shouldPreferCopiedNodes() && pasteCopiedNodes(position)) return;
            void (async () => {
                try {
                    // 标记写入成功时仍优先系统图片，兼容截图和从外部应用复制的媒体。
                    const handled = await pasteSystemClipboard(position);
                    if (!handled) pasteCopiedNodes(position);
                } catch {
                    if (!pasteCopiedNodes(position)) message.warning("无法读取剪贴板内容");
                }
            })();
        },
        [message, pasteCopiedNodes, pasteSystemClipboard, shouldPreferCopiedNodes],
    );

    const copyingNodeContentRef = useRef(false);
    const copyNodeContentToClipboard = useCallback(
        async (node: CanvasNodeData | null) => {
            if (copyingNodeContentRef.current) return;
            copyingNodeContentRef.current = true;
            releaseCopiedNodesPastePriority();
            const content = node?.metadata?.content?.trim();
            const resourceId = resourceIdFromStorageKey(node?.metadata?.storageKey);
            const copySource = content || (node?.type === CanvasNodeType.Image && resourceId ? resourceFileUrl(resourceId) : "");
            if (!node || !copySource) {
                copyingNodeContentRef.current = false;
                message.warning("没有可复制的内容");
                return;
            }

            try {
                if (node.type === CanvasNodeType.Image) {
                    try {
                        await copyImageToSystemClipboard(copySource, node.metadata?.storageKey);
                        message.success("图片已复制到剪贴板");
                        return;
                    } catch (imageErr) {
                        const fallbackUrl = new URL(copySource, window.location.href).toString();
                        if (navigator.clipboard?.writeText) {
                            await navigator.clipboard.writeText(fallbackUrl);
                            message.info("图片无法直接复制，已复制图片地址");
                            return;
                        }
                        if (await copyToClipboard(fallbackUrl)) {
                            message.info("图片无法直接复制，已复制图片地址");
                            return;
                        }
                        throw imageErr;
                    }
                }

                if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(copySource);
                else if (!(await copyToClipboard(copySource))) throw new Error("当前浏览器不支持写入剪贴板");
                message.success(node.type === CanvasNodeType.Text ? "文本已复制" : "内容链接已复制");
            } catch (error) {
                message.error(getErrorMessage(error, "复制失败，请检查浏览器剪贴板权限"));
            } finally {
                copyingNodeContentRef.current = false;
            }
        },
        [message, releaseCopiedNodesPastePriority],
    );

    const copyNodeMediaUrlToClipboard = useCallback(
        async (node: CanvasNodeData | null) => {
            releaseCopiedNodesPastePriority();
            try {
                const storageKey = node?.metadata?.storageKey;
                const content = node?.metadata?.content?.trim();
                const resourceId = resourceIdFromStorageKey(storageKey);
                const mediaPath = content && !content.startsWith("data:") && !content.startsWith("blob:") ? content : resourceId ? resourceFileUrl(resourceId) : "";
                const mediaURL = mediaPath ? new URL(mediaPath, window.location.href).toString() : "";
                if (!mediaURL) throw new Error("当前媒体只有本地内容，没有可复制的地址");
                if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(mediaURL);
                else if (!(await copyToClipboard(mediaURL))) throw new Error("当前浏览器不支持写入剪贴板");
                message.success(node?.type === CanvasNodeType.Video ? "视频地址已复制" : "图片地址已复制");
            } catch (error) {
                message.error(getErrorMessage(error, "媒体地址复制失败"));
            }
        },
        [message, releaseCopiedNodesPastePriority],
    );

    const uploadNodeImageToArkPrivateAsset = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
                message.warning("请选择一张可用图片后再上传");
                return;
            }
            if (arkPrivateAssetUploadNodeId === node.id) return;
            const feedbackKey = `ark-private-asset-${node.id}`;
            setArkPrivateAssetUploadNodeId(node.id);
            message.loading({ key: feedbackKey, content: "正在保存并上传到方舟素材库...", duration: 0 });
            try {
                let resourceID = resourceIdFromStorageKey(node.metadata.storageKey);
                let persistedNode = node;
                if (!resourceID) {
                    const uploaded = await uploadImage(node.metadata.content);
                    resourceID = resourceIdFromStorageKey(uploaded.storageKey);
                    if (!resourceID) throw new Error(localOnly ? "图片未能保存到本地素材库，请重试" : "图片未能保存到系统素材库，请检查对象存储配置后重试");
                    handleConfigNodeChange(node.id, imageMetadata(uploaded));
                    persistedNode = { ...node, metadata: { ...node.metadata, ...imageMetadata(uploaded) } };
                }
                const asset = await ensureCanvasNodeAsset({ canvasId: projectId, domainProjectId: currentProject?.projectId, node: persistedNode, source: "canvas-manual" });
                handleConfigNodeChange(node.id, { assetId: asset.assetId });
                await syncResourceToArkPrivateAsset(resourceID);
                message.success({ key: feedbackKey, content: "已同步到方舟素材库，Seedance 将自动复用该素材", duration: 4 });
            } catch (error) {
                message.error({ key: feedbackKey, content: getErrorMessage(error, "上传到方舟素材库失败"), duration: 5 });
            } finally {
                setArkPrivateAssetUploadNodeId((current) => (current === node.id ? null : current));
            }
        },
        [arkPrivateAssetUploadNodeId, currentProject?.projectId, handleConfigNodeChange, localOnly, message, projectId],
    );

    const confirmUploadNodeImageToArkPrivateAsset = useCallback(
        (node: CanvasNodeData) => {
            modal.confirm({
                title: "上传到方舟素材库",
                content: "仅可上传你拥有肖像、版权或其他合法使用权的图片。方舟审核通过后，Seedance 会使用受控素材标识生成视频。",
                okText: "确认拥有使用权并上传",
                cancelText: "取消",
                onOk: () => uploadNodeImageToArkPrivateAsset(node),
            });
        },
        [modal, uploadNodeImageToArkPrivateAsset],
    );

    const handleCanvasContextMenu = useCallback(
        (event: ReactMouseEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-node-id],[data-connection-id]")) return;

            event.preventDefault();
            event.stopPropagation();
            if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown")) {
                setContextMenu(null);
                return;
            }

            closeConnectionCreateMenu();
            setContextMenu({ type: "canvas", x: event.clientX, y: event.clientY, position: screenToCanvas(event.clientX, event.clientY) });
        },
        [closeConnectionCreateMenu, screenToCanvas],
    );

    const handleNodeContextMenu = useCallback(
        (event: ReactMouseEvent, id: string) => {
            if (isCanvasTextEditingTarget(event.target)) return;
            event.preventDefault();
            event.stopPropagation();
            setSelectedNodeIds((current) => {
                if (current.has(id) && current.size > 1) return current;
                return new Set([id]);
            });
            setSelectedConnectionId(null);
            closeConnectionCreateMenu();
            setToolbarNodeId(null);
            setDialogNodeId(null);
            setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId: id });
        },
        [closeConnectionCreateMenu],
    );

    const [videoLibrary, setVideoLibrary] = useState<{
        canvasId: string;
        targetId: string;
        role?: VideoFrameRole;
        replaceId?: string;
    }>();
    const currentVideoReferences = useCallback((targetId: string) => {
        const target = nodesRef.current.find(node => node.id === targetId);
        const references = target ? buildCanvasNodeMentionReferenceMap(nodesRef.current, connectionsRef.current, [target]).get(targetId) || [] : [];
        const images = references.filter(item => item.kind === "image");
        return { target, images, pair: videoFramePair(target?.metadata || {}, images.map(item => item.nodeId)) };
    }, []);
    const connectVideoMaterial = useCallback((targetId: string, sourceId: string, role?: VideoFrameRole, replaceId?: string) => {
        const { target, images, pair } = currentVideoReferences(targetId);
        if (!target || !nodesRef.current.some(node => node.id === sourceId)) return;
        if (!role) {
            handleUploadedCanvasReference(sourceId, targetId);
            return;
        }
        const mode = target.metadata?.videoMode;
        if (pair[role] !== replaceId || (mode && mode !== "image_to_video")) {
            message.info("帧位已更改，新图片已保留在画布中");
            return;
        }
        const previous = images.find(image => image.nodeId === replaceId);
        if (previous) handleReplaceNodeReference(targetId, previous, sourceId);
        else handleUploadedCanvasReference(sourceId, targetId);
        handleConfigNodeChange(targetId, { videoMode: "image_to_video", videoEditOperation: "image_to_video", ...assignVideoFrame(pair, role, sourceId) });
    }, [currentVideoReferences, handleConfigNodeChange, handleReplaceNodeReference, handleUploadedCanvasReference, message]);
    const videoActionsFor = useCallback((target: CanvasNodeData): VideoMaterialActions | undefined => {
        if (readOnly || isCanvasNodeGenerating(target, runningNodeId)) return;
        const targetId = target.id;
        return {
            accept: "image/*,video/*,audio/*",
            onFiles: async (files, role) => {
                const allowed = role ? [CanvasNodeType.Image] : [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio];
                if ((role && files.length !== 1) || files.some(file => !allowed.includes(uploadNodeType(file) as CanvasNodeType))) {
                    message.warning(role ? "请选择一张图片" : "请选择图片、视频或音频");
                    return;
                }
                const expectedScope = captureUserScope();
                const replaceId = role && currentVideoReferences(targetId).pair[role];
                for (const file of files) {
                    const id = await createFileNode(file, target.position, { keepSelection: true, referenceTargetId: targetId, expectedScope });
                    if (!id || !userScopeMatches(expectedScope)) return;
                    connectVideoMaterial(targetId, id, role, replaceId);
                }
            },
            onLibrary: role => {
                setVideoLibrary({ canvasId: projectId, targetId, role, replaceId: role && currentVideoReferences(targetId).pair[role] });
                openAssetsAtPosition(target.position);
            },
            onRemoveFrame: id => {
                const reference = currentVideoReferences(targetId).images.find(item => item.nodeId === id);
                if (reference) handleRemoveNodeReference(targetId, reference);
            },
        };
    }, [readOnly, runningNodeId, projectId, currentVideoReferences, connectVideoMaterial, createFileNode, openAssetsAtPosition, handleRemoveNodeReference, message]);
    const insertVideoLibrary = async (payloads: InsertAssetPayload[], scope: CapturedUserScope) => {
        assertUserScope(scope);
        if (!videoLibrary || videoLibrary.canvasId !== projectId || readOnly) throw new Error("画布已切换，请重新选择素材");
        const { targetId, role, replaceId } = videoLibrary;
        const target = nodesRef.current.find(node => node.id === targetId);
        if (!target) throw new Error("目标节点已移除");
        if (role && (payloads.length !== 1 || payloads[0].kind !== "image")) throw new Error("请选择一张图片");
        if (payloads.some(item => item.kind === "text" || item.kind === "character")) throw new Error("请选择图片、视频或音频");
        const inserted = await insertAssetsAt(payloads, target.position, scope, targetId);
        assertUserScope(scope);
        for (const node of inserted) connectVideoMaterial(targetId, node.id, role, replaceId);
    };
    const renderCanvasNodePanel = useCallback(
        (panelNode: CanvasNodeData, close?: () => void) => {
            if (panelNode.type === CanvasNodeType.Script || panelNode.type === CanvasNodeType.Drawing) return null;
            return panelNode.type === CanvasNodeType.Config ? (
                <CanvasConfigComposer
                    model={panelNode.metadata?.model || config.videoModel}
                    value={panelNode.metadata?.composerContent ?? panelNode.metadata?.prompt ?? ""}
                    inputs={configInputsById.get(panelNode.id) || []}
                    skillReferences={skillMentionReferences}
                    generationMode={panelNode.metadata?.generationMode}
                    metadata={panelNode.metadata}
                    videoActions={videoActionsFor(panelNode)}
                    workspaceMode={workspaceMode}
                    onChange={(composerContent) => handleConfigNodeChange(panelNode.id, { composerContent })}
                    onMetadataChange={(patch) => handleConfigNodeChange(panelNode.id, patch)}
                    onClose={close ?? (() => setDialogNodeId(null))}
                />
            ) : (
                <CanvasNodePromptPanel
                    projectId={projectId}
                    node={panelNode}
                    isRunning={isCanvasNodeGenerating(panelNode, runningNodeId)}
                    mentionReferences={[
                        ...(mentionReferencesByNodeId.get(panelNode.id) || EMPTY_RESOURCE_REFERENCES),
                        ...buildCanvasResourceReferences(nodesRef.current, connectionsRef.current).filter((reference) => reference.kind === "text" && reference.nodeId !== panelNode.id && !(mentionReferencesByNodeId.get(panelNode.id) || []).some((active) => active.nodeId === reference.nodeId)),
                    ]}
                    onAddReference={(nodeId, reference) => {
                        if (reference.active || reference.assetId || reference.kind === "skill") return reference;
                        if (reference.kind !== "text" || !reference.nodeId || reference.nodeId === nodeId) return undefined;
                        try {
                            const linked = connectCanvasTextMention(nodesRef.current, connectionsRef.current, nodeId, reference.nodeId, nanoid());
                            nodesRef.current = linked.nodes;
                            connectionsRef.current = linked.connections;
                            setNodes(linked.nodes);
                            setConnections(linked.connections);
                            return linked.reference;
                        } catch (cause) {
                            message.warning(getErrorMessage(cause, "文本引用失败"));
                            return undefined;
                        }
                    }}
                    onPromptChange={handleNodePromptChange}
                    onConfigChange={handleConfigNodeChange}
                    onGenerate={handleGenerateNode}
                    onOpenTextEditor={readOnly ? undefined : openTextNodeEditor}
                    onImagePreset={openImagePreset}
                    onChooseStyle={readOnly || linkedProjectId ? undefined : chooseProjectStyle}
                    onUploadImage={readOnly ? undefined : (nodeId) => handleUploadRequest(nodeId, undefined, true)}
                    onUploadReference={readOnly ? undefined : handleReferenceUploadRequest}
                    videoActions={videoActionsFor(panelNode)}
                    onRemoveReference={handleRemoveNodeReference}
                    onReorderReferences={handleReorderNodeReferences}
                    onReplaceReference={handleReplaceNodeReference}
                    onReplaceReferenceFiles={handleReplaceNodeReferenceFiles}
                    onClose={close ?? (() => setDialogNodeId(null))}
                    onNodeMouseDown={close ? undefined : handleNodeMouseDown}
                    workspaceMode={workspaceMode}
                    onImageSettingsOpenChange={(open) => {
                        setNodeImageSettingsOpen(open);
                        if (open) setToolbarNodeId(null);
                    }}
                />
            );
        },
        [
            chooseProjectStyle,
            linkedProjectId,
            configInputsById,
            handleConfigNodeChange,
            handleGenerateNode,
            handleNodePromptChange,
            handleReferenceUploadRequest,
            videoActionsFor,
            handleRemoveNodeReference,
            handleReorderNodeReferences,
            handleReplaceNodeReference,
            handleReplaceNodeReferenceFiles,
            handleUploadRequest,
            mentionReferencesByNodeId,
            message,
            openImagePreset,
            openTextNodeEditor,
            projectId,
            readOnly,
            runningNodeId,
            skillMentionReferences,
            workspaceMode,
        ],
    );

    const renderCanvasNodeContent = useCallback(
        (contentNode: CanvasNodeData) => {
            if (contentNode.metadata?.workflowKind === "styleboard" && !contentNode.metadata.content) {
                return <CanvasStylePlaceholderNodeContent onChoose={() => setStylePickerOpen(true)} />;
            }
            if (contentNode.metadata?.workflowKind === "story_input") {
                return <CanvasStoryInputNodeContent node={contentNode} onEdit={() => {
                    focusCanvasNode(contentNode.id);
                    queueMicrotask(() => openTextNodeEditor(contentNode));
                }} />;
            }
            if (contentNode.type === CanvasNodeType.BatchTable) {
                return (
                    <CanvasBatchTableNodeContent
                        node={contentNode}
                        nodes={nodesRef.current}
                        connections={connections}
                        batch={visibleGenerationBatch(contentNode)}
                        theme={theme}
                        onPatchTable={(patch) => patchBatchTable(contentNode.id, patch)}
                        onAddRow={() => addBatchRow(contentNode.id)}
                        onRemoveRow={(rowId) => removeBatchRow(contentNode.id, rowId)}
                        onUpdateRow={(rowId, patch) => updateBatchRow(contentNode.id, rowId, patch)}
                        onFillRows={() => fillRowsFromConnections(contentNode.id)}
                        onGenerate={(rowIds) => void generateBatchRows(contentNode.id, rowIds)}
                        onRetryItem={(batchId, itemId) => retryFailedBatchItems(contentNode.id, batchId, itemId)}
                        onAddReferenceColumn={() => addBatchReferenceColumn(contentNode.id)}
                        onRemoveReferenceColumn={() => removeBatchReferenceColumn(contentNode.id)}
                        onFocusOutput={(nodeId) => focusCanvasImageNode(nodeId)}
                        onReorderReferenceColumns={(fromColumnId, toColumnId) => reorderBatchReferenceColumns(contentNode.id, fromColumnId, toColumnId)}
                        onMoveReferenceCell={(sourceRowId, sourceColumnIndex, targetRowId, targetColumnIndex) => moveBatchReferenceCell(contentNode.id, sourceRowId, sourceColumnIndex, targetRowId, targetColumnIndex)}
                        onUploadReference={(rowId, columnIndex, file) => {
                            const row = contentNode.metadata?.batchTable?.rows.find((item) => item.id === rowId);
                            const existingId = row?.inputNodeIds[columnIndex];
                            if (existingId) {
                                void replaceNodeMedia(existingId, file);
                                return;
                            }
                            void createFileNode(file, { x: contentNode.position.x - 180, y: contentNode.position.y + columnIndex * 90 }).then((insertedId) => {
                                if (!insertedId) return;
                                const currentRow = nodesRef.current.find((item) => item.id === contentNode.id)?.metadata?.batchTable?.rows.find((item) => item.id === rowId);
                                const ids = [...(currentRow?.inputNodeIds || [])];
                                while (ids.length <= columnIndex) ids.push("");
                                ids[columnIndex] = insertedId;
                                updateBatchRow(contentNode.id, rowId, { inputNodeIds: ids });
                            });
                        }}
                        onConnectStart={(event, handleId) => handleConnectStart(event, contentNode.id, "target", handleId)}
                        onConnectDrop={(event, handleId) => handleConnectDrop(event, contentNode.id, handleId)}
                    />
                );
            }
            if (contentNode.type === CanvasNodeType.Script) {
                const pipeline = deriveStoryboardPipelineProgress(contentNode, nodesRef.current, connectionsRef.current);
                return (
                    <CanvasScriptNodeContent
                        node={contentNode}
                        nodes={nodesRef.current}
                        batch={visibleGenerationBatch(contentNode)}
                        pipeline={pipeline}
                        scale={viewport.k}
                        mentionReferences={mentionReferencesByNodeId.get(contentNode.id) || EMPTY_RESOURCE_REFERENCES}
                        onOpen={() => openNode(contentNode, "script")}
                        onCreateImageNodes={() => createScriptImageNodes(contentNode.id)}
                        onCreateVideoNodes={() => createScriptVideoNodes(contentNode.id)}
                        onGenerateImages={(rowIds) => void generateScriptImages(contentNode.id, rowIds)}
                        onGenerateVideos={(rowIds) => (contentNode.metadata?.storyboardVideoInputMode === "keyframe" ? void generateScriptVideos(contentNode.id, rowIds) : void createAndGenerateScriptVideos(contentNode.id, rowIds))}
                        onVideoInputModeChange={(storyboardVideoInputMode) => handleConfigNodeChange(contentNode.id, { storyboardVideoInputMode })}
                        onMergeVideos={() => void mergeVideosByIds(pipeline.successfulVideoNodeIds)}
                        onCreateActionBoards={() => void createScriptActionBoards(contentNode.id)}
                        onRetryBatch={(batchId) => retryFailedBatchItems(contentNode.id, batchId)}
                        onRetryBatchItem={(batchId, itemId) => retryFailedBatchItems(contentNode.id, batchId, itemId)}
                        onStopBatch={(batchId) => stopRemainingBatchItems(contentNode.id, batchId)}
                        onAddRow={() => addScriptRow(contentNode.id)}
                        onRemoveRow={(rowId) => removeScriptRow(contentNode.id, rowId)}
                        onUpdateRow={(rowId, patch) => updateScriptRow(contentNode.id, rowId, patch)}
                        onPromptChange={(composerContent) => handleConfigNodeChange(contentNode.id, { composerContent })}
                        onGenerateScript={(prompt) => void generateScriptRows(contentNode.id, prompt)}
                        onModelChange={(model) => handleConfigNodeChange(contentNode.id, { model })}
                        onShotDurationChange={(duration: StoryboardShotDuration) => handleConfigNodeChange(contentNode.id, { storyboardShotDuration: duration })}
                        onShotCountChange={(count: StoryboardShotCount) => handleConfigNodeChange(contentNode.id, { storyboardShotCount: count })}
                        workspaceMode={workspaceMode}
                        onComposerHeightChange={(height) => {
                            if (contentNode.metadata?.locked || liveEditor.current.readOnly) return;
                            if (contentNode.metadata?.storyboardComposerHeight === height) return;
                            handleConfigNodeChange(contentNode.id, { storyboardComposerHeight: height });
                            const minHeight = storyboardMinNodeHeight(height);
                            if (contentNode.height < minHeight) handleNodeResize(contentNode.id, contentNode.width, minHeight);
                        }}
                        onConnectStart={(event, rowId, handleType) => handleConnectStart(event, contentNode.id, handleType, rowId === "context" ? "storyboard:context" : `row:${rowId}`)}
                        initialScrollTop={scriptScrollTopById[contentNode.id]}
                        onScrollTopChange={(scrollTop) => setScriptScrollTopById((current) => (current[contentNode.id] === scrollTop ? current : { ...current, [contentNode.id]: scrollTop }))}
                    />
                );
            }
            return (
                <CanvasConfigNodePanel
                    node={contentNode}
                    isRunning={isCanvasNodeGenerating(contentNode, runningNodeId)}
                    inputSummary={getInputSummary(configInputsById.get(contentNode.id) || [])}
                    onConfigChange={handleConfigNodeChange}
                    onComposerToggle={() => setDialogNodeId((current) => (current === contentNode.id ? null : contentNode.id))}
                    onGenerate={(nodeId) => {
                        const target = nodesRef.current.find((item) => item.id === nodeId);
                        void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                    }}
                    workspaceMode={workspaceMode}
                />
            );
        },
        [
            addBatchReferenceColumn,
            addBatchRow,
            addScriptRow,
            configInputsById,
            connections,
            createAndGenerateScriptVideos,
            createScriptActionBoards,
            createScriptImageNodes,
            createScriptVideoNodes,
            openNode,
            scriptScrollTopById,
            fillRowsFromConnections,
            focusCanvasImageNode,
            generateBatchRows,
            generateScriptImages,
            generateScriptRows,
            generateScriptVideos,
            handleConfigNodeChange,
            handleConnectDrop,
            handleConnectStart,
            handleGenerateNode,
            handleRemoveNodeReference,
            handleNodeResize,
            mentionReferencesByNodeId,
            mergeVideosByIds,
            focusCanvasNode,
            openTextNodeEditor,
            patchBatchTable,
            removeBatchReferenceColumn,
            removeBatchRow,
            removeScriptRow,
            retryFailedBatchItems,
            runningNodeId,
            stopRemainingBatchItems,
            theme,
            updateBatchRow,
            updateScriptRow,
            viewport.k,
            workspaceMode,
        ],
    );

    const retryCanvasNode = useCallback(
        (node: CanvasNodeData) => {
            const plan = canvasNodeRetryPlan(node, nodesRef.current);
            if (plan.kind === "history") {
                setGenerationHistoryOpen(true);
                return;
            }
            if (plan.kind === "script-empty") {
                message.warning("分镜脚本缺少剧情内容，无法重试");
                return;
            }
            if (plan.kind === "script") {
                void generateScriptRows(node.id, plan.prompt);
                return;
            }
            if (plan.kind === "image-batch-empty") {
                message.info("当前批次没有需要重试的失败图片");
                return;
            }
            if (plan.kind === "image-batch-root") {
                retryImageBatchChildren(node.id, plan.children);
                return;
            }
            if (plan.kind === "image-batch-child") {
                void handleRetryNode(node).finally(() => reconcileImageBatchRootNode(plan.rootId));
                return;
            }
            void handleRetryNode(node);
        },
        [generateScriptRows, handleRetryNode, message, nodesRef, reconcileImageBatchRootNode, retryImageBatchChildren, setGenerationHistoryOpen],
    );

    const selectAssistantNodes = useCallback((nodeIds: string[]) => {
        if (liveEditor.current.readOnly || liveEditor.current.projectId !== projectId) return;
        const { collapsedFrames, collapsedBatches } = assistantNodeTargets(nodeIds, nodeById);
        collapsedFrames.forEach(toggleFrameCollapsed);
        collapsedBatches.forEach(toggleBatchExpanded);
        replaceCanvasSelection(nodeIds);
    }, [nodeById, projectId, replaceCanvasSelection, toggleBatchExpanded, toggleFrameCollapsed]);

    // 查看消息中的引用只移动视野并高亮，避免改动输入框正在引用的选区。
    const locateAssistantNodes = useCallback(
        (nodeIds: string[]) => {
            const { visibleIds } = assistantNodeTargets(nodeIds, nodeById);
            if (!visibleIds.size) {
                message.info("这些节点已经不在画布上了");
                return;
            }
            showAssistantNodes([...visibleIds]);
        },
        [showAssistantNodes, message, nodeById],
    );

    const locateStoryboardRow = useCallback((nodeId: string, rowId: string, selectNode = false) => {
        const script = nodesRef.current.find(node => node.id === nodeId);
        if (!script?.metadata?.storyboard?.rows.some(item => item.id === rowId)) {
            message.info("这条分镜已不在当前稿里");
            return;
        }
        setAssistantScriptFocus({ nodeId, rowId });
        openNode(script, "script", selectNode);
    }, [message, nodesRef, openNode]);

    const openCanvasNodeTaskDetails = useCallback(
        (node: CanvasNodeData) => {
            void openNodeTaskDetails(node);
        },
        [openNodeTaskDetails],
    );
    const activeTasksRef = useRef(activeTasks);
    activeTasksRef.current = activeTasks;
    const handleCancelNodeTask = useCallback(
        async (node: CanvasNodeData) => {
            const taskId = node.metadata?.taskId;
            if (!taskId) return;
            const scope = captureUserScope();
            try {
                const task = activeTasksRef.current.find((item) => item.id === taskId) ?? (await queryGenerationTask(taskId));
                assertUserScope(scope);
                cancelCanvasTask(task);
            } catch (error) {
                message.error(getErrorMessage(error, "读取任务失败"));
            }
        },
        [cancelCanvasTask, message],
    );
    const handleConnectionSelect = useCallback(
        (connectionId: string) => {
            setSelectedConnectionId(connectionId);
            selectedNodeIdsRef.current = new Set();
            setSelectedNodeIds(new Set());
            setContextMenu(null);
        },
        [selectedNodeIdsRef, setContextMenu, setSelectedConnectionId, setSelectedNodeIds],
    );
    const handleConnectionContextMenu = useCallback(
        (event: ReactMouseEvent<SVGPathElement>, connectionId: string) => {
            setSelectedConnectionId(connectionId);
            selectedNodeIdsRef.current = new Set();
            setSelectedNodeIds(new Set());
            closeConnectionCreateMenu();
            setContextMenu({ type: "connection", x: event.clientX, y: event.clientY, connectionId });
        },
        [closeConnectionCreateMenu, selectedNodeIdsRef, setContextMenu, setSelectedConnectionId, setSelectedNodeIds],
    );
    const handleCancelImageCrop = useCallback(() => setCropNodeId(null), [setCropNodeId]);
    const handleConfirmImageCrop = useCallback((node: CanvasNodeData, crop: Parameters<typeof cropImageNode>[1]) => cropImageNode(node, crop), [cropImageNode]);
    const handleCancelAnnotation = useCallback(() => setAnnotationNodeId(null), [setAnnotationNodeId]);
    const handleConfirmAnnotation = useCallback(
        async (node: CanvasNodeData, dataUrl: string) => {
            await saveAnnotatedImageNode(node, dataUrl);
            setAnnotationNodeId(null);
        },
        [saveAnnotatedImageNode, setAnnotationNodeId],
    );
    const handleCancelMaskEdit = useCallback(() => setMaskEditNodeId(null), [setMaskEditNodeId]);
    const handleConfirmMaskEdit = useCallback((node: CanvasNodeData, payload: Parameters<typeof editImageNode>[1]) => editImageNode(node, payload), [editImageNode]);
    const handleCancelVideoCrop = useCallback(() => setVideoCropNodeId(null), [setVideoCropNodeId]);
    const handleConfirmVideoCrop = useCallback(
        (node: CanvasNodeData, crop: Parameters<typeof cropVideoNode>[1], sourceDimensions: Parameters<typeof cropVideoNode>[2]) => cropVideoNode(node, crop, sourceDimensions),
        [cropVideoNode],
    );
    const openCanvasNodeVersions = useCallback((node: CanvasNodeData) => setVersionCompareRootId(node.metadata?.versionOfNodeId || node.id), []);
    const viewCanvasNodeImage = useCallback((node: CanvasNodeData) => setPreviewNodeId(node.id), []);
    const locateProjectStyleNode = useCallback(() => {
        const styleNode = nodesRef.current.find((node) => node.type === CanvasNodeType.Text && node.metadata?.workflowKind === "styleboard");
        if (!styleNode) {
            message.info("作品画风节点正在同步，请稍后再试");
            return;
        }
        focusCanvasNode(styleNode.id);
    }, [focusCanvasNode, message, nodesRef]);
    // 搜索弹窗、节点面板和任务面板共用的定位：所在背板或批次折叠着就先展开，再选中并带到可见区域。
    const locateCanvasNode = useCallback((nodeId: string) => {
        const byId = new Map(nodesRef.current.map((node) => [node.id, node]));
        const target = byId.get(nodeId);
        if (!target) {
            message.info("这个节点已经不在画布上了");
            return;
        }
        const parent = target.parentId ? byId.get(target.parentId) : null;
        if (parent?.metadata?.frame?.collapsed) toggleFrameCollapsed(parent.id);
        const batchRoot = target.metadata?.batchRootId ? byId.get(target.metadata.batchRootId) : null;
        if (batchRoot && !batchRoot.metadata?.imageBatchExpanded) toggleBatchExpanded(batchRoot.id);
        const selection = new Set([nodeId]);
        selectedNodeIdsRef.current = selection;
        setSelectedNodeIds(selection);
        setSelectedConnectionId(null);
        focusCanvasNode(nodeId);
    }, [focusCanvasNode, message, nodesRef, selectedNodeIdsRef, setSelectedConnectionId, setSelectedNodeIds, toggleBatchExpanded, toggleFrameCollapsed]);
    // 任务面板「放回画布」：先读任务详情并核对属于当前画布、确有可用结果，再走生成历史的插入流程。
    const restoreGenerationTask = useCallback(async (task: GenerationTask) => {
        const expectedScope = captureUserScope();
        try {
            const detail = assertCanvasGenerationHistoryTaskForInsert(await queryGenerationTask(task.id, { expectedScope }), { projectId, expectedId: task.id });
            if (!userScopeMatches(expectedScope)) return;
            await insertGenerationHistoryTask(detail);
        } catch (error) {
            if (isUserScopeAbandonedError(error) || !userScopeMatches(expectedScope)) return;
            message.error(getErrorMessage(error, "生成结果无法放回画布"));
        }
    }, [insertGenerationHistoryTask, message, projectId]);
    const sidePanelActions = useMemo<CanvasSidePanelActions>(() => ({
        locateNode: locateCanvasNode,
        renameNode: handleNodeTitleChange,
        retryNode: retryCanvasNode,
        reloadNodeResource: reloadCanvasNodeResource,
        retrieveProviderResult: retrieveNodeProviderResult,
        openNodeTaskDetails: openCanvasNodeTaskDetails,
        cancelNodeTask: (node) => void handleCancelNodeTask(node),
        cancelTask: cancelCanvasTask,
        restoreTask: restoreGenerationTask,
        insertAssets: insertAssetsAt,
        uploadFiles: () => handleUploadRequest(),
        addProjectChapter: handleProjectChapterInsert,
        locateProjectStyle: locateProjectStyleNode,
    }), [cancelCanvasTask, handleCancelNodeTask, handleNodeTitleChange, handleProjectChapterInsert, handleUploadRequest, insertAssetsAt, locateCanvasNode, locateProjectStyleNode, openCanvasNodeTaskDetails, reloadCanvasNodeResource, restoreGenerationTask, retrieveNodeProviderResult, retryCanvasNode]);
    // 专注模式和版本预览时不显示面板栏；画布窄于 720px 时面板改为抽屉。
    const sidePanelVisible = !focusMode && !versions.preview;
    const sidePanelCompact = size.width < 720;
    const linkedProjectDetail = linkedProjectQuery.data;
    const sidePanelLinkedProject = useMemo(
        () => (linkedProjectId ? { id: linkedProjectId, name: linkedProjectDetail?.project.name || "作品", detail: linkedProjectDetail } : undefined),
        [linkedProjectDetail, linkedProjectId],
    );
    const emptyCanvasState = nodes.length > 0 ? null : linkedProjectId ? (
        <CanvasLinkedProjectEmptyState
            projectName={linkedProjectQuery.data?.project.name || workspaceProject?.title || "作品画布"}
            hasChapter={Boolean(linkedProjectQuery.data?.units.length)}
            onAddFirstChapter={() => {
                const first = linkedProjectQuery.data?.units.slice().sort((left, right) => left.position - right.position)[0];
                if (first) void handleProjectChapterInsert({ id: first.id, projectId: linkedProjectId, title: first.title, position: first.position });
            }}
            onOpenAssets={() => openProjectAssets()}
            onAddText={() => createNode(CanvasNodeType.Text)}
        />
    ) : (
        <CanvasFreeformEmptyState />
    );
    if (!projectLoaded && loadError)
        return (
            <main className="flex h-full flex-col items-center justify-center gap-4">
                <p role="alert">{loadError}</p>
                <Button onClick={retryLoad}>重新加载</Button>
                <Link to={ROUTES.library}>返回画布库</Link>
            </main>
        );
    if (!projectLoaded) return <CanvasRefreshShell />;

    return (
        <>
            {deletingCanvas ? <CanvasDeleteConfirmation scope={deletingCanvas.scope} title="删除画布？"
                description={`将删除「${canvasProjects.find((canvas) => canvas.id === deletingCanvas.id)?.title || "该画布"}」，里面的节点和连线也会一起移除。`}
                onCancel={() => setDeletingCanvas(null)} onConfirm={async (assertCurrent) => {
                    if (deletingCanvas.id === projectId) await deleteCurrentProject();
                    else await deleteWorkspaceCanvasProjects([deletingCanvas.id]);
                    assertCurrent();
                    message.success("画布已删除");
                }} /> : null}
            <a
                href="#canvas-main"
                onClick={(event) => {
                    event.preventDefault();
                    canvasMainRef.current?.focus();
                }}
                className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[var(--z-toast)] focus:rounded-md focus:border focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg"
            >
                跳转到画布主内容
            </a>
            <main ref={canvasMainRef} id="canvas-main" data-canvas-theme={colorTheme} data-canvas-readonly={readOnly ? "true" : "false"} data-canvas-occlusion-root tabIndex={-1} className="canvas-workbench-theme relative flex h-full min-h-0 overflow-hidden outline-none" style={{ ...(colorTheme === "dark" ? darkCanvasWorkbenchColors : undefined), background: resolvedCanvasAppearance.background, color: theme.node.text }}>
                <CanvasOverlayLayerProvider>
                    <div className="canvas-editor-shell relative flex min-w-0 flex-1" data-canvas-multiselect={selectedNodeIds.size > 1 || undefined} data-canvas-editor-panel-open={dialogNode || textEditorNodeId ? "true" : "false"} data-canvas-toolbar-node={toolbarNode?.id || undefined}>
                    {/* overflow: clip：节点面板超出视口时，focus/scrollIntoView 不能滚动这一层，否则顶栏和底部工具栏会整体错位；不支持 clip 时回落到 overflow-hidden。 */}
                    <section data-canvas-editor data-canvas-side-panel={sidePanelVisible && sidePanel.panel && !sidePanelCompact ? "open" : "closed"} inert={Boolean(versions.preview)} style={{ visibility: versions.preview ? "hidden" : undefined, opacity: versions.preview ? 0 : undefined, overflow: "clip" }} className="relative min-w-0 flex-1 flex flex-col min-h-0 overflow-hidden">
                        {!focusMode ? (
                            <CanvasTopBar
                                workspaceView={workspaceView}
                                onWorkspaceViewChange={(view) => {
                                    if (view === "storyboard") {
                                        const script = nodesRef.current.find(node => node.type === CanvasNodeType.Script && selectedNodeIds.has(node.id)) ?? nodesRef.current.find(node => node.type === CanvasNodeType.Script);
                                        if (script) {
                                            setWorkspaceView(view);
                                            openNode(script, "script");
                                            if (!readOnly) focusCanvasNode(script.id);
                                        } else {
                                            message.info("请在添加节点中选择「文档」编写剧本");
                                        }
                                    } else {
                                        setWorkspaceView(view);
                                        setScriptEditorNodeId(null);
                                    }
                                }}
                                syncStatus={<CanvasSyncStatus projectId={projectId} onLoadLatest={reloadLatestCanvasProject} onOpenVersions={openVersions} />}
                                readOnly={readOnly}
                                onDuplicateProject={duplicateCurrentProject}
                                title={workspaceTitle}
                                titleDraft={titleDraft}
                                isTitleEditing={titleEditing}
                                onTitleDraftChange={setTitleDraft}
                                onStartTitleEditing={startTitleEditing}
                                onFinishTitleEditing={finishTitleEditing}
                                onCancelTitleEditing={() => setTitleEditing(false)}
                                canUndo={historyState.canUndo}
                                canRedo={historyState.canRedo}
                                onCreateCanvas={createAndOpenCanvas}
                                projectCanvases={canvasProjects}
                                currentCanvasId={projectId}
                                onSwitchCanvas={(id) => navigate(canvasPath(id))}
                                onOpenCanvasInNewWindow={openCanvasInNewWindow}
                                onRenameCanvas={renameCanvasFromMenu}
                                onDuplicateCanvas={duplicateCanvasFromMenu}
                                onDeleteCanvas={deleteCanvasFromMenu}
                                onSave={() => void saveCanvasProject()}
                                onForceSave={confirmForceSaveCanvas}
                                localOnly={localOnly}
                                onImportImage={() => handleUploadRequest()}
                                onImportLibTV={() => setLibTVImportOpen(true)}
                                onImportTapNow={() => setTapNowImportOpen(true)}
                                onUndo={undoCanvas}
                                onRedo={redoCanvas}
                                mediaPerformanceMode={mediaPerformanceMode}
                                onMediaPerformanceModeChange={setMediaPerformanceMode}
                                onOpenSearch={() => setNodeSearchOpen(true)}
                                projectContext={
                                    shortDramaEnabled && currentProject?.projectId
                                        ? {
                                              ...canvasContext,
                                              projectId: currentProject.projectId,
                                              projectName: linkedProjectQuery.data?.project.name || workspaceProject?.title || currentProject.title,
                                          }
                                        : undefined
                                }
                                onEnterFocusMode={enterFocusMode}
                            />
                        ) : null}

                        <div className="relative flex min-h-0 min-w-0 flex-1">
                            <div className="relative min-w-0 flex-1 overflow-hidden">
                                <InfiniteCanvas
                                    interactive={!versions.preview && !readOnly}
                                    containerRef={containerRef}
                                    viewport={viewport}
                                    appearance={canvasAppearance}
                                    backgroundMode={backgroundMode}
                                    onSelectedImageWheel={readOnly ? undefined : handleSelectedImageWheel}
                                    graphicsLayer={
                                        <>
                                            <CanvasProjectConnections
                                                containerRef={containerRef}
                                                viewport={viewport}
                                                displayConnections={renderedConnections}
                                                selectedConnectionId={selectedConnectionId}
                                                relatedConnectionIds={relatedHighlight.connectionIds}
                                                scriptScrollTopById={scriptScrollTopById}
                                                onConnectionSelect={handleConnectionSelect}
                                                onConnectionContextMenu={handleConnectionContextMenu}
                                            />
                                            <CanvasLeaferGraphicsLayer
                                                containerRef={containerRef}
                                                viewport={viewport}
                                                theme={theme}
                                                selectionBox={selectionBox}
                                                selectedNodeBounds={selectedNodeBounds}
                                                alignmentGuides={alignmentGuides}
                                            />
                                            <CanvasConnectionDrafts
                                                containerRef={containerRef}
                                                viewport={viewport}
                                                theme={theme}
                                                connectingParams={connectingParams}
                                                batchConnectionPreview={batchConnectionPreview}
                                                mouseWorld={mouseWorld}
                                                connectionTargetNodeId={connectionTargetNodeId}
                                                connectionTargetHandleId={connectionTargetHandleId}
                                                nodeById={nodeById}
                                                scriptScrollTopById={scriptScrollTopById}
                                            />
                                        </>
                                    }
                                    onViewportChange={handleViewportChange}
                                    onViewportPreviewChange={handleViewportPreviewChange}
                                    onCanvasMouseDown={handleCanvasMouseDown}
                                    boxSelectEnabled={canvasTool === "box-select"}
                                    onCanvasDoubleClick={handleCanvasDoubleClick}
                                    onCanvasDeselect={deselectCanvas}
                                    onContextMenu={readOnly ? undefined : handleCanvasContextMenu}
                                    onDrop={handleDrop}
                                    onFileDragEnter={handleFileDragEnter}
                                    onFileDragLeave={handleFileDragLeave}
                                    onFileDragOver={handleFileDragOver}
                                >
                                    <CanvasNodeActionContext.Provider value={canvasNodeActions}>
                                        <CanvasNodeGraphContext.Provider value={nodeGraphContext}>
                                            <CanvasProjectWorldLayers
                                                connectionApproach={connectionApproach}
                                                readOnly={readOnly || Boolean(versions.preview)}
                                                projectId={projectId}
                                                viewportScale={viewport.k}
                                                connectingParams={connectingParams}
                                                openConnection={pendingConnectionCreate?.quick ? pendingConnectionCreate.connection : null}
                                                mouseWorld={mouseWorld}
                                                connectionTargetNodeId={connectionTargetNodeId}
                                                nodeById={nodeById}
                                                visibleNodes={visibleNodes}
                                                immediateRenderNodeIds={immediateRenderNodeIds}
                                                renderViewBounds={renderViewBounds}
                                                nodeRenderLODById={nodeRenderLODById}
                                                nodeStackOrder={nodeStackOrder}
                                                frameChildrenById={frameChildrenById}
                                                linkedFolderPreviewNodesById={linkedFolderPreviewNodesById}
                                                dragPreview={dragPreview}
                                                selectedNodeIds={selectedNodeIds}
                                                frameDropTargetId={frameDropTargetId}
                                                relatedNodeIds={relatedHighlight.nodeIds}
                                                activeNodeId={activeNodeId}
                                                selectionBox={selectionBox}
                                                batchChildCountById={batchChildCountById}
                                                collapsingBatchIds={collapsingBatchIds}
                                                openingBatchIds={openingBatchIds}
                                                batchMotionById={batchMotionById}
                                                showImageInfo={showImageInfo}
                                                reduceMediaEffects={reduceMediaEffects}
                                                resourceReferenceByNodeId={resourceReferenceByNodeId}
                                                mentionReferencesByNodeId={mentionReferencesByNodeId}
                                                mediaEffectsDisabledNodeId={emotionNodeId}
                                                selectedNodeBounds={selectedNodeBounds}
                                                batchSourceNodeIds={batchSourceNodeIds}
                                                batchConnectionPreview={batchConnectionPreview}
                                                selectionBoundsElementRef={selectionBoundsElementRef}
                                                renderCanvasNodeContent={renderCanvasNodeContent}
                                                onNodeMouseDown={handleNodeMouseDown}
                                                onNodeHoverStart={handleCanvasNodeHoverStart}
                                                onNodeHoverEnd={handleCanvasNodeHoverEnd}
                                                onConnectStart={handleConnectStart}
                                                onConnectionRailActivate={handleConnectionRailActivate}
                                                onNodeResize={handleNodeResize}
                                                onToggleFrame={handleFrameToggle}
                                                onFolderStyleChange={handleFolderStyleChange}
                                                onFolderThemeChange={handleFolderThemeChange}
                                                onNodeTitleChange={handleNodeTitleChange}
                                                onNodeContextMenu={handleNodeContextMenu}
                                                onNodeContentChange={handleNodeContentChange}
                                                onToggleBatch={toggleBatchExpanded}
                                                onSetBatchPrimary={setBatchPrimary}
                                                onRetry={retryCanvasNode}
                                                onReloadResource={reloadCanvasNodeResource}
                                                onOpenTaskDetails={openCanvasNodeTaskDetails}
                                                onCancelTask={handleCancelNodeTask}
                                                onOpenVersions={openCanvasNodeVersions}
                                                onViewImage={viewCanvasNodeImage}
                                                onReplaceMedia={replaceCanvasNodeMedia}
                                                onOpenTextEditor={openTextNodeEditor}
                                                onOpenDrawing={openDrawingNode}
                                                onStartBatchConnection={startBatchConnection}
                                                imageCropNodeId={cropNodeId}
                                                onCancelImageCrop={handleCancelImageCrop}
                                                onConfirmImageCrop={handleConfirmImageCrop}
                                                annotationNodeId={annotationNodeId}
                                                onCancelAnnotation={handleCancelAnnotation}
                                                onConfirmAnnotation={handleConfirmAnnotation}
                                                maskEditNodeId={maskEditNodeId}
                                                maskEditConfig={maskEditNode ? { ...effectiveConfig, model: maskEditNode.metadata?.model || effectiveConfig.model, imageModel: maskEditNode.metadata?.model || effectiveConfig.imageModel, size: maskEditNode.metadata?.size || effectiveConfig.size, quality: maskEditNode.metadata?.quality || effectiveConfig.quality, count: String(maskEditNode.metadata?.count || effectiveConfig.count) } : effectiveConfig}
                                                onCancelMaskEdit={handleCancelMaskEdit}
                                                onConfirmMaskEdit={handleConfirmMaskEdit}
                                                videoCropNodeId={videoCropNodeId}
                                                onCancelVideoCrop={handleCancelVideoCrop}
                                                onConfirmVideoCrop={handleConfirmVideoCrop}
                                            />
                                        </CanvasNodeGraphContext.Provider>
                                    </CanvasNodeActionContext.Provider>
                                </InfiniteCanvas>

                                {sidePanelVisible ? (
                                    <CanvasSidePanels
                                        addSlotRef={setAddSlot}
                                        shortcutRequestNonce={shortcutRequestNonce}
                                        onChooseStyle={linkedProjectId ? undefined : chooseProjectStyle}
                                        panel={sidePanel.panel}
                                        onPanelChange={(next) => { if (next) versions.close(); sidePanel.setPanel(next); }}
                                        compact={sidePanelCompact}
                                        theme={colorTheme}
                                        projectId={projectId}
                                        linkedProject={sidePanelLinkedProject}
                                        nodes={nodes}
                                        selectedNodeIds={selectedNodeIds}
                                        activeTasks={activeTasks}
                                        personalAssets={assets}
                                        readOnly={readOnly}
                                        actions={sidePanelActions}
                                        onOpenGenerationHistory={readOnly ? undefined : () => setGenerationHistoryOpen(true)}
                                        versionsOpen={versions.open}
                                        onToggleVersions={toggleVersions}
                                    />
                                ) : null}

                                {focusMode ? (
                                    <CanvasFocusModeBar
                                        syncStatus={<CanvasSyncStatus projectId={projectId} onLoadLatest={reloadLatestCanvasProject} onOpenVersions={openVersions} />}
                                        versionsOpen={versions.open}
                                        onToggleVersions={toggleVersions}
                                        dockRevealed={focusDockRevealed}
                                        zoomPercent={viewport.k}
                                        onToggleDock={() => setFocusDockRevealed((value) => !value)}
                                        onExit={exitFocusMode}
                                        onZoomIn={zoomCanvasIn}
                                        onZoomOut={zoomCanvasOut}
                                        onFit={fitCanvasContent}
                                    />
                                ) : null}

                                <CanvasFileDropOverlay active={fileDropActive} theme={theme} />

                                {!readOnly ? emptyCanvasState : null}

                                {(!focusMode || (!readOnly && focusDockRevealed)) ? (
                                    <CanvasToolbar
                                        addSlot={sidePanelVisible ? addSlot : null}
                                        readOnly={readOnly}
                                        view={focusMode ? undefined : {
                                            scale: viewport.k,
                                            containerRef,
                                            onScaleChange: setZoomScale,
                                            onFitContent: fitCanvasContent,
                                            onAutoArrange: readOnly ? undefined : autoArrangeCanvasNodes,
                                            assistantNodeIds: lastCreatedIds,
                                        }}
                                        isMiniMapOpen={isMiniMapOpen}
                                        onMiniMapChange={(open) => {
                                            setIsMiniMapOpen(open);
                                            scopedLocalStorage.setItem(STORAGE_KEYS.canvasMinimap, open ? "1" : "0");
                                        }}
                                        selectedCount={selectedNodeIds.size}
                                        workspaceMode={workspaceMode}
                                        canvasTool={canvasTool}
                                        onToolChange={setCanvasTool}
                                        isProjectLinked={Boolean(linkedProjectId)}
                                        canUndo={historyState.canUndo}
                                        canRedo={historyState.canRedo}
                                        appearance={canvasAppearance}
                                        backgroundMode={backgroundMode}
                                        onAddImage={() => createNode(CanvasNodeType.Image)}
                                        onAddVideo={() => createNode(CanvasNodeType.Video)}
                                        onAddAudio={() => createNode(CanvasNodeType.Audio)}
                                        onAddText={() => createNode(CanvasNodeType.Text)}
                                        onAddCharacter={() => openCharacterEditor()}
                                        onChooseStyle={() => setStylePickerOpen(true)}
                                        onAddFolder={createFolder}
                                        onAddDrawing={() => createNode(CanvasNodeType.Drawing)}
                                        onAddExtensionNode={(type) => createNode(type)}
                                        onAddWorkflow={() => createNode(CanvasNodeType.Config)}
                                        onUndo={undoCanvas}
                                        onRedo={redoCanvas}
                                        onUpload={() => handleUploadRequest()}
                                        onDelete={() => deleteNodes(new Set(selectedNodeIds))}
                                        onClear={() => setClearConfirmOpen(true)}
                                        onDeselect={deselectCanvas}
                                        onAppearanceChange={applyCanvasAppearance}
                                        onSaveAppearanceDefault={saveCanvasAppearanceDefault}
                                        onBackgroundModeChange={setBackgroundMode}
                                        snapToGrid={snapToGrid}
                                        onSnapToGridChange={(enabled) => {
                                            setSnapToGrid(enabled);
                                            scopedLocalStorage.setItem(STORAGE_KEYS.canvasSnapToGrid, enabled ? "1" : "0");
                                        }}
                                        showConnections={showConnections}
                                        onShowConnectionsChange={(visible) => {
                                            setShowConnections(visible);
                                            scopedLocalStorage.setItem(STORAGE_KEYS.canvasShowConnections, visible ? "1" : "0");
                                        }}
                                        onShowImageInfoChange={setShowImageInfo}
                                        onOpenMyAssets={() => {
                                            openCanvasAssetLibrary();
                                        }}
                                        onOpenProjectCharacters={() => openProjectAssets("character")}
                                        onOpenGenerationHistory={() => setGenerationHistoryOpen(true)}
                                    />
                                ) : null}
                            </div>

                        </div>

                        {angleNode?.metadata?.content ? (
                            <CanvasNodePanelOverlay
                                node={angleNode}
                                viewport={viewport}
                                containerRef={containerRef}
                                panelWidth={640}
                                panelHeight={540}
                                allowOverflow
                                dragOffset={dragPreview?.nodeIds.has(angleNode.id) ? { x: dragPreview.x, y: dragPreview.y } : null}
                                isDragging={isNodeDragging && Boolean(dragPreview?.nodeIds.has(angleNode.id))}
                            >
                                <CanvasNodeAnglePanel
                                    dataUrl={angleNode.metadata.content}
                                    onClose={() => setAngleNodeId(null)}
                                    onConfirm={(params) => {
                                        void generateAngleNode(angleNode, params);
                                    }}
                                />
                            </CanvasNodePanelOverlay>
                        ) : null}

                        {lightingNode?.metadata?.content ? (
                            <AppModal flush open centered title={null} closable={false} footer={null} width={720} onCancel={() => setLightingNodeId(null)}>
                                <CanvasNodeLightingPanel
                                    dataUrl={lightingNode.metadata.content}
                                    onClose={() => setLightingNodeId(null)}
                                    onConfirm={(options, prompt) => {
                                        generateLightingNode(lightingNode, options, prompt);
                                    }}
                                />
                            </AppModal>
                        ) : null}

                        {emotionNode?.metadata?.content && !isCanvasNodeMoving ? (
                            <CanvasEmotionWorkspace
                                node={emotionNode}
                                viewport={viewport}
                                containerRef={containerRef}
                                dragOffset={dragPreview?.nodeIds.has(emotionNode.id) ? { x: dragPreview.x, y: dragPreview.y } : null}
                                isDragging={isNodeDragging && Boolean(dragPreview?.nodeIds.has(emotionNode.id))}
                                onClose={() => setEmotionNodeId(null)}
                                onConfirm={(payload: CanvasImageEmotionPayload) => {
                                    void generateEmotionNode(emotionNode, payload);
                                }}
                            />
                        ) : null}

                        {dialogNode &&
                        !maskEditNodeId &&
                        !isCanvasImageSourceNode(dialogNode) &&
                        !dialogNode.metadata?.fileUpload &&
                        dialogNode.type !== CanvasNodeType.Script &&
                        dialogNode.type !== CanvasNodeType.BatchTable &&
                        dialogNode.type !== CanvasNodeType.Drawing &&
                        dialogNode.type !== CanvasNodeType.Panorama &&
                        !selectionBox &&
                        !isCanvasNodeMoving ? (
                            <CanvasNodePanelOverlay
                                node={dialogNode}
                                viewport={viewport}
                                containerRef={containerRef}
                                panelHeight={dialogNode.type === CanvasNodeType.Text ? 148 : 236}
                                panelWidth={dialogNode.type === CanvasNodeType.Config ? undefined : 668}
                                allowOverflow={dialogNode.type !== CanvasNodeType.Config}
                                avoidBottomDock
                                dragOffset={dragPreview?.nodeIds.has(dialogNode.id) ? { x: dragPreview.x, y: dragPreview.y } : null}
                                isDragging={isNodeDragging && Boolean(dragPreview?.nodeIds.has(dialogNode.id))}
                            >
                                {renderCanvasNodePanel(dialogNode)}
                            </CanvasNodePanelOverlay>
                        ) : null}

                        {pendingConnectionCreate ? (
                            <CanvasConnectionCreateMenu
                                pending={pendingConnectionCreate}
                                viewport={viewport}
                                viewportSize={size}
                                containerRef={containerRef}
                                getDisabledReason={(type) => getConnectionCreateDisabledReason(type, pendingConnectionCreate)}
                                onCreate={(type) => void createConnectedNode(type, pendingConnectionCreate)}
                                onClose={cancelPendingConnectionCreate}
                            />
                        ) : null}

                        {connectionReplaceHover ? (
                            <div
                                className="pointer-events-none fixed z-[var(--z-dialog-popover)] flex select-none items-center gap-1.5 rounded-full border border-white/15 bg-black/60 px-2.5 py-1 text-[11px] font-medium text-white/90 shadow-[0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-md transition-all"
                                style={{
                                    left: connectionReplaceHover.clientX + 14,
                                    top: connectionReplaceHover.clientY + 14,
                                    transform: "translateY(-50%)",
                                }}
                            >
                                <ArrowLeftRight className="size-3 text-blue-400" />
                                <span>松开替换</span>
                                <span className="rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold text-blue-200">@{connectionReplaceHover.referenceLabel}</span>
                            </div>
                        ) : null}

                        {selectedNodeBounds && !selectionBox && !isCanvasNodeMoving && !readOnly && !versions.preview ? (
                            <CanvasProjectSelectionToolbar
                                key={selectedGroup?.id ?? "selection"}
                                anchorRef={selectionBoundsElementRef}
                                containerRef={containerRef}
                                nodes={selectionMembers}
                                group={selectedGroup}
                                selectedVideoCount={selectedVideoNodes.length}
                                mergingVideos={Boolean(mergeVideoProgress)}
                                savingSelection={savingSelection}
                                onGroup={createGroup}
                                onDuplicateSelection={duplicateSelection}
                                isProjectLinked={Boolean(linkedProjectId)}
                                onSaveSelection={unsavedSelection.length ? () => void saveSelectionAssets(unsavedSelection) : undefined}
                                onDownloadSelection={selectedNodes.some(canDownloadCanvasNodeMedia) ? () => void downloadNodesMedia(selectedNodes) : undefined}
                                onChangeBackground={(background) => selectedGroup && changeGroupBackground(selectedGroup.id, background)}
                                onOpenGroup={group => openNode(group, "group")}
                                onToggleGroup={() => selectedGroup && handleFrameToggle(selectedGroup.id)}
                                onUngroup={() => selectedGroup && ungroup(selectedGroup.id)}
                                onDetach={canDetachSelection ? detachSelectedNodes : undefined}
                                onFitGroup={() => selectedGroup && fitGroup(selectedGroup)}
                                onDeleteGroup={() => selectedGroup && deleteGroup(selectedGroup)}
                                onArrange={arrangeSelectedNodes}
                                onCreateStoryboard={createStoryboardGroup}
                                onCreateReferenceGroup={createReferenceGroup}
                                onBatchConnect={() => beginBatchConnectionMode(Array.from(selectedNodeIds))}
                                onMergeVideos={() => void mergeSelectedVideos()}
                                onAskAssistant={openAssistant}
                            />
                        ) : null}

                        <CanvasNodeToolbar
                            node={isCanvasNodeMoving || nodeImageSettingsOpen || annotationNodeId || maskEditNodeId || emotionNodeId || angleNodeId || cropNodeId || videoCropNodeId || textEditorNodeId ? null : actionNode}
                            readOnly={readOnly}
                            onOpenNode={openNode}
                            promptPanelNodeId={dialogNode?.id}
                            onImagePreset={openImagePreset}
                            workspaceMode={workspaceMode}
                            viewport={viewport}
                            containerRef={containerRef}
                            onKeep={keepNodeToolbar}
                            onLeave={hideNodeToolbar}
                            onInfo={(node) => setInfoNodeId(node.id)}
                            onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                            onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                            onToggleDialog={(node) => setDialogNodeId((current) => (current === node.id ? null : node.id))}
                            onGenerateImage={generateImageFromTextNode}
                            onUpload={(node) => handleUploadRequest(node.id)}
                            onDownload={downloadNodeImage}
                            isProjectLinked={Boolean(linkedProjectId)}
                            onSaveAsset={actionNode && needsAssetSave(actionNode) ? saveNodeAsset : undefined}
                            onAnnotate={(node) => setAnnotationNodeId(node.id)}
                            onMaskEdit={(node) => {
                                setDialogNodeId(null);
                                setMaskEditNodeId(node.id);
                            }}
                            onRegionEdit={(node) => {
                                setDialogNodeId(null);
                                setRegionEditNodeId(node.id);
                            }}
                            onTextEdit={(node) => {
                                setDialogNodeId(null);
                                setTextEditNodeId(node.id);
                            }}
                            onRemoveBackground={(node) => {
                                setDialogNodeId(null);
                                setBackgroundRemovalNodeId(node.id);
                            }}
                            onDecomposeLayers={openLayerDecompositionEditor}
                            onEmotion={(node) => {
                                setDialogNodeId(null);
                                setEmotionNodeId((current) => (current === node.id ? null : node.id));
                            }}
                            onPortraitTexture={openPortraitTextureEditor}
                            onCrop={(node) => node.type === CanvasNodeType.Video ? openVideoCrop(node) : setCropNodeId(node.id)}
                            onSplit={(node, params) => void splitImageNode(node, params)}
                            onUpscale={(node) => setUpscaleNodeId(node.id)}
                            onSuperResolve={(node) => setSuperResolveNodeId(node.id)}
                            onAngle={(node) => {
                                setDialogNodeId(null);
                                setAngleNodeId((current) => (current === node.id ? null : node.id));
                            }}
                            onLighting={(node) => {
                                setDialogNodeId(null);
                                setLightingNodeId((current) => (current === node.id ? null : node.id));
                            }}
                            onPanorama={openPanoramaConfig}
                            onRotateImage={(node, direction) => void rotateImageNode(node, direction)}
                            rotatingImage={Boolean(rotatingImageNodeId)}
                            onExtractVideoFrames={extractVideoFrameAt}
                            onExtractAudioFromVideo={(node) => void extractAudioFromVideo(node)}
                            // 视频剪辑使用视频节点下方的内嵌时间轴，不再打开旧的片段重拍弹窗。
                            onTrimVideoSegments={openInlineVideoTrim}
                            onSubtitles={(node) => setSubtitleNodeId(node.id)}
                            onTimeline={(node) => setTimelineNodeId(node.id)}
                            extractingVideoFrames={toolbarNode?.id === extractingVideoFramesNodeId}
                            extractingAudio={segmentRunningMode === "audio"}
                            trimmingVideo={inlineTrimRunning}
                            onReversePrompt={createImageReversePromptNodes}
                            onRetry={retryCanvasNode}
                            onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                            onToggleLocked={(node) => toggleNodeLocked(node.id)}
                            onOpenVersions={readOnly ? undefined : (node) => setMediaVersionNodeId(node.id)}
                            onOpenStoryboardReferences={shortDramaEnabled && !readOnly
                                ? node => setStoryboardReference({ canvasId: projectId, nodeId: node.id })
                                : undefined}
                            onDelete={(node) => deleteNodes(new Set([node.id]))}
                        />

                        {isMiniMapOpen && !focusMode ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} canvasContainerRef={containerRef} onViewportPreviewChange={previewViewport} onViewportChange={handleViewportChange} /> : null}

                        {inlineTrimNode ? (
                            <CanvasVideoInlineTrimOverlay
                                node={inlineTrimNode}
                                viewport={viewport}
                                containerRef={containerRef}
                                dragOffset={dragPreview?.nodeIds.has(inlineTrimNode.id) ? { x: dragPreview.x, y: dragPreview.y } : null}
                                isDragging={isNodeDragging && Boolean(dragPreview?.nodeIds.has(inlineTrimNode.id))}
                                busy={inlineTrimRunning}
                                onCancel={closeInlineVideoTrim}
                                onConfirm={(range) => void confirmInlineVideoTrim(inlineTrimNode, range)}
                            />
                        ) : null}

                        <CanvasProjectContextMenu
                            menu={contextMenu}
                            node={contextMenuNode}
                            workspaceMode={workspaceMode}
                            isProjectLinked={Boolean(linkedProjectId)}
                            canUndo={historyState.canUndo}
                            canRedo={historyState.canRedo}
                            canPaste={hasCopiedNodes || Boolean(navigator.clipboard)}
                            selectedCount={selectedNodeIds.size}
                            screenToCanvas={screenToCanvas}
                            onClose={() => setContextMenu(null)}
                            onAddNode={(type, position) => createNode(type, position)}
                            onAddFolder={createFolder}
                            onChooseStyle={() => setStylePickerOpen(true)}
                            onUpload={(nodeId, position) => handleUploadRequest(nodeId, position)}
                            onOpenAssets={openCanvasAssetLibrary}
                            onAddCharacter={(position) => openCharacterEditor(position)}
                            onOpenProjectCharacters={(position) => openProjectAssets("character", position)}
                            onOpenGenerationHistory={() => setGenerationHistoryOpen(true)}
                            onUndo={undoCanvas}
                            onRedo={redoCanvas}
                            onPaste={pasteAtPosition}
                            onCopyNode={(nodeId) => copyNodesToClipboard(new Set([nodeId]))}
                            onCreateGenerationCopy={(nodeId) => duplicateNode(nodeId, "copy")}
                            onDuplicate={duplicateNode}
                            onUngroup={ungroup}
                            onDeleteNode={(nodeId) => deleteNodes(new Set([nodeId]))}
                            onDeleteConnection={deleteConnection}
                            onSaveAsset={contextMenuNode && needsAssetSave(contextMenuNode) ? saveNodeAsset : undefined}
                            onViewMedia={(node) => setPreviewNodeId(node.id)}
                            onEditText={node => openNode(node, node.type === CanvasNodeType.Script ? "script" : node.type === CanvasNodeType.Markdown ? "reader" : "text")}
                            onOpenDrawing={node => openNode(node, "drawing")}
                            onGenerateImage={generateImageFromTextNode}
                            onCopyContent={(node) => {
                                void copyNodeContentToClipboard(node);
                            }}
                            onCopyMediaUrl={(node) => {
                                void copyNodeMediaUrlToClipboard(node);
                            }}
                            onUploadToArkPrivateAsset={confirmUploadNodeImageToArkPrivateAsset}
                            onSetAssetCategory={(nodeId, assetCategory) => handleConfigNodeChange(nodeId, { assetCategory })}
                            onToggleFrame={(node) => handleFrameToggle(node.id)}
                            onSpreadSelection={spreadSelectedNodes}
                            onCopySelection={copySelectedNodes}
                            onDeleteSelection={() => deleteNodes(selectedNodeIds)}
                            downloadableSelectionCount={contextMenu && selectedNodeIds.size > 1 ? nodes.filter((node) => selectedNodeIds.has(node.id) && canDownloadCanvasNodeMedia(node)).length : 0}
                            onDownloadSelection={() => void downloadNodesMedia(nodesRef.current.filter((node) => selectedNodeIds.has(node.id)))}
                            onOpenMediaVersions={readOnly ? undefined : (node) => setMediaVersionNodeId(node.id)}
                        />

                        <CanvasUploadModal open={uploadModalOpen} onClose={closeUploadModal} onUpload={handleUploadFiles} onImportUrl={handleImportUrl} />
                        <CanvasMediaVersionModal
                            node={mediaVersionNodeId && !readOnly ? nodeById.get(mediaVersionNodeId) || null : null}
                            onClose={() => setMediaVersionNodeId(null)}
                            onAdopt={adoptMediaVersion}
                            onDelete={deleteMediaVersion}
                            onExtract={extractMediaVersion}
                        />
                        {referenceAssetId ? (
                            <AppModal open centered title="引用这张图的镜头" footer={null} onCancel={() => setStoryboardReference(undefined)}>
                                {storyboardReferences.length ? (
                                    <ul className="m-0 grid max-h-[50vh] list-none gap-1 overflow-auto p-0">
                                        {storyboardReferences.map(({ nodeId, rowId, scriptTitle, shotNumber }) => (
                                            <li key={JSON.stringify([nodeId, rowId])}>
                                                <Button type="text" onClick={() => {
                                                    setStoryboardReference(undefined);
                                                    locateStoryboardRow(nodeId, rowId, true);
                                                }}>
                                                    {scriptTitle} · 镜头 {shotNumber}
                                                </Button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : <p>当前画布没有镜头引用这张图。</p>}
                            </AppModal>
                        ) : null}
                        <input ref={imageInputRef} type="file" accept="image/*,video/*,.mp4,.mov,.m4v,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav,.txt,.md,.markdown" multiple className="hidden" onChange={handleImageInputChange} />

                        {expandedNode && (expanded?.action === "reader" ? (
                            <CanvasDocumentReader key={expandedNode.id} node={expandedNode}
                                source={canvasDocumentSource(expandedNode, getContextResourceNodes(expandedNode.id, nodes, connections))}
                                readOnly={expandedReadOnly || expandedNode.type === CanvasNodeType.Text}
                                scrollPositions={documentScrollPositions} onClose={() => setExpanded(undefined)}
                                onSave={value => handleNodeContentChange(expandedNode.id, value)} />
                        ) : (
                            <CanvasNodeActionContext.Provider value={expandedReadOnly ? {} : canvasNodeActions}>
                                <CanvasNodeGraphContext.Provider value={nodeGraphContext}>
                                    <CanvasExpandedNode key={expandedNode.id} node={expandedNode} theme={theme} projectId={projectId}
                                        readOnly={expandedReadOnly} onClose={() => setExpanded(undefined)}
                                        panel={expanded?.action === "generator" || expandedNode.type === CanvasNodeType.Config ? renderCanvasNodePanel(expandedNode, () => setExpanded(undefined)) : null}
                                        members={folderId ? linkedFolderPreviewNodesById.get(folderId) : frameChildrenById.get(expandedNode.id)}
                                        renderNodeContent={renderCanvasNodeContent} onContentChange={handleNodeContentChange}
                                        onLocate={folderId || expandedReadOnly ? undefined : nodeId => { setExpanded(undefined); locateCanvasNode(nodeId); }} />
                                </CanvasNodeGraphContext.Provider>
                            </CanvasNodeActionContext.Provider>
                        ))}
                        <CanvasProjectEditorDialogs
                            projectId={projectId}
                            theme={theme}
                            config={effectiveConfig}
                            nodes={nodes}
                            viewport={viewport}
                            viewportSize={size}
                            search={{
                                open: nodeSearchOpen,
                                onClose: () => setNodeSearchOpen(false),
                                onFocus: locateCanvasNode,
                            }}
                            generationHistory={{
                                open: generationHistoryOpen,
                                onClose: () => setGenerationHistoryOpen(false),
                                onSelect: (task) => void insertGenerationHistoryTask(task),
                            }}
                            imports={{
                                libTVOpen: libTVImportOpen,
                                tapNowOpen: tapNowImportOpen,
                                onCloseLibTV: () => setLibTVImportOpen(false),
                                onCloseTapNow: () => setTapNowImportOpen(false),
                                onApplyLibTV: applyLibTVImport,
                                onApplyTapNow: applyTapNowImport,
                            }}
                            style={{
                                open: stylePickerOpen,
                                value: activeStylePresetId,
                                applying: styleApplying,
                                onClose: () => setStylePickerOpen(false),
                                onSelect: selectCanvasStyle,
                            }}
                            info={{
                                node: infoNode,
                                onClose: () => setInfoNodeId(null),
                                onMetadataChange: handleConfigNodeChange,
                            }}
                            subtitle={{
                                node: subtitleNode,
                                onClose: () => setSubtitleNodeId(null),
                                onSave: (nodeId, patch) => {
                                    handleConfigNodeChange(nodeId, patch);
                                    const currentTimeline = currentProject?.timeline;
                                    if (currentTimeline) {
                                        const next = syncNodeSubtitlesToTimeline(currentTimeline, nodeId, patch.subtitleEntries || []);
                                        if (next !== currentTimeline) updateProject(projectId, { timeline: next });
                                    }
                                },
                            }}
                            frame={{
                                node: frameNode,
                                onClose: closeFrameDialog,
                                onConfirm: (params) => {
                                    if (frameNode) void extractVideoFrames(frameNode, params);
                                },
                            }}
                            timeline={{
                                node: timelineNode,
                                timeline: currentProject?.timeline || null,
                                onClose: () => setTimelineNodeId(null),
                                onOpenSubtitleDialog: (subNodeId) => {
                                    setTimelineNodeId(null);
                                    setSubtitleNodeId(subNodeId);
                                },
                                onSave: (next) => persistCanvasTimeline(projectId, next),
                                onSaveSubtitles: (subNodeId, entries) =>
                                    handleConfigNodeChange(subNodeId, {
                                        subtitleEntries: entries,
                                        ...(entries.length ? {} : { subtitleHighlights: [] }),
                                        subtitleUpdatedAt: new Date().toISOString(),
                                    }),
                                onOpenAssetLibrary: openTimelineAssetLibrary,
                                onOpenProjectAssets: () => openProjectAssets("all", undefined, "timeline"),
                                onUploadLocalFiles: uploadTimelineMedia,
                                addNodeToTimelineRef: timelineAddNodeRef,
                                addMediaToTimelineRef: timelineMediaAddRef,
                                onCreateAssembledNode: createVideoNodeFromBlob,
                            }}
                            character={{
                                node: characterReferenceNode,
                                onClose: () => setCharacterReferenceNodeId(null),
                            }}
                            text={{
                                node: textEditorNode,
                                onClose: () => setTextEditorNodeId(null),
                                onSave: (nodeId, title, content, richText) => {
                                    setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, title, metadata: { ...node.metadata, content, richText } } : node)));
                                },
                            }}
                            drawing={{
                                node: drawingNode,
                                onClose: () => setDrawingNodeId(null),
                                onSaved: (nodeId, summary) => {
                                    setNodes((current) =>
                                        current.map((node) =>
                                            node.id === nodeId
                                                ? {
                                                      ...node,
                                                      metadata: {
                                                          ...node.metadata,
                                                          drawingEngine: summary.engine,
                                                          drawingRevision: summary.revision,
                                                          drawingUpdatedAt: summary.updatedAt,
                                                          drawingShapeCount: summary.shapeCount,
                                                          drawingPageCount: summary.pageCount,
                                                      },
                                                  }
                                                : node,
                                        ),
                                    );
                                },
                            }}
                            artCritique={{
                                node: artCritiqueNode,
                                upstreamNodes: artCritiqueInputs,
                                startRequestId: artCritiqueStartRequest && artCritiqueStartRequest.nodeId === artCritiqueNode?.id ? artCritiqueStartRequest.id : undefined,
                                restartRequested: Boolean(artCritiqueStartRequest?.nodeId === artCritiqueNode?.id && artCritiqueStartRequest?.restart),
                                onRunningChange: (running) => {
                                    artCritiqueRunningRef.current = running;
                                },
                                onClose: () => setArtCritiqueNodeId(null),
                                onUpdateState: (nodeId, state) => handleConfigNodeChange(nodeId, { artCritique: state }),
                            }}
                            panorama={{
                                nodeId: panoramaConfigNodeId,
                                onCancel: () => setPanoramaConfigNodeId(null),
                                onConfirm: (composedPrompt, config) => {
                                    const node = nodes.find((item) => item.id === panoramaConfigNodeId);
                                    if (node) {
                                        createPanoramaViewerWithConfig(node, composedPrompt, config);
                                    }
                                },
                                onCopyPrompt: (prompt) => {
                                    void (async () => {
                                        try {
                                            if (!(await copyToClipboard(prompt))) throw new Error("复制未成功，请选择提示词后复制");
                                            message.success("已复制全景提示词");
                                        } catch (error) {
                                            message.error(getErrorMessage(error, "复制未成功，请选择提示词后复制"));
                                        }
                                    })();
                                },
                            }}
                            script={{
                                node: readOnly || activeScriptNode?.metadata?.locked ? null : activeScriptNode,
                                onViewSource: originalDocument ? () => {
                                    setScriptEditorNodeId(null);
                                    openNode(originalDocument, "reader");
                                } : undefined,
                                onSyncPrompt: (row, kind) => {
                                    if (!activeScriptNode || activeScriptNode.metadata?.locked || liveEditor.current.readOnly) return;
                                    const id = kind === "image" ? row.imageNodeId : row.videoNodeId;
                                    const target = id && nodeById.get(id);
                                    const prompt = ((kind === "image" ? row.imageGenerationPrompt : row.videoMotionPrompt) || row.plotDescription).trim();
                                    if (!target || target.type !== kind || target.metadata?.locked || target.metadata?.status === "loading") {
                                        message.warning("请先选择可编辑且空闲的节点");
                                        return;
                                    }
                                    if (!prompt) { message.warning("请先填写镜头提示词"); return; }
                                    const refs = getContextResourceNodes(target.id, nodes, connections).map(node => node.id);
                                    const composerContent = storyboardComposerContent(prompt, refs, nodes);
                                    appConfirm(modal, {
                                        title: `替换「${target.title}」的提示词？`, okText: "替换提示词", cancelText: "取消",
                                        content: <div className="max-h-60 overflow-auto whitespace-pre-wrap">{composerContent}</div>,
                                        onOk: () => {
                                            const currentRefs = getContextResourceNodes(target.id, nodesRef.current, connectionsRef.current).map(node => node.id);
                                            if (liveEditor.current.readOnly || liveEditor.current.projectId !== projectId
                                                || nodesRef.current.find(n => n.id === target.id)?.metadata !== target.metadata
                                                || nodesRef.current.find(n => n.id === activeScriptNode.id)?.metadata !== activeScriptNode.metadata
                                                || storyboardComposerContent(prompt, currentRefs, nodesRef.current) !== composerContent) {
                                                message.warning("节点已更新，请重新核对后同步");
                                                return;
                                            }
                                            updateNodeMetadataFromContent(target.id, { prompt, composerContent, ...storyboardPromptTemplateMetadata(row, kind) });
                                        },
                                    });
                                },
                                focusRowId: activeScriptNode && assistantScriptFocus?.nodeId === activeScriptNode.id ? assistantScriptFocus.rowId : undefined,
                                onClose: () => {
                                    setAssistantScriptFocus(undefined);
                                    setScriptEditorNodeId(null);
                                },
                                onUpdateRows: (rows) => {
                                    if (activeScriptNode) replaceScriptRows(activeScriptNode.id, rows);
                                },
                                onVisibleColumnsChange: (visibleColumns) => {
                                    if (!activeScriptNode || !visibleColumns.length) return;
                                    setNodes((prev) =>
                                        prev.map((node) =>
                                            node.id === activeScriptNode.id
                                                ? { ...node, metadata: { ...node.metadata, storyboard: { rows: node.metadata?.storyboard?.rows || [], visibleColumns, referenceNodeIds: node.metadata?.storyboard?.referenceNodeIds || [] } } }
                                                : node,
                                        ),
                                    );
                                },
                                onGenerateImages: (rowIds) => {
                                    if (activeScriptNode) void generateScriptImages(activeScriptNode.id, rowIds);
                                },
                                onGenerateVideos: (rowIds) => {
                                    if (!activeScriptNode) return;
                                    if (activeScriptNode.metadata?.storyboardVideoInputMode === "keyframe") void generateScriptVideos(activeScriptNode.id, rowIds);
                                    else void createAndGenerateScriptVideos(activeScriptNode.id, rowIds);
                                },
                                onVideoInputModeChange: (storyboardVideoInputMode) => {
                                    if (activeScriptNode) handleConfigNodeChange(activeScriptNode.id, { storyboardVideoInputMode });
                                },
                            }}
                            versionCompare={{
                                open: Boolean(versionCompareRootId),
                                versions: versionCompareNodes,
                                onClose: () => setVersionCompareRootId(null),
                                onSetPrimary: setPrimaryVersion,
                                onFocus: (nodeId) => {
                                    setVersionCompareRootId(null);
                                    focusCanvasNode(nodeId);
                                },
                            }}
                            media={{
                                upscaleNode,
                                onCloseUpscale: () => setUpscaleNodeId(null),
                                onUpscale: (node, params) => void upscaleImageNode(node, params),
                                regionEditNode: regionEditNodeId && !readOnly ? nodeById.get(regionEditNodeId) || null : null,
                                onCloseRegionEdit: () => setRegionEditNodeId(null),
                                onRegionEdit: (node, payload) => void editImageNode(node, payload),
                                textEditNode: textEditNodeId && !readOnly ? nodeById.get(textEditNodeId) || null : null,
                                onCloseTextEdit: () => setTextEditNodeId(null),
                                onDetectText: detectImageText,
                                onTextEdit: (node, payload) => void editImageText(node, payload),
                                backgroundRemovalNode: backgroundRemovalNodeId && !readOnly ? nodeById.get(backgroundRemovalNodeId) || null : null,
                                onCloseBackgroundRemoval: () => setBackgroundRemovalNodeId(null),
                                onRemoveBackground: (node, payload) => void removeImageBackground(node, payload),
                            }}
                            status={{
                                task: taskDetail,
                                taskLogs: taskDetailLogs,
                                taskLoading: taskDetailLoading,
                                taskError: taskDetailError,
                                onCloseTask: () => setTaskDetail(null),
                                onCancelTask: cancelCanvasTask,
                                onRetrieveTask: (task) => void retrieveTaskResult(task),
                                retrievingTaskId,
                                superResolveNode,
                                onCloseSuperResolve: () => setSuperResolveNodeId(null),
                                onUseLocalUpscale: () => {
                                    if (superResolveNode) void upscaleImageNode(superResolveNode, { targetLongEdge: 2048, algorithm: "high" });
                                    setSuperResolveNodeId(null);
                                },
                                previewNode,
                                onClosePreview: () => setPreviewNodeId(null),
                                clearConfirmOpen,
                                onCancelClear: () => setClearConfirmOpen(false),
                                onConfirmClear: clearCanvas,
                            }}
                            assets={{
                                pickerOpen: assetPickerOpen,
                                multiple: videoLibrary ? !videoLibrary.role : assetInsertScope === "canvas",
                                imagesOnly: !!videoLibrary?.role,
                                onInsertLibrary: videoLibrary ? insertVideoLibrary : handleLibraryAssetsInsert,
                                onClosePicker: () => { setVideoLibrary(undefined); closeAssetPicker(); },
                                projectOpen: projectAssetOpen,
                                detail: linkedProjectQuery.data,
                                initialCategory: projectAssetInitialCategory,
                                initialFolderId: projectAssetInitialFolderId,
                                onCloseProject: closeProjectAssets,
                                onInsertProject: handleTimelineProjectAssetsInsert,
                                onInsertFolder: projectAssetScope === "canvas" ? handleProjectFolderInsert : undefined,
                            }}
                        />
                    </section>
                    {versions.preview ? <CanvasVersionPreview key={versions.preview.key} preview={versions.preview} busy={versions.restoring || versions.confirming} onReturn={versions.returnToCurrent} onShowVersions={versions.show} /> : null}
                    </div>
            {!focusMode && !versions.preview ? (
                <CanvasAssistantLauncher hidden={assistantPanelOpen} onOpen={toggleAssistant} />
            ) : null}
            {assistantPanelOpen && !focusMode && !versions.preview ? (
                    <CanvasAssistantSidebar
                        proposalFeedback={assistantProposalFeedback}
                        runningProposalIds={runningProposalIds}
                        assistant={assistant}
                        canvasTitle={workspaceTitle}
                        dockable={assistantDockable}
                        readOnly={readOnly}
                        selectedNodeIds={assistantSelectedNodeIds}
                        onSelectionChange={selectAssistantNodes}
                        references={assistantMentionReferences}
                        onLocateNodes={locateAssistantNodes}
                        onLocateRow={locateStoryboardRow}
                        onRunProposal={runAssistantProposal}
                        onOpenModelSettings={() => navigate(settingsPath("channels"))}
                    />
                ) : null}
                </CanvasOverlayLayerProvider>
                <CanvasVersionHistory history={versions} />
                {!readOnly && !versions.preview && characterEditor?.canvasId === projectId && userScopeMatches(characterEditor.scope)
                    && (!characterEditor.nodeId || nodeById.has(characterEditor.nodeId)) ? (
                    <CanvasCharacterCardEditor
                        key={`${projectId}:${characterEditor.nodeId || "new"}`}
                        node={characterEditor.nodeId ? nodeById.get(characterEditor.nodeId) : undefined}
                        onClose={() => setCharacterEditor(undefined)}
                        onSave={saveCharacterCard}
                    />
                ) : null}
                {layerEditor && !readOnly ? <Suspense fallback={null}><ImageLayersDialog key={layerEditor.node.id} resourceId={layerEditor.resourceId} projectId={linkedProjectId} initialWork={layerEditor.node.metadata?.imageLayersWork} onApply={applyLayerWork} onExtract={extractLayerNodes} onClose={closeLayerEditor} /></Suspense> : null}
            </main>
        </>
    );
}
