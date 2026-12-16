import { getNodeResourceKind } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export function canvasDocumentSource(node: CanvasNodeData, upstream: CanvasNodeData[]) {
    const own = node.metadata?.content;
    if (node.type !== CanvasNodeType.Markdown) return own || node.metadata?.prompt || "";
    if (own?.trim()) return own;
    const inherited = upstream.find((item) => getNodeResourceKind(item) === "text");
    return inherited?.metadata?.content || inherited?.metadata?.prompt || "";
}
