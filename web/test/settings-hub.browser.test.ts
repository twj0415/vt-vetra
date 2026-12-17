import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const screenshotDir = import.meta.dir + "/../../.local/cache/settings-hub";
beforeAll(async () => {
    const stubs: Record<string, string> = {
        "@/components/layout/workspace-sidebar-update": 'export function WorkspaceSidebarUpdate(){return null}',
        "@/components/layout/workspace-sidebar-social-links": 'export function WorkspaceSidebarSocialLinks(){return null}',
        "@/services/local-workspace-sync": 'export async function saveRemoteUserDataNow(){}',
        "@/lib/workspace-route-modules": 'export function preloadWorkspaceRoute(){}',
        "@/components/model-logo": 'export function ModelLogo(){return null}',
    };
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/settings-hub-harness.tsx"], target: "browser", define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"', __APP_VERSION__: '"fixture"', __VETRA_HEAVY_MEDIA_ENABLED__: "false" }, plugins: [{ name: "settings-fixture", setup(builder) {
        builder.onResolve({ filter: /^@\/services\/desktop-runtime$/ }, () => ({ path: import.meta.dir + "/fixtures/desktop-runtime-browser-stub.ts" }));
        builder.onResolve({ filter: /^@\// }, args => args.path in stubs ? { path: args.path, namespace: "stub" } : { path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) });
        builder.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ contents: stubs[args.path], loader: "tsx" }));
    } }] });
    if (!build.success) throw Error(build.logs.join("\n"));
    const script = await build.outputs.find(file => file.path.endsWith(".js"))!.text();
    const css = await productCss() + (await build.outputs.find(file => file.path.endsWith(".css"))?.text() || "");
    let revision = 0;
    const clients: Record<string, unknown>[] = [];
    server = Bun.serve({ port: 0, async fetch(request) {
        const path = new URL(request.url).pathname;
        const ok = (data: unknown) => Response.json({ code: 0, data, msg: "ok" });
        if (path === "/app.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (path === "/style.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (path === "/api/assistant/ui-session") return ok({ token: "fixture-ui-session", expiresAt: Date.now() + 60000 });
        if (path === "/api/workspace/model-config") return request.method === "PUT" ? ok({ saved: true, revision: ++revision }) : ok({ config: {}, revision, health: "default", source: "local" });
        if (path === "/api/plugins/catalog") return ok({ providers: [
            { id: "chat-completion", name: "Chat Completions", vendor: "OpenAI", version: "1", categories: ["text"], scopes: ["user.custom-channel"], enabled: true, create: "POST /v1/chat/completions" },
            { id: "openai-image", name: "OpenAI Images", vendor: "OpenAI", version: "1", categories: ["image"], scopes: ["user.custom-channel"], enabled: true, create: "POST /v1/images/generations" },
        ] });
        if (path === "/api/diagnostics/preview") return ok({ taskCount: 0, taskLogCount: 0, apiCallCount: 0, clientEventLimit: 100, estimatedBytes: 0, willTruncate: false });
        if (path === "/api/diagnostics/environment") return ok({ checks: [] });
        if (path === "/api/agent-clients" && request.method === "GET") return ok({ clients, cli: { available: true, installCommand: "vetra fixture-install" } });
        if (path === "/api/agent-clients" && request.method === "POST") {
            const body = await request.json();
            const client = { id: "fixture-" + clients.length, kind: body.kind, label: "测试连接", mode: "read-write", createdAt: new Date().toISOString(), lastUsedAt: null };
            clients.push(client);
            return ok({ client, setup: { kind: body.kind, command: "vetra fixture-once-only" } });
        }
        if (path.startsWith("/api/agent-clients/") && request.method === "DELETE") {
            const index = clients.findIndex(client => client.id === path.split("/").pop());
            if (index >= 0) clients.splice(index, 1);
            return ok({ revoked: true });
        }
        if (path.startsWith("/api/")) return ok([]);
        return new Response('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script type="module" src="/app.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
    mkdirSync(screenshotDir, { recursive: true });
}, 60000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

for (const width of [390, 1440]) for (const dark of [false, true]) test(`settings help alignment and storage actions ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 950 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        const assistant = page.getByRole("region", { name: "助手配置", exact: true });
        await assistant.scrollIntoViewIfNeeded();
        expect(await assistant.locator(".settings-pane-header > h2").textContent()).toBe("助手配置");
        expect(await assistant.locator(".settings-header-actions .settings-help").count()).toBe(1);
        for (const label of ["思考等级", "Skill 加载策略"]) {
            const help = page.getByRole("button", { name: `${label}说明`, exact: true });
            const difference = await help.evaluate(element => {
                const text = element.parentElement!.getBoundingClientRect();
                const icon = element.querySelector("svg")!.getBoundingClientRect();
                return Math.abs(text.y + text.height / 2 - icon.y - icon.height / 2);
            });
            expect(difference).toBeLessThan(0.5);
        }
        const help = page.getByRole("button", { name: "Skill 加载策略说明", exact: true });
        await page.evaluate(() => document.fonts.ready);
        await page.mouse.move(0, 0);
        await help.hover();
        const tooltip = page.getByRole("tooltip");
        await tooltip.waitFor();
        expect(await tooltip.textContent()).toContain("自动时先判断是否需要技能");
        expect(await tooltip.evaluate(element => getComputedStyle(element).padding)).toBe("12px 16px");
        await page.screenshot({ path: `${screenshotDir}/help-${width}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        await page.keyboard.press("Escape");
        await page.getByRole("tab", { name: "存储设置", exact: true }).click();
        const choose = page.getByRole("button", { name: "选择文件夹", exact: true });
        const migrate = page.getByRole("button", { name: "迁移数据", exact: true });
        await choose.click();
        expect(await page.getByRole("textbox", { name: "新存储目录" }).inputValue()).toBe("E:\\vetra");
        const chooseBox = (await choose.boundingBox())!;
        const migrateBox = (await migrate.boundingBox())!;
        expect(Math.abs(chooseBox.y - migrateBox.y)).toBeLessThan(0.5);
        expect(await migrate.isEnabled()).toBe(true);
        await page.getByRole("button", { name: "参考素材对象存储说明", exact: true }).hover();
        await page.getByRole("tooltip").waitFor();
        expect(await page.getByRole("tooltip").evaluate(element => getComputedStyle(element).padding)).toBe("12px 16px");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `${screenshotDir}/storage-${width}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
    } finally { await page.close(); }
}, 30000);

for (const dark of [false, true]) test(`unified workspace settings have no creative direction selector dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width: dark ? 390 : 1440, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const requests: string[] = [];
    const errors: string[] = [];
    page.on("request", request => requests.push(new URL(request.url()).pathname));
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        await page.getByRole("heading", { name: "设置", exact: true }).waitFor();
        const sections = page.getByRole("tablist", { name: "设置分类", exact: true });
        await sections.waitFor({ state: "visible" });
        const buttons = sections.getByRole("tab");
        expect(await buttons.allTextContents()).toEqual(["基础设置", "模型配置", "存储设置", "Vetra MCP"]);
        for (let index = 0; index < 4; index++) {
            const button = buttons.nth(index);
            await button.click();
            await page.waitForFunction(index => document.querySelectorAll('[aria-label="设置分类"] [role="tab"]')[index]?.getAttribute("aria-selected") === "true", index);
            expect(await page.getByText(/创作模式|平面设计模式|短剧模式|通用模式/).count()).toBe(0);
        }
        expect(requests.filter(path => /creative[-_]mode/.test(path))).toEqual([]);
        expect(errors).toEqual([]);
        await page.screenshot({ path: `${screenshotDir}/unified-workspace-${dark ? "dark" : "light"}.png`, animations: "disabled" });
    } finally { await page.close(); }
}, 30000);



for (const dark of [false, true]) test(`empty model settings show consistent placeholders and open channels dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width: dark ? 390 : 1440, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + (dark ? "?empty&dark" : "?empty"));
        const grid = page.locator('[aria-label="默认模型配置"] .model-default-settings');
        await grid.waitFor();
        expect(await grid.getByText("暂无可用模型", { exact: true }).count()).toBe(5);
        expect(await grid.locator("input[role=combobox]:disabled").count()).toBe(5);
        expect(await grid.textContent()).not.toContain("跟随默认文本模型");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `${screenshotDir}/empty-models-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        expect(await page.getByRole("button", { name: "添加渠道", exact: true }).count()).toBe(1);
        await page.getByRole("button", { name: "添加渠道", exact: true }).click();
        await page.getByText("添加你的第一个模型渠道", { exact: true }).waitFor();
        await page.getByRole("button", { name: "添加渠道", exact: true }).waitFor();
    } finally { await page.close(); }
}, 20000);

