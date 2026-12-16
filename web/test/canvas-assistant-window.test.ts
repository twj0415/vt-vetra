import { describe, expect, test } from "bun:test";
import { clampAssistantWindow, resizeAssistantWindow, type AssistantWindowEdge } from "../src/lib/canvas/canvas-assistant-window";

describe("Agent 窗口几何边界", () => {
    test("初次打开靠右，刷新旧偏好和非法尺寸后仍在可视区", () => {
        // 默认从顶栏下方开始，右上角的搜索、版本和助手按钮不被盖住。
        expect(clampAssistantWindow(null, { width: 1200, height: 800 })).toEqual({ x: 788, y: 148, width: 400, height: 640 });
        expect(clampAssistantWindow({ x: 9000, y: -80, width: 1600, height: 1000 }, { width: 800, height: 600 })).toEqual({ x: 12, y: 12, width: 776, height: 576 });
        const result = clampAssistantWindow({ x: NaN, y: Infinity, width: NaN, height: Infinity }, { width: 800, height: 600 });
        expect(Object.values(result).every(Number.isFinite)).toBe(true);
    });

    test("小视口允许低于常规最小尺寸以保留全部窗口", () => {
        const result = clampAssistantWindow(null, { width: 280, height: 200 });
        expect(result).toEqual({ x: 12, y: 12, width: 256, height: 176 });
    });

    for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as AssistantWindowEdge[]) {
        test(`${edge} 缩放固定对边并约束最小尺寸`, () => {
            const initial = { x: 300, y: 200, width: 500, height: 450 };
            const next = resizeAssistantWindow(initial, edge, 60, 40, { width: 1400, height: 1000 });
            expect(next.width).toBeGreaterThanOrEqual(320);
            expect(next.height).toBeGreaterThanOrEqual(360);
            expect(edge.includes("w") ? next.x + next.width : next.x).toBe(edge.includes("w") ? 800 : 300);
            expect(edge.includes("n") ? next.y + next.height : next.y).toBe(edge.includes("n") ? 650 : 200);
            const bounded = resizeAssistantWindow(initial, edge, 5000, 5000, { width: 1400, height: 1000 });
            expect(bounded.x).toBeGreaterThanOrEqual(12);
            expect(bounded.y).toBeGreaterThanOrEqual(12);
            expect(bounded.x + bounded.width).toBeLessThanOrEqual(1388);
            expect(bounded.y + bounded.height).toBeLessThanOrEqual(988);
        });
    }
});
