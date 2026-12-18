import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { createModelChannel, defaultConfig } from "@/stores/use-config-store";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const ids = ["gpt-6-astra", "claude-opus-5-5", "deepseek-v4.1-flash", "glm-5.3", "qwen3.8-flash"];
const initial = { ...defaultConfig, assistantModel: "custom::claude-opus-5-5", channels: [createModelChannel({ id: "custom", name: "自定义渠道", baseUrl: "https://models.example", apiKey: "synthetic-key", enabled: true, models: ids, modelProfiles: ids.map(model => ({ model, capability: "text", protocol: "chat-completion" })) })] };
let saved = structuredClone(initial);
let writes = 0;
let submitted: string[] = [];
let failSave = false;
let release: (() => void) | undefined;
let holdSave = false;
beforeEach(() => { saved = structuredClone(initial); writes = 0; submitted = []; failSave = false; holdSave = false; release = undefined; });
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/assistant-model-picker-harness.tsx"], target: "browser", define: { "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "source", setup(builder) {
        // Vite owns icon glob expansion; this Bun harness covers selection and persistence.
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find(o => o.path.endsWith(".js"))!.text();
    const css = await build.outputs.find(o => o.path.endsWith(".css"))?.text() || "";
    const ok = (data: unknown) => Response.json({ code: 0, data });
    server = Bun.serve({ port: 0, async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (path.includes("model-config")) {
            if (req.method === "GET") return ok({ config: saved, revision: writes });
            writes++;
            if (holdSave) await new Promise<void>(resolve => { release = resolve; });
            if (failSave) return Response.json({ code: 500, msg: "Synthetic save failure" }, { status: 500 });
            const body = await req.json(); saved = body.config;
            return ok({ saved: true, revision: writes });
        }
        if (path.endsWith("/assistant/ui-session")) return ok({ token: "synthetic-only", expiresAt: new Date(Date.now() + 1800000).toISOString() });
        if (path.endsWith("/assistant/status")) return ok({ available: true, model: { id: (saved.assistantModel || saved.textModel).split("::")[1], channelId: (saved.assistantModel || saved.textModel).split("::")[0] } });
        if (path.endsWith("/assistant/history")) return ok({ sessionId: "s1", turns: [] });
        if (path.endsWith("/assistant/sessions")) return ok({ sessionId: "s1", sessions: [] });
        if (path.endsWith("/assistant/chat")) { submitted.push(saved.assistantModel); return new Response(JSON.stringify({ type: "turn_end", turnId: "t1", reply: "synthetic", toolCalls: [], proposals: [] }) + "\n"); }
        if (path.startsWith("/api/")) return ok({});
        return new Response('<html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script></html>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p): p is string => Boolean(p && existsSync(p)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { release?.(); await browser?.close(); server?.stop(true); });

test("首次没有模型时显示空态，明暗主题都不伪装成已选默认模型", async () => {
    saved = structuredClone(defaultConfig);
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    try {
        await page.goto(server.url.toString());
        const picker = page.getByRole("combobox", { name: "助手模型" });
        for (const dark of [false, true]) {
            if (dark) await page.getByRole("button", { name: "切换主题" }).click();
            expect(await picker.isDisabled()).toBe(true);
            expect(await page.locator(".canvas-assistant-model").textContent()).toContain("暂无可用模型");
            expect(await page.locator(".canvas-assistant-model").textContent()).not.toContain("跟随默认文本模型");
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
    } finally { await page.close(); }
});

test("picker keyboard selection persists, respects busy and fits both themes at 390px", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    await page.goto(server.url.toString());
    const picker = page.getByRole("combobox", { name: "助手模型" });
    await picker.focus(); await picker.press("ArrowDown");
    expect(await page.locator('.ant-cascader-menu').last().locator('.channel-model-select-name').allTextContents()).toEqual(ids);
    await picker.press("ArrowUp"); await picker.press("Enter");
    await page.waitForTimeout(100);
    expect(saved.assistantModel).toBe("custom::gpt-6-astra");
    await page.reload(); await page.getByRole("button", { name: "切换忙碌" }).click();
    for (let i = 0; i < 2; i++) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.getByRole("button", { name: "切换主题" }).click();
    }
    const savedWrites = writes;
    await picker.click();
    await page.locator('.ant-cascader-menu').last().getByText('gpt-6-astra', { exact: true }).click();
    expect(await page.locator(".ant-message-warning").count()).toBe(0);
    await picker.click();
    await picker.fill("glm-5.3");
    await page.locator(".ant-cascader-menu-item").filter({ hasText: "glm-5.3" }).click();
    await page.getByText("助手正在执行任务，请等待本轮结束后再切换模型。", { exact: true }).waitFor();
    expect(await page.locator(".canvas-assistant-model").textContent()).toContain("gpt-6-astra");
    expect(writes).toBe(savedWrites);
    await page.close();
}, 30000);

test("models-only local default appears as a real selectable model", async () => {
    saved = { ...defaultConfig, assistantModel: "", textModel: "newapi-local::deepseek-v4-flash:free", channels: [createModelChannel({ id: "newapi-local", models: ["deepseek-v4-flash:free"], apiFormat: "openai" })] };
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    page.setDefaultTimeout(5000);
    await page.goto(server.url.toString());
    const picker = page.getByRole("combobox", { name: "助手模型" });
    const selection = page.locator(".canvas-assistant-model .ant-select-content");
    expect(await selection.textContent()).toContain("默认 · deepseek-v4-flash:free");
    expect(writes).toBe(0);
    await picker.click();
    expect(await picker.isDisabled()).toBe(false);
    const focusedStyle = await page.locator(".canvas-assistant-model.ant-select-focused").evaluate(element => {
        const style = getComputedStyle(element);
        return { outlineStyle: style.outlineStyle, borderColor: style.borderTopColor, boxShadow: style.boxShadow };
    });
    expect(focusedStyle).toEqual({ outlineStyle: "none", borderColor: "rgba(0, 0, 0, 0)", boxShadow: "none" });
    expect(await page.locator('.ant-cascader-menu').first().getByText('默认', { exact: true }).count()).toBe(0);
    expect(await page.locator('.ant-cascader-menu').last().locator('[aria-checked="true"]').innerText()).toContain('deepseek-v4-flash:free');
    await page.locator('.ant-cascader-menu').last().getByText('deepseek-v4-flash:free', { exact: true }).click();
    await page.waitForTimeout(100);
    await page.reload();
    expect(await selection.getAttribute("title")).toBe("deepseek-v4-flash:free · 新渠道");
    expect(saved.assistantModel).toBe("newapi-local::deepseek-v4-flash:free");
    expect(saved.textModel).toBe("newapi-local::deepseek-v4-flash:free");
    await page.close();
}, 30000);

test("next turn waits for saved selection; failed save cannot dispatch", async () => {
    const page = await browser.newPage(); await page.goto(server.url.toString());
    holdSave = true;
    await page.getByRole("combobox", { name: "助手模型" }).click();
    await page.locator('.ant-cascader-menu').last().getByText('glm-5.3', { exact: true }).click();
    await page.getByRole("button", { name: "发送测试消息" }).click();
    await page.waitForTimeout(100); expect(submitted).toEqual([]);
    expect(await page.getByRole("combobox", { name: "助手模型" }).isEnabled()).toBe(true);
    holdSave = false; release?.();
    await page.waitForTimeout(500); expect({ submitted, error: await page.locator('output').textContent(), saved: saved.assistantModel }).toEqual({ submitted: ["custom::glm-5.3"], error: "", saved: "custom::glm-5.3" });
    failSave = true;
    await page.getByRole("combobox", { name: "助手模型" }).click();
    await page.locator('.ant-cascader-menu').last().getByText('gpt-6-astra', { exact: true }).click();
    await page.getByRole("button", { name: "发送测试消息" }).click();
    await page.waitForFunction(() => document.querySelector('output')?.textContent?.includes('没保存成功'));
    expect(submitted).toHaveLength(1); await page.close();
}, 30000);

test("助手请求发出后仍保留原模型，本轮结束后可切换", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    try {
        await page.route("**/assistant/chat", async route => {
            await pending;
            await route.continue();
        });
        await page.goto(server.url.toString());
        const sent = page.waitForRequest("**/assistant/chat");
        await page.getByRole("button", { name: "发送测试消息" }).click();
        await sent;
        await page.getByRole("button", { name: "切换主题" }).click();
        const picker = page.getByRole("combobox", { name: "助手模型" });
        const alternate = page.locator(".ant-cascader-menu").last().getByText("glm-5.3", { exact: true });
        await picker.click();
        await alternate.click();
        await page.getByText("助手正在执行任务，请等待本轮结束后再切换模型。", { exact: true }).waitFor();
        expect(writes).toBe(0);
        expect(await page.locator(".canvas-assistant-model").textContent()).toContain("claude-opus-5-5");
        finish();
        await page.locator('output[data-busy="false"]').waitFor({ state: "attached" });
        const savedConfig = page.waitForResponse(response => response.url().includes("model-config") && response.request().method() !== "GET");
        await picker.click();
        await alternate.click();
        await savedConfig;
        expect(saved.assistantModel).toBe("custom::glm-5.3");
    } finally { finish(); await page.close(); }
}, 30000);
