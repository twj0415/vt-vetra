import React, { useCallback, useEffect, useRef, useState } from "react";
import { NodeExternalHeader } from "./canvas-node-header";
import type { ReactNode } from "react";
import { ChevronRight, Copy, Download, Lock, Pencil, RefreshCw, ScanSearch, Star, Trash2 } from "lucide-react";

import { useCanvasNodeActions } from "./canvas-node-action-context";
import { canvasNodeDetailsSource, canvasNodeFailureActions } from "@/lib/canvas/canvas-node-failure-actions";
import type { GenerationStateView } from "@/lib/generation-state-view";

import { canvasThemes } from "@/lib/canvas-theme";
import { canvasConnectionTilt } from "@/lib/canvas/canvas-connection-tilt";
import type { CanvasNodeRenderLOD } from "@/lib/canvas/canvas-node-lod";
import { useCanvasConnectionTilt } from "./use-canvas-connection-tilt";
import { storyboardMinNodeHeight } from "@/lib/canvas/canvas-storyboard-layout";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { getNodeDefinition, getNodeInteraction, getNodeMinSize, shouldKeepAspectRatio } from "@/lib/canvas/node-registry";
import { CANVAS_POPUP_SELECTOR } from "@/lib/canvas/canvas-wheel-intent";
import { CanvasNodeContent, CanvasNodeImageInfo } from "./canvas-node-content";
import { isCanvasCharacterCard, isManualCanvasCharacterCard } from "@/lib/canvas/canvas-node-semantics";
import { CanvasVideoCropEditor, type CanvasVideoCropRect } from "./canvas-video-crop-dialog";
import { CanvasImageCropEditor, type CanvasImageCropRect } from "./canvas-node-crop-dialog";
import { CanvasImageAnnotationEditor } from "./canvas-node-annotation-dialog";
import { CanvasImageMaskEditor, type CanvasImageMaskEditPayload } from "./canvas-node-mask-edit-dialog";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasMediaNodeOrigin, canvasMediaNodeRole } from "@/lib/canvas/canvas-node-semantics";
import { takeCanvasNodeTextEdit } from "@/lib/canvas/canvas-text-edit-intent";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

// 内嵌播放器自行拦截控制栏事件，画面仍属于节点正文。
const nodeControlSelector = `button,a,input,textarea,select,summary,audio,video[controls],.canvas-video-player[data-fullscreen],iframe,[contenteditable=true],[role=button],[role=slider],[data-node-control],${CANVAS_POPUP_SELECTOR}`;

function nodeBodyTarget(event: React.MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest(nodeControlSelector)) return false;
    const scroller = target.closest<HTMLElement>("[data-canvas-wheel-scroll]");
    if (scroller && scroller.offsetWidth > scroller.clientWidth) {
        const rect = scroller.getBoundingClientRect();
        if (event.clientX >= rect.left + rect.width * scroller.clientWidth / scroller.offsetWidth) return false;
    }
    return true;
}

type CanvasNodeProps = {
    data: CanvasNodeData;
    dragOffset?: Position;
    scale: number;
    /** 由渲染模型按视口和缩放给出；悬停、编辑和媒体激活时节点内部会提升为 full。 */
    renderLOD?: CanvasNodeRenderLOD;
    isSelected: boolean;
    mediaActive?: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    connectionApproach?: Position;
    forceInputVisible?: boolean;
    openConnectionRail?: "source" | "target";
    showImageInfo: boolean;
    reduceMediaEffects?: boolean;
    readOnly?: boolean;
    resourceLabel?: CanvasResourceReference;
    mentionReferences?: CanvasResourceReference[];
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    drawingProjectId?: string;
    batchCount?: number;
    batchPreviewNodes?: CanvasNodeData[];
    batchState?: GenerationStateView | null;
    batchExpanded?: boolean;
    batchClosing?: boolean;
    batchOpening?: boolean;
    batchRecovering?: boolean;
    batchPrimary?: boolean;
    batchMotion?: { x: number; y: number; index: number };
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.PointerEvent, nodeId: string, handleType: "source" | "target", handleId?: string, anchorRatio?: number) => void;
    onConnectionRailActivate?: (nodeId: string, handleType: "source" | "target", point: { x: number; y: number }) => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onTitleChange?: (nodeId: string, title: string) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onReloadResource?: (node: CanvasNodeData) => void;
    onOpenTaskDetails?: (node: CanvasNodeData) => void;
    onCancelTask?: (node: CanvasNodeData) => void;
    onOpenVersions?: (node: CanvasNodeData) => void;
    onViewImage?: (node: CanvasNodeData) => void;
    onReplaceMedia?: (node: CanvasNodeData) => void;
    onOpenTextEditor?: (node: CanvasNodeData) => void;
    onOpenDrawing?: (node: CanvasNodeData) => void;
    onMediaPlayRequest?: (nodeId: string) => void;
    imageCropActive?: boolean;
    onCancelImageCrop?: () => void;
    onConfirmImageCrop?: (node: CanvasNodeData, crop: CanvasImageCropRect) => void | Promise<void>;
    annotationActive?: boolean;
    onCancelAnnotation?: () => void;
    onConfirmAnnotation?: (node: CanvasNodeData, dataUrl: string) => void | Promise<void>;
    maskEditActive?: boolean;
    maskEditConfig?: AiConfig;
    onCancelMaskEdit?: () => void;
    onConfirmMaskEdit?: (node: CanvasNodeData, payload: CanvasImageMaskEditPayload) => void | Promise<void>;
    videoCropActive?: boolean;
    onCancelVideoCrop?: () => void;
    onConfirmVideoCrop?: (node: CanvasNodeData, crop: CanvasVideoCropRect, sourceDimensions: { width: number; height: number }) => void | Promise<void>;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

