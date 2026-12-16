import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
let uploads: string[] = [], unexpected: string[] = [], holdSkills = false, releaseSkills: (() => void) | undefined, skillsHeld: (() => void) | undefined;
// 灵感作品现在存在后端 SQLite：测试用内存行模拟 /api/inspirations，图片按资源 ID 回放上传字节。
let rows: Array<Record<string, unknown>> = [], sequence = 0;
const files = new Map<string, Uint8Array>();
const resources = new Map<string, Record<string, unknown>>(), assets = new Map<string, Record<string, any>>();
let assetWrites: string[] = [], preparations: Array<Record<string, any>> = [], failAssetWrites = false;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function resetStore() { rows = []; sequence = 0; uploads = []; unexpected = []; files.clear(); resources.clear(); assets.clear(); assetWrites = []; preparations = []; failAssetWrites = false; }
const skill = { skillId: "design", skillName: "视觉设计", description: "设计辅助", versionId: "v2", version: "2", contentHash: "a".repeat(64), status: 1, isAdded: true };
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/creation-inspirations-harness.tsx"], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "test-source", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    // Exercise the same Tailwind reset and tokens as the app without starting a development server.
    const globalPath = import.meta.dir + "/../src/styles/globals.css";
    const globalCss = await postcss([tailwindcss()]).process(readFileSync(globalPath, "utf8"), { from: globalPath });
    const baseCss = globalCss.css + ["styles/collection-page.css", "styles/workspace-product.css", "pages/create/creation-chat.css"].map(path => readFileSync(import.meta.dir + "/../src/" + path, "utf8")).join("\n");
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text(), css = baseCss + (await build.outputs.find(output => output.path.endsWith(".css"))?.text() || "");
    const ok = (data: unknown) => Response.json({ code: 0, data });
    server = Bun.serve({ port: 0, async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "content-type": "text/css" } });
        if (path === "/api/skills/available") {
            if (holdSkills) { holdSkills = false; await new Promise<void>(resolve => { releaseSkills = resolve; skillsHeld?.(); }); }
            return ok({ skills: [skill] });
        }
        if (path === "/api/resources" && req.method === "POST") {
            const form = await req.formData(), file = form.get("file") as File, id = `r${++sequence}`;
            uploads.push(file.name);
            files.set(id, new Uint8Array(await file.arrayBuffer()));
            const resource = { id, status: "ready", kind: "image", mimeType: file.type, size: file.size, width: Number(form.get("width")), height: Number(form.get("height")) };
            resources.set(id, resource);
            return ok({ resource });
        }
        const resourcePath = /^\/api\/resources\/([^/]+)$/.exec(path);
        if (resourcePath && req.method === "GET") return ok({ resource: resources.get(decodeURIComponent(resourcePath[1])) });
        const filePath = /^\/api\/resources\/([^/]+)\/file$/.exec(path);
        if (filePath && req.method === "GET") {
            const bytes = files.get(decodeURIComponent(filePath[1]));
            if (!bytes) return new Response("missing", { status: 404 });
            return new Response(bytes, { headers: { "content-type": "image/png" } });
        }
        if (path === "/api/inspirations" && req.method === "GET") return ok({ inspirations: rows });
        if (path === "/api/inspirations" && req.method === "POST") {
            const body = await req.json(), row = { ...body, id: `i${++sequence}`, updatedAt: new Date(Date.now() + sequence).toISOString() };
            rows = [row, ...rows]; return ok({ inspiration: row });
        }
        const rowPath = /^\/api\/inspirations\/([^/]+)$/.exec(path);
        if (rowPath && req.method === "PUT") {
            const id = decodeURIComponent(rowPath[1]), index = rows.findIndex(row => row.id === id);
            if (index < 0) return new Response(JSON.stringify({ code: 404, data: null, msg: "灵感作品不存在或已被删除", reason: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
            const row = { ...(await req.json()), id, updatedAt: new Date(Date.now() + sequence).toISOString() };
            rows = [row, ...rows.filter(value => value.id !== id)]; return ok({ inspiration: row });
        }
        if (rowPath && req.method === "DELETE") {
            const id = decodeURIComponent(rowPath[1]);
            if (!rows.some(row => row.id === id)) return new Response(JSON.stringify({ code: 404, data: null, msg: "灵感作品不存在或已被删除", reason: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
            rows = rows.filter(row => row.id !== id); return ok({ id });
        }
        const assetPath = /^\/api\/assets\/([^/]+)$/.exec(path);
        if (assetPath && req.method === "GET") {
            const asset = assets.get(decodeURIComponent(assetPath[1]));
            return asset ? ok({ asset }) : Response.json({ code: 404, data: null, msg: "素材不存在", reason: "not_found" }, { status: 404 });
        }
        if (assetPath && req.method === "PUT") {
            if (failAssetWrites) return Response.json({ code: 500, data: null, msg: "素材登记失败", reason: "internal_error" }, { status: 500 });
            const body = await req.json(); assets.set(body.asset.id, body.asset); assetWrites.push(body.asset.id);
            return ok({ asset: { id: body.asset.id } });
        }
        if (path === "/api/assistant/ui-session" && req.method === "POST") return ok({ token: "fixture-session", expiresAt: new Date(Date.now() + 3600000).toISOString() });
        if (path === "/api/assistant/chat" && req.method === "POST") {
            const body = await req.json(); preparations.push(body);
            const linked = body.attachments?.length && body.attachments.every((attachment: Record<string, string>) => assets.get(attachment.assetId)?.data.storageKey === `resource:${attachment.resourceId}`);
            if (!linked) return Response.json({ code: 400, reason: "invalid_media_target" }, { status: 400, headers: { "X-vetra-Turn-Admission": "rejected" } });
            return new Response(JSON.stringify({ type: "turn_end", reply: "参考图片已准备" }) + "\n", { headers: { "content-type": "application/x-ndjson", "X-vetra-Turn-Admission": "admitted" } });
        }
        if (path.startsWith("/api/")) { unexpected.push(`${req.method} ${path}`); return ok({}); }
        return new Response('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"></head><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>', { headers: { "content-type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { releaseSkills?.(); await browser?.close(); server?.stop(true); });

async function open(page: Page) {
    await page.goto(server.url.toString());
    await page.getByRole("button", { name: /^新\s*增$/ }).waitFor();
    await page.locator("button.inspiration-add:enabled").waitFor();
    return page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 600; canvas.height = 450; const ctx = canvas.getContext("2d")!; ctx.fillStyle = "#f2f0e7"; ctx.fillRect(0, 0, 600, 450); ctx.fillStyle = "#405d43"; ctx.beginPath(); ctx.arc(300, 180, 75, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#f2f0e7"; ctx.font = "64px serif"; ctx.textAlign = "center"; ctx.fillText("M", 300, 200); ctx.fillStyle = "#405d43"; ctx.font = "30px sans-serif"; ctx.fillText("MOSS STUDIO", 300, 310); return canvas.toDataURL("image/png").split(",")[1]; });
}
async function add(page: Page, png: string, mode: "text" | "image" | "video" = "image", title = "品牌多方案提案", category = "Logo 设计") {
    await page.getByRole("button", { name: /^新\s*增$/ }).click();
    expect(await page.getByRole("radio", { name: "图像创作", exact: true }).isChecked()).toBe(true);
    const modeLabel = { text: "灵感共创", image: "图像创作", video: "视频创作" }[mode];
    await page.locator(".inspiration-editor-mode label").filter({ hasText: modeLabel }).click();
    expect(await page.getByRole("radio", { name: modeLabel, exact: true }).isChecked()).toBe(true);
    const secondPng = await page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 600; canvas.height = 450; const ctx = canvas.getContext("2d")!; ctx.fillStyle = "#183b55"; ctx.fillRect(0, 0, 600, 450); ctx.fillStyle = "#f2f0e7"; ctx.font = "100px serif"; ctx.textAlign = "center"; ctx.fillText("M", 300, 230); ctx.font = "28px sans-serif"; ctx.fillText("MOSS / 02", 300, 310); return canvas.toDataURL("image/png").split(",")[1]; });
    await page.getByLabel("选择创作参考图", { exact: true }).setInputFiles([{ name: "cover.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }, { name: "reference.png", mimeType: "image/png", buffer: Buffer.from(secondPng, "base64") }]);
    await page.getByRole("button", { name: "将参考图 1 设为封面" }).waitFor();
    expect(await page.getByRole("button", { name: "将参考图 1 设为封面" }).getAttribute("aria-pressed")).toBe("true");
    await page.getByLabel("名称", { exact: true }).fill(title);
    if (category !== "Logo 设计") { await page.getByLabel("分类", { exact: true }).click(); await page.getByTitle(category, { exact: true }).click(); }
    await page.getByLabel("概览", { exact: true }).fill("在一张图片里比较多个设计方向");
    await page.getByLabel("提示词", { exact: true }).fill("参考品牌形态，按 2×2 排列四个不同的标志。");
    await page.getByLabel("关联技能（可选）", { exact: true }).click();
    await page.getByText("视觉设计", { exact: true }).click();
    await page.getByLabel("名称", { exact: true }).click();
    await page.getByRole("button", { name: /保存作品$/ }).click();
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
}

async function settleDialog(page: Page) {
    await page.getByRole("dialog").waitFor();
    await page.waitForFunction(() => {
        const dialog = document.querySelector('[role="dialog"]');
        return dialog && getComputedStyle(dialog).opacity === "1" && getComputedStyle(dialog).transform === "none";
    });
}

test("作品增改删、详情、做同款与仅用参考图，刷新后仍从工作区读取", async () => {
    resetStore();
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } }), page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const png = await open(page); await add(page, png);
    await page.reload(); await page.locator(".inspiration-card").waitFor();
    await page.evaluate(() => { const fixture = (window as any).inspirationFixture; const creation = structuredClone(fixture.state().creation); creation.image.count = 3; creation.image.options = { size: "auto" }; fixture.setCreation(creation); });
    await page.locator(".inspiration-card-open").click();
    expect(await page.locator(".inspiration-detail pre").textContent()).toContain("2×2");
    expect(await page.getByText("创作设置", { exact: true }).count()).toBe(0);
    await page.getByRole("button", { name: "做同款", exact: true }).click();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="创作草稿"]')?.value.includes("2×2"));
    expect(uploads).toEqual(["cover.png", "reference.png"]);
    expect(await page.evaluate(() => (window as any).inspirationFixture.state().creation)).toMatchObject({ mode: "image", image: { count: 3, options: { size: "auto" } } });
    expect(await page.getByTestId("skills").textContent()).toBe("视觉设计");
    const attachments = await page.evaluate(() => (window as any).inspirationFixture.state().attachments);
    expect(attachments.map((item: { assetId: string }) => item.assetId)).toEqual(["inspiration-r1", "inspiration-r2"]);
    expect(assetWrites).toEqual(["inspiration-r1", "inspiration-r2"]);
    await page.evaluate(() => (window as any).inspirationFixture.prepare());
    expect(preparations).toHaveLength(1);
    expect(preparations[0]).toMatchObject({ generationPreparation: "image", permissionMode: "read-only", attachments: [{ resourceId: "r1", assetId: "inspiration-r1" }, { resourceId: "r2", assetId: "inspiration-r2" }] });
    assets.get("inspiration-r1")!.title = "素材库中修改的名称";
    assets.get("inspiration-r1")!.tags = ["保留编辑"];
    await page.getByLabel("创作草稿", { exact: true }).fill("保留客户的新需求");
    await page.evaluate(() => { const fixture = (window as any).inspirationFixture; fixture.setCreation({ ...fixture.state().creation, mode: "video" }); });
    await page.locator(".inspiration-card-open").click();
    await page.getByRole("button", { name: "用作参考图", exact: true }).click();
    await page.waitForFunction(() => (window as any).inspirationFixture.state().attachments.length === 3);
    expect(await page.getByLabel("创作草稿", { exact: true }).inputValue()).toBe("保留客户的新需求");
    expect(await page.evaluate(() => (window as any).inspirationFixture.state().creation.mode)).toBe("video");
    // 图片已经作为资源存在于工作区，做同款/用作参考图都不再重复上传。
    expect(uploads).toEqual(["cover.png", "reference.png"]);
    expect(assetWrites).toEqual(["inspiration-r1", "inspiration-r2"]);
    expect(assets.get("inspiration-r1")).toMatchObject({ title: "素材库中修改的名称", tags: ["保留编辑"] });
    await page.locator(".inspiration-card-open").click();
    await page.getByRole("button", { name: "做同款", exact: true }).click();
    await page.getByRole("button", { name: /取\s*消/ }).click();
    expect(await page.getByLabel("创作草稿", { exact: true }).inputValue()).toBe("保留客户的新需求");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    expect(await page.getByRole("button", { name: /^管\s*理$/ }).count()).toBe(0);
    await page.locator(".inspiration-card").hover();
    await page.getByRole("button", { name: "编辑 品牌多方案提案", exact: true }).click();
    await page.getByLabel("名称", { exact: true }).fill("更新后的品牌提案");
    await page.getByRole("button", { name: "将参考图 2 设为封面" }).click();
    const secondImage = await page.locator(".inspiration-reference img").nth(1).getAttribute("src");
    await page.getByRole("button", { name: /保存作品$/ }).click();
    await page.getByRole("heading", { name: "更新后的品牌提案" }).waitFor();
    expect(await page.locator(".inspiration-card-cover img").getAttribute("src")).toBe(secondImage);
    await page.locator(".inspiration-card-open").click();
    expect(await page.getByRole("button", { name: "将当前图片设为封面" }).getAttribute("aria-pressed")).toBe("false");
    await page.getByRole("button", { name: "将当前图片设为封面" }).click();
    await page.waitForFunction(() => document.querySelector('.inspiration-detail-image button')?.getAttribute("aria-pressed") === "true");
    expect(await page.locator(".inspiration-detail-thumbnails button").count()).toBe(2);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.reload(); await page.locator(".inspiration-card").waitFor();
    expect(await page.locator(".inspiration-card-cover img").getAttribute("src")).toMatch(/^blob:/);
    await page.getByLabel("搜索灵感作品").fill("不存在的关键词");
    await page.getByRole("heading", { name: "没有找到匹配的作品" }).waitFor();
    await page.getByLabel("搜索灵感作品").fill("");
    // 作品存在后端，浏览器身份切换后仍然属于同一个工作区。
    await page.evaluate(() => (window as any).inspirationFixture.switchScope("other"));
    await page.locator('[data-scope="other"] .inspiration-card').waitFor();
    await page.evaluate(() => (window as any).inspirationFixture.switchScope("guest"));
    await page.locator('[data-scope="guest"] .inspiration-card').hover();
    await page.getByRole("button", { name: "编辑 更新后的品牌提案", exact: true }).click();
    await page.getByRole("button", { name: "删除作品", exact: true }).click();
    await page.getByRole("dialog", { name: "删除灵感作品" }).getByRole("button", { name: /^删\s*除$/ }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.getByRole("heading", { name: "把选中的效果，留给下一次创作" }).waitFor();
    expect(await page.getByLabel("创作草稿", { exact: true }).inputValue()).toBe("保留客户的新需求");
    expect(errors).toEqual([]); expect(unexpected).toEqual([]);
    await context.close();
}, 60000);

test("独立封面不补入参考图，编辑和切换封面后做同款仍只传保存的参考图", async () => {
    resetStore();
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } }), page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
        const png = await open(page); await add(page, png);
        rows[0] = { ...rows[0], references: (rows[0].references as unknown[]).slice(1) };
        await page.reload(); await page.locator(".inspiration-card").waitFor();
        await page.locator(".inspiration-card").hover();
        await page.getByRole("button", { name: "编辑 品牌多方案提案", exact: true }).click();
        await settleDialog(page);
        expect(await page.locator(".inspiration-reference").count()).toBe(1);
        expect(await page.getByRole("button", { name: "将参考图 1 设为封面" }).getAttribute("aria-pressed")).toBe("false");
        await page.getByRole("dialog").getByRole("button", { name: /取\s*消/ }).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.locator(".inspiration-card-open").click();
        await settleDialog(page);
        expect(await page.locator(".inspiration-detail-thumbnails button").count()).toBe(0);
        expect(await page.getByRole("button", { name: "将当前图片设为封面" }).getAttribute("aria-pressed")).toBe("false");
        await page.getByRole("button", { name: "做同款", exact: true }).click();
        await page.waitForFunction(() => (window as any).inspirationFixture.state().attachments.length === 1);
        const attachments = await page.evaluate(() => (window as any).inspirationFixture.state().attachments);
        expect(attachments).toMatchObject([{ resourceId: "r2", assetId: "inspiration-r2" }]);
        expect(assetWrites).toEqual(["inspiration-r2"]);
        await page.evaluate(() => (window as any).inspirationFixture.prepare());
        expect(preparations).toHaveLength(1);
        expect(preparations[0].attachments).toMatchObject([{ resourceId: "r2", assetId: "inspiration-r2" }]);
        expect(preparations[0].attachments).toHaveLength(1);
        await page.locator(".inspiration-card-open").click();
        await page.getByRole("button", { name: "将当前图片设为封面" }).click();
        await page.waitForFunction(() => document.querySelector('.inspiration-detail-image button')?.getAttribute("aria-pressed") === "true");
        expect(rows[0].cover).toMatchObject({ resourceId: "r2" });
        expect(rows[0].references).toEqual([expect.objectContaining({ resourceId: "r2" })]);
        await page.getByRole("button", { name: "编辑这件作品", exact: true }).click();
        await settleDialog(page);
        expect(await page.locator(".inspiration-reference").count()).toBe(1);
        await page.getByRole("button", { name: /保存作品$/ }).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.locator(".inspiration-card").hover();
        await page.getByRole("button", { name: "做同款 品牌多方案提案", exact: true }).click();
        await page.getByRole("button", { name: "替换草稿", exact: true }).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await page.evaluate(() => (window as any).inspirationFixture.state().attachments)).toMatchObject([{ resourceId: "r2", assetId: "inspiration-r2" }]);
        expect(await page.evaluate(() => (window as any).inspirationFixture.state().attachments.length)).toBe(1);
        expect(uploads).toEqual(["cover.png", "reference.png"]);
        expect(assetWrites).toEqual(["inspiration-r2"]);
        expect(errors).toEqual([]); expect(unexpected).toEqual([]);
    } finally { await context.close(); }
}, 60000);

test("模式筛选先于分类，做同款进入三种目标模式，缺少模型仍可填入草稿", async () => {
    resetStore();
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } }), page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const png = await open(page);
    await add(page, png);
    await add(page, png, "video", "镜头动态方案", "其他");
    await add(page, png, "text", "文案构思方案", "其他");
    expect(await page.locator(".inspiration-card").count()).toBe(3);
    const filter = async (label: string) => { await page.getByLabel("筛选创作模式", { exact: true }).click(); await page.locator(".ant-select-dropdown:visible").getByText(label, { exact: true }).click(); };
    await page.getByRole("group", { name: "作品分类" }).getByRole("button", { name: "Logo 设计", exact: true }).click();
    expect(await page.locator(".inspiration-card").count()).toBe(1);
    await filter("视频创作");
    expect(await page.getByRole("group", { name: "作品分类" }).getByRole("button", { name: "全部", exact: true }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByRole("group", { name: "作品分类" }).getByRole("button", { name: "Logo 设计", exact: true }).count()).toBe(0);
    expect(await page.locator(".inspiration-card-caption").allTextContents()).toEqual(["镜头动态方案"]);
    expect(await page.evaluate(() => (window as any).inspirationFixture.state().creation.mode)).toBe("text");
    await page.getByLabel("搜索灵感作品").fill("不存在的关键词");
    await page.getByRole("heading", { name: "没有找到匹配的作品" }).waitFor();
    await page.getByLabel("搜索灵感作品").fill("");
    await page.getByRole("button", { name: /^新\s*增$/ }).click();
    expect(await page.getByRole("radio", { name: "视频创作", exact: true }).isChecked()).toBe(true);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.reload(); await page.locator(".inspiration-card").first().waitFor();
    const reuse = async (title: string, mode: string) => {
        const hasDraft = await page.evaluate(() => { const state = (window as any).inspirationFixture.state(); return Boolean(state.text || state.attachments.length || state.skills.length); });
        await page.getByRole("button", { name: `查看灵感作品：${title}`, exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "做同款", exact: true }).click();
        if (hasDraft) await page.getByRole("button", { name: /替换草稿$/ }).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.waitForFunction(expected => (window as any).inspirationFixture.state().creation.mode === expected, mode);
    };
    await reuse("镜头动态方案", "video");
    expect(await page.evaluate(() => (window as any).inspirationFixture.state().creation.video.model)).toBe("fixture::dreamina-seedance-2-5-260628");
    await page.reload(); await page.locator(".inspiration-card").first().waitFor();
    expect(await page.evaluate(() => (window as any).inspirationFixture.state().creation.mode)).toBe("video");
    await reuse("文案构思方案", "text");
    await page.evaluate(() => { const fixture = (window as any).inspirationFixture; const creation = structuredClone(fixture.state().creation); creation.mode = "text"; creation.image = { model: "gone::model", count: 4, options: { size: "auto" } }; fixture.setCreation(creation); fixture.setConfigured(false); });
    await reuse("品牌多方案提案", "image");
    await page.getByText("已进入图像创作并填入草稿，请先选择可用模型", { exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).inspirationFixture.state().creation.image)).toMatchObject({ model: "", count: 4, options: { size: "auto" } });
    expect(await page.getByLabel("创作草稿", { exact: true }).inputValue()).toContain("2×2");
    expect(errors).toEqual([]); expect(unexpected).toEqual([]);
    await context.close();
}, 60000);

