import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const stubs: Record<string, string> = {
        "@/hooks/use-desktop-update": `export function useDesktopUpdateBootstrap(){}
            export function useDesktopUpdate(){return {state:{status:"idle",currentVersion:"1.0.0",latestVersion:"1.0.0",downloadedBytes:0,totalBytes:0},snapshot:{},runtime:"browser",persistBusy:false,actionBusy:false,canForceInstall:false,check:async()=>{},downloadAndInstall:async()=>{}}}`,
        "@/components/layout/workspace-command-palette": 'export function WorkspaceCommandPalette(){return null}',
        "@/stores/use-user-store": `const state={features:{}}; export function useUserStore(selector){return selector(state)}`,
        "@/services/workspace-mode": 'export function workspaceCapabilities(){return {local:true,localAssets:true,providerCalls:true}}',
        "@/lib/workspace-route-modules": 'export function preloadWorkspaceRoute(){}',
        "@/pages/settings/diagnostics-panel": 'export default function DiagnosticsPanel(){return null}',
    };
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/workspace-shell-sidebar-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"', __APP_VERSION__: '"1.0.0"', __VETRA_HEAVY_MEDIA_ENABLED__: "false" },
        plugins: [{ name: "workspace-shell-sidebar-fixture", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => args.path in stubs ? { path: args.path, namespace: "stub" } : { path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) });
            builder.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ contents: stubs[args.path], loader: "tsx" }));
        } }],
    });
    if (!build.success) throw Error(build.logs.join("\n"));
    const script = await build.outputs.find(file => file.path.endsWith(".js"))!.text();
    // 夹具里的标题行用创作页的 .creation-chat-header，需要它自己的几何样式。
    const css = (await build.outputs.find(file => file.path.endsWith(".css"))?.text() || "") + await productCss() + await Bun.file(import.meta.dir + "/../src/pages/create/creation-chat.css").text();
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/app.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (path === "/style.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        return new Response('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script type="module" src="/app.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
}, 60_000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

test("workspace navigation returns to the current creation conversation", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + "?navigation");
        const currentPath = page.getByTestId("current-path");
        const creationLink = page.locator('#workspace-sidebar [data-nav-id="create"]');
        const assertPath = async (path: string) => {
            await page.waitForFunction(expected => document.querySelector('[data-testid="current-path"]')?.textContent === expected, path);
            expect(await currentPath.textContent()).toBe(path);
        };

        await page.getByRole("button", { name: "打开对话 A", exact: true }).click();
        await assertPath("/?conversation=conversation-a");
        for (const section of ["assets", "canvas", "skills"]) {
            await page.locator(`#workspace-sidebar [data-nav-id="${section}"]`).click();
            expect(await creationLink.getAttribute("href")).toBe("/?conversation=conversation-a");
            await creationLink.click();
            await assertPath("/?conversation=conversation-a");
        }

        await page.getByRole("button", { name: "打开对话 B", exact: true }).click();
        await page.getByRole("button", { name: "打开设置", exact: true }).click();
        await page.locator(".app-workspace-sidebar-brand-button").click();
        await assertPath("/create?conversation=conversation%2Fb#reply");
        await page.getByRole("button", { name: "打开资产筛选", exact: true }).click();
        await creationLink.click();
        await assertPath("/create?conversation=conversation%2Fb#reply");

        await page.getByRole("button", { name: "打开画布", exact: true }).click();
        await assertPath("/canvas/project-a");
        expect(await page.locator("#workspace-sidebar").count()).toBe(0);
        await page.getByRole("button", { name: "打开设置", exact: true }).click();
        await creationLink.click();
        await assertPath("/create?conversation=conversation%2Fb#reply");

        await page.getByRole("button", { name: "新对话", exact: true }).click();
        await page.locator('#workspace-sidebar [data-nav-id="assets"]').click();
        await creationLink.click();
        await assertPath("/");
    } finally { await page.close(); }
}, 20_000);