export const CanvasNode = React.memo(function CanvasNode({
    data,
    dragOffset,
    scale,
    renderLOD = "full",
    isSelected,
    mediaActive = false,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    connectionApproach,
    forceInputVisible = false,
    openConnectionRail,
    showImageInfo,
    reduceMediaEffects = false,
    readOnly = false,
    mentionReferences = [],
    renderNodeContent,
    drawingProjectId,
    batchCount = 0,
    batchPreviewNodes,
    batchState,
    batchExpanded = false,
    batchClosing = false,
    batchOpening = false,
    batchRecovering = false,
    batchPrimary = false,
    batchMotion,
    onMouseDown,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onConnectionRailActivate,
    onResize,
    onTitleChange,
    onContentChange,
    onToggleBatch,
    onSetBatchPrimary,
    onRetry,
    onReloadResource,
    onOpenTaskDetails,
    onCancelTask,
    onOpenVersions,
    onViewImage,
    onOpenTextEditor,
    onOpenDrawing,
    onMediaPlayRequest,
    imageCropActive = false,
    onCancelImageCrop,
    onConfirmImageCrop,
    annotationActive = false,
    onCancelAnnotation,
    onConfirmAnnotation,
    maskEditActive = false,
    maskEditConfig,
    onCancelMaskEdit,
    onConfirmMaskEdit,
    videoCropActive = false,
    onCancelVideoCrop,
    onConfirmVideoCrop,
    onContextMenu,
}: CanvasNodeProps) {
    const theme = canvasThemes[useActiveTheme()];
    const [hovered, setHovered] = useState(false);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [titleDraft, setTitleDraft] = useState(data.title);
    const { download: downloadNode, duplicate: duplicateNode, deleteNode, openNode } = useCanvasNodeActions();
    const viewOnly = readOnly || Boolean(data.metadata?.locked);
    const hasImageContent = data.type === CanvasNodeType.Image && Boolean(data.metadata?.content);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const hasAudioContent = data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content || data.metadata?.storageKey);
    const isComposerNode = data.type === CanvasNodeType.Config;
    const isBatchRoot = data.type === CanvasNodeType.Image && Boolean(data.metadata?.isBatchRoot) && batchCount > 1;
    const isBatchChild = data.type === CanvasNodeType.Image && Boolean(data.metadata?.batchRootId);
    const showStatusTrack = Boolean(data.metadata?.locked || isBatchRoot || (isBatchChild && !readOnly));
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    const nodeState = isFocusRelated ? "focus" : isConnectionTarget ? "target" : isSelected ? "selected" : isRelated && !isBatchChild ? "related" : "idle";
    const showOutputConnection = getNodeDefinition(data.type)?.showOutputConnection !== false;
    const scriptMinHeight = data.type === CanvasNodeType.Script ? storyboardMinNodeHeight(data.metadata?.storyboardComposerHeight) : null;
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const nodeRef = useRef<HTMLDivElement>(null);
    const shellRef = useRef<HTMLDivElement>(null);
    const resizeRef = useRef({
        isResizing: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
    });

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    // 刚新建的文本节点直接进入正文编辑，不用再双击一次。
    useEffect(() => {
        if (!readOnly && data.type === CanvasNodeType.Text && takeCanvasNodeTextEdit(data.id)) setIsEditingContent(true);
    }, [data.id, data.type, readOnly]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!isEditingTitle) setTitleDraft(data.title);
    }, [data.title, isEditingTitle]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            const minSize = getNodeMinSize(data.type, resizeRef.current.startWidth, resizeRef.current.startHeight);
            const minWidth = minSize.width;
            // 分镜脚本的高度由表格内容动态撑开，覆盖注册表里的静态下限。
            const minHeight = scriptMinHeight || minSize.height;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const ratio = resizeRef.current.ratio;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = width / ratio;
                } else {
                    width = height * ratio;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = height * ratio;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = width / ratio;
                }
            }

            onResize(data.id, width, height, {
                x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                y: fromTop ? startBottom - height : resizeRef.current.startTop,
            });
        },
        [data.id, data.type, onResize, scale, scriptMinHeight],
    );

    // 拖动中回调可能因缩放或父组件更新而重建，监听器始终调用最新版本。
    const resizeMoveRef = useRef(handleResizeMove);
    resizeMoveRef.current = handleResizeMove;
    const resizeSessionRef = useRef<AbortController | null>(null);

    const stopResize = useCallback(() => {
        resizeRef.current.isResizing = false;
        resizeSessionRef.current?.abort();
        resizeSessionRef.current = null;
    }, []);

    // 用 pointer capture 跟踪缩放：拖出窗口、切走焦点或系统取消指针时都能结束，不会卡在缩放状态。
    const handleResizePointerDown = (event: React.PointerEvent<HTMLElement>, corner: ResizeCorner) => {
        event.stopPropagation();
        if (event.button !== 0 || resizeSessionRef.current) return;
        // 阻止 pointerdown 的默认行为，同时抑制随后的兼容 mousedown，避免触发节点拖动。
        event.preventDefault();
        const target: HTMLElement = event.currentTarget;
        const pointerId = event.pointerId;
        const session = new AbortController();
        resizeSessionRef.current = session;
        const finish = () => {
            if (target.isConnected && target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
            stopResize();
        };
        target.setPointerCapture(pointerId);
        target.addEventListener("pointermove", (next) => {
            if (next.pointerId === pointerId) resizeMoveRef.current(next);
        }, { signal: session.signal });
        target.addEventListener("pointerup", (next) => {
            if (next.pointerId !== pointerId) return;
            resizeMoveRef.current(next);
            finish();
        }, { signal: session.signal });
        target.addEventListener("pointercancel", (next) => {
            if (next.pointerId === pointerId) finish();
        }, { signal: session.signal });
        target.addEventListener("lostpointercapture", (next) => {
            if (next.pointerId === pointerId) finish();
        }, { signal: session.signal });
        // 控制柄被卸载时捕获会丢失且不在原元素上派发事件，用窗口级 pointerup 兜底结束。
        window.addEventListener("pointerup", (next) => {
            if (next.pointerId === pointerId) finish();
        }, { signal: session.signal });
        window.addEventListener("blur", finish, { signal: session.signal });
        resizeRef.current = {
            isResizing: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: shouldKeepAspectRatio(data),
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
        };
    };

    useEffect(() => stopResize, [stopResize]);
    // 节点被锁定或切到只读时立即结束进行中的缩放。
    useEffect(() => {
        if (readOnly || data.metadata?.locked) stopResize();
    }, [data.metadata?.locked, readOnly, stopResize]);

    const commitTitle = () => {
        const next = titleDraft.trim();
        setIsEditingTitle(false);
        if (!next) {
            setTitleDraft(data.title);
            return;
        }
        if (next !== data.title) onTitleChange?.(data.id, next);
    };

    const connectionTilt = isConnectionTarget && !reduceMediaEffects && !dragOffset
        ? canvasConnectionTilt(data, connectionApproach) : undefined;
    useCanvasConnectionTilt(nodeRef, shellRef, Boolean(connectionTilt));
    const mediaDimensionLabel = formatMediaDimensionLabel(data, hasImageContent || hasVideoContent);
    // 正在交互的节点始终完整渲染；其余节点按渲染模型给出的档位省掉标题、徽标和控制柄。
    const effectiveRenderLOD: CanvasNodeRenderLOD = renderLOD === "full" || hovered || isSelected || isConnectionTarget || isEditingContent || isEditingTitle || mediaActive || imageCropActive || annotationActive || maskEditActive || videoCropActive ? "full" : renderLOD;
    const showChrome = effectiveRenderLOD === "full";
    const editingMedia = imageCropActive || annotationActive || maskEditActive || videoCropActive;
    const compact = !isEditingContent && !isCanvasCharacterCard(data) && (
        data.type === CanvasNodeType.Markdown || data.type === CanvasNodeType.Text || data.type === CanvasNodeType.Script
    ) && (scale * (data.metadata?.fontSize || 14) < 8 || data.width * scale < 135);

    return (
        <div
            ref={nodeRef}
            data-node-id={data.id}
            data-canvas-node-type={data.type}
            data-canvas-parent-id={data.parentId || undefined}
            data-node-selected={isSelected ? "true" : "false"}
            data-node-state={nodeState}
            data-node-status={data.metadata?.status || "idle"}
            data-media-role={canvasMediaNodeRole(data) || undefined}
            data-result-origin={canvasMediaNodeOrigin(data) || undefined}
            data-task-status={data.metadata?.taskStatus || undefined}
            data-task-id={data.metadata?.taskId || undefined}
            data-task-cancellable={data.metadata?.status === "loading" && (data.metadata?.taskStatus === "queued" || data.metadata?.taskStatus === "running") ? "true" : "false"}
            data-task-stage={data.metadata?.taskStage || undefined}
            data-task-progress={typeof data.metadata?.taskProgress === "number" ? String(data.metadata.taskProgress) : undefined}
            data-subtitle-count={data.metadata?.subtitleEntries?.length ? String(data.metadata.subtitleEntries.length) : undefined}
            data-subtitle-updated-at={data.metadata?.subtitleUpdatedAt || undefined}
            data-subtitle-first-text={data.metadata?.subtitleEntries?.[0]?.text || undefined}
            data-subtitle-position={data.metadata?.subtitleStyle?.position || undefined}
            data-conversion-status={data.metadata?.mediaConversion?.status || undefined}
            data-conversion-operation={data.metadata?.mediaConversion?.operation || undefined}
            data-conversion-result={data.metadata?.mediaConversion?.resultStorageKey || undefined}
            data-video-segment-source={data.metadata?.videoSegmentSourceNodeId || undefined}
            data-video-segment-range={data.metadata?.videoSegmentStartMs !== undefined && data.metadata?.videoSegmentEndMs !== undefined ? `${data.metadata.videoSegmentStartMs}-${data.metadata.videoSegmentEndMs}` : undefined}
            data-video-crop-source={data.metadata?.videoCropSourceNodeId || undefined}
            data-video-crop-rect={data.metadata?.videoCrop ? `${data.metadata.videoCrop.x},${data.metadata.videoCrop.y},${data.metadata.videoCrop.width},${data.metadata.videoCrop.height}` : undefined}
            data-video-retake-source={data.metadata?.videoRetakeSourceNodeId || undefined}
            data-video-retake-count={data.metadata?.videoRetakeCount !== undefined ? String(data.metadata.videoRetakeCount) : undefined}
            data-audio-extract-source={data.metadata?.audioExtractSourceNodeId || undefined}
            data-audio-extract-range={data.metadata?.audioExtractStartMs !== undefined && data.metadata?.audioExtractEndMs !== undefined ? `${data.metadata.audioExtractStartMs}-${data.metadata.audioExtractEndMs}` : undefined}
            data-video-frame-source={data.metadata?.videoFrameSourceNodeId || undefined}
            data-video-frame-time={data.metadata?.videoFrameTimeMs !== undefined ? String(data.metadata.videoFrameTimeMs) : undefined}
            data-video-merge-source-count={data.metadata?.videoMergeSourceNodeIds?.length ? String(data.metadata.videoMergeSourceNodeIds.length) : undefined}
            data-media-operation-error={data.metadata?.mediaOperationError || undefined}
            data-node-hovered={hovered ? "true" : undefined}
            data-node-lod={effectiveRenderLOD}
            data-asset-category={data.metadata?.assetCategory || undefined}
            className={`node-element absolute flex select-none flex-col ${dragOffset ? "cursor-grabbing" : data.type === CanvasNodeType.Drawing ? "cursor-pointer" : "cursor-default"} ${isSelected ? "z-[var(--z-node-toolbar)]" : isFocusRelated || isConnectionTarget ? "z-[var(--z-node-active)]" : "z-[var(--z-node)]"}`}
            style={{
                transform: `translate(${data.position.x + (dragOffset?.x || 0)}px, ${data.position.y + (dragOffset?.y || 0)}px)`,
                width: data.width,
                height: data.height,
                contain: "layout style",
            }}
            onMouseEnter={() => {
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onContextMenu={(event) => { if (!readOnly) onContextMenu(event, data.id); }}
        >
            {showChrome ? (
                <NodeExternalHeader
                    node={data}
                    scale={scale}
                    dimensionLabel={mediaDimensionLabel}
                    active={hovered || isSelected || isFocusRelated}
                    editable={!readOnly && !data.metadata?.locked && Boolean(onTitleChange)}
                    editing={isEditingTitle}
                    draft={titleDraft}
                    theme={theme}
                    onDraftChange={setTitleDraft}
                    onDragStart={readOnly ? undefined : (event) => onMouseDown(event, data.id)}
                    onEdit={() => setIsEditingTitle(true)}
                    onCommit={commitTitle}
                    onCancel={() => { setTitleDraft(data.title); setIsEditingTitle(false); }}
                />
            ) : null}
            <div
                ref={shellRef}
                className="canvas-node-shell relative h-full w-full overflow-visible rounded-[var(--node-radius)]"
                data-node-selected={isSelected ? "true" : "false"}
                data-node-state={nodeState}
                data-connection-tilt={connectionTilt ? "true" : undefined}
                data-state={data.metadata?.status || (isActive ? "active" : isRelated ? "related" : "idle")}
                style={{
                    background: hasImageContent || hasVideoContent ? "transparent" : `var(--canvas-node-surface, ${theme.node.fill})`,
                    // 固定占位 1px，避免选中切换时尺寸跳动。
                    border: isComposerNode ? "0" : `1px solid ${isConnectionTarget
                        ? `var(--canvas-node-active-stroke, ${theme.node.activeStroke})`
                        : isSelected
                          ? "var(--canvas-node-selected-stroke, transparent)"
                          : isFocusRelated
                            ? "var(--canvas-node-related-stroke, var(--canvas-node-selected-stroke, transparent))"
                            : "var(--canvas-node-idle-stroke, transparent)"}`,
                    // 概览和缓冲档位不画阴影：大量节点同时缩小时阴影合成是主要开销之一。
                    boxShadow: isComposerNode || !showChrome ? "none" : isSelected || isFocusRelated ? `var(--canvas-node-selected-shadow, ${theme.node.hoverShadow})` : `var(--canvas-node-shadow, ${theme.node.shadow})`,
                    outline: !showChrome && isActive ? `calc(1px * var(--canvas-live-inverse-scale, 1)) solid var(--canvas-node-active-stroke, ${theme.node.activeStroke})` : undefined,
                    "--connection-tilt-x": `${connectionTilt?.rotateX || 0}deg`,
                    "--connection-tilt-y": `${connectionTilt?.rotateY || 0}deg`,
                    transformOrigin: connectionTilt?.origin,
                } as React.CSSProperties}
                onPointerDown={(event) => {
                    if (readOnly || editingMedia || event.button !== 0 || event.pointerType === "touch" || !nodeBodyTarget(event)) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onMouseDown={(event) => {
                    if (readOnly || editingMedia || !nodeBodyTarget(event)) return;
                    onMouseDown(event, data.id);
                }}
                onDoubleClick={(event) => {
                    if (editingMedia || !nodeBodyTarget(event) || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
                    event.stopPropagation();
                    if (isBatchRoot && !viewOnly) {
                        onToggleBatch?.(data.id);
                        return;
                    }
                    const interaction = getNodeInteraction(data, readOnly);
                    if (openNode && interaction.doubleClick !== "inline") {
                        openNode(data, interaction.doubleClick || interaction.open);
                        return;
                    }
                    if (data.type === CanvasNodeType.Image && hasImageContent) {
                        event.stopPropagation();
                        onViewImage?.(data);
                        return;
                    }
                    if (!viewOnly && data.type === CanvasNodeType.Drawing) {
                        event.stopPropagation();
                        onOpenDrawing?.(data);
                        return;
                    }
                    if (!viewOnly && isCanvasCharacterCard(data)) {
                        event.stopPropagation();
                        onOpenTextEditor?.(data);
                        return;
                    }
                    if (viewOnly || data.type !== CanvasNodeType.Text) return;
                    if (compact || data.metadata?.richText) {
                        onOpenTextEditor?.(data);
                        return;
                    }
                    event.stopPropagation();
                    setIsEditingContent(true);
                }}
            >
                <div
                    inert={viewOnly && data.type !== CanvasNodeType.Markdown && data.type !== CanvasNodeType.Text}
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${annotationActive || maskEditActive || (imageCropActive && hasImageContent) || (videoCropActive && hasVideoContent) || isBatchRoot || data.type === CanvasNodeType.Script || data.type === CanvasNodeType.BatchTable || isComposerNode ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: hasImageContent || hasVideoContent || hasAudioContent ? "transparent" : `var(--canvas-node-surface, ${theme.node.fill})`,
                            "--batch-from-x": `${batchMotion?.x || 0}px`,
                            "--batch-from-y": `${batchMotion?.y || 0}px`,
                            "--batch-from-rotate": `${6 + (batchMotion?.index || 0) * 4}deg`,
                            animation: isBatchChild && (batchClosing || batchOpening) ? (batchClosing ? `canvas-batch-child-out var(--motion-dur-base-calc) var(--motion-ease-in-out) both` : `canvas-batch-child-in var(--motion-dur-slow-calc) var(--motion-ease-out) both`) : undefined,
                            animationDelay: isBatchChild && (batchClosing || batchOpening) ? `${batchClosing ? 0 : 45 + (batchMotion?.index || 0) * 24}ms` : undefined,
                        } as React.CSSProperties
                    }
                >
                    {/* 仅在执行中或异常时显示状态；成功来源由内部元数据保留，不占用卡片视觉层。 */}
                    <CanvasNodeContent
                        node={data}
                        theme={theme}
                        renderLOD={compact ? "preview" : effectiveRenderLOD}
                        selected={isSelected}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchPreviewNodes={batchPreviewNodes}
                        batchState={batchState}
                        batchExpanded={batchExpanded}
                        batchOpening={batchOpening}
                        batchRecovering={batchRecovering}
                        renderNodeContent={renderNodeContent}
                        drawingProjectId={drawingProjectId}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onStopEditing={() => setIsEditingContent(false)}
                        onRetry={onRetry}
                        onReloadResource={onReloadResource}
                        onOpenTaskDetails={onOpenTaskDetails}
                        onCancelTask={onCancelTask}
                        onToggleBatch={() => onToggleBatch?.(data.id)}
                        reduceMediaEffects={reduceMediaEffects}
                        mediaActive={mediaActive}
                        scale={scale}
                        onMediaPlayRequest={onMediaPlayRequest}
                        onEditCharacter={!readOnly && !data.metadata?.locked && isManualCanvasCharacterCard(data) && onOpenTextEditor ? () => onOpenTextEditor(data) : undefined}
                    />
                    {imageCropActive && hasImageContent ? (
                        <CanvasImageCropEditor
                            imageUrl={data.metadata?.content || ""}
                            imageDimensions={{ width: Math.max(1, data.metadata?.naturalWidth || data.width), height: Math.max(1, data.metadata?.naturalHeight || data.height) }}
                            onCancel={() => onCancelImageCrop?.()}
                            onConfirm={(crop) => onConfirmImageCrop?.(data, crop)}
                        />
                    ) : null}
                    {annotationActive && hasImageContent ? (
                        <CanvasImageAnnotationEditor
                            image={{ url: data.metadata?.content || "", storageKey: data.metadata?.storageKey }}
                            scale={scale}
                            onCancel={() => onCancelAnnotation?.()}
                            onConfirm={(dataUrl) => onConfirmAnnotation?.(data, dataUrl)}
                        />
                    ) : null}
                    {maskEditActive && maskEditConfig && hasImageContent ? (
                        <CanvasImageMaskEditor
                            imageDimensions={{ width: Math.max(1, data.metadata?.naturalWidth || data.width), height: Math.max(1, data.metadata?.naturalHeight || data.height) }}
                            scale={scale}
                            config={maskEditConfig}
                            onCancel={() => onCancelMaskEdit?.()}
                            onConfirm={(payload) => onConfirmMaskEdit?.(data, payload)}
                        />
                    ) : null}
                    {videoCropActive && hasVideoContent ? (
                        <CanvasVideoCropEditor
                            videoUrl={data.metadata?.content || ""}
                            videoDimensions={{
                                width: Math.max(1, data.metadata?.naturalWidth || data.width),
                                height: Math.max(1, data.metadata?.naturalHeight || data.height),
                            }}
                            onCancel={() => onCancelVideoCrop?.()}
                            onConfirm={(crop, sourceDimensions) => onConfirmVideoCrop?.(data, crop, sourceDimensions)}
                        />
                    ) : null}
                </div>

                {showChrome && data.type === CanvasNodeType.Drawing && !viewOnly ? (
                    <div
                        className={`canvas-node-inline-edit absolute bottom-[10%] left-1/2 z-[var(--node-z-overlay)] -translate-x-1/2 motion-safe:transition motion-safe:duration-200 ${isSelected ? "pointer-events-auto translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0"}`}
                        aria-hidden={!isSelected}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        <button
                            type="button"
                            className="canvas-node-inline-action inline-flex h-9 items-center gap-2 px-3 text-xs font-medium backdrop-blur-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                            style={{ outlineColor: theme.accent.primary }}
                            tabIndex={isSelected ? 0 : -1}
                            onClick={(event) => { event.stopPropagation(); onOpenDrawing?.(data); }}
                            aria-label="打开绘图"
                        >
                            <Pencil className="size-3.5" />
                            打开绘图
                        </button>
                    </div>
                ) : null}

                {showChrome && data.metadata?.versionLabel ? (
                    <button
                        type="button"
                        // 版本徽标必须能在节点参数面板打开时继续点击；它是版本对比的稳定入口，
                        // 不能被 resize handle 或面板的 textarea 覆盖。
                        className="absolute left-3 top-3 z-[var(--node-z-overlay)] grid size-7 place-items-center rounded-[var(--r-full)] border p-0.5 text-[var(--node-badge-fs)] font-semibold leading-none backdrop-blur-md transition-[transform,background,border-color,box-shadow] hover:-translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 motion-reduce:hover:translate-y-0"
                        style={{
                            background: data.metadata.versionPrimary ? theme.accent.primarySoft : theme.toolbar.panel,
                            borderColor: data.metadata.versionPrimary ? theme.accent.primary : theme.toolbar.border,
                            color: data.metadata.versionPrimary ? theme.accent.primary : theme.node.text,
                            outlineColor: theme.accent.primary,
                        }}
                        title={data.metadata.versionLabel + (data.metadata.versionPrimary ? " · 主版本" : "") + "，点击查看版本对比"}
                        aria-label={data.metadata.versionLabel + (data.metadata.versionPrimary ? "，主版本" : "") + "，查看版本对比"}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => { event.stopPropagation(); onOpenVersions?.(data); }}
                    >
                        {data.metadata.versionLabel}
                    </button>
                ) : null}
                {showChrome && showStatusTrack ? (
                    <div className={`absolute right-3 top-3 z-[var(--node-z-overlay)] flex min-w-0 items-center justify-end gap-1 ${data.metadata?.versionLabel ? "max-w-[calc(100%-104px)]" : "max-w-[calc(100%-24px)]"}`}>
                        {isBatchRoot ? <BatchToggleBadge count={batchCount} expanded={batchExpanded} theme={theme} onToggle={() => onToggleBatch?.(data.id)} /> : null}
                        {isBatchChild && !readOnly ? <BatchPrimaryBadge visible={batchPrimary || hovered || isSelected} selected={batchPrimary} theme={theme} onSelect={() => onSetBatchPrimary?.(data)} /> : null}
                        {data.metadata?.locked ? <NodeLockBadge theme={theme} /> : null}
                    </div>
                ) : null}
                {/* 画布外观里打开“显示图片信息”后，在图片右下角显示原始像素和文件大小。 */}
                {showChrome && showImageInfo && hasImageContent && !(isBatchChild && (hovered || isSelected)) ? (
                    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-[var(--node-z-overlay)] flex justify-end">
                        <CanvasNodeImageInfo node={data} />
                    </div>
                ) : null}
                {/* 批次子图操作条：成功子项提供下载/副本/设为主图，失败子项提供重试/删除 */}
                {isBatchChild && !readOnly && (hasImageContent || data.metadata?.status === "error") && (hovered || isSelected) ? (
                    <div
                        className="absolute inset-x-0 bottom-2 z-[var(--node-z-overlay)] flex justify-center"
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-center gap-0.5 rounded-[var(--r-md)] border px-1 py-1 backdrop-blur-xl" style={{ background: `${theme.toolbar.panel}e6`, borderColor: theme.toolbar.border }}>
                            {hasImageContent ? <BatchChildActionButton theme={theme} label="下载图片" icon={<Download className="size-3.5" />} onClick={() => downloadNode?.(data)} /> : null}
                            {hasImageContent ? <BatchChildActionButton theme={theme} label="创建副本" icon={<Copy className="size-3.5" />} onClick={() => duplicateNode?.(data)} /> : null}
                            {hasImageContent ? (
                                <BatchChildActionButton theme={theme} label={batchPrimary ? "当前主图" : "设为主图"} icon={<Star className={`size-3.5 ${batchPrimary ? "fill-current" : ""}`} style={{ color: theme.accent.primary }} />} onClick={() => onSetBatchPrimary?.(data)} />
                            ) : null}
                            {data.metadata?.status === "error" && data.metadata.resourceReloadAvailable ? <BatchChildActionButton theme={theme} label="继续取回" icon={<Download className="size-3.5" />} onClick={() => onReloadResource?.(data)} /> : null}
                            {data.metadata?.status === "error" && canvasNodeFailureActions(data).canRetry ? <BatchChildActionButton theme={theme} label="重新生成" icon={<RefreshCw className="size-3.5" />} onClick={() => onRetry?.(data)} /> : null}
                            {data.metadata?.status === "error" && canvasNodeDetailsSource(data) && onOpenTaskDetails ? <BatchChildActionButton theme={theme} label="详情" icon={<ScanSearch className="size-3.5" />} onClick={() => onOpenTaskDetails(data)} /> : null}
                            {data.metadata?.status === "error" ? <BatchChildActionButton theme={theme} label="删除" icon={<Trash2 className="size-3.5" />} danger onClick={() => deleteNode?.(data)} /> : null}
                        </div>
                    </div>
                ) : null}
                {/* 批次主图位（折叠根节点封面）常驻下载按钮 */}
                {showChrome && isBatchRoot && hasImageContent && !readOnly ? (
                    <div className="absolute bottom-2 right-2 z-[var(--node-z-overlay)]" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                        <BatchChildActionButton theme={theme} label="下载主图" icon={<Download className="size-3.5" />} onClick={() => downloadNode?.(data)} />
                    </div>
                ) : null}
                {!readOnly && !data.metadata?.locked && (isSelected || hovered) ? <>
                    <ResizeHandle corner="top-left" onPointerDown={handleResizePointerDown} />
                    <ResizeHandle corner="top-right" onPointerDown={handleResizePointerDown} />
                    <ResizeHandle corner="bottom-left" onPointerDown={handleResizePointerDown} />
                    <ResizeHandle corner="bottom-right" onPointerDown={handleResizePointerDown} />
                </> : null}
            </div>

            {(showChrome || forceInputVisible || openConnectionRail === "target") && !readOnly && data.type !== CanvasNodeType.Script && data.type !== CanvasNodeType.BatchTable ? <ConnectionSideRail side="left" scale={scale} theme={theme} visible={hovered || isSelected || forceInputVisible} expanded={openConnectionRail === "target"} onPointerDown={(event, anchorRatio) => onConnectStart(event, data.id, "target", undefined, anchorRatio)} onActivate={(point) => onConnectionRailActivate?.(data.id, "target", point)} /> : null}
            {(showChrome || openConnectionRail === "source") && !readOnly && data.type !== CanvasNodeType.Script && data.type !== CanvasNodeType.Config && showOutputConnection ? <ConnectionSideRail side="right" scale={scale} theme={theme} visible={hovered || isSelected} expanded={openConnectionRail === "source"} onPointerDown={(event, anchorRatio) => onConnectStart(event, data.id, "source", undefined, anchorRatio)} onActivate={(point) => onConnectionRailActivate?.(data.id, "source", point)} /> : null}

        </div>
    );
}, areCanvasNodePropsEqual);

function usesCustomNodeContentRenderer(node: CanvasNodeData) {
    return (
        node.type === CanvasNodeType.Config ||
        node.type === CanvasNodeType.Script ||
        node.type === CanvasNodeType.BatchTable ||
        Boolean(node.metadata?.workflowKind)
    );
}

function areCanvasNodePropsEqual(previous: CanvasNodeProps, next: CanvasNodeProps) {
    return (
        previous.data === next.data &&
        previous.dragOffset?.x === next.dragOffset?.x &&
        previous.dragOffset?.y === next.dragOffset?.y &&
        previous.scale === next.scale &&
        previous.renderLOD === next.renderLOD &&
        previous.isSelected === next.isSelected &&
        previous.mediaActive === next.mediaActive &&
        previous.isRelated === next.isRelated &&
        previous.isFocusRelated === next.isFocusRelated &&
        previous.isConnectionTarget === next.isConnectionTarget &&
        previous.connectionApproach?.x === next.connectionApproach?.x &&
        previous.connectionApproach?.y === next.connectionApproach?.y &&
        previous.forceInputVisible === next.forceInputVisible &&
        previous.openConnectionRail === next.openConnectionRail &&
        previous.showImageInfo === next.showImageInfo &&
        previous.reduceMediaEffects === next.reduceMediaEffects &&
        previous.readOnly === next.readOnly &&
        previous.resourceLabel === next.resourceLabel &&
        previous.mentionReferences === next.mentionReferences &&
        (!usesCustomNodeContentRenderer(next.data) || previous.renderNodeContent === next.renderNodeContent) &&
        previous.drawingProjectId === next.drawingProjectId &&
        previous.batchCount === next.batchCount &&
        previous.batchPreviewNodes === next.batchPreviewNodes &&
        previous.batchState === next.batchState &&
        previous.batchExpanded === next.batchExpanded &&
        previous.batchClosing === next.batchClosing &&
        previous.batchOpening === next.batchOpening &&
        previous.batchRecovering === next.batchRecovering &&
        previous.batchPrimary === next.batchPrimary &&
        previous.batchMotion?.x === next.batchMotion?.x &&
        previous.batchMotion?.y === next.batchMotion?.y &&
        previous.batchMotion?.index === next.batchMotion?.index &&
        previous.onMouseDown === next.onMouseDown &&
        previous.onHoverStart === next.onHoverStart &&
        previous.onHoverEnd === next.onHoverEnd &&
        previous.onConnectStart === next.onConnectStart &&
        previous.onConnectionRailActivate === next.onConnectionRailActivate &&
        previous.onResize === next.onResize &&
        previous.onTitleChange === next.onTitleChange &&
        previous.onContentChange === next.onContentChange &&
        previous.onToggleBatch === next.onToggleBatch &&
        previous.onSetBatchPrimary === next.onSetBatchPrimary &&
        previous.onRetry === next.onRetry &&
        previous.onReloadResource === next.onReloadResource &&
        previous.onOpenTaskDetails === next.onOpenTaskDetails &&
        previous.onCancelTask === next.onCancelTask &&
        previous.onOpenVersions === next.onOpenVersions &&
        previous.onViewImage === next.onViewImage &&
        previous.onReplaceMedia === next.onReplaceMedia &&
        previous.onOpenTextEditor === next.onOpenTextEditor &&
        previous.onOpenDrawing === next.onOpenDrawing &&
        previous.imageCropActive === next.imageCropActive &&
        (!next.imageCropActive || (previous.onCancelImageCrop === next.onCancelImageCrop && previous.onConfirmImageCrop === next.onConfirmImageCrop)) &&
        previous.annotationActive === next.annotationActive &&
        (!next.annotationActive || (previous.onCancelAnnotation === next.onCancelAnnotation && previous.onConfirmAnnotation === next.onConfirmAnnotation)) &&
        previous.maskEditActive === next.maskEditActive &&
        (!next.maskEditActive || (previous.maskEditConfig === next.maskEditConfig && previous.onCancelMaskEdit === next.onCancelMaskEdit && previous.onConfirmMaskEdit === next.onConfirmMaskEdit)) &&
        previous.videoCropActive === next.videoCropActive &&
        (!next.videoCropActive || (previous.onCancelVideoCrop === next.onCancelVideoCrop && previous.onConfirmVideoCrop === next.onConfirmVideoCrop)) &&
        previous.onContextMenu === next.onContextMenu
    );
}

function NodeLockBadge({ theme }: { theme: CanvasTheme }) {
    return <span className="pointer-events-none grid size-7 shrink-0 place-items-center rounded-md border backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.muted }} title="节点已锁定"><Lock className="size-3.5" /></span>;
}

function BatchToggleBadge({ count, expanded, theme, onToggle }: { count: number; expanded: boolean; theme: CanvasTheme; onToggle: () => void }) {
    return (
        <button type="button" className="canvas-node-tool-button inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[var(--fs-tiny)] font-semibold backdrop-blur-md" style={{ background: `${theme.toolbar.panel}d9`, borderColor: `${theme.toolbar.border}cc`, color: theme.node.text }} aria-expanded={expanded} aria-label={expanded ? "收起图片组" : "展开图片组"} onClick={(event) => { event.stopPropagation(); onToggle(); }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <span className="leading-none" style={{ color: theme.accent.primary }}>{count}</span>
            <ChevronRight className={`size-3 opacity-55 transition-transform ${expanded ? "rotate-90" : ""}`} />
        </button>
    );
}

function BatchPrimaryBadge({ visible, selected, theme, onSelect }: { visible: boolean; selected: boolean; theme: CanvasTheme; onSelect: () => void }) {
    return (
        <button type="button" className={`canvas-node-tool-button inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[var(--fs-tiny)] font-medium backdrop-blur-md transition-opacity ${visible ? "opacity-100" : "pointer-events-none opacity-0"}`} style={{ background: theme.toolbar.panel, borderColor: selected ? theme.accent.primary : theme.toolbar.border, color: selected ? theme.accent.primary : theme.node.text }} aria-label={selected ? "当前主图" : "设置为主图"} aria-pressed={selected} onClick={(event) => { event.stopPropagation(); onSelect(); }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <Star className={`size-3 ${selected ? "fill-current" : ""}`} style={{ color: theme.accent.primary }} />
            {selected ? "当前主图" : "主图"}
        </button>
    );
}

function BatchChildActionButton({ theme, label, icon, onClick, danger = false }: { theme: CanvasTheme; label: string; icon: ReactNode; onClick: () => void; danger?: boolean }) {
    return (
        <button
            type="button"
            data-canvas-no-zoom
            className="canvas-node-inline-action grid size-8 place-items-center rounded-[var(--r-sm)] p-0 backdrop-blur-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{ color: danger ? theme.accent.danger : theme.node.text, outlineColor: theme.accent.primary }}
            title={label}
            aria-label={label}
            onClick={(event) => { event.stopPropagation(); onClick(); }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {icon}
        </button>
    );
}

function ResizeHandle({ corner, onPointerDown }: { corner: ResizeCorner; onPointerDown: (event: React.PointerEvent<HTMLElement>, corner: ResizeCorner) => void }) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div data-node-control className={`absolute z-[var(--node-z-handle)] size-7 touch-none ${positionClass}`} onPointerDown={(event) => onPointerDown(event, corner)} onMouseDown={(event) => event.stopPropagation()} />;
}



/** 图片、视频节点标题栏右侧的原始像素尺寸，如 2048*2048；没有可信尺寸时不显示。 */
function formatMediaDimensionLabel(node: CanvasNodeData, hasVisualMediaContent: boolean) {
    const width = node.metadata?.naturalWidth;
    const height = node.metadata?.naturalHeight;
    if (!hasVisualMediaContent || !Number.isFinite(width) || !Number.isFinite(height) || !width || !height || width <= 0 || height <= 0) return null;
    return `${Math.round(width)}*${Math.round(height)}`;
}

function ConnectionSideRail({ side, scale, theme, visible = false, expanded = false, onPointerDown, onActivate }: {
    side: "left" | "right";
    scale: number;
    theme: CanvasTheme;
    visible?: boolean;
    expanded?: boolean;
    onPointerDown: (event: React.PointerEvent, anchorRatio: number) => void;
    onActivate: (point: { x: number; y: number }) => void;
}) {
    const inverseScale = `var(--canvas-live-inverse-scale, ${1 / Math.max(scale, 0.05)})`;
    const railSize = `calc(36px * ${inverseScale})`;
    const handleSize = `calc(20px * ${inverseScale})`;

    return (
        <button
            type="button"
            data-canvas-connection-rail={side}
            className={`group pointer-events-auto absolute top-1/2 z-[var(--node-z-overlay)] flex -translate-y-1/2 items-center justify-center touch-none cursor-crosshair rounded-full outline-none motion-safe:transition-opacity motion-safe:duration-150 hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 ${visible || expanded ? "opacity-100" : "opacity-0"}`}
            style={{ width: railSize, height: railSize, ...(side === "left" ? { right: "100%" } : { left: "100%" }) }}
            onPointerDown={(event) => onPointerDown(event, 0.5)}
            onClick={(event) => {
                event.stopPropagation();
                if (event.detail !== 0) return;
                const bounds = event.currentTarget.getBoundingClientRect();
                onActivate({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 });
            }}
            aria-label={`${side === "left" ? "输入" : "输出"}连接点，单击创建节点或拖动连线`}
            aria-expanded={expanded}
        >
            <span
                className="pointer-events-none block motion-safe:transition-transform motion-safe:duration-150 motion-safe:group-hover:scale-110 motion-safe:group-active:scale-95 group-hover:brightness-125 group-focus-visible:brightness-125"
                style={{ width: handleSize, height: handleSize }}
            >
                <svg
                    aria-hidden="true"
                    className="block"
                    width="100%"
                    height="100%"
                    viewBox="0 0 20 20"
                    fill="none"
                >
                    <circle cx="10" cy="10" r="9.35" fill={theme.spatial.elevated} />
                    <circle cx="10" cy="10" r="9.35" stroke={expanded ? theme.accent.primary : theme.connection.portBorder} strokeWidth="1.2" />
                    <path d="M10 6.5v7M6.5 10h7" stroke={expanded ? theme.accent.primary : theme.node.activeStroke} strokeWidth="1.5" strokeLinecap="round" />
                </svg>
            </span>
        </button>
    );
}
