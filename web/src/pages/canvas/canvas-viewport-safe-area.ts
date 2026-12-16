import { getCanvasNodesBounds, type CanvasBounds } from "@/lib/canvas/canvas-viewport";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";

type CanvasArea = {
    canvasWidth: number;
    canvasHeight: number;
    /** 浮动面板挡住的左右宽度，新节点不能落在面板下面。 */
    occlusion?: { left: number; right: number };
};

export function canvasSafeArea({ canvasWidth, canvasHeight, occlusion }: CanvasArea): CanvasBounds {
    const left = 24 + (occlusion?.left ?? 0);
    return {
        left, right: Math.max(left + 1, canvasWidth - 24 - (occlusion?.right ?? 0)),
        top: 64, bottom: Math.max(65, canvasHeight - 72),
    };
}

export function canvasViewBounds(area: CanvasBounds, { x, y, k }: ViewportTransform): CanvasBounds {
    return { left: (area.left - x) / k, top: (area.top - y) / k, right: (area.right - x) / k, bottom: (area.bottom - y) / k };
}

// 普通创建只做最小平移。大批次无法同时看清时，先展示第一张及其邻居。
export function viewportForNewNodes(nodes: CanvasNodeData[], area: CanvasBounds, current: ViewportTransform): ViewportTransform | null {
    const bounds = getCanvasNodesBounds(nodes);
    if (!bounds) return null;
    const width = area.right - area.left, height = area.bottom - area.top;
    const first = nodes.find(node => node.type !== "frame") || nodes[0];
    const fit = Math.min(width / (bounds.right - bounds.left), height / (bounds.bottom - bounds.top));
    const readable = Math.min(1, width / first.width, height / first.height, 200 / Math.max(first.width, first.height));
    const k = Math.max(0.05, readable, Math.min(current.k, fit));
    const focus = fit < readable ? getCanvasNodesBounds([first])! : bounds;
    const x = Math.max(area.left - focus.left * k, Math.min(current.x, area.right - focus.right * k));
    const y = Math.max(area.top - focus.top * k, Math.min(current.y, area.bottom - focus.bottom * k));
    if (k === current.k && Math.abs(x - current.x) < 0.5 && Math.abs(y - current.y) < 0.5) return null;
    if (k === current.k) return { x, y, k };
    return {
        x: area.left + (fit < readable ? 0 : (width - (focus.right - focus.left) * k) / 2) - focus.left * k,
        y: area.top + (fit < readable ? 0 : (height - (focus.bottom - focus.top) * k) / 2) - focus.top * k,
        k,
    };
}
