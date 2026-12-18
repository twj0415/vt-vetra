import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "vite";
import { chromium, type Browser, type Page } from "playwright";
import { getCanvasNodesBounds } from "../src/lib/canvas/canvas-viewport";

setDefaultTimeout(90_000);
let browser: Browser, server: ReturnType<typeof Bun.serve>;
const outputDir = resolve(import.meta.dir, "../../.local/cache/libtv-p1");

beforeAll(async () => {
    const result = await build({ configFile: false, root: resolve(import.meta.dir, ".."), logLevel: "error", resolve: { alias: { "@": resolve(import.meta.dir, "../src") } }, define: { __VETRA_HEAVY_MEDIA_ENABLED__: "false", __APP_VERSION__: '"test"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"' }, build: { write: false, minify: false, rollupOptions: { input: resolve(import.meta.dir, "fixtures/canvas-workbench-harness.tsx") } } });
    if (Array.isArray(result) || !("output" in result)) throw new Error("缺少测试构建");
    const assets = new Map(result.output.map(item => ["/" + item.fileName, item.type === "chunk" ? item.code : item.source]));
    const entry = result.output.find(item => item.type === "chunk" && item.isEntry)!;
    const css = result.output.filter(item => item.type === "asset" && item.fileName.endsWith(".css")).map(item => `<link rel="stylesheet" href="/${item.fileName}">`).join("");
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (assets.has(path)) return new Response(assets.get(path), { headers: { "content-type": path.endsWith(".css") ? "text/css" : "text/javascript" } });
        if (path === "/video.mp4") return new Response(Bun.file(resolve(import.meta.dir, "fixtures/desktop-video-smoke.mp4")));
        if (/^\/short-drama-styles\/[\w-]+\.jpg$/.test(path)) return new Response(Bun.file(resolve(import.meta.dir, "../public", path.slice(1))));
        if (path.startsWith("/api/")) return Response.json({ code: 404, msg: "界面夹具不提供业务接口" }, { status: 404 });
        return new Response(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${css}<div id="root"></div><script type="module" src="/${entry.fileName}"></script></html>`, { headers: { "content-type": "text/html" } });
    } });
    browser = await chromium.launch({ headless: true, executablePath: [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((path): path is string => Boolean(path && existsSync(path))) });
    mkdirSync(outputDir, { recursive: true });
});

afterAll(async () => { await browser?.close(); server?.stop(); });
const windowSelector = "aside.canvas-assistant-sidebar";

async function checkExpandButton(page: Page, label: string, more?: string) {
    const toolbar = page.getByRole("toolbar", { name: "节点快捷工具" });
    const expand = toolbar.getByRole("button", { name: label, exact: true });
    await expand.waitFor();
    const buttons = toolbar.getByRole("button");
    const labels = await buttons.evaluateAll(items => items.map(button => button.getAttribute("aria-label")));
    expect(labels.slice(more ? -2 : -1)).toEqual(more ? [label, more] : [label]);
    expect(await page.locator(".node-element [data-canvas-node-open]").count()).toBe(0);
    if (more) {
        const left = (await expand.boundingBox())!;
        const right = (await buttons.last().boundingBox())!;
        expect(left.y).toBeCloseTo(right.y, 0);
        expect(left.x + left.width).toBeLessThanOrEqual(right.x);
    }
    return expand;
}

test("文档正文支持拖动、取消、展开、查找、全屏和任意格式编辑", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const result = async () => JSON.parse((await page.locator("#doc-result").textContent())!);
    const dialog = page.getByRole("dialog");
    const body = page.locator("[data-canvas-browse]").first();
    try {
        await page.goto(`${server.url}?document`);
        await body.waitFor();
        const inner = body.locator("[data-canvas-wheel-scroll]");
        await inner.hover();
        await page.mouse.wheel(0, 100);
        await page.waitForFunction(() => (document.querySelector('[data-canvas-browse] [data-canvas-wheel-scroll]')?.scrollTop ?? 0) > 0);
        for (const cancel of [true, false]) {
            await page.mouse.move(200, 155);
            await page.mouse.down();
            await page.mouse.move(330, 215, { steps: 5 });
            if (cancel) await page.keyboard.press("Escape");
            await page.mouse.up();
            const position = (await result()).position;
            expect(position.x).toBe(cancel ? 120 : 250);
            expect(Math.abs(position.y - (cancel ? 120 : 180))).toBeLessThanOrEqual(cancel ? 0 : 7);
            expect(await dialog.count()).toBe(0);
        }
        await body.click();
        expect(await body.getByText("展开阅读").count()).toBe(0);
        const expand = await checkExpandButton(page, "展开阅读", "更多节点操作");
        await expand.click();
        await dialog.getByRole("navigation", { name: "文档目录" }).waitFor();
        await dialog.getByPlaceholder("查找正文").fill("窗前");
        await dialog.getByText("1/30", { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "下一个结果" }).click();
        await dialog.getByText("2/30", { exact: true }).waitFor();
        await dialog.getByRole("navigation").getByText("分镜 02 · 收尾").click();
        const viewport = dialog.locator("[data-canvas-wheel-scroll]").first();
        await page.waitForFunction(() => (document.querySelector('[role=dialog] [data-canvas-wheel-scroll]')?.scrollTop ?? 0) > 0);
        const scrollTop = await viewport.evaluate(node => node.scrollTop);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await body.dblclick();
        await dialog.getByRole("navigation").waitFor();
        expect(await viewport.evaluate(node => node.scrollTop)).toBe(scrollTop);
        await dialog.getByRole("button", { name: "编辑", exact: true }).click();
        const editor = dialog.getByRole("textbox", { name: "文档正文" });
        const source = "00:00–00:03 雨夜\n\n角色甲：明天见。\n\n| 画面 | 备注 |\n|---|---|\n| 进站 | 淡出 |";
        await editor.fill(source);
        await editor.press("Control+s");
        await dialog.getByText(/角色甲/).waitFor();
        expect(await dialog.getByText("转为分镜脚本").count()).toBe(0);
        const saved = await result();
        expect(saved.content).toBe(source);
        expect(saved.prompt).toBe(source);
        expect(saved.count).toBe(3);
        expect(saved.video).toBe("原视频提示词");
        await dialog.getByRole("button", { name: "全屏阅读" }).click();
        await dialog.getByRole("button", { name: "退出全屏" }).waitFor();
        expect(await dialog.boundingBox()).toMatchObject({ x: 0, y: 0, width: 1440, height: 900 });
        await dialog.getByRole("button", { name: "编辑", exact: true }).click();
        expect(await editor.inputValue()).toBe(source);
        await editor.fill("临时修改");
        await editor.press("Escape");
        await page.getByRole("button", { name: "继续编辑" }).click();
        await page.getByRole("button", { name: "继续编辑" }).waitFor({ state: "hidden" });
        expect(await editor.inputValue()).toBe("临时修改");
        await editor.press("Escape");
        await page.getByRole("button", { name: "放弃修改" }).click();
        await page.getByRole("button", { name: "放弃修改" }).waitFor({ state: "hidden" });
        await dialog.getByText(/角色甲/).waitFor();
        await page.keyboard.press("Escape");
        await dialog.getByRole("button", { name: "全屏阅读" }).waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect((await result()).content).toBe(source);
        await page.goto(`${server.url}?document&small&large`);
        const title = page.locator("[data-canvas-rename]");
        for (const handle of [body, title]) {
            await handle.hover();
            const { position } = await result();
            const box = (await handle.boundingBox())!;
            await page.mouse.down();
            await page.mouse.move(box.x + box.width / 2 + 63, box.y + box.height / 2 + 42, { steps: 6 });
            await page.mouse.up();
            const moved = (await result()).position;
            expect(Math.abs(moved.x - position.x - 300)).toBeLessThan(10);
            expect(Math.abs(moved.y - position.y - 200)).toBeLessThan(10);
            expect(await dialog.count()).toBe(0);
            expect(await page.getByLabel("节点名称", { exact: true }).count()).toBe(0);
        }
        await title.click();
        await page.getByLabel("节点名称", { exact: true }).press("Escape");
        expect(await body.getByText("展开阅读").count()).toBe(0);
        await expand.click();
        await dialog.getByRole("navigation").waitFor();
        for (const mode of ["readonly", "locked"]) {
            await page.goto(`${server.url}?document&small&${mode}`);
            if (mode === "readonly") {
                await body.hover();
                const onlyButton = await checkExpandButton(page, "展开阅读");
                expect(await page.getByRole("toolbar").getByRole("button").count()).toBe(1);
                await onlyButton.click();
            } else {
                await body.dblclick();
            }
            await dialog.waitFor();
            expect(await dialog.getByText("转为分镜脚本").count()).toBe(0);
            expect(await dialog.getByText("编辑", { exact: true }).count()).toBe(0);
        }
        expect(errors).toEqual([]);
    } finally { await page.close(); }
});
test("21% 视野下双击图片聚焦，Esc 恢复原倍率和位置", async () => {
    const page = await browser.newPage({ viewport: { width: 1250, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&selection&seven&selectionZoom=0.21&mediaFocus`);
        const image = page.locator('[data-node-id="n0"] .canvas-node-shell');
        await image.waitFor();
        const viewport = () => page.evaluate(() => (window as any).selectionState.viewport);
        const initial = await viewport();
        await image.dblclick();
        await page.waitForFunction(() => (window as any).selectionState.viewport.k > 1);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => (window as any).selectionState.viewport.k === 0.21);
        expect(await viewport()).toEqual(initial);
    } finally { await page.close(); }
});
test("18 张图宫格排成五列四行，工具栏在窄屏内完整可用", async () => {
    const page = await browser.newPage({ viewport: { width: 720, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&selection&eighteen`);
        await page.getByRole("button", { name: "排列", exact: true }).click();
        const viewport = await page.evaluate(() => (window as any).selectionState.viewport);
        await page.getByRole("menuitem", { name: "宫格排列" }).click();
        const boxes = await page.locator(".node-element").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
        expect(boxes.length).toBe(18);
        expect(new Set(boxes.map((box) => Math.round(box.x))).size).toBe(5);
        expect(new Set(boxes.map((box) => Math.round(box.y))).size).toBe(4);
        expect(boxes.some((box) => box.right > 720)).toBe(true);
        expect(await page.evaluate(() => (window as any).selectionState.viewport)).toEqual(viewport);
        const dock = await page.locator(".canvas-selection-commands").boundingBox();
        expect(dock && dock.x >= 0 && dock.x + dock.width <= 720 && dock.y + dock.height < boxes[0].top).toBe(true);
    } finally {
        await page.close();
    }
});

test("左下单条工具栏合并设置和缩放，左栏快捷键支持键盘与焦点返回", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const dock = page.locator(".canvas-command-bar");
    const button = (name: string) => dock.getByRole("button", { name, exact: true });
    const labels = () => dock.getByRole("button").evaluateAll(items => items.map(item => item.getAttribute("aria-label")));
    const help = page.getByRole("button", { name: "快捷键", exact: true });
    const shortcuts = page.getByRole("dialog", { name: "画布快捷键" });
    try {
        for (const width of [1280, 360]) {
            await page.setViewportSize({ width, height: width > 720 ? 800 : 570 });
            await page.goto(`${server.url}?chrome&empty&shortcuts${width === 360 ? "&light" : ""}`);
            await page.locator(".canvas-side-rail-add").waitFor();
            await help.waitFor();
            expect(await labels()).toEqual(["抓手工具", "查看全部节点", "整理画布", "缩放画布", "画布设置"]);
            expect(await dock.evaluate(el => el.clientWidth >= el.scrollWidth && el.getBoundingClientRect().height === 38)).toBe(true);
            expect((await button("抓手工具").boundingBox())?.height).toBe(28);
            await help.click();
            expect(await help.getAttribute("aria-expanded")).toBe("true");
            await shortcuts.waitFor();
            await page.keyboard.press("Escape");
            await shortcuts.waitFor({ state: "hidden" });
            await page.keyboard.press("?");
            await shortcuts.waitFor();
            await page.waitForFunction(() => document.activeElement?.classList.contains("canvas-shortcuts-scroll"));
            expect(await shortcuts.evaluate(el => {
                const { left, top, width, height, right } = el.getBoundingClientRect();
                return right <= innerWidth && el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
            })).toBe(true);
            await page.keyboard.press("Tab");
            await page.keyboard.press("Escape");
            await shortcuts.waitFor({ state: "hidden" });
            expect(await help.evaluate(el => document.activeElement === el)).toBe(true);
            await button("画布设置").click();
            await shortcuts.waitFor({ state: "hidden" });
            const settings = page.getByRole("dialog", { name: "画布设置" });
            for (const [label, hint] of [
                ["显示节点连线说明", "关闭后，仅显示悬停或选中节点的相关连线。"],
                ["对齐到网格说明", "拖动节点松手时，按 16 px 间距对齐。"],
            ]) {
                await settings.getByRole("button", { name: label }).hover();
                await page.getByRole("tooltip").filter({ hasText: hint }).waitFor();
            }
            for (const name of ["显示节点连线", "显示小地图", "对齐到网格"]) {
                const toggle = settings.getByRole("switch", { name });
                await toggle.click();
                expect(await toggle.isChecked()).toBe(name !== "显示节点连线");
            }
            await page.screenshot({ path: resolve(outputDir, `dock-settings-${width}.png`), animations: "disabled" });
            await button("缩放画布").click();
            expect(await settings.count()).toBe(0);
            const input = page.getByLabel("输入画布缩放百分比");
            await input.fill("16");
            await input.press("Enter");
            expect(await button("缩放画布").textContent()).toContain("16%");
            await button("缩放画布").click();
            await input.fill("77");
            await input.press("Escape");
            expect(await button("缩放画布").textContent()).toContain("16%");
        }
        await page.goto(`${server.url}?chrome&empty&readonly`);
        await dock.waitFor();
        expect(await labels()).toEqual(["查看全部节点", "缩放画布", "画布设置"]);
    } finally { await page.close(); }
});

test("自动整理各范围都保持视口，点击查看全部节点后才缩放", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    try {
        for (const scope of ["整理选区", "整理助手本轮新增", "整理全部画布"]) {
            const theme = scope === "整理选区" ? "light" : "dark";
            await page.goto(`${server.url}?empty&selection&seven&autoArrange&selectionZoom=1.25&${theme}`);
            await button("整理画布").click();
            const state = () => page.evaluate(() => (window as any).selectionState);
            const before = await state();
            await button(scope).click();
            const after = await state();
            expect(after.nodes).not.toEqual(before.nodes);
            expect(after.viewport).toEqual(before.viewport);
            expect(after.connections).toEqual(before.connections);
            const [source, output] = after.nodes;
            expect(output.position.x).toBeGreaterThan(source.position.x + source.width);
            expect(output.position.y).toBe(source.position.y);
            const bounds = getCanvasNodesBounds(after.nodes)!;
            expect(bounds.right - bounds.left).toBeGreaterThan(bounds.bottom - bounds.top);
        }
        await button("查看全部节点").click();
        await page.waitForFunction(() => (window as any).selectionState.viewport.k < 1);
    } finally {
        await page.close();
    }
});

test("低倍率手动创建立即可见，操作后停止跟随，定位后能返回原视野", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&selection&placement&selectionZoom=0.05`);
        const add = page.getByRole("button", { name: "新建图片", exact: true });
        await add.waitFor();
        const captured = await page.evaluateHandle(() => (window as any).captureView());
        expect(await captured.evaluate(view => view.stillCurrent())).toBe(true);
        await add.click();
        expect(await captured.evaluate(view => view.stillCurrent())).toBe(false);
        const { nodes, viewport } = await page.evaluate(() => (window as any).selectionState);
        const image = nodes.at(-1);
        expect(image.type).toBe("image");
        expect(Math.max(image.width, image.height) * viewport.k).toBeGreaterThanOrEqual(199);
        expect(image.position.x * viewport.k + viewport.x).toBeGreaterThanOrEqual(23);
        expect((image.position.y + image.height) * viewport.k + viewport.y).toBeLessThanOrEqual(681);
        const restore = await page.evaluateHandle(() => {
            const api = window as any;
            return api.revealNewNodes([{ ...api.selectionState.nodes.at(-1), position: { x: -9800, y: -10200 } }]);
        });
        await page.waitForFunction(() => (window as any).selectionState.viewport.x > 0);
        await restore.evaluate(callback => callback());
        await page.waitForFunction(initial => (window as any).selectionState.viewport.x === initial.x, viewport);
        expect(await page.evaluate(() => (window as any).selectionState.viewport)).toEqual(viewport);
    } finally {
        await page.close();
    }
});

async function checkGroupPreview(page: Page) {
    const frame = page.locator('[data-canvas-frame-collapsed="true"]');
    await page.waitForFunction(() => {
        const images = document.querySelectorAll<HTMLImageElement>('[data-canvas-frame-collapsed="true"] img');
        return images.length === 9 && Array.from(images).every((image) => image.naturalWidth > 0);
    });
    const bounds = (await frame.boundingBox())!;
    const header = (await frame.locator("[data-canvas-frame-header]").boundingBox())!;
    const images = await frame.locator("img").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
    for (const image of images) {
        expect(image.width > 0 && image.height > 0).toBe(true);
        expect(image.top).toBeGreaterThanOrEqual(header.y + header.height - 0.1);
        expect(image.bottom).toBeLessThanOrEqual(bounds.y + bounds.height);
        expect(image.left >= bounds.x && image.right <= bounds.x + bounds.width).toBe(true);
    }
    return frame;
}

test("缩小画布折叠分组后九张预览均可解码，标题不遮挡图片且箭头能展开", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const requests: string[] = [];
    try {
        await page.route("**/resources/group-preview/file*", (route) => {
            const request = route.request();
            requests.push(request.resourceType());
            if (request.resourceType() === "image" || !request.url().endsWith("?proxy=1")) return route.fulfill({ status: 403 });
            return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
        });
        await page.goto(`${server.url}?empty&selection&resourceImages&selectionZoom=0.46`);
        await button("打组").click();
        const groupTools = page.getByRole("group", { name: "分组工具" });
        await groupTools.getByRole("button", { name: "查看组内容" }).waitFor();
        const labels = await groupTools.getByRole("button").evaluateAll(items => items.map(button => button.getAttribute("aria-label")));
        expect(labels.slice(-2)).toEqual(["查看组内容", "更多操作"]);
        await button("折叠分组").click();
        const frame = await checkGroupPreview(page);
        expect(await frame.locator('img[src^="blob:"]').count()).toBe(4);
        await button("展开分组").click();
        await button("折叠分组").waitFor();
        await page.waitForFunction(() => {
            const images = document.querySelectorAll<HTMLImageElement>(".node-element img");
            return images.length === 9 && Array.from(images).every((image) => image.naturalWidth > 0);
        });
        expect(requests).toHaveLength(1);
    } finally {
        await page.close();
    }
});

