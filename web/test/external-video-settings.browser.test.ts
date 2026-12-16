import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { chromium, type Browser, type Locator } from "playwright";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import manifest from "../../plugin-packages/metaso/manifest.json";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let generationRequests = 0;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/external-video-settings-harness.tsx"], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "source", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    const cssPath = import.meta.dir + "/../src/styles/globals.css";
    const css = (await postcss([tailwind({ base: import.meta.dir + "/.." })]).process(readFileSync(cssPath, "utf8"), { from: cssPath })).css
        + readFileSync(import.meta.dir + "/../src/styles/vetra-local-overrides.css", "utf8")
        + readFileSync(import.meta.dir + "/../src/styles/workspace-product.css", "utf8")
        + await build.outputs.find((output) => output.path.endsWith(".css"))!.text();
    const providers = [
        { id: "newapi", name: "OpenAI Videos / Sora", create: "POST /v1/videos", poll: "GET /v1/videos/{task_id}", contentType: "multipart/form-data" },
        { id: "video-generations-json", name: "视频生成 JSON · ratio / duration", create: "POST /v1/video/generations", poll: "GET /v1/video/generations/{task_id}", contentType: "application/json" },
    ].map((provider) => ({ ...provider, version: "1.0.0", vendor: "vetra", categories: ["video"], scopes: ["user.custom-channel"], enabled: true }));
    server = Bun.serve({ port: 0, fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (url.pathname === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (url.pathname === "/api/plugins/catalog") return Response.json({ code: 0, data: { providers }, msg: "ok" });
        if (url.pathname === "/api/workspace/model-config") return Response.json({ code: 0, data: { config: {}, revision: 1, health: "ready", source: "local" }, msg: "ok" });
        if (url.pathname.startsWith("/api/")) { generationRequests++; return Response.json({ code: 0, data: {}, msg: "ok" }); }
        const dark = url.searchParams.get("theme") === "dark";
        return new Response(`<html class="${dark ? "dark" : ""}"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><body class="app-product-overlays"><div id="root" class="app-product-workspace"></div><script type="module" src="/harness.js"></script></body></html>`, { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { server?.stop(true); await browser?.close(); }, 30000);

async function expectStackedSections(dialog: Locator) {
    const sections = await dialog.locator(".model-output-defaults, .admin-capability-group").evaluateAll(elements =>
        elements.map(element => element.getBoundingClientRect().toJSON()),
    );
    expect(sections.length).toBeGreaterThan(1);
    for (let index = 1; index < sections.length; index++) {
        expect(sections[index].top).toBeGreaterThanOrEqual(sections[index - 1].bottom);
        expect(sections[index].width).toBeCloseTo(sections[0].width, 0);
    }
}

test("Metaso image defaults keep both pixel sizes under the same 16:9 ratio", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const provider = manifest.contributes.providers.find(item => item.id === "metaso-h3-image")!;
    try {
        await page.route("**/api/plugins/catalog**", route => route.fulfill({ json: { code: 0, data: { providers: [{
            id: provider.id, name: provider.label, modelCapabilities: provider.modelCapabilities, categories: ["image"], enabled: true,
            create: "POST /v2/image_generation", version: manifest.version, vendor: "vetra",
        }] } } }));
        await page.goto(`${server.url}?theme=dark`);
        await page.getByText("模型管理", { exact: true }).click();
        await page.getByRole("textbox", { name: "模型 ID" }).fill("MiniMax-H3-Image");
        await page.getByRole("combobox", { name: "模型类型" }).click();
        await page.locator('.ant-select-item-option[title="图片"]').click();
        await page.getByRole("button", { name: /^添\s*加$/ }).click();
        const toggle = page.getByRole("button", { name: "高级模型设置与测试" });
        if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
        await page.locator(".channel-model-row").click();
        await page.locator('input[type="radio"][value="metaso-h3-image"]').check();
        await page.getByRole("tab", { name: "能力与参数" }).click();
        const defaults = page.getByRole("region", { name: "图片默认参数" });
        await defaults.waitFor();
        const dialog = page.locator(".model-editor-modal");
        await expectStackedSections(dialog);
        await dialog.getByText("高级参数", { exact: true }).click();
        expect(await dialog.getByText("输出格式", { exact: true }).isVisible()).toBe(true);
        expect(await dialog.getByText(/提示词增强|秘塔图片 ID|输出质量/).count()).toBe(0);
        await dialog.getByText("高级参数", { exact: true }).click();
        expect(await defaults.getByRole("button", { name: "16:9", exact: true }).count()).toBe(1);
        expect(await defaults.getByRole("button", { name: "2560 × 1440" }).getAttribute("aria-pressed")).toBe("true");
        await defaults.getByRole("button", { name: "2720 × 1536" }).click();
        const output = process.env.VETRA_TEST_SCREENSHOT_DIR;
        if (output) {
            mkdirSync(output, { recursive: true });
            await dialog.locator(".ant-tabs-body-holder").evaluate(element => element.scrollTop = 0);
            await dialog.screenshot({ path: `${output}/model-image-parameters.png`, animations: "disabled" });
        }
        await page.getByText("生成方式与规格", { exact: true }).click();
        await page.getByRole("button", { name: "2K 1:1", exact: true }).click();
        if (output) {
            await dialog.locator(".admin-capability-group[open]").evaluate(element => element.scrollIntoView({ block: "start" }));
            await dialog.screenshot({ path: `${output}/model-image-specs.png`, animations: "disabled" });
        }
        expect(await defaults.getByRole("button", { name: "2720 × 1536" }).getAttribute("aria-pressed")).toBe("true");
        await page.getByRole("button", { name: /^完\s*成$/ }).click();
        await page.getByRole("button", { name: "保存修改" }).click();
        await page.waitForFunction(() => document.querySelector('[data-testid="saved-config"]')?.textContent !== "unsaved");
        const saved = JSON.parse((await page.getByTestId("saved-config").textContent())!);
        expect(saved.modelProfiles[0].capabilityConfig.image.size.default).toBe("2720x1536");
        expect(saved.modelProfiles[0].capabilityConfig.image.size.values).toContain("2560x1440");
        expect(saved.modelProfiles[0].capabilityConfig.image.size.values).not.toContain("2048x2048");
    } finally { await page.close(); }
}, 60000);

test("a new video ID accepts a selected plugin and retains the site's limits on save", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const provider = manifest.contributes.providers.find(item => item.id === "metaso-video")!;
    try {
        await page.route("**/api/plugins/catalog**", route => route.fulfill({ json: { code: 0, data: { providers: [{
            id: provider.id, name: provider.label, modelCapabilities: provider.modelCapabilities, categories: ["video"], enabled: true,
            create: "POST /v2/video_generation", version: manifest.version, vendor: "vetra",
        }] } } }));
        await page.route("**/api/ai/models", route => route.fulfill({ json: { code: 0, data: { models: [{
            id: "future-model", modelType: "video", options: { durationSeconds: [{ value: "6" }, { value: "18" }], resolution: [{ value: "4K" }] },
        }] } } }));
        await page.goto(server.url.toString());
        await page.getByText("模型管理", { exact: true }).click();
        await page.getByRole("button", { name: "获取模型列表" }).click();
        await page.locator(".model-service-model").filter({ hasText: "future-model" }).click();
        await page.locator(".channel-model-row").click();
        await page.locator('input[type="radio"][value="metaso-video"]').check();
        await page.getByRole("tab", { name: "能力与参数" }).click();
        const dialog = page.locator(".model-editor-modal");
        await dialog.getByText(/渠道规格/).waitFor();
        await dialog.getByRole("button", { name: "18s", exact: true }).click();
        await dialog.getByRole("button", { name: "恢复默认" }).click();
        await page.getByRole("button", { name: /^恢\s*复$/ }).click();
        await dialog.locator('button[aria-pressed="true"]').filter({ hasText: /^6s$/ }).waitFor();
        await dialog.getByRole("button", { name: "18s", exact: true }).click();
        expect(await dialog.getByText("高级参数", { exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: /^完\s*成$/ }).click();
        await page.getByRole("button", { name: "保存修改" }).click();
        await page.waitForFunction(() => document.querySelector('[data-testid="saved-profile"]')?.textContent === "metaso-video");
        const saved = JSON.parse((await page.getByTestId("saved-config").textContent())!);
        expect(saved.modelProfiles[0].capabilityConfig.video).toMatchObject({ duration: { values: [6, 18], default: 18 }, resolutions: ["4K"] });
        expect(generationRequests).toBe(0);
    } finally { await page.close(); }
}, 60000);

test("video defaults are editable before opening channel limits on desktop and narrow screens", async () => {
    for (const width of [1280, 390]) {
        const page = await browser.newPage({ viewport: { width, height: width === 390 ? 640 : 900 } });
        try {
            await page.goto(`${server.url}?inherited=1&theme=${width === 390 ? "light" : "dark"}`);
            await page.getByText("模型管理", { exact: true }).click();
            await page.getByRole("button", { name: "高级模型设置与测试" }).click();
            await page.locator(".channel-model-row").click();
            await page.getByRole("tab", { name: "能力与参数" }).click();
            const dialog = page.locator(".model-editor-modal");
            const defaults = dialog.getByRole("region", { name: "视频默认参数" });
            await defaults.waitFor();
            expect(await dialog.locator("details[open]").count()).toBe(0);
            await expectStackedSections(dialog);
            await defaults.getByRole("button", { name: "9:16", exact: true }).click();
            expect(await defaults.getByRole("button", { name: "9:16", exact: true }).getAttribute("aria-pressed")).toBe("true");
            const audio = defaults.getByRole("switch", { name: "默认生成音频" });
            const nextAudio = await audio.getAttribute("aria-checked") !== "true";
            await audio.click();
            expect(await audio.getAttribute("aria-checked")).toBe(String(nextAudio));
            const output = process.env.VETRA_TEST_SCREENSHOT_DIR;
            if (output) {
                mkdirSync(output, { recursive: true });
                await dialog.locator(".ant-tabs-body-holder").evaluate(element => element.scrollTop = 0);
                await dialog.screenshot({ path: `${output}/model-parameters-${width}.png`, animations: "disabled" });
            }
            await dialog.getByText("输入限制", { exact: true }).click();
            await dialog.getByText("最大视频引用", { exact: true }).scrollIntoViewIfNeeded();
            expect(await dialog.locator(".ant-tabs-body-holder").evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
            await page.getByRole("button", { name: /^完\s*成$/ }).click();
            await page.getByRole("button", { name: "保存修改" }).click();
            await page.waitForFunction(() => document.querySelector('[data-testid="saved-config"]')?.textContent !== "unsaved");
            const saved = JSON.parse((await page.getByTestId("saved-config").textContent())!);
            expect(saved.modelProfiles[0].capabilityConfig.video.defaultRatio).toBe("9:16");
            expect(saved.modelProfiles[0].capabilityConfig.video.generateAudio.default).toBe(nextAudio);
        } finally { await page.close(); }
    }
}, 60000);

test("an unconfigured model displays, tests and saves its explicitly selected channel protocol", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
        await page.goto(server.url.toString() + "?inherited=1");
        await page.getByText("模型管理", { exact: true }).click();
        await page.getByRole("button", { name: "高级模型设置与测试", exact: true }).click();
        await page.locator(".channel-model-row").click();
        await page.getByText("POST /v1/video/generations", { exact: true }).first().waitFor();
        expect(await page.locator('input[type="radio"][value="video-generations-json"]').isChecked()).toBe(true);
        expect(await page.getByRole("button", { name: "生成测试", exact: true }).isEnabled()).toBe(true);
        expect(await page.getByTestId("saved-profile").textContent()).toBe("unsaved");
        await page.getByRole("button", { name: /^完\s*成$/ }).click();
        await page.getByRole("button", { name: "保存修改", exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[data-testid="saved-profile"]')?.textContent === "video-generations-json");
        expect(generationRequests).toBe(0);
    } finally { await page.close(); }
}, 60000);

for (const [width, dark] of [[1280, false], [390, true]] as const) {
    test(`external video requires a chosen protocol and saves it (${width}, dark=${dark})`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
            await page.goto(server.url.toString() + (dark ? "?theme=dark" : ""));
            await page.getByText("模型管理", { exact: true }).click();
            await page.getByRole("textbox", { name: "模型 ID", exact: true }).fill("seedance-2.5");
            await page.getByRole("combobox", { name: "模型类型", exact: true }).click();
            await page.locator('.ant-select-item-option[title="视频"]').click();
            await page.getByRole("button", { name: /^添\s*加$/ }).click();
            await page.getByRole("button", { name: "保存修改", exact: true }).click();
            await page.getByText("seedance-2.5 还需要选择请求协议，请打开高级模型设置", { exact: true }).waitFor();
            expect(await page.getByTestId("saved-profile").textContent()).toBe("unsaved");
            await page.locator(".channel-model-row").click();
            expect(await page.getByRole("button", { name: "生成测试", exact: true }).isDisabled()).toBe(true);
            expect(await page.locator('.choice-browser input[type="radio"]:checked').count()).toBe(0);
            await page.locator('input[type="radio"][value="video-generations-json"]').check();
            await page.getByText("application/json", { exact: true }).waitFor();
            await page.getByText("异步轮询", { exact: true }).waitFor();
            expect(await page.getByRole("button", { name: "生成测试", exact: true }).isEnabled()).toBe(true);
            const dialog = page.getByRole("dialog").last();
            const box = (await dialog.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
            expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
            const output = process.env.VETRA_TEST_SCREENSHOT_DIR;
            if (output) { mkdirSync(output, { recursive: true }); await page.screenshot({ path: `${output}/external-video-${width}.png`, fullPage: true, animations: "disabled" }); }
            await page.getByRole("button", { name: /^完\s*成$/ }).click();
            await page.getByRole("button", { name: "保存修改", exact: true }).click();
            await page.waitForFunction(() => document.querySelector('[data-testid="saved-profile"]')?.textContent === "video-generations-json");
            expect(errors).toEqual([]);
            expect(generationRequests).toBe(0);
        } finally { await page.close(); }
    }, 60000);
}

test("editing connection saves immediately and preserves enabled and disabled model profiles", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString() + "?configured=1");
        await page.getByRole("textbox", { name: "渠道名称", exact: true }).fill("修改后的渠道");
        await page.getByRole("textbox", { name: "API 地址", exact: true }).fill("https://updated.example.com/v1");
        const output = process.env.VETRA_TEST_SCREENSHOT_DIR;
        if (output) await page.screenshot({ path: `${output}/settings-channel-connection.png`, fullPage: true, animations: "disabled" });
        await page.getByRole("button", { name: "保存修改", exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[data-testid="saved-config"]')?.textContent !== "unsaved");
        const saved = JSON.parse((await page.getByTestId("saved-config").textContent())!);
        expect(saved).toMatchObject({ name: "修改后的渠道", baseUrl: "https://updated.example.com/v1", models: ["seedance-2.5"] });
        expect(saved.modelProfiles).toEqual([
            expect.objectContaining({ model: "seedance-2.5", protocol: "video-generations-json", videoPricing: { currency: "CNY", mode: "seconds", rates: { "720p": { output: 42, reference_video: 21 } } } }),
            expect.objectContaining({ model: "disabled-manual", protocol: "chat-completion" }),
        ]);
        expect(generationRequests).toBe(0);
    } finally { await page.close(); }
}, 30000);

test("catalog failure and a failed save keep the draft available for retry", async () => {
    const page = await browser.newPage();
    try {
        await page.route("**/api/ai/**", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: 503, msg: "模拟目录不可用" }) }));
        await page.goto(server.url.toString() + "?configured=1&failSave=1");
        await page.getByRole("textbox", { name: "渠道名称", exact: true }).fill("保留草稿");
        await page.getByText("模型管理", { exact: true }).click();
        await page.getByRole("button", { name: "获取模型列表", exact: true }).click();
        await page.getByText("获取失败不影响保存现有配置；也可以手动添加模型 ID。", { exact: true }).waitFor();
        await page.getByText("连接配置", { exact: true }).click();
        expect(await page.getByRole("textbox", { name: "渠道名称", exact: true }).inputValue()).toBe("保留草稿");
        await page.getByRole("button", { name: "保存修改", exact: true }).click();
        await page.getByText("模拟保存失败，请重试", { exact: true }).waitFor();
        expect(await page.getByTestId("saved-config").textContent()).toBe("unsaved");
        await page.getByRole("button", { name: "保存修改", exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[data-testid="saved-profile"]')?.textContent === "video-generations-json");
        expect(JSON.parse((await page.getByTestId("saved-config").textContent())!).name).toBe("保留草稿");
        expect(generationRequests).toBe(0);
    } finally { await page.close(); }
}, 30000);

