import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const bundle = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-creation-preferences-harness.tsx"], target: "browser",
        define: { "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "source", setup(builder) {
            builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
            builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    if (!bundle.success) throw new Error(bundle.logs.join("\n"));
    const js = await bundle.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = (await bundle.outputs.find(output => output.path.endsWith(".css"))?.text() || "") + await productCss();
    server = Bun.serve({ port: 0, fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (path.startsWith("/api/")) return Response.json({ code: 0, data: { items: [], providers: [], total: 0 } });
        return new Response('<!doctype html><html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><body class="app-product-overlays"><div id="root"></div><script type="module" src="/harness.js"></script></body></html>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

test("画布视频帧位与放大面板共享顺序，连线素材只展示一次", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?mode=video&frames`);
        const panel = page.getByTestId("node-panel");
        await panel.getByRole("button", { name: "预览首帧 A" }).waitFor();
        expect(await panel.locator(".canvas-node-reference-chip").count()).toBe(0);
        const controls = await panel.locator(".canvas-composer-model-picker").evaluateAll(elements => elements.map(item => {
            const style = getComputedStyle(item);
            return [style.height, style.backgroundColor, style.borderRadius];
        }));
        expect(controls.length).toBe(2);
        expect(controls[0]).toEqual(controls[1]);
        await panel.getByRole("button", { name: "交换首尾帧" }).click();
        await panel.getByRole("button", { name: "放大编辑提示词" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "预览首帧 B" }).waitFor();
        const pair = await dialog.locator(".video-frame-pair").boundingBox();
        const prompt = await dialog.getByRole("textbox").boundingBox();
        expect(pair!.y + pair!.height).toBeLessThanOrEqual(prompt!.y);
        await dialog.locator(".video-mode-trigger").click();
        await page.getByRole("button", { name: "全能参考", exact: true }).click();
        await dialog.locator(".canvas-node-reference-chip").first().waitFor();
        expect(await dialog.locator(".canvas-node-reference-chip").count()).toBe(2);
    } finally { await page.close(); }
}, 30000);

test("creation preferences finish synchronous startup hydration", async () => {
    const page = await browser.newPage();
    try {
        await page.route("**/*", route => new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort());
        await page.goto(server.url.href);
        await page.waitForFunction(() => document.querySelector('[data-testid="preferences-hydrated"]')?.textContent === "true");
        expect(await page.getByTestId("preferences-hydrated").textContent()).toBe("true");
    } finally { await page.close(); }
}, 30000);

for (const mode of ["image", "video"]) {
    test(`switching ${mode} models remembers the parameters actually shown on the current node`, async () => {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort());
        try {
            await page.goto(`${server.url}?mode=${mode}`);
            const panel = page.getByTestId("node-panel");
            await panel.waitFor({ state: "visible", timeout: 5000 }).catch(async error => {
                throw new Error(`${error.message}\nPage errors: ${errors.join("; ")}\nBody: ${await page.locator("body").innerText()}`);
            });
            const toggle = page.getByRole("button", { name: "Toggle running" });
            const picker = panel.getByRole("button", { name: `${mode}-a · Fixture`, exact: true });
            const original = await page.getByTestId("current-config").textContent();
            const preferences = await page.getByTestId("preferences").textContent();
            await toggle.click();
            await picker.click();
            await page.getByRole("option", { selected: true }).click();
            expect(await page.locator(".ant-message-warning").count()).toBe(0);
            await picker.click();
            await page.getByPlaceholder("搜索渠道、模型名称或 ID").fill(`${mode}-b`);
            await page.getByRole("option").filter({ hasText: `${mode}-b` }).click();
            await page.getByText("当前正在生成，请等待任务结束后再切换模型。", { exact: true }).waitFor();
            expect(await page.getByTestId("current-config").textContent()).toBe(original);
            expect(await page.getByTestId("preferences").textContent()).toBe(preferences);
            await toggle.click();
            await picker.click();
            await page.getByRole("treeitem").filter({ has: page.getByText("Fixture", { exact: true }) }).click({ timeout: 5000 });
            await page.getByRole("option").filter({ has: page.getByText(`${mode}-b`, { exact: true }) }).click({ timeout: 5000 });
            const current = JSON.parse((await page.getByTestId("current-config").textContent())!);
            expect(current.model).toBe(`fixture::${mode}-b`);
            expect(current.size).toBe(mode === "image" ? "1:1" : "9:16");
            await page.getByRole("button", { name: "New node", exact: true }).click();
            const next = JSON.parse((await page.getByTestId("next-config").textContent())!);
            const keys = mode === "image" ? ["model", "size", "quality", "count", "transparentBackground"] : ["model", "size", "videoSeconds", "vquality", "videoGenerateAudio", "videoWatermark"];
            for (const key of keys) expect(next[key]).toBe(current[key]);
            expect(errors).toEqual([]);
        } finally { await page.close(); }
    }, 30000);
}
