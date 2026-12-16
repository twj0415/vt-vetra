import { useCallback, useEffect, useRef, type Dispatch, type MouseEvent, type SetStateAction } from "react";

import { isNodeHiddenByCollapsedFrame } from "@/lib/canvas/canvas-frame";
import { isHiddenBatchChild } from "@/lib/canvas/canvas-project-domain";
import { applyCanvasLiveViewport } from "@/lib/canvas/canvas-live-viewport";
import { canOpenCanvasNodePromptPanel, isCanvasMediaResultNode } from "@/lib/canvas/canvas-node-semantics";
import { measureCanvasOcclusion } from "@/lib/canvas/canvas-occlusion";
import { getCanvasNodesBounds, viewportAtScale, viewportForBounds, type CanvasViewportSize } from "@/lib/canvas/canvas-viewport";
import { shouldRefreshCanvasVirtualization } from "@/lib/canvas/canvas-viewport-render-sync";
import { CanvasNodeType, type CanvasNodeData, type ContextMenuState, type Position, type ViewportTransform } from "@/types/canvas";
import { useCanvasViewportTransition } from "./use-canvas-viewport-transition";
import { canvasSafeArea, canvasViewBounds, viewportForNewNodes } from "./canvas-viewport-safe-area";

type UseCanvasViewportControllerOptions = {
    containerRef: { current: HTMLDivElement | null };
    size: CanvasViewportSize;
    viewportRef: { current: ViewportTransform };
    nodesRef: { current: CanvasNodeData[] };
    selectedNodeIdsRef: { current: Set<string> };
    setViewport: Dispatch<SetStateAction<ViewportTransform>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setToolbarNodeId: Dispatch<SetStateAction<string | null>>;
};