test("七张横图创建分镜组和引用组，远景标题和连接点避让相邻节点，组内可重新排列", async () => {
    for (const [theme, name] of [["dark", "分镜组"], ["light", "引用组"]]) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(5000);
        const choose = async (menu: string, item: string) => {
            await page.getByRole("button", { name: menu, exact: true }).click();
            await page.getByRole("menuitem", { name: item, exact: true }).click();
        };
        try {
            await page.goto(`${server.url}?empty&selection&seven&selectionZoom=0.32&${theme}`);
            await choose("更多操作", `创建${name}`);
            const header = page.locator("[data-canvas-frame-header]");
            await header.waitFor();
            const first = page.locator('[data-node-id="n0"]');
            await first.hover();
            const rail = first.locator('[data-canvas-connection-rail="right"]');
            const boxes = await page.locator(".node-element").evaluateAll(elements => elements.map(element => ({
                image: element.getBoundingClientRect().toJSON(),
                title: element.querySelector(".canvas-node-external-header")!.getBoundingClientRect().toJSON(),
            })));
            expect(boxes.length).toBe(7);
            const groupHeader = (await header.boundingBox())!;
            const handle = (await rail.boundingBox())!;
            expect(handle.x + handle.width).toBeLessThan(boxes[1].image.left);
            expect(handle.width).toBeGreaterThan(15);
            expect(boxes[0].image.width).toBeCloseTo(720 * 0.32, 1);
            for (const [index, box] of boxes.entries()) {
                const previousBottom = index < 3 ? groupHeader.y + groupHeader.height : boxes[index - 3].image.bottom;
                expect(box.title.top).toBeGreaterThan(previousBottom);
                expect(box.title.bottom).toBeCloseTo(box.image.top, 1);
                expect(box.image.top).toBeCloseTo(boxes[Math.floor(index / 3) * 3].image.top, 1);
                expect(box.image.left).toBeCloseTo(boxes[index % 3].image.left, 1);
            }
            await page.screenshot({ path: resolve(outputDir, `media-group-${theme}.png`), animations: "disabled" });
            const state = () => page.evaluate(() => (window as any).selectionState);
            const original = await state();
            await choose("排列", "垂直排列");
            const column = await state();
            expect(column.viewport).toEqual(original.viewport);
            expect(column.nodes[6].position.x).toBe(column.nodes[0].position.x);
            expect(column.nodes[6].position.y).toBeGreaterThan(column.nodes[4].position.y);
            await page.getByRole("button", { name: "排列", exact: true }).click();
            const grid = page.getByRole("menuitem", { name: "宫格排列" });
            const menu = page.locator(".canvas-arrangement-menu");
            await grid.waitFor();
            await menu.screenshot({ path: resolve(outputDir, `arrangement-seven-${theme}.png`), animations: "disabled" });
            const icons = await menu.getByRole("menuitem").locator("svg.lucide").evaluateAll(items => items.map(item => item.getBoundingClientRect().width));
            expect(icons).toEqual([16, 16, 16, 16]);
            const bounds = (await menu.boundingBox())!;
            expect(bounds.width).toBeLessThanOrEqual(160);
            expect(bounds.height).toBeLessThanOrEqual(180);
            await grid.click();
            const restored = await state();
            expect(restored.viewport).toEqual(original.viewport);
            expect(restored.nodes).toEqual(original.nodes);
            expect(restored.connections).toEqual(original.connections);
        } finally {
            await page.close();
        }
    }
});