for (const width of [390, 1440]) for (const dark of [false, true]) test(`workspace shell sidebar ${width}px dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 820 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript((collapsed) => localStorage.setItem("infinite-canvas:workspace-sidebar-collapsed", collapsed ? "1" : "0"), width === 1440);
        await page.goto(server.url + (dark ? "?dark" : ""));
        const sidebar = page.locator("#workspace-sidebar");
        const brand = sidebar.locator(".app-workspace-sidebar-brand-button");
        const toggle = page.locator(".app-workspace-sidebar-toggle");
        // 页面标题和左上角的收起/展开按钮在同一条水平线上。
        const expectTitleAlignedWithToggle = async () => {
            const titleBox = (await page.locator(".creation-chat-header h1").boundingBox())!;
            const toggleBox = (await toggle.boundingBox())!;
            expect(Math.abs((titleBox.y + titleBox.height / 2) - (toggleBox.y + toggleBox.height / 2))).toBeLessThanOrEqual(1);
        };
        const checkBrandTypography = async () => {
            expect((await sidebar.boundingBox())!.width).toBe(width > 1023 ? 184 : 264);
            const wordmark = brand.locator(".app-workspace-brand-wordmark");
            expect(await wordmark.evaluate(element => getComputedStyle(element).fontSize)).toBe("20px");
            const active = sidebar.locator('[data-nav-id="create"][aria-current="page"]');
            expect((await active.boundingBox())!.height).toBe(36);
            expect((await active.locator(".app-workspace-nav-icon svg").first().boundingBox())!.width).toBe(16);
            expect(await wordmark.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
            const screenshotDir = import.meta.dir + "/../../.local/cache/workspace-brand";
            mkdirSync(screenshotDir, { recursive: true });
            await sidebar.screenshot({ path: `${screenshotDir}/sidebar-${width}-${dark}.png` });
        };
        expect(await brand.count()).toBe(1);
        expect(await toggle.evaluate(element => {
            const bounds = element.getBoundingClientRect();
            return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.closest(".app-workspace-sidebar-toggle") === element;
        })).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

        if (width > 1023) {
            expect((await sidebar.boundingBox())!.width).toBe(72);
            expect(await brand.locator(".app-workspace-brand-wordmark").count()).toBe(0);
            const stage = page.locator(".app-workspace-stage");
            const title = page.locator(".creation-chat-header h1");
            expect(await toggle.getAttribute("aria-label")).toBe("展开侧栏");
            expect((await title.boundingBox())!.x).toBeGreaterThanOrEqual((await toggle.boundingBox())!.x + (await toggle.boundingBox())!.width);
            await expectTitleAlignedWithToggle();
            const collapsedOffset = (await toggle.boundingBox())!.x - (await stage.boundingBox())!.x;
            await toggle.focus();
            await toggle.press("Enter");
            expect(await toggle.getAttribute("aria-label")).toBe("收起侧栏");
            expect(await brand.locator(".app-workspace-brand-wordmark").isVisible()).toBe(true);
            await checkBrandTypography();
            await brand.hover();
            expect(await brand.evaluate(element => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
            expect(await toggle.evaluate(element => element === document.activeElement)).toBe(true);
            expect((await toggle.boundingBox())!.x - (await stage.boundingBox())!.x).toBe(collapsedOffset);
            await toggle.press("Enter");
            expect(await toggle.getAttribute("aria-label")).toBe("展开侧栏");
            expect(await brand.locator(".app-workspace-brand-mark").isVisible()).toBe(true);
            expect(await toggle.evaluate(element => element === document.activeElement)).toBe(true);

            await page.setViewportSize({ width: 390, height: 820 });
            await page.waitForFunction(() => matchMedia("(max-width: 1023px)").matches);
            expect(await toggle.getAttribute("aria-expanded")).toBe("false");
            await toggle.focus();
            await toggle.press("Enter");
            expect(await toggle.getAttribute("aria-expanded")).toBe("true");
            await toggle.click();
            expect(await toggle.getAttribute("aria-expanded")).toBe("false");
            await page.setViewportSize({ width: 1440, height: 820 });
            await page.waitForFunction(() => !matchMedia("(max-width: 1023px)").matches);
            expect(await toggle.getAttribute("aria-label")).toBe("展开侧栏");
        } else {
            expect(await sidebar.getAttribute("inert")).not.toBeNull();
            const title = page.locator(".creation-chat-header h1");
            expect(await toggle.getAttribute("aria-expanded")).toBe("false");
            expect((await title.boundingBox())!.x).toBeGreaterThanOrEqual((await toggle.boundingBox())!.x + (await toggle.boundingBox())!.width);
            await expectTitleAlignedWithToggle();
            await toggle.focus();
            await toggle.press("Enter");
            expect(await sidebar.getAttribute("inert")).toBeNull();
            await brand.waitFor({ state: "visible" });
            expect(await brand.isVisible()).toBe(true);
            expect(await brand.locator(".app-workspace-brand-mark").isVisible()).toBe(true);
            expect(await brand.locator(".app-workspace-brand-wordmark").isVisible()).toBe(true);
            await checkBrandTypography();
            await brand.hover();
            expect(await brand.evaluate(element => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
            expect(await page.locator('.app-workspace-sidebar [data-nav-id="create"][aria-current="page"]').isVisible()).toBe(true);
            await page.waitForFunction(() => document.querySelector("#workspace-sidebar")?.contains(document.activeElement));
            expect(await toggle.getAttribute("aria-label")).toBe("收起侧栏");
            const expandedToggle = await toggle.boundingBox();
            expect(expandedToggle!.x).toBeGreaterThan(await sidebar.evaluate(element => element.getBoundingClientRect().right - 1));
            await page.keyboard.press("Escape");
            await page.waitForFunction(() => document.querySelector(".app-workspace-sidebar-toggle") === document.activeElement);
            expect(await sidebar.getAttribute("inert")).not.toBeNull();
            expect(await toggle.getAttribute("aria-label")).toBe("展开侧栏");
            expect(await toggle.evaluate(element => element === document.activeElement)).toBe(true);
        }
        expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.close(); }
}, 20_000);