for (const width of [390, 1440]) for (const dark of [false, true]) test(`settings overflow scrolls only the active content ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 500 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        await page.getByRole("heading", { name: "设置", exact: true }).waitFor();
        // 设置页用集合页骨架：标题行和分区页签固定，只有内容区（.collection-page-body）滚动。
        const header = page.locator(".settings-hub .collection-page-header");
        const tabs = page.getByRole("tablist", { name: "设置分类" });
        const body = page.locator(".settings-hub .collection-page-body");
        const headerBefore = await header.boundingBox();
        const tabsBefore = await tabs.boundingBox();
        // 模型列表会在异步加载后重绘，用伪元素模拟长内容，避免重绘移除测试占位。
        await page.addStyleTag({ content: '.settings-hub [role="tabpanel"]:not([hidden])::after { content: ""; display: block; min-height: 1400px; }' });
        for (const name of ["模型配置", "存储设置", /MCP/]) {
            await page.getByRole("tab", { name }).click();
            const pane = page.locator('.settings-hub [role="tabpanel"]:not([hidden])');
            await pane.waitFor({ state: "visible" });
            await body.evaluate(element => { element.scrollTop = 0; });
            expect(await body.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(600);
            const bounds = (await body.boundingBox())!;
            expect(bounds.height).toBeGreaterThan(0);
            expect(bounds.y).toBeGreaterThanOrEqual(tabsBefore!.y + tabsBefore!.height - 1);
            expect(bounds.y + bounds.height).toBeLessThanOrEqual(501);
            await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + Math.min(bounds.height / 2, 100));
            await page.mouse.wheel(0, 600);
            await page.waitForFunction(() => document.querySelector(".settings-hub .collection-page-body")!.scrollTop > 0);
            expect(await header.boundingBox()).toEqual(headerBefore);
            expect(await tabs.boundingBox()).toEqual(tabsBefore);
            expect(await body.evaluate(element => {
                const scrollingAncestors = [];
                for (let parent = element.parentElement; parent; parent = parent.parentElement) {
                    if (parent.scrollTop) scrollingAncestors.push(parent.className);
                }
                return scrollingAncestors;
            })).toEqual([]);
            expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
            await page.mouse.wheel(0, 600);
            expect(await header.boundingBox()).toEqual(headerBefore);
            expect(await tabs.boundingBox()).toEqual(tabsBefore);
        }
        await page.screenshot({ path: `${screenshotDir}/content-scroll-${width}-${dark}.png` });
    } finally { await page.close(); }
}, 30000);

for (const width of [390, 1440]) for (const dark of [false, true]) test(`settings hub layout and draft retention ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        await page.getByRole("heading", { name: "设置", exact: true }).waitFor();
        const sidebar = page.locator(".app-workspace-sidebar");
        if (width >= 1024) {
            await sidebar.getByRole("button", { name: /^设置与帮助/ }).click();
            const settingsLink = page.getByRole("link", { name: "设置", exact: true });
            expect(await settingsLink.getAttribute("href")).toBe("/settings");
            expect(await settingsLink.getAttribute("aria-current")).toBe("page");
            await settingsLink.press("Escape");
        }
        expect(await sidebar.getByText("模型配置", { exact: true }).count()).toBe(0);
        expect(await sidebar.getByText(/MCP/).count()).toBe(0);
        expect(await page.getByRole("tab").count()).toBe(4);
        await page.screenshot({ path: `${screenshotDir}/models-${width}-${dark}.png` });
        await page.getByRole("tab", { name: "存储设置" }).click();
        await page.getByRole("textbox", { name: "S3 端点" }).fill("https://draft.example.com");
        await page.getByRole("textbox", { name: "新存储目录" }).fill("E:\\draft");
        await page.getByLabel("Secret Access Key", { exact: true }).fill("fixture-draft-secret");
        await page.getByRole("tab", { name: "模型配置" }).click();
        await page.getByRole("tab", { name: "存储设置" }).click();
        expect(await page.getByRole("textbox", { name: "S3 端点" }).inputValue()).toBe("https://draft.example.com");
        expect(await page.getByLabel("Secret Access Key", { exact: true }).inputValue()).toBe("fixture-draft-secret");
        expect(await page.getByRole("textbox", { name: "新存储目录" }).inputValue()).toBe("E:\\draft");
        await page.getByRole("button", { name: "保存并测试上传" }).click();
        await page.getByText("存储测试通过", { exact: true }).waitFor();
        expect(await page.evaluate(() => (window as any).settingsFixture.calls)).toEqual({ storageReads: 1, storageSaves: 1, storageTests: 1 });
        await page.screenshot({ path: `${screenshotDir}/storage-${width}-${dark}.png` });
        await page.getByRole("tab", { name: /MCP/ }).click();
        await page.getByRole("tabpanel", { name: "Vetra MCP", exact: true }).waitFor();
        await page.getByText("命令行工具", { exact: true }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        expect(await page.getByRole("tab", { name: /MCP/ }).getAttribute("aria-selected")).toBe("true");
        await page.screenshot({ path: `${screenshotDir}/mcp-${width}-${dark}.png` });
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30000);

test("MCP one-time setup survives tab switches and can still disconnect", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + "?section=mcp");
        const codex = page.locator('[data-agent-client-kind="codex"]');
        await codex.getByRole("button", { name: /连\s*接/ }).click();
        await codex.getByRole("button", { name: "生成连接配置" }).click();
        await codex.getByText("vetra fixture-once-only", { exact: true }).waitFor();
        await page.getByRole("tab", { name: "模型配置" }).click();
        await page.getByRole("tab", { name: /MCP/ }).click();
        await codex.getByText("vetra fixture-once-only", { exact: true }).waitFor();
        await codex.getByRole("button", { name: /收\s*起/ }).first().click();
        await codex.getByRole("button", { name: /管\s*理/ }).click();
        await codex.getByRole("button", { name: /断\s*开/ }).click();
        await page.getByRole("button", { name: /断\s*开/ }).last().click();
        await codex.getByRole("button", { name: /连\s*接/ }).waitFor();
        await page.locator(".ant-message").getByText("已断开", { exact: true }).waitFor();
        expect(await page.locator(".settings-feedback-host").count()).toBe(0);
    } catch (error) {
        console.error("MCP fixture state:", await page.locator("body").innerText());
        throw error;
    } finally { await page.close(); }
}, 30000);