test("分镜组和引用组可以改背景、取消打组，保留成员位置、内容和连线", async () => {
    for (const [theme, name] of [["dark", "分镜组"], ["light", "引用组"]]) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(5000);
        try {
            await page.goto(`${server.url}?empty&selection&seven&selectionZoom=0.32&${theme}`);
            await page.getByRole("button", { name: "更多操作" }).click();
            await page.getByRole("menuitem", { name: `创建${name}` }).click();
            const state = () => page.evaluate(() => (window as any).selectionState);
            const original = await state();
            await page.getByRole("button", { name: "背景色" }).click();
            await page.getByRole("button", { name: "蓝色" }).click();
            await page.getByRole("button", { name: "背景色" }).click();
            expect((await state()).nodes[7].metadata.frame.background).toEqual({ color: "#568AFF", opacity: 15 });
            await page.getByRole("button", { name: "更多操作" }).click();
            await page.getByRole("menuitem", { name: "删除分组及内容" }).click();
            const dialog = page.getByRole("dialog");
            await dialog.getByRole("button", { name: /取\s*消/ }).click();
            await dialog.waitFor({ state: "hidden" });
            await page.getByRole("button", { name: "取消打组" }).click();
            const ungrouped = await state();
            expect(ungrouped.connections).toEqual(original.connections);
            const expected = original.nodes.slice(0, 7).map(({ parentId, metadata, ...node }) => ({
                ...node, metadata: { ...metadata, referenceSetId: undefined },
            }));
            expect(ungrouped.nodes).toEqual(expected);
        } finally {
            await page.close();
        }
    }
});

test("移出引用组的部分成员时同步更新成员归属和组内顺序", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&selection&seven&selectionZoom=0.32`);
        await page.getByRole("button", { name: "更多操作" }).click();
        await page.getByRole("menuitem", { name: "创建引用组" }).click();
        const state = () => page.evaluate(() => (window as any).selectionState);
        const grouped = await state();
        await page.locator('[data-node-id="n0"]').click();
        await page.locator('[data-node-id="n1"]').click({ modifiers: ["Shift"] });
        await page.getByRole("button", { name: "移出分组" }).click();
        const after = await state();
        expect(after.nodes[7].metadata.referenceAssetNodeIds).toEqual(["n2", "n3", "n4", "n5", "n6"]);
        for (const member of after.nodes.slice(0, 2)) {
            expect(member.parentId).toBeUndefined();
            expect(member.metadata.referenceSetId).toBeUndefined();
        }
        expect(after.nodes.slice(2, 7)).toEqual(grouped.nodes.slice(2, 7));
        expect(after.connections).toEqual(grouped.connections);
    } finally {
        await page.close();
    }
});

test("右键取消已有分镜组，保留七张图与组外脚本的镜头绑定和连线", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&selection&linkedStoryboard&selectionZoom=0.32`);
        const state = () => page.evaluate(() => (window as any).selectionState);
        const header = page.locator("[data-canvas-frame-header]");
        await header.getByText("分镜", { exact: true }).waitFor();
        const before = await state();
        await header.click({ button: "right" });
        const menu = page.locator("[data-canvas-context-menu]");
        await menu.getByRole("button", { name: "取消打组" }).click();
        const after = await state();
        expect(after.nodes).toEqual(before.nodes.slice(0, 8).map(({ parentId, ...node }) => node));
        expect(after.connections).toEqual(before.connections);
        await page.getByRole("button", { name: "打组", exact: true }).click();
        expect((await state()).nodes[8].metadata.workflowKind).toBeUndefined();
        expect(await header.getByText("分镜", { exact: true }).count()).toBe(0);
    } finally {
        await page.close();
    }
});

