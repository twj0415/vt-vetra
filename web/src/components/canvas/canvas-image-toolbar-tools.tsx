import type { ReactNode } from "react";
import { Brush, Camera, Copy, Eraser, FileText, Globe2, Grid2x2, Layers3, Lock, LockOpen, PencilLine, Crop, RefreshCw, RotateCcw, RotateCw, ScanText, SlidersHorizontal, Smile, SquareDashed, Sun, Upload, Scaling } from "lucide-react";

import type { CanvasNodeData } from "@/types/canvas";
import type { NodeToolbarGroup } from "@/lib/canvas/tool-registry";
import { canRotateCanvasImage, currentImageRotation, type ImageRotationDirection } from "@/lib/canvas/canvas-image-rotation";

type ImageNodeActionToolId = "copyPrompt" | "reversePrompt" | "replace" | "resize" | "annotation" | "maskEdit" | "regionEdit" | "textEdit" | "removeBackground" | "decomposeLayers" | "emotion" | "portraitTexture" | "crop" | "split" | "upscale" | "superResolve" | "angle" | "lighting" | "panorama" | "rotateClockwise" | "rotateCounterclockwise" | "restoreImageOrientation";

export type ImageToolState = {
    /** 有图片正在旋转；同一时间只处理一次旋转，避免重复上传。 */
    rotatingImage: boolean;
};

type ImageToolHandlers = {
    onUpload: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onRegionEdit?: (node: CanvasNodeData) => void;
    onTextEdit?: (node: CanvasNodeData) => void;
    onRemoveBackground?: (node: CanvasNodeData) => void;
    onDecomposeLayers: (node: CanvasNodeData) => void;
    onEmotion: (node: CanvasNodeData) => void;
    onPortraitTexture: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onLighting: (node: CanvasNodeData) => void;
    onPanorama: (node: CanvasNodeData) => void;
    onCopyPrompt: (node: CanvasNodeData) => void;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRotateImage?: (node: CanvasNodeData, direction: ImageRotationDirection) => void;
};

type ImageToolDefinition = {
    id: ImageNodeActionToolId;
    label: string | ((node: CanvasNodeData) => string);
    icon: (node: CanvasNodeData) => ReactNode;
    group: NodeToolbarGroup | ((node: CanvasNodeData) => NodeToolbarGroup);
    order: number;
    section?: string;
    description?: string | ((node: CanvasNodeData) => string);
    active?: (node: CanvasNodeData) => boolean;
    applicable?: (node: CanvasNodeData, handlers: ImageToolHandlers) => boolean;
    disabled?: (node: CanvasNodeData, state: ImageToolState) => boolean;
    run: (node: CanvasNodeData, handlers: ImageToolHandlers) => void;
};

/** 不能旋转时直接说明原因，菜单项悬停即可看到。 */
function rotationDescription(node: CanvasNodeData, fallback: string) {
    const metadata = node.metadata;
    if (metadata?.imageLayersWork) return "分层作品的图层位置绑定原图方向，不支持旋转";
    if (metadata?.isBatchRoot) return "请在单张结果上旋转";
    if (metadata?.locked) return "节点已锁定，解锁后可旋转";
    if (metadata?.status === "loading" || metadata?.fileUpload) return "图片处理中，完成后可旋转";
    return fallback;
}

const isRotationResult = (node: CanvasNodeData) => Boolean(currentImageRotation(node));

function rotationTool(id: "rotateClockwise" | "rotateCounterclockwise", label: string, direction: 1 | -1, icon: ReactNode, order: number): ImageToolDefinition {
    return {
        id,
        label,
        section: "方向校正",
        // 旋转结果节点上常需要连续调方向，把左右旋转放到工具条上直接点。
        group: (node) => (isRotationResult(node) ? "primary" : "process"),
        order,
        description: (node) => rotationDescription(node, isRotationResult(node) ? "在当前图片上继续旋转" : "生成旋转后的新图片，原图保留"),
        icon: () => icon,
        applicable: (_node, handlers) => Boolean(handlers.onRotateImage),
        disabled: (node, state) => state.rotatingImage || !canRotateCanvasImage(node),
        run: (node, handlers) => handlers.onRotateImage?.(node, direction),
    };
}