for (const width of [390, 1440]) for (const dark of [false, true]) test(`basic settings contain defaults and agent preferences ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const writes: Record<string, any>[] = [];
    page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/workspace/model-config" && request.method() === "PUT") writes.push(request.postDataJSON());
    });
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        const defaults = page.getByRole("region", { name: "默认模型配置", exact: true });
        const agent = page.getByRole("region", { name: "助手配置", exact: true });
        await defaults.waitFor();
        await agent.waitFor();
        expect(await defaults.locator("h3").allTextContents()).toEqual(["默认生图模型", "默认视频模型", "默认文本模型", "助手模型", "默认音频模型"]);
        expect(await agent.locator("h3").allTextContents()).toEqual(["思考等级", "Skill 加载策略"]);
        expect(await agent.getByRole("combobox").count()).toBe(2);
        expect(await page.getByRole("region", { name: "模型渠道配置", exact: true }).count()).toBe(0);
        const modelsBefore = await page.evaluate(() => {
            const config = (window as any).settingsFixture.config();
            return [config.imageModel, config.videoModel, config.textModel, config.audioModel, config.assistantModel];
        });
        const thinking = agent.getByRole("combobox", { name: "思考等级", exact: true });
        await thinking.click();
        await page.locator(".ant-select-dropdown:visible").getByTitle("高", { exact: true }).click();
        const skills = agent.getByRole("combobox", { name: "Skill 加载策略", exact: true });
        await skills.click();
        await page.locator(".ant-select-dropdown:visible").getByTitle("手动", { exact: true }).waitFor();
        await skills.press("ArrowDown");
        await skills.press("Enter");
        await page.waitForFunction(() => {
            const config = (window as any).settingsFixture.config();
            return config.agentThinkingLevel === "high" && config.agentSkillLoading === "manual";
        });
        for (let attempt = 0; attempt < 30 && !writes.some(write => write.config?.agentThinkingLevel === "high" && write.config?.agentSkillLoading === "manual"); attempt++) await page.waitForTimeout(100);
        expect(writes.some(write => write.config?.agentThinkingLevel === "high" && write.config?.agentSkillLoading === "manual")).toBe(true);
        expect(await page.evaluate(() => {
            const config = (window as any).settingsFixture.config();
            return [config.imageModel, config.videoModel, config.textModel, config.audioModel, config.assistantModel];
        })).toEqual(modelsBefore);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `${screenshotDir}/basic-agent-${width}-${dark}.png`, animations: "disabled" });
        await page.getByRole("tablist", { name: "设置分类", exact: true }).getByRole("tab", { name: "模型配置", exact: true }).click();
        await page.getByRole("region", { name: "模型渠道配置", exact: true }).waitFor();
        expect(await agent.isVisible()).toBe(false);
        expect(await defaults.isVisible()).toBe(false);
        await page.getByRole("tablist", { name: "设置分类", exact: true }).getByRole("tab", { name: "基础设置", exact: true }).click();
        await agent.waitFor({ state: "visible" });
        expect(await agent.textContent()).toContain("手动");
    } finally { await page.close(); }
}, 30000);

test("browser storage and model deep links stay accessible", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + "?browser&section=storage");
        await page.getByText("在桌面版中管理存储", { exact: true }).waitFor();
        expect(await page.getByRole("tab", { name: "存储设置" }).getAttribute("aria-selected")).toBe("true");
        // 默认模型在基础设置里，旧的 section=models 链接落到基础设置。
        await page.goto(server.url + "?section=models");
        await page.getByRole("combobox", { name: "默认文本模型" }).waitFor();
        expect(await page.getByRole("tab", { name: "基础设置" }).getAttribute("aria-selected")).toBe("true");
        await page.getByRole("tab", { name: "模型配置" }).focus();
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Enter");
        await page.getByRole("textbox", { name: "新存储目录" }).waitFor();
    } finally { await page.close(); }
}, 30000);

test("model editor and diagnostics remain usable inside the settings hub", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        // 设置页默认进基础设置，渠道编辑在“模型配置”分区。
        await page.goto(server.url + "?section=channels&diagnosticLink");
        await page.getByRole("button", { name: /编\s*辑/ }).click();
        const editor = page.getByRole("dialog");
        await editor.getByText("连接配置", { exact: true }).click();
        expect(await editor.getByLabel("API Key", { exact: true }).inputValue()).toBe("fixture-key");
        await editor.getByRole("textbox", { name: "渠道名称" }).fill("更新后的工作室");
        await editor.getByText("模型管理", { exact: true }).click();
        const save = page.waitForRequest(request => request.method() === "PUT" && request.url().endsWith("/api/workspace/model-config"));
        await editor.getByRole("button", { name: "保存修改" }).click();
        expect((await save).postDataJSON().config.channels[0].apiKey).toBe("fixture-key");
        await editor.waitFor({ state: "hidden" });
        await page.getByRole("heading", { name: "更新后的工作室", exact: true }).waitFor();
        await page.getByRole("link", { name: "打开诊断链接" }).click();
        const diagnostics = page.getByRole("dialog");
        await diagnostics.getByText("包含 0 个任务、0 次模型调用及前端日志。", { exact: true }).waitFor();
        await diagnostics.getByRole("textbox", { name: "问题描述" }).fill("诊断草稿");
        await diagnostics.getByRole("button", { name: "关闭问题诊断" }).click();
        await page.getByRole("tab", { name: /MCP/ }).click();
        await page.getByRole("tab", { name: "模型配置" }).click();
        await page.getByRole("link", { name: "打开诊断链接" }).click();
        expect(await page.getByRole("textbox", { name: "问题描述" }).inputValue()).toBe("诊断草稿");
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30000);

for (const width of [375, 1440]) for (const dark of [false, true]) test(`settings cards match storage ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + `?section=storage${dark ? "&dark" : ""}`);
        const storage = page.getByRole("region", { name: "本地存储", exact: true });
        await storage.waitFor();
        const storageStyle = await storage.evaluate(element => { const style = getComputedStyle(element); return { background: style.backgroundColor, radius: style.borderRadius, padding: style.padding }; });
        for (const [tab, name, heading] of [["基础设置", "默认模型配置", "默认模型"], ["模型配置", "模型渠道配置", "模型渠道"]]) {
            await page.getByRole("tablist", { name: "设置分类", exact: true }).getByRole("tab", { name: tab, exact: true }).click();
            const card = page.getByRole("region", { name, exact: true });
            await card.waitFor();
            if (tab === "基础设置") await card.getByRole("heading", { name: heading, exact: true }).waitFor();
            else expect(await card.getByRole("heading", { name: "模型服务", exact: true }).count()).toBe(0);
            expect(await card.evaluate(element => { const style = getComputedStyle(element); return { background: style.backgroundColor, radius: style.borderRadius, padding: style.padding }; })).toEqual(storageStyle);
            expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            if (tab === "基础设置") {
                expect(await card.getByRole("combobox").count()).toBe(5);
                await card.getByRole("combobox", { name: "默认文本模型", exact: true }).click();
                await page.locator(".ant-select-dropdown:visible").getByText("chat-b", { exact: true }).click();
            } else {
                await card.getByRole("region", { name: "文本模型", exact: true }).waitFor();
                await card.getByRole("region", { name: "图片模型", exact: true }).waitFor();
                const body = page.locator(".collection-page-body");
                const bodyBounds = (await body.boundingBox())!;
                const cardBounds = (await card.boundingBox())!;
                const bottomPadding = await body.evaluate(element => parseFloat(getComputedStyle(element).paddingBottom));
                expect(cardBounds.y + cardBounds.height).toBeGreaterThanOrEqual(bodyBounds.y + bodyBounds.height - bottomPadding - 1);
                // 设置页标题行和其他集合页一致，下方不再有分隔线。
                expect(await page.locator(".collection-page-header").evaluate(element => parseFloat(getComputedStyle(element).borderBottomWidth))).toBe(0);
            }
            await card.getByRole("heading").first().click();
            await page.screenshot({ path: `${screenshotDir}/settings-card-${tab === "基础设置" ? "basic" : "models"}-${width}-${dark}.png` });
        }
    } finally { await page.close(); }
}, 30000);