test("上下已有素材时七图宫格原地重排，重复点击仍保留组框左上角和视口", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&selection&legacyStoryboard&neighbors&selectionZoom=0.26`);
        const arrange = page.getByRole("button", { name: "排列", exact: true });
        await arrange.waitFor();
        const state = () => page.evaluate(() => (window as any).selectionState);
        const before = await state();
        const grid = async () => {
            await arrange.click();
            await page.getByRole("menuitem", { name: "宫格排列" }).click();
            return state();
        };
        const after = await grid();
        const frame = after.nodes[7];
        expect(frame.position).toEqual(before.nodes[7].position);
        expect(frame.position.y + frame.height).toBeLessThan(after.nodes[9].position.y);
        expect(after.nodes.slice(8)).toEqual(before.nodes.slice(8));
        expect(after.viewport).toEqual(before.viewport);
        expect(after.connections).toEqual(before.connections);
        expect(after.nodes[6].position.x).toBe(after.nodes[0].position.x);
        expect(after.nodes[6].position.y).toBeGreaterThan(after.nodes[5].position.y);
        expect(await grid()).toEqual(after);
        await page.locator(".canvas-arrangement-menu").waitFor({ state: "hidden" });
        await page.screenshot({ path: resolve(outputDir, "arrangement-in-place.png"), animations: "disabled" });
    } finally {
        await page.close();
    }
});

test("旧版三列分镜组手动重排后按镜号恢复顺序，折叠副本可独立解组", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&selection&legacyStoryboard&selectionZoom=0.32`);
        const arrange = page.getByRole("button", { name: "排列", exact: true });
        await arrange.waitFor();
        const state = () => page.evaluate(() => (window as any).selectionState);
        const before = await state();
        expect(before.nodes[0].position.y).toBe(858);
        await arrange.click();
        await page.getByRole("menuitem", { name: "宫格排列" }).click();
        const after = await state();
        expect(after.viewport).toEqual(before.viewport);
        const frame = after.nodes[7];
        expect(frame.position).toEqual(before.nodes[7].position);
        expect(frame.title).toBe("原分镜");
        expect(frame.metadata.frame).toEqual({ collapsed: false, expandedWidth: frame.width, expandedHeight: frame.height });
        for (let index = 0; index < 7; index++) {
            expect(after.nodes[index]).toEqual({ ...before.nodes[index], position: {
                x: frame.position.x + 24 + (index % 3) * (720 + 72),
                y: frame.position.y + 128 + Math.floor(index / 3) * (405 + 72),
            } });
        }
        expect(after.connections).toEqual(before.connections);
        await page.getByRole("button", { name: "创建副本", exact: true }).click();
        const copied = await state();
        expect(copied.nodes[15].metadata.workflowKind).toBe("storyboard");
        await page.getByRole("button", { name: "折叠", exact: true }).click();
        await page.getByRole("button", { name: "取消打组" }).click();
        const ungrouped = await state();
        expect(ungrouped.nodes.slice(0, 8)).toEqual(after.nodes);
        expect(ungrouped.nodes.slice(8)).toEqual(copied.nodes.slice(8, 15).map(({ parentId, ...node }) => node));
        expect(ungrouped.connections).toEqual(copied.connections);
    } finally {
        await page.close();
    }
});

test("多选排列与普通打组保留九个节点、组色及连线", async () => {
    for (const theme of ["dark", "light"]) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(5000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const choose = async (name: string, item: string) => {
            await button(name).click();
            await page.getByRole("menuitem", { name: item, exact: true }).click();
        };
        try {
            await page.goto(`${server.url}?empty&selection&${theme}`);
            const state = () => page.evaluate(() => (window as any).selectionState);
            await button("排列").waitFor();
            const original = await state();
            await button("排列").click();
            const rowIcon = page.getByRole("menuitem", { name: "水平排列" }).locator("svg.lucide");
            const icon = await rowIcon.innerHTML();
            await page.getByText("宽松", { exact: true }).click();
            expect(await rowIcon.innerHTML()).toBe(icon);
            expect(await state()).toEqual(original);
            await page.screenshot({ path: resolve(outputDir, `arrangement-menu-${theme}.png`), animations: "disabled" });
            await page.getByRole("menuitem", { name: "水平排列" }).click();
            const row = (await state()).nodes;
            expect(row[1].position.x - row[0].position.x - row[0].width).toBe(72 * 1.5);
            for (const [name, columns] of [["水平排列", 9], ["垂直排列", 1], ["按连线整理", 2], ["宫格排列", 3]] as const) {
                await choose("排列", name);
                expect((await state()).viewport).toEqual(original.viewport);
                const boxes = await page.locator(".node-element").evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().toJSON()));
                expect(boxes.length).toBe(9);
                expect(new Set(boxes.map((box) => Math.round(box.x))).size).toBe(columns);
                for (const [index, box] of boxes.entries()) {
                    for (const other of boxes.slice(index + 1)) {
                        expect(box.right < other.left || other.right < box.left || box.bottom < other.top || other.bottom < box.top).toBe(true);
                    }
                }
            }
            const grid = await state();
            await button("打组").click();
            await button("背景色").waitFor();
            const grouped = await state();
            expect(grouped.nodes.slice(0, 9).map(({ parentId, ...node }) => node)).toEqual(grid.nodes);
            await button("编辑名称：分组 1").click();
            await page.getByLabel("分组名称").fill("角色资产");
            await page.getByLabel("分组名称").press("Enter");
            await button("背景色").click();
            await button("蓝色").click();
            await button("背景色").click();
            await button("折叠").click();
            await checkGroupPreview(page);
            await button("展开").click();
            await choose("排列", "水平排列");
            const arranged = await state();
            expect(arranged.nodes[9].title).toBe("角色资产");
            expect(arranged.nodes[9].metadata.frame.background).toEqual({ color: "#568AFF", opacity: 15 });
            expect(arranged.nodes[9].width).toBeGreaterThan(9 * 320);
            await button("取消打组").click();
            const ungrouped = await state();
            expect(ungrouped.connections).toEqual(original.connections);
            expect(ungrouped.nodes).toEqual(arranged.nodes.slice(0, 9).map(({ parentId, ...node }) => node));
            await button("创建副本").click();
            const copies = await state();
            expect(copies.nodes.length).toBe(18);
            expect(copies.connections.length).toBe(2);
            expect(copies.connections[1].fromNodeId).toBe(copies.nodes[9].id);
            expect(copies.connections[1].toNodeId).toBe(copies.nodes[10].id);
            await choose("更多操作", "创建分镜组");
            const storyboard = await state();
            expect(storyboard.nodes[18].metadata.workflowKind).toBe("storyboard");
            expect(storyboard.nodes[9].metadata.shotIndex).toBe(1);
            expect(storyboard.nodes[0].metadata.shotIndex).toBe(undefined);
            expect(errors).toEqual([]);
        } finally {
            await page.close();
        }
    }
});
async function fixture(page: Page, script: string) { return page.evaluate(script); }
async function rect(page: Page) {
    const box = await page.locator(windowSelector).boundingBox();
    if (!box) throw new Error("未找到 Agent 窗口");
    return box;
}

async function dragAssistant(page: Page, dx: number, dy = 0) {
    const header = (await page.locator(".canvas-assistant-header h2").boundingBox())!;
    const x = header.x + header.width - 3;
    const y = header.y + header.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
}

