import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

type Change<T> = { before: T | null; after: T | null };
export type CanvasPatch = {
    canvasId: string;
    baseRevision?: number;
    revision?: number;
    updatedAt: string;
    nodes: Change<CanvasNodeData>[];
    connections: Change<CanvasConnection>[];
};

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function equal(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (record(a) && record(b)) {
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every((key) => equal(a[key], b[key]));
    }
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => equal(item, b[index]));
}

// Three-way merge: untouched local fields (e.g. a drag or prompt edit) survive.
// A concurrently changed field or a deleted node is a conflict, never an overwrite.
function mergeValue(current: unknown, before: unknown, after: unknown): unknown {
    if (equal(before, after) || equal(current, after)) return current;
    if (equal(current, before)) return after;
    if (record(current) && record(before) && record(after)) {
        const next = { ...current };
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("无效的画布增量字段");
            const value = mergeValue(current[key], before[key], after[key]);
            if (value === undefined) delete next[key];
            else next[key] = value;
        }
        return next;
    }
    throw new Error("Agent 画布增量与本地内容冲突，需要校准；已保留本地编辑");
}

// Node-level createdAt/updatedAt are stamped by the editor on load and on every
// edit; server-written nodes often carry none. They are bookkeeping, not user
// edits, so they never make a node "locally changed" or conflict on their own.
const NODE_TIMESTAMP_KEYS = ["createdAt", "updatedAt"] as const;

function withoutNodeTimestamps(value: unknown): unknown {
    if (!record(value) || !NODE_TIMESTAMP_KEYS.some((key) => key in value)) return value;
    const rest = { ...value };
    for (const key of NODE_TIMESTAMP_KEYS) delete rest[key];
    return rest;
}

function mergeNodeValue(current: unknown, before: unknown, after: unknown): unknown {
    if (!record(current)) return mergeValue(current, before, after);
    const stripped = withoutNodeTimestamps(current);
    const merged = mergeValue(stripped, withoutNodeTimestamps(before), withoutNodeTimestamps(after));
    if (merged === stripped) return current;
    if (!record(merged)) return merged;
    const next = { ...merged };
    for (const key of NODE_TIMESTAMP_KEYS) {
        const remote = record(after) ? after[key] : undefined;
        const base = record(before) ? before[key] : undefined;
        const value = remote !== undefined && !equal(remote, base) ? remote : current[key] ?? remote;
        if (value !== undefined) next[key] = value;
    }
    return next;
}

function mergeItems<T extends { id: string }>(items: T[], changes: Change<T>[], merge: typeof mergeValue = mergeValue): T[] {
    if (!changes.length) return items;
    const next = new Map(items.map((item) => [item.id, item]));
    for (const { before, after } of changes) {
        const id = after?.id || before?.id;
        if (!id || (before && after && before.id !== after.id)) throw new Error("无效的画布增量节点");
        const merged = merge(next.get(id) ?? null, before, after) as T | null;
        if (merged === null) next.delete(id);
        else next.set(id, merged);
    }
    const result = [...next.values()];
    return result.length === items.length && result.every((item, index) => item === items[index]) ? items : result;
}

function isTerminalTaskStatus(status: string | undefined): boolean {
    return status === "succeeded" || status === "failed" || status === "cancelled";
}

function reconcileGenerationPatch(change: Change<CanvasNodeData>, current: CanvasNodeData | undefined): Change<CanvasNodeData> {
    const { before, after } = change;
    if (!before || !after) return change;
    const beforeTask = before.metadata?.taskId;
    if (!beforeTask) return change;

    const afterTask = after.metadata?.taskId;
    const currentTask = current?.metadata?.taskId;
    if (currentTask !== beforeTask && currentTask !== afterTask) {
        throw new Error("画布增量冲突：生成节点已删除或绑定另一任务，不能覆盖");
    }
    if (!current || beforeTask !== afterTask) return change;

    // 本地订阅可能先于画布增量收到任务终态，回放旧进度时保留终态结果。
    if (isTerminalTaskStatus(current.metadata?.taskStatus)) {
        return isTerminalTaskStatus(after.metadata?.taskStatus) ? change : { before: current, after: current };
    }

    const metadata = { ...before.metadata };
    for (const key of ["status", "taskStatus", "taskProgress", "taskExecution", "taskStage"] as const) {
        if (!equal(metadata[key], after.metadata?.[key])) Object.assign(metadata, { [key]: current.metadata?.[key] });
    }
    return { before: { ...before, metadata }, after };
}

export function applyCanvasPatch(project: CanvasProject, patch: CanvasPatch): CanvasProject {
    if (patch.canvasId !== project.id || !Array.isArray(patch.nodes) || !Array.isArray(patch.connections)) throw new Error("画布增量不属于当前画布或格式无效");
    const byId = new Map(project.nodes.map((node) => [node.id, node]));
    const nodeChanges = patch.nodes.map((change) =>
        reconcileGenerationPatch(change, change.after ? byId.get(change.after.id) : undefined)
    );
    const nodes = mergeItems(project.nodes, nodeChanges, mergeNodeValue);
    const connections = mergeItems(project.connections, patch.connections);
    if (nodes === project.nodes && connections === project.connections) return project;
    return { ...project, nodes, connections, updatedAt: patch.updatedAt || project.updatedAt };
}

export function mergeCanvasRefreshPatch(previous: CanvasProject, incoming: CanvasProject, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const changes = <T extends { id: string }>(before: T[], after: T[]): Change<T>[] => {
        const byId = new Map(before.map((item) => [item.id, item]));
        const afterIds = new Set(after.map((item) => item.id));
        return [
            ...after.filter((item) => !equal(item, byId.get(item.id))).map((item) => ({ before: byId.get(item.id) ?? null, after: item })),
            ...before.filter((item) => !afterIds.has(item.id)).map((item) => ({ before: item, after: null })),
        ];
    };
    return applyCanvasPatch({ ...previous, nodes, connections }, {
        canvasId: previous.id,
        updatedAt: incoming.updatedAt,
        nodes: changes(previous.nodes, incoming.nodes),
        connections: changes(previous.connections, incoming.connections),
    });
}
