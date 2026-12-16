import { expect, test } from "bun:test";

import { canvasSafeArea, canvasViewBounds, viewportForNewNodes } from "@/pages/canvas/canvas-viewport-safe-area";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function box(id: string, x: number, y: number, width = 720, height = 405): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Image,
        title: id,
        position: { x, y },
        width,
        height,
    };
}

const area = canvasSafeArea({ canvasWidth: 1500, canvasHeight: 720, occlusion: { left: 100, right: 200 } });
const initial = { x: 0, y: 0, k: 1 };

test("可见区域扣除面板，并转换到负坐标画布", () => {
    expect(canvasViewBounds(area, { x: 5000, y: 5000, k: 0.5 })).toEqual({ left: -9752, top: -9872, right: -7448, bottom: -8704 });
    expect(viewportForNewNodes([], area, initial)).toBeNull();
    expect(viewportForNewNodes([box("inside", 150, 100)], area, initial)).toBeNull();
});

test("pans the viewport and leaves node world positions unchanged", () => {
    const target = box("target", 2000, 40);
    const next = viewportForNewNodes([target], area, initial);
    expect(next).toEqual({ x: area.right - 2720, y: area.top - 40, k: 1 });
    expect(target.position).toEqual({ x: 2000, y: 40 });
});

test("仅适配新增区域，超大跨度按屏幕可读尺寸定位首张", () => {
    const first = box("a", -9000, -8000);
    const second = box("b", -8208, -8000);
    const fitted = viewportForNewNodes([first, second], area, initial)!;
    expect(fitted.k).toBeCloseTo((area.right - area.left) / 1512);
    const huge = viewportForNewNodes([first, box("outlier", 9000, 8000)], area, { ...initial, k: 0.05 })!;
    expect(huge.k * first.width).toBeCloseTo(200);
    expect(huge.x + first.position.x * huge.k).toBeCloseTo(area.left);
});
