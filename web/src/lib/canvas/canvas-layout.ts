import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";
import { FRAME_PADDING, GROUP_MEMBER_TITLE_SPACE, fitFrameToChildren, getFrameChildren, isFrameNode } from "./canvas-frame";
import { CANVAS_NODE_GAP, findAvailableGenerationGroupPosition, findVisibleNodePosition } from "./canvas-generation-layout";
import { getCanvasNodesBounds, type CanvasBounds } from "./canvas-viewport";

export type CanvasLayoutMode = "row" | "column" | "grid";
export type CanvasArrangementMode = CanvasLayoutMode | "flow";
export type CanvasArrangementSpacing = "compact" | "standard" | "wide";
const spacingScale = { compact: 0.75, standard: 1, wide: 1.5 };
export type CanvasLayoutLane = "text" | "image" | "video" | "audio";

const FLOW_COLUMN_GAP = 120;
const LANE_GAP = 96;
// 标准列距容纳两侧连接点，行距包括上一行图片与下一行外置标题之间的空隙。
const SELECTION_COLUMN_GAP = CANVAS_NODE_GAP;
const SELECTION_ROW_GAP = GROUP_MEMBER_TITLE_SPACE + FRAME_PADDING;
const LANE_ORDER: CanvasLayoutLane[] = ["text", "image", "video", "audio"];

function compareCanvasPosition(a: CanvasNodeData, b: CanvasNodeData) {
    return a.position.y - b.position.y || a.position.x - b.position.x;
}

function inReadingOrder(nodes: CanvasNodeData[], group?: CanvasNodeData | null) {
    // 手动摆放的同一行会有少量高低差，先按行归并，再从左向右排。
    const rows: CanvasNodeData[][] = [];
    for (const node of [...nodes].sort(compareCanvasPosition)) {
        const row = rows.at(-1);
        if (row && node.position.y - row[0].position.y < Math.min(row[0].height, node.height) / 2) row.push(node);
        else rows.push([node]);
    }
    const sorted = rows.flatMap((row) => row.sort((a, b) => a.position.x - b.position.x));
    // 有镜号或引用顺序的成员排在前面，其余成员沿用画布阅读顺序。
    if (group?.metadata?.workflowKind === "storyboard") {
        sorted.sort((a, b) => (a.metadata?.shotIndex ?? Number.MAX_SAFE_INTEGER) - (b.metadata?.shotIndex ?? Number.MAX_SAFE_INTEGER));
    } else if (group?.metadata?.workflowKind === "reference_set") {
        const order = new Map(group.metadata.referenceAssetNodeIds?.map((id, index) => [id, index]));
        sorted.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
    }
    return sorted;
}

function gridColumns(count: number) {
    return Math.ceil(Math.sqrt(count));
}

// 仅用于新建批次。按插入顺序试排，选择在可用视野内能显示得最大的一种行列数。
export function placeCanvasBatch(items: CanvasNodeData[], obstacles: CanvasNodeData[], center: Position, view?: CanvasBounds) {
    const aspect = view ? Math.min(3, Math.max(0.5, (view.right - view.left) / (view.bottom - view.top))) : 1.6;
    function pack(columns: number, origin?: Position) {
        let x = 0, y = 0, width = 0, height = 0;
        items.forEach((node, index) => {
            if (index && index % columns === 0) {
                x = 0;
                y = height + SELECTION_ROW_GAP;
            }
            if (origin) node.position = { x: origin.x + x, y: origin.y + y };
            width = Math.max(width, x + node.width);
            height = Math.max(height, y + node.height);
            x += node.width + SELECTION_COLUMN_GAP;
        });
        return { width, height };
    }
    let columns = 1;
    let best = Infinity;
    for (let count = 1; count <= items.length; count++) {
        const { width, height } = pack(count);
        const score = Math.max(width / aspect, height);
        if (score < best) {
            best = score;
            columns = count;
        }
    }
    const size = pack(columns);
    const preferred = { x: center.x - size.width / 2, y: center.y - size.height / 2 };
    pack(columns, findVisibleNodePosition(obstacles, preferred, size, view));
}

