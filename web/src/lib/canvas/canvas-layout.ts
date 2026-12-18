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

function inReadingOrder(nodes: CanvasNodeData[], group?: CanvasNodeData | null, automatic = false) {
    // 手动摆放的同一行会有少量高低差，先按行归并，再从左向右排。
    // 自动整理按连接点居中，混合尺寸的节点再次整理时仍应识别为同一行。
    const rowY = (node: CanvasNodeData) => node.position.y + (automatic ? node.height / 2 : 0);
    const rows: CanvasNodeData[][] = [];
    for (const node of [...nodes].sort((a, b) => rowY(a) - rowY(b) || a.position.x - b.position.x)) {
        const row = rows.at(-1);
        if (row && rowY(node) - rowY(row[0]) < Math.min(row[0].height, node.height) / 2) row.push(node);
        else rows.push([node]);
    }
    const sorted = rows.flatMap((row) => row.sort((a, b) => a.position.x - b.position.x));
    // 有镜号或引用顺序的成员排在前面，其余成员沿用画布阅读顺序。
    if (group?.metadata?.workflowKind === "reference_set") {
        const order = new Map(group.metadata.referenceAssetNodeIds?.map((id, index) => [id, index]));
        sorted.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
    } else if (automatic || group?.metadata?.workflowKind === "storyboard") {
        sorted.sort((a, b) => (a.metadata?.shotIndex ?? Number.MAX_SAFE_INTEGER) - (b.metadata?.shotIndex ?? Number.MAX_SAFE_INTEGER));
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

function computeFlowColumns(nodes: CanvasNodeData[], connections: CanvasConnection[], allNodes?: CanvasNodeData[]) {
    const parents = new Map(nodes.map((node) => [node.id, new Set<string>()]));
    const outbound = new Map(nodes.map((node) => [node.id, new Set<string>()]));
    // 整组移动时，成员的外部连线决定组框的位置。组内连线和多次引用只在布局图中合并。
    const frames = new Map<string, string>();
    for (const node of allNodes ?? []) {
        if (node.parentId && parents.has(node.parentId)) frames.set(node.id, node.parentId);
    }

    for (const { fromNodeId, toNodeId } of connections) {
        const from = frames.get(fromNodeId) ?? fromNodeId;
        const to = frames.get(toNodeId) ?? toNodeId;
        if (from === to || !outbound.has(from) || !parents.has(to)) continue;
        outbound.get(from)!.add(to);
        parents.get(to)!.add(from);
    }

    // 分组和脚本可能互相引用。只在布局图中跳过回到当前路径的边，下游仍按最长路径分层。
    const path = new Set<string>();
    const finished = new Set<string>();
    for (const node of nodes) {
        if (finished.has(node.id)) continue;
        const stack = [node.id];
        while (stack.length) {
            const id = stack.pop()!;
            if (finished.has(id)) continue;
            if (path.delete(id)) {
                finished.add(id);
                continue;
            }
            path.add(id);
            stack.push(id);
            for (const target of outbound.get(id)!) {
                if (path.has(target)) {
                    outbound.get(id)!.delete(target);
                    parents.get(target)!.delete(id);
                } else if (!finished.has(target)) {
                    stack.push(target);
                }
            }
        }
    }
    const layerById = new Map<string, number>();
    for (const id of [...finished].reverse()) {
        let layer = 0;
        for (const parent of parents.get(id)!) layer = Math.max(layer, layerById.get(parent)! + 1);
        layerById.set(id, layer);
    }
    return { layerById, parents, outbound };
}

export function layoutCanvasFlow(nodes: CanvasNodeData[], connections: CanvasConnection[], spacing: CanvasArrangementSpacing = "standard") {
    if (!nodes.length) return new Map<string, Position>();
    const scale = spacingScale[spacing];
    const nodeGap = SELECTION_ROW_GAP * scale;
    const { layerById } = computeFlowColumns(nodes, connections);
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

type FlowChain = { nodes: CanvasNodeData[]; stage: number; width: number; height: number };

function buildFlowStages(nodes: CanvasNodeData[], connections: CanvasConnection[], allNodes?: CanvasNodeData[]) {
    const { layerById, parents, outbound } = computeFlowColumns(nodes, connections, allNodes);
    const byNode = new Map<string, FlowChain>();
    const chains: FlowChain[] = [];
    for (const node of nodes.sort((a, b) => layerById.get(a.id)! - layerById.get(b.id)!)) {
        const inputs = parents.get(node.id)!;
        // 每个分支独占的上游与结果一起换行。共享参考可同时连接图片和视频，放在整条链左侧。
        const exclusive = [...inputs].filter((id) => outbound.get(id)!.size === 1);
        const previous = exclusive.length === 1 ? byNode.get(exclusive[0]) : undefined;
        const chain: FlowChain = previous ?? { nodes: [], stage: 0, width: 0, height: 0 };
        if (!previous) chains.push(chain);
        for (const id of inputs) {
            const source = byNode.get(id)!;
            if (source !== chain) chain.stage = Math.max(chain.stage, source.stage + 1);
        }
        chain.width += (chain.nodes.length ? FLOW_COLUMN_GAP : 0) + node.width;
        chain.height = Math.max(chain.height, node.height);
        chain.nodes.push(node);
        byNode.set(node.id, chain);
    }
    const stages: FlowChain[][] = [];
    for (const chain of chains) (stages[chain.stage] ??= []).push(chain);
    return stages;
}

function packFlowStage(chains: FlowChain[], columns: number) {
    const gap = chains.some((chain) => chain.nodes.length > 1) ? 2 * SELECTION_COLUMN_GAP : SELECTION_COLUMN_GAP;
    const rows = [];
    let width = 0;
    let height = 0;
    for (let start = 0; start < chains.length; start += columns) {
        const row = chains.slice(start, start + columns);
        const rowWidth = row.reduce((sum, chain) => sum + chain.width, 0) + (row.length - 1) * gap;
        const rowHeight = Math.max(...row.map((chain) => chain.height));
        width = Math.max(width, rowWidth);
        height += rowHeight + (start ? SELECTION_ROW_GAP : 0);
        rows.push({ chains: row, height: rowHeight });
    }
    return { chains, gap, rows, width, height };
}

function fitFlowStages(stages: FlowChain[][], view?: CanvasBounds) {
    const aspect = view ? Math.min(3, Math.max(1.5, (view.right - view.left) / (view.bottom - view.top))) : 16 / 9;
    const packed = stages.map((chains) => packFlowStage(chains, 1));
    let best = packed.slice();
    let bestScore = Infinity;
    // 从最高的一列开始横向展开。按整幅画布试排，避免每个阶段各自铺满视口。
    while (true) {
        const width = packed.reduce((sum, stage) => sum + stage.width, 0) + (packed.length - 1) * FLOW_COLUMN_GAP;
        const height = Math.max(...packed.map((stage) => stage.height));
        const score = Math.max(width / aspect, height) * Math.max(1, height / width);
        if (score <= bestScore) {
            bestScore = score;
            best = packed.slice();
        }
        if (width >= height * aspect) break;
        const index = packed.findIndex((stage) => stage.height === height && stage.rows.length > 1);
        if (index < 0) break;
        const { chains, rows } = packed[index];
        packed[index] = packFlowStage(chains, Math.ceil(chains.length / (rows.length - 1)));
    }
    return best;
}

export function layoutCanvasAuto(nodes: CanvasNodeData[], connections: CanvasConnection[], options: {
    view?: CanvasBounds;
    group?: CanvasNodeData;
    allNodes?: CanvasNodeData[];
} = {}) {
    const candidates = nodes.filter((node) => !node.metadata?.locked);
    const result = new Map<string, Position>();
    if (candidates.length < 2) return result;
    const stages = buildFlowStages(candidates, connections, options.allNodes);
    const ordered = stages.map((chains) => {
        const byHead = new Map(chains.map((chain) => [chain.nodes[0], chain]));
        return inReadingOrder([...byHead.keys()], options.group, true).map((head) => byHead.get(head)!);
    });
    const packed = fitFlowStages(ordered, options.view);
    const height = Math.max(...packed.map((stage) => stage.height));
    const top = Math.min(...candidates.map((node) => node.position.y));
    let left = Math.min(...candidates.map((node) => node.position.x));
    for (const stage of packed) {
        let y = top + (height - stage.height) / 2;
        for (const row of stage.rows) {
            let x = left;
            for (const chain of row.chains) {
                for (const node of chain.nodes) {
                    result.set(node.id, { x, y: y + (row.height - node.height) / 2 });
                    x += node.width + FLOW_COLUMN_GAP;
                }
                x += stage.gap - FLOW_COLUMN_GAP;
            }
            y += row.height + SELECTION_ROW_GAP;
        }
        left += stage.width + FLOW_COLUMN_GAP;
    }
    return result;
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
