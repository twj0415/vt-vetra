import { motion, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { useCanvasOverlayLayer } from "@/components/canvas/canvas-overlay-layer";
import { canvasThemes } from "@/lib/canvas-theme";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview, subscribeCanvasViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import { getNodeIcon } from "@/lib/canvas/node-registry";
import { observeCanvasOcclusion } from "@/lib/canvas/canvas-occlusion";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { CanvasNodeType, type CanvasNodeData, type ConnectionHandle, type Position, type ViewportTransform } from "@/types/canvas";

export type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
    quick?: boolean;
    batchSourceNodeIds?: string[];
};

export function CanvasSelectionToolbar({ anchorRef, containerRef, count, children }: { anchorRef: RefObject<HTMLDivElement | null>; containerRef: RefObject<HTMLDivElement | null>; count: number; children: ReactNode }) {
    const theme = canvasThemes[useActiveTheme()];
    const reducedMotion = useReducedMotion();
    const toolbarRef = useRef<HTMLDivElement>(null);
    const [anchor, setAnchor] = useState<{ left: number; top: number; placement: "above" | "below" } | null>(null);

    const anchored = Boolean(anchor);
    // 外层画布和选区可能同时挂载，等待两者的 DOM ref 就绪。
    useEffect(() => {
        const element = anchorRef.current;
        const container = containerRef.current;
        if (!element || !container) {
            setAnchor(null);
            return;
        }

        let insets = { left: 0, right: 0 };
        const update = () => {
            const bounds = element.getBoundingClientRect();
            const containerBounds = container.getBoundingClientRect();
            const start = Math.max(12, insets.left);
            const end = containerBounds.width - Math.max(12, insets.right);
            const available = Math.max(0, end - start);
            if (toolbarRef.current) toolbarRef.current.style.maxWidth = `${available}px`;
            const toolbarHeight = toolbarRef.current?.offsetHeight || 40;
            const halfWidth = Math.min(toolbarRef.current?.offsetWidth || 320, available) / 2;
            const center = bounds.left - containerBounds.left + bounds.width / 2;
            const left = clamp(center, start + halfWidth, end - halfWidth);
            const boundsTop = bounds.top - containerBounds.top;
            const boundsBottom = bounds.bottom - containerBounds.top;
            const placement = boundsTop - toolbarHeight - 20 >= 56 ? "above" : "below";
            const top = placement === "above" ? boundsTop - 20 : Math.min(boundsBottom + 8, containerBounds.height - toolbarHeight - 12);
            if (toolbarRef.current) {
                toolbarRef.current.style.left = `${left}px`;
                toolbarRef.current.style.top = `${top}px`;
                toolbarRef.current.classList.toggle("-translate-y-full", placement === "above");
                return;
            }
            setAnchor((current) => current?.left === left && current.top === top && current.placement === placement ? current : { left, top, placement });
        };

        const stopWatching = observeCanvasOcclusion(container, next => { insets = next; update(); });
        const resizeObserver = new ResizeObserver(update);
        resizeObserver.observe(element);
        if (toolbarRef.current) resizeObserver.observe(toolbarRef.current);
        const viewportLayer = element.parentElement;
        const mutationObserver = new MutationObserver(update);
        mutationObserver.observe(element, { attributes: true, attributeFilter: ["style"] });
        if (viewportLayer) mutationObserver.observe(viewportLayer, { attributes: true, attributeFilter: ["style"] });
        const unsubscribeViewport = subscribeCanvasViewportPreview(container, update);
        window.addEventListener("resize", update);
        return () => {
            resizeObserver.disconnect();
            stopWatching();
            mutationObserver.disconnect();
            unsubscribeViewport();
            window.removeEventListener("resize", update);
        };
    }, [anchorRef, containerRef, count, anchored]);

    if (!anchor) return null;
    return (
        <div
            ref={toolbarRef}
            data-canvas-no-zoom
            className={`absolute z-[var(--z-panel-floating)] w-max max-w-[calc(100%_-_24px)] -translate-x-1/2 ${anchor.placement === "above" ? "-translate-y-full" : ""}`}
            style={{ left: anchor.left, top: anchor.top, color: theme.node.text, transformOrigin: anchor.placement === "above" ? "bottom center" : "top center" }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <motion.div initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: anchor.placement === "above" ? 8 : -8 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={aceternityMotion.spring.panel} className="flex items-center gap-2">
                {count > 1 && <span className="shrink-0 rounded-full border px-2.5 py-1.5 text-[var(--fs-caption)] tabular-nums" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}>已选 {count}</span>}
                <div className="min-w-0 max-w-[calc(100vw-90px)]">{children}</div>
            </motion.div>
        </div>
    );
}

