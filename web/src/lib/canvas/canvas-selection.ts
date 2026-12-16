import { buildCanvasSpatialIndex, canvasNodeBounds, type CanvasSpatialBounds, type CanvasSpatialIndex } from "@/lib/canvas/canvas-spatial-index";
import type { CanvasNodeData, CanvasSelectionHitMode, CanvasSelectionStrategy } from "@/types/canvas";

type SelectionModifiers = {
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
};

type CanvasPointerIntentInput = SelectionModifiers & {
    background: boolean;
    boxSelectEnabled: boolean;
    button: number;
    pointerType: string;
    spacePressed: boolean;
};

export type CanvasPointerIntent = "ignore" | "pan" | "select";

/**
 * Keeps desktop selection and navigation on separate event paths: mouse drag
 * selects by default, while touch, Space + drag and middle-button drag pan.
 * Trackpad gestures arrive as wheel events and never pass through this router.
 */
export function resolveCanvasPointerIntent(input: CanvasPointerIntentInput): CanvasPointerIntent {
    if (input.pointerType === "touch") return input.background ? "pan" : "ignore";
    if (input.button === 1) return "pan";
    if (input.button !== 0) return "ignore";
    if (input.spacePressed) return "pan";
    if (!input.background) return "ignore";
    if (input.boxSelectEnabled || input.altKey || input.ctrlKey || input.metaKey || input.shiftKey) return "select";
    return "pan";
}

export type CanvasSelectionSpatialIndexCache = {
    get: (nodes: CanvasNodeData[]) => CanvasSpatialIndex<CanvasNodeData>;
};

export function buildVisibleNodeIndex(nodes: CanvasNodeData[]) {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const visible = nodes.filter((node) => {
        const rootId = node.metadata?.batchRootId;
        const root = rootId ? nodeById.get(rootId) : undefined;
        if (root && !root.metadata?.imageBatchExpanded) return false;
        const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
        return !parent?.metadata?.frame?.collapsed;
    });
    return buildCanvasSpatialIndex(visible.map((node) => ({ id: node.id, bounds: canvasNodeBounds(node), value: node })));
}

/** Reuses the selectable-node index until the immutable node array changes. */
export function createCanvasSelectionSpatialIndexCache(): CanvasSelectionSpatialIndexCache {
    let source: CanvasNodeData[] | null = null;
    let index = buildCanvasSpatialIndex<CanvasNodeData>([]);

    return {
        get(nodes) {
            if (source === nodes) return index;
            index = buildVisibleNodeIndex(nodes);
            source = nodes;
            return index;
        },
    };
}

export function resolveCanvasSelectionStrategy(modifiers: SelectionModifiers): CanvasSelectionStrategy {
    if (modifiers.altKey) return "subtract";
    if (modifiers.ctrlKey || modifiers.metaKey) return "toggle";
    if (modifiers.shiftKey) return "add";
    return "replace";
}

export function resolveCanvasSelectionHitMode(_startWorldX: number, _currentWorldX: number): CanvasSelectionHitMode {
    return "intersect";
}

export function createCanvasSelectionBounds(startWorldX: number, startWorldY: number, currentWorldX: number, currentWorldY: number): CanvasSpatialBounds {
    return {
        left: Math.min(startWorldX, currentWorldX),
        top: Math.min(startWorldY, currentWorldY),
        right: Math.max(startWorldX, currentWorldX),
        bottom: Math.max(startWorldY, currentWorldY),
    };
}

export function canvasSelectionHitsBounds(selectionBounds: CanvasSpatialBounds, nodeBounds: CanvasSpatialBounds, hitMode: CanvasSelectionHitMode): boolean {
    if (hitMode === "contain") {
        return nodeBounds.left >= selectionBounds.left
            && nodeBounds.top >= selectionBounds.top
            && nodeBounds.right <= selectionBounds.right
            && nodeBounds.bottom <= selectionBounds.bottom;
    }
    return nodeBounds.right > selectionBounds.left
        && nodeBounds.left < selectionBounds.right
        && nodeBounds.bottom > selectionBounds.top
        && nodeBounds.top < selectionBounds.bottom;
}

export function applyCanvasSelectionStrategy(initialSelection: Iterable<string>, hitNodeIds: Iterable<string>, strategy: CanvasSelectionStrategy): Set<string> {
    const hits = Array.from(hitNodeIds);
    if (strategy === "replace") return new Set(hits);

    const nextSelection = new Set(initialSelection);
    for (const nodeId of hits) {
        if (selectAfterHit(nextSelection.has(nodeId), strategy)) nextSelection.add(nodeId);
        else nextSelection.delete(nodeId);
    }
    return nextSelection;
}

function selectAfterHit(selected: boolean, strategy: CanvasSelectionStrategy) {
    if (strategy === "subtract") return false;
    if (strategy === "toggle") return !selected;
    return true;
}

export function resolveCanvasSelectionPreviewDelta(initialSelection: ReadonlySet<string>, hitNodeIds: ReadonlySet<string>, strategy: CanvasSelectionStrategy) {
    const includeNodeIds = new Set<string>();
    const removeNodeIds = new Set<string>();

    if (strategy === "replace") {
        for (const nodeId of initialSelection) {
            if (!hitNodeIds.has(nodeId)) removeNodeIds.add(nodeId);
        }
    }

    for (const nodeId of hitNodeIds) {
        const selected = initialSelection.has(nodeId);
        const next = selectAfterHit(selected, strategy);
        if (next !== selected) (next ? includeNodeIds : removeNodeIds).add(nodeId);
    }
    return { includeNodeIds, removeNodeIds };
}

export type SelectedNodeBounds = {
    left: number;
    top: number;
    width: number;
    height: number;
    count: number;
};

export function selectedNodesWorldBounds(
    nodes: Array<{ id: string; position: { x: number; y: number }; width: number; height: number }>,
    preview?: { x: number; y: number; nodeIds: ReadonlySet<string> } | null,
): SelectedNodeBounds | null {
    if (nodes.length < 2) return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const node of nodes) {
        const offset = preview?.nodeIds.has(node.id) ? preview : null;
        const x = node.position.x + (offset?.x ?? 0);
        const y = node.position.y + (offset?.y ?? 0);
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + node.width);
        bottom = Math.max(bottom, y + node.height);
    }
    return { left, top, width: right - left, height: bottom - top, count: nodes.length };
}

export function offsetSelectedNodeBounds(bounds: SelectedNodeBounds, preview: { x: number; y: number } | null | undefined): SelectedNodeBounds {
    if (!preview || (preview.x === 0 && preview.y === 0)) return bounds;
    return { ...bounds, left: bounds.left + preview.x, top: bounds.top + preview.y };
}
