import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";
import { canvasMediaNodeOrigin, canvasMediaNodeRole } from "@/lib/canvas/canvas-node-semantics";
import { buildVisibleNodeIndex } from "./canvas-selection";
import type { CanvasBounds } from "./canvas-viewport";

type Size = {
    width: number;
    height: number;
};

const BATCH_CHILD_OFFSET_X = 120;
const BATCH_CHILD_GAP = 36;
const NODE_CLEARANCE = 36;

export function canGenerateImageInPlace(sourceNode: CanvasNodeData | undefined) {
    return canGenerateMediaInPlace(sourceNode, CanvasNodeType.Image);
}

export function canGenerateMediaInPlace(sourceNode: CanvasNodeData | undefined, mediaType: typeof CanvasNodeType.Image | typeof CanvasNodeType.Video | typeof CanvasNodeType.Audio) {
    if (sourceNode?.type !== mediaType) return false;
    if (sourceNode.metadata?.generationResultPlacement) return sourceNode.metadata.generationResultPlacement === "replace-node";
    if (!sourceNode.metadata?.content) return true;
    if (canvasMediaNodeRole(sourceNode) === "generator") return true;
    if (canvasMediaNodeOrigin(sourceNode) === "generated" && Boolean((sourceNode.metadata?.composerContent || sourceNode.metadata?.prompt)?.trim())) return true;
    // 兼容显式落点字段引入前创建的复制节点和版本节点。
    return Boolean(sourceNode.metadata?.copiedFromNodeId || sourceNode.metadata?.versionOfNodeId);
}

export function canGenerateTextInPlace(sourceNode: CanvasNodeData | undefined) {
    return sourceNode?.type === CanvasNodeType.Text;
}

export function planTextGenerationTargets(input: {
    nodeId: string;
    sourceNode: CanvasNodeData | undefined;
    isConfigNode: boolean;
    count: number;
    createId: () => string;
}) {
    const generateInPlace = !input.isConfigNode && canGenerateTextInPlace(input.sourceNode);
    const childIds = Array.from({ length: generateInPlace ? Math.max(0, input.count - 1) : input.count }, input.createId);
    return {
        generateInPlace,
        childIds,
        targetIds: generateInPlace ? [input.nodeId, ...childIds] : childIds,
    };
}

export function generationFailureNodeStatus(hasPreviousResult: boolean) {
    return hasPreviousResult ? "success" as const : "error" as const;
}

export function imageGenerationGroupSize(rootSize: Size, imageSize: Size, childCount: number): Size {
    if (childCount <= 0) return rootSize;
    const columns = Math.min(childCount, 2);
    const rows = Math.ceil(childCount / 2);
    return {
        width: rootSize.width + BATCH_CHILD_OFFSET_X + columns * imageSize.width + (columns - 1) * BATCH_CHILD_GAP,
        height: Math.max(rootSize.height, rows * imageSize.height + (rows - 1) * BATCH_CHILD_GAP),
    };
}

export function imageGenerationChildPosition(rootPosition: Position, rootWidth: number, imageSize: Size, index: number): Position {
    return {
        x: rootPosition.x + rootWidth + BATCH_CHILD_OFFSET_X + (index % 2) * (imageSize.width + BATCH_CHILD_GAP),
        y: rootPosition.y + Math.floor(index / 2) * (imageSize.height + BATCH_CHILD_GAP),
    };
}

export const CANVAS_NODE_GAP = 72;

// 跳到相交节点的边缘，再检查下一处。只查询可见对象，锁定节点仍占位。
export function findAvailableGenerationGroupPosition(nodes: CanvasNodeData[], preferred: Position, size: Size, options: {
    visible?: CanvasBounds;
    side?: "left" | "right" | "any";
    gap?: number;
} = {}): Position {
    if (!nodes.length) return preferred;
    const index = buildVisibleNodeIndex(nodes);
    const { visible, side, gap = NODE_CLEARANCE } = options;
    const directions = side === "any" ? ["down", "right", "up", "left"] : side ? ["down", "up", side] : ["down", "right"];
    let best = preferred;
    let bestScore = Infinity;
    for (const direction of directions) {
        let { x, y } = preferred;
        for (let pass = 0; pass <= nodes.length; pass++) {
            const hits = index.query({ left: x - gap + 1e-7, top: y - gap + 1e-7, right: x + size.width + gap - 1e-7, bottom: y + size.height + gap - 1e-7 });
            if (!hits.length) break;
            for (const node of hits) {
                if (direction === "down") y = Math.max(y, node.position.y + node.height + gap);
                if (direction === "right") x = Math.max(x, node.position.x + node.width + gap);
                if (direction === "up") y = Math.min(y, node.position.y - size.height - gap);
                if (direction === "left") x = Math.min(x, node.position.x - size.width - gap);
            }
        }
        const distance = Math.abs(x - preferred.x) + Math.abs(y - preferred.y);
        if (!distance) return preferred;
        const overflow = visible ? Math.max(0, visible.left - x) + Math.max(0, x + size.width - visible.right)
            + Math.max(0, visible.top - y) + Math.max(0, y + size.height - visible.bottom) : 0;
        const score = distance + 2 * overflow;
        if (score < bestScore) {
            bestScore = score;
            best = { x, y };
        }
    }
    return best;
}

export function findVisibleNodePosition(nodes: CanvasNodeData[], preferred: Position, size: Size, visible?: CanvasBounds) {
    return findAvailableGenerationGroupPosition(nodes, preferred, size, { visible, side: "any", gap: CANVAS_NODE_GAP });
}
