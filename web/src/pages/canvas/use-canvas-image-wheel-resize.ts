import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { getNodeMinSize } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";

type WheelSize = { width: number; height: number; position: Position };

/** 按住 Ctrl 滚轮缩放图片节点：保持宽高比，以节点中心为基准，不小于节点最小尺寸。 */
export function imageWheelSize(node: Pick<CanvasNodeData, "type" | "position" | "width" | "height">, delta: number): WheelSize {
    const minimum = getNodeMinSize(node.type, node.width, node.height);
    const ratio = node.width / node.height;
    const factor = Math.exp(-Math.max(-240, Math.min(240, delta)) * 0.0015);
    let width = node.width * factor;
    let height = width / ratio;
    if (width < minimum.width) {
        width = minimum.width;
        height = width / ratio;
    }
    if (height < minimum.height) {
        height = minimum.height;
        width = height * ratio;
    }
    width = Math.round(width);
    height = Math.round(height);
    return { width, height, position: { x: node.position.x + (node.width - width) / 2, y: node.position.y + (node.height - height) / 2 } };
}

export function canWheelResizeImage(node: CanvasNodeData | undefined): node is CanvasNodeData {
    return Boolean(node && node.type === CanvasNodeType.Image && !node.metadata?.locked && node.width > 0 && node.height > 0);
}

/**
 * 选中单个图片节点时，物理按住 Ctrl 再滚轮会缩放图片而不是画布。
 * 一次手势只记一条撤销历史：手势期间暂停历史，松开 Ctrl、点击或停顿 240ms 后统一提交。
 */
export function useCanvasImageWheelResize({
    projectId,
    nodesRef,
    selectedNodeIdsRef,
    historyPausedRef,
    setNodes,
    onResize,
}: {
    projectId: string;
    nodesRef: { current: CanvasNodeData[] };
    selectedNodeIdsRef: { current: Set<string> };
    historyPausedRef: { current: boolean };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    onResize: (id: string, width: number, height: number, position?: Position) => void;
}) {
    const active = useRef(false);
    const pending = useRef<{ id: string; size: WheelSize } | null>(null);
    const frame = useRef<number | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flush = useCallback(() => {
        if (frame.current !== null) cancelAnimationFrame(frame.current);
        frame.current = null;
        const next = pending.current;
        pending.current = null;
        if (next) onResize(next.id, next.size.width, next.size.height, next.size.position);
    }, [onResize]);
    const finish = useCallback(() => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        if (!active.current) return;
        flush();
        active.current = false;
        historyPausedRef.current = false;
        // 暂停结束后发布一次，让撤销历史和持久化看到整次手势的结果。
        setNodes((current) => [...current]);
    }, [flush, historyPausedRef, setNodes]);
    useEffect(() => {
        const keyup = (event: KeyboardEvent) => {
            if (event.key === "Control") finish();
        };
        window.addEventListener("keyup", keyup, true);
        window.addEventListener("pointerdown", finish, true);
        window.addEventListener("blur", finish);
        return () => {
            window.removeEventListener("keyup", keyup, true);
            window.removeEventListener("pointerdown", finish, true);
            window.removeEventListener("blur", finish);
            if (timer.current) clearTimeout(timer.current);
            if (frame.current !== null) cancelAnimationFrame(frame.current);
            pending.current = null;
            frame.current = null;
            timer.current = null;
            if (active.current) historyPausedRef.current = false;
            active.current = false;
        };
    }, [finish, historyPausedRef, projectId]);
    return useCallback(
        (delta: number) => {
            // 节点拖动等其他手势正在暂停历史时不接管。
            if (!Number.isFinite(delta) || !delta || (historyPausedRef.current && !active.current) || selectedNodeIdsRef.current.size !== 1) return false;
            const id = selectedNodeIdsRef.current.values().next().value;
            const node = nodesRef.current.find((item) => item.id === id);
            if (!canWheelResizeImage(node)) return false;
            active.current = true;
            historyPausedRef.current = true;
            const queued = pending.current;
            const current = queued && queued.id === node.id ? { ...node, ...queued.size } : node;
            pending.current = { id: node.id, size: imageWheelSize(current, delta) };
            if (frame.current === null) frame.current = requestAnimationFrame(flush);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(finish, 240);
            return true;
        },
        [finish, flush, historyPausedRef, nodesRef, selectedNodeIdsRef],
    );
}
