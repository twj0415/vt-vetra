import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const screenshots = import.meta.dir + "/../../.local/cache/model-health-overlay";

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/model-call-health-harness.tsx"], target: "browser", define: {
        "import.meta.env": "{}", "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "source", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(file => file.path.endsWith(".js"))!.text();
    const css = await productCss() + (await Promise.all(build.outputs.filter(file => file.path.endsWith(".css")).map(file => file.text()))).join("\n");
    const health = { channelId: "a", recentResults: [true, true, true, true, true, true, true, false, false, false], sampleCount24h: 10, successCount24h: 7, lastFailureCode: "permission" };
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "application/javascript" } });
        if (url.pathname === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (url.pathname === "/api/model-call-health") return Response.json({ code: 0, data: {
            channels: [health], models: Array.from({ length: 18 }, (_, index) => ({ ...health, model: `image-${index + 1}` })), computedAt: "2026-11-07T00:00:00Z",
        } });
        if (url.pathname.startsWith("/api/")) return Response.json({ code: 0, data: {} });
        return new Response(`<html class="${url.searchParams.has("dark") ? "dark" : ""}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><body class="app-product-overlays app-user-workspace"><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
    mkdirSync(screenshots, { recursive: true });
}, 120000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

async function inspectHealth(page: Page, badge: Locator, menu: Locator) {
    await badge.hover();
    const popup = page.locator(".model-call-health-popover-root:not(.ant-popover-hidden)");
    await popup.waitFor();
    await page.waitForFunction(() => {
        const element = document.querySelector(".model-call-health-popover-root:not(.ant-popover-hidden)");
        const rows = element?.querySelectorAll(".model-call-health-popover-head,.model-call-health-popover-meta");
        return rows?.length === 5 && [...rows].every(row => {
            const box = row.getBoundingClientRect();
            return [0.25, 0.5, 0.75].every(ratio => element!.contains(document.elementFromPoint(box.left + box.width * ratio, box.top + box.height / 2)));
        });
    }, undefined, { timeout: 5000 });
    expect(await popup.textContent()).toContain("7 成功 / 3 失败");
    expect(await popup.textContent()).toContain("无模型权限");
    expect(await popup.textContent()).toContain("70%");
    expect(await popup.textContent()).toContain("24 小时内 10 次");
    const bounds = (await popup.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height + 1);
    const popupLayer = await popup.evaluate(element => Number(getComputedStyle(element).zIndex));
    const menuLayer = await menu.evaluate(element => Number(getComputedStyle(element).zIndex));
    expect(popupLayer).toBeGreaterThan(menuLayer);
    return popup;
}

for (const width of [390, 1280]) for (const dark of [false, true]) for (const surface of ["menu", "picker"] as const) {
    test(`模型状态浮窗完整显示：${surface}/${width}/${dark ? "深色" : "浅色"}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(7000);
        try {
            const params = new URLSearchParams();
            if (dark) params.set("dark", "");
            if (surface === "picker") params.set("picker", "");
            await page.goto(`${server.url}?${params}`);
            let menu: Locator;
            if (surface === "picker") {
                await page.getByRole("button", { name: "image-2 · 测试渠道", exact: true }).click();
                menu = page.locator(".canvas-model-picker-popover:not(.ant-popover-hidden)");
            } else {
                await page.getByRole("combobox", { name: "模型", exact: true }).click();
                menu = page.locator(".channel-model-select-popup:not(.ant-select-dropdown-hidden)");
            }
            await inspectHealth(page, menu.locator(".model-call-health-badge").last(), menu);
            await page.screenshot({ path: `${screenshots}/fixed-${surface}-${width}-${dark ? "dark" : "light"}.png` });
            await page.mouse.move(0, 0);
            await page.locator(".model-call-health-popover-root:not(.ant-popover-hidden)").waitFor({ state: "hidden" });
            await inspectHealth(page, menu.locator(".model-call-health-badge").first(), menu);
        } catch (error) {
            await page.screenshot({ path: `${screenshots}/failure-${surface}-${width}-${dark ? "dark" : "light"}.png` });
            throw error;
        } finally { await page.close(); }
    }, 30000);
}

test("模型菜单滚动后状态浮窗仍在最上层", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    try {
        await page.goto(`${server.url}?dark&long`);
        await page.getByRole("combobox", { name: "模型", exact: true }).click();
        const menu = page.locator(".channel-model-select-popup:not(.ant-select-dropdown-hidden)");
        const column = menu.locator(".ant-cascader-menu").last();
        expect(await column.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
        const badge = column.locator(".model-call-health-badge").last();
        await badge.scrollIntoViewIfNeeded();
        await inspectHealth(page, badge, menu);
    } finally { await page.close(); }
}, 30000);