export function layoutCanvasNodes(nodes: CanvasNodeData[], mode: CanvasLayoutMode, spacing: CanvasArrangementSpacing = "standard", group?: CanvasNodeData | null) {
    const columnGap = SELECTION_COLUMN_GAP * spacingScale[spacing];
    const rowGap = SELECTION_ROW_GAP * spacingScale[spacing];
    const sorted = inReadingOrder(nodes, group);
    const left = Math.min(...sorted.map((node) => node.position.x));
    const top = Math.min(...sorted.map((node) => node.position.y));
    const result = new Map<string, Position>();

    if (mode === "row") {
        let x = left;
        sorted.forEach((node) => {
            result.set(node.id, { x, y: top });
            x += node.width + columnGap;
        });
        return result;
    }

    if (mode === "column") {
        let y = top;
        sorted.forEach((node) => {
            result.set(node.id, { x: left, y });
            y += node.height + rowGap;
        });
        return result;
    }

    const columns = gridColumns(sorted.length);
    const cellWidth = Math.max(...sorted.map((node) => node.width)) + columnGap;
    const cellHeight = Math.max(...sorted.map((node) => node.height)) + rowGap;
    sorted.forEach((node, index) => result.set(node.id, { x: left + (index % columns) * cellWidth, y: top + Math.floor(index / columns) * cellHeight }));
    return result;
}

export function applyCanvasArrangement(nodes: CanvasNodeData[], positions: Map<string, Position>, group?: CanvasNodeData, placement: "rearrange" | "create" = "rearrange") {
    const targets = nodes.filter((node) => positions.has(node.id));
    const arranged = targets.map((node) => ({ ...node, position: positions.get(node.id)! }));
    const bounds = getCanvasNodesBounds(group && arranged.length ? [fitFrameToChildren(group, arranged)] : arranged);
    if (!bounds) return nodes;
    const parents = new Set(targets.map((node) => node.parentId).filter(Boolean));
    const collapsedParents = new Set(nodes.filter((node) => node.metadata?.frame?.collapsed || (node.metadata?.isBatchRoot && !node.metadata.imageBatchExpanded)).map((node) => node.id));
    const obstacles = nodes.filter((node) => {
        if (positions.has(node.id) || parents.has(node.id)) return false;
        if (node.parentId && (positions.has(node.parentId) || collapsedParents.has(node.parentId))) return false;
        return !node.metadata?.batchRootId || !collapsedParents.has(node.metadata.batchRootId);
    });
    const size = { width: bounds.right - bounds.left, height: bounds.bottom - bounds.top };
    // 组框已包含组名和边距。重排以原框左上角为锚点，只有实际相交才就近挪动。
    const origin = group && placement === "rearrange"
        ? findAvailableGenerationGroupPosition(obstacles, group.position, size, { side: "any", gap: 0 })
        : findVisibleNodePosition(obstacles, { x: bounds.left, y: bounds.top }, size);
    const dx = origin.x - bounds.left;
    const dy = origin.y - bounds.top;
    const offsets = new Map<string, Position>();
    for (const node of targets) {
        const position = positions.get(node.id)!;
        offsets.set(node.id, { x: position.x - node.position.x + dx, y: position.y - node.position.y + dy });
    }
    // 子节点采用画布绝对坐标。移动整个组时，折叠的成员也要跟随。
    const moved = nodes.map((node) => {
        const offset = offsets.get(node.id) ?? (node.parentId && offsets.get(node.parentId));
        if (!offset) return node;
        return { ...node, position: { x: node.position.x + offset.x, y: node.position.y + offset.y } };
    });
    return moved.map((node) => {
        if (!parents.has(node.id) || !isFrameNode(node)) return node;
        return fitFrameToChildren(node, getFrameChildren(node.id, moved), node.id !== group?.id);
    });
}

