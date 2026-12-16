import { nanoid } from "nanoid";

import { storyboardAssetRoleForNode } from "@/lib/canvas/canvas-storyboard-assets";
import { buildOrderedCanvasResourceReferences, canvasResourceMentionToken } from "@/lib/canvas/canvas-resource-references";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type StoryboardAssetBinding, type StoryboardRow } from "@/types/canvas";

export function storyboardRowReferenceNodeIds(
    scriptNode: CanvasNodeData,
    row: StoryboardRow,
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
    includeFirstFrame: boolean,
    targetNodeId?: string,
) {
    const characterAssetIds = new Set((row.characters || []).map((character) => character.characterAssetId).filter((assetId): assetId is string => Boolean(assetId)));
    const characterNodeIds = nodes
        .filter((node) => node.metadata?.workflowKind === "character" && Boolean(node.metadata.characterAssetId) && characterAssetIds.has(node.metadata.characterAssetId!))
        .map((node) => node.id);
    const referenceIds = new Set([
        ...(scriptNode.metadata?.storyboard?.referenceNodeIds || []),
        ...(row.assetBindings || []).map((binding) => binding.nodeId),
        ...characterNodeIds,
        ...connections.filter((connection) => connection.toNodeId === scriptNode.id && connection.toHandleId === `row:${row.id}`).map((connection) => connection.fromNodeId),
        ...(targetNodeId ? connections.filter((connection) => !connection.relation && connection.toNodeId === targetNodeId).map((connection) => connection.fromNodeId) : []),
        ...(includeFirstFrame && row.imageNodeId ? [row.imageNodeId] : []),
    ]);
    if (!includeFirstFrame && row.imageNodeId) referenceIds.delete(row.imageNodeId);
    referenceIds.delete(scriptNode.id);
    return Array.from(referenceIds).filter((nodeId) => nodes.some((node) => node.id === nodeId));
}

export function storyboardComposerContent(prompt: string, referenceNodeIds: string[], nodes: CanvasNodeData[]) {
    const referenceIds = Array.from(new Set(referenceNodeIds));
    const referenceNodes = referenceIds.flatMap((nodeId) => {
        const node = nodes.find((candidate) => candidate.id === nodeId);
        return node ? [node] : [];
    });
    const mentions = buildOrderedCanvasResourceReferences(referenceNodes).map(canvasResourceMentionToken);
    return mentions.length ? [`参考资产：${mentions.join(" ")}`, prompt.trim()].filter(Boolean).join("\n") : prompt.trim();
}

export function findStoryboardAssetReferences(assetNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const asset = nodes.find(node => node.id === assetNodeId);
    if (!asset) return [];
    const assetConnections = connections.filter(connection => connection.fromNodeId === assetNodeId);
    return nodes.flatMap(script => (script.metadata?.storyboard?.rows ?? []).flatMap(row => {
        const linked = storyboardRowReferenceNodeIds(script, row, [asset], assetConnections, true).length > 0
            || row.characters?.some(character => character.characterImageNodeId === assetNodeId);
        const linkedToOutput = assetConnections.some(connection =>
            (connection.toNodeId === row.imageNodeId || connection.toNodeId === row.videoNodeId)
            && (!connection.relation || (connection.relation === "storyboard-asset-reference" && connection.storyboardRowId === row.id)));
        return linked || linkedToOutput
            ? [{ nodeId: script.id, rowId: row.id, scriptTitle: script.title || "分镜脚本", shotNumber: row.shotNumber }]
            : [];
    }));
}

export function reconcileStoryboardTargetConnections(
    connections: CanvasConnection[],
    scriptNode: CanvasNodeData,
    row: StoryboardRow,
    targetNodeId: string,
    referenceNodeIds: string[],
) {
    const desired = new Set(referenceNodeIds.filter((nodeId) => nodeId !== targetNodeId && nodeId !== scriptNode.id));
    const next = connections.filter((connection) => {
        if (connection.storyboardRowId !== row.id || connection.toNodeId !== targetNodeId) return true;
        if (connection.relation === "storyboard-output") return connection.fromNodeId === scriptNode.id;
        if (connection.relation === "storyboard-asset-reference") return desired.has(connection.fromNodeId);
        return true;
    });
    if (!next.some((connection) => connection.fromNodeId === scriptNode.id && connection.toNodeId === targetNodeId && connection.fromHandleId === `row:${row.id}`)) {
        next.push({ id: nanoid(), fromNodeId: scriptNode.id, toNodeId: targetNodeId, fromHandleId: `row:${row.id}`, relation: "storyboard-output", storyboardRowId: row.id });
    }
    desired.forEach((fromNodeId) => {
        if (!next.some((connection) => connection.fromNodeId === fromNodeId && connection.toNodeId === targetNodeId)) {
            next.push({ id: nanoid(), fromNodeId, toNodeId: targetNodeId, relation: "storyboard-asset-reference", storyboardRowId: row.id });
        }
    });
    return next;
}

