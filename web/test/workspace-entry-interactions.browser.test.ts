import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let script: string;
let css: string;
const evidenceDirectory = resolve(import.meta.dir, "../../.local/cache/workspace-entry-review");

beforeAll(async () => {
    const result = await Bun.build({
        entrypoints: ["workspace-entry-harness"], target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "workspace-entry-harness", setup(builder) {
            builder.onResolve({ filter: /^workspace-entry-harness$/ }, () => ({ path: "main", namespace: "entry-fixture" }));
            builder.onResolve({ filter: /^@\/services\/workspace-project-repository$/ }, args =>
                args.importer.endsWith("recycle-bin-dialog.tsx") ? { path: "restore", namespace: "entry-fixture" } : undefined);
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            // 此夹具不经过 Vite 的 glob 转换；省略模型图标资源，保留组件的默认图标降级。
            builder.onLoad({ filter: /model-logo\.tsx$/ }, async args => ({
                loader: "tsx", contents: (await Bun.file(args.path).text()).replaceAll("import.meta.glob", "(() => ({}))"),
            }));
            builder.onLoad({ filter: /.*/, namespace: "entry-fixture" }, args => ({
                loader: "tsx", resolveDir: import.meta.dir,
                contents: args.path === "restore" ? `
                    export async function restoreWorkspaceCanvasProject(project) {
                        window.restored.push(project.id);
                        if (project.id === "failed") throw new Error("模拟后端保存失败");
                    }
                ` : `
                    import { useState } from "react";
                    import { createRoot } from "react-dom/client";
                    import { App, ConfigProvider } from "antd";
                    import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
                    import { WorkspaceEntryCard } from "@/components/canvas/workspace-entry-card";
                    import { CanvasCoverPlaceholder } from "@/components/canvas/canvas-project-card";
                    import { RecycleBinDialog } from "@/components/canvas/recycle-bin-dialog";
                    import { CanvasNodePromptPanel } from "@/components/canvas/canvas-node-prompt-panel";
                    import { FloatingDock } from "@/components/ui/aceternity/floating-dock";
                    import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
                    import { canvasThemes } from "@/lib/canvas-theme";
                    import { getAntThemeConfig } from "@/lib/app-theme";
                    import { useCanvasHistoryStore } from "@/stores/canvas/use-canvas-history-store";
                    import { useCanvasThemeStore } from "@/stores/canvas/use-canvas-theme-store";
                    const dark = new URLSearchParams(location.search).has("dark");
                    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
                    document.documentElement.classList.toggle("dark", dark);
                    useCanvasThemeStore.setState({ theme: dark ? "dark" : "light", active: true });
                    window.restored = [];
                    await useCanvasHistoryStore.persist.rehydrate();
                    const date = "2026-01-01T12:00:00Z";
                    useCanvasHistoryStore.setState({ deletedProjects: ["saved", "failed"].map(id => ({
                        id, title: id === "saved" ? "可恢复的画布" : "保存失败的画布",
                        createdAt: date, updatedAt: date, deletedAt: date, nodeCount: 0,
                        project: { id, title: id, nodes: [], connections: [], createdAt: date, updatedAt: date }
                    })) });
                    function Harness() {
                        const [opened, setOpened] = useState(0);
                        const [editing, setEditing] = useState(false);
                        const [recycleOpen, setRecycleOpen] = useState(false);
                        return <QueryClientProvider client={queryClient}><ConfigProvider theme={getAntThemeConfig(dark)}><App>
                            <main className="app-user-workspace app-product-workspace" style={{ minHeight: "100vh", padding: 24, background: "var(--user-page-bg)", color: "var(--user-ink)" }}>
                                <div className="app-collection-page" style={{ width: "min(100%, 340px)" }}>
                                    <WorkspaceEntryCard ariaLabel="打开示例画布" title="示例画布" updatedAt={date}
                                        cover={<CanvasCoverPlaceholder />} onOpen={() => setOpened(value => value + 1)}
                                        titleEditor={editing ? <input aria-label="画布名称" defaultValue="示例画布" /> : undefined}
                                        actions={<button type="button" className="product-icon-button" aria-label="重命名示例画布" onClick={() => setEditing(true)}>编辑</button>} />
                                </div>
                                <output aria-label="打开次数">{opened}</output>
                                <button onClick={() => setRecycleOpen(true)}>打开回收站</button>
                                <div style={{ position: "relative", marginTop: 24, width: "min(100%, 460px)" }}>
                                    <CanvasNodePromptPanel projectId="example" node={{ id: "image", type: "image", title: "图片", position: { x: 0, y: 0 }, width: 320, height: 220, metadata: { prompt: "为当前作品生成一张图片" } }}
                                        isRunning={false} onPromptChange={() => {}} onConfigChange={() => {}} onGenerate={() => {}} />
                                </div>
                                <div style={{ maxWidth: "100%", marginTop: 24 }}>
                                    <FloatingDock size="navigation" showLabels className="canvas-command-bar" style={canvasDockStyle(canvasThemes[dark ? "dark" : "light"])} items={[
                                        { id: "create", label: "添加节点", icon: <span>+</span>, prominent: true, active: true },
                                        { id: "panel", label: "视图设置", icon: <span>▦</span>, expands: true, active: true },
                                        { id: "snap", label: "网格吸附", icon: <span>⋮</span>, active: true },
                                        { id: "undo", label: "撤销", icon: <span>↶</span>, disabled: true }
                                    ]} />
                                </div>
                                <RecycleBinDialog open={recycleOpen} onClose={() => setRecycleOpen(false)} />
                            </main>
                        </App></ConfigProvider></QueryClientProvider>;
                    }
                    createRoot(document.getElementById("root")).render(<Harness />);
                `,
            }));
        } }],
    });
    if (!result.success) throw Error(result.logs.join("\n"));
    script = await result.outputs.find(file => file.path.endsWith(".js"))!.text();
    css = await productCss();
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ headless: true, executablePath });
    mkdirSync(evidenceDirectory, { recursive: true });
}, 60_000);

