import { canOpenCanvasNodePromptPanel, isCanvasMediaResultNode } from "@/lib/canvas/canvas-node-semantics";
import type { CanvasNodeData } from "@/types/canvas";

export type CanvasNodeDragEndChrome = {
    dialogNodeId: string | null;
    toolbarNodeId?: string;
};

export function canvasNodeDragEndChrome(node: CanvasNodeData | undefined): CanvasNodeDragEndChrome {
    if (!node || !canOpenCanvasNodePromptPanel(node)) {
        return {
            dialogNodeId: null,
            toolbarNodeId: node && isCanvasMediaResultNode(node) ? node.id : undefined,
        };
    }
    return { dialogNodeId: null };
}

export function canvasNodeInteractionStartChrome(input: { segmentRunningAudio: boolean; selectionModifier: boolean }) {
    if (input.segmentRunningAudio) return { ignore: true as const, closeToolbar: false, closeDialog: false };
    return { ignore: false as const, closeToolbar: true, closeDialog: input.selectionModifier };
}