for (const [width, height] of [[375, 844], [844, 375], [1440, 900]]) for (const dark of [false, true]) test(`model capability groups and compact dialogs ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.route("**/api/plugins/catalog**", route => route.fulfill({ json: { code: 0, msg: "ok", data: { providers: [
            { id: "chat-completion", name: "Chat Completions", vendor: "OpenAI", version: "1", categories: ["text"], scopes: ["user.custom-channel"], enabled: true, create: "POST /v1/chat/completions" },
            { id: "openai-image", name: "OpenAI Images", vendor: "OpenAI", version: "1", categories: ["image"], scopes: ["user.custom-channel"], enabled: true, create: "POST /v1/images/generations" },
            ...Array.from({ length: 24 }, (_, index) => ({ id: `fixture-protocol-${index}`, name: `Fixture Protocol ${String(index).padStart(2, "0")}`, vendor: "Fixture", version: "1", categories: ["text"], scopes: ["user.custom-channel"], enabled: true, create: `POST /v1/fixture/${index}` })),
        ] } } }));
        await page.goto(server.url + `?section=channels${dark ? "&dark" : ""}`);
        await page.getByRole("heading", { name: "设置", exact: true }).waitFor();
        const textGroup = page.getByRole("region", { name: "文本模型", exact: true });
        const imageGroup = page.getByRole("region", { name: "图片模型", exact: true });
        await textGroup.waitFor();
        expect(await textGroup.getByRole("button").count()).toBe(2);
        expect(await imageGroup.getByRole("button").count()).toBe(1);
        expect(await page.getByRole("region", { name: "视频模型", exact: true }).count()).toBe(0);
        expect(await page.locator(".channel-model-kind, .settings-channel-detail-url").count()).toBe(0);
        expect(await page.getByText("本地模型渠道", { exact: true }).count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `${screenshotDir}/model-groups-${width}-${dark}.png` });
        await textGroup.getByRole("button", { name: "配置 chat-a", exact: true }).click();
        const editor = page.getByRole("dialog");
        await editor.waitFor();
        await page.waitForFunction(() => {
            const dialog = document.querySelector(".ant-modal");
            return dialog && getComputedStyle(dialog).opacity === "1" && !dialog.className.includes("zoom");
        });
        const editorBounds = (await editor.boundingBox())!;
        expect(editorBounds.width).toBeLessThanOrEqual(Math.min(920, width - 24));
        expect(editorBounds.x).toBeGreaterThanOrEqual(0);
        expect(editorBounds.y + editorBounds.height).toBeLessThanOrEqual(height);
        expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        const protocolList = editor.getByRole("radiogroup", { name: "调用协议", exact: true });
        const detail = editor.locator(".choice-browser-detail");
        await protocolList.getByText("Fixture Protocol 23", { exact: true }).waitFor({ state: "attached" });
        const listBounds = (await protocolList.boundingBox())!;
        const detailBounds = (await detail.boundingBox())!;
        expect(detailBounds.x).toBeGreaterThanOrEqual(listBounds.x + listBounds.width - 1);
        expect(Math.abs(detailBounds.y - listBounds.y)).toBeLessThanOrEqual(1);
        expect(await detail.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
        expect(listBounds.height).toBeGreaterThanOrEqual(48);
        expect(await protocolList.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
        expect(await editor.locator(".ant-tabs-body-holder").evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
        const fixedRegions = editor.locator(".app-dialog-heading, .ant-tabs-nav, .choice-browser > .ant-input-affix-wrapper, .choice-browser-detail, .app-dialog-footer");
        const fixedBounds = await fixedRegions.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
        await protocolList.hover();
        await page.mouse.wheel(0, 500);
        await page.waitForFunction(() => (document.querySelector(".model-editor-protocol-panel .choice-browser-list")?.scrollTop || 0) > 0);
        expect(await detail.boundingBox()).toEqual(detailBounds);
        expect(await editor.boundingBox()).toEqual(editorBounds);
        expect(await editor.locator(".ant-tabs-body-holder").evaluate(element => element.scrollTop)).toBe(0);
        expect(await fixedRegions.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()))).toEqual(fixedBounds);
        await protocolList.evaluate(element => { element.scrollTop = 0; });
        await editor.locator(".app-dialog-heading").hover();
        await page.screenshot({ path: `${screenshotDir}/model-editor-${width}-${dark}.png`, animations: "allow" });
        const protocolSearch = editor.getByRole("textbox", { name: "搜索调用协议", exact: true });
        await protocolSearch.fill("Fixture Protocol 23");
        expect(await protocolList.getByRole("radio").count()).toBe(1);
        await protocolList.getByRole("radio").check();
        expect(await detail.locator("strong").innerText()).toBe("Fixture Protocol 23");
        await protocolSearch.fill("no-matching-protocol");
        await protocolList.getByRole("status").waitFor();
        expect(await detail.locator("strong").innerText()).toBe("Fixture Protocol 23");
        await protocolSearch.clear();
        await editor.getByRole("tab", { name: "能力与参数", exact: true }).click();
        await editor.getByRole("tab", { name: "基本信息", exact: true }).click();
        await page.waitForFunction(() => {
            const detail = document.querySelector(".model-editor-protocol-panel .choice-browser-detail");
            const list = document.querySelector(".model-editor-protocol-panel .choice-browser-list");
            return detail && list && list.clientHeight >= 48 && detail.scrollHeight <= detail.clientHeight + 1;
        });
        expect(await protocolList.getByRole("radio", { checked: true }).inputValue()).toBe("fixture-protocol-23");
        expect(await detail.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
        await editor.locator(".ant-segmented-item").filter({ hasText: "视频" }).click();
        await editor.getByRole("button", { name: /完\s*成/ }).click();
        await editor.waitFor({ state: "hidden" });
        const videoGroup = page.getByRole("region", { name: "视频模型", exact: true });
        await videoGroup.getByRole("button", { name: "配置 chat-a", exact: true }).waitFor();
        expect(await textGroup.getByRole("button").count()).toBe(1);
        await page.getByRole("button", { name: "添加渠道", exact: true }).click();
        await editor.waitFor();
        await page.waitForFunction(() => {
            const dialog = document.querySelector(".ant-modal");
            return dialog && getComputedStyle(dialog).opacity === "1" && !dialog.className.includes("zoom");
        });
        const serviceBounds = (await editor.boundingBox())!;
        expect(serviceBounds.width).toBeLessThanOrEqual(Math.min(640, width - 24));
        expect(await editor.getByText("模型目录地址", { exact: true }).count()).toBe(0);
        expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await editor.getByRole("textbox", { name: "渠道名称" }).fill("新服务");
        await page.screenshot({ path: `${screenshotDir}/model-service-${width}-${dark}.png`, animations: "allow" });
        await editor.getByLabel("API Key", { exact: true }).fill("fixture-key");
        await editor.getByRole("textbox", { name: "API 地址", exact: true }).fill("https://api.example.com/v1");
        await editor.getByText("模型管理", { exact: true }).click();
        await editor.getByRole("textbox", { name: "模型 ID", exact: true }).fill("new-text-model");
        await editor.getByRole("button", { name: /添\s*加/, exact: true }).click();
        await editor.getByRole("button", { name: "保存渠道", exact: true }).click();
        await editor.waitFor({ state: "hidden" });
        await page.locator(".settings-channel-master-item").filter({ hasText: "新服务" }).click();
        await page.getByRole("region", { name: "文本模型", exact: true }).getByRole("button", { name: "配置 new-text-model", exact: true }).waitFor();
        await page.getByRole("button", { name: "设置默认模型", exact: true }).click();
        await page.getByRole("combobox", { name: "默认文本模型", exact: true }).waitFor();
        await page.getByRole("tab", { name: "模型配置", exact: true }).click();
        await page.getByRole("button", { name: "管理模型", exact: true }).click();
        await page.locator(".model-service-modal").getByText("管理模型 · 新服务", { exact: true }).waitFor();
        await page.getByRole("textbox", { name: "搜索模型", exact: true }).waitFor();
        await page.locator(".model-service-modal .app-dialog-close").click();
        expect(errors).toEqual([]);
    } catch (error) {
        console.error("Model groups fixture state:", errors, await page.locator("body").innerText());
        console.error("Model dialog geometry:", await page.locator(".model-editor-modal .ant-modal-body, .model-editor-modal .ant-tabs-body-holder, .model-editor-modal .ant-tabs-body, .model-editor-protocol-panel, .model-editor-protocol-panel .choice-browser-panels, .model-editor-protocol-panel .choice-browser-list, .model-editor-protocol-panel .choice-browser-detail").evaluateAll(elements => elements.map(element => ({ name: element.className, bounds: element.getBoundingClientRect().toJSON(), scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }))));
        throw error;
    } finally { await page.close(); }
}, 30000);

for (const [width, dark] of [[390, false], [1440, true]] as const) test(`switching a service preset asks before clearing the draft ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(`${server.url}?section=channels&empty=1${dark ? "&dark" : ""}`);
        await page.getByText("添加你的第一个模型渠道", { exact: true }).waitFor();
        await page.getByRole("button", { name: "添加渠道", exact: true }).click();
        const editor = page.locator(".model-service-modal");
        await editor.getByText("选择服务商", { exact: true }).waitFor();
        expect(await editor.getByText("秘塔", { exact: true }).count()).toBe(0);
        await editor.getByRole("textbox", { name: "渠道名称", exact: true }).fill("我的渠道草稿");
        await editor.getByLabel("API Key", { exact: true }).fill("fixture-key");
        await editor.getByRole("button", { name: "OpenAI", exact: true }).click();
        const confirmation = page.getByRole("dialog").filter({ hasText: "切换服务商将清空当前配置" });
        await confirmation.waitFor();
        await confirmation.getByRole("button", { name: "继续编辑", exact: true }).click();
        await confirmation.waitFor({ state: "hidden" });
        expect(await editor.getByRole("textbox", { name: "渠道名称", exact: true }).inputValue()).toBe("我的渠道草稿");
        expect(await editor.getByLabel("API Key", { exact: true }).inputValue()).toBe("fixture-key");
        await editor.getByRole("button", { name: "OpenAI", exact: true }).click();
        await confirmation.getByRole("button", { name: "切换服务商", exact: true }).click();
        await confirmation.waitFor({ state: "hidden" });
        expect(await editor.getByRole("textbox", { name: "渠道名称", exact: true }).inputValue()).toBe("OpenAI");
        expect(await editor.getByRole("textbox", { name: "API 地址", exact: true }).inputValue()).toBe("https://api.openai.com/v1");
        expect(await editor.getByLabel("API Key", { exact: true }).inputValue()).toBe("");
    } finally { await page.close(); }
}, 30000);