function computeFlowColumns(nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const inbound = new Map(nodes.map((node) => [node.id, 0]));
    const outbound = new Map(nodes.map((node) => [node.id, [] as string[]]));

    for (const { fromNodeId, toNodeId } of connections) {
        const successors = outbound.get(fromNodeId);
        const degree = inbound.get(toNodeId);
        if (!successors || degree === undefined) continue;
        successors.push(toNodeId);
        inbound.set(toNodeId, degree + 1);
    }

    // 按入度推进，把每个节点放到它的最长前置路径所在列。剩余的环保留已知列。
    const queue = nodes.filter((node) => !inbound.get(node.id)).map((node) => node.id);
    const layerById = new Map<string, number>();
    queue.forEach((id) => layerById.set(id, 0));
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const id = queue[cursor];
        const layer = layerById.get(id) || 0;
        for (const target of outbound.get(id) || []) {
            layerById.set(target, Math.max(layerById.get(target) || 0, layer + 1));
            const remaining = (inbound.get(target) || 1) - 1;
            inbound.set(target, remaining);
            if (remaining === 0) queue.push(target);
        }
    }
    nodes.forEach((node) => {
        if (!layerById.has(node.id)) layerById.set(node.id, 0);
    });
    return layerById;
}

export function layoutCanvasFlow(nodes: CanvasNodeData[], connections: CanvasConnection[], spacing: CanvasArrangementSpacing = "standard") {
    if (!nodes.length) return new Map<string, Position>();
    const scale = spacingScale[spacing];
    const nodeGap = SELECTION_ROW_GAP * scale;
    const layerById = computeFlowColumns(nodes, connections);
    const left = Math.min(...nodes.map((node) => node.position.x));
    const top = Math.min(...nodes.map((node) => node.position.y));
    const result = new Map<string, Position>();
    const layers = [...new Set(layerById.values())].sort((a, b) => a - b);
    const layerX = new Map<number, number>();
    let x = left;
    layers.forEach((layer) => {
        const layerNodes = nodes.filter((node) => layerById.get(node.id) === layer);
        layerX.set(layer, x);
        x += Math.max(...layerNodes.map((node) => node.width)) + FLOW_COLUMN_GAP * scale;
    });

    let laneTop = top;
    LANE_ORDER.forEach((lane) => {
        const laneNodes = nodes.filter((node) => canvasLayoutLane(node) === lane);
        if (!laneNodes.length) return;
        const stacks = new Map<number, CanvasNodeData[]>();
        for (const node of laneNodes) {
            const layer = layerById.get(node.id) || 0;
            const stack = stacks.get(layer);
            if (stack) stack.push(node);
            else stacks.set(layer, [node]);
        }
        let laneHeight = 0;
        stacks.forEach((stack) => {
            const height = stack.reduce((sum, node) => sum + node.height, 0) + Math.max(0, stack.length - 1) * nodeGap;
            laneHeight = Math.max(laneHeight, height);
        });
        stacks.forEach((stack, layer) => {
            let y = laneTop;
            stack.sort(compareCanvasPosition).forEach((node) => {
                result.set(node.id, { x: layerX.get(layer) ?? left, y });
                y += node.height + nodeGap;
            });
        });
        laneTop += laneHeight + LANE_GAP * scale;
    });
    return result;
}

export function layoutCanvasSelection(nodes: CanvasNodeData[], connections: CanvasConnection[], mode: CanvasArrangementMode, spacing: CanvasArrangementSpacing, group?: CanvasNodeData | null) {
    return mode === "flow" ? layoutCanvasFlow(nodes, connections, spacing) : layoutCanvasNodes(nodes, mode, spacing, group);
}

export function layoutCanvasNodesByMediaType(nodes: CanvasNodeData[]) {
    if (!nodes.length) return new Map<string, Position>();
    const left = Math.min(...nodes.map((node) => node.position.x));
    const top = Math.min(...nodes.map((node) => node.position.y));
    const result = new Map<string, Position>();
    let laneTop = top;

    LANE_ORDER.forEach((lane) => {
        const laneNodes = nodes.filter((node) => canvasLayoutLane(node) === lane).sort(compareCanvasPosition);
        if (!laneNodes.length) return;
        const columns = gridColumns(laneNodes.length);
        const cellWidth = Math.max(...laneNodes.map((node) => node.width)) + SELECTION_COLUMN_GAP;
        const cellHeight = Math.max(...laneNodes.map((node) => node.height)) + SELECTION_ROW_GAP;
        laneNodes.forEach((node, index) => {
            result.set(node.id, {
                x: left + (index % columns) * cellWidth,
                y: laneTop + Math.floor(index / columns) * cellHeight,
            });
        });
        laneTop += Math.ceil(laneNodes.length / columns) * cellHeight - SELECTION_ROW_GAP + LANE_GAP;
    });
    return result;
}

