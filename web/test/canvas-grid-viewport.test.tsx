import { describe, expect, test } from "bun:test";
import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { InfiniteCanvas } from "../src/components/canvas/infinite-canvas";
import { canvasAppearanceForTheme } from "../src/lib/canvas/canvas-appearance";
import { applyCanvasLiveViewport, CANVAS_GRAPHICS_VIEWPORT_PREVIEW_EVENT, CANVAS_GRID_BLEED, CANVAS_VIEWPORT_PREVIEW_EVENT, canvasGridMetrics } from "../src/lib/canvas/canvas-live-viewport";
import { viewportAtScale } from "../src/lib/canvas/canvas-viewport";
import type { CanvasBackgroundMode } from "../src/lib/canvas-theme";
import type { ViewportTransform } from "../src/types/canvas";

const viewports: ViewportTransform[] = [
    { x: 0, y: 0, k: 1 },
    { x: 389.5, y: -207.25, k: 0.05 },
    { x: -17.125, y: 20.875, k: 0.119 },
    { x: -17.125, y: 20.875, k: 0.12 },
    { x: 150.2, y: -40.1, k: 0.666 },
    { x: 150.2, y: -40.1, k: 0.667 },
    { x: -1800.5, y: 3100.75, k: 2 },
];

function renderGrid(mode: CanvasBackgroundMode, viewport: ViewportTransform, theme: "light" | "dark" = "dark") {
    const markup = renderToStaticMarkup(
        <InfiniteCanvas containerRef={createRef<HTMLDivElement>()} viewport={viewport} onViewportChange={() => {}} backgroundMode={mode} appearance={canvasAppearanceForTheme(theme)}>
            <div data-test-node />
        </InfiniteCanvas>,
    );
    return markup.match(/<div data-canvas-grid-layer[^>]*>/)?.[0] ?? null;
}