for (const withChannels of [false, true]) {
    test(`assistant autosave waits for acknowledgement, reports failure and retries (channels=${withChannels})`, async () => {
        const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
        let fail = true;
        const writes: Record<string, unknown>[] = [];
        let revision = 1;
        try {
            await page.route("**/api/workspace/model-config", async (route) => {
                if (route.request().method() !== "PUT") return route.continue();
                writes.push(route.request().postDataJSON().config);
                await new Promise((resolve) => setTimeout(resolve, 200));
                await route.fulfill({ status: fail ? 503 : 200, contentType: "application/json", body: JSON.stringify(fail ? { code: 503, msg: "模拟工作区暂时不可写" } : { code: 0, data: { saved: true, revision: ++revision }, msg: "ok" }) });
            });
            await page.goto(server.url.toString() + `?preferences=1${withChannels ? "&channels=1" : ""}`);
            await page.getByRole("combobox", { name: /思考等级/ }).click();
            await page.locator('.ant-select-item-option[title="高"]').click();
            await page.getByRole("status").filter({ hasText: "正在保存" }).waitFor();
            expect(await page.locator(".ant-message-success").count()).toBe(0);
            await page.getByRole("button", { name: "重试", exact: true }).waitFor();
            expect(await page.locator(".ant-message-success").count()).toBe(0);
            fail = false;
            await page.getByRole("button", { name: "重试", exact: true }).click();
            await page.getByText("思考等级已保存，助手设置从下一轮对话生效", { exact: true }).waitFor();
            expect(writes.at(-1)?.agentThinkingLevel).toBe("high");
            await page.getByRole("combobox", { name: /Skill 加载策略/ }).click();
            await page.locator('.ant-select-item-option[title="手动"]').click();
            await page.getByText("Skill 加载策略已保存，助手设置从下一轮对话生效", { exact: true }).waitFor();
            expect(writes.at(-1)?.agentSkillLoading).toBe("manual");
            await page.getByRole("combobox", { name: /思考等级/ }).click();
            await page.locator('.ant-select-item-option[title="低"]').click();
            await page.getByRole("combobox", { name: /Skill 加载策略/ }).click();
            await page.locator('.ant-select-item-option[title="自动"]').click();
            await page.getByText("思考等级、Skill 加载策略已保存，助手设置从下一轮对话生效", { exact: true }).waitFor();
            expect(writes.at(-1)).toMatchObject({ agentThinkingLevel: "low", agentSkillLoading: "auto" });
            const output = process.env.VETRA_TEST_SCREENSHOT_DIR;
            if (output) await page.screenshot({ path: `${output}/settings-autosave-${withChannels}.png`, fullPage: true, animations: "disabled" });
        } finally { await page.close(); }
    }, 30000);
}