test("自由画布的工具栏和双击菜单都可手动添加角色卡", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?empty&chrome`);
        const hint = page.locator(".canvas-freeform-empty-hint");
        await hint.waitFor();
        const box = (await hint.boundingBox())!;
        await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
        await page.getByRole("button", { name: "角色卡", exact: true }).click();
        const create = page.getByRole("dialog", { name: "添加角色卡" });
        await create.getByRole("button", { name: /^取\s*消$/u }).click();
        await create.waitFor({ state: "hidden" });

        await page.getByRole("button", { name: "添加节点", exact: true }).click();
        await page.getByRole("button", { name: "角色卡", exact: true }).click();
        await create.getByRole("button", { name: "添加到画布" }).click();
        await create.getByText("请输入角色名称").waitFor();
        await create.getByLabel("角色名称").fill("毛毛");
        await create.getByLabel("外貌设定").fill("蓝色外套");
        await create.locator('input[type="file"]').setInputFiles({ name: "三视图.png", mimeType: "image/png",
            buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/R4sAAAAASUVORK5CYII=", "base64") });
        await create.getByRole("button", { name: "添加到画布" }).click();
        await create.waitFor({ state: "hidden" });
        await page.getByText("蓝色外套", { exact: true }).waitFor();
        const reference = page.getByRole("img", { name: "毛毛", exact: true });
        await reference.waitFor();
        expect(await reference.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

        await page.getByRole("button", { name: "编辑角色卡", exact: true }).click();
        const edit = page.getByRole("dialog", { name: "编辑角色卡" });
        expect(await edit.getByLabel("角色名称").inputValue()).toBe("毛毛");
        await edit.getByLabel("外貌设定").fill("黄色外套");
        await edit.getByRole("button", { name: "移除参考图" }).click();
        await edit.getByRole("button", { name: /^保\s*存$/u }).click();
        await page.getByText("黄色外套", { exact: true }).waitFor();
        await reference.waitFor({ state: "hidden" });
    } finally {
        await page.close();
    }
});

test("空画布中央只显示双击提示，两个添加节点入口均移除占位命令", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${server.url}?empty&chrome`);
    const hint = page.locator(".canvas-freeform-empty-hint");
    await hint.waitFor();
    expect(await hint.textContent()).toBe("双击画布 · 自由生成节点");
    expect(await page.locator(".canvas-freeform-empty-action").count()).toBe(0);
    expect(await page.getByRole("button", { name: /或让助手搭个草案/ }).count()).toBe(0);
    await page.getByRole("button", { name: "添加节点", exact: true }).click();
    const imageCommand = page.getByRole("button", { name: "图片", exact: true });
    await imageCommand.waitFor();
    await page.keyboard.press("Escape");
    await imageCommand.waitFor({ state: "hidden", timeout: 2500 });
    await page.getByRole("button", { name: "添加节点", exact: true }).click();
    await imageCommand.waitFor();
    expect(await page.getByRole("button", { name: "文档", exact: true }).count()).toBe(1);
    for (const name of ["分镜脚本", "脚本", "逐帧拉片", "智能剪辑"]) {
        expect(await page.getByRole("button", { name, exact: true }).count()).toBe(0);
    }
    await imageCommand.click();
    expect(await page.getByLabel("已执行命令").textContent()).toBe("image");
    await imageCommand.waitFor({ state: "hidden" });
    const hintBox = (await hint.boundingBox())!;
    await page.mouse.dblclick(hintBox.x + hintBox.width / 2, hintBox.y + hintBox.height / 2);
    const contextMenu = page.locator(".canvas-create-menu-surface");
    await contextMenu.waitFor();
    expect(await contextMenu.getByRole("button", { name: "文档", exact: true }).count()).toBe(1);
    for (const name of ["分镜脚本", "脚本", "逐帧拉片", "智能剪辑"]) {
        expect(await contextMenu.getByText(name, { exact: true }).count()).toBe(0);
    }
    await contextMenu.getByRole("button", { name: "文本", exact: true }).click();
    expect(await page.getByLabel("已执行命令").textContent()).toBe("text");
    const tokens = await page.evaluate(() => ({ outside: getComputedStyle(document.querySelector("#outside-canvas")!).getPropertyValue("--canvas-agent-surface"), inside: getComputedStyle(document.querySelector("main")!).getPropertyValue("--canvas-agent-surface") }));
    expect(tokens.outside.trim()).toBe("");
    expect(tokens.inside.trim()).toBe("#1f1f1f");
    await page.screenshot({ path: resolve(outputDir, "empty-dark.png"), fullPage: true, animations: "disabled" });
    await fixture(page, "window.canvasWorkbenchFixture.setTheme('light')");
    await page.waitForFunction(() => document.querySelector("main")?.getAttribute("data-canvas-theme") === "light");
    expect(await page.locator("main").evaluate(element => getComputedStyle(element).getPropertyValue("--canvas-agent-input").trim())).toBe("#ffffff");
    await page.screenshot({ path: resolve(outputDir, "empty-light.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "打开画布助手" }).click();
    await page.getByLabel("创作草稿").waitFor();
    expect(errors).toEqual([]);
    await page.close();
});

  test("助手入口支持拖动、键盘打开、位置记忆和视口边界", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${server.url}/?empty&chrome`);
    const launcher = page.getByRole("button", { name: "打开画布助手" });
    const close = page.getByRole("button", { name: "关闭画布助手", exact: true });
    await launcher.waitFor();
    const initial = (await launcher.boundingBox())!;
    const startX = initial.x + initial.width / 2;
    const startY = initial.y + initial.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 150, startY - 100, { steps: 8 });
    await page.mouse.up();

    const moved = (await launcher.boundingBox())!;
    expect(moved.x).toBeCloseTo(initial.x - 150);
    expect(moved.y).toBeCloseTo(initial.y - 100);
    expect(await close.count()).toBe(0);

    await launcher.press("Enter");
    await close.waitFor();
    await close.click();
    await launcher.waitFor();
    expect(await launcher.boundingBox()).toEqual(moved);

    await page.reload();
    await launcher.waitFor();
    expect(await launcher.boundingBox()).toEqual(moved);

    await page.setViewportSize({ width: 960, height: 640 });
    try {
      const resized = (await launcher.boundingBox())!;
      expect(resized.x + resized.width).toBeLessThan(960);
      expect(resized.y + resized.height).toBeLessThan(640);
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  });

  test("浮窗拖动、八向缩放、停靠切换和关闭重开保留草稿", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${server.url}?nodes`);
    await page.getByLabel("创作草稿").fill("继续我的短剧创作");
    await page.getByRole("button", { name: "浮动画布助手", exact: true }).click();
    const initial = await rect(page);
    await dragAssistant(page, -160, 40);
    expect((await rect(page)).x).toBeLessThan(initial.x - 100);
    expect(await page.locator(".canvas-assistant-window-edge").count()).toBe(8);
    const handle = (await page.locator(".edge-sw").boundingBox())!;
    const beforeResize = await rect(page);
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down(); await page.mouse.move(handle.x - 60, handle.y - 80, { steps: 5 }); await page.mouse.up();
    const resized = await rect(page);
    expect(resized.width).toBeGreaterThan(beforeResize.width + 40);
    expect(resized.height).toBeLessThan(beforeResize.height - 60);
    await dragAssistant(page, -32);
    expect((await rect(page)).x).toBeCloseTo(resized.x - 32, 0);
    await page.screenshot({ path: resolve(outputDir, "nodes-floating-dark.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "停靠画布助手", exact: true }).click();
    expect(await page.locator(".is-docked").count()).toBe(1);
    expect(await page.getByLabel("创作草稿").inputValue()).toBe("继续我的短剧创作");
    const beforeDockResize = await rect(page);
    await page.getByRole("button", { name: "调整画布助手宽度", exact: true }).focus();
    await page.keyboard.press("ArrowLeft");
    expect((await rect(page)).width).toBeCloseTo(beforeDockResize.width + 16, 0);
    await page.screenshot({ path: resolve(outputDir, "nodes-docked-dark.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "浮动画布助手", exact: true }).click();
    expect((await rect(page)).x).toBeCloseTo(resized.x - 32, 0);
    await page.getByRole("button", { name: "关闭画布助手", exact: true }).click();
    await fixture(page, "window.canvasWorkbenchFixture.setOpen(true)");
    expect(await page.getByLabel("创作草稿").inputValue()).toBe("继续我的短剧创作");
    expect(errors).toEqual([]);
    await page.close();
});

test("窗口偏好按账号保存，视口变小仍可触达，移动端使用抽屉", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${server.url}?nodes`);
    await page.getByRole("button", { name: "浮动画布助手", exact: true }).click();
    await dragAssistant(page, -32);
    const saved = await rect(page);
    await page.reload();
    expect((await rect(page)).x).toBeCloseTo(saved.x, 0);
    await fixture(page, "window.canvasWorkbenchFixture.setActiveUserScope('canvas-window-b')");
    expect((await rect(page)).x).toBeGreaterThan(saved.x + 20);
    expect(await page.locator(".is-docked").count()).toBe(1);
    await fixture(page, "window.canvasWorkbenchFixture.setActiveUserScope('canvas-window-a')");
    expect(await page.locator(".is-floating").count()).toBe(1);
    expect((await rect(page)).x).toBeCloseTo(saved.x, 0);
    await page.setViewportSize({ width: 1100, height: 640 });
    await page.waitForFunction(() => { const box = document.querySelector("aside.canvas-assistant-sidebar")?.getBoundingClientRect(); return box && box.right <= innerWidth && box.bottom <= innerHeight; });
    const smaller = await rect(page);
    expect(smaller.x).toBeGreaterThanOrEqual(0);
    expect(smaller.y).toBeGreaterThanOrEqual(48);
    await page.getByLabel("创作草稿").fill("窄屏继续");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".canvas-assistant-drawer").waitFor();
    expect(await page.getByLabel("创作草稿").inputValue()).toBe("窄屏继续");
    expect(await page.locator(".canvas-assistant-mobile").evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: resolve(outputDir, "assistant-mobile-dark.png"), fullPage: true, animations: "disabled" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(windowSelector).waitFor();
    expect(await page.getByLabel("创作草稿").inputValue()).toBe("窄屏继续");
    await page.close();
});

test("节点铅笔可发现、单击编辑并保存，只读状态禁止编辑", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await page.goto(`${server.url}?nodes&empty&light`);
    const pencil = page.locator(".canvas-node-title-edit-icon");
    expect(await pencil.isVisible()).toBe(true);
    await page.getByRole("button", { name: "编辑节点名称：故事梗概", exact: true }).click();
    await page.getByRole("textbox", { name: "节点名称", exact: true }).fill("新的故事");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "编辑节点名称：新的故事", exact: true }).waitFor();
    expect(await page.locator(".canvas-node-shell").evaluate(element => parseFloat(getComputedStyle(element).transitionDuration))).toBeLessThanOrEqual(0.001);
    await page.screenshot({ path: resolve(outputDir, "selected-node-light.png"), fullPage: true, animations: "disabled" });
    await page.goto(`${server.url}?nodes&empty&readonly`);
    expect(await page.getByRole("button", { name: /编辑节点名称/ }).count()).toBe(0);
    await page.close();
});

test("助手浮窗覆盖添加节点菜单，空画布提示固定在画布中央", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${server.url}?chrome`);
    await page.locator("[data-canvas-grid-layer]").waitFor();
    expect(await page.locator(".canvas-main-toolbar").isVisible()).toBe(true);
    await page.getByRole("button", { name: "浮动画布助手", exact: true }).click();
    const floatingViewport = await page.locator("[data-canvas-viewport]").boundingBox();
    expect(floatingViewport!.width).toBe(1440);
    const hintLocator = page.locator(".canvas-freeform-empty-hint");
    const hint = (await hintLocator.boundingBox())!;
    const hintCenter = { x: hint.x + hint.width / 2, y: hint.y + hint.height / 2 };
    expect(hintCenter.x).toBeCloseTo(floatingViewport!.x + floatingViewport!.width / 2, 0);
    expect(hintCenter.y).toBeCloseTo(floatingViewport!.y + floatingViewport!.height / 2, 0);
    const chromeLayout = await page.evaluate(() => {
        const cluster = document.querySelector<HTMLElement>(".canvas-topbar-project-cluster");
        const titleBlock = document.querySelector<HTMLElement>(".canvas-topbar-title-block");
        const composer = document.querySelector<HTMLElement>(".canvas-assistant-composer");
        const footer = composer?.querySelector<HTMLElement>(".canvas-assistant-composer-footer");
        const settings = composer?.querySelector<HTMLElement>(".canvas-assistant-composer-settings");
        return {
            clusterWrap: cluster ? getComputedStyle(cluster).flexWrap : null,
            titleDirection: titleBlock ? getComputedStyle(titleBlock).flexDirection : null,
            composerDirection: composer ? getComputedStyle(composer).flexDirection : null,
            footerWrap: footer ? getComputedStyle(footer).flexWrap : null,
            settingsWrap: settings ? getComputedStyle(settings).flexWrap : null,
        };
    });
    expect(chromeLayout.clusterWrap).toBe("nowrap");
    expect(chromeLayout.titleDirection).toBe("row");
    expect(chromeLayout.composerDirection).toBe("column");
    expect(chromeLayout.footerWrap).toBe("nowrap");
    expect(chromeLayout.settingsWrap).toBe("nowrap");
    await page.screenshot({ path: resolve(outputDir, "workbench-floating-dark.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "素材库", exact: true }).click();
    await page.locator("#canvas-side-panel").waitFor();
    const before = await fixture(page, "window.canvasWorkbenchFixture.getViewport()");
    await page.locator("#canvas-side-panel").hover();
    await page.mouse.wheel(0, 180);
    await page.getByLabel("创作草稿").hover();
    await page.mouse.wheel(0, 180);
    expect(await fixture(page, "window.canvasWorkbenchFixture.getViewport()")).toEqual(before);
    await page.screenshot({ path: resolve(outputDir, "workbench-assets-dark.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: "关闭资产面板", exact: true }).click();
    await page.mouse.dblclick(hintCenter.x, hintCenter.y);
    const menu = page.locator(".canvas-create-menu-surface");
    await menu.waitFor();
    const menuBox = (await menu.boundingBox())!;
    const overlap = { x: menuBox.x + menuBox.width / 2, y: menuBox.y + 40 };
    expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".canvas-create-menu-surface")), overlap)).toBe(true);
    await fixture(page, "window.canvasWorkbenchFixture.setAssistantRect({ x: 550, y: 100, width: 500, height: 660 })");
    await page.waitForFunction(() => document.querySelector("aside.canvas-assistant-sidebar")?.getBoundingClientRect().left === 550);
    expect(await hintLocator.boundingBox()).toEqual(hint);
    expect(await menu.isVisible()).toBe(true);
    expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest("aside.canvas-assistant-sidebar")), overlap)).toBe(true);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "停靠画布助手", exact: true }).click();
    const dockedViewport = await page.locator("[data-canvas-viewport]").boundingBox();
    expect(dockedViewport!.width).toBeCloseTo(1440 - (await rect(page)).width, 0);
    await fixture(page, "window.canvasWorkbenchFixture.setTheme('light')");
    await page.screenshot({ path: resolve(outputDir, "workbench-docked-light.png"), fullPage: true, animations: "disabled" });
    const geometry = await page.evaluate(() => Object.fromEntries(["[data-canvas-viewport]", ".canvas-main-toolbar", ".canvas-assistant-sidebar", ".canvas-freeform-empty-hint"].map(selector => { const box = document.querySelector(selector)!.getBoundingClientRect(); return [selector, { x: box.x, y: box.y, width: box.width, height: box.height }]; })));
    writeFileSync(resolve(outputDir, "workbench-geometry.json"), JSON.stringify({ viewport: { width: 1440, height: 900 }, fixture: "实际 UI 组件组合；不含业务 API 和模型", geometry }, null, 2));
    expect(errors).toEqual([]);
    await page.close();
});

