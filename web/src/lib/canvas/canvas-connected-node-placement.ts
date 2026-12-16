import type { CanvasNodeData, Position } from "@/types/canvas";
import { CANVAS_NODE_GAP, findAvailableGenerationGroupPosition } from "./canvas-generation-layout";

type NodeSize = {
    width: number;
    height: number;
};

export function connectedNodePosition(nodes: CanvasNodeData[], source: CanvasNodeData, size: NodeSize, handleType: "source" | "target", anchorRatio = 0.5) {
    const x = handleType === "source" ? source.position.x + source.width + 96 : source.position.x - 96 - size.width;
    const y = source.position.y + source.height * anchorRatio - size.height / 2;
    return findAvailableGenerationGroupPosition(nodes, { x, y }, size, {
        side: handleType === "source" ? "right" : "left",
        gap: CANVAS_NODE_GAP,
    });
}

export function connectedNodeCenterFromEdgeDrop(dropPosition: Position, nodeSize: NodeSize, handleType: "source" | "target"): Position {
    return {
        x: dropPosition.x + (handleType === "source" ? nodeSize.width / 2 : -nodeSize.width / 2),
        y: dropPosition.y,
    };
}
