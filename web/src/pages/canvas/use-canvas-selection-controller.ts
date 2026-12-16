import { useCallback, useEffect, useRef, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type SetStateAction } from "react";

import { applyCanvasNodeDragPreview, applyCanvasNodeSelectionPreview, applyCanvasSelectionPreview } from "@/lib/canvas/canvas-live-viewport";
import { calculateNodeAlignment, createNodeAlignmentContext, sameStringSet, type NodeAlignmentContext } from "@/lib/canvas/canvas-project-domain";
import { applyFrameDrop, buildCanvasFrameDropIndex, findFrameDropTargetFromIndex, getFrameChildIds, isCanvasGroup, isFrameNode } from "@/lib/canvas/canvas-frame";
import { applyCanvasSelectionStrategy, canvasSelectionHitsBounds, createCanvasSelectionBounds, createCanvasSelectionSpatialIndexCache, resolveCanvasSelectionHitMode, resolveCanvasSelectionPreviewDelta, resolveCanvasSelectionStrategy } from "@/lib/canvas/canvas-selection";
import { canvasNodeBounds } from "@/lib/canvas/canvas-spatial-index";
import type { CanvasNodeData, Position, SelectionBox, ViewportTransform } from "@/types/canvas";

type UseCanvasSelectionControllerOptions = {
    containerRef: RefObject<HTMLDivElement | null>;
    nodesRef: { current: CanvasNodeData[] };
    viewportRef: { current: ViewportTransform };
    selectedNodeIdsRef: { current: Set<string> };
    historyPausedRef: { current: boolean };
    screenToCanvas: (clientX: number, clientY: number) => Position;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    cancelPendingConnectionCreate: () => void;
    onCanvasSelectionStart: () => void;
    onNodeInteractionStart: (selectionModifier: boolean) => void;
    onNodeBringToFront?: (nodeId: string) => void;
    onNodeClick: (node: CanvasNodeData) => void;
    onNodeDragEnd?: (nodeId: string) => void;
    onBatchConnectionTarget?: (event: ReactMouseEvent | ReactPointerEvent, nodeId: string) => boolean;
    onLinkedFolderDrop?: (folder: CanvasNodeData, nodes: CanvasNodeData[]) => void;
    onDeselect: () => void;
    snapToGrid?: boolean;
};

type DragState = {
    isDraggingNode: boolean;
    locked?: boolean;
    hasMoved: boolean;
    openPanelOnClick: boolean;
    startX: number;
    startY: number;
    draggedNodeIds: string[];
    draggedRenderNodeIds: string[];
    draggedRenderNodeIdSet: Set<string>;
    initialSelectedNodes: Array<{ id: string; x: number; y: number }>;
};

type SelectionGestureState =
    | { phase: "idle" }
    | { phase: "pending" | "selecting"; initialSelection: Set<string>; selection: SelectionBox };

const EMPTY_DRAG_STATE: DragState = {
    isDraggingNode: false,
    hasMoved: false,
    openPanelOnClick: true,
    startX: 0,
    startY: 0,
    draggedNodeIds: [],
    draggedRenderNodeIds: [],
    draggedRenderNodeIdSet: new Set(),
    initialSelectedNodes: [],
};

function snapCanvasOffsetToGrid(offset: Position, anchor: { x: number; y: number }, gridSize: number): Position {
    return {
        x: Math.round((anchor.x + offset.x) / gridSize) * gridSize - anchor.x,
        y: Math.round((anchor.y + offset.y) / gridSize) * gridSize - anchor.y,
    };
}