export const CANVAS_MAIN_DOCK_CLEARANCE = 80;
const PANEL_TOP_CLEARANCE = 64;

export function CanvasNodePanelOverlay({ node, viewport, containerRef, panelWidth, panelMinWidth = 660, panelMaxWidth = 920, panelWidthScale = 1.5, panelHeight = 190, dragOffset, isDragging = false, allowOverflow = false, keepBelowNode = false, avoidBottomDock = false, className, children }: { node: CanvasNodeData; viewport: ViewportTransform; containerRef: RefObject<HTMLDivElement | null>; panelWidth?: number; panelMinWidth?: number; panelMaxWidth?: number; panelWidthScale?: number; panelHeight?: number; dragOffset?: Position | null; isDragging?: boolean; allowOverflow?: boolean; keepBelowNode?: boolean; avoidBottomDock?: boolean; className?: string; children: ReactNode }) {
    const panelRef = useRef<HTMLDivElement>(null);
    const { bringToFront, zIndex } = useCanvasOverlayLayer(`node-panel:${node.id}`, "var(--z-modal-overlay)");
    const initialWidth = resolveNodePanelWidth(node, viewport, panelWidth, panelMinWidth, panelMaxWidth, panelWidthScale);
    const initialPosition = getNodePanelPosition(node, viewport, { width: containerRef.current?.clientWidth || 0, height: containerRef.current?.clientHeight || 0 }, initialWidth, panelHeight, dragOffset, keepBelowNode, avoidBottomDock);

    useLayoutEffect(() => {
        bringToFront();
    }, [bringToFront]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const panel = panelRef.current;
        if (!container || !panel) return;
        let liveViewport = viewport;
        let liveDragOffset = dragOffset;
        let insets = { left: 0, right: 0 };
        const editor = container.closest<HTMLElement>("[data-canvas-editor]");
        const viewportSize = { width: container.clientWidth, height: container.clientHeight, bottomReserve: CANVAS_MAIN_DOCK_CLEARANCE };
        let measuredHeight = panelHeight;
        const update = (nextViewport: ViewportTransform) => {
            liveViewport = nextViewport;
            const start = Math.max(16, insets.left);
            const end = viewportSize.width - Math.max(16, insets.right);
            const nextWidth = Math.min(Math.max(1, end - start), resolveNodePanelWidth(node, nextViewport, panelWidth, panelMinWidth, panelMaxWidth, panelWidthScale));
            panel.style.width = `${nextWidth}px`;
            const nodeElement = container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.id)}"]`);
            const position = nodeElement
                ? getAttachedNodePanelPosition(nodeElement, container, viewportSize, nextWidth, measuredHeight, keepBelowNode, avoidBottomDock)
                : getNodePanelPosition(node, nextViewport, viewportSize, nextWidth, measuredHeight, liveDragOffset, keepBelowNode, avoidBottomDock);
            panel.style.transform = `translate3d(${clamp(position.left, start, end - nextWidth)}px, ${position.top}px, 0)`;
        };
        // 引用、参数和提示词都可以改变面板高度，平移时复用最近一次实测值。
        const panelResize = new ResizeObserver(() => {
            measuredHeight = panel.offsetHeight || panelHeight;
            update(liveViewport);
        });
        panelResize.observe(panel);
        const measureAvailableArea = () => {
            viewportSize.width = container.clientWidth;
            viewportSize.height = container.clientHeight;
            // 工具条分行时视图控制会上移，不能只按一行的高度留白。
            if (avoidBottomDock && editor) {
                const bottom = container.getBoundingClientRect().bottom;
                viewportSize.bottomReserve = CANVAS_MAIN_DOCK_CLEARANCE;
                for (const bar of editor.querySelectorAll(".canvas-view-controls, .canvas-command-bar")) {
                    const rect = bar.getBoundingClientRect();
                    if (rect.height) viewportSize.bottomReserve = Math.max(viewportSize.bottomReserve, bottom - rect.top + 12);
                }
            }
            const reserve = avoidBottomDock ? PANEL_TOP_CLEARANCE + viewportSize.bottomReserve : 32;
            panel.style.setProperty("--node-panel-max-height", `${Math.max(1, viewportSize.height - reserve)}px`);
            measuredHeight = panel.offsetHeight || panelHeight;
            update(liveViewport);
        };
        const dockPosition = new MutationObserver(measureAvailableArea);
        if (avoidBottomDock && editor) dockPosition.observe(editor, { attributes: true, attributeFilter: ["style"] });
        const stopWatching = observeCanvasOcclusion(container, next => {
            insets = next;
            measureAvailableArea();
        });
        const unsubscribeViewport = subscribeCanvasGraphicsViewportPreview(container, update);
        const unsubscribeDrag = subscribeCanvasNodeDragPreview(container, (preview) => {
            liveDragOffset = preview?.nodeIds.has(node.id) ? { x: preview.x, y: preview.y } : null;
            update(liveViewport);
        });
        return () => {
            panelResize.disconnect();
            dockPosition.disconnect();
            stopWatching();
            unsubscribeViewport();
            unsubscribeDrag();
        };
    }, [avoidBottomDock, containerRef, dragOffset?.x, dragOffset?.y, isDragging, keepBelowNode, node.height, node.id, node.position.x, node.position.y, node.width, panelHeight, panelMaxWidth, panelMinWidth, panelWidth, panelWidthScale, viewport]);

    return (
        <div
            ref={panelRef}
            data-canvas-no-zoom
            data-canvas-node-panel
            className={`thin-scrollbar absolute max-w-[calc(100%_-_24px)] ${allowOverflow ? "overflow-visible" : "overflow-y-auto"}${className ? ` ${className}` : ""}`}
            style={{ left: 0, top: 0, transform: `translate3d(${initialPosition.left}px, ${initialPosition.top}px, 0)`, width: initialWidth, maxHeight: allowOverflow ? "none" : "var(--node-panel-max-height, calc(100% - 84px))", zIndex }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDownCapture={bringToFront}
            onFocusCapture={bringToFront}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {children}
        </div>
    );
}

