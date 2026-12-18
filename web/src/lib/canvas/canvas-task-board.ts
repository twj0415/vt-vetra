import { insertableCanvasGenerationHistoryTasks } from "@/lib/canvas/canvas-generation-history";
import { canvasNodeFailureActions } from "@/lib/canvas/canvas-node-failure-actions";
import { canvasBatchStateView, canvasNodeMediaKind, canvasNodeStateView } from "@/lib/canvas/canvas-node-state-view";
import { generationStateFromTask, type GenerationStateView } from "@/lib/generation-state-view";
import { canvasNodeUpdatedAt } from "@/lib/canvas/canvas-node-timestamps";
import { getNodeListLabel } from "@/lib/canvas/node-registry";
import { formatTaskKind, generationTaskShowsProgress, generationTaskStageLabel } from "@/lib/generation-task-display";
import type { GenerationTask } from "@/services/api/task-center";
import type { CanvasNodeData } from "@/types/canvas";

/**
 * 任务面板的数据：进行中来自后端活动任务和画布上仍在处理的节点；
 * 需处理保留结果待确认、取回/保存异常、失败和取消状态；
 * 已完成来自当前画布的生成历史，节点已不在画布上的可以放回。
 */
export type CanvasTaskBoardRunning = {
    key: string;
    task?: GenerationTask;
    node?: CanvasNodeData;
    title: string;
    kind: string;
    stage: string;
    progress: number | null;
    queued: boolean;
    startedAt?: string;
    canCancel: boolean;
};

export type CanvasTaskBoardAttention = {
    key: string;
    node?: CanvasNodeData;
    task?: GenerationTask;
    title: string;
    kind: string;
    reason: string;
    uncertain: boolean;
    canRetry: boolean;
    retryLabel: string;
    canReloadResource: boolean;
    canOpenDetails: boolean;
    updatedAt?: string;
    view: GenerationStateView;
};

export type CanvasTaskBoardCompleted = {
    key: string;
    task: GenerationTask;
    node?: CanvasNodeData;
    title: string;
    kind: string;
    finishedAt?: string;
};

export type CanvasTaskBoard = {
    running: CanvasTaskBoardRunning[];
    attention: CanvasTaskBoardAttention[];
    completed: CanvasTaskBoardCompleted[];
    completedTotal: number;
};