export function useCanvasViewportController({
    containerRef,
    size,
    viewportRef,
    nodesRef,
    selectedNodeIdsRef,
    setViewport,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setContextMenu,
    setDialogNodeId,
    setToolbarNodeId,
}: UseCanvasViewportControllerOptions) {
    const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const renderedViewportRef = useRef(viewportRef.current);
    const lastVirtualizationRefreshAtRef = useRef(0);

    const previewViewport = useCallback((next: ViewportTransform) => {
        viewportRef.current = next;
        if (containerRef.current) containerRef.current.dataset.canvasViewportInteracting = "true";
        applyCanvasLiveViewport(containerRef.current, next);
    }, [containerRef, viewportRef]);

    const commitViewport = useCallback((next: ViewportTransform) => {
        if (commitTimerRef.current) {
            clearTimeout(commitTimerRef.current);
            commitTimerRef.current = null;
        }
        viewportRef.current = next;
        renderedViewportRef.current = next;
        lastVirtualizationRefreshAtRef.current = performance.now();
        delete containerRef.current?.dataset.canvasViewportInteracting;
        setViewport((current) => current.x === next.x && current.y === next.y && current.k === next.k ? current : next);
    }, [containerRef, setViewport, viewportRef]);

    useEffect(() => () => {
        if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
        delete containerRef.current?.dataset.canvasViewportInteracting;
    }, [containerRef]);

    const { cancelViewportTransition, transitionViewportTo } = useCanvasViewportTransition(viewportRef, previewViewport, commitViewport);
    const screenToCanvas = useCallback((clientX: number, clientY: number): Position => {
        const rect = containerRef.current?.getBoundingClientRect();
        const viewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);
        return { x: (localX - viewport.x) / viewport.k, y: (localY - viewport.y) / viewport.k };
    }, [containerRef, viewportRef]);

    /** 画布里没被浮动面板挡住的那一段（容器内坐标）。 */
    const visibleFrame = useCallback(() => {
        const occlusion = measureCanvasOcclusion(containerRef.current);
        return { left: occlusion.left, width: Math.max(1, size.width - occlusion.left - occlusion.right) };
    }, [containerRef, size.width]);

    const safeArea = useCallback(() => canvasSafeArea({
        canvasWidth: containerRef.current?.clientWidth || size.width,
        canvasHeight: containerRef.current?.clientHeight || size.height,
        occlusion: measureCanvasOcclusion(containerRef.current),
    }), [containerRef, size]);

    const getCanvasView = useCallback(() => canvasViewBounds(safeArea(), viewportRef.current), [safeArea, viewportRef]);
    const interaction = useRef(0);
    useEffect(() => {
        const record = (event: Event) => {
            if (event.target instanceof Node && containerRef.current?.contains(event.target)) interaction.current++;
        };
        document.addEventListener("pointerdown", record, true);
        document.addEventListener("keydown", record, true);
        document.addEventListener("wheel", record, true);
        return () => {
            document.removeEventListener("pointerdown", record, true);
            document.removeEventListener("keydown", record, true);
            document.removeEventListener("wheel", record, true);
        };
    }, [containerRef]);

    const captureView = useCallback(() => {
        const version = interaction.current;
        const { x, y, k } = viewportRef.current;
        const container = containerRef.current;
        return {
            bounds: getCanvasView(),
            stillCurrent: () => Boolean(container && container === containerRef.current && interaction.current === version
                && !container.dataset.canvasViewportInteracting && !document.hidden
                && !container.querySelector("input:focus, textarea:focus, [contenteditable=true]:focus")
                && !document.querySelector('[role="dialog"][aria-modal="true"]:not([aria-hidden="true"])')
                && viewportRef.current.x === x && viewportRef.current.y === y && viewportRef.current.k === k),
        };
    }, [containerRef, getCanvasView, viewportRef]);
    const getCanvasCenter = useCallback(() => {
        const view = getCanvasView();
        return { x: (view.left + view.right) / 2, y: (view.top + view.bottom) / 2 };
    }, [getCanvasView]);

    const revealNewNodes = useCallback((targets: CanvasNodeData[]) => {
        const previous = viewportRef.current;
        const next = viewportForNewNodes(targets, safeArea(), previous);
        if (!next) return;
        transitionViewportTo(next);
        return () => transitionViewportTo(previous);
    }, [safeArea, transitionViewportTo, viewportRef]);

    const focusNodesInView = useCallback((targetNodes: CanvasNodeData[], maxScale = 1) => {
        const bounds = getCanvasNodesBounds(targetNodes);
        if (!bounds) return false;
        const frame = visibleFrame();
        const next = viewportForBounds(bounds, { width: frame.width, height: size.height }, { padding: 88, maxScale });
        transitionViewportTo({ ...next, x: next.x + frame.left });
        setContextMenu(null);
        return true;
    }, [setContextMenu, size.height, transitionViewportTo, visibleFrame]);

    const beforeFocus = useRef<{ nodeId: string; viewport: ViewportTransform } | null>(null);
    const focusNodeContent = useCallback((node: CanvasNodeData) => {
        const previous = beforeFocus.current?.nodeId === node.id ? beforeFocus.current.viewport : viewportRef.current;
        if (focusNodesInView([node], 2)) beforeFocus.current = { nodeId: node.id, viewport: previous };
    }, [focusNodesInView, viewportRef]);
    const restoreNodeFocus = useCallback(() => {
        const previous = beforeFocus.current;
        beforeFocus.current = null;
        if (!previous || !selectedNodeIdsRef.current.has(previous.nodeId)) return false;
        transitionViewportTo(previous.viewport);
        return true;
    }, [selectedNodeIdsRef, transitionViewportTo]);

    const fitCanvasContent = useCallback(() => {
        const nodes = nodesRef.current;
        return focusNodesInView(nodes.filter((node) => !isHiddenBatchChild(node, nodes) && !isNodeHiddenByCollapsedFrame(node, nodes)));
    }, [focusNodesInView, nodesRef]);

    const fitCanvasSelection = useCallback(() => {
        const nodes = nodesRef.current;
        return focusNodesInView(nodes.filter((node) => selectedNodeIdsRef.current.has(node.id) && !isHiddenBatchChild(node, nodes) && !isNodeHiddenByCollapsedFrame(node, nodes)), 1.25);
    }, [focusNodesInView, nodesRef, selectedNodeIdsRef]);

    const fitArrangement = useCallback((targets: CanvasNodeData[]) => {
        const bounds = getCanvasNodesBounds(targets);
        if (!bounds) return;
        const frame = visibleFrame();
        const { x, y, k } = viewportRef.current;
        // 打组、创建副本等操作只在越界时调整视角。
        const padding = 48;
        const toolbarSpace = 90;
        const dockSpace = 46;
        if (bounds.left * k + x >= frame.left + padding && bounds.right * k + x <= frame.left + frame.width - padding
            && bounds.top * k + y >= toolbarSpace + padding && bounds.bottom * k + y <= size.height - dockSpace - padding) return;
        const available = { width: frame.width, height: Math.max(1, size.height - toolbarSpace - dockSpace) };
        const next = viewportForBounds(bounds, available, { padding, maxScale: k });
        transitionViewportTo({ ...next, x: next.x + frame.left, y: next.y + toolbarSpace });
    }, [size.height, transitionViewportTo, viewportRef, visibleFrame]);

    const handleCanvasDoubleClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        setToolbarNodeId(null);
        setContextMenu({ type: "canvas", x: event.clientX, y: event.clientY, position: screenToCanvas(event.clientX, event.clientY), createOpen: true });
    }, [screenToCanvas, setContextMenu, setDialogNodeId, setSelectedConnectionId, setSelectedNodeIds, setToolbarNodeId]);

    const selectFocusedNode = useCallback((nodeId: string) => {
        const selection = new Set([nodeId]);
        selectedNodeIdsRef.current = selection;
        setSelectedNodeIds(selection);
        setSelectedConnectionId(null);
        setContextMenu(null);
    }, [selectedNodeIdsRef, setContextMenu, setSelectedConnectionId, setSelectedNodeIds]);

    const focusCanvasImageNode = useCallback((nodeId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId && item.type === CanvasNodeType.Image);
        if (!node) return;
        const scale = Math.min(1.25, Math.max(viewportRef.current.k, 0.78));
        const frame = visibleFrame();
        transitionViewportTo({ x: frame.left + frame.width / 2 - (node.position.x + node.width / 2) * scale, y: size.height / 2 - (node.position.y + node.height / 2) * scale, k: scale });
        selectFocusedNode(node.id);
        setDialogNodeId(null);
        setToolbarNodeId(node.id);
    }, [nodesRef, selectFocusedNode, setDialogNodeId, setToolbarNodeId, size.height, transitionViewportTo, viewportRef, visibleFrame]);

    const focusCanvasNode = useCallback((nodeId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node) return;
        const scale = Math.min(1.18, Math.max(viewportRef.current.k, 0.72));
        const frame = visibleFrame();
        transitionViewportTo({ x: frame.left + frame.width / 2 - (node.position.x + node.width / 2) * scale, y: size.height / 2 - (node.position.y + node.height / 2) * scale, k: scale });
        selectFocusedNode(node.id);
        setDialogNodeId(canOpenCanvasNodePromptPanel(node) ? node.id : null);
        setToolbarNodeId(isCanvasMediaResultNode(node) ? node.id : null);
    }, [nodesRef, selectFocusedNode, setDialogNodeId, setToolbarNodeId, size.height, transitionViewportTo, viewportRef, visibleFrame]);

    const setZoomScale = useCallback((scale: number) => {
        beforeFocus.current = null;
        cancelViewportTransition();
        const next = viewportAtScale(viewportRef.current, size, scale);
        previewViewport(next);
        if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
        commitTimerRef.current = setTimeout(() => commitViewport(viewportRef.current), 120);
        setContextMenu(null);
    }, [cancelViewportTransition, commitViewport, previewViewport, setContextMenu, size, viewportRef]);

    const zoomCanvasIn = useCallback(() => setZoomScale(viewportRef.current.k + 0.1), [setZoomScale, viewportRef]);
    const zoomCanvasOut = useCallback(() => setZoomScale(viewportRef.current.k - 0.1), [setZoomScale, viewportRef]);

    const zoomToActualSize = useCallback(() => {
        transitionViewportTo(viewportAtScale(viewportRef.current, size, 1));
    }, [size, transitionViewportTo, viewportRef]);

    const handleViewportChange = useCallback((next: ViewportTransform) => {
        beforeFocus.current = null;
        cancelViewportTransition();
        commitViewport(next);
        setContextMenu(null);
    }, [cancelViewportTransition, commitViewport, setContextMenu]);

    const handleViewportPreviewChange = useCallback((next: ViewportTransform) => {
        cancelViewportTransition();
        viewportRef.current = next;
        const now = performance.now();
        if (!shouldRefreshCanvasVirtualization(renderedViewportRef.current, next, lastVirtualizationRefreshAtRef.current, now)) return;
        renderedViewportRef.current = next;
        lastVirtualizationRefreshAtRef.current = now;
        setViewport((current) => current.x === next.x && current.y === next.y && current.k === next.k ? current : next);
    }, [cancelViewportTransition, setViewport, viewportRef]);

    return {
        captureView,
        focusNodeContent,
        restoreNodeFocus,
        fitArrangement,
        fitCanvasContent,
        fitCanvasSelection,
        focusCanvasImageNode,
        focusCanvasNode,
        getCanvasCenter,
        getCanvasView,
        revealNewNodes,
        handleCanvasDoubleClick,
        handleViewportChange,
        handleViewportPreviewChange,
        previewViewport,
        screenToCanvas,
        setZoomScale,
        zoomCanvasIn,
        zoomCanvasOut,
        zoomToActualSize,
    };
}
