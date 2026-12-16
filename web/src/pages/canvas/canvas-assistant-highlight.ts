import type { CanvasNodeData } from "@/types/canvas";

/** 定位引用时高亮可见的外层节点，明确选中成员时才展开对应的组和批次。 */
export function assistantNodeTargets(ids: string[], nodeById: ReadonlyMap<string, CanvasNodeData>) {
    const visibleIds = new Set<string>();
    const collapsedFrames = new Set<string>();
    const collapsedBatches = new Set<string>();
    for (const id of ids) {
        const node = nodeById.get(id);
        if (!node) continue;
        const rootId = node.metadata?.batchRootId;
        const batch = rootId ? nodeById.get(rootId) : undefined;
        let target = node;
        if (batch && !batch.metadata?.imageBatchExpanded) {
            collapsedBatches.add(batch.id);
            target = batch;
        }
        const parentId = target.parentId ?? node.parentId;
        const frame = parentId ? nodeById.get(parentId) : undefined;
        if (frame?.metadata?.frame?.collapsed) {
            collapsedFrames.add(frame.id);
            target = frame;
        }
        visibleIds.add(target.id);
    }
    return { visibleIds, collapsedFrames, collapsedBatches };
}

/**
 * 助手刚改过的节点在画布上短暂点亮。
 *
 * 画布刚拉到新内容时节点可能还没挂上，所以分几次尝试；找不到就安静放过，
 * 这只是定位提示，不该影响画布本身。
 */
const HIGHLIGHT_CLASS = "canvas-assistant-touched";
const RETRY_DELAYS = [0, 220, 600];

export function highlightAssistantNodes(container: HTMLElement | null, nodeIds: readonly string[], durationMs = 3000) {
    if (!container || !nodeIds.length || typeof window === "undefined") return;
    const marked = new Set<string>();
    for (const delay of RETRY_DELAYS) {
        window.setTimeout(() => {
            for (const id of nodeIds) {
                if (marked.has(id)) continue;
                const element = container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
                if (!element) continue;
                marked.add(id);
                element.classList.add(HIGHLIGHT_CLASS);
                window.setTimeout(() => element.classList.remove(HIGHLIGHT_CLASS), durationMs);
            }
        }, delay);
    }
}