describe("canvas world-anchored background", () => {
    for (const mode of ["lines", "dots"] as const) {
        test(`${mode} follows pan and zoom on committed renders`, () => {
            const base = mode === "dots" ? 16 : 32;
            for (const theme of ["light", "dark"] as const) {
                const initial = renderGrid(mode, viewports[0], theme);
                expect(initial).not.toBeNull();
                expect(initial).toContain(`background-size:${base}px ${base}px`);
                expect(initial).toContain(`top:-${CANVAS_GRID_BLEED}px`);
                expect(initial).toContain(`transform:translate3d(${CANVAS_GRID_BLEED % base}px, ${CANVAS_GRID_BLEED % base}px, 0)`);
                expect(initial).not.toContain("var(--canvas-");
                if (mode === "dots") expect(initial).toContain("0.45px, transparent 0.85px");
                for (const viewport of viewports) {
                    const { spacing, offsetX, offsetY } = canvasGridMetrics(viewport, base);
                    const markup = renderGrid(mode, viewport, theme)!;
                    expect(markup).toContain(`background-size:${spacing}px ${spacing}px`);
                    expect(markup).toContain(`translate3d(${offsetX}px, ${offsetY}px, 0)`);
                    expect(markup).toContain(`opacity:${canvasGridMetrics(viewport, base).opacity}`);
                }
            }
        });
    }

    test("grid spacing folds into a stable screen density and lines stay on canvas coordinates", () => {
        for (const viewport of viewports) {
            const { spacing, offsetX, offsetY } = canvasGridMetrics(viewport);
            expect(spacing).toBeGreaterThanOrEqual(32 * 2 / 3);
            expect(spacing).toBeLessThan(32 * 4 / 3);
            expect(offsetX).toBeGreaterThanOrEqual(0);
            expect(offsetX).toBeLessThan(spacing);
            // 网格层左上角在 -BLEED，叠加偏移后第一条线必须与画布原点在屏幕上的位置同余。
            const lineOrigin = offsetX - CANVAS_GRID_BLEED;
            const remainder = (((lineOrigin - viewport.x) % spacing) + spacing) % spacing;
            expect(Math.min(remainder, spacing - remainder)).toBeLessThan(0.51);
            expect(offsetY).toBeLessThan(spacing);
        }
        // 平移整数个间距后网格样式不变。
        const base = canvasGridMetrics({ x: 10, y: 20, k: 1 });
        expect(canvasGridMetrics({ x: 10 + base.spacing * 3, y: 20 - base.spacing, k: 1 })).toEqual(base);
    });

    test("blank mode renders no grid at any viewport", () => {
        for (const viewport of viewports) expect(renderGrid("blank", viewport)).toBeNull();
    });

    test("live updates move the world and grid layers without writing inherited variables", () => {
        const properties = new Map<string, string>([["--canvas-committed-scale", "0.5"]]);
        const gridWrites: string[] = [];
        const world = { style: { transform: "", transformOrigin: "", willChange: "" } };
        const grid = { dataset: { canvasGridBase: "32" }, style: { transform: "", backgroundSize: "", setProperty: (name: string) => gridWrites.push(name) } };
        const container = Object.assign(new EventTarget(), {
            style: {
                getPropertyValue: (name: string) => properties.get(name) ?? "",
                setProperty: (name: string, value: string) => properties.set(name, value),
            },
            dataset: { canvasViewportInteracting: "true" },
            querySelector: (selector: string) => (selector === "[data-canvas-world-layer]" ? world : grid),
        });
        const graphics: ViewportTransform[] = [];
        const previews: ViewportTransform[] = [];
        let scrolls = 0;
        container.addEventListener(CANVAS_GRAPHICS_VIEWPORT_PREVIEW_EVENT, (event) => graphics.push((event as CustomEvent<ViewportTransform>).detail));
        container.addEventListener(CANVAS_VIEWPORT_PREVIEW_EVENT, (event) => previews.push((event as CustomEvent<ViewportTransform>).detail));
        container.addEventListener("scroll", () => scrolls++);

        for (const viewport of viewports) {
            applyCanvasLiveViewport(container as unknown as HTMLDivElement, viewport, false);
            expect(world.style.transform).toBe(`translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.k / 0.5})`);
            // 交互期只改世界层 transform，不写根容器继承变量，避免整棵节点子树样式重算。
            expect(properties.has("--canvas-live-x")).toBe(false);
            expect(properties.has("--canvas-live-y")).toBe(false);
            expect(properties.has("--canvas-live-scale")).toBe(false);
            expect(properties.has("--canvas-live-inverse-scale")).toBe(false);
            // 网格层只改自己的 transform / background-size，不写继承变量。
            const { spacing, offsetX, offsetY } = canvasGridMetrics(viewport);
            expect(grid.style.transform).toBe(`translate3d(${offsetX}px, ${offsetY}px, 0)`);
            expect(grid.style.backgroundSize).toBe(`${spacing}px ${spacing}px`);
            expect(gridWrites).toEqual([]);
        }
        expect(graphics).toEqual(viewports);
        expect(previews).toEqual([]);
        expect(scrolls).toBe(0);
        expect(world.style.willChange).toBe("transform");

        container.dataset.canvasViewportInteracting = "false";
        applyCanvasLiveViewport(container as unknown as HTMLDivElement, viewports[0]);
        expect(world.style.willChange).toBe("");
        expect(properties.get("--canvas-live-x")).toBe(String(viewports[0].x));
        expect(properties.get("--canvas-live-y")).toBe(String(viewports[0].y));
        expect(properties.get("--canvas-live-scale")).toBe(String(viewports[0].k));
        expect(properties.get("--canvas-live-inverse-scale")).toBe(String(1 / viewports[0].k));
        expect(previews).toEqual([viewports[0]]);
        expect(scrolls).toBe(1);
        expect(gridWrites).toEqual([]);
    });

    test("supports the LibTV 800% precision zoom ceiling", () => {
        const current = { x: 120, y: -80, k: 1 };
        expect(viewportAtScale(current, { width: 1440, height: 900 }, 8).k).toBe(8);
        expect(viewportAtScale(current, { width: 1440, height: 900 }, 12).k).toBe(8);
    });
});