export function buildCanvasTaskBoard(input: {
    projectId: string;
    nodes: CanvasNodeData[];
    activeTasks: GenerationTask[];
    recentTasks?: GenerationTask[];
    completedLimit?: number;
}): CanvasTaskBoard {
    const nodeById = new Map(input.nodes.map((node) => [node.id, node]));
    const nodeViews = new Map(input.nodes.map(node => [node.id, node.metadata?.isBatchRoot && node.metadata.batchChildIds?.length ? canvasBatchStateView(node.metadata.batchChildIds.map(id => nodeById.get(id))) : canvasNodeStateView(node)]));
    const nodeByTaskId = new Map<string, CanvasNodeData>();
    for (const node of input.nodes) {
        const taskId = node.metadata?.taskId;
        if (taskId && !nodeByTaskId.has(taskId)) nodeByTaskId.set(taskId, node);
    }
    const nodeForTask = (task: GenerationTask) => nodeByTaskId.get(task.id) || (task.clientContext?.nodeId ? nodeById.get(task.clientContext.nodeId) : undefined);

    const running: CanvasTaskBoardRunning[] = [];
    const attention: CanvasTaskBoardAttention[] = [];
    const runningNodeIds = new Set<string>();
    for (const task of input.activeTasks) {
        const node = nodeForTask(task);
        if (node) runningNodeIds.add(node.id);
        const view = generationStateFromTask(task, { mediaKind: node ? canvasNodeMediaKind(node.type) : task.type === "canvas_video" ? "video" : task.type === "canvas_audio" ? "audio" : task.type === "canvas_text" ? "text" : "image" });
        if (view && view.group !== "running") {
            attention.push(node ? attentionEntry(node, view) : {
                key: `task:${task.id}`, task, title: entryTitle(undefined, task), kind: formatTaskKind(task), view,
                reason: view.description || view.title, uncertain: view.group === "attention", canRetry: false,
                retryLabel: "", canReloadResource: false, canOpenDetails: false, updatedAt: task.updatedAt,
            });
            continue;
        }
        if (!view) continue;
        running.push({
            key: `task:${task.id}`,
            task,
            node,
            title: entryTitle(node, task),
            kind: formatTaskKind(task),
            stage: generationTaskStageLabel(task),
            progress: generationTaskShowsProgress(task) ? clampProgress(task.progress) : null,
            queued: view.kind === "queued",
            startedAt: task.startedAt || task.createdAt,
            canCancel: task.status === "queued" || task.status === "running" || task.status === "succeeded",
        });
    }
    for (const node of input.nodes) {
        // 批次根节点的进度由各张子图分别列出，不重复显示。
        if (node.metadata?.status !== "loading" || runningNodeIds.has(node.id) || node.metadata?.isBatchRoot) continue;
        const view = nodeViews.get(node.id);
        if (view && view.group !== "running") continue;
        const status = (node.metadata?.taskStatus || "running") as GenerationTask["status"];
        const displayTask = { status, stage: node.metadata?.taskStage, execution: node.metadata?.taskExecution };
        running.push({
            key: `node:${node.id}`,
            node,
            title: nodeTitle(node),
            kind: getNodeListLabel(node.type),
            stage: node.metadata?.processingLabel || (node.metadata?.taskId ? generationTaskStageLabel(displayTask) : "处理中"),
            progress: node.metadata?.taskId && generationTaskShowsProgress(displayTask) ? clampProgress(node.metadata?.taskProgress) : null,
            queued: view?.kind === "queued" || status === "queued",
            startedAt: node.metadata?.taskStartedAt || node.metadata?.taskCreatedAt,
            canCancel: Boolean(node.metadata?.taskId) && (status === "queued" || status === "running" || status === "succeeded"),
        });
    }
    const ahead = (entry: CanvasTaskBoardRunning) => (entry.task?.execution || entry.node?.metadata?.taskExecution)?.ahead ?? 0;
    running.sort((left, right) => Number(left.queued) - Number(right.queued)
        || (left.queued ? ahead(left) - ahead(right) : 0)
        || timeValue(right.startedAt) - timeValue(left.startedAt));

    const failedNodes = input.nodes.filter((node) => !runningNodeIds.has(node.id) && nodeViews.get(node.id)?.group !== "running" && Boolean(nodeViews.get(node.id)));
    const failedIds = new Set(failedNodes.map((node) => node.id));
    attention.push(...failedNodes
        // 批次根节点已经汇总了失败的子图，子图不再单独列出。
        .filter((node) => !(node.metadata?.batchRootId && failedIds.has(node.metadata.batchRootId)))
        .map((node) => {
            return attentionEntry(node, nodeViews.get(node.id)!);
        })
    );
    const attentionNodeIds = new Set(attention.flatMap(entry => entry.node ? [entry.node.id] : []));
    for (let index = attention.length - 1; index >= 0; index--) {
        const rootId = attention[index].node?.metadata?.batchRootId;
        if (rootId && attentionNodeIds.has(rootId)) attention.splice(index, 1);
    }
    attention.sort((left, right) => timeValue(right.updatedAt) - timeValue(left.updatedAt));

    const insertable = insertableCanvasGenerationHistoryTasks(input.recentTasks || [], { projectId: input.projectId });
    const completed = insertable.slice(0, input.completedLimit ?? 10).map((task) => {
        const node = nodeForTask(task);
        return {
            key: `task:${task.id}`,
            task,
            node,
            title: entryTitle(node, task),
            kind: formatTaskKind(task),
            finishedAt: task.completedAt || task.updatedAt,
        };
    });

    return { running, attention, completed, completedTotal: insertable.length };
}

function attentionEntry(node: CanvasNodeData, view: GenerationStateView): CanvasTaskBoardAttention {
    const actions = canvasNodeFailureActions(node);
    return { key: `node:${node.id}`, node, title: nodeTitle(node), kind: getNodeListLabel(node.type), view,
        reason: view.description || view.title, uncertain: view.group === "attention", canRetry: view.action === "retry_failed" && Boolean(node.metadata?.isBatchRoot) || view.action === "retry" && actions.canRetry,
        retryLabel: actions.retryLabel, canReloadResource: actions.canReloadResource, canOpenDetails: actions.canOpenDetails, updatedAt: canvasNodeUpdatedAt(node) };
}

function nodeTitle(node: CanvasNodeData) {
    return node.title?.trim() || node.metadata?.workflowTitle?.trim() || getNodeListLabel(node.type);
}

function entryTitle(node: CanvasNodeData | undefined, task: GenerationTask) {
    if (node) return nodeTitle(node);
    const prompt = task.prompt?.replace(/\s+/g, " ").trim() || "";
    return prompt ? (prompt.length > 24 ? `${prompt.slice(0, 24)}…` : prompt) : formatTaskKind(task);
}

function clampProgress(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null;
}

function timeValue(value?: string) {
    const time = value ? Date.parse(value) : 0;
    return Number.isFinite(time) ? time : 0;
}
