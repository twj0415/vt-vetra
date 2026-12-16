import { describe, expect, test } from "bun:test";

import { CANVAS_MAIN_DOCK_CLEARANCE, getNodePanelPosition } from "@/components/canvas/canvas-workspace-overlays";
import { fitCanvasOcclusion } from "@/lib/canvas/canvas-occlusion";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const mediaNode = {
    id: "image-node",
    type: CanvasNodeType.Image,
    position: { x: 240, y: 580 },
    width: 480,
    height: 160,
} as CanvasNodeData;

describe("canvas media prompt panel placement", () => {
    test("窄屏避开左侧工具栏，侧窗过宽时保留可操作区域", () => {
        expect(fitCanvasOcclusion({ left: 72, right: 0 }, 390)).toEqual({ left: 72, right: 0 });
        expect(fitCanvasOcclusion({ left: 72, right: 320 }, 390)).toEqual({ left: 72, right: 0 });
        expect(fitCanvasOcclusion({ left: 320, right: 0 }, 390)).toEqual({ left: 0, right: 0 });
    });

    test("下方不足时翻到节点上方，预留 16px 间距", () => {
        const position = getNodePanelPosition(
            mediaNode,
            { x: 0, y: 0, k: 1 },
            { width: 1200, height: 700 },
            660,
            190,
            undefined,
            false,
            true,
        );

        expect(position.placement).toBe("above");
        expect(position.top).toBe(580 - 190 - 16);
    });

    test("长提示词两侧都放不下时，参数和提交按钮仍在底栏上方", () => {
        const position = getNodePanelPosition(mediaNode, { x: 0, y: -340, k: 1 }, { width: 1200, height: 700 }, 668, 420, undefined, false, true);
        expect(position.top + 420).toBe(700 - CANVAS_MAIN_DOCK_CLEARANCE);
        const compact = getNodePanelPosition(mediaNode, { x: 0, y: -380, k: 1 }, { width: 1200, height: 700 }, 668, 236, undefined, false, true);
        expect(compact.top).toBe(376);
    });

    test("video trim panel stays above the main dock without flipping over the node", () => {
        const videoNode = {
            id: "video-1790252932340-pga5v",
            type: CanvasNodeType.Video,
            position: { x: 200, y: 420 },
            width: 720,
            height: 360,
        } as CanvasNodeData;
        const position = getNodePanelPosition(
            videoNode,
            { x: 0, y: 0, k: 1 },
            { width: 1440, height: 900 },
            540,
            104,
            undefined,
            true,
            true,
        );

        expect(position.placement).toBe("below");
        expect(position.top).toBe(900 - 104 - CANVAS_MAIN_DOCK_CLEARANCE);
        expect(position.top + 104).toBeLessThanOrEqual(900 - CANVAS_MAIN_DOCK_CLEARANCE);
    });
});
