import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

describe("LibTV canvas connection visibility", () => {
    test("defaults to visible and persists the scoped preference", () => {
        const project = readFileSync(resolve(root, "src/pages/canvas/project.tsx"), "utf8");
        expect(project).toContain('scopedLocalStorage.getItem(STORAGE_KEYS.canvasShowConnections) !== "0"');
        expect(project).toContain('scopedLocalStorage.setItem(STORAGE_KEYS.canvasShowConnections, visible ? "1" : "0")');
        expect(project).toContain("filterCanvasDisplayConnections(displayConnections, { hidden: !showConnections");
    });

    test("exposes the toggle in the appearance controls", () => {
        const controls = readFileSync(resolve(root, "src/components/canvas/canvas-appearance-controls.tsx"), "utf8");
        expect(controls).toContain("显示节点连线");
        expect(controls).toContain("onShowConnectionsChange");
    });

    test("keeps connection and minimap preferences together in canvas settings", () => {
        const project = readFileSync(resolve(root, "src/pages/canvas/project.tsx"), "utf8");
        const topBar = readFileSync(resolve(root, "src/components/canvas/canvas-top-bar-surface.tsx"), "utf8");
        const controls = readFileSync(resolve(root, "src/components/canvas/canvas-appearance-controls.tsx"), "utf8");

        expect(topBar).not.toContain('aria-label={showConnections ? "隐藏节点连线" : "显示节点连线"}');
        expect(topBar).not.toContain('aria-label="切换小地图" aria-pressed={isMiniMapOpen}');
        expect(controls).toContain('aria-label="显示小地图"');
        expect(controls).toContain('aria-label="显示节点连线"');
        expect(project).toContain("showConnections={showConnections}");
        expect(project).toContain('scopedLocalStorage.setItem(STORAGE_KEYS.canvasMinimap, open ? "1" : "0")');
    });

    test("keeps canvas cleanup in the dock and grid snapping in settings", () => {
        const project = readFileSync(resolve(root, "src/pages/canvas/project.tsx"), "utf8");
        const controls = readFileSync(resolve(root, "src/components/canvas/canvas-appearance-controls.tsx"), "utf8");
        const zoomControls = readFileSync(resolve(root, "src/components/canvas/canvas-zoom-controls.tsx"), "utf8");

        expect(zoomControls).toContain('id: "zoom-auto-arrange"');
        expect(controls).toContain('aria-label="对齐到网格"');
        expect(project).toContain("snapToGrid={snapToGrid}");
        expect(project).toContain("onSnapToGridChange={(enabled) => {");
    });
});