test("切回生成版本后，播放后点击视频画面可重新打开生成面板，播放控件独立响应", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?video-interaction`);
        const node = page.locator('[data-node-id="clip"]');
        const panel = page.locator('.canvas-generation-panel[data-generation-mode="video"]');
        const player = node.locator(".canvas-video-player");
        const video = player.locator("video");
        const playButton = player.locator(".vds-play-button:visible");
        await node.click({ position: { x: 70, y: 70 } });
        await panel.waitFor();
        await panel.getByText("镜头拉远", { exact: true }).first().waitFor();
        await page.mouse.click(1000, 150);
        await panel.waitFor({ state: "hidden" });
        await node.getByRole("button", { name: "播放 分镜03" }).click();
        await page.waitForFunction(() => (document.querySelector("video")?.currentTime ?? 0) > 0);
        expect(await node.getAttribute("data-node-selected")).toBe("false");
        await video.click();
        await panel.waitFor();
        expect(await video.evaluate((media: HTMLVideoElement) => media.paused)).toBe(false);
        await page.mouse.click(1000, 150);
        await panel.waitFor({ state: "hidden" });

        await player.hover();
        await playButton.click();
        await page.waitForFunction(() => document.querySelector("video")?.paused);
        await player.locator(".vds-time-slider").click();
        await page.waitForFunction(() => {
            const media = document.querySelector("video");
            return media && !media.seeking && Math.abs(media.currentTime / media.duration - 0.5) < 0.1;
        });
        expect(await node.getAttribute("data-node-selected")).toBe("false");
        expect(await panel.count()).toBe(0);

        await video.click();
        expect(await node.getAttribute("data-node-selected")).toBe("true");
        await panel.waitFor();
        await page.mouse.click(1000, 150);
        await panel.waitFor({ state: "hidden" });
        await playButton.click();
        await page.waitForFunction(() => document.querySelector("video")?.ended, undefined, { timeout: 10000 });
        expect(await panel.count()).toBe(0);
        const before = (await video.boundingBox())!;
        await video.hover();
        await page.mouse.down();
        await page.mouse.move(before.x + before.width / 2 + 60, before.y + before.height / 2, { steps: 4 });
        await page.mouse.up();
        expect((await video.boundingBox())!.x).toBeCloseTo(before.x + 60, 0);
        expect(await panel.count()).toBe(0);
        await video.click();
        await panel.waitFor();
    } finally { await page.close(); }
});

test("剪辑片段播放后可以从画面删除，播放器控件和全屏保留按键", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        const node = page.locator('[data-node-id="clip"]');
        const player = node.locator(".canvas-video-player");
        const video = player.locator("video");
        for (const key of ["Delete", "Backspace"]) {
            await page.goto(`${server.url}?video-interaction&trim${key === "Backspace" ? "&light" : ""}`);
            await node.getByRole("button", { name: "播放 分镜03" }).click();
            await page.waitForFunction(() => (document.querySelector("video")?.currentTime ?? 0) > 0);
            await video.click();
            expect(await node.getAttribute("data-node-selected")).toBe("true");
            await player.locator(".vds-play-button:visible").press(key);
            await player.locator(".vds-time-slider").press(key);
            await player.evaluate(element => element.requestFullscreen());
            await player.press(key);
            expect(await node.count()).toBe(1);
            await page.evaluate(() => document.exitFullscreen());
            await video.click();
            await page.keyboard.press(key);
            await node.waitFor({ state: "detached" });
        }
    } finally { await page.close(); }
});

test("视频和空媒体节点共用工具栏右侧展开位置，按内容打开预览或生成器", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?chrome&empty&video`);
        const preview = await checkExpandButton(page, "预览视频", "更多视频操作");
        expect(await page.getByRole("toolbar").getByRole("button", { name: "播放", exact: true }).count()).toBe(0);
        await preview.click();
        expect(await page.getByLabel("已执行命令").textContent()).toBe("media:sample-video");
        await page.goto(`${server.url}?chrome&empty&blank-image`);
        const generator = await checkExpandButton(page, "展开生成器", "更多节点操作");
        await generator.click();
        expect(await page.getByLabel("已执行命令").textContent()).toBe("generator:sample-image");
    } finally { await page.close(); }
});

