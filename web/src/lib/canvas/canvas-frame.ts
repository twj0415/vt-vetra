import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";
import { buildCanvasSpatialIndex, canvasNodeBounds, type CanvasSpatialIndex } from "@/lib/canvas/canvas-spatial-index";
import { getCanvasNodesBounds } from "./canvas-viewport";

export const FRAME_HEADER_HEIGHT = 36;
export const FRAME_PADDING = 24;
// 组名与外置节点标题在远景下最多放大到 2 倍，另留 8 个单位分隔两行文字。
export const GROUP_MEMBER_TITLE_SPACE = 2 * 24;
export const GROUP_TOP_INSET = 2 * FRAME_HEADER_HEIGHT + GROUP_MEMBER_TITLE_SPACE + 8;
export const FRAME_COLLAPSED_WIDTH = 240;
export const FRAME_COLLAPSED_HEIGHT = 144;
export const FOLDER_COLLAPSED_WIDTH = 360;
export const FOLDER_COLLAPSED_HEIGHT = 280;

export function isFrameNode(node?: CanvasNodeData | null): node is CanvasNodeData & { type: CanvasNodeType.Frame } {
    return node?.type === CanvasNodeType.Frame;
}

export function isCanvasFolderNode(node?: CanvasNodeData | null) {
    return isFrameNode(node) && Boolean(node.metadata?.folder);
}

// 分镜和引用标记决定成员的排列顺序，选中、编辑和解组共用同一套分组规则。
export function isCanvasGroup(node?: CanvasNodeData | null) {
    if (!isFrameNode(node) || node.metadata?.folder) return false;
    const kind = node.metadata?.workflowKind;
    return !kind || kind === "storyboard" || kind === "reference_set";
}

export function fitFrameToChildren(frame: CanvasNodeData, children: CanvasNodeData[], expandOnly = false): CanvasNodeData {
    const bounds = getCanvasNodesBounds(children);
    if (!bounds) return frame;
    let x = bounds.left - FRAME_PADDING;
    let y = bounds.top - (isCanvasGroup(frame) ? GROUP_TOP_INSET : FRAME_HEADER_HEIGHT + FRAME_PADDING);
    let right = bounds.right + FRAME_PADDING;
    let bottom = bounds.bottom + FRAME_PADDING;
    if (expandOnly) {
        x = Math.min(x, frame.position.x);
        y = Math.min(y, frame.position.y);
        right = Math.max(right, frame.position.x + frame.width);
        bottom = Math.max(bottom, frame.position.y + frame.height);
    }
    const width = right - x;
    const height = bottom - y;
    return {
        ...frame, position: { x, y }, width, height,
        metadata: {
            ...frame.metadata,
            frame: { ...frame.metadata?.frame, collapsed: false, expandedWidth: width, expandedHeight: height },
        },
    };
}

export function canFrameContain(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Text || node.type === CanvasNodeType.Drawing || node.type === CanvasNodeType.Script || node.type === CanvasNodeType.Video;
}

export function canFolderContain(node: CanvasNodeData) {
    return node.type !== CanvasNodeType.Frame;
}

export function canLinkedFolderArchive(node: CanvasNodeData) {
    return (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio || node.type === CanvasNodeType.Text) && Boolean(node.metadata?.assetId || node.metadata?.content?.trim());
}

function frameChildFilter(frame: CanvasNodeData) {
    if (frame.metadata?.folder?.assetFolderId) return canLinkedFolderArchive;
    return isCanvasFolderNode(frame) || isCanvasGroup(frame) ? canFolderContain : canFrameContain;
}

export function getFrameChildren(frameId: string, nodes: CanvasNodeData[]) {
    return nodes.filter((node) => node.parentId === frameId);
}

export function getFrameChildIds(frameId: string, nodes: CanvasNodeData[]) {
    return new Set(getFrameChildren(frameId, nodes).map((node) => node.id));
}

export function withFrameParent(node: CanvasNodeData, frame?: CanvasNodeData | null): CanvasNodeData {
    const parentId = frame?.id;
    const referenceSetId = frame?.metadata?.workflowKind === "reference_set" ? parentId : undefined;
    if (node.parentId === parentId && node.metadata?.referenceSetId === referenceSetId) return node;
    const metadata = node.metadata?.referenceSetId === referenceSetId ? node.metadata : { ...node.metadata, referenceSetId };
    return { ...node, parentId, metadata };
}

export function removeReferenceGroupMembers(node: CanvasNodeData, ids: ReadonlySet<string>): CanvasNodeData {
    if (!isFrameNode(node) || node.metadata?.workflowKind !== "reference_set") return node;
    const order = node.metadata.referenceAssetNodeIds;
    if (!order?.some((id) => ids.has(id))) return node;
    return { ...node, metadata: { ...node.metadata, referenceAssetNodeIds: order.filter((id) => !ids.has(id)) } };
}

export function getCollapsedParentFrame(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    if (!node.parentId) return null;
    const frame = nodes.find((item) => item.id === node.parentId && isFrameNode(item));
    return frame?.metadata?.frame?.collapsed ? frame : null;
}

export function isNodeHiddenByCollapsedFrame(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    return Boolean(getCollapsedParentFrame(node, nodes));
}

export function findFrameDropTarget(nodes: CanvasNodeData[], draggedNodeIds: Set<string>) {
    const dragged = nodes.filter((node) => draggedNodeIds.has(node.id));
    if (!dragged.length) return null;

    return (
        [...nodes]
            .reverse()
            .find((frame) => isValidFrameDropTarget(frame, dragged, draggedNodeIds))?.id || null
    );
}