test("准备参考图期间修改草稿时保留新输入，桌面与手机明暗布局无横向溢出", async () => {
    resetStore();
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } }), page = await context.newPage();
    page.setDefaultTimeout(8000);
    const png = await open(page); await add(page, png);
    mkdirSync(import.meta.dir + "/../../.local/cache/inspirations", { recursive: true });
    await page.screenshot({ path: import.meta.dir + "/../../.local/cache/inspirations/gallery-light.png", fullPage: true });
    const card = await page.locator(".inspiration-card").boundingBox();
    expect(card!.width).toBeLessThan(240);
    expect(await page.locator(".inspiration-card p").count()).toBe(0);
    const imageBox = await page.locator(".inspiration-card-cover").boundingBox(), nameBox = await page.locator(".inspiration-card-caption").boundingBox();
    expect(nameBox!.y).toBeGreaterThanOrEqual(imageBox!.y + imageBox!.height);
    expect(await page.locator(".inspiration-card-cover img").evaluate(element => getComputedStyle(element).objectFit)).toBe("contain");
    expect(await page.locator(".inspiration-card [title]").count()).toBe(0);
    await page.locator(".inspiration-card").hover();
    expect(await page.locator(".inspiration-card-actions button").first().evaluate(element => getComputedStyle(element).pointerEvents)).toBe("auto");
    const overlayBox = await page.locator(".inspiration-card-actions").boundingBox(), centerButton = await page.locator(".inspiration-card-actions button").nth(1).boundingBox();
    expect(Math.abs(overlayBox!.y + overlayBox!.height / 2 - centerButton!.y - centerButton!.height / 2)).toBeLessThan(1);
    expect(Math.abs(overlayBox!.x + overlayBox!.width / 2 - centerButton!.x - centerButton!.width / 2)).toBeLessThan(1);
    await page.getByRole("button", { name: "编辑 品牌多方案提案", exact: true }).hover();
    await page.getByRole("tooltip", { name: "编辑", exact: true }).waitFor();
    await page.getByRole("button", { name: "编辑 品牌多方案提案", exact: true }).click();
    await settleDialog(page);
    await page.screenshot({ path: import.meta.dir + "/../../.local/cache/inspirations/editor-light.png" });
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.locator(".inspiration-card-open").click();
    await settleDialog(page);
    await page.screenshot({ path: import.meta.dir + "/../../.local/cache/inspirations/detail-light.png" });
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    // 在技能读取处暂停，验证随后登记素材前仍检查草稿是否变化。
    // 换到一个技能缓存为空的浏览器身份，让这次读取真的停在后端请求上。
    holdSkills = true;
    const started = new Promise<void>(resolve => { skillsHeld = resolve; });
    await page.evaluate(() => (window as any).inspirationFixture.switchScope("other"));
    await started;
    await page.locator(".inspiration-card-open").click();
    await settleDialog(page);
    await page.getByRole("button", { name: "做同款", exact: true }).click();
    await page.getByLabel("创作草稿", { exact: true }).fill("准备期间的新需求", { force: true });
    releaseSkills!(); releaseSkills = undefined;
    await page.getByRole("alert").filter({ hasText: "草稿、模型设置或对话已变化" }).first().waitFor();
    expect(await page.getByLabel("创作草稿", { exact: true }).inputValue()).toBe("准备期间的新需求");
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.evaluate(() => (window as any).inspirationFixture.dark());
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: import.meta.dir + "/../../.local/cache/inspirations/gallery-dark-mobile.png", fullPage: true });
    await page.locator(".inspiration-card-open").click();
    await settleDialog(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: import.meta.dir + "/../../.local/cache/inspirations/detail-dark-mobile.png" });
    await page.getByRole("button", { name: "编辑这件作品", exact: true }).click();
    await settleDialog(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: import.meta.dir + "/../../.local/cache/inspirations/editor-dark-mobile.png" });
    expect(unexpected).toEqual([]);
    await context.close();
}, 60000);

