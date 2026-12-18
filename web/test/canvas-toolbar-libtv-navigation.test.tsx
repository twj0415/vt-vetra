import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// Use the explicit Node renderer so Bun cannot select the browser server
// build when another parallel test has installed partial DOM globals.
import { renderToStaticMarkup } from "react-dom/server.node";

import { CanvasModeMenu, createCanvasModeDockCommand } from "@/components/canvas/canvas-toolbar";

describe("LibTV canvas navigation dock", () => {
    test("uses compact navigation controls and reads the toolbar spacing tokens", () => {
        const root = resolve(import.meta.dir, "..");
        const dock = readFileSync(resolve(root, "src/components/ui/aceternity/floating-dock.tsx"), "utf8");
        const styles = readFileSync(resolve(root, "src/styles/globals.css"), "utf8");

        expect(dock).toContain("navigation: { base: 28, magnified: 28, icon: 16, iconMagnified: 16, distance: 0 }");
        const bar = styles.match(/^    \.canvas-command-bar \{([^}]+)\}/m)?.[1];
        expect(bar).toContain("height: var(--canvas-dock-height, 44px) !important;");
        expect(bar).toContain("padding: var(--canvas-dock-padding, var(--space-1)) !important;");
    });

    test("the prominent add button pairs the action background with its foreground token", () => {
        const styles = readFileSync(resolve(import.meta.dir, "../src/styles/globals.css"), "utf8");

        const add = styles.match(/\.canvas-command-bar \.aceternity-dock-command\.is-prominent \{([^}]+)\}/)?.[1];
        expect(add).toContain("background: var(--canvas-composer-submit-action);");
        expect(add).toContain("color: var(--canvas-composer-submit-action-fg);");
    });

    test("sizes the LibTV main rail to its controls instead of reserving a blank tail", () => {
        const toolbar = readFileSync(resolve(import.meta.dir, "../src/components/canvas/canvas-toolbar.tsx"), "utf8");
        const styles = readFileSync(resolve(import.meta.dir, "../src/styles/globals.css"), "utf8");

        expect(toolbar).not.toContain("sm:min-w-[338px]");
        expect(styles).not.toContain(".canvas-libtv-compat-toolbar .libtv-main-dock {\n        height: 44px !important;\n        min-width: 300px !important;");
    });

    test("renders one current-tool trigger instead of the split black/white switch", () => {
        const command = createCanvasModeDockCommand("move", true, () => {});

        expect(command.kind).toBe("command");
        expect(command.id).toBe("tool-canvas-mode-trigger");
        expect(command.label).toBe("抓手工具");
        expect(command.active).toBe(true);
        expect(command.expands).toBe(true);
    });

    test("renders the LibTV move/grab menu with active state and shortcuts", () => {
        const html = renderToStaticMarkup(
            <CanvasModeMenu canvasTool="move" x={120} onSelect={() => {}} />,
        );

        expect(html).toContain('role="menu"');
        expect(html).toContain("移动");
        expect(html).toContain("抓手工具");
        expect(html).toContain(">V<");
        expect(html).toContain(">H<");
        expect(html).toContain('aria-checked="true"');
        expect(html).toContain("canvas-mode-menu");
    });
});