const imageToolDefinitions: ImageToolDefinition[] = [
    {
        id: "copyPrompt",
        section: "生成信息",
        label: "复制提示词",
        icon: () => <Copy className="size-3.5" />,
        group: "more",
        order: 50,
        run: (node, handlers) => handlers.onCopyPrompt(node),
    },
    {
        id: "reversePrompt",
        section: "生成信息",
        label: "反推提示词",
        icon: () => <FileText className="size-3.5" />,
        group: "more",
        order: 60,
        run: (node, handlers) => handlers.onReversePrompt(node),
    },
    {
        id: "replace",
        label: "替换图片",
        icon: () => <Upload className="size-3.5" />,
        group: "more",
        section: "素材",
        order: 45,
        run: (node, handlers) => handlers.onUpload(node),
    },
    {
        id: "resize",
        label: "锁定宽高比",
        section: "构图与尺寸",
        active: (node) => !node.metadata?.freeResize,
        icon: (node) => (node.metadata?.freeResize ? <LockOpen className="size-3.5" /> : <Lock className="size-3.5" />),
        group: "process",
        order: 70,
        run: (node, handlers) => handlers.onToggleFreeResize(node),
    },
    {
        id: "annotation",
        section: "拆分与标记",
        description: "添加标记，另存为新图片",
        label: "标注",
        icon: () => <PencilLine className="size-3.5" />,
        group: "process",
        order: 40,
        run: (node, handlers) => handlers.onAnnotate(node),
    },
    {
        id: "maskEdit",
        label: "局部重绘",
        description: "涂抹要修改的区域，生成新图片",
        icon: () => <Brush className="size-3.5" />,
        group: "primary",
        order: 10,
        run: (node, handlers) => handlers.onMaskEdit(node),
    },
    {
        id: "regionEdit",
        label: "区域标注",
        section: "内容编辑",
        description: "框选多处，用 @区域1、@区域2 分别写修改要求；不支持蒙版的模型也能用",
        icon: () => <SquareDashed className="size-3.5" />,
        group: "primary",
        order: 15,
        applicable: (_node, handlers) => Boolean(handlers.onRegionEdit),
        run: (node, handlers) => handlers.onRegionEdit?.(node),
    },
    {
        id: "textEdit",
        label: "文字编辑",
        section: "内容编辑",
        description: "识别图片里的文字，逐行改写或删除，生成新图片",
        icon: () => <ScanText className="size-3.5" />,
        group: "primary",
        order: 17,
        applicable: (_node, handlers) => Boolean(handlers.onTextEdit),
        run: (node, handlers) => handlers.onTextEdit?.(node),
    },
    {
        id: "removeBackground",
        label: "去除背景",
        section: "主体",
        description: "保留主体，生成透明背景的新图片",
        icon: () => <Eraser className="size-3.5" />,
        group: "portrait",
        order: 70,
        applicable: (_node, handlers) => Boolean(handlers.onRemoveBackground),
        run: (node, handlers) => handlers.onRemoveBackground?.(node),
    },
    {
        id: "decomposeLayers",
        label: (node) => node.metadata?.imageLayersWork ? "编辑图层" : "拆分图层",
        section: "拆分与标记",
        description: "在一个分层作品中编辑主体与元素，可按需拆成独立节点",
        icon: () => <Layers3 className="size-3.5" />,
        group: "primary",
        order: 20,
        run: (node, handlers) => handlers.onDecomposeLayers(node),
    },
    {
        id: "emotion",
        label: "表情调整",
        section: "人像",
        description: "调整人物表情，生成新图片",
        icon: () => <Smile className="size-3.5" />,
        group: "portrait",
        order: 50,
        run: (node, handlers) => handlers.onEmotion(node),
    },
    {
        id: "portraitTexture",
        label: "质感调整",
        section: "人像",
        description: "设置肤质、光影与融合，再执行生成",
        icon: () => <SlidersHorizontal className="size-3.5" />,
        group: "portrait",
        order: 60,
        run: (node, handlers) => handlers.onPortraitTexture(node),
    },
    {
        id: "crop",
        label: "裁切",
        section: "构图与尺寸",
        description: "保留所选区域，生成新图片",
        icon: () => <Crop className="size-3.5" />,
        group: "process",
        order: 10,
        run: (node, handlers) => handlers.onCrop(node),
    },
    {
        id: "split",
        label: "宫格切分",
        section: "拆分与标记",
        description: "按行列拆成多个图片节点",
        icon: () => <Grid2x2 className="size-3.5" />,
        group: "process",
        order: 46,
        run: () => undefined,
    },
    {
        id: "upscale",
        label: "调整尺寸",
        section: "构图与尺寸",
        description: "插值放大像素尺寸，不是 AI 超分",
        icon: () => <Scaling className="size-3.5" />,
        group: "process",
        order: 20,
        run: (node, handlers) => handlers.onUpscale(node),
    },
    rotationTool("rotateClockwise", "向右转 90°", 1, <RotateCw className="size-3.5" />, 30),
    rotationTool("rotateCounterclockwise", "向左转 90°", -1, <RotateCcw className="size-3.5" />, 31),
    {
        id: "restoreImageOrientation",
        label: "恢复原方向",
        section: "方向校正",
        description: (node) => rotationDescription(node, "换回旋转前的原图"),
        icon: () => <RefreshCw className="size-3.5" />,
        group: "process",
        order: 32,
        // 只有旋转结果才有原方向可恢复，原图上不显示这一项。
        applicable: (node, handlers) => Boolean(handlers.onRotateImage) && isRotationResult(node),
        disabled: (node, state) => state.rotatingImage || !canRotateCanvasImage(node) || !currentImageRotation(node)?.quarterTurns,
        run: (node, handlers) => handlers.onRotateImage?.(node, 0),
    },
    {
        id: "angle",
        label: "多角度",
        section: "视角",
        description: "调整摄影机角度，生成新视角",
        icon: () => <Camera className="size-3.5" />,
        group: "viewpoint",
        order: 20,
        run: (node, handlers) => handlers.onAngle(node),
    },
    {
        id: "lighting",
        label: "打光",
        section: "光影",
        description: "调整光线方向、亮度与光效，生成新图片",
        icon: () => <Sun className="size-3.5" />,
        group: "lighting",
        order: 30,
        run: (node, handlers) => handlers.onLighting(node),
    },
    {
        id: "panorama",
        label: "全景图",
        section: "视角",
        description: "基于该图片创建 360° 全景查看节点",
        icon: () => <Globe2 className="size-3.5" />,
        group: "panorama",
        order: 80,
        run: (node, handlers) => handlers.onPanorama(node),
    },
];

export function buildImageToolbarTools(node: CanvasNodeData, handlers: ImageToolHandlers, state: ImageToolState = { rotatingImage: false }) {
    return imageToolDefinitions.filter((tool) => tool.applicable?.(node, handlers) ?? true).map((tool) => ({
        id: tool.id,
        label: resolveToolText(tool.label, node),
        icon: tool.icon(node),
        group: typeof tool.group === "function" ? tool.group(node) : tool.group,
        order: tool.order,
        section: tool.section,
        description: tool.description === undefined ? undefined : resolveToolText(tool.description, node),
        active: tool.active?.(node),
        disabled: tool.disabled?.(node, state),
        onClick: () => tool.run(node, handlers),
    }));
}

function resolveToolText(value: string | ((node: CanvasNodeData) => string), node: CanvasNodeData) {
    return typeof value === "function" ? value(node) : value;
}
