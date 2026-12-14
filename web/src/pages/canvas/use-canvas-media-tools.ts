import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { App } from "antd";
import { nanoid } from "nanoid";

import type { CanvasImageCropRect } from "@/components/canvas/canvas-node-crop-dialog";
import type { CanvasImageMaskEditPayload } from "@/components/canvas/canvas-node-mask-edit-dialog";
import type { CanvasImageRegionEditPayload } from "@/components/canvas/canvas-node-region-edit-dialog";
import type { CanvasImageTextEditPayload } from "@/components/canvas/canvas-node-text-edit-dialog";
import type { CanvasImageBackgroundRemovalPayload } from "@/components/canvas/canvas-node-background-removal-dialog";
import { buildImageTextEditPrompt, changedImageTextLines, IMAGE_TEXT_DETECTION_PROMPT, parseDetectedImageText, textModelSupportsImages } from "@/lib/canvas/image-text-edit";
import { buildBackgroundRemovalPrompt, imageModelSupportsTransparentBackground } from "@/lib/canvas/image-background-removal";
import { createImagePresetNode, type ImagePresetToolId } from "@/lib/canvas/image-preset-tools";
import type { CanvasImageUpscaleParams } from "@/components/canvas/canvas-node-upscale-dialog";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { CanvasVideoCropRect } from "@/components/canvas/canvas-video-crop-dialog";
import { buildLightingLabel, type CanvasImageLightingOptions } from "@/components/canvas/canvas-node-lighting-dialog";
import type { CanvasImageEmotionPayload } from "@/components/canvas/canvas-node-emotion-panel";
import type { PanoramaGenerateConfig } from "@/components/canvas/canvas-panorama-config-modal";
import type { CanvasVideoFrameParams } from "@/components/canvas/canvas-video-frame-dialog";
import { NODE_DEFAULT_SIZE } from "@/constants/canvas-nodes";
import { cropDataUrl, splitImageDataUrl, upscaleDataUrl, type ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import { normalizeVideoCropForEncoding } from "@/lib/canvas/video-crop-geometry";
import { layoutGridSplitCells } from "@/lib/canvas/canvas-grid-split";
import { audioMetadata, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-generation-task-sync";
import { findAvailableGenerationGroupPosition, imageGenerationChildPosition, imageGenerationGroupSize } from "@/lib/canvas/canvas-generation-layout";
import { canvasGenerationPromptMetadata } from "@/lib/canvas/canvas-generation-submission";
import { cancelIncompleteImageBatch } from "@/lib/canvas/canvas-image-batch-retry";
import { buildAngleLabel, buildAnglePrompt, createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { resolveCanvasStyleExecution } from "@/lib/canvas/canvas-style-execution";
import {
    buildGenerationConfig,
    buildImageGenerationMetadata,
    nodeReferenceImage,
    isGenerationCanceled,
    runBackendCanvasGenerationTask,
} from "@/lib/canvas/canvas-project-generation";
import { fitNodeSize, VIDEO_NODE_MAX_SIZE } from "@/lib/canvas/canvas-node-size";
import { compositeEmotionImage, emotionGenerationSize, emotionProviderMask, normalizeEmotionPromptForProvider, resolveEmotionEditPlan } from "@/lib/canvas/canvas-emotion";
import { DEFAULT_PORTRAIT_TEXTURE_SETTINGS } from "@/lib/canvas/canvas-portrait-texture";
import { IMAGE_PROMPT_REVERSE } from "@/lib/prompts";
import { createPortraitTextureNode } from "@/lib/canvas/canvas-image-source";
import { mediaResultMetadata } from "@/lib/canvas/canvas-node-semantics";
import { persistOwnedCanvasMediaNodes } from "@/lib/canvas/canvas-media-persist";
import { captureVideoFrames, resolveVideoFramePresetTimeMs } from "@/lib/canvas/canvas-video-frame";
import { resolveCanvasVideoDurationMs } from "@/lib/canvas/canvas-video-duration";
import { buildVideoFrameNodes } from "@/lib/canvas/canvas-video-frame-nodes";
import { mergeVideos, warmFFmpeg, type MergeVideoProgress } from "@/lib/canvas/canvas-video-merge";
import { cropVideo, extractVideoAudio, removeAudioFromVideo, trimVideoSegment } from "@/lib/canvas/canvas-video-segment";
import { applyInlineVideoTrimMetadata, normalizeInlineVideoTrimRange, type InlineVideoTrimRange } from "@/lib/canvas/canvas-video-inline-trim";
import { generationErrorMessage, nodeFailureMetadata } from "@/lib/generation-error";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { defaultImageParamsForModel } from "@/lib/model-selection";
import type { ImageLayersDocument } from "@/lib/image-layers/document";
import type { ImageLayersWork } from "@/lib/image-layers/work";
import { useCanvasGenerationConfigCheck } from "./use-canvas-generation-config-check";
import { storeGeneratedVideo } from "@/services/api/video";
import { getMediaBlob, resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { getImageBlob, imageToDataUrl, resolveImageUrl, uploadImage, type UploadedImage } from "@/services/image-storage";
import { buildRegionEditPrompt, exportRegionMask, renderRegionAnnotatedImage, scaleRegions } from "@/lib/canvas/image-region-edit";
import { applyCanvasImageRotation, canRotateCanvasImage, currentImageRotation, type ImageRotationDirection } from "@/lib/canvas/canvas-image-rotation";
import { prepareCanvasImageRotation } from "@/services/canvas-image-rotation";
import { ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { syncLocalCanvasSnapshot } from "@/services/local-workspace-sync";
import { openLocalCanvasProjectFromBackend, persistCanvasDocument } from "@/services/local-workspace-repository";
import { http } from "@/services/api/request";
import { flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { GenerationTask } from "@/services/api/task-center";
import { isLocalExecutorSessionStop } from "@/lib/plugins/builtin/editor/local-executor-session";
import { getResourcePlaybackBlob, ownedResourceIdFromMediaRef, resourceStorageKey, resourceIdFromStorageKey, resourceFileUrl, uploadResourceFile } from "@/services/api/resources";
import { assertUserScope, captureUserScope, type CapturedUserScope } from "@/lib/user-scope-guard";
import { subscribeUserScope } from "@/lib/user-scope";
import { getErrorMessage } from "@/lib/errors";

function normalizeMaskEditQuality(quality: string | undefined, size: string | undefined) {
    const value = String(quality || "").trim().toLowerCase();
    if (value && value !== "auto" && value !== "any") return value;
    const match = String(size || "").trim().toLowerCase().match(/^(\d+)x(\d+)$/);
    if (!match) return quality || "auto";
    const pixels = Number(match[1]) * Number(match[2]);
    return pixels <= 2_000_000 ? "1k" : pixels <= 4_300_000 ? "2k" : pixels <= 8_294_400 ? "4k" : quality || "auto";
}
import { defaultConfig, resolveModelRequestConfig, selectableModelsByCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ContextMenuState } from "@/types/canvas";
import type { StartCanvasUploadStatus } from "./use-canvas-upload";
import { loadRasterImage, prepareRasterSource } from "@/lib/image-raster";
import { CanvasImageEditExpiredError, CanvasImageEditSaveError, createLocalImageEditGuard, isLocalImageEditStopped, runLocalImageEdit, type LocalImageEditGuard, type LocalImageEditResult } from "./canvas-local-image-edit";

type LocalImageEditAction = "裁剪" | "宫格" | "放大" | "旋转";

/** 整图指令编辑：不带蒙版和区域，提示词已经由调用方编好。 */
type ImageInstructionEditPayload = {
    instruction: "text" | "remove-background";
    prompt: string;
    title: string;
    generationConfig?: Partial<Pick<AiConfig, "model" | "imageModel" | "size" | "quality" | "count" | "transparentBackground">>;
};

function localImageEditBounds(source: CanvasNodeData, action: LocalImageEditAction) {
    if (action === "裁剪") return { width: source.width, height: source.height };
    // 原图手动定过尺寸时，旋转结果沿用它的占地、只交换宽高；否则用默认尺寸，
    // 与画布加载图片后的自动校正一致，结果节点不会出现后再跳一次尺寸。
    if (action === "旋转" && keepsImageFootprint(source)) return { width: source.height, height: source.width };
    return { width: undefined, height: undefined };
}

function keepsImageFootprint(source: CanvasNodeData) {
    return Boolean(source.metadata?.manualSize || source.metadata?.freeResize);
}

function localImageEditNodes(source: CanvasNodeData, action: LocalImageEditAction, images: Array<{ image: UploadedImage; row?: number; column?: number }>): LocalImageEditResult {
    const bounds = localImageEditBounds(source, action);
    const cells = images.map(({ image, row = 0, column = 0 }) => ({ ...fitNodeSize(image.width, image.height, bounds.width, bounds.height), row, column }));
    const origin = { x: source.position.x + source.width + 96, y: source.position.y };
    const positions = action === "宫格" ? layoutGridSplitCells(origin, cells) : [origin];
    const nodes = images.map(({ image, row = 0, column = 0 }, index): CanvasNodeData => ({
        id: nanoid(), type: CanvasNodeType.Image,
        title: `${source.title || "图片"} · ${action}${action === "宫格" ? ` ${row + 1}-${column + 1}` : ""}`,
        position: positions[index], width: cells[index].width, height: cells[index].height,
        // 沿用了原图占地的结果标成手动尺寸，画布自动适配时不再改它。
        metadata: mediaResultMetadata("derived", { ...imageMetadata(image), prompt: source.metadata?.prompt, generatedFromNodeId: source.id, ...(action === "宫格" || (action === "旋转" && keepsImageFootprint(source)) ? { manualSize: true } : {}) }),
    }));
    return { nodes, connections: nodes.map((child) => ({ id: nanoid(), fromNodeId: source.id, toNodeId: child.id })) };
}

type UseCanvasMediaToolsOptions = {
    projectId: string;
    readOnly: boolean;
    domainProjectId?: string;
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    selectedNodeIdsRef: { current: Set<string> };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
    setToolbarNodeId: Dispatch<SetStateAction<string | null>>;
    setRunningNodeId: Dispatch<SetStateAction<string | null>>;
    startUploadStatus: StartCanvasUploadStatus;
    startGenerationRequest: (targetNodeId: string, originNodeId: string, runningId?: string, controller?: AbortController) => AbortController;
    finishGenerationRequest: (targetNodeId: string, controller: AbortController) => void;
    bindGenerationTask: (targetNodeId: string, task: GenerationTask) => void;
};

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;
const NODE_STATUS_IDLE = "idle" as const;

export function useCanvasMediaTools({
    projectId,
    readOnly,
    domainProjectId,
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
}: UseCanvasMediaToolsOptions) {
    const { message, modal } = App.useApp();
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const checkImageGenerationConfig = useCanvasGenerationConfigCheck(setNodes);
    const extractingVideoFramesNodeIdRef = useRef<string | null>(null);
    const mergeVideoRunningRef = useRef(false);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [videoCropNodeId, setVideoCropNodeId] = useState<string | null>(null);
    const [annotationNodeId, setAnnotationNodeId] = useState<string | null>(null);
    const [maskEditNodeId, setMaskEditNodeId] = useState<string | null>(null);
    const [regionEditNodeId, setRegionEditNodeId] = useState<string | null>(null);
    const [textEditNodeId, setTextEditNodeId] = useState<string | null>(null);
    const [backgroundRemovalNodeId, setBackgroundRemovalNodeId] = useState<string | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const [lightingNodeId, setLightingNodeId] = useState<string | null>(null);
    const [emotionNodeId, setEmotionNodeId] = useState<string | null>(null);
    const [frameDialogNodeId, setFrameDialogNodeId] = useState<string | null>(null);
    const [extractingVideoFramesNodeId, setExtractingVideoFramesNodeId] = useState<string | null>(null);
    const [mergeVideoProgress, setMergeVideoProgress] = useState<MergeVideoProgress | null>(null);
    const [segmentRunningMode, setSegmentRunningMode] = useState<"audio" | null>(null);
    const segmentRunningRef = useRef(false);
    const [inlineTrimNodeId, setInlineTrimNodeId] = useState<string | null>(null);
    const [inlineTrimRunning, setInlineTrimRunning] = useState(false);
    const inlineTrimRunningRef = useRef(false);
    const [panoramaConfigNodeId, setPanoramaConfigNodeId] = useState<string | null>(null);
    const projectIdRef = useRef(projectId);
    projectIdRef.current = projectId;
    const imageEditContextRef = useRef({ canvasId: projectId, readOnly });
    imageEditContextRef.current = { canvasId: projectId, readOnly };
    const imageEditsRef = useRef(new Map<string, { controller: AbortController; destroyRecovery?: () => void }>());
    useEffect(() => {
        const cancelImageEdits = () => {
            for (const [key, edit] of imageEditsRef.current) {
                edit.controller.abort();
                edit.destroyRecovery?.();
                message.destroy(key);
            }
            imageEditsRef.current.clear();
        };
        const unsubscribe = subscribeUserScope(cancelImageEdits);
        return () => { unsubscribe(); cancelImageEdits(); };
    }, [message, projectId, readOnly]);
    const resolveImageEditStyle = useCallback((node: CanvasNodeData, prompt: string, config: AiConfig) => {
        try {
            const runtime = resolveCanvasStyleExecution(nodesRef.current, node, prompt, config, "image");
            return {
                prompt: runtime?.prompt || prompt,
                metadata: runtime ? { styleProfileJson: runtime.profileJson, styleExecutionPlan: runtime.plan } : {},
            };
        } catch (error) {
            message.error(generationErrorMessage(error));
            return null;
        }
    }, [message, nodesRef]);

    const persistMediaNodes = useCallback(async (
        mediaNodes: CanvasNodeData[],
        mediaConnections: CanvasConnection[] = [],
        options?: { expectedScope?: CapturedUserScope; signal?: AbortSignal; assertCurrent?: () => void; requireConfirmedAssets?: boolean },
    ) => {
        try {
            return await persistOwnedCanvasMediaNodes({
                canvasId: projectId,
                domainProjectId,
                mediaNodes,
                mediaConnections,
                expectedScope: options?.expectedScope ?? captureUserScope(),
                signal: options?.signal,
                assertCurrent: options?.assertCurrent,
                requireConfirmedAssets: options?.requireConfirmedAssets,
            }, {
                ensureCanvasNodeAsset,
                getStoredProject: (canvasId) => {
                    const project = useCanvasStore.getState().projects.find((item) => item.id === canvasId);
                    return project ? { nodes: project.nodes, connections: project.connections } : undefined;
                },
                hasProject: (canvasId) => useCanvasStore.getState().projects.some((item) => item.id === canvasId),
                openProject: (id, expectedScope) => openLocalCanvasProjectFromBackend(id, expectedScope),
                updateProject: (canvasId, patch) => useCanvasStore.getState().updateProject(canvasId, patch),
                flushPersistence: async (expectedScope) => {
                    assertUserScope(expectedScope);
                    await flushCanvasStorePersistence();
                },
                syncSnapshot: (id, patch, expectedScope) => syncLocalCanvasSnapshot(id, patch, expectedScope),
                readSavedProject: async (canvasId, expectedScope) => {
                    const { project } = await http.get<{ project: { nodes: CanvasNodeData[]; connections: CanvasConnection[] } }>(
                        `/canvas-projects/${encodeURIComponent(canvasId)}`,
                        { expectedScope, signal: options?.signal },
                    );
                    return project;
                },
                setNodes,
                getLiveProjectId: () => projectIdRef.current,
                getLiveNodes: () => nodesRef.current,
                getLiveConnections: () => connectionsRef.current,
                isLocalWorkspace: () => workspaceCapabilities().local,
                warn: (text) => { message.warning(text); },
                error: (text) => { message.error(text); },
            });
        } catch (error) {
            if (isLocalExecutorSessionStop(error) && !options?.assertCurrent) return new Map<string, string>();
            throw error;
        }
    }, [connectionsRef, domainProjectId, message, nodesRef, projectId, setNodes]);

    const runImageEdit = useCallback(async (
        node: CanvasNodeData,
        action: LocalImageEditAction,
        prepare: (url: string, guard: LocalImageEditGuard) => Promise<LocalImageEditResult>,
    ) => {
        const key = `local-image:${action}:${node.id}`;
        if (imageEditsRef.current.has(key)) { message.info("这项图片操作尚未结束，请等待或处理保存提示"); return; }
        const entry = { controller: new AbortController(), destroyRecovery: undefined as (() => void) | undefined };
        imageEditsRef.current.set(key, entry);
        const release = () => {
            entry.controller.abort();
            if (imageEditsRef.current.get(key) === entry) imageEditsRef.current.delete(key);
            message.destroy(key);
        };
        let retainForSave = false;
        try {
            const guard = createLocalImageEditGuard(projectId, node, entry.controller.signal, () => ({ ...imageEditContextRef.current, nodes: nodesRef.current }));
            message.loading({ key, content: `正在处理图片（${action}）…`, duration: 0 });
            await runLocalImageEdit(guard, async () => {
                const source = await prepareRasterSource(node.metadata?.content || "", node.metadata?.storageKey ? () => getImageBlob(node.metadata!.storageKey!) : undefined, guard.signal);
                try { guard.assertCurrent(); return await prepare(source.url, guard); }
                finally { source.release(); }
            }, {
                getLiveNodes: () => nodesRef.current,
                publish: (result) => {
                    // Persistence checks the live refs immediately; commit this one result batch first.
                    flushSync(() => {
                        setNodes((current) => [...current, ...result.nodes]);
                        setConnections((current) => [...current, ...result.connections]);
                    });
                    setSelectedNodeIds(new Set(result.nodes.map((child) => child.id)));
                    setSelectedConnectionId(null);
                    setDialogNodeId(action === "宫格" ? null : result.nodes[0].id);
                    if (action === "裁剪") setCropNodeId(null);
                    if (action === "放大") setUpscaleNodeId(null);
                },
                persist: (result, options) => persistMediaNodes(result.nodes, result.connections, { ...options, requireConfirmedAssets: true }),
            });
            message.success("图片处理结果已保存");
        } catch (error) {
            if (error instanceof CanvasImageEditSaveError) {
                retainForSave = true;
                message.destroy(key);
                const recovery = modal.confirm({
                    title: "图片已处理，画布尚未保存",
                    content: `${error.message}。结果已保留在当前画布，重试只保存本次结果，不重新处理图片。请在离开页面前完成保存。`,
                    okText: "重试保存", cancelText: "暂不重试",
                    onOk: async () => {
                        try { await error.retrySave(); message.success("图片处理结果已保存"); release(); }
                        catch (saveError) {
                            if (isLocalImageEditStopped(saveError)) { recovery.destroy(); release(); message.info("操作上下文已变化，已停止重试保存"); return; }
                            message.error(getErrorMessage(saveError, "保存失败，请重试"));
                            throw saveError;
                        }
                    },
                    onCancel: release,
                });
                entry.destroyRecovery = recovery.destroy;
            } else if (error instanceof CanvasImageEditExpiredError) message.info(error.message);
            else if (!isLocalImageEditStopped(error)) message.error(getErrorMessage(error, "图片处理失败，请重试"));
        } finally {
            if (!retainForSave) release();
        }
    }, [message, modal, nodesRef, persistMediaNodes, projectId, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const createImageReversePromptNodes = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
            message.warning("图片节点为空，无法反推提示词");
            return;
        }
        const gap = 96;
        const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
        const resultSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
        const centerY = node.position.y + node.height / 2;
        const textNode = {
            ...createCanvasNode(CanvasNodeType.Text, { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY }, { content: IMAGE_PROMPT_REVERSE, prompt: IMAGE_PROMPT_REVERSE, status: NODE_STATUS_SUCCESS, fontSize: 14 }),
            title: "反推提示词",
        };
        const resultNode = {
            ...createCanvasNode(CanvasNodeType.Text, { x: textNode.position.x + textNode.width + gap + resultSpec.width / 2, y: centerY }, {
                content: "",
                generationMode: "text",
                model: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                count: 1,
                composerContent: "参考图片：@图片1\n任务说明：@文本1",
            }),
            title: "反推提示词结果",
        };
        setNodes((current) => [...current, textNode, resultNode]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: resultNode.id }, { id: nanoid(), fromNodeId: textNode.id, toNodeId: resultNode.id }]);
        setSelectedNodeIds(new Set([resultNode.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(resultNode.id);
        setContextMenu(null);
    }, [effectiveConfig.model, effectiveConfig.textModel, message, setConnections, setContextMenu, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const openPortraitTextureEditor = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
            message.warning("图片节点为空，无法调节人物质感");
            return;
        }
        const portraitTextureSettings = { ...DEFAULT_PORTRAIT_TEXTURE_SETTINGS, ...node.metadata?.portraitTexture };
        const child = createPortraitTextureNode(node, nanoid());
        child.metadata = { ...child.metadata, portraitTexture: portraitTextureSettings };
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setNodes((current) => [...current, child]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: child.id }]);
        setSelectedNodeIds(new Set([child.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(child.id);
    }, [message, setConnections, setDialogNodeId, setHoveredNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, setToolbarNodeId]);

    /** 宫格、设定图、画面推演和电影级光影：建好预设节点并打开面板，生成前用户可以补充要求。 */
    const openImagePreset = useCallback((node: CanvasNodeData, presetId: ImagePresetToolId) => {
        if (readOnly) { message.warning("当前画布为只读状态"); return; }
        if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
            message.warning("图片节点为空，无法使用预设");
            return;
        }
        const child = createImagePresetNode(node, nanoid(), presetId);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setNodes((current) => [...current, { ...child, position: findAvailableGenerationGroupPosition(current, child.position, { width: child.width, height: child.height }) }]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: child.id }]);
        setSelectedNodeIds(new Set([child.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(child.id);
    }, [message, readOnly, setConnections, setDialogNodeId, setHoveredNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, setToolbarNodeId]);

    const [layerEditor, setLayerEditor] = useState<{ node: CanvasNodeData; resourceId: string; scope: CapturedUserScope; canvasId: string }>();
    const layerTargetRef = useRef<string | undefined>(undefined);
    const layerTargetSnapshotRef = useRef<CanvasNodeData | undefined>(undefined);
    const layerExtractionRef = useRef<{ key: string; nodes: CanvasNodeData[]; connections: CanvasConnection[] } | undefined>(undefined);
    const layerSourceRef = useRef<CanvasNodeData | undefined>(undefined);
    const closeLayerEditor = useCallback(() => setLayerEditor(undefined), []);
    useEffect(() => { setLayerEditor(undefined); }, [projectId, readOnly]);
    const openLayerDecompositionEditor = useCallback((node: CanvasNodeData) => {
        if (readOnly) { message.warning("当前画布为只读状态"); return; }
        const resourceId = node.metadata?.imageLayersWork?.sourceResourceId || ownedResourceIdFromMediaRef(node.metadata?.storageKey, node.metadata?.content);
        if (node.type !== CanvasNodeType.Image || !resourceId) { message.warning("请等待原图保存为工作区资源后再拆层"); return; }
        layerTargetRef.current = node.metadata?.imageLayersWork ? node.id : undefined;
        layerTargetSnapshotRef.current = node.metadata?.imageLayersWork ? node : undefined;
        layerExtractionRef.current = undefined;
        layerSourceRef.current = node;
        setLayerEditor({ node, resourceId, scope: captureUserScope(), canvasId: projectId });
        setHoveredNodeId(null); setToolbarNodeId(null);
    }, [message, projectId, readOnly, setHoveredNodeId, setToolbarNodeId]);

    const layerGuard = (signal: AbortSignal) => {
        if (!layerEditor || !layerSourceRef.current) throw new Error("分层编辑已关闭");
        assertUserScope(layerEditor.scope);
        const guard = createLocalImageEditGuard(layerEditor.canvasId, layerSourceRef.current, signal, () => ({ ...imageEditContextRef.current, nodes: nodesRef.current }));
        const target = layerTargetSnapshotRef.current;
        const assertCurrent = () => {
            guard.assertCurrent();
            if (target && !nodesRef.current.some(node => node.id === target.id && node.metadata?.storageKey === target.metadata?.storageKey && JSON.stringify(node.metadata?.imageLayersWork) === JSON.stringify(target.metadata?.imageLayersWork))) throw new Error("分层节点已被删除或替换，请重新打开编辑器");
        };
        assertCurrent();
        return { ...guard, assertCurrent };
    };
    const publishLayerNodes = async (mediaNodes: CanvasNodeData[], mediaConnections: CanvasConnection[], guard: LocalImageEditGuard, beforePublish = guard.assertCurrent, afterPublish?: () => void) => {
        beforePublish();
        flushSync(() => {
            setNodes(current => {
                const replacements = new Map(mediaNodes.map(node => [node.id, node]));
                return [...current.map(node => replacements.get(node.id) || node), ...mediaNodes.filter(node => !current.some(item => item.id === node.id))];
            });
            setConnections(current => [...current, ...mediaConnections.filter(edge => !current.some(item => item.fromNodeId === edge.fromNodeId && item.toNodeId === edge.toNodeId))]);
        });
        setSelectedNodeIds(new Set(mediaNodes.map(node => node.id))); setSelectedConnectionId(null);
        afterPublish?.();
        await persistMediaNodes(mediaNodes, mediaConnections, { ...guard, requireConfirmedAssets: true });
    };
    const applyLayerWork = async (document: ImageLayersDocument, work: ImageLayersWork, preview: Blob, signal: AbortSignal) => {
        const guard = layerGuard(signal);
        const resource = await uploadResourceFile(preview, "image", { fileName: "分层作品.png", expectedScope: guard.expectedScope, signal });
        guard.assertCurrent();
        const source = nodesRef.current.find(node => node.id === layerEditor!.node.id)!;
        const target = nodesRef.current.find(node => node.id === layerTargetRef.current);
        const size = fitNodeSize(document.width, document.height);
        const node: CanvasNodeData = target ? { ...target, ...fitNodeSize(document.width, document.height, target.width, target.height), metadata: { ...target.metadata, content: resourceFileUrl(resource.id), storageKey: resourceStorageKey(resource.id), assetId: undefined, imageLayersWork: work, naturalWidth: document.width, naturalHeight: document.height, mimeType: "image/png", bytes: preview.size } } : {
            id: layerTargetRef.current || nanoid(), type: CanvasNodeType.Image, title: (source.title || "图片") + " · 分层作品", width: size.width, height: size.height,
            position: findAvailableGenerationGroupPosition(nodesRef.current, { x: source.position.x + source.width + 96, y: source.position.y }, size),
            metadata: mediaResultMetadata("derived", { status: NODE_STATUS_SUCCESS, content: resourceFileUrl(resource.id), storageKey: resourceStorageKey(resource.id), imageLayersWork: work, generatedFromNodeId: source.id, naturalWidth: document.width, naturalHeight: document.height, mimeType: "image/png", bytes: preview.size }),
        };
        layerTargetRef.current = node.id;
        // 更新当前作品时，后续保存核对本次提交后的资源身份。
        const updatedGuard = { ...guard, assertCurrent: () => { assertUserScope(layerEditor!.scope); signal.throwIfAborted(); if (projectIdRef.current !== layerEditor!.canvasId || imageEditContextRef.current.readOnly || !nodesRef.current.some(item => item.id === node.id && item.metadata?.storageKey === node.metadata?.storageKey)) throw new Error("分层节点已被删除或替换，无法保存"); } };
        const edges = target ? [] : [{ id: nanoid(), fromNodeId: source.id, toNodeId: node.id }];
        await publishLayerNodes([node], edges, updatedGuard, guard.assertCurrent, () => {
            layerTargetSnapshotRef.current = node;
            if (source.id === node.id) layerSourceRef.current = node;
        });
    };
    const extractLayerNodes = async (document: ImageLayersDocument, layerIds: string[], signal: AbortSignal) => {
        const guard = layerGuard(signal);
        const parent = nodesRef.current.find(node => node.id === layerTargetRef.current) || layerEditor!.node;
        const layers = document.layers.filter(layer => layerIds.includes(layer.id));
        if (!layers.length) throw new Error("请先选择要拆出的图层");
        const key = JSON.stringify([parent.id, layers.map(layer => [layer.id, layer.name, layer.storageKey])]);
        const pending = layerExtractionRef.current;
        if (pending) {
            if (pending.key !== key) throw new Error("上一批拆出节点尚未确认保存，请先选择同一批图层重试保存");
            if (!pending.nodes.every(node => nodesRef.current.some(item => item.id === node.id && item.metadata?.storageKey === node.metadata?.storageKey))) throw new Error("待保存的图层节点已被删除或替换，请重新打开编辑器");
            await persistMediaNodes(pending.nodes, pending.connections, { ...guard, requireConfirmedAssets: true });
            layerExtractionRef.current = undefined;
            return;
        }
        const size = fitNodeSize(document.width, document.height);
        const origin = findAvailableGenerationGroupPosition(nodesRef.current, { x: parent.position.x + parent.width + 96, y: parent.position.y }, { width: (size.width + 48) * Math.min(4, layers.length), height: (size.height + 72) * Math.ceil(layers.length / 4) });
        const children: CanvasNodeData[] = layers.map((layer, index) => {
            const resourceId = resourceIdFromStorageKey(layer.storageKey);
            if (!resourceId) throw new Error("图层资源尚未就绪");
            return { id: nanoid(), type: CanvasNodeType.Image, title: layer.name, width: size.width, height: size.height,
                position: { x: origin.x + (index % 4) * (size.width + 48), y: origin.y + Math.floor(index / 4) * (size.height + 72) },
                metadata: mediaResultMetadata("derived", { status: NODE_STATUS_SUCCESS, content: resourceFileUrl(resourceId), storageKey: layer.storageKey, generatedFromNodeId: parent.id, naturalWidth: document.width, naturalHeight: document.height, mimeType: "image/png", bytes: layer.image.size }) };
        });
        const edges = children.map(node => ({ id: nanoid(), fromNodeId: parent.id, toNodeId: node.id }));
        await publishLayerNodes(children, edges, guard, guard.assertCurrent, () => { layerExtractionRef.current = { key, nodes: children, connections: edges }; });
        layerExtractionRef.current = undefined;
    };

    const cropImageNode = useCallback((node: CanvasNodeData, crop: CanvasImageCropRect) => runImageEdit(node, "裁剪", async (source, guard) => {
        const cropped = await cropDataUrl(source, crop, guard.signal);
        guard.assertCurrent();
        const image = await uploadImage(cropped, undefined, guard.expectedScope);
        guard.assertCurrent();
        return localImageEditNodes(node, "裁剪", [{ image }]);
    }), [runImageEdit]);

    const [rotatingImageNodeId, setRotatingImageNodeId] = useState<string | null>(null);
    const rotatingImageRef = useRef(false);
    /**
     * 原图第一次旋转时在右侧生成「图片 · 旋转」新节点，原图保持不动；
     * 之后在这个旋转结果上继续向左/向右转或恢复原方向都原地切换，不再堆新节点。
     */
    const rotateImageNode = useCallback(async (node: CanvasNodeData, direction: ImageRotationDirection) => {
        if (readOnly) { message.warning("当前画布为只读状态"); return; }
        if (!canRotateCanvasImage(node) || rotatingImageRef.current) return;
        const inPlace = Boolean(currentImageRotation(node));
        if (!inPlace && direction === 0) return;
        rotatingImageRef.current = true;
        setRotatingImageNodeId(node.id);
        try {
            if (!inPlace) {
                await runImageEdit(node, "旋转", async (_source, guard) => {
                    const prepared = await prepareCanvasImageRotation(node, direction, guard);
                    if (!prepared) throw new Error("图片方向没有变化");
                    const variant = prepared.rotation.variants?.[prepared.rotation.quarterTurns as 1 | 2 | 3];
                    if (!variant) throw new Error("旋转后的图片资源缺失");
                    const result = localImageEditNodes(node, "旋转", [{ image: { url: variant.content, storageKey: variant.storageKey, width: variant.width, height: variant.height, bytes: variant.bytes, mimeType: variant.mimeType, pendingRemoteUpload: prepared.pendingRemoteUpload } }]);
                    return { ...result, nodes: result.nodes.map((child) => ({ ...child, metadata: { ...child.metadata, imageRotation: prepared.rotation } })) };
                });
                return;
            }
            const key = `local-image:旋转:${node.id}`;
            const controller = new AbortController();
            // 登记到图片处理表，切换账号或画布时与其他图片处理一起中止。
            const entry = { controller };
            imageEditsRef.current.set(key, entry);
            message.loading({ key, content: "正在旋转图片…", duration: 0 });
            try {
                const guard = createLocalImageEditGuard(projectId, node, controller.signal, () => ({ ...imageEditContextRef.current, nodes: nodesRef.current }));
                const prepared = await prepareCanvasImageRotation(node, direction, guard);
                if (!prepared) { message.destroy(key); return; }
                guard.assertCurrent();
                const latest = nodesRef.current.find((item) => item.id === node.id);
                if (!latest) throw new CanvasImageEditExpiredError();
                const updated = applyCanvasImageRotation(latest, prepared.rotation);
                flushSync(() => setNodes((current) => current.map((item) => (item.id === updated.id ? updated : item))));
                await persistMediaNodes([updated], [], { expectedScope: guard.expectedScope, signal: controller.signal, assertCurrent: () => assertUserScope(guard.expectedScope), requireConfirmedAssets: true });
                if (prepared.pendingRemoteUpload) message.warning({ key, content: "图片已旋转，文件目前只在这台设备上" });
                else message.success({ key, content: direction === 0 ? "已恢复原方向" : "已旋转" });
            } catch (error) {
                message.destroy(key);
                if (error instanceof CanvasImageEditExpiredError) message.info(error.message);
                else if (!isLocalImageEditStopped(error)) message.error(getErrorMessage(error, "图片旋转失败，请重试"));
            } finally {
                if (imageEditsRef.current.get(key) === entry) imageEditsRef.current.delete(key);
            }
        } finally {
            rotatingImageRef.current = false;
            setRotatingImageNodeId(null);
        }
    }, [message, nodesRef, persistMediaNodes, projectId, readOnly, runImageEdit, setNodes]);

    const cropVideoNode = useCallback(async (node: CanvasNodeData, crop: CanvasVideoCropRect, sourceDimensions: { width: number; height: number }) => {
        const source = { url: node.metadata?.content, storageKey: node.metadata?.storageKey };
        if (!source.url && !source.storageKey) return;
        const normalizedCrop = normalizeVideoCropForEncoding(crop, sourceDimensions);
        const childId = nanoid();
        const connection = { id: nanoid(), fromNodeId: node.id, toNodeId: childId };
        const size = fitNodeSize(normalizedCrop.width, normalizedCrop.height, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
        const pendingChild: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Video,
            title: `${node.title || "视频"} · 裁切`,
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: size.width,
            height: size.height,
            metadata: mediaResultMetadata("derived", {
                status: NODE_STATUS_LOADING,
                processingLabel: "正在裁切视频",
                prompt: `从「${node.title || "视频"}」裁切画面`,
                videoCrop: normalizedCrop,
                videoCropSourceNodeId: node.id,
            }),
        };
        // The source remains available as soon as the crop is confirmed. The
        // downstream node owns the asynchronous FFmpeg work and its outcome.
        setNodes((current) => [...current, pendingChild]);
        setConnections((current) => [...current, connection]);
        setSelectedNodeIds(new Set([childId]));
        setSelectedConnectionId(null);
        setVideoCropNodeId(null);
        try {
            const output = await cropVideo(source, normalizedCrop);
            const uploaded = await uploadMediaFile(output, "video");
            const completedChild: CanvasNodeData = {
                ...pendingChild,
                width: fitNodeSize(uploaded.width || normalizedCrop.width, uploaded.height || normalizedCrop.height, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height).width,
                height: fitNodeSize(uploaded.width || normalizedCrop.width, uploaded.height || normalizedCrop.height, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height).height,
                metadata: mediaResultMetadata("derived", {
                    ...videoMetadata(uploaded),
                    prompt: pendingChild.metadata?.prompt,
                    status: NODE_STATUS_SUCCESS,
                    videoCrop: normalizedCrop,
                    videoCropSourceNodeId: node.id,
                }),
            };
            setNodes((current) => current.map((item) => item.id === childId ? completedChild : item));
            await persistMediaNodes([completedChild], [connection]);
        } catch (error) {
            const details = getErrorMessage(error, "视频画面裁切失败");
            setNodes((current) => current.map((item) => item.id === childId ? {
                ...item,
                metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails: details },
            } : item));
        }
    }, [persistMediaNodes, setConnections, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const saveAnnotatedImageNode = useCallback(async (node: CanvasNodeData, dataUrl: string) => {
        const image = await uploadImage(dataUrl);
        const size = fitNodeSize(image.width, image.height, node.width, node.height);
        const childId = nanoid();
        const child: CanvasNodeData = { id: childId, type: CanvasNodeType.Image, title: `${node.title || "图片"} · 标注`, position: { x: node.position.x + node.width + 96, y: node.position.y }, width: size.width, height: size.height, metadata: mediaResultMetadata("derived", { ...imageMetadata(image), prompt: node.metadata?.prompt, generatedFromNodeId: node.id }) };
        const connection = { id: nanoid(), fromNodeId: node.id, toNodeId: childId };
        setNodes((current) => [...current, child]);
        setConnections((current) => [...current, connection]);
        setSelectedNodeIds(new Set([childId]));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        setAnnotationNodeId(null);
        await persistMediaNodes([child], [connection]);
    }, [message, persistMediaNodes, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const closeFrameDialog = useCallback(() => {
        if (extractingVideoFramesNodeIdRef.current) return;
        setFrameDialogNodeId(null);
    }, []);

    const extractVideoFrames = useCallback(async (node: CanvasNodeData, params: CanvasVideoFrameParams) => {
        const content = node.metadata?.content;
        const resourceId = ownedResourceIdFromMediaRef(node.metadata?.storageKey, content);
        const effectiveStorageKey = node.metadata?.storageKey || (resourceId ? resourceStorageKey(resourceId) : "");
        if ((!content && !effectiveStorageKey) || extractingVideoFramesNodeIdRef.current || !params.timesMs.length) return;
        const progress = startUploadStatus("关键帧截取", "读取视频资源", params.timesMs.length + 2);
        extractingVideoFramesNodeIdRef.current = node.id;
        setExtractingVideoFramesNodeId(node.id);
        setFrameDialogNodeId(null);
        try {
            const storedBlob = effectiveStorageKey ? await getMediaBlob(effectiveStorageKey).catch(() => null) : null;
            const resolvedUrl = storedBlob ? "" : await resolveMediaUrl(effectiveStorageKey, content || "").catch(() => content || "");
            progress.update("定位并绘制所选画面", 2);
            let captured: Awaited<ReturnType<typeof captureVideoFrames>>;
            try {
                captured = await captureVideoFrames(storedBlob || resolvedUrl, params.timesMs);
            } catch (captureError) {
                const playbackBlob = resourceId ? await getResourcePlaybackBlob(resourceStorageKey(resourceId)).catch(() => null) : null;
                if (!playbackBlob) throw captureError;
                captured = await captureVideoFrames(playbackBlob, params.timesMs);
            }
            const uploadedFrames = [];
            const uploadFailures: string[] = [];
            for (let index = 0; index < captured.frames.length; index += 1) {
                const frame = captured.frames[index];
                try {
                    progress.update(`保存画面（${index + 1}/${captured.frames.length}）`, index + 3);
                    uploadedFrames.push({ timeMs: frame.timeMs, image: await uploadImage(frame.blob) });
                } catch (error) {
                    uploadFailures.push(getErrorMessage(error, "画面图片上传失败"));
                }
            }
            const frameNodes = buildVideoFrameNodes(node, uploadedFrames, nodesRef.current);
            if (!frameNodes.length) throw new Error(uploadFailures[0] || "画面图片保存失败");
            const links = frameNodes.map((frameNode) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: frameNode.id }));
            const nextNodes = [...nodesRef.current, ...frameNodes];
            const nextConnections = [...connectionsRef.current, ...links];
            const selection = new Set(frameNodes.map((frameNode) => frameNode.id));
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            selectedNodeIdsRef.current = selection;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(selection);
            setSelectedConnectionId(null);
            await persistMediaNodes(frameNodes, links);
            const failedCount = captured.failures.length + uploadFailures.length;
            progress.done(failedCount ? `已截取 ${frameNodes.length} 个关键帧，${failedCount} 个失败` : `已截取 ${frameNodes.length} 个关键帧并创建独立图片节点`);
            if (failedCount) message.warning(`${failedCount} 个时间点提取失败，其余画面已创建`);
        } catch (error) {
            const details = getErrorMessage(error, "视频画面提取失败");
            progress.fail(details);
            message.error(details);
        } finally {
            extractingVideoFramesNodeIdRef.current = null;
            setExtractingVideoFramesNodeId(null);
        }
    }, [connectionsRef, message, nodesRef, persistMediaNodes, selectedNodeIdsRef, setConnections, setNodes, setSelectedConnectionId, setSelectedNodeIds, startUploadStatus]);

    // 视频节点工具栏的三个快捷取帧动作直接执行，不再打开批量选帧弹窗。
    const extractVideoFrameAt = useCallback((node: CanvasNodeData, preset: "current" | "first" | "last" = "current") => {
        if (!node.metadata?.content && !node.metadata?.storageKey) {
            message.warning("视频节点为空，无法进行关键帧截取");
            return;
        }
        const video = document.querySelector<HTMLVideoElement>(`[data-node-id="${CSS.escape(node.id)}"] video`);
        const durationMs = resolveCanvasVideoDurationMs(node.metadata?.durationMs, video?.duration);
        const currentMs = video && Number.isFinite(video.currentTime) ? Math.round(video.currentTime * 1000) : 0;
        const timeMs = resolveVideoFramePresetTimeMs(preset, durationMs, currentMs);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        void extractVideoFrames(node, { timesMs: [timeMs] });
    }, [extractVideoFrames, message, setHoveredNodeId, setToolbarNodeId]);

    const openInlineVideoTrim = useCallback((node: CanvasNodeData) => {
        if (!node.metadata?.content) {
            message.warning("视频节点为空，无法剪辑");
            return;
        }
        if (inlineTrimRunningRef.current) return;
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
        // Preload the same shared worker while the user sets the trim range.
        // A failure remains non-blocking here and is reported by submission.
        void warmFFmpeg().catch(() => undefined);
        setInlineTrimNodeId(node.id);
    }, [message, setDialogNodeId, setHoveredNodeId, setToolbarNodeId]);

    const openVideoCrop = useCallback((node: CanvasNodeData) => {
        if (!node.metadata?.content) {
            message.warning("视频节点为空，无法裁切");
            return;
        }
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        // The editor remains responsive while FFmpeg initializes in the
        // background; confirmation then reuses this exact worker instance.
        void warmFFmpeg().catch(() => undefined);
        setVideoCropNodeId(node.id);
    }, [message, setHoveredNodeId, setToolbarNodeId]);

    const closeInlineVideoTrim = useCallback(() => {
        if (!inlineTrimRunningRef.current) setInlineTrimNodeId(null);
    }, []);

    const confirmInlineVideoTrim = useCallback(async (node: CanvasNodeData, requestedRange: InlineVideoTrimRange) => {
        if (inlineTrimRunningRef.current || !node.metadata?.content) return;
        const sourceDurationMs = Math.max(100, node.metadata.durationMs || requestedRange.endMs);
        const range = normalizeInlineVideoTrimRange(requestedRange, sourceDurationMs);
        inlineTrimRunningRef.current = true;
        setInlineTrimRunning(true);
        const progress = startUploadStatus("剪辑视频", "加载 FFmpeg", 4);
        try {
            const output = await trimVideoSegment(
                { url: node.metadata.content, storageKey: node.metadata.storageKey },
                range,
                sourceDurationMs,
                (status) => progress.update(status.phase === "loading" ? "加载 FFmpeg" : status.phase === "reading" ? "读取视频资源" : "正在裁切片段", status.phase === "encoding" ? 3 : 2),
            );
            progress.update("保存剪辑结果", 4);
            const uploaded = await uploadMediaFile(output, "video");
            const existingTrimCount = nodesRef.current.filter((item) => item.metadata?.videoTrimSourceNodeId === node.id).length;
            const child: CanvasNodeData = {
                id: nanoid(),
                type: CanvasNodeType.Video,
                title: `${node.title || "视频"} · 剪辑片段`,
                position: {
                    x: node.position.x + node.width + 96,
                    y: node.position.y + existingTrimCount * 48,
                },
                width: node.width,
                height: node.height,
                metadata: mediaResultMetadata("derived", {
                    ...applyInlineVideoTrimMetadata(node.metadata || {}, videoMetadata(uploaded), range),
                    status: NODE_STATUS_SUCCESS,
                    prompt: `从「${node.title || "视频"}」剪辑 ${((range.endMs - range.startMs) / 1000).toFixed(2)} 秒片段`,
                    videoTrimSourceNodeId: node.id,
                }),
            };
            const connection: CanvasConnection = { id: nanoid(), fromNodeId: node.id, toNodeId: child.id };
            const nextNodes = [...nodesRef.current, child];
            const nextConnections = [...connectionsRef.current, connection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            selectedNodeIdsRef.current = new Set([child.id]);
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([child.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(null);
            await persistMediaNodes([child]);
            setInlineTrimNodeId(null);
            progress.done(`已生成 ${((range.endMs - range.startMs) / 1000).toFixed(2)} 秒剪辑视频`);
        } catch (error) {
            const details = getErrorMessage(error, "视频剪辑失败");
            progress.fail(details);
            message.error(details);
        } finally {
            inlineTrimRunningRef.current = false;
            setInlineTrimRunning(false);
        }
    }, [connectionsRef, message, nodesRef, persistMediaNodes, selectedNodeIdsRef, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, startUploadStatus]);

    // 音视频分离同时产出独立音轨和无声视频，原视频始终保留。
    const runExtractVideoAudio = useCallback(async (node: CanvasNodeData, params: { startMs: number; endMs: number }) => {
        const progress = startUploadStatus("音视频分离", "生成无声视频与音轨", 6);
        try {
            const source = { url: node.metadata?.content, storageKey: node.metadata?.storageKey };
            const range = { startMs: params.startMs, endMs: params.endMs };
            const audio = await extractVideoAudio(source, range, node.metadata?.durationMs, (status) => {
                progress.update(status.phase === "loading" ? "加载 FFmpeg" : status.phase === "reading" ? "检查视频音轨" : "正在提取音轨", status.phase === "encoding" ? 2 : 1);
            });
            progress.update("正在生成无声视频", 3);
            const mutedVideo = await removeAudioFromVideo(source, range, node.metadata?.durationMs, (status) => {
                progress.update(status.phase === "reading" ? "读取视频资源" : "正在生成无声视频", status.phase === "encoding" ? 4 : 3);
            });
            progress.update("保存两个独立结果", 5);
            const [uploadedVideo, uploadedAudio] = await Promise.all([uploadMediaFile(mutedVideo, "video"), uploadMediaFile(audio, "audio")]);
            const videoSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
            const audioSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
            const outputX = node.position.x + node.width + 96;
            const silentVideo = createCanvasNode(CanvasNodeType.Video, { x: outputX + videoSpec.width / 2, y: node.position.y + videoSpec.height / 2 }, mediaResultMetadata("derived", {
                ...videoMetadata(uploadedVideo), prompt: `从「${node.title || "视频"}」移除声音`, status: NODE_STATUS_SUCCESS,
                videoAudioSourceNodeId: node.id, videoHasAudio: false,
            }));
            silentVideo.title = `${node.title || "视频"} · 无声视频`;
            const audioNode = createCanvasNode(CanvasNodeType.Audio, { x: outputX + audioSpec.width / 2, y: node.position.y + videoSpec.height + 96 + audioSpec.height / 2 }, mediaResultMetadata("derived", {
                ...audioMetadata(uploadedAudio), prompt: `从「${node.title || "视频"}」提取的声音`, status: NODE_STATUS_SUCCESS,
                audioExtractSourceNodeId: node.id, audioExtractStartMs: params.startMs, audioExtractEndMs: params.endMs,
            }));
            audioNode.title = `${node.title || "视频"} · 音轨`;
            const outputs = [silentVideo, audioNode];
            const outputIds = new Set(outputs.map((item) => item.id));
            const links = outputs.map((item) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: item.id }));
            nodesRef.current = [...nodesRef.current, ...outputs];
            connectionsRef.current = [...connectionsRef.current, ...links];
            setNodes(nodesRef.current);
            setConnections(connectionsRef.current);
            setSelectedNodeIds(outputIds);
            setSelectedConnectionId(null);
            const savedAssets = await persistMediaNodes(outputs, links);
            if (outputs.some((output) => !savedAssets.get(output.id))) throw new Error("分离结果尚未确认保存，请重试；不要将当前节点视为已保存的成品");
            progress.done("已生成并保存无声视频和独立音轨");
        } catch (error) {
            const details = getErrorMessage(error, "音频提取失败");
            setNodes((current) => current.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, mediaOperationError: details } } : item));
            progress.fail(details);
            modal.error({ title: "音视频分离未完成", content: details, okText: "知道了" });
        }
    }, [connectionsRef, message, modal, nodesRef, persistMediaNodes, setConnections, setSelectedConnectionId, setSelectedNodeIds, setNodes, startUploadStatus]);

    // 音视频分离始终处理整段视频，直接生成独立音轨节点，不再打开范围选择弹窗。
    const extractAudioFromVideo = useCallback((node: CanvasNodeData) => {
        if (!node.metadata?.content) {
            message.warning("视频节点为空，无法进行音视频分离");
            return;
        }
        if (segmentRunningRef.current) return;
        segmentRunningRef.current = true;
        setSegmentRunningMode("audio");
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        const video = document.querySelector<HTMLVideoElement>(`[data-node-id="${CSS.escape(node.id)}"] video`);
        const durationMs = resolveCanvasVideoDurationMs(node.metadata.durationMs, video?.duration);
        if (!durationMs || durationMs <= 0) {
            segmentRunningRef.current = false;
            setSegmentRunningMode(null);
            message.warning("视频时长尚未就绪，无法分离整段音频，请稍后重试");
            return;
        }
        void runExtractVideoAudio(node, { startMs: 0, endMs: durationMs }).finally(() => {
            segmentRunningRef.current = false;
            setSegmentRunningMode(null);
        });
    }, [message, runExtractVideoAudio, setHoveredNodeId, setSegmentRunningMode, setToolbarNodeId]);

    const mergeVideosByIds = useCallback(async (videoNodeIds: string[]) => {
        if (mergeVideoRunningRef.current) return;
        const requestedIds = new Set(videoNodeIds);
        const videos = nodesRef.current
            .filter((node) => requestedIds.has(node.id) && node.type === CanvasNodeType.Video && Boolean(node.metadata?.content))
            .sort((left, right) => {
                const leftShot = left.metadata?.shotIndex ?? Number.MAX_SAFE_INTEGER;
                const rightShot = right.metadata?.shotIndex ?? Number.MAX_SAFE_INTEGER;
                return leftShot - rightShot || left.position.y - right.position.y || left.position.x - right.position.x;
            });
        if (videos.length < 2) {
            message.warning("请至少选择两个已有视频");
            return;
        }
        mergeVideoRunningRef.current = true;
        setMergeVideoProgress({ phase: "reading", progress: 0 });
        try {
            const blob = await mergeVideos(videos.map((node) => ({ id: node.id, url: node.metadata?.content, storageKey: node.metadata?.storageKey })), setMergeVideoProgress);
            setMergeVideoProgress({ phase: "encoding", progress: 98 });
            const uploaded = await storeGeneratedVideo({ blob });
            const size = fitNodeSize(uploaded.width || 1280, uploaded.height || 720, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
            const left = Math.max(...videos.map((node) => node.position.x + node.width)) + 120;
            const top = Math.min(...videos.map((node) => node.position.y));
            const mergedNode = createCanvasNode(CanvasNodeType.Video, { x: left + size.width / 2, y: top + size.height / 2 }, mediaResultMetadata("derived", {
                ...videoMetadata(uploaded),
                prompt: `按选中顺序合并 ${videos.length} 段视频`,
                workflowKind: "final",
                workflowTitle: "合并成片",
                videoEditOperation: "concat",
                videoMergeSourceNodeIds: videos.map((node) => node.id),
                status: NODE_STATUS_SUCCESS,
            }));
            mergedNode.title = `合并成片 · ${videos.length} 段`;
            mergedNode.width = size.width;
            mergedNode.height = size.height;
            mergedNode.position = { x: left, y: top };
            const links = videos.map((node) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: mergedNode.id }));
            const nextNodes = [...nodesRef.current, mergedNode];
            const nextConnections = [...connectionsRef.current, ...links];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            const selection = new Set([mergedNode.id]);
            selectedNodeIdsRef.current = selection;
            setSelectedNodeIds(selection);
            setSelectedConnectionId(null);
            setDialogNodeId(null);
            await persistMediaNodes([mergedNode]);
            setMergeVideoProgress({ phase: "encoding", progress: 100 });
        } catch (error) {
            message.error(getErrorMessage(error, "视频合并失败"));
        } finally {
            mergeVideoRunningRef.current = false;
            window.setTimeout(() => setMergeVideoProgress(null), 700);
        }
    }, [connectionsRef, message, nodesRef, persistMediaNodes, selectedNodeIdsRef, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const mergeSelectedVideos = useCallback(() => mergeVideosByIds(Array.from(selectedNodeIdsRef.current)), [mergeVideosByIds, selectedNodeIdsRef]);

    const openPanoramaConfig = useCallback((node: CanvasNodeData) => {
        setPanoramaConfigNodeId(node.id);
    }, []);

    const createPanoramaViewerWithConfig = useCallback((node: CanvasNodeData, composedPrompt: string, config: PanoramaGenerateConfig) => {
        const panoramaSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Panorama];
        const childId = nanoid();
        const childNode: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Panorama,
            title: `${node.title || "图片"} · 全景`,
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: panoramaSpec.width,
            height: panoramaSpec.height,
            metadata: {
                prompt: composedPrompt || node.metadata?.prompt,
                panoramaConfig: {
                    projection: config.projection,
                    sourceMode: config.sourceMode,
                    smartBase: config.smartBase,
                    directImageUrl: config.directImageUrl ?? null,
                },
            },
        };
        setNodes((current) => [...current, childNode]);
        setConnections((current) => {
            const linkTargets = new Set<string>([node.id]);
            config.referenceImages.forEach((reference) => linkTargets.add(reference.id));
            const extraConnections = config.referenceImages
                .filter((reference) => reference.id !== node.id)
                .map((reference) => ({ id: nanoid(), fromNodeId: reference.id, toNodeId: childId }));
            return [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }, ...extraConnections];
        });
        setSelectedNodeIds(new Set([childId]));
        setSelectedConnectionId(null);
        // 全景节点是纯查看器，创建后不弹提示词面板。
        setDialogNodeId(null);
        setPanoramaConfigNodeId(null);
    }, [message, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const addPanoramaCaptureNode = useCallback(async (node: CanvasNodeData, dataUrl: string, title: string) => {
        const image = await uploadImage(dataUrl);
        const size = fitNodeSize(image.width || 720, image.height || 405);
        // 已有导出时按列错开，避免多张截图叠在同一位置。
        const outputCount = connectionsRef.current.filter((connection) => connection.fromNodeId === node.id).length;
        const childNode: CanvasNodeData = {
            id: nanoid(),
            type: CanvasNodeType.Image,
            title,
            position: { x: node.position.x + node.width + 96, y: node.position.y + (outputCount % 5) * (size.height + 32) },
            width: size.width,
            height: size.height,
            metadata: mediaResultMetadata("derived", { ...imageMetadata(image), prompt: node.metadata?.prompt, generatedFromNodeId: node.id }),
        };
        setNodes((current) => [...current, childNode]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: childNode.id }]);
        await persistMediaNodes([childNode]);
        message.success(`已导出「${title}」`);
    }, [connectionsRef, message, persistMediaNodes, setConnections, setNodes]);

    const splitImageNode = useCallback((node: CanvasNodeData, params: ImageSplitParams) => runImageEdit(node, "宫格", async (source, guard) => {
        const images: Array<{ image: UploadedImage; row: number; column: number }> = [];
        for await (const piece of splitImageDataUrl(source, params, guard.signal)) {
            guard.assertCurrent();
            const image = await uploadImage(piece.dataUrl, undefined, guard.expectedScope);
            guard.assertCurrent();
            images.push({ image, row: piece.row, column: piece.column });
        }
        return localImageEditNodes(node, "宫格", images);
    }), [runImageEdit]);

    /** 局部重绘（画笔蒙版）和区域标注（编号框）共用同一条生成流程，只是参考图与蒙版的准备方式不同。 */
    const editImageNode = useCallback(async (node: CanvasNodeData, payload: CanvasImageMaskEditPayload | CanvasImageRegionEditPayload | ImageInstructionEditPayload) => {
        if (!node.metadata?.content) return;
        const baseGenerationConfig = buildGenerationConfig(effectiveConfig, node, "image");
        const selectedModel = payload.generationConfig?.model || payload.generationConfig?.imageModel || baseGenerationConfig.model;
        const modelDefaults = defaultImageParamsForModel(baseGenerationConfig, selectedModel);
        const selectedImageProfile = modelCapabilityConfigFor(baseGenerationConfig, selectedModel).image;
        // 区域标注和整图指令（文字编辑、去除背景）靠参考图定位，不要求模型支持蒙版；画笔模式仍必须提交蒙版。
        const regionPayload = "regions" in payload ? payload : undefined;
        const instruction = "instruction" in payload ? payload : undefined;
        const regionMode = Boolean(regionPayload?.regions.length);
        if (regionPayload && !regionMode) {
            message.warning("请先在图片上框选需要修改的区域");
            return;
        }
        if ((regionMode || instruction) && !selectedImageProfile?.references.maxImages) {
            message.error("当前图片模型不支持参考图，请选择支持图生图的模型");
            return;
        }
        if (!regionMode && !instruction && !selectedImageProfile?.references.maskSupported) {
            message.error("当前图片模型不支持局部重绘蒙版，请选择支持蒙版编辑的模型，或改用区域标注");
            return;
        }
        const generationConfig = {
            ...baseGenerationConfig,
            ...payload.generationConfig,
            model: selectedModel,
            imageModel: payload.generationConfig?.imageModel || payload.generationConfig?.model || effectiveConfig.imageModel,
            quality: normalizeMaskEditQuality(payload.generationConfig?.quality || node.metadata?.quality || baseGenerationConfig.quality || modelDefaults.quality, payload.generationConfig?.size || node.metadata?.size || baseGenerationConfig.size || modelDefaults.size),
            count: String(payload.generationConfig?.count || 1),
            // 原图像素尺寸不是模型的输出尺寸合同；非高级设置时使用模型默认尺寸，避免把节点尺寸误发给上游。
            size: payload.generationConfig?.size || node.metadata?.size || modelDefaults.size,
        };
        if (!checkImageGenerationConfig(node.id, generationConfig)) return;
        const userPrompt = payload.prompt.trim();
        const source = nodeReferenceImage(node);
        if (!source) return;
        let prompt = instruction ? userPrompt : `只修改蒙版透明区域，其他区域保持不变。${userPrompt}`;
        const resultTitle = instruction?.title || userPrompt.slice(0, 32) || "局部编辑结果";
        let editReferences = [source];
        let editMask: { id: string; name: string; type: string; dataUrl: string } | undefined = "maskDataUrl" in payload ? { id: `${node.id}-mask`, name: "mask.png", type: "image/png", dataUrl: payload.maskDataUrl } : undefined;
        if (regionPayload && regionMode) {
            try {
                // 提交时重读原图：弹窗打开期间原图可能被替换，区域按比例换算到当前像素尺寸。
                const dataUrl = await imageToDataUrl({ url: node.metadata.content, storageKey: node.metadata.storageKey });
                if (!dataUrl) throw new Error("图片读取失败");
                const element = await loadRasterImage(dataUrl);
                const size = { width: element.naturalWidth, height: element.naturalHeight };
                const regions = scaleRegions(regionPayload.regions, regionPayload.size, size);
                const annotatedReference = (selectedImageProfile?.references.maxImages || 0) >= 2;
                const useMask = Boolean(selectedImageProfile?.references.maskSupported);
                prompt = buildRegionEditPrompt({ prompt: userPrompt, regions, size, annotatedReference, mask: useMask });
                if (annotatedReference) editReferences = [source, { id: `${node.id}-regions`, name: "regions.jpg", type: "image/jpeg", dataUrl: renderRegionAnnotatedImage(element, size, regions), width: size.width, height: size.height }];
                editMask = useMask ? { id: `${node.id}-mask`, name: "mask.png", type: "image/png", dataUrl: exportRegionMask(size, regions) } : undefined;
            } catch (error) {
                message.error(`区域标注准备失败：${getErrorMessage(error, "请重试")}`);
                return;
            }
        }
        const styleExecution = resolveImageEditStyle(node, prompt, generationConfig);
        if (!styleExecution) return;
        const { prompt: effectivePrompt, metadata: styleMetadata } = styleExecution;
        const requestedCount = Math.max(1, Number(generationConfig.count) || 1);
        const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, requestedCount, [source]);
        setMaskEditNodeId(null);
        setRegionEditNodeId(null);
        setTextEditNodeId(null);
        setBackgroundRemovalNodeId(null);
        const rootId = nanoid();
        const childIds = requestedCount > 1 ? Array.from({ length: requestedCount }, () => nanoid()) : [];
        const targetIds = requestedCount > 1 ? childIds : [rootId];
        const imageSize = { width: node.width, height: node.height };
        const preferredPosition = { x: node.position.x + node.width + 96, y: node.position.y };
        const rootPosition = findAvailableGenerationGroupPosition(nodesRef.current, preferredPosition, imageGenerationGroupSize(imageSize, imageSize, childIds.length));
        const rootNode: CanvasNodeData = {
            id: rootId,
            type: CanvasNodeType.Image,
            title: resultTitle,
            position: rootPosition,
            width: node.width,
            height: node.height,
            metadata: {
                ...canvasGenerationPromptMetadata(userPrompt, effectivePrompt),
                status: NODE_STATUS_LOADING,
                isBatchRoot: requestedCount > 1,
                batchChildIds: requestedCount > 1 ? childIds : undefined,
                batchFailedCount: requestedCount > 1 ? 0 : undefined,
                imageBatchExpanded: requestedCount > 1 ? true : undefined,
                ...generationMetadata,
                ...styleMetadata,
            },
        };
        const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
            id,
            type: CanvasNodeType.Image,
            title: `${instruction?.title || userPrompt.slice(0, 28) || "局部编辑结果"} · ${index + 1}`,
            position: imageGenerationChildPosition(rootNode.position, rootNode.width, imageSize, index),
            width: node.width,
            height: node.height,
            metadata: {
                ...canvasGenerationPromptMetadata(userPrompt, effectivePrompt),
                status: NODE_STATUS_LOADING,
                batchRootId: rootId,
                ...generationMetadata,
                ...styleMetadata,
            },
        }));
        setRunningNodeId(rootId);
        setNodes((current) => [...current, rootNode, ...childNodes]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: rootId }, ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: rootId, toNodeId: childId }))]);
        setSelectedNodeIds(new Set([rootId, ...childIds]));
        setSelectedConnectionId(null);
        setDialogNodeId(rootId);
        const controller = startGenerationRequest(rootId, node.id, rootId);
        targetIds.forEach((targetId) => startGenerationRequest(targetId, node.id, rootId, controller));
        let hasSuccess = false;
        let failureCount = 0;
        let representativeError: string | undefined;
        try {
            await Promise.all(targetIds.map(async (targetId) => {
                try {
                    const result = await runBackendCanvasGenerationTask({
                        projectId,
                        nodeId: targetId,
                        mode: "image",
                        prompt: effectivePrompt,
                        config: { ...generationConfig, count: "1" },
                        referenceImages: editReferences,
                        mask: editMask,
                        signal: controller.signal,
                        metadata: { sourceNodeId: node.id, edit: instruction?.instruction || (regionMode ? "region" : "mask"), ...styleMetadata },
                        onTaskCreated: (task) => bindGenerationTask(targetId, task),
                    });
                    const image = result.images?.find((item) => item?.dataUrl);
                    if (!image?.dataUrl) throw new Error("后端任务没有返回图片");
                    const uploaded = await uploadImage(image.dataUrl);
                    const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
                    const currentNode = nodesRef.current.find((item) => item.id === targetId);
                    if (!currentNode) throw new Error("局部编辑节点已被删除");
                    const finalizedNode = { ...currentNode, width: size.width, height: size.height, metadata: { ...currentNode.metadata, ...imageMetadata(uploaded), prompt: effectivePrompt, ...generationMetadata } };
                    setNodes((current) => current.map((item) => {
                        if (item.id === targetId) return finalizedNode;
                        if (item.id !== rootId || requestedCount <= 1 || item.metadata?.primaryImageId) return item;
                        return { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), primaryImageId: targetId, status: NODE_STATUS_SUCCESS } };
                    }));
                    await persistMediaNodes([finalizedNode]);
                    hasSuccess = true;
                } catch (error) {
                    if (isGenerationCanceled(error)) return;
                    failureCount += 1;
                    const failure = nodeFailureMetadata(error);
                    representativeError = failure.errorDetails;
                    setNodes((current) => current.map((item) => (item.id === targetId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, ...failure } } : item)));
                } finally {
                    finishGenerationRequest(targetId, controller);
                }
            }));
            if (controller.signal.aborted) {
                setNodes((current) => {
                    const cancelled = cancelIncompleteImageBatch(rootId, childIds, current, []);
                    if (cancelled.removedIds.length) {
                        const removed = new Set(cancelled.removedIds);
                        setConnections((connections) => connections.filter((connection) => !removed.has(connection.fromNodeId) && !removed.has(connection.toNodeId)));
                    }
                    return cancelled.nodes.map((item) => {
                        if (item.id !== rootId) return item;
                        if (item.metadata?.content) return item;
                        return { ...item, metadata: { ...item.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } };
                    });
                });
                return;
            }
            if (failureCount > 0) {
                message.error(hasSuccess ? "部分局部编辑失败" : representativeError || "局部编辑失败");
            }
            setNodes((current) => current.map((item) => {
                if (item.id !== rootId) return item;
                return {
                    ...item,
                    metadata: {
                        ...item.metadata,
                        status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                        batchFailedCount: requestedCount > 1 ? failureCount : undefined,
                        ...(hasSuccess
                            ? { errorDetails: undefined }
                            : { errorDetails: representativeError || "局部编辑失败" }),
                    },
                };
            }));
        } finally {
            if (requestedCount > 1) finishGenerationRequest(rootId, controller);
            setRunningNodeId(null);
        }
    }, [bindGenerationTask, checkImageGenerationConfig, effectiveConfig, finishGenerationRequest, message, nodesRef, persistMediaNodes, projectId, resolveImageEditStyle, setConnections, setDialogNodeId, setNodes, setRunningNodeId, setSelectedConnectionId, setSelectedNodeIds, startGenerationRequest]);

    /** 用所选文本模型识别图片文字，只返回结果，不在画布上建节点。 */
    const detectImageText = useCallback(async (node: CanvasNodeData, model: string, signal: AbortSignal) => {
        const source = nodeReferenceImage(node);
        if (!source) throw new Error("图片节点为空，无法识别文字");
        const config = { ...effectiveConfig, model, textModel: model };
        if (!isAiConfigReady(config, model)) throw new Error("这个文本模型还没有配置可用渠道，请先在设置中完成配置");
        if (!textModelSupportsImages(config, model)) throw new Error("这个文本模型没有开启图片输入，请换一个支持看图的文本模型");
        const result = await runBackendCanvasGenerationTask({
            projectId,
            nodeId: `${node.id}-text-detect`,
            mode: "text",
            prompt: IMAGE_TEXT_DETECTION_PROMPT,
            config,
            referenceImages: [source],
            signal,
            metadata: { sourceNodeId: node.id, edit: "text-detection" },
        });
        return parseDetectedImageText(String(result.text || ""));
    }, [effectiveConfig, isAiConfigReady, projectId]);

    const editImageText = useCallback((node: CanvasNodeData, payload: CanvasImageTextEditPayload) => {
        if (!changedImageTextLines(payload.lines).length) return;
        return editImageNode(node, { instruction: "text", prompt: buildImageTextEditPrompt(payload.lines), title: `${node.title || "图片"} · 文字修改`, generationConfig: payload.generationConfig });
    }, [editImageNode]);

    const removeImageBackground = useCallback((node: CanvasNodeData, payload: CanvasImageBackgroundRemovalPayload) => {
        const model = payload.generationConfig?.model || payload.generationConfig?.imageModel || buildGenerationConfig(effectiveConfig, node, "image").model;
        const transparent = payload.generationConfig?.transparentBackground === "true" && imageModelSupportsTransparentBackground(effectiveConfig, model);
        return editImageNode(node, { instruction: "remove-background", prompt: buildBackgroundRemovalPrompt(payload.subject, transparent), title: `${node.title || "图片"} · 去除背景`, generationConfig: payload.generationConfig });
    }, [editImageNode, effectiveConfig]);

    const upscaleImageNode = useCallback((node: CanvasNodeData, params: CanvasImageUpscaleParams) => runImageEdit(node, "放大", async (source, guard) => {
        const upscaled = await upscaleDataUrl(source, params, guard.signal);
        guard.assertCurrent();
        const image = await uploadImage(upscaled, undefined, guard.expectedScope);
        guard.assertCurrent();
        return localImageEditNodes(node, "放大", [{ image }]);
    }), [runImageEdit]);

    const generateAngleNode = useCallback(async (node: CanvasNodeData, params: CanvasImageAngleParams) => {
        if (!node.metadata?.content) return;
        const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
        if (!checkImageGenerationConfig(node.id, generationConfig)) return;
        const childId = nanoid();
        const imageSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const title = buildAngleLabel(params);
        const prompt = buildAnglePrompt(params);
        const source = nodeReferenceImage(node);
        if (!source) return;
        const styleExecution = resolveImageEditStyle(node, prompt, generationConfig);
        if (!styleExecution) return;
        const { prompt: effectivePrompt, metadata: styleMetadata } = styleExecution;
        const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [source]);
        setAngleNodeId(null);
        setRunningNodeId(childId);
        setNodes((current) => [...current, { id: childId, type: CanvasNodeType.Image, title, position: { x: node.position.x + node.width + 96, y: node.position.y }, width: imageSpec.width, height: imageSpec.height, metadata: { prompt: effectivePrompt, status: NODE_STATUS_LOADING, ...generationMetadata, ...styleMetadata } }]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
        const controller = startGenerationRequest(childId, node.id, childId);
        try {
            const result = await runBackendCanvasGenerationTask({ projectId, nodeId: childId, mode: "image", prompt: effectivePrompt, config: generationConfig, referenceImages: [source], signal: controller.signal, metadata: { sourceNodeId: node.id, edit: "angle", ...styleMetadata }, onTaskCreated: (task) => bindGenerationTask(childId, task) });
            const image = result.images?.[0];
            if (!image?.dataUrl) throw new Error("后端任务没有返回图片");
            const uploaded = await uploadImage(image.dataUrl);
            const size = fitNodeSize(uploaded.width, uploaded.height, imageSpec.width, imageSpec.height);
            const currentNode = nodesRef.current.find((item) => item.id === childId);
            if (!currentNode) throw new Error("视角生成节点已被删除");
            const finalizedNode = { ...currentNode, width: size.width, height: size.height, metadata: { ...currentNode.metadata, ...imageMetadata(uploaded), prompt: effectivePrompt, ...generationMetadata } };
            setNodes((current) => current.map((item) => item.id === childId ? finalizedNode : item));
            await persistMediaNodes([finalizedNode]);
        } catch (error) {
            if (isGenerationCanceled(error)) return;
            const failure = nodeFailureMetadata(error);
            setNodes((current) => current.map((item) => item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, ...failure } } : item));
        } finally {
            finishGenerationRequest(childId, controller);
            setRunningNodeId(null);
        }
    }, [bindGenerationTask, checkImageGenerationConfig, effectiveConfig, finishGenerationRequest, nodesRef, persistMediaNodes, projectId, resolveImageEditStyle, setConnections, setDialogNodeId, setNodes, setRunningNodeId, setSelectedNodeIds, startGenerationRequest]);

    const generateLightingNode = useCallback((node: CanvasNodeData, options: CanvasImageLightingOptions, prompt: string) => {
        if (!node.metadata?.content) return;
        const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
        const childId = nanoid();
        const imageSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const title = buildLightingLabel(options);
        const source = nodeReferenceImage(node);
        if (!source) return;
        const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [source]);
        setLightingNodeId(null);
        setNodes((current) => [...current, {
            id: childId,
            type: CanvasNodeType.Image,
            title,
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: imageSpec.width,
            height: imageSpec.height,
            metadata: {
                prompt,
                status: NODE_STATUS_IDLE,
                generationMode: "image",
                ...generationMetadata,
            },
        }]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setSelectedConnectionId(null);
        setDialogNodeId(childId);
    }, [effectiveConfig, setConnections, setDialogNodeId, setLightingNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const generateEmotionNode = useCallback(async (node: CanvasNodeData, payload: CanvasImageEmotionPayload) => {
        if (!node.metadata?.content) return;
        const baseConfig = buildGenerationConfig(effectiveConfig, node, "image");
        const providerSize = emotionGenerationSize(payload.editRegion);
        const generationConfig = { ...baseConfig, count: "1", size: providerSize, quality: !baseConfig.quality || baseConfig.quality === "auto" ? "high" : baseConfig.quality };
        if (!checkImageGenerationConfig(node.id, generationConfig)) return;
        if (resolveModelRequestConfig(generationConfig, generationConfig.model).interfaceType !== "openai-image") {
            message.error("表情编辑需要支持多参考图编辑的 OpenAI Images 渠道");
            return;
        }
        const imageProfile = modelCapabilityConfigFor(generationConfig, generationConfig.model).image!;
        const editPlan = resolveEmotionEditPlan(imageProfile.references.maskSupported);
        const source = nodeReferenceImage(node);
        if (!source) return;
        const editReference = {
            id: `${node.id}-${payload.presetId}-edit-region`,
            name: "emotion-edit-region.png",
            type: "image/png",
            dataUrl: payload.sourceDataUrl,
        };
        const characterReference = {
            id: `${node.id}-${payload.presetId}-character`,
            name: `${payload.characterName}-face.jpg`,
            type: "image/jpeg",
            dataUrl: payload.characterDataUrl,
        };
        const childId = nanoid();
        const styleExecution = resolveImageEditStyle(node, payload.prompt, generationConfig);
        if (!styleExecution) return;
        const { prompt: effectivePrompt, metadata: styleMetadata } = styleExecution;
        const providerPrompt = normalizeEmotionPromptForProvider(effectivePrompt);
        const generationMetadata = { ...buildImageGenerationMetadata("edit", generationConfig, 1, [source]), size: `${payload.imageWidth}x${payload.imageHeight}` };
        const emotionEdit = { sourceNodeId: node.id, characterName: payload.characterName, presetId: payload.presetId, intimacy: payload.intimacy, arousal: payload.arousal, label: payload.label, faceBox: payload.faceBox, editRegion: payload.editRegion, sourceWidth: payload.imageWidth, sourceHeight: payload.imageHeight, providerSize, editMode: editPlan.mode };
        if (editPlan.notice) message.info(editPlan.notice);
        setEmotionNodeId(null);
        setRunningNodeId(childId);
        setNodes((current) => [...current, { id: childId, type: CanvasNodeType.Image, title: `${payload.characterName} · ${payload.label}`, position: { x: node.position.x + node.width + 96, y: node.position.y }, width: node.width, height: node.height, metadata: { prompt: providerPrompt, status: NODE_STATUS_LOADING, ...generationMetadata, ...styleMetadata, emotionEdit } }]);
        setConnections((current) => [...current, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setSelectedConnectionId(null);
        setDialogNodeId(childId);
        const controller = startGenerationRequest(childId, node.id, childId);
        try {
            const mask = emotionProviderMask(editPlan, { id: `${node.id}-emotion-mask`, name: "emotion-mask.png", type: "image/png", dataUrl: payload.maskDataUrl });
            const result = await runBackendCanvasGenerationTask({ projectId, nodeId: childId, mode: "image", prompt: providerPrompt, config: generationConfig, referenceImages: [editReference, characterReference], mask, signal: controller.signal, metadata: { sourceNodeId: node.id, edit: "emotion", emotionEditMode: editPlan.mode, emotion: emotionEdit, ...styleMetadata }, onTaskCreated: (task) => bindGenerationTask(childId, task) });
            const image = result.images?.[0];
            if (!image?.dataUrl) throw new Error("后端任务没有返回图片");
            const sourceDataUrl = await resolveImageUrl(node.metadata.storageKey, node.metadata.content, { cacheMiss: true });
            const composited = await compositeEmotionImage(sourceDataUrl, image.dataUrl, payload.editRegion, payload.faceBox);
            const uploaded = await uploadImage(composited);
            const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
            const currentNode = nodesRef.current.find((item) => item.id === childId);
            if (!currentNode) throw new Error("表情编辑节点已被删除");
            const finalizedNode = { ...currentNode, width: size.width, height: size.height, metadata: { ...currentNode.metadata, ...imageMetadata(uploaded), prompt: providerPrompt, ...generationMetadata, emotionEdit } };
            setNodes((current) => current.map((item) => item.id === childId ? finalizedNode : item));
            await persistMediaNodes([finalizedNode]);
        } catch (error) {
            if (isGenerationCanceled(error)) return;
            const failure = nodeFailureMetadata(error);
            message.error(failure.errorDetails);
            setNodes((current) => current.map((item) => item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, ...failure } } : item));
        } finally { finishGenerationRequest(childId, controller); setRunningNodeId(null); }
    }, [bindGenerationTask, checkImageGenerationConfig, effectiveConfig, finishGenerationRequest, message, nodesRef, persistMediaNodes, projectId, resolveImageEditStyle, setConnections, setDialogNodeId, setNodes, setRunningNodeId, setSelectedConnectionId, setSelectedNodeIds, startGenerationRequest]);

    return {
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
        rotateImageNode,
        rotatingImageNodeId,
        cropNodeId,
        videoCropNodeId,
        cropVideoNode,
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
        editImageNode,
        maskEditNodeId,
        regionEditNodeId,
        setRegionEditNodeId,
        openImagePreset,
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
        generateEmotionNode,
        setEmotionNodeId,
        setAnnotationNodeId,
        setCropNodeId,
        setVideoCropNodeId,
        setMaskEditNodeId,
        setUpscaleNodeId,
        splitImageNode,
        upscaleImageNode,
        upscaleNodeId,
    };
}