test("宽窄屏图片工具栏可操作，底部工具栏完整可见", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${server.url}?chrome&empty&image`);
    const status = page.getByLabel("已执行命令");
    const preview = await checkExpandButton(page, "预览图片", "更多图片操作");
    await preview.click();
    expect(await status.textContent()).toBe("media:sample-image");
    const topActions = page.locator(".canvas-topbar-local-cluster");
    expect(await topActions.getByRole("button").evaluateAll(items => items.map(item => item.getAttribute("aria-label")))).toEqual(["搜索画布节点", "更多画布操作"]);
    await page.getByRole("button", { name: "版本记录", exact: true }).click();
    expect(await status.textContent()).toBe("canvas-versions");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => {
        const toolbar = document.querySelector(".canvas-node-toolbar")?.getBoundingClientRect();
        if (!toolbar || toolbar.width === 0 || toolbar.left < 0 || toolbar.right > innerWidth) return false;
        const dock = document.querySelector(".canvas-main-toolbar .canvas-command-bar")?.getBoundingClientRect();
        return dock && dock.left >= 0 && dock.right <= innerWidth && dock.bottom <= innerHeight;
    }, undefined, { timeout: 5000 });
    const moreButton = page.getByRole("button", { name: "更多图片操作", exact: true });
    await checkExpandButton(page, "预览图片", "更多图片操作");
    expect((await moreButton.boundingBox())?.width).toBeGreaterThanOrEqual(32);
    await moreButton.click();
    await page.getByRole("menuitem", { name: "查看节点信息", exact: true }).waitFor();
    expect(await page.getByRole("menuitem", { name: "预览", exact: true }).count()).toBe(0);
    expect(await page.getByRole("menuitem", { name: "生成设置", exact: true }).count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "创意预设", exact: true }).click();
    const fourView = page.getByRole("menuitem", { name: /角色四视图/ });
    await fourView.waitFor();
    expect(await page.locator(".canvas-image-creative-preset-menu .ant-dropdown-menu").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(1);
    await fourView.click();
    await fourView.waitFor({ state: "hidden" });
    expect(await status.textContent()).toBe("characterFourView");
    await page.screenshot({ path: resolve(outputDir, "image-toolbar-narrow-dark.png"), animations: "disabled" });

    await page.getByRole("button", { name: "工具", exact: true }).click();
    const splitMenuItem = page.getByRole("menuitem", { name: "宫格切分", exact: true });
    await splitMenuItem.click();
    const picker = page.getByRole("dialog", { name: "宫格切分", exact: true });
    await picker.getByRole("button", { name: "返回工具", exact: true }).click();
    await splitMenuItem.waitFor();
    await splitMenuItem.click();
    await picker.getByRole("button", { name: "自定义", exact: true }).click({ timeout: 5000 });
    await page.waitForFunction(() => {
        const bounds = document.querySelector(".canvas-grid-split-picker")?.getBoundingClientRect();
        return bounds && bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth;
    }, undefined, { timeout: 5000 });
    const pickerBounds = await picker.boundingBox();
    expect(pickerBounds?.x).toBeGreaterThanOrEqual(0);
    expect(pickerBounds!.x + pickerBounds!.width).toBeLessThanOrEqual(390);
    await picker.getByRole("button", { name: "3 × 2", exact: true }).click({ timeout: 5000 });
    expect(await status.textContent()).toBe("2x3");
    expect(errors).toEqual([]);
    await page.close();
});

test("作品画风从左栏或生成面板打开，取消不应用，确认只提交已选项", async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?chrome&empty&image&composer`);
        const rail = page.locator(".canvas-side-rail");
        await rail.getByRole("button", { name: "添加节点" }).waitFor();
        await rail.getByRole("button", { name: "作品画风" }).click();
        const dialog = page.getByRole("dialog", { name: /风格中心/ });
        const cover = dialog.locator(".style-center-card-cover").first();
        const filters = dialog.getByRole("group", { name: "系统风格分类" });
        await filters.waitFor();
        expect(await filters.evaluate(el => el.scrollWidth > el.clientWidth && el.clientHeight < 48)).toBe(true);
        const system = dialog.getByRole("tab", { name: /系统风格/ });
        await system.press("ArrowRight");
        expect(await dialog.getByRole("tab", { name: /我的风格/ }).getAttribute("aria-selected")).toBe("true");
        await system.click();
        const search = dialog.getByRole("textbox", { name: "搜索风格" });
        await search.fill("找不到的画风");
        await dialog.getByText("没有匹配的系统风格").waitFor();
        await search.clear();
        await cover.click();
        expect(await cover.getAttribute("aria-pressed")).toBe("true");
        await page.screenshot({ path: resolve(outputDir, "style-center-dark.png"), animations: "disabled" });
        await dialog.getByRole("button", { name: /取\s*消/ }).click();
        await dialog.waitFor({ state: "hidden" });
        expect(await page.getByLabel("已执行命令").textContent()).toBe("");
        await page.locator(".canvas-generation-panel").getByRole("button", { name: "作品画风" }).click();
        const confirm = dialog.getByRole("button", { name: "应用到作品" });
        await confirm.waitFor();
        expect(await confirm.isDisabled()).toBe(true);
        await page.setViewportSize({ width: 390, height: 844 });
        expect(await dialog.getByRole("tablist").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await dialog.getByRole("button", { name: /^查看.+规范$/ }).first().click();
        await page.getByRole("button", { name: "选择该画风" }).click();
        await page.locator('.canvas-style-detail-modal [role="dialog"]').waitFor({ state: "hidden" });
        expect(await cover.getAttribute("aria-pressed")).toBe("true");
        const name = await dialog.locator(".style-center-card h3").first().textContent();
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({ path: resolve(outputDir, "style-center-narrow.png"), animations: "disabled" });
        await confirm.click();
        await dialog.waitFor({ state: "hidden" });
        expect(await page.getByLabel("已执行命令").textContent()).toBe(name);
    } finally {
        await page.close();
    }
});

