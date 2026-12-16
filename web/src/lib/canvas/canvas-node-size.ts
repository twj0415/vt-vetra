import { NODE_DEFAULT_SIZE } from "@/constants/canvas-nodes";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export const MEDIA_NODE_MIN_SIZE = { width: 420, height: 236 } as const;
const mediaDefault = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
export const VIDEO_NODE_MAX_SIZE = { width: mediaDefault.width, height: mediaDefault.width } as const;

// 与 Go mediaFrameForRatio 一致。常用比例共享 16:9 的视觉面积，长边封顶，避免长图挤走整排节点。
export function fitNodeSize(width: number, height: number, maxWidth: number = VIDEO_NODE_MAX_SIZE.width, maxHeight: number = VIDEO_NODE_MAX_SIZE.height) {
    const ratio = width / height;
    if (!(width > 0 && height > 0 && maxWidth > 0 && maxHeight > 0 && ratio > 0) || !Number.isFinite(ratio)) {
        return { width: mediaDefault.width, height: mediaDefault.height };
    }
    const w = Math.min(maxWidth, maxHeight * ratio, Math.sqrt(mediaDefault.width * mediaDefault.height * ratio));
    return { width: w, height: w / ratio };
}

export function nodeSizeFromRatio(size: string) {
    const raw = String(size || "").trim();
    if (!raw || raw.toLowerCase() === "auto") return null;
    let width = 0;
    let height = 0;
    const match = raw.match(/^(\d+(?:\.\d+)?)\s*[x×:]\s*(\d+(?:\.\d+)?)/i);
    if (match) {
        width = Number(match[1]);
        height = Number(match[2]);
    } else if (raw.includes("竖") || raw.includes("portrait") || raw.includes("9:16")) {
        width = 9;
        height = 16;
    } else if (raw.includes("横") || raw.includes("landscape") || raw.includes("16:9")) {
        width = 16;
        height = 9;
    } else if (raw.includes("(1:1)") || raw.includes("1:1") || raw.includes("square")) {
        width = 1;
        height = 1;
    } else if (raw.includes("3:4")) {
        width = 3;
        height = 4;
    } else if (raw.includes("4:3")) {
        width = 4;
        height = 3;
    } else if (raw.includes("2:3")) {
        width = 2;
        height = 3;
    } else if (raw.includes("3:2")) {
        width = 3;
        height = 2;
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    if (width / height < 0.25 || width / height > 4) return null;
    return fitNodeSize(width, height);
}

export function hasFixedMediaSize(node: Pick<CanvasNodeData, "metadata">) {
    return Boolean(node.metadata?.manualSize || node.metadata?.freeResize || node.metadata?.locked);
}

export function normalizeMediaNodeSize(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video) return node;
    const title = node.title === "New Generation" ? "图片" : node.title === "Video" ? "视频" : node.title;
    if (hasFixedMediaSize(node) || node.metadata?.importSource?.provider === "libtv") return title === node.title ? node : { ...node, title };
    const { content, naturalWidth, naturalHeight, size } = node.metadata ?? {};
    const target = content
        ? naturalWidth && naturalHeight ? fitNodeSize(naturalWidth, naturalHeight) : null
        : size ? nodeSizeFromRatio(size) : null;
    const valid = node.width > 0 && node.height > 0;
    if (valid && (!target || Math.abs(node.width / node.height - target.width / target.height) <= 0.01)) {
        return title === node.title ? node : { ...node, title };
    }
    const { width, height } = target ?? mediaDefault;
    return {
        ...node,
        title,
        position: {
            x: node.position.x + node.width / 2 - width / 2,
            y: node.position.y + node.height / 2 - height / 2,
        },
        width,
        height,
    };
}
