import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let script: string;
const outputDir = resolve(import.meta.dir, "../../.local/cache/generation-state");

beforeAll(async () => {
    const result = await Bun.build({
        entrypoints: ["state-harness"], target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "state-harness", setup(builder) {
            builder.onResolve({ filter: /^state-harness$/ }, () => ({ path: "fixture", namespace: "fixture" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "tsx", resolveDir: import.meta.dir, contents: `
                import { createRoot } from "react-dom/client";
                import { ConfigProvider } from "antd";
                import { CanvasNodeStateCard } from "@/components/canvas/canvas-node-state-card";
                import { canvasThemes } from "@/lib/canvas-theme";
                import { generationStateFromTask } from "@/lib/generation-state-view";
                import { getAntThemeConfig } from "@/lib/app-theme";
                const { dark, scale = 1, width = 320, height = 220 } = window.fixture;
                const theme = canvasThemes[dark ? "dark" : "light"];
                const states = [
                    { status: "running", state: "queued", execution: { phase: "queued", ahead: 3 }, progress: 65 },
                    { status: "running", progress: 42 },
                    { status: "failed", errorCode: "submission_uncertain" },
                    { status: "failed", errorCode: "download_failed" },
                    { status: "failed", errorCode: "request_not_sent" },
                    { status: "cancelled", providerCancelStatus: "requested", providerRequestId: "provider" },
                ];
                document.body.style.background = theme.canvas.background;
                createRoot(document.getElementById("root")).render(<ConfigProvider theme={getAntThemeConfig(dark)}>
                    <main style={{ display: "flex", gap: 24, flexWrap: "wrap", padding: 24 }}>
                        {states.map((patch, index) => {
                            const task = { id: "task-" + index, type: "canvas_image", attempts: 1, prompt: "test", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...patch };
                            const node = { id: "node-" + index, type: "image", position: { x: 0, y: 0 }, width, height, metadata: { taskId: task.id, taskStatus: task.status } };
                            const view = generationStateFromTask(task, { mediaKind: "image", progress: task.progress, now: Date.parse(task.createdAt) + 24_000 });
                            return <div key={index} data-testid={"state-" + index} className="node-element" style={{ width: width * scale, height: height * scale }}>
                                <div style={{ position: "relative", width, height, transform: "scale(" + scale + ")", transformOrigin: "0 0", borderRadius: 16, overflow: "hidden" }}>
                                    <CanvasNodeStateCard node={node} view={view} theme={theme} scale={scale} handlers={{ onRetry: () => window.retries++, onReloadResource: () => window.reloads++, onOpenTaskDetails: () => window.details++, onCancelTask: () => window.cancels++ }} />
                                </div>
                            </div>;
                        })}
                    </main>
                </ConfigProvider>);
            ` }));
        } }],
    });
    if (!result.success) throw Error(result.logs.join("\n"));
    script = await result.outputs.find(file => file.path.endsWith(".js"))!.text();
    const css = await productCss() + (await Promise.all(result.outputs.filter(file => file.path.endsWith(".css")).map(file => file.text()))).join("\n");
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const dark = new URL(request.url).searchParams.has("dark");
        return new Response(`<html class="${dark ? "dark" : ""}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><div id="root"></div></html>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
    mkdirSync(outputDir, { recursive: true });
}, 60_000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

for (const dark of [true, false]) test(`canvas state colors, progress and recovery actions dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 650 }, reducedMotion: "reduce" });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        await page.evaluate(fixture => Object.assign(window, { fixture, retries: 0, reloads: 0, details: 0, cancels: 0 }), { dark });
        await page.addScriptTag({ content: script });
        const queued = page.getByTestId("state-0");
        await queued.locator(".canvas-node-state").waitFor();
        expect(await queued.locator('[data-tone="neutral"]').count()).toBe(1);
        expect(await queued.getByRole("progressbar").count()).toBe(0);
        expect(await queued.textContent()).not.toContain("65%");
        expect(await queued.textContent()).toContain("前面还有 3 条");
        expect(await page.getByTestId("state-1").getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
        for (const index of [2, 5]) {
            const card = page.getByTestId(`state-${index}`);
            expect(await card.locator('[data-tone="warning"]').count()).toBe(1);
            expect(await card.getByRole("button", { name: "重新生成", exact: true }).count()).toBe(0);
        }
        await page.getByTestId("state-2").getByRole("button", { name: "核对原任务", exact: true }).click();
        await page.getByTestId("state-3").getByRole("button", { name: "继续取回结果", exact: true }).click();
        await page.getByTestId("state-4").getByRole("button", { name: "重新生成", exact: true }).click();
        expect(await page.evaluate("[window.retries, window.reloads, window.details]")).toEqual([1, 1, 1]);
        expect(await page.locator(".canvas-node-state-badge").count()).toBe(6);
        expect(await page.getByTestId("state-1").locator(".canvas-node-state-bar > i").evaluate(element => getComputedStyle(element).animationName)).toBe("none");
        expect(errors).toEqual([]);
        await page.screenshot({ path: resolve(outputDir, dark ? "canvas-dark.png" : "canvas-light.png"), fullPage: true, animations: "disabled" });
    } finally { await page.close(); }
});

test("canvas zoom keeps screen text readable and removes detail before tiny cards overflow", async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 650 } });
    try {
        for (const scale of [1, 0.5, 0.25]) {
            await page.goto(String(server.url));
            await page.evaluate(fixture => Object.assign(window, { fixture, retries: 0, reloads: 0, details: 0, cancels: 0 }), { dark: false, scale });
            await page.addScriptTag({ content: script });
            const card = page.getByTestId("state-4");
            await card.locator(".canvas-node-state").waitFor();
            const frame = (await card.locator(".canvas-node-state-frame").boundingBox())!;
            expect(frame.width).toBeCloseTo(320 * scale, 0);
            const title = card.locator(".canvas-node-state-title");
            expect(await title.isVisible()).toBe(scale > 0.25);
            const running = page.getByTestId("state-1");
            expect(await running.locator(".canvas-node-state-description").isVisible()).toBe(scale === 1);
            if (scale > 0.25) expect((await title.boundingBox())!.height).toBeGreaterThanOrEqual(17);
            expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        }
    } finally { await page.close(); }
});