test("长提示词避让两侧面板和底部工具，生成按钮保持可见", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?chrome&image&composer`);
        await page.getByRole("button", { name: "浮动画布助手", exact: true }).click();
        await page.getByRole("button", { name: "素材库", exact: true }).click();
        const side = page.locator("#canvas-side-panel");
        await side.waitFor();
        const panel = page.locator(".canvas-generation-panel");
        const prompt = panel.getByRole("textbox", { name: "图片提示词" });
        await prompt.fill("画面向远景延伸，留出天空和地平线。\n".repeat(25));
        const checkLayout = async (name: string) => {
            await page.screenshot({ path: resolve(outputDir, name), animations: "disabled" });
            const box = (await panel.boundingBox())!;
            const controls = (await page.locator(".canvas-command-bar").boundingBox())!;
            expect(box.y + box.height).toBeLessThanOrEqual(controls.y);
            expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
            expect(await panel.getByRole("button", { name: "生成", exact: true }).evaluate(button => {
                const rect = button.getBoundingClientRect();
                return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
            })).toBe(true);
            return box;
        };
        const desktop = await checkLayout("image-composer-sides.png");
        const assets = (await side.boundingBox())!;
        expect(desktop.x).toBeGreaterThanOrEqual(assets.x + assets.width);
        expect(desktop.x + desktop.width).toBeLessThanOrEqual((await rect(page)).x);
        await page.getByRole("button", { name: "关闭资产面板", exact: true }).click();
        await page.getByRole("button", { name: "关闭画布助手", exact: true }).click();
        await page.setViewportSize({ width: 360, height: 640 });
        await page.waitForFunction(() => {
            const dock = document.querySelector(".canvas-command-bar")?.getBoundingClientRect();
            return dock && dock.bottom <= innerHeight && dock.right <= innerWidth;
        });
        await checkLayout("image-composer-narrow.png");
    } finally { await page.close(); }
});

test("图片生成面板支持创意预设和放大编辑，21% 缩放可操作左右连接点", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    page.setDefaultTimeout(5_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${server.url}?chrome&empty&image&composer`);
    const status = page.getByLabel("已执行命令");
    const panel = page.locator(".canvas-generation-panel");
    const header = panel.locator(".canvas-node-composer-header");
    const presetButton = header.getByRole("button", { name: "创意预设", exact: true });
    const panelBounds = (await panel.boundingBox())!;
    const presetBounds = (await presetButton.boundingBox())!;
    expect(panelBounds.width).toBe(668);
    expect(presetBounds.height).toBe(48);
    expect(await header.getByRole("button", { name: "作品画风" }).count()).toBe(1);
    const rail = (await page.locator(".canvas-side-rail").boundingBox())!;
    const toolbar = (await page.locator(".canvas-node-toolbar").boundingBox())!;
    expect(toolbar.x).toBeGreaterThanOrEqual(rail.x + rail.width);
    expect(toolbar.height).toBe(40);
    expect(panelBounds.y + panelBounds.height).toBeLessThanOrEqual((await page.locator(".canvas-command-bar").boundingBox())!.y);
    await page.mouse.move(30, 130);
    await page.screenshot({ path: resolve(outputDir, "image-composer-dark.png"), animations: "disabled" });
    await header.getByRole("button", { name: "放大编辑提示词" }).click();
    const expanded = page.getByRole("dialog");
    await expanded.getByRole("textbox", { name: "图片提示词" }).waitFor();
    expect(await expanded.getByRole("button", { name: /画风|风格|画面/ }).count()).toBe(0);
    await expanded.getByRole("button", { name: /^(关闭|Close)$/ }).click();
    await expanded.waitFor({ state: "hidden" });
    expect(await page.getByRole("button", { name: "创意预设", exact: true }).count()).toBe(1);
    await presetButton.click();
    const fourView = page.getByRole("menuitem", { name: /角色四视图/ });
    await fourView.waitFor();
    expect(await fourView.locator("[aria-description]").getAttribute("title")).toContain("16:9");
    expect(await page.locator(".canvas-image-creative-preset-menu .ant-dropdown-menu").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(2);
    await page.screenshot({ path: resolve(outputDir, "image-presets-dark.png"), animations: "disabled" });
    await fourView.click();
    expect(await status.textContent()).toBe("characterFourView");
    await fourView.waitFor({ state: "hidden" });

    const grid = page.locator("[data-canvas-grid-layer]");
    const initialOpacity = await grid.evaluate(el => Number(getComputedStyle(el).opacity));
    await fixture(page, "window.canvasWorkbenchFixture.setViewport({x: 180, y: 190, k: 0.21})");
    await page.waitForFunction(opacity => Number(getComputedStyle(document.querySelector("[data-canvas-grid-layer]")!).opacity) < opacity, initialOpacity);
    for (const [side, title, choice, type] of [["left", "添加上游引用", "图片", "image"], ["right", "从此节点继续", "视频", "video"]] as const) {
        const railSelector = `[data-canvas-connection-rail="${side}"]`;
        const rail = page.locator(railSelector);
        const glyph = await rail.locator("svg").boundingBox();
        expect(glyph?.width).toBeGreaterThanOrEqual(19.9);
        expect((await rail.boundingBox())?.width).toBeGreaterThanOrEqual(35.9);
        await rail.hover();
        await page.waitForFunction(selector => (document.querySelector(selector)?.getBoundingClientRect().width ?? 0) > 21, `${railSelector} svg`);
        await rail.click();
        const connectionMenu = page.getByRole("group", { name: title, exact: true });
        await connectionMenu.waitFor();
        expect(await rail.getAttribute("aria-expanded")).toBe("true");
        expect((await connectionMenu.boundingBox())!.x).toBeGreaterThan((await rail.boundingBox())!.x);
        await connectionMenu.getByRole("button", { name: choice, exact: true }).click();
        await connectionMenu.waitFor({ state: "hidden" });
        expect(await status.textContent()).toBe(type);
        await rail.focus();
        await page.keyboard.press("Enter");
        await connectionMenu.waitFor();
        const firstEnabledChoice = connectionMenu.locator("button:enabled").first();
        expect(await firstEnabledChoice.evaluate(element => document.activeElement === element)).toBe(true);
        if (side === "right") await page.screenshot({ path: resolve(outputDir, "image-connection-21-dark.png"), animations: "disabled" });
        await page.keyboard.press("Escape");
        await connectionMenu.waitFor({ state: "hidden" });
        expect(await rail.getAttribute("aria-expanded")).toBe("false");
        expect(await rail.evaluate(element => document.activeElement === element)).toBe(true);
    }
    expect(errors).toEqual([]);
    await page.close();
});

test("空图片节点可以上传参考图和预设源图", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5_000);
    try {
        await page.goto(`${server.url}?chrome&empty&blank-image&composer`);
        const base64 = await page.evaluate(() => document.createElement("canvas").toDataURL("image/png").split(",")[1]);
        const file = { name: "canvas-reference.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
        const status = page.getByLabel("已执行命令");

        await page.getByRole("button", { name: "添加参考素材", exact: true }).click();
        const [referenceChooser] = await Promise.all([
            page.waitForEvent("filechooser"),
            page.getByRole("button", { name: "上传参考图", exact: true }).click(),
        ]);
        await referenceChooser.setFiles(file);
        await status.filter({ hasText: "reference-uploaded" }).waitFor();

        const preset = page.getByRole("button", { name: "创意预设", exact: true });
        await preset.click();
        const [sourceChooser] = await Promise.all([
            page.waitForEvent("filechooser"),
            page.getByRole("menuitem", { name: /上传图片/ }).click(),
        ]);
        await sourceChooser.setFiles(file);
        await page.getByRole("menuitem", { name: /上传图片/ }).waitFor({ state: "hidden" });
        await page.getByText("空图片节点", { exact: true }).waitFor({ state: "hidden" });

        await preset.click();
        await page.getByRole("menuitem", { name: /角色四视图/ }).click();
        expect(await status.textContent()).toBe("characterFourView");
    } finally {
        await page.close();
    }
});

test("版本大图关闭后可以继续浏览和采用其他版本", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5_000);
    await page.goto(`${server.url}?chrome&empty&image&versions`);
    const dialog = page.getByRole("dialog", { name: /版本历史/ });
    const enlarge = dialog.getByRole("button", { name: "放大查看 V1", exact: true });
    const originalSrc = await dialog.getByRole("img", { name: "V1", exact: true }).getAttribute("src");
    await enlarge.click();
    const preview = page.locator(".ant-image-preview-img");
    await preview.waitFor();
    expect(await preview.getAttribute("src")).toBe(originalSrc);
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    expect(await dialog.isVisible()).toBe(true);
    await dialog.getByRole("option", { name: /V2/ }).click();
    await dialog.getByRole("button", { name: "放大查看 V2", exact: true }).waitFor();
    await page.screenshot({ path: resolve(outputDir, "image-versions-dark.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "切换到 V2", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.close();
});