export function storyboardOutputError(rows: StoryboardRow[], nodes: CanvasNodeData[]) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const videos = new Set<string>();
    for (const row of rows) {
        if (row.imageNodeId && byId.get(row.imageNodeId)?.type !== CanvasNodeType.Image) return `第 ${row.shotNumber} 镜配图已失效，请重新选择`;
        if (!row.videoNodeId) continue;
        if (byId.get(row.videoNodeId)?.type !== CanvasNodeType.Video) return `第 ${row.shotNumber} 镜视频已失效，请重新选择`;
        if (videos.has(row.videoNodeId)) return `第 ${row.shotNumber} 镜的视频已关联到其他镜头`;
        videos.add(row.videoNodeId);
    }
    return "";
}

export function reconcileStoryboardRows(connections: CanvasConnection[], script: CanvasNodeData, rows: StoryboardRow[]) {
    const previous = new Map(script.metadata?.storyboard?.rows.map(row => [row.id, row]));
    const desired = new Map(rows.map(row => [row.id, row]));
    const next = connections.filter(edge => {
        const output = edge.fromNodeId === script.id;
        const input = edge.toNodeId === script.id;
        if (!output && !input && edge.relation !== "storyboard-asset-reference") return true;
        const handle = output ? edge.fromHandleId : input ? edge.toHandleId : undefined;
        const id = handle?.startsWith("row:") ? handle.slice(4) : edge.storyboardRowId;
        if (!id) return true;
        const old = previous.get(id);
        if (!old) return true;
        const row = desired.get(id);
        if (input) return Boolean(row);
        if (old.imageNodeId === edge.toNodeId) return row?.imageNodeId === edge.toNodeId;
        if (old.videoNodeId === edge.toNodeId) return row?.videoNodeId === edge.toNodeId;
        return !output || Boolean(row);
    });
    for (const row of rows) {
        const old = previous.get(row.id);
        for (const field of ["imageNodeId", "videoNodeId"] as const) {
            const id = row[field];
            if (!id || old?.[field] === id) continue;
            next.push({ id: nanoid(), fromNodeId: script.id, toNodeId: id, fromHandleId: `row:${row.id}`, relation: "storyboard-output", storyboardRowId: row.id });
        }
    }
    return next;
}

export function disconnectStoryboardEdge(nodes: CanvasNodeData[], connections: CanvasConnection[], edge: CanvasConnection) {
    const output = edge.fromHandleId?.startsWith("row:");
    const handle = output ? edge.fromHandleId : edge.toHandleId;
    if (!handle || (!handle.startsWith("row:") && handle !== "storyboard:context")) return { nodes, connections };
    const script = nodes.find(node => node.id === (output ? edge.fromNodeId : edge.toNodeId) && node.type === CanvasNodeType.Script);
    const board = script?.metadata?.storyboard;
    if (!script || !board) return { nodes, connections };
    const rows = board.rows.map(row => {
        if (handle !== `row:${row.id}`) return row;
        if (!output) return { ...row, assetBindings: row.assetBindings?.filter(binding => binding.nodeId !== edge.fromNodeId) };
        if (row.imageNodeId === edge.toNodeId) return { ...row, imageNodeId: undefined };
        if (row.videoNodeId === edge.toNodeId) return { ...row, videoNodeId: undefined };
        return row;
    });
    const referenceNodeIds = handle === "storyboard:context" ? board.referenceNodeIds.filter(id => id !== edge.fromNodeId) : board.referenceNodeIds;
    const storyboard = { ...board, rows, referenceNodeIds };
    return {
        nodes: nodes.map(node => node === script ? { ...node, metadata: { ...node.metadata, storyboard } } : node),
        connections: output ? reconcileStoryboardRows(connections, script, rows) : connections,
    };
}

export function bindingForConnectedNode(node: CanvasNodeData): StoryboardAssetBinding | null {
    const role = storyboardAssetRoleForNode(node);
    return role ? { nodeId: node.id, role, priority: defaultRolePriority(role) } : null;
}

export function isStoryboardPreviewAsset(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Drawing || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio || node.metadata?.workflowKind === "character";
}

function defaultRolePriority(role: StoryboardAssetBinding["role"]) {
    if (role === "character") return 100;
    if (role === "environment") return 90;
    if (role === "prop" || role === "weapon" || role === "wardrobe") return 80;
    if (role === "motion" || role === "audio") return 70;
    return 60;
}