test("素材登记失败时保留原草稿，重试后可携带真实引用进入生图准备", async () => {
    resetStore();
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } }), page = await context.newPage();
    page.setDefaultTimeout(8000);
    const png = await open(page); await add(page, png);
    await page.getByLabel("创作草稿", { exact: true }).fill("客户原有需求");
    failAssetWrites = true;
    await page.locator(".inspiration-card-open").click();
    await page.getByRole("button", { name: "用作参考图", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "素材登记失败" }).first().waitFor();
    expect(await page.getByLabel("创作草稿", { exact: true }).inputValue()).toBe("客户原有需求");
    expect(await page.evaluate(() => (window as any).inspirationFixture.state().attachments)).toEqual([]);
    expect(assetWrites).toEqual([]); expect(preparations).toEqual([]);
    failAssetWrites = false;
    await page.getByRole("button", { name: "用作参考图", exact: true }).click();
    await page.waitForFunction(() => (window as any).inspirationFixture.state().attachments.length === 1);
    await page.evaluate(() => (window as any).inspirationFixture.prepare());
    expect(preparations[0].attachments[0]).toMatchObject({ assetId: "inspiration-r1", resourceId: "r1" });
    expect(uploads).toEqual(["cover.png", "reference.png"]); expect(unexpected).toEqual([]);
    await context.close();
}, 60000);