export function useCanvasSelectionController({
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
    onCanvasSelectionStart,
    onNodeInteractionStart,
    onNodeBringToFront,
    onNodeClick,
    onNodeDragEnd,
    onBatchConnectionTarget,
    onLinkedFolderDrop,
    onDeselect,
    snapToGrid = false,
}: UseCanvasSelectionControllerOptions) {
    const dragFrameRef = useRef<number | null>(null);
    const pendingNodeDragRef = useRef<Position>({ x: 0, y: 0 });
    const pendingAlignmentGuidesRef = useRef<{ vertical?: number; horizontal?: number }>({});
    const alignmentContextRef = useRef<NodeAlignmentContext | null>(null);
    const lastFrameDropCheckRef = useRef(0);
    const selectionFrameRef = useRef<number | null>(null);
    const selectionBoundsElementRef = useRef<HTMLDivElement>(null);
    const selectionSpatialIndexCacheRef = useRef(createCanvasSelectionSpatialIndexCache());
    const pendingSelectionPointRef = useRef<Position | null>(null);
    const selectionGestureRef = useRef<SelectionGestureState>({ phase: "idle" });
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<DragState>({ ...EMPTY_DRAG_STATE });
    const suppressClickRef = useRef(false);
    const frameDropIndexRef = useRef(buildCanvasFrameDropIndex([]));
    const draggedNodesRef = useRef<CanvasNodeData[]>([]);
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [frameDropTargetId, setFrameDropTargetId] = useState<string | null>(null);
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [dragPreview, setDragPreview] = useState<{ x: number; y: number; nodeIds: Set<string> } | null>(null);
    const [alignmentGuides, setAlignmentGuides] = useState<{ vertical?: number; horizontal?: number }>({});

    const resetSelectionBox = useCallback(() => {
        selectionGestureRef.current = { phase: "idle" };
        pendingSelectionPointRef.current = null;
        if (selectionFrameRef.current) cancelAnimationFrame(selectionFrameRef.current);
        selectionFrameRef.current = null;
        applyCanvasNodeSelectionPreview(containerRef.current, null);
        setSelectionBox(null);
    }, [containerRef]);

    const cancelSelectionBox = useCallback(() => {
        const gesture = selectionGestureRef.current;
        const initialSelection = gesture.phase === "selecting" ? gesture.initialSelection : null;
        resetSelectionBox();
        if (!initialSelection) return;
        const restoredSelection = new Set(initialSelection);
        if (sameStringSet(restoredSelection, selectedNodeIdsRef.current)) return;
        selectedNodeIdsRef.current = restoredSelection;
        setSelectedNodeIds(restoredSelection);
    }, [resetSelectionBox, selectedNodeIdsRef, setSelectedNodeIds]);

    const replaceCanvasSelection = useCallback((nodeIds: string[]) => {
        cancelPendingConnectionCreate();
        resetSelectionBox();
        const selection = new Set(nodeIds);
        selectedNodeIdsRef.current = selection;
        setSelectedNodeIds(selection);
        setSelectedConnectionId(null);
        if (selection.size) onNodeInteractionStart(true);
        else onDeselect();
    }, [cancelPendingConnectionCreate, resetSelectionBox, onDeselect, onNodeInteractionStart, selectedNodeIdsRef, setSelectedConnectionId, setSelectedNodeIds]);

    const deselectCanvas = useCallback(() => replaceCanvasSelection([]), [replaceCanvasSelection]);

    const handleCanvasMouseDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
        cancelPendingConnectionCreate();
        onCanvasSelectionStart();
        if (event.button !== 0 || dragRef.current.isDraggingNode) return;
        const world = screenToCanvas(event.clientX, event.clientY);
        const strategy = resolveCanvasSelectionStrategy(event);
        const initialSelection = new Set(selectedNodeIdsRef.current);
        const nextSelectionBox: SelectionBox = {
            startWorldX: world.x,
            startWorldY: world.y,
            currentWorldX: world.x,
            currentWorldY: world.y,
            strategy,
            hitMode: "intersect",
            initialSelectedNodeIds: Array.from(initialSelection),
        };
        selectionGestureRef.current = { phase: "pending", initialSelection, selection: nextSelectionBox };
        selectionSpatialIndexCacheRef.current.get(nodesRef.current);
        setSelectedConnectionId(null);
    }, [cancelPendingConnectionCreate, nodesRef, onCanvasSelectionStart, screenToCanvas, selectedNodeIdsRef, setSelectedConnectionId]);

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent | ReactPointerEvent, nodeId: string) => {
        event.stopPropagation();
        if (event.button !== 0 || dragRef.current.isDraggingNode) return;
        if (onBatchConnectionTarget?.(event, nodeId)) return;
        // Paint order is session-local UI state. Update it once at the start
        // of a real node interaction so dragging also survives deselection.
        onNodeBringToFront?.(nodeId);
        setSelectedConnectionId(null);
        const currentNodes = nodesRef.current;
        const nextSelected = new Set(selectedNodeIdsRef.current);
        const isSubtractClick = event.altKey;
        const isMultiSelectClick = !isSubtractClick && (event.shiftKey || event.metaKey || event.ctrlKey);
        const isSelectionModifier = isSubtractClick || isMultiSelectClick;
        onNodeInteractionStart(isSelectionModifier);

        if (isSubtractClick) nextSelected.delete(nodeId);
        else if (isMultiSelectClick) {
            if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
            else nextSelected.add(nodeId);
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }

        selectedNodeIdsRef.current = nextSelected;
        setSelectedNodeIds(nextSelected);
        if (isSelectionModifier && !nextSelected.has(nodeId)) {
            dragRef.current = { ...EMPTY_DRAG_STATE, openPanelOnClick: false };
            return;
        }

        const clickedNode = currentNodes.find((node) => node.id === nodeId);
        const rename = event.target instanceof Element && event.target.closest("[data-canvas-rename]");
        const openPanelOnClick = !isSelectionModifier && !rename;
        if (clickedNode?.metadata?.locked) {
            dragRef.current = { ...EMPTY_DRAG_STATE, locked: true, isDraggingNode: true, openPanelOnClick, startX: event.clientX, startY: event.clientY, draggedNodeIds: [nodeId] };
            return;
        }

        const draggedNodeIds = currentNodes.filter((node) => nextSelected.has(node.id) && !node.metadata?.locked && !(node.parentId && nextSelected.has(node.parentId))).map((node) => node.id);
        const dragIds = new Set(nextSelected);
        currentNodes.forEach((node) => {
            if (nextSelected.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => dragIds.add(childId));
            if (nextSelected.has(node.id) && isFrameNode(node)) getFrameChildIds(node.id, currentNodes).forEach((childId) => dragIds.add(childId));
        });
        currentNodes.forEach((node) => {
            if (dragIds.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => dragIds.add(childId));
        });
        const initialSelectedNodes = currentNodes.filter((node) => dragIds.has(node.id) && !node.metadata?.locked).map((node) => ({ id: node.id, x: node.position.x, y: node.position.y }));
        if (!initialSelectedNodes.length) return;

        frameDropIndexRef.current = buildCanvasFrameDropIndex(currentNodes);
        draggedNodesRef.current = currentNodes.filter((node) => dragIds.has(node.id) && !node.metadata?.locked);
        const draggedRenderNodeIds = initialSelectedNodes.map((item) => item.id);
        const draggedRenderNodeIdSet = new Set(draggedRenderNodeIds);
        dragRef.current = { isDraggingNode: true, hasMoved: false, openPanelOnClick, startX: event.clientX, startY: event.clientY, draggedNodeIds, draggedRenderNodeIds, draggedRenderNodeIdSet, initialSelectedNodes };
        pendingNodeDragRef.current = { x: 0, y: 0 };
        alignmentContextRef.current = createNodeAlignmentContext(currentNodes, initialSelectedNodes);
        lastFrameDropCheckRef.current = 0;
    }, [nodesRef, onBatchConnectionTarget, onNodeBringToFront, onNodeInteractionStart, selectedNodeIdsRef, setSelectedConnectionId, setSelectedNodeIds]);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (dragFrameRef.current) {
            cancelAnimationFrame(dragFrameRef.current);
            dragFrameRef.current = null;
        }
        if (!dragRef.current.isDraggingNode) return;
        const cancelled = clientX == null || clientY == null;
        const moved = dragRef.current.hasMoved || (!cancelled && (Math.abs(clientX - dragRef.current.startX) > 3 || Math.abs(clientY - dragRef.current.startY) > 3));
        suppressClickRef.current = cancelled || moved;
        const wasClick = !cancelled && !moved && dragRef.current.openPanelOnClick && dragRef.current.draggedNodeIds.length === 1;
        const clickedNodeId = dragRef.current.draggedNodeIds[0];
        const currentViewport = viewportRef.current;
        const rawOffset = { x: clientX == null ? 0 : (clientX - dragRef.current.startX) / currentViewport.k, y: clientY == null ? 0 : (clientY - dragRef.current.startY) / currentViewport.k };
        const initialPositions = dragRef.current.initialSelectedNodes;
        const initialById = new Map(initialPositions.map((item) => [item.id, item]));
        const alignedOffset = calculateNodeAlignment(alignmentContextRef.current, rawOffset, 7 / currentViewport.k).offset;
        const { x: dx, y: dy } = snapToGrid && initialPositions.length
            ? snapCanvasOffsetToGrid(alignedOffset, initialPositions[0], 16)
            : alignedOffset;

        if (nodeDraggingRef.current) historyPausedRef.current = false;
        nodeDraggingRef.current = false;
        applyCanvasNodeDragPreview(containerRef.current, null);
        delete containerRef.current?.dataset.canvasNodeDragging;
        setIsNodeDragging(false);
        setDragPreview(null);
        setAlignmentGuides({});
        if (!cancelled && moved && !dragRef.current.locked) {
            const draggedNodeIds = new Set(dragRef.current.draggedNodeIds);
            const positioned = nodesRef.current.map((node) => {
                const initial = initialById.get(node.id);
                return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
            });
            const targetId = findFrameDropTargetFromIndex(frameDropIndexRef.current, draggedNodesRef.current, draggedNodeIds, { x: dx, y: dy });
            const target = targetId ? positioned.find((node) => node.id === targetId) : undefined;
            const linkedFolder = target?.metadata?.folder?.assetFolderId ? target : undefined;
            // 素材库文件夹只建立归档关系，不把画布节点变成其本地子节点。
            setNodes(linkedFolder ? positioned : applyFrameDrop(positioned, draggedNodeIds, targetId));
            if (linkedFolder) onLinkedFolderDrop?.(linkedFolder, positioned.filter((node) => draggedNodeIds.has(node.id)));
            if (clickedNodeId) onNodeDragEnd?.(clickedNodeId);
        }
        setFrameDropTargetId(null);
        alignmentContextRef.current = null;
        draggedNodesRef.current = [];
        dragRef.current = { ...EMPTY_DRAG_STATE };
        if (wasClick && clickedNodeId) {
            const clickedNode = nodesRef.current.find((node) => node.id === clickedNodeId);
            if (clickedNode) onNodeClick(clickedNode);
        }
    }, [containerRef, historyPausedRef, nodesRef, onLinkedFolderDrop, onNodeClick, onNodeDragEnd, setNodes, snapToGrid, viewportRef]);

    const handleNodeDragMove = useCallback((event: MouseEvent | PointerEvent) => {
        if (!dragRef.current.isDraggingNode) return;
        const currentViewport = viewportRef.current;
        pendingNodeDragRef.current = { x: (event.clientX - dragRef.current.startX) / currentViewport.k, y: (event.clientY - dragRef.current.startY) / currentViewport.k };
        if (!dragRef.current.hasMoved) {
            if (Math.abs(event.clientX - dragRef.current.startX) <= 3 && Math.abs(event.clientY - dragRef.current.startY) <= 3) return;
            dragRef.current.hasMoved = true;
            if (dragRef.current.locked) return;
            historyPausedRef.current = true;
            nodeDraggingRef.current = true;
            setIsNodeDragging(true);
            setDragPreview({ x: 0, y: 0, nodeIds: dragRef.current.draggedRenderNodeIdSet });
            applyCanvasNodeDragPreview(containerRef.current, { x: 0, y: 0, nodeIds: dragRef.current.draggedRenderNodeIdSet });
        }
        if (dragRef.current.locked) return;
        if (dragFrameRef.current) return;
        dragFrameRef.current = requestAnimationFrame(() => {
            const aligned = calculateNodeAlignment(alignmentContextRef.current, pendingNodeDragRef.current, 7 / viewportRef.current.k);
            const latest = aligned.offset;
            pendingAlignmentGuidesRef.current = aligned.guides;
            const now = performance.now();
            if (now - lastFrameDropCheckRef.current >= 100) {
                lastFrameDropCheckRef.current = now;
                const draggedNodeIds = new Set(dragRef.current.draggedNodeIds);
                setFrameDropTargetId(findFrameDropTargetFromIndex(frameDropIndexRef.current, draggedNodesRef.current, draggedNodeIds, latest));
            }
            applyCanvasNodeDragPreview(containerRef.current, {
                x: latest.x,
                y: latest.y,
                nodeIds: dragRef.current.draggedRenderNodeIdSet,
            });
            const nextGuides = dragRef.current.hasMoved ? pendingAlignmentGuidesRef.current : {};
            setAlignmentGuides((current) => current.vertical === nextGuides.vertical && current.horizontal === nextGuides.horizontal ? current : nextGuides);
            dragFrameRef.current = null;
        });
    }, [containerRef, historyPausedRef, viewportRef]);

    const updateSelectionPreview = useCallback((world: Position, commit: boolean) => {
        let gesture = selectionGestureRef.current;
        if (gesture.phase === "idle") return false;
        let selection = gesture.selection;
        if (gesture.phase === "pending") {
            const threshold = 4 / viewportRef.current.k;
            if (Math.hypot(world.x - selection.startWorldX, world.y - selection.startWorldY) < threshold) return false;
            selection = { ...selection, currentWorldX: world.x, currentWorldY: world.y, hitMode: resolveCanvasSelectionHitMode(selection.startWorldX, world.x) };
            gesture = { phase: "selecting", initialSelection: gesture.initialSelection, selection };
            selectionGestureRef.current = gesture;
            // React only learns that a gesture exists. All subsequent geometry
            // and node feedback stays outside React until pointer-up.
            setSelectionBox(selection);
        }
        const bounds = createCanvasSelectionBounds(selection.startWorldX, selection.startWorldY, world.x, world.y);
        selection = { ...selection, currentWorldX: world.x, currentWorldY: world.y, hitMode: resolveCanvasSelectionHitMode(selection.startWorldX, world.x) };
        selectionGestureRef.current = { phase: "selecting", initialSelection: gesture.initialSelection, selection };
        applyCanvasSelectionPreview(containerRef.current, selection);
        const queryBounds = { ...bounds, right: Math.max(bounds.right, bounds.left + 0.01), bottom: Math.max(bounds.bottom, bounds.top + 0.01) };
        const hits = selectionSpatialIndexCacheRef.current
            .get(nodesRef.current)
            .query(queryBounds)
            .filter((node) => canvasSelectionHitsBounds(queryBounds, canvasNodeBounds(node), selection.hitMode));
        // 框选穿过分组背景时只选成员，完整框住分组时按一个整体操作。
        const groups = new Set(hits.filter((node) => isCanvasGroup(node)
            && (node.metadata?.frame?.collapsed || canvasSelectionHitsBounds(queryBounds, canvasNodeBounds(node), "contain")))
            .map((node) => node.id));
        const hitNodeIds = new Set(hits
            .filter((node) => isCanvasGroup(node) ? groups.has(node.id) : !node.parentId || !groups.has(node.parentId))
            .map((node) => node.id));
        applyCanvasNodeSelectionPreview(containerRef.current, resolveCanvasSelectionPreviewDelta(gesture.initialSelection, hitNodeIds, selection.strategy));
        if (!commit) return true;
        const nextSelected = applyCanvasSelectionStrategy(gesture.initialSelection, hitNodeIds, selection.strategy);
        if (!sameStringSet(nextSelected, selectedNodeIdsRef.current)) {
            selectedNodeIdsRef.current = nextSelected;
            setSelectedNodeIds(nextSelected);
        }
        return true;
    }, [containerRef, nodesRef, selectedNodeIdsRef, setSelectedNodeIds, viewportRef]);

    const handlePointerMove = useCallback((event: PointerEvent) => {
        if (dragRef.current.isDraggingNode) {
            handleNodeDragMove(event);
            return;
        }
        const currentGesture = selectionGestureRef.current;
        if (currentGesture.phase === "idle") return;
        pendingSelectionPointRef.current = screenToCanvas(event.clientX, event.clientY);
        if (selectionFrameRef.current) return;
        selectionFrameRef.current = requestAnimationFrame(() => {
            selectionFrameRef.current = null;
            const world = pendingSelectionPointRef.current;
            if (world) updateSelectionPreview(world, false);
        });
    }, [handleNodeDragMove, screenToCanvas, updateSelectionPreview]);

    const finishSelection = useCallback((clientX: number, clientY: number) => {
        const gesture = selectionGestureRef.current;
        const hadPendingSelection = gesture.phase !== "idle";
        const strategy = gesture.phase === "idle" ? null : gesture.selection.strategy;
        if (selectionFrameRef.current) cancelAnimationFrame(selectionFrameRef.current);
        selectionFrameRef.current = null;
        const wasSelection = hadPendingSelection && updateSelectionPreview(screenToCanvas(clientX, clientY), true);
        resetSelectionBox();
        if (hadPendingSelection && !wasSelection && strategy === "replace") deselectCanvas();
    }, [deselectCanvas, resetSelectionBox, screenToCanvas, updateSelectionPreview]);

    // 重渲染只更新回调，不能拆掉进行中的手势监听并清除 iframe 保护层 / 待执行帧。
    const gestureHandlersRef = useRef({ finishNodeDrag, finishSelection, cancelSelectionBox, handleNodeDragMove, handlePointerMove });
    useEffect(() => {
        gestureHandlersRef.current = { finishNodeDrag, finishSelection, cancelSelectionBox, handleNodeDragMove, handlePointerMove };
    });

    useEffect(() => {
        const handleMouseUp = (event: MouseEvent) => {
            gestureHandlersRef.current.finishNodeDrag(event.clientX, event.clientY);
        };
        const handlePointerUp = (event: PointerEvent) => {
            gestureHandlersRef.current.finishNodeDrag(event.clientX, event.clientY);
            gestureHandlersRef.current.finishSelection(event.clientX, event.clientY);
        };
        const cancel = () => {
            gestureHandlersRef.current.finishNodeDrag();
            gestureHandlersRef.current.cancelSelectionBox();
        };
        const cancelDrag = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || !dragRef.current.isDraggingNode) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            cancel();
        };
        // 捕获指针后，松手仍会向原按钮派发 click，拖动和取消都必须吞掉这一次点击。
        const resetClick = () => { suppressClickRef.current = false; };
        const suppressClick = (event: MouseEvent) => {
            if (!suppressClickRef.current || !event.detail || !(event.target instanceof Node) || !containerRef.current?.contains(event.target)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
        };
        const onMouseMove = (event: MouseEvent) => gestureHandlersRef.current.handleNodeDragMove(event);
        const onPointerMove = (event: PointerEvent) => gestureHandlersRef.current.handlePointerMove(event);
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseup", handleMouseUp);
        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancel);
        window.addEventListener("blur", cancel);
        window.addEventListener("keydown", cancelDrag, true);
        window.addEventListener("pointerdown", resetClick, true);
        window.addEventListener("click", suppressClick, true);
        window.addEventListener("dblclick", suppressClick, true);
        return () => {
            if (dragFrameRef.current) cancelAnimationFrame(dragFrameRef.current);
            if (selectionFrameRef.current) cancelAnimationFrame(selectionFrameRef.current);
            applyCanvasNodeDragPreview(containerRef.current, null);
            delete containerRef.current?.dataset.canvasNodeDragging;
            window.removeEventListener("mousemove", onMouseMove);
            window.removeEventListener("mouseup", handleMouseUp);
            window.removeEventListener("pointermove", onPointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancel);
            window.removeEventListener("blur", cancel);
            window.removeEventListener("keydown", cancelDrag, true);
            window.removeEventListener("pointerdown", resetClick, true);
            window.removeEventListener("click", suppressClick, true);
            window.removeEventListener("dblclick", suppressClick, true);
        };
    }, [containerRef]);

    return {
        alignmentGuides,
        cancelSelectionBox,
        deselectCanvas,
        replaceCanvasSelection,
        dragPreview,
        frameDropTargetId,
        handleCanvasMouseDown,
        handleNodeMouseDown,
        isNodeDragging,
        nodeDraggingRef,
        selectionBoundsElementRef,
        selectionBox,
    };
}