test("help supports keyboard focus and click; device preference failures can be retried", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    try {
        await page.addInitScript(() => {
            const original = Storage.prototype.setItem;
            Storage.prototype.setItem = function(key, value) {
                if (key.includes("creation_preferences") && !(window as unknown as { allowPreferenceWrite?: boolean }).allowPreferenceWrite) throw new Error("模拟存储不可写");
                original.call(this, key, value);
            };
        });
        await page.goto(server.url.toString() + "?preferences=1&theme=dark");
        const help = page.getByRole("button", { name: "思考等级说明", exact: true });
        await help.focus();
        await page.getByRole("tooltip").waitFor();
        await page.keyboard.press("Escape");
        await help.blur();
        await help.click();
        await page.getByRole("tooltip").waitFor();
        await page.mouse.move(0, 0);
        await page.getByRole("switch", { name: /显示灵感作品/ }).click();
        await page.getByRole("button", { name: "重试", exact: true }).waitFor();
        expect(await page.getByRole("status").filter({ hasText: "已保存到当前设备" }).count()).toBe(0);
        await page.evaluate(() => { (window as unknown as { allowPreferenceWrite: boolean }).allowPreferenceWrite = true; });
        await page.getByRole("button", { name: "重试", exact: true }).click();
        await page.getByText("创作页偏好已保存到当前设备，立即生效", { exact: true }).waitFor();
        await page.reload();
        expect(await page.getByRole("switch", { name: /显示灵感作品/ }).getAttribute("aria-checked")).toBe("false");
        expect((await page.getByRole("switch", { name: /显示灵感作品/ }).boundingBox())!.width).toBeLessThan(100);
        expect(await page.locator("body").evaluate((element) => element.scrollWidth <= window.innerWidth + 1)).toBe(true);
        const output = process.env.VETRA_TEST_SCREENSHOT_DIR;
        if (output) await page.screenshot({ path: `${output}/settings-preferences-mobile-dark.png`, fullPage: true, animations: "disabled" });
    } finally { await page.close(); }
}, 30000);