export type CanvasFrameDropIndex = CanvasSpatialIndex<CanvasNodeData>;

export function buildCanvasFrameDropIndex(nodes: CanvasNodeData[]): CanvasFrameDropIndex {
    return buildCanvasSpatialIndex(nodes.filter(isFrameNode).map((node) => ({ id: node.id, bounds: canvasNodeBounds(node), value: node })));
}

/** Finds a drop target using the drag preview offset without rebuilding all node positions. */
export function findFrameDropTargetFromIndex(index: CanvasFrameDropIndex, draggedNodes: CanvasNodeData[], draggedNodeIds: Set<string>, offset: Position) {
    if (!draggedNodes.length) return null;
    const centers = draggedNodes.map((node) => ({ x: node.position.x + offset.x + node.width / 2, y: node.position.y + offset.y + node.height / 2 }));
    const left = Math.min(...centers.map((center) => center.x)) - 0.01;
    const top = Math.min(...centers.map((center) => center.y)) - 0.01;
    const right = Math.max(...centers.map((center) => center.x)) + 0.01;
    const bottom = Math.max(...centers.map((center) => center.y)) + 0.01;
    return [...index.query({ left, top, right, bottom })]
        .reverse()
        .find((frame) => isValidFrameDropTarget(frame, draggedNodes, draggedNodeIds, offset))?.id || null;
}

function isValidFrameDropTarget(frame: CanvasNodeData, dragged: CanvasNodeData[], draggedNodeIds: Set<string>, offset: Position = { x: 0, y: 0 }) {
    if (!isFrameNode(frame) || (frame.metadata?.frame?.collapsed && !isCanvasFolderNode(frame)) || draggedNodeIds.has(frame.id)) return false;
    if (!dragged.every(frameChildFilter(frame))) return false;
    const left = frame.position.x;
    const top = frame.position.y + (isCanvasFolderNode(frame) && frame.metadata?.frame?.collapsed ? 0 : FRAME_HEADER_HEIGHT);
    const right = frame.position.x + frame.width;
    const bottom = frame.position.y + frame.height;
    return dragged.every((node) => {
        const centerX = node.position.x + offset.x + node.width / 2;
        const centerY = node.position.y + offset.y + node.height / 2;
        return centerX >= left && centerX <= right && centerY >= top && centerY <= bottom;
    });
}

export function applyFrameDrop(nodes: CanvasNodeData[], draggedNodeIds: Set<string>, frameId: string | null) {
    const target = frameId ? nodes.find((node) => node.id === frameId && isFrameNode(node)) : null;
    if (frameId && !target) return nodes;
    const canContain = target && frameChildFilter(target);
    const movedIds = canContain
        ? new Set(nodes.filter((node) => draggedNodeIds.has(node.id) && canContain(node)).map((node) => node.id))
        : draggedNodeIds;
    if (!movedIds.size) return nodes;
    const next = nodes.map((node) => {
        if (movedIds.has(node.id)) return withFrameParent(node, target);
        return node === target ? node : removeReferenceGroupMembers(node, movedIds);
    });
    if (!target) return next;

    const children = getFrameChildren(target.id, next);
    if (isCanvasFolderNode(target) && target.metadata?.frame?.collapsed) {
        return layoutCollapsedFolderChildren(next, target);
    }

    return next.map((node) => node.id === frameId ? fitFrameToChildren(node, children, true) : node);
}

function layoutCollapsedFolderChildren(nodes: CanvasNodeData[], folder: CanvasNodeData) {
    const children = getFrameChildren(folder.id, nodes);
    if (!children.length) return nodes;
    const gap = 24;
    const padding = FRAME_PADDING;
    const columns = Math.min(3, Math.ceil(Math.sqrt(children.length)));
    const rows = Math.ceil(children.length / columns);
    const cellWidth = Math.max(...children.map((node) => node.width));
    const cellHeight = Math.max(...children.map((node) => node.height));
    const expandedWidth = padding * 2 + columns * cellWidth + Math.max(columns - 1, 0) * gap;
    const expandedHeight = FRAME_HEADER_HEIGHT + padding * 2 + rows * cellHeight + Math.max(rows - 1, 0) * gap;
    const indexById = new Map(children.map((node, index) => [node.id, index]));

    return nodes.map((node) => {
        if (node.id === folder.id) {
            return {
                ...node,
                metadata: {
                    ...node.metadata,
                    frame: { collapsed: true, expandedWidth, expandedHeight },
                },
            };
        }
        const index = indexById.get(node.id);
        if (index === undefined) return node;
        const column = index % columns;
        const row = Math.floor(index / columns);
        return {
            ...node,
            position: {
                x: folder.position.x + padding + column * (cellWidth + gap) + (cellWidth - node.width) / 2,
                y: folder.position.y + FRAME_HEADER_HEIGHT + padding + row * (cellHeight + gap) + (cellHeight - node.height) / 2,
            },
        };
    });
}

export function resolveFrameConnection(connection: CanvasConnection, nodes: CanvasNodeData[]) {
    const from = nodes.find((node) => node.id === connection.fromNodeId);
    const to = nodes.find((node) => node.id === connection.toNodeId);
    if (!from || !to) return null;

    const displayFrom = getCollapsedParentFrame(from, nodes) || from;
    const displayTo = getCollapsedParentFrame(to, nodes) || to;
    if (displayFrom.id === displayTo.id) return null;
    return { from: displayFrom, to: displayTo };
}