afterAll(async () => { await browser?.close(); });

async function mount(page: Page, dark = false) {
    page.setDefaultTimeout(8_000);
    const error = new Promise<never>((_, reject) => page.on("pageerror", reject));
    await page.route("https://vetra.test/**", route => {
        const path = new URL(route.request().url()).pathname;
        return route.fulfill(path === "/app.js" ? { contentType: "text/javascript", body: script }
            : path === "/app.css" ? { contentType: "text/css", body: css }
            : path === "/" ? { contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>' }
            : { status: 404, body: "" });
    });
    await page.goto("https://vetra.test/" + (dark ? "?dark" : ""));
    await Promise.race([page.getByRole("button", { name: "打开示例画布", exact: true }).waitFor(), error]);
}

test("cover and title open the canvas; editing stays isolated", async () => {
    const page = await browser.newPage();
    try {
        await mount(page);
        const cover = page.getByRole("button", { name: "打开示例画布", exact: true });
        await cover.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Space");
        await page.getByRole("button", { name: "示例画布", exact: true }).click();
        expect(await page.getByLabel("打开次数").innerText()).toBe("3");
        await page.getByRole("button", { name: "重命名示例画布", exact: true }).click();
        await page.getByRole("textbox", { name: "画布名称" }).fill("改名");
        await page.keyboard.press("Space");
        expect(await page.getByLabel("打开次数").innerText()).toBe("3");
        expect(await page.getByRole("button", { name: "打开示例画布", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "视图设置", exact: true }).getAttribute("aria-expanded")).toBe("true");
        expect(await page.getByRole("button", { name: "网格吸附", exact: true }).getAttribute("aria-pressed")).toBe("true");
        expect(await page.getByRole("button", { name: "撤销", exact: true }).isDisabled()).toBe(true);
    } finally { await page.close(); }
}, 30_000);

for (const dark of [false, true]) test(`recycle recovery, confirmation and theme (dark=${dark})`, async () => {
    const page = await browser.newPage({ viewport: { width: dark ? 390 : 1280, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await mount(page, dark);
        const addNodeColors = await page.getByRole("button", { name: "添加节点", exact: true }).evaluate(element => {
            const style = getComputedStyle(element);
            return { background: style.backgroundColor, color: style.color };
        });
        expect(addNodeColors.background).toBe(dark ? "rgb(234, 234, 234)" : "rgb(17, 24, 39)");
        expect(addNodeColors.color).toBe(dark ? "rgb(20, 20, 20)" : "rgb(240, 240, 240)");
        const panel = page.locator(".canvas-generation-panel");
        const submit = panel.locator(".canvas-node-composer-submit");
        const panelBounds = await panel.boundingBox();
        const submitBounds = await submit.boundingBox();
        expect(panelBounds).not.toBeNull();
        expect(submitBounds).not.toBeNull();
        expect(submitBounds!.x + submitBounds!.width).toBeLessThanOrEqual(panelBounds!.x + panelBounds!.width);
        await page.getByRole("button", { name: "放大编辑提示词", exact: true }).click();
        await page.getByRole("dialog").waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.screenshot({ path: resolve(evidenceDirectory, dark ? "workspace-dark.png" : "workspace-light.png") });
        await page.getByRole("button", { name: "打开回收站", exact: true }).click();
        await page.getByLabel("全选回收站作品").check();
        await page.getByRole("button", { name: "彻底删除", exact: true }).click();
        await page.screenshot({ path: resolve(evidenceDirectory, dark ? "confirmation-dark.png" : "confirmation-light.png") });
        await page.getByRole("button", { name: /^取\s*消$/ }).click();
        expect(await page.getByRole("heading", { name: "可恢复的画布", exact: true }).count()).toBe(1);
        await page.getByRole("button", { name: "恢复到作品列表", exact: true }).click();
        await page.getByRole("alert").waitFor();
        expect(await page.getByRole("alert").innerText()).toContain("模拟后端保存失败");
        expect(await page.getByRole("heading", { name: "可恢复的画布", exact: true }).count()).toBe(0);
        expect(await page.getByLabel("选择 保存失败的画布").isChecked()).toBe(true);
        expect(await page.evaluate(() => (window as unknown as { restored: string[] }).restored)).toEqual(["saved", "failed"]);
        await page.screenshot({ path: resolve(evidenceDirectory, dark ? "recycle-dark.png" : "recycle-light.png") });
        await page.getByRole("button", { name: "彻底删除", exact: true }).click();
        await page.getByRole("button", { name: "确认删除", exact: true }).click();
        await page.getByText("回收站是空的", { exact: true }).waitFor();
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30_000);