for (const [width, height] of [[375, 844], [844, 375], [1440, 900]]) for (const dark of [false, true]) test(`image layer switch persists and filters generation ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url + `?section=channels${dark ? "&dark" : ""}`);
        const imageGroup = page.getByRole("region", { name: "图片模型", exact: true });
        await imageGroup.getByRole("button", { name: "配置 image-a", exact: true }).click();
        const editor = page.getByRole("dialog");
        await editor.getByRole("tab", { name: "能力与参数", exact: true }).click();
        const layerSwitch = editor.getByRole("switch", { name: "图片拆层支持", exact: true });
        const generationSwitch = editor.getByRole("switch", { name: "普通生图支持", exact: true });
        expect(await layerSwitch.getAttribute("aria-checked")).toBe("false");
        await layerSwitch.focus();
        await page.keyboard.press("Space");
        expect(await layerSwitch.getAttribute("aria-checked")).toBe("true");
        expect(await generationSwitch.getAttribute("aria-checked")).toBe("true");
        const saved = page.waitForResponse(response => {
            const request = response.request();
            if (!response.url().endsWith("/api/workspace/model-config") || request.method() !== "PUT") return false;
            const image = request.postDataJSON().config.channels[0].modelProfiles.find((profile: { model: string }) => profile.model === "image-a")?.capabilityConfig?.image;
            return image?.layerDecomposition === true && image.generation === false;
        });
        await generationSwitch.click();
        expect(await layerSwitch.getAttribute("aria-checked")).toBe("true");
        expect(await editor.getByRole("button", { name: "生成测试", exact: true }).isDisabled()).toBe(true);
        await editor.getByRole("button", { name: /完\s*成/ }).click();
        expect((await saved).ok()).toBe(true);
        await editor.waitFor({ state: "hidden" });
        const state = await page.evaluate(() => {
            const config = (window as any).settingsFixture.config();
            return { imageModels: config.imageModels, layerDecomposition: config.channels[0].modelProfiles.find((profile: any) => profile.model === "image-a").capabilityConfig.image.layerDecomposition };
        });
        expect(state).toEqual({ imageModels: [], layerDecomposition: true });
        await imageGroup.getByRole("button", { name: "配置 image-a", exact: true }).click();
        await editor.getByRole("tab", { name: "能力与参数", exact: true }).click();
        expect(await layerSwitch.getAttribute("aria-checked")).toBe("true");
        expect(await generationSwitch.getAttribute("aria-checked")).toBe("false");
        await layerSwitch.scrollIntoViewIfNeeded();
        expect(await layerSwitch.isVisible()).toBe(true);
        expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `${screenshotDir}/image-layer-switch-${width}-${dark}.png`, animations: "disabled" });
        await generationSwitch.click();
        await layerSwitch.click();
        await editor.getByRole("button", { name: /完\s*成/ }).click();
        await editor.waitFor({ state: "hidden" });
        expect(await page.evaluate(() => (window as any).settingsFixture.config().imageModels)).toEqual(["studio::image-a"]);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30000);

test("storage directory chooser and migration failure remain actionable", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + "?section=storage");
        await page.getByRole("button", { name: "选择文件夹" }).click();
        expect(await page.getByRole("textbox", { name: "新存储目录" }).inputValue()).toBe("E:\\vetra");
        const migrate = page.getByRole("button", { name: "迁移数据" });
        await migrate.click();
        await page.getByRole("alert").getByText("fixture migration blocked", { exact: true }).waitFor();
        expect(await migrate.isEnabled()).toBe(true);
    } finally { await page.close(); }
}, 30000);

test("save and return waits for model persistence and reports failure", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url + "?continue=1");
        await page.getByRole("combobox", { name: "默认文本模型" }).click();
        await page.route("**/api/workspace/model-config", route => route.request().method() === "PUT" ? route.fulfill({ status: 500, json: { code: 50000, msg: "fixture save failed", reason: "save_failed" } }) : route.continue());
        await page.locator(".ant-select-dropdown:visible").getByText("chat-b", { exact: true }).click();
        await page.getByRole("tab", { name: /MCP/ }).click();
        await page.getByRole("button", { name: "保存并返回" }).click();
        await page.locator(".ant-message").getByText("fixture save failed", { exact: true }).waitFor();
        expect(await page.getByRole("heading", { name: "设置", exact: true }).isVisible()).toBe(true);
        await page.unroute("**/api/workspace/model-config");
        await page.getByRole("button", { name: "保存并返回" }).click();
        await page.getByText("已返回创作", { exact: true }).waitFor();
    } catch (error) {
        console.error("Save fixture state:", await page.locator("body").innerText());
        throw error;
    } finally { await page.close(); }
}, 30000);
