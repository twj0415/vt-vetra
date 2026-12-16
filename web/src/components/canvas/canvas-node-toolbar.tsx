import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { App, Button, Dropdown, Input, Modal, Tag, Tooltip } from "antd";
import type { MenuProps } from "antd";
import { ChevronDown, ChevronRight, Clapperboard, Expand, MoreHorizontal, Plus, SlidersHorizontal } from "lucide-react";

import { canvasDockCommandStyle } from "@/lib/canvas/canvas-aceternity-style";
import { ASSET_CATEGORY_OPTIONS } from "@/lib/asset-category";
import { canvasThemes } from "@/lib/canvas-theme";
import { resolveNodeToolbarPlacement, resolveToolbarTools, type NodeToolbarGroup, type ToolContext, type ToolbarHandlers } from "@/lib/canvas/tool-registry";
import { subscribeCanvasGraphicsViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import { avoidCanvasNodePanels, canvasToolbarLayoutLevel } from "@/lib/canvas/canvas-overlay-layout";
import { observeCanvasOcclusion } from "@/lib/canvas/canvas-occlusion";
import { canvasNodeAssetCategory } from "@/lib/canvas/canvas-node-asset";
import { canOpenCanvasNodePromptPanel } from "@/lib/canvas/canvas-node-semantics";
import { getNodeInteraction, type NodeOpenAction } from "@/lib/canvas/node-registry";
import type { ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import type { ImagePresetToolId } from "@/lib/canvas/image-preset-tools";
import { formatBytes, getDataUrlByteSize } from "@/lib/image-utils";
import { GenerationFailureNotice } from "@/components/generation/generation-failure-notice";
import { explainGenerationError } from "@/lib/generation-error";
import { useCopyText } from "@/hooks/use-copy-text";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata, type CanvasWorkspaceMode, type ViewportTransform } from "@/types/canvas";
import { buildImageToolbarTools } from "./canvas-image-toolbar-tools";
import type { ImageRotationDirection } from "@/lib/canvas/canvas-image-rotation";
import { CanvasGridSplitPicker } from "./canvas-grid-split-picker";
import { CanvasImageCreativePresetPicker } from "./canvas-image-creative-preset-picker";

type CanvasNodeToolbarProps = {
    node: CanvasNodeData | null;
    readOnly?: boolean;
    onOpenNode: (node: CanvasNodeData, action: NodeOpenAction) => void;
    promptPanelNodeId?: string;
    onImagePreset?: (node: CanvasNodeData, presetId: ImagePresetToolId) => void;
    viewport: ViewportTransform;
    containerRef: RefObject<HTMLDivElement | null>;
    onKeep: (nodeId: string) => void;
    onLeave: () => void;
    onInfo: (node: CanvasNodeData) => void;
    onDecreaseFont: (node: CanvasNodeData) => void;
    onIncreaseFont: (node: CanvasNodeData) => void;
    onToggleDialog: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onGenerateImage: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    isProjectLinked?: boolean;
    onSaveAsset?: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onRegionEdit?: (node: CanvasNodeData) => void;
    onTextEdit?: (node: CanvasNodeData) => void;
    onRemoveBackground?: (node: CanvasNodeData) => void;
    onDecomposeLayers: (node: CanvasNodeData) => void;
    onEmotion: (node: CanvasNodeData) => void;
    onPortraitTexture: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onSplit: (node: CanvasNodeData, params: ImageSplitParams) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onLighting: (node: CanvasNodeData) => void;
    onPanorama: (node: CanvasNodeData) => void;
    onRotateImage?: (node: CanvasNodeData, direction: ImageRotationDirection) => void;
    rotatingImage?: boolean;
    onExtractVideoFrames: (node: CanvasNodeData, preset?: "current" | "first" | "last") => void;
    onExtractAudioFromVideo: (node: CanvasNodeData) => void;
    onTrimVideoSegments: (node: CanvasNodeData) => void;
    onSubtitles: (node: CanvasNodeData) => void;
    onTimeline: (node: CanvasNodeData) => void;
    extractingVideoFrames: boolean;
    extractingAudio: boolean;
    trimmingVideo: boolean;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRetry: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onToggleLocked: (node: CanvasNodeData) => void;
    /** 打开媒体版本历史；不传时不显示版本入口。 */
    onOpenVersions?: (node: CanvasNodeData) => void;
    onOpenStoryboardReferences?: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
    workspaceMode?: CanvasWorkspaceMode;
};

type CanvasAssetCategory = NonNullable<NonNullable<CanvasNodeData["metadata"]>["assetCategory"]>;

const assetCategoryOptions: Array<{ value: CanvasAssetCategory; label: string }> = ASSET_CATEGORY_OPTIONS;

type ToolbarTool = {
    section?: string;
    description?: string;
    id: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    group: NodeToolbarGroup;
    order: number;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
};

export function CanvasNodeToolbar({
    node,
    readOnly = false,
    onOpenNode,
    promptPanelNodeId,
    onImagePreset,
    viewport,
    containerRef,
    onKeep,
    onLeave,
    onInfo,
    onDecreaseFont,
    onIncreaseFont,
    onToggleDialog,
    onAnnotate,
    onGenerateImage,
    onUpload,
    onDownload,
    isProjectLinked = false,
    onSaveAsset,
    onMaskEdit,
    onRegionEdit,
    onTextEdit,
    onRemoveBackground,
    onDecomposeLayers,
    onEmotion,
    onPortraitTexture,
    onCrop,
    onSplit,
    onUpscale,
    onSuperResolve,
    onAngle,
    onLighting,
    onPanorama,
    onRotateImage,
    rotatingImage = false,
    onExtractVideoFrames,
    onExtractAudioFromVideo,
    onTrimVideoSegments,
    onSubtitles,
    onTimeline,
    extractingVideoFrames,
    extractingAudio,
    trimmingVideo,
    onReversePrompt,
    onRetry,
    onToggleFreeResize,
    onToggleLocked,
    onOpenVersions,
    onOpenStoryboardReferences,
    onDelete,
    workspaceMode = "professional",
}: CanvasNodeToolbarProps) {
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);
    const [layoutLevel, setLayoutLevel] = useState(0);
    const measuredWidths = useRef<number[]>([]);
    const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
    const toolbarRef = useRef<HTMLDivElement>(null);
    const { message } = App.useApp();
    const copyText = useCopyText();
    const themeName = useActiveTheme();
    const theme = canvasThemes[themeName];
    const simpleMode = workspaceMode === "simple";

    useEffect(() => {
        setOpenMenuId(null);
    }, [node?.id]);

    const nodeId = node?.id;
    const layoutKey = [nodeId, node?.type, simpleMode, readOnly, Boolean(node?.metadata?.content)].join("/");
    useLayoutEffect(() => {
        measuredWidths.current = [];
        setLayoutLevel(0);
    }, [layoutKey]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const element = nodeId ? container?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`) : null;
        if (!container || !element) {
            setAnchor(null);
            return;
        }
        const root = container.closest("main") || container.parentElement || container;
        const panelSelector = "[data-canvas-node-panel]";
        let insets = { left: 0, right: 0 };
        const chromeSelector = ".canvas-topbar, .canvas-floating-dock";
        let panels: HTMLElement[] = [];
        let chrome: HTMLElement[] = [];
        let frame = 0;
        const update = () => {
            frame = 0;
            const rect = container.getBoundingClientRect();
            const nodeRect = element.getBoundingClientRect();
            const toolbar = toolbarRef.current;
            const dock = toolbar?.firstElementChild as HTMLElement | null;
            const localRect = (target: Element) => {
                const box = target.getBoundingClientRect();
                return { left: box.left - rect.left, right: box.right - rect.left, top: box.top - rect.top, bottom: box.bottom - rect.top };
            };
            const visibleChrome = chrome.map(localRect).filter((box) => box.right > 0 && box.left < rect.width && box.top < rect.height && box.bottom > 0);
            const topBarBottom = Math.max(0, ...visibleChrome.filter((box) => box.top < 100 && box.bottom < rect.height / 2).map((box) => box.bottom));
            const dockTop = Math.min(rect.height, ...visibleChrome.filter((box) => box.top > rect.height / 2).map((box) => box.top));
            const bounds = { left: Math.max(12, insets.left), top: topBarBottom + 8, right: rect.width - Math.max(12, insets.right), bottom: dockTop - 8 };
            if (toolbar) toolbar.style.maxWidth = `${Math.max(1, bounds.right - bounds.left)}px`;
            const width = toolbar?.offsetWidth || 0;
            const height = toolbar?.offsetHeight || 40;
            const halfWidth = width / 2;
            const panelRects = panels.map(localRect).filter((box) => box.right > box.left && box.bottom > box.top);
            const above = nodeRect.top - rect.top - 30;
            const below = nodeRect.bottom - rect.top + height + 12;
            const preferredLeft = nodeRect.left - rect.left + nodeRect.width / 2;
            const anchor = {
                left: Math.min(Math.max(preferredLeft, bounds.left + halfWidth), Math.max(bounds.left + halfWidth, bounds.right - halfWidth)),
                top: Math.max(bounds.top + height, Math.min(above < bounds.top + height && below <= bounds.bottom ? below : above, bounds.bottom)),
            };
            const next = avoidCanvasNodePanels(anchor, { width, height }, bounds, panelRects);
            if (toolbar && dock) {
                toolbar.style.transform = `translate3d(${next.left}px, ${next.top}px, 0)`;
                const style = getComputedStyle(dock);
                const children = Array.from(dock.children);
                const naturalWidth = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
                    + (parseFloat(style.columnGap) || 0) * Math.max(0, children.length - 1)
                    + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
                    + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
                measuredWidths.current[layoutLevel] = naturalWidth;
                setLayoutLevel(canvasToolbarLayoutLevel(bounds.right - bounds.left, measuredWidths.current, layoutLevel));
                return;
            }
            setAnchor(next);
        };
        const scheduleUpdate = () => {
            if (!frame) frame = requestAnimationFrame(update);
        };
        const resizeObserver = new ResizeObserver(scheduleUpdate);
        const positionObserver = new MutationObserver(scheduleUpdate);
        const observe = () => {
            resizeObserver.disconnect();
            positionObserver.disconnect();
            panels = Array.from(root.querySelectorAll<HTMLElement>(panelSelector));
            chrome = Array.from(root.querySelectorAll<HTMLElement>(chromeSelector));
            for (const target of [container, element, toolbarRef.current, ...panels, ...chrome]) {
                if (target) resizeObserver.observe(target);
            }
            for (const panel of panels) positionObserver.observe(panel, { attributes: true, attributeFilter: ["style", "class"] });
            scheduleUpdate();
        };
        const watched = `${panelSelector}, ${chromeSelector}`;
        const observer = new MutationObserver((records) => {
            if (records.some(({ addedNodes, removedNodes }) => [...addedNodes, ...removedNodes].some((child) => child instanceof Element && (child.matches(watched) || child.querySelector(watched))))) observe();
        });
        observer.observe(root, { subtree: true, childList: true });
        const stopWatching = observeCanvasOcclusion(container, next => { insets = next; scheduleUpdate(); });
        observe();
        const unsubscribeViewport = subscribeCanvasGraphicsViewportPreview(container, scheduleUpdate);
        window.addEventListener("resize", scheduleUpdate);
        return () => {
            cancelAnimationFrame(frame);
            resizeObserver.disconnect();
            positionObserver.disconnect();
            observer.disconnect();
            stopWatching();
            unsubscribeViewport();
            window.removeEventListener("resize", scheduleUpdate);
        };
    }, [anchor === null, containerRef, layoutLevel, layoutKey, nodeId, node?.height, node?.width, node?.position.x, node?.position.y, viewport.k, viewport.x, viewport.y]);

    if (!node || !anchor) return null;

    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const hasImage = isImage && Boolean(node.metadata?.content);
    const interaction = getNodeInteraction(node, readOnly);
    const copyImagePrompt = (target: CanvasNodeData) => {
        const prompt = target.metadata?.prompt?.trim();
        if (!prompt) {
            message.warning("暂无可复制的提示词");
            return;
        }
        copyText(prompt, "提示词已复制");
    };
    const imageTools = buildImageToolbarTools(node, {
        onUpload,
        onToggleFreeResize,
        onAnnotate,
        onMaskEdit,
        onRegionEdit,
        onTextEdit,
        onRemoveBackground,
        onDecomposeLayers,
        onEmotion,
        onPortraitTexture,
        onCrop,
        onUpscale,
        onSuperResolve,
        onAngle,
        onLighting,
        onPanorama,
        onCopyPrompt: copyImagePrompt,
        onReversePrompt,
        onRotateImage,
    }, { rotatingImage });

    // 构建 ToolContext——供注册表解析工具
    const nodeHoverHandlers = {
        onNodeInfo: onInfo,
        onNodeDelete: onDelete,
        onNodeRetry: onRetry,
        onNodeDecreaseFont: onDecreaseFont,
        onNodeIncreaseFont: onIncreaseFont,
        onNodeToggleDialog: onToggleDialog,
        onNodeAnnotate: onAnnotate,
        onNodeGenerateImage: onGenerateImage,
        onNodeUpload: onUpload,
        onNodeDownload: onDownload,
        onNodeSaveAsset: onSaveAsset,
        onNodeMaskEdit: onMaskEdit,
        onNodeEmotion: onEmotion,
        onNodePortraitTexture: onPortraitTexture,
        onNodeCrop: onCrop,
        onNodeSplit: (target) => onSplit(target, { rows: 2, columns: 2 }),
        onNodeUpscale: onUpscale,
        onNodeSuperResolve: onSuperResolve,
        onNodeAngle: onAngle,
        onNodeExtractVideoFrames: onExtractVideoFrames,
        onNodeExtractAudioFromVideo: onExtractAudioFromVideo,
        onNodeTrimVideoSegments: onTrimVideoSegments,
        onNodeCropVideo: onCrop,
        onNodeReversePrompt: onReversePrompt,
        onNodeToggleFreeResize: onToggleFreeResize,
        onNodeSubtitles: onSubtitles,
        onNodeTimeline: onTimeline,
        onNodeToggleLocked: onToggleLocked,
        onNodeVersions: onOpenVersions,
        onNodeCopyPrompt: copyImagePrompt,
    } as Partial<ToolbarHandlers> as ToolbarHandlers;

    const nodeHoverCtx: ToolContext = {
        selectedCount: 0,
        selectedNodeTypes: new Set(),
        selectedVideoCount: 0,
        canvasTool: "move",
        workspaceMode: workspaceMode || "professional",
        isProjectLinked,
        canUndo: false,
        canRedo: false,
        node,
        nodeMetadata: node.metadata,
        extractingVideoFrames,
        extractingAudio,
        trimmingVideo,
        mergingVideos: false,
        addPanelOpen: false,
        appearancePanelOpen: false,
        settingsPanelOpen: false,
        handlers: nodeHoverHandlers,
    };

    // 注册表统一提供动作合同、适用性和节点 Dock 层级。
    const registryTools = resolveToolbarTools("node-hover", nodeHoverCtx, null)
        .filter((tool) => tool.id !== "delete" && (tool.id !== "edit" || node.id !== promptPanelNodeId));
    const registryToolbarTools: ToolbarTool[] = registryTools.map((tool) => {
        const placement = resolveNodeToolbarPlacement(tool, nodeHoverCtx);
        return {
            id: tool.id,
            label: tool.displayLabel ? (typeof tool.displayLabel === "function" ? tool.displayLabel(nodeHoverCtx) : tool.displayLabel) : typeof tool.label === "function" ? tool.label(nodeHoverCtx) : tool.label,
            icon: typeof tool.icon === "function" ? tool.icon(nodeHoverCtx) : tool.icon,
            group: placement.group,
            order: placement.order,
            section: tool.nodeToolbar?.section,
            description: tool.nodeToolbar?.description,
            active: tool.active?.(nodeHoverCtx),
            danger: tool.danger,
            disabled: tool.disabled?.(nodeHoverCtx),
            onClick: () => tool.run(nodeHoverCtx),
        };
    });
    if (onOpenStoryboardReferences && (hasImage || node.metadata?.workflowKind === "character")) {
        registryToolbarTools.push({
            id: "storyboard-references",
            label: "查看引用镜头",
            icon: <Clapperboard className="size-3.5" />,
            group: "more",
            order: 70,
            onClick: () => onOpenStoryboardReferences(node),
        });
    }
    const showImageTools = hasImage && !simpleMode;
    const allTools: ToolbarTool[] = (showImageTools ? [...registryToolbarTools, ...imageTools] : registryToolbarTools).sort(compareToolbarTools);
    const compact = layoutLevel > 0;
    const narrow = layoutLevel > 1;
    const primary = allTools.filter((tool) => tool.group === "primary");
    const workspace = allTools.filter((tool) => tool.group === "workspace");
    const isMore = (tool: ToolbarTool) => tool.group === "more" || tool.group === "utility" || ["replace", "copyPrompt", "reversePrompt", "node-lock"].includes(tool.id);
    const imageActionIds = ["maskEdit", "crop", "edit"];
    const imageDirect = imageActionIds.flatMap((id) => allTools.filter((tool) => tool.id === id));
    const imageEditing = allTools.filter((tool) => !imageDirect.includes(tool) && tool.group !== "workspace" && !isMore(tool));
    const imageMore = allTools.filter((tool) => !imageDirect.includes(tool) && !imageEditing.includes(tool));
    const videoKeyframeTool = allTools.find((tool) => tool.id === "extractFrames");
    const videoKeyframeTools: ToolbarTool[] = videoKeyframeTool
        ? (["current", "first", "last"] as const).map((preset, index) => ({
            ...videoKeyframeTool,
            id: `keyframe-${preset}`,
            label: ["截取当前帧", "截取首帧", "截取尾帧"][index],
            section: "关键帧",
            onClick: () => onExtractVideoFrames(node, preset),
        }))
        : [];
    const videoExtraction = [...videoKeyframeTools, ...allTools.filter((tool) => tool.id === "extractAudio")];
    const videoDirect = ["trimRegenerate", "edit"].flatMap((id) => allTools.filter((tool) => tool.id === id));
    const showVideoTools = isVideo && Boolean(node.metadata?.content);
    const direct = compact ? primary.slice(0, 1) : [...primary, ...workspace];
    const groupedTools = allTools.filter((tool) => !direct.includes(tool) && tool.group === "process");
    const more = allTools.filter((tool) => !direct.includes(tool) && !groupedTools.includes(tool));
    const videoMore = allTools.filter((tool) => !videoDirect.includes(tool) && !videoExtraction.includes(tool) && tool !== videoKeyframeTool);
    const moreMenu = showImageTools ? { id: "image-more", label: "更多图片操作", tools: imageMore }
        : showVideoTools ? { id: "video-more", label: "更多视频操作", tools: videoMore }
        : { id: "node-more", label: "更多节点操作", tools: more };
    const handleMenuOpenChange = (menuId: string, open: boolean) => {
        setOpenMenuId((current) => (open ? menuId : current === menuId ? null : current));
        if (open) onKeep(node.id);
        else if (!toolbarRef.current?.contains(document.activeElement)) onLeave();
    };

    return (
        <div
            ref={toolbarRef}
            className="canvas-node-toolbar absolute z-[var(--z-node-toolbar)] -translate-x-1/2 -translate-y-full"
            style={{ left: 0, top: 0, transform: `translate3d(${anchor.left}px, ${anchor.top}px, 0)`, width: "max-content", maxWidth: "calc(100% - 24px)" }}
            onMouseEnter={() => onKeep(node.id)}
            onMouseLeave={() => {
                if (!openMenuId) onLeave();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            data-canvas-no-zoom
            onKeyDown={(event) => event.stopPropagation()}
            onFocus={() => onKeep(node.id)}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget) && !openMenuId) onLeave();
            }}
        >
            <div role="toolbar" aria-label="节点快捷工具" className={narrow ? "flex-wrap" : undefined} style={canvasDockCommandStyle(theme)}>
                {readOnly ? null : showImageTools ? <>
                    {imageDirect.map((tool) => <NodeDockToolButton key={tool.id} tool={tool} iconOnly={compact} />)}
                    {imageEditing.length ? <NodeDockMenuButton menuId="image-tools" label="工具" icon={<SlidersHorizontal className="size-3.5" />} tools={imageEditing} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} iconOnly={compact} split={{ node, onSplit }} grouped /> : null}
                    {onImagePreset && node.id !== promptPanelNodeId && !canOpenCanvasNodePromptPanel(node) ? (
                        <CanvasImageCreativePresetPicker
                            hasSource
                            toolbar={{ iconOnly: compact, open: openMenuId === "image-presets", onOpenChange: (open) => handleMenuOpenChange("image-presets", open) }}
                            onSelect={(presetId) => onImagePreset(node, presetId)}
                        />
                    ) : null}
                </> : showVideoTools ? <>
                    {videoDirect.map((tool) => <NodeDockToolButton key={tool.id} tool={tool} iconOnly={compact} />)}
                    {videoExtraction.length ? <NodeDockMenuButton menuId="video-extract" label="提取素材" icon={<Clapperboard className="size-3.5" />} tools={videoExtraction} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} iconOnly={narrow} grouped /> : null}
                </> : <>
                    {direct.map((tool) => <NodeDockToolButton key={tool.id} tool={tool} iconOnly={narrow} />)}
                    {groupedTools.length ? <NodeDockMenuButton menuId="node-tools" label={isAudio ? "音频处理" : "工具"} icon={<SlidersHorizontal className="size-3.5" />} tools={groupedTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} iconOnly={compact} grouped /> : null}
                </>}
                <div className="ml-auto inline-flex shrink-0 items-center gap-[var(--space-1)]">
                    <Tooltip title={interaction.label}>
                        <button type="button" data-canvas-node-open className="aceternity-dock-command is-icon" aria-label={interaction.label}
                            onClick={() => onOpenNode(node, interaction.open)}>
                            <Expand className="size-4" />
                        </button>
                    </Tooltip>
                    {!readOnly && moreMenu.tools.length > 0 && <NodeDockMenuButton menuId={moreMenu.id} label={moreMenu.label} icon={<MoreHorizontal className="size-4" />} tools={moreMenu.tools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} iconOnly />}
                </div>
            </div>
        </div>
    );
}

function NodeDockToolButton({ tool, iconOnly = false, showTooltip = true }: { tool: ToolbarTool; iconOnly?: boolean; showTooltip?: boolean }) {
    const button = (
        <button
            type="button"
            className={`aceternity-dock-command ${iconOnly ? "is-icon" : "is-labeled"} ${tool.active ? "is-active" : ""} ${tool.danger ? "is-danger" : ""}`}
            aria-label={tool.label}
            aria-pressed={tool.active}
            disabled={tool.disabled}
            onClick={tool.onClick}
        >
            <span className="grid size-4 shrink-0 place-items-center">{tool.icon}</span>
            {!iconOnly && <span>{tool.label}</span>}
        </button>
    );
    return showTooltip ? <Tooltip title={tool.description ? `${tool.label}：${tool.description}` : tool.label}>{button}</Tooltip> : button;
}

function compareToolbarTools(left: ToolbarTool, right: ToolbarTool) {
    return Number(Boolean(left.danger)) - Number(Boolean(right.danger)) || left.order - right.order;
}

function groupToolbarMenuTools(tools: ToolbarTool[]) {
    const sections = new Map<string, ToolbarTool[]>();
    for (const tool of tools) {
        const section = tool.section || "其他工具";
        sections.set(section, [...(sections.get(section) || []), tool]);
    }
    return [...sections];
}

function NodeDockMenuButton({
    menuId,
    label,
    icon,
    tools,
    openMenuId,
    onOpenChange,
    placement = "bottom",
    iconOnly = false,
    split,
    grouped = false,
}: {
    menuId: string;
    label: string;
    icon?: ReactNode;
    tools: ToolbarTool[];
    openMenuId: string | null;
    onOpenChange: (menuId: string, open: boolean) => void;
    placement?: "top" | "topRight" | "bottom" | "bottomLeft" | "bottomRight";
    iconOnly?: boolean;
    split?: { node: CanvasNodeData; onSplit: (node: CanvasNodeData, params: ImageSplitParams) => void };
    /** 按工具的 section 显示分组标题；菜单项悬停可看到说明或不可用原因。 */
    grouped?: boolean;
}) {
    const open = openMenuId === menuId;
    const triggerRef = useRef<HTMLButtonElement>(null);
    const popupRef = useRef<HTMLDivElement>(null);
    const [splitPanelOpen, setSplitPanelOpen] = useState(false);
    useEffect(() => {
        if (!open) {
            setSplitPanelOpen(false);
            return;
        }
        const frame = requestAnimationFrame(() => triggerRef.current?.focus());
        return () => cancelAnimationFrame(frame);
    }, [open]);
    const splitEntry = split ? tools.find((tool) => tool.id === "split") : undefined;
    const splitOpen = Boolean(splitPanelOpen && splitEntry);
    const returnToTools = () => {
        setSplitPanelOpen(false);
        requestAnimationFrame(() => popupRef.current?.querySelector<HTMLElement>(".canvas-grid-split-menu-item")?.focus());
    };
    const renderItem = (tool: ToolbarTool): NonNullable<MenuProps["items"]>[number] => {
        const isSplit = Boolean(splitEntry && split && tool.id === "split");
        return {
            key: tool.id,
            className: isSplit ? "canvas-grid-split-menu-item" : undefined,
            label: (
                <div
                    className={isSplit ? "canvas-grid-split-menu-label" : undefined}
                    title={grouped && tool.description ? `${tool.label}：${tool.description}` : undefined}
                >
                    <div>
                        {tool.label}
                    </div>
                    {isSplit ? <ChevronRight className="canvas-grid-split-chevron" strokeWidth={2} /> : null}
                </div>
            ),
            disabled: tool.disabled,
            danger: tool.danger,
            icon: isSplit ? undefined : tool.icon,
            onClick: (info) => {
                if (isSplit) {
                    info.domEvent.preventDefault();
                    info.domEvent.stopPropagation();
                    setSplitPanelOpen(true);
                    return;
                }
                onOpenChange(menuId, false);
                tool.onClick();
            },
        };
    };
    const regularTools = tools.filter((tool) => !tool.danger);
    const destructiveTools = tools.filter((tool) => tool.danger);
    const sections = grouped ? groupToolbarMenuTools(regularTools) : [];
    const items: MenuProps["items"] = [
        ...(sections.length > 1
            ? sections.map(([section, entries]) => ({ type: "group" as const, key: `section:${section}`, label: section, children: entries.map(renderItem) }))
            : regularTools.map(renderItem)),
        ...(regularTools.length && destructiveTools.length ? [{ type: "divider" as const, key: "destructive-divider" }] : []),
        ...destructiveTools.map(renderItem),
    ];
    return (
        <Dropdown
            open={open}
            trigger={["click"]}
            placement={placement}
            align={splitOpen ? { overflow: { shiftX: true, shiftY: true } } : undefined}
            onOpenChange={(nextOpen, { source }) => {
                if (source === "menu") return;
                onOpenChange(menuId, nextOpen);
                if (!nextOpen) setSplitPanelOpen(false);
            }}
            menu={{ items }}
            autoFocus
            popupRender={(menu) => (
                <div
                    ref={popupRef}
                    className={splitOpen ? undefined : `canvas-node-toolbar-menu${menuId === "image-tools" ? " canvas-node-toolbar-menu--image" : ""}`}
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onKeyDownCapture={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            if (splitOpen) {
                                returnToTools();
                                return;
                            }
                            triggerRef.current?.focus();
                            onOpenChange(menuId, false);
                        }
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    {splitOpen && split ? (
                        <CanvasGridSplitPicker
                            onBack={returnToTools}
                            onPick={(params) => {
                                setSplitPanelOpen(false);
                                onOpenChange(menuId, false);
                                split.onSplit(split.node, params);
                            }}
                        />
                    ) : menu}
                </div>
            )}
        >
            <button
                ref={triggerRef}
                type="button"
                className={`aceternity-dock-command ${iconOnly ? "is-icon" : "is-labeled"} ${open ? "is-active" : ""}`}
                aria-label={label}
                aria-expanded={open}
                aria-haspopup="menu"
                title={label}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown" && open) {
                        event.preventDefault();
                        popupRef.current?.querySelector<HTMLElement>("[role='menuitem']:not([aria-disabled='true']), .canvas-grid-split-back")?.focus();
                    }
                    if (event.key === "Escape" && open) {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenChange(menuId, false);
                    }
                }}
            >
                {icon ? <span className="grid size-4 shrink-0 place-items-center">{icon}</span> : null}
                {!iconOnly ? (
                    <>
                        <span>{label}</span>
                        <ChevronDown className="size-3 shrink-0 opacity-55" />
                    </>
                ) : null}
            </button>
        </Dropdown>
    );
}

export function CanvasNodeInfoModal({
    node,
    open,
    onClose,
    onMetadataChange,
    readOnly = false,
    onUnauthorized,
}: {
    node: CanvasNodeData | null;
    open: boolean;
    onClose: () => void;
    onMetadataChange?: (nodeId: string, metadata: Partial<CanvasNodeMetadata>) => void;
    readOnly?: boolean;
    onUnauthorized?: () => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const [assetTags, setAssetTags] = useState<string[]>([]);
    const [assetTagInput, setAssetTagInput] = useState("");
    const [assetCategory, setAssetCategory] = useState<CanvasAssetCategory>("other");
    const imageBytes = node?.type === CanvasNodeType.Image && node.metadata?.content ? getDataUrlByteSize(node.metadata.content) : 0;
    const batchCount = node?.type === CanvasNodeType.Image ? node.metadata?.batchChildIds?.length || 0 : 0;
    const nodeTypeLabel =
        node?.type === CanvasNodeType.Text
            ? "文本"
            : node?.type === CanvasNodeType.Script
              ? "分镜脚本"
              : node?.type === CanvasNodeType.Skill
                ? "技能"
                : node?.type === CanvasNodeType.Image
                  ? "图片"
                  : node?.type === CanvasNodeType.Video
                    ? "视频"
                    : node?.type === CanvasNodeType.Audio
                      ? "音频"
                      : node?.type === CanvasNodeType.Drawing
                        ? "绘图"
                        : node?.type === CanvasNodeType.Frame
                          ? "背板"
                          : "生成配置";
    useEffect(() => {
        setAssetTags(node?.metadata?.assetTags || []);
        setAssetTagInput("");
        setAssetCategory(node ? canvasNodeAssetCategory(node) : "other");
    }, [node?.id, node?.metadata?.assetCategory, node?.metadata?.assetTags]);

    const saveAssetCategory = (category: CanvasAssetCategory) => {
        if (!node || node.type !== CanvasNodeType.Image) return;
        setAssetCategory(category);
        onMetadataChange?.(node.id, { assetCategory: category });
    };

    const saveAssetTags = (nextTags: string[]) => {
        if (!node || node.type !== CanvasNodeType.Image) return;
        const tags = Array.from(new Set(nextTags.map((item) => item.trim()).filter(Boolean)));
        setAssetTags(tags);
        onMetadataChange?.(node.id, { assetTags: tags });
    };

    const addAssetTag = () => {
        const tags = assetTagInput
            .split(/\n|,|，/)
            .map((item) => item.trim())
            .filter(Boolean);
        if (!tags.length) return;
        saveAssetTags([...assetTags, ...tags]);
        setAssetTagInput("");
    };

    const removeAssetTag = (tag: string) => {
        saveAssetTags(assetTags.filter((item) => item !== tag));
    };

    const title = (
        <div className="canvas-node-inspector-title">
            <div className="min-w-0">
                <div className="text-[var(--fs-heading-lg)] font-semibold">节点信息</div>
                {node ? <div className="canvas-node-inspector-id">{node.id}</div> : null}
            </div>
        </div>
    );

    return (
        <Modal className="workspace-modal canvas-node-info-modal" title={title} open={open && Boolean(node)} centered footer={null} onCancel={onClose} width="min(920px, calc(100vw - 32px))" styles={{ body: { paddingTop: 4 } }}>
            {node ? (
                <div className="canvas-node-inspector" style={{ color: theme.node.text }}>
                    <div className="thin-scrollbar canvas-node-inspector-scroll">
                        <section className="canvas-node-inspector-section">
                            <div className="canvas-node-inspector-section-heading">
                                <span>基础信息</span>
                                <em>{node.metadata?.status || "idle"}</em>
                            </div>
                            <div className="canvas-node-inspector-facts">
                                <InfoRow label="类型" value={nodeTypeLabel} />
                                <InfoRow label="尺寸" value={`${Math.round(node.width)} x ${Math.round(node.height)}`} />
                                <InfoRow label="位置" value={`${Math.round(node.position.x)}, ${Math.round(node.position.y)}`} />
                                {batchCount > 1 ? <InfoRow label="图片组" value={`${batchCount} 张`} /> : null}
                                {imageBytes ? <InfoRow label="图片大小" value={formatBytes(imageBytes)} /> : null}
                            </div>
                        </section>

                        {node.type === CanvasNodeType.Image ? (
                            <section className="canvas-node-inspector-section">
                                <div className="canvas-node-inspector-section-heading">
                                    <span>作品资产分类</span>
                                </div>
                                <div className="canvas-node-inspector-options">
                                    {assetCategoryOptions.map((option) => {
                                        const active = assetCategory === option.value;
                                        return (
                                            <button key={option.value} type="button" disabled={readOnly} aria-pressed={active} onClick={() => saveAssetCategory(option.value)} className={active ? "is-active" : ""}>
                                                {option.label}
                                            </button>
                                        );
                                    })}
                                </div>
                                <p className="canvas-node-inspector-help">生成后会按此分类进入作品资产；角色、场景和画风工作流会自动预填。</p>
                            </section>
                        ) : null}

                        {node.metadata?.prompt ? (
                            <section className="canvas-node-inspector-section">
                                <div className="canvas-node-inspector-section-heading">
                                    <span>提示词</span>
                                </div>
                                <div className="canvas-node-inspector-copy canvas-node-inspector-prompt">{node.metadata.prompt}</div>
                            </section>
                        ) : null}

                        {nodeGenerationRows(node).length ? (
                            <section className="canvas-node-inspector-section">
                                <div className="canvas-node-inspector-section-heading">
                                    <span>生成信息</span>
                                </div>
                                <div className="canvas-node-inspector-facts">
                                    {nodeGenerationRows(node).map((item) => (
                                        <InfoRow key={item.label} label={item.label} value={item.value} />
                                    ))}
                                </div>
                            </section>
                        ) : null}

                        {node.type === CanvasNodeType.Skill && node.metadata?.skillSnapshot ? (
                            <section className="canvas-node-inspector-section">
                                <div className="canvas-node-inspector-section-heading">
                                    <span>技能模板</span>
                                </div>
                                <div className="canvas-node-inspector-copy">{node.metadata.skillSnapshot.template}</div>
                                {node.metadata.skillSnapshot.outputContract ? (
                                    <>
                                        <div className="canvas-node-inspector-subheading">输出约束</div>
                                        <div className="canvas-node-inspector-copy">{node.metadata.skillSnapshot.outputContract}</div>
                                    </>
                                ) : null}
                            </section>
                        ) : null}

                        {node.type === CanvasNodeType.Image ? (
                            <section className="canvas-node-inspector-section">
                                <div className="canvas-node-inspector-section-heading">
                                    <div>
                                        <span>资产标签</span>
                                        <p>一条标签描述一个角色、环境、道具或镜头用途。</p>
                                    </div>
                                    <em>{assetTags.length} 条</em>
                                </div>
                                {readOnly ? (
                                    <div className="canvas-node-inspector-notice">分享画布为只读，标签无法编辑。</div>
                                ) : (
                                    <div className="canvas-node-inspector-tag-editor">
                                        <Input value={assetTagInput} placeholder="例如：角色: 张三" onChange={(event) => setAssetTagInput(event.target.value)} onPressEnter={addAssetTag} />
                                        <Button type="primary" icon={<Plus className="size-4" />} disabled={!assetTagInput.trim()} onClick={addAssetTag}>
                                            加入
                                        </Button>
                                    </div>
                                )}
                                <div className="canvas-node-inspector-tags">
                                    {assetTags.length ? (
                                        assetTags.map((tag) => (
                                            <Tag key={tag} closable={!readOnly} onClose={() => (readOnly ? onUnauthorized?.() : removeAssetTag(tag))} className="!m-0 !rounded-lg !px-2 !py-1 !text-sm">
                                                {tag}
                                            </Tag>
                                        ))
                                    ) : (
                                        <span className="canvas-node-inspector-empty-label">{readOnly ? "暂无标签" : "还没有标签，输入后点击“加入”或按 Enter。"}</span>
                                    )}
                                </div>
                            </section>
                        ) : null}

                        {node.metadata?.errorDetails ? (
                            <section className="canvas-node-inspector-error">
                                <GenerationFailureNotice
                                    explanation={explainGenerationError(
                                        { code: node.metadata.generationErrorCode || node.metadata.taskErrorCode, message: node.metadata.errorDetails },
                                        { taskId: node.metadata.taskId, model: node.metadata.model, createdAt: node.metadata.taskCreatedAt, stage: node.metadata.taskStage },
                                    )}
                                    context={{ taskId: node.metadata.taskId, model: node.metadata.model, createdAt: node.metadata.taskCreatedAt, stage: node.metadata.taskStage, providerRequestId: node.metadata.taskProviderRequestId, failureDiagnostics: node.metadata.taskFailureDiagnostics, errorSummary: node.metadata.generationErrorSummary, completedAt: node.metadata.taskCompletedAt, updatedAt: node.metadata.taskUpdatedAt }}
                                />
                            </section>
                        ) : null}
                    </div>
                </div>
            ) : null}
        </Modal>
    );
}

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="canvas-node-inspector-fact">
            <div>{label}</div>
            <strong>{value}</strong>
        </div>
    );
}

function nodeGenerationRows(node: CanvasNodeData) {
    const metadata = node.metadata;
    if (!metadata) return [] as Array<{ label: string; value: string }>;
    const rows: Array<{ label: string; value: string }> = [];
    const add = (label: string, value: unknown) => {
        if (value === undefined || value === null || value === "") return;
        rows.push({ label, value: String(value) });
    };
    const addTime = (label: string, value?: string) => {
        if (!value) return;
        const timestamp = Date.parse(value);
        add(label, Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : value);
    };
    const addDuration = (value?: number) => {
        if (typeof value !== "number" || !Number.isFinite(value)) return;
        const totalSeconds = Math.max(0, Math.round(value / 1000));
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        add("耗时", minutes ? `${minutes}分 ${seconds}秒` : `${seconds}秒`);
    };

    add("模型", metadata.model);
    add("生成尺寸", metadata.size);
    add("分辨率", metadata.vquality || metadata.quality);
    add("秒数", metadata.seconds ? `${metadata.seconds} 秒` : undefined);
    add("生成声音", metadata.generateAudio === undefined ? undefined : metadata.generateAudio === "true" ? "开启" : "关闭");
    add("水印", metadata.watermark === undefined ? undefined : metadata.watermark === "true" ? "开启" : "关闭");
    if (metadata.references?.length) {
        const referenceNames = metadata.references
            .slice(0, 3)
            .map((reference) => reference.split("/").pop() || reference)
            .join("、");
        add("引用素材", `${metadata.references.length} 个${referenceNames ? `（${referenceNames}${metadata.references.length > 3 ? "…" : ""}）` : ""}`);
    }
    addTime("创建时间", metadata.taskCreatedAt);
    addTime("开始时间", metadata.taskStartedAt);
    addTime("完成时间", metadata.taskCompletedAt);
    addDuration(metadata.taskDurationMs);
    return rows;
}