export function layoutCanvasAuto(nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const candidates = nodes.filter((node) => !node.metadata?.locked);
    if (candidates.length < 2) return new Map<string, Position>();
    const candidateIds = new Set(candidates.map((node) => node.id));
    const hasConnections = connections.some((connection) => candidateIds.has(connection.fromNodeId) && candidateIds.has(connection.toNodeId));
    return hasConnections ? layoutCanvasFlow(candidates, connections) : layoutCanvasNodesByMediaType(candidates);
}

export const CANVAS_SPREAD_SCALE = 1.4;
export const CANVAS_SPREAD_MIN_GAP = 56;

/**
 * 保持选区里节点的相对占位，只把彼此间距拉开。
 * 先按选区左上角等比展开，再把仍然过近的盒子沿原有主方向推开，最后把整组钉回原来的左上角。
 */
export function spreadCanvasNodes(nodes: CanvasNodeData[], options?: { scale?: number; minGap?: number }) {
    const result = new Map<string, Position>();
    if (nodes.length < 2) return result;

    const scale = options?.scale ?? CANVAS_SPREAD_SCALE;
    const minGap = options?.minGap ?? CANVAS_SPREAD_MIN_GAP;
    const originX = Math.min(...nodes.map((node) => node.position.x));
    const originY = Math.min(...nodes.map((node) => node.position.y));
    const items = nodes.map((node) => ({
        id: node.id,
        width: node.width,
        height: node.height,
        x: originX + (node.position.x - originX) * scale,
        y: originY + (node.position.y - originY) * scale,
    }));

    for (let pass = 0; pass < 12; pass++) {
        let moved = false;
        for (let i = 0; i < items.length; i++) {
            for (let j = i + 1; j < items.length; j++) {
                const first = items[i]!;
                const second = items[j]!;
                const overlapX = Math.min(first.x + first.width + minGap, second.x + second.width + minGap) - Math.max(first.x, second.x);
                const overlapY = Math.min(first.y + first.height + minGap, second.y + second.height + minGap) - Math.max(first.y, second.y);
                if (overlapX <= 0 || overlapY <= 0) continue;

                const centerDx = first.x + first.width / 2 - (second.x + second.width / 2);
                const centerDy = first.y + first.height / 2 - (second.y + second.height / 2);
                if (Math.abs(centerDx) >= Math.abs(centerDy)) {
                    const direction = centerDx === 0 ? (first.id < second.id ? 1 : -1) : centerDx > 0 ? 1 : -1;
                    const push = overlapX / 2;
                    first.x += direction * push;
                    second.x -= direction * push;
                } else {
                    const direction = centerDy === 0 ? (first.id < second.id ? 1 : -1) : centerDy > 0 ? 1 : -1;
                    const push = overlapY / 2;
                    first.y += direction * push;
                    second.y -= direction * push;
                }
                moved = true;
            }
        }
        if (!moved) break;
    }

    const nextOriginX = Math.min(...items.map((item) => item.x));
    const nextOriginY = Math.min(...items.map((item) => item.y));
    const deltaX = originX - nextOriginX;
    const deltaY = originY - nextOriginY;
    items.forEach((item) => result.set(item.id, { x: item.x + deltaX, y: item.y + deltaY }));
    return result;
}

export function canvasLayoutLane(node: CanvasNodeData): CanvasLayoutLane {
    if (node.type === CanvasNodeType.Video) return "video";
    if (node.type === CanvasNodeType.Audio) return "audio";
    if (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Drawing || node.type === CanvasNodeType.Panorama || node.type === CanvasNodeType.Compare || node.type === CanvasNodeType.ColorGrade) return "image";
    return "text";
}

export function nextCanvasVersionLabel(rootId: string, nodes: CanvasNodeData[]) {
    const labels = nodes
        .filter((node) => (node.metadata?.versionOfNodeId || node.id) === rootId)
        .map((node) => node.metadata?.versionLabel)
        .filter((label): label is string => Boolean(label));
    if (!labels.length) return "B";
    const highest = Math.max(...labels.map((label) => label.charCodeAt(0)), "A".charCodeAt(0));
    return String.fromCharCode(Math.min("Z".charCodeAt(0), highest + 1));
}