function resolveNodePanelWidth(node: CanvasNodeData, viewport: ViewportTransform, requestedWidth?: number, minWidth = 660, maxWidth = 920, widthScale = 1.5) {
    if (requestedWidth) return requestedWidth;
    return clamp(Math.round(node.width * viewport.k * widthScale), minWidth, maxWidth);
}

export type ConnectedNodeType = CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.BatchTable | CanvasNodeType.Video | CanvasNodeType.Audio | CanvasNodeType.Drawing | CanvasNodeType.Config | CanvasNodeType.MediaConversion;

export function CanvasConnectionCreateMenu({ pending, viewport, viewportSize, containerRef, getDisabledReason, onCreate, onClose }: {
    pending: PendingConnectionCreate;
    viewport: ViewportTransform;
    viewportSize: { width: number; height: number };
    containerRef: RefObject<HTMLDivElement | null>;
    getDisabledReason: (type: ConnectedNodeType, provider?: "runninghub") => string;
    onCreate: (type: ConnectedNodeType, provider?: "runninghub") => void;
    onClose: () => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const reducedMotion = useReducedMotion();
    const menuRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const { bringToFront, zIndex } = useCanvasOverlayLayer("connection-create-menu", "var(--z-modal-overlay)");
    const menuWidth = Math.min(216, viewportSize.width - 24);
    const menuHeight = 214;
    const gap = 12;
    const anchorSide = pending.quick ? pending.connection.handleType : undefined;
    const initialPosition = getConnectionMenuPosition(pending.position, viewport, viewportSize, menuWidth, menuHeight, gap, anchorSide);
    const title = pending.batchSourceNodeIds?.length
        ? "引用所选节点生成"
        : pending.connection.handleType === "target" ? "添加上游引用" : "从此节点继续";
    const commands = useMemo<CanvasCreateCommand[]>(() => {
        type CreatableNodeType = Parameters<typeof onCreate>[0];
        const create = (type: CreatableNodeType) => () => { onCreate(type); onClose(); };
        const command = (id: string, label: string, type: CreatableNodeType, icon: ReactNode, section: CanvasCreateCommand["section"] = "node", disabledReason?: string, action?: () => void): CanvasCreateCommand => ({ id, label, icon, section, disabledReason, onClick: action || create(type) });
        return [
            command("text", "文本", CanvasNodeType.Text, getNodeIcon(CanvasNodeType.Text), "node", getDisabledReason(CanvasNodeType.Text)),
            command("image", "图片", CanvasNodeType.Image, getNodeIcon(CanvasNodeType.Image), "node", getDisabledReason(CanvasNodeType.Image)),
            command("video", "视频", CanvasNodeType.Video, getNodeIcon(CanvasNodeType.Video), "node", getDisabledReason(CanvasNodeType.Video)),
            command("audio", "音频", CanvasNodeType.Audio, getNodeIcon(CanvasNodeType.Audio), "node", getDisabledReason(CanvasNodeType.Audio)),
        ];
    }, [getDisabledReason, onClose, onCreate]);

    useLayoutEffect(() => {
        bringToFront();
    }, [bringToFront]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const menu = menuRef.current;
        if (!container || !menu) return;
        const update = (nextViewport: ViewportTransform) => {
            const containerBounds = container.getBoundingClientRect();
            const safeWidth = containerBounds.width;
            const position = getConnectionMenuPosition(pending.position, nextViewport, { width: safeWidth, height: containerBounds.height }, menu.offsetWidth || menuWidth, menu.offsetHeight || menuHeight, gap, anchorSide);
            menu.style.left = `${position.left}px`;
            menu.style.top = `${position.top}px`;
            menu.style.transformOrigin = position.origin;
        };
        update(viewport);
        return subscribeCanvasViewportPreview(container, update);
    }, [anchorSide, containerRef, menuWidth, pending.position, viewport, viewportSize.height]);

    useLayoutEffect(() => {
        const active = document.activeElement;
        const menu = menuRef.current;
        if (menu?.contains(active)) return;
        const trigger = pending.quick && active instanceof HTMLButtonElement && active.matches("[data-canvas-connection-rail]") ? active : null;
        triggerRef.current = trigger;
        if (trigger && menu) {
            const firstAction = menu.querySelector<HTMLButtonElement>("button:not(:disabled)");
            (firstAction ?? menu).focus({ preventScroll: true });
        }
    }, [pending]);

    return (
        <motion.div
            ref={menuRef}
            tabIndex={-1}
            initial={reducedMotion ? false : { opacity: 0, scale: 0.96, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
            className="thin-scrollbar absolute overflow-x-hidden overflow-y-auto rounded-[var(--r-2xl)] border p-2"
            data-canvas-no-zoom
            data-canvas-wheel-scroll
            data-connection-create-menu
            role="group"
            aria-label={title}
            onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                triggerRef.current?.focus({ preventScroll: true });
                onClose();
            }}
            style={{ width: menuWidth, maxHeight: Math.max(120, viewportSize.height - 84), left: initialPosition.left, top: initialPosition.top, transformOrigin: initialPosition.origin, zIndex, background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDownCapture={bringToFront}
            onFocusCapture={bringToFront}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <CanvasCreateMenu commands={commands} layout="list" title={title} showSearch={false} showSectionTitles={false} showResources={false} />
        </motion.div>
    );
}

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}

function getConnectionMenuPosition(position: Position, viewport: ViewportTransform, viewportSize: { width: number; height: number }, menuWidth: number, menuHeight: number, gap: number, anchorSide?: ConnectionHandle["handleType"]) {
    const screenX = viewport.x + position.x * viewport.k;
    const screenY = viewport.y + position.y * viewport.k;
    const maxLeft = Math.max(gap, viewportSize.width - menuWidth - gap);
    const leftOfAnchor = screenX - menuWidth - gap;
    const rightOfAnchor = screenX + gap;
    const openLeft = anchorSide === "target"
        ? leftOfAnchor >= gap || rightOfAnchor > maxLeft
        : anchorSide === "source" && rightOfAnchor > maxLeft && leftOfAnchor >= gap;
    return {
        left: clamp(anchorSide ? (openLeft ? leftOfAnchor : rightOfAnchor) : screenX, gap, maxLeft),
        top: clamp(screenY - (anchorSide ? 18 : 0), 72, Math.max(72, viewportSize.height - menuHeight - gap)),
        origin: openLeft ? "top right" : "top left",
    };
}

type PanelViewport = { width: number; height: number; bottomReserve?: number };

function constrainNodePanelPosition(left: number, top: number, viewportSize: PanelViewport, panelWidth: number, panelHeight: number, preferredTop: number, keepBelowNode = false, avoidBottomDock = false) {
    const gap = 16;
    const minTop = avoidBottomDock ? PANEL_TOP_CLEARANCE : gap;
    const bottomReserve = avoidBottomDock ? viewportSize.bottomReserve ?? CANVAS_MAIN_DOCK_CLEARANCE : 16;
    const maxLeft = Math.max(gap, viewportSize.width - panelWidth - gap);
    const maxTop = Math.max(minTop, viewportSize.height - panelHeight - bottomReserve);
    const above = preferredTop - panelHeight - gap;
    const flip = !keepBelowNode && top > maxTop && above >= minTop;
    return {
        left: clamp(left, gap, maxLeft),
        top: clamp(flip ? above : top, minTop, maxTop),
        placement: flip ? "above" as const : "below" as const,
    };
}

function getAttachedNodePanelPosition(nodeElement: HTMLElement, container: HTMLElement, viewportSize: PanelViewport, panelWidth: number, panelHeight: number, keepBelowNode = false, avoidBottomDock = false) {
    const gap = 16;
    const nodeRect = nodeElement.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const left = nodeRect.left - containerRect.left + nodeRect.width / 2 - panelWidth / 2;
    const preferredTop = nodeRect.top - containerRect.top;
    const top = nodeRect.bottom - containerRect.top + gap;
    return constrainNodePanelPosition(left, top, viewportSize, panelWidth, panelHeight, preferredTop, keepBelowNode, avoidBottomDock);
}

export function getNodePanelPosition(node: CanvasNodeData, viewport: ViewportTransform, viewportSize: PanelViewport, panelWidth: number, panelHeight: number, dragOffset?: Position | null, keepBelowNode = false, avoidBottomDock = false) {
    const gap = 16;
    const offsetX = dragOffset?.x || 0;
    const offsetY = dragOffset?.y || 0;
    const nodeCenterX = viewport.x + (node.position.x + offsetX + node.width / 2) * viewport.k;
    const nodeTop = viewport.y + (node.position.y + offsetY) * viewport.k;
    const nodeBottom = viewport.y + (node.position.y + offsetY + node.height) * viewport.k;
    return constrainNodePanelPosition(nodeCenterX - panelWidth / 2, nodeBottom + gap, viewportSize, panelWidth, panelHeight, nodeTop, keepBelowNode, avoidBottomDock);
}
