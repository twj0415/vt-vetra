import { canonicalize } from "json-canonicalize";
import { canvasContentSnapshot, documentNode, persistedNode } from "./canvas-content";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

export type CanvasDocumentFieldChange = { path: string[]; before?: unknown; after?: unknown };

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function itemsById(value: unknown) {
    const items = new Map<string, Record<string, unknown>>();
    if (value == null) return items;
    if (!Array.isArray(value)) return null;
    for (const item of value) {
        if (!isObject(item) || typeof item.id !== "string" || !item.id || items.has(item.id)) return null;
        items.set(item.id, item);
    }
    return items;
}

export function canvasDocumentChanges(base: CanvasProject, project: CanvasProject): CanvasDocumentFieldChange[] {
    const snapshot = (value: CanvasProject) => {
        const { id: _id, createdAt: _createdAt, ...content } = canvasContentSnapshot(value, persistedNode);
        return JSON.parse(JSON.stringify(content)) as Record<string, unknown>;
    };
    const before = snapshot(base);
    const after = snapshot(project);
    const changes: CanvasDocumentFieldChange[] = [];

    function compare(path: string[], oldValue: unknown, newValue: unknown) {
        if (oldValue === newValue || canonicalize(oldValue) === canonicalize(newValue)) return;
        if (path.length < 32 && isObject(oldValue) && isObject(newValue) && !Object.hasOwn(oldValue, "") && !Object.hasOwn(newValue, "")) {
            compareFields(path, oldValue, newValue);
        } else {
            changes.push({ path, before: oldValue, after: newValue });
        }
    }

    function compareFields(path: string[], oldFields: Record<string, unknown>, newFields: Record<string, unknown>) {
        for (const key of new Set([...Object.keys(oldFields), ...Object.keys(newFields)])) {
            compare([...path, key], Object.hasOwn(oldFields, key) ? oldFields[key] : undefined, Object.hasOwn(newFields, key) ? newFields[key] : undefined);
        }
    }

    for (const key of ["nodes", "connections"]) {
        const oldItems = itemsById(before[key]);
        const newItems = itemsById(after[key]);
        if (!oldItems || !newItems) continue;
        const retained = [...oldItems.keys()].filter(id => newItems.has(id));
        const added = [...newItems.keys()].filter(id => !oldItems.has(id));
        if ([...newItems.keys()].some((id, index) => id !== (retained[index] ?? added[index - retained.length]))) continue;
        for (const id of new Set([...oldItems.keys(), ...newItems.keys()])) {
            const oldItem = oldItems.get(id);
            const newItem = newItems.get(id);
            // 删除和终态必须使用服务端保存的原值做字段校验。只跳过同一任务的进度刷新。
            if (key === "nodes" && isObject(oldItem?.metadata) && isObject(newItem?.metadata)
                && oldItem.metadata.taskId && oldItem.metadata.taskId === newItem.metadata.taskId
                && oldItem.metadata.taskStatus === newItem.metadata.taskStatus) {
                compare([key, id], documentNode(oldItem as CanvasProject["nodes"][number]), documentNode(newItem as CanvasProject["nodes"][number]));
            } else {
                compare([key, id], oldItem, newItem);
            }
        }
        delete before[key];
        delete after[key];
    }
    compareFields([], before, after);
    return changes;
}
