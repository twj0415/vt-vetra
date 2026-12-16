import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import type { Skill } from "../src/services/api/skills";
import { fallbackSkillCategories } from "../src/pages/skills/skill-catalog";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const screenshotDir = import.meta.dir + "/../../.local/cache/skills-page";

function skill(id: string, overrides: Partial<Skill> = {}): Skill {
    return { skillId: id, skillName: "短剧分镜", description: "将剧本整理为可执行的镜头表，保留人物站位、动作与场景连续性。", instruction: "# 分镜方法\n先梳理场景，再确定镜头。", versionId: "v1", version: "1.0", contentHash: "a".repeat(64), fileCount: 1, totalBytes: 120, sourceType: "markdown", status: 1, createdAt: "2026-10-20T00:00:00Z", updatedAt: "2026-10-20T00:00:00Z", tag: "drama", isOwner: true, ...overrides };
}

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/skills-page-harness.tsx"], target: "browser", define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"', __APP_VERSION__: '"test"', __VETRA_HEAVY_MEDIA_ENABLED__: "false" }, plugins: [{ name: "skills-fixture", setup(builder) {
        builder.onResolve({ filter: /^@\// }, args => args.path === "@/lib/canvas/skill-drafting" ? { path: args.path, namespace: "stub" } : { path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) });
        builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: 'export async function generateSkillDraft(){throw Error("模型调用不属于界面回归")}', loader: "ts" }));
    } }] });
    if (!build.success) throw Error(build.logs.join("\n"));
    const script = await build.outputs.find(file => file.path.endsWith(".js"))!.text();
    const css = await productCss() + (await build.outputs.find(file => file.path.endsWith(".css"))?.text() || "");
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/app.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (path === "/style.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        return new Response('<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
    mkdirSync(screenshotDir, { recursive: true });
}, 60000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

for (const width of [390, 1440]) for (const dark of [false, true]) test(`技能页 ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    const errors: string[] = [];
    const writes: { method: string; path: string; body: string }[] = [];
    page.on("pageerror", error => errors.push(error.message));
    let failList = false;
    let skills = [skill("storyboard"), skill("copy", { skillName: "创意文案", tag: "creative" }), skill("public", { skillName: "镜头语言", sourceType: "builtin", isOwner: false, tag: "drama" })];
    // 常用技能由后端保存，刷新页面后仍要读到同一份。
    const favoriteIds = new Set<string>();
    await page.route("**/api/skills**", async route => {
        const request = route.request();
        const url = new URL(request.url());
        const method = request.method();
        const path = url.pathname;
        const ok = (data: unknown) => route.fulfill({ json: { code: 0, data, msg: "ok" } });
        if (method !== "GET") writes.push({ method, path, body: request.postData() || "" });
        if (path === "/api/skills/favorites" && method === "GET") return ok({ skillIds: [...favoriteIds] });
        if (path === "/api/skills/favorites/import" && method === "POST") {
            for (const id of request.postDataJSON().skillIds as string[]) favoriteIds.add(id);
            return ok({ skillIds: [...favoriteIds] });
        }
        if (path.endsWith("/favorite") && method === "PUT") {
            const favoriteId = decodeURIComponent(path.split("/")[3]);
            const enabled = Boolean(request.postDataJSON().enabled);
            if (enabled) favoriteIds.add(favoriteId); else favoriteIds.delete(favoriteId);
            return ok({ enabled });
        }
        if (path === "/api/skills" && method === "GET") {
            if (failList) return route.fulfill({ status: 500, json: { code: 500, msg: "技能列表暂不可用" } });
            const query = url.searchParams.get("search") || "";
            const tag = url.searchParams.get("tag");
            const rows = skills.filter(item => (!tag || item.tag === tag) && item.skillName.includes(query));
            return ok({ skills: rows, totalCount: rows.length, categories: fallbackSkillCategories });
        }
        if (path === "/api/skills" && method === "POST") {
            const input = request.postDataJSON();
            const created = skill("created", input); skills = [...skills, created];
            return ok({ skill: created });
        }
        if (path === "/api/skills/install") {
            const installed = skill("installed", { skillName: "安装的技能" }); skills = [...skills, installed];
            return ok({ skill: installed });
        }
        if (path === "/api/skills/install/github") {
            const installed = skill("github", { skillName: "GitHub 分镜", sourceType: "github", sourceUrl: request.postDataJSON().url, sourceRef: "main", sourceCommit: "abc12345" }); skills = [...skills, installed];
            return ok({ skill: installed });
        }
        const id = path.split("/")[3];
        const item = skills.find(value => value.skillId === id)!;
        if (path.endsWith("/sync")) { Object.assign(item, { versionId: "v2", version: "2", sourceCommit: "def67890" }); return ok({ skill: item }); }
        if (path.endsWith("/files")) return ok({ files: [{ path: "SKILL.md", kind: "markdown", size: 120 }] });
        if (path.endsWith("/file")) return ok({ file: { file: { path: "SKILL.md", kind: "markdown", size: 120 }, content: item.instruction, binary: false } });
        if (method === "PUT") { Object.assign(item, request.postDataJSON()); return ok({ skill: item }); }
        if (method === "DELETE") { skills = skills.filter(value => value.skillId !== id); return ok({ deleted: true }); }
        return ok({ skill: item });
    });
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        await page.getByRole("heading", { name: "短剧分镜", exact: true }).waitFor();
        expect(await page.locator(".vetra-skill-card").count()).toBe(3);
        const scopes = page.getByRole("group", { name: "技能范围" });
        expect(await scopes.getByRole("button").allTextContents()).toEqual(["全部", "常用"]);
        await scopes.getByRole("button", { name: "常用", exact: true }).click();
        await page.getByText("还没有常用技能", { exact: true }).waitFor();
        expect(await page.locator(".vetra-skill-card").count()).toBe(0);
        await scopes.getByRole("button", { name: "全部", exact: true }).click();
        await page.getByRole("button", { name: "加入常用：镜头语言", exact: true }).click();
        expect(await page.getByRole("button", { name: "移出常用：镜头语言", exact: true }).getAttribute("aria-pressed")).toBe("true");
        await page.getByRole("button", { name: "加入常用：创意文案", exact: true }).click();
        await scopes.getByRole("button", { name: "常用", exact: true }).click();
        expect(await page.locator(".vetra-skill-card").count()).toBe(2);
        await page.reload();
        await page.getByRole("button", { name: "移出常用：镜头语言", exact: true }).waitFor();
        expect(await page.locator(".vetra-skill-title h3").allTextContents()).toEqual(["创意文案", "镜头语言", "短剧分镜"]);
        await page.getByRole("heading", { name: "镜头语言", exact: true }).click();
        const favoriteDetail = page.getByRole("dialog");
        await favoriteDetail.getByRole("button", { name: "移出常用：镜头语言", exact: true }).click();
        await page.keyboard.press("Escape");
        await favoriteDetail.waitFor({ state: "hidden" });
        expect(await page.locator(".vetra-skill-title h3").allTextContents()).toEqual(["创意文案", "短剧分镜", "镜头语言"]);
        await scopes.getByRole("button", { name: "常用", exact: true }).click();
        expect(await page.locator(".vetra-skill-title h3").allTextContents()).toEqual(["创意文案"]);
        await scopes.getByRole("button", { name: "全部", exact: true }).click();
        expect(await page.getByRole("tab").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const cardColor = await page.locator(".vetra-skill-card").first().evaluate(element => ({ color: getComputedStyle(element).backgroundColor, expected: getComputedStyle(element).getPropertyValue("--user-surface").trim(), radius: getComputedStyle(element).borderRadius }));
        expect(cardColor.color).toBe(dark ? "rgb(26, 26, 26)" : "rgb(255, 255, 255)");
        expect(cardColor.radius).toBe("16px");
        await page.screenshot({ path: `${screenshotDir}/skills-${width}-${dark ? "dark" : "light"}.png`, fullPage: true });
        await page.getByRole("group", { name: "技能分类" }).getByRole("button", { name: "创意设计" }).click();
        await page.getByRole("heading", { name: "创意文案", exact: true }).waitFor();
        await page.getByRole("heading", { name: "短剧分镜", exact: true }).waitFor({ state: "hidden" });
        await page.getByRole("group", { name: "技能分类" }).getByRole("button", { name: "全部" }).click();
        await page.getByRole("heading", { name: "短剧分镜", exact: true }).waitFor();
        // 技能库用集合页的常驻搜索框，不需要先点开。
        await page.getByRole("textbox", { name: "搜索技能" }).fill("不存在的技能");
        await page.getByText("没有找到匹配技能", { exact: true }).waitFor();
        await page.getByRole("button", { name: "清除筛选" }).click();
        await page.getByRole("heading", { name: "短剧分镜", exact: true }).waitFor();
        await page.getByRole("button", { name: "导入技能", exact: true }).click();
        const install = page.getByRole("dialog", { name: "导入技能" });
        await install.waitFor();
        expect(await install.getByText("GitHub", { exact: true }).count()).toBe(1);
        expect(await install.getByText("公开状态", { exact: true }).count()).toBe(0);
        await install.getByText("ZIP 技能包", { exact: true }).click();
        const dropZone = install.locator(".ant-upload-drag");
        const dragHover = install.locator(".ant-upload-drag-hover");
        await dropZone.scrollIntoViewIfNeeded();
        const dragAtBottom = (type: "dragover" | "drop") => dropZone.evaluate((element, eventType) => {
            const rect = element.getBoundingClientRect();
            const clientX = rect.left + rect.width / 2;
            const clientY = rect.bottom - 3;
            const target = document.elementFromPoint(clientX, clientY);
            if (!target || !element.contains(target)) throw new Error("拖放位置不在上传区内");
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File(["ZIP fixture"], "skill-package.zip", { type: "application/x-zip-compressed" }));
            return !target.dispatchEvent(new DragEvent(eventType, { bubbles: true, cancelable: true, clientX, clientY, dataTransfer }));
        }, type);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        expect(await dragAtBottom("dragover")).toBe(true);
        await dragHover.waitFor();
        expect(await dragHover.evaluate(element => getComputedStyle(element).animationName)).toBe("skill-install-drag-pulse");
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await dragHover.evaluate(element => getComputedStyle(element).animationName)).toBe("none");
        expect(await dragHover.evaluate(element => getComputedStyle(element).borderTopStyle)).toBe("solid");
        await dropZone.dispatchEvent("dragleave");
        await dragHover.waitFor({ state: "hidden" });
        expect(await dragAtBottom("drop")).toBe(true);
        await install.getByText("skill-package.zip", { exact: true }).waitFor();
        await install.getByRole("button", { name: /取\s*消/ }).click();
        await install.waitFor({ state: "hidden" });
        if (width === 1440 && dark) {
            await page.getByRole("button", { name: "新建技能", exact: true }).click();
            const editor = page.getByRole("dialog", { name: "新建技能" });
            await editor.getByLabel("技能名称", { exact: true }).fill("新建测试技能");
            await editor.getByLabel("技能简介", { exact: true }).fill("界面回归测试");
            await editor.getByLabel("技能指令", { exact: true }).fill("# 测试技能\n按要求整理分镜。");
            await editor.getByRole("button", { name: "保存技能" }).click();
            await editor.waitFor({ state: "hidden" });
            expect(Object.keys(JSON.parse(writes.find(write => write.path === "/api/skills" && write.method === "POST")!.body)).sort()).toEqual(["description", "instruction", "skillName", "tag"]);
            await page.getByRole("dialog").waitFor();
            await page.getByText("按要求整理分镜。", { exact: true }).waitFor();
            expect(await page.getByRole("dialog").getByRole("button", { name: "加入常用：新建测试技能", exact: true }).getAttribute("aria-pressed")).toBe("false");
            await page.keyboard.press("Escape");
            await page.getByRole("dialog").waitFor({ state: "hidden" });
            await page.getByRole("heading", { name: "新建测试技能", exact: true }).waitFor();
            await page.getByRole("button", { name: "编辑技能：新建测试技能", exact: true }).click();
            // 精确匹配：保存后打开的详情弹窗标题是“已编辑技能”，模糊匹配会把它也算进来。
            const edit = page.getByRole("dialog", { name: "编辑技能", exact: true });
            await edit.getByLabel("技能名称", { exact: true }).fill("已编辑技能");
            await edit.getByRole("button", { name: "保存技能" }).click();
            // 保存后抽屉标题先切回“新建技能”再退场，按抽屉本身等它关闭。
            await page.locator(".library-drawer").waitFor({ state: "hidden" });
            await page.getByRole("dialog").waitFor();
            await page.keyboard.press("Escape");
            await page.getByRole("dialog").waitFor({ state: "hidden" });
            await page.getByRole("button", { name: "技能操作：已编辑技能", exact: true }).click();
            await page.getByRole("menuitem", { name: "删除技能" }).click();
            await page.getByRole("dialog").getByRole("button", { name: "删除技能", exact: true }).click();
            await page.getByRole("heading", { name: "已编辑技能", exact: true }).waitFor({ state: "hidden" });
            await page.getByRole("button", { name: "导入技能", exact: true }).click();
            await install.waitFor();
            await install.locator('input[type="file"]').setInputFiles({ name: "SKILL.md", mimeType: "text/markdown", buffer: Buffer.from("---\nname: 测试技能\ndescription: 安装回归\n---\n# 测试") });
            await install.getByRole("button", { name: "导入技能", exact: true }).click();
            await install.waitFor({ state: "hidden" });
            await page.getByRole("dialog").waitFor();
            await page.keyboard.press("Escape");
            await page.getByRole("dialog").waitFor({ state: "hidden" });
            await page.getByRole("heading", { name: "安装的技能", exact: true }).waitFor();
            expect(await page.getByRole("button", { name: "加入常用：安装的技能", exact: true }).getAttribute("aria-pressed")).toBe("false");
            expect(writes.some(write => write.path === "/api/skills/install" && write.method === "POST")).toBe(true);
            await page.getByRole("button", { name: "导入技能", exact: true }).click();
            await install.getByText("GitHub", { exact: true }).click();
            await install.getByLabel("GitHub 地址", { exact: true }).fill("https://example.com/owner/skills");
            await install.getByRole("button", { name: "导入技能", exact: true }).click();
            await install.getByText("请输入 https://github.com 下的公开仓库地址", { exact: true }).waitFor();
            expect(writes.some(write => write.path === "/api/skills/install/github")).toBe(false);
            await install.getByLabel("GitHub 地址", { exact: true }).fill("https://github.com/owner/skills");
            await install.getByLabel(/^技能目录/).fill("skills/storyboard");
            await install.getByRole("button", { name: "导入技能", exact: true }).click();
            await install.waitFor({ state: "hidden" });
            const detail = page.getByRole("dialog");
            await detail.getByRole("button", { name: "手动更新", exact: true }).click();
            await detail.getByText("v2", { exact: true }).waitFor();
            expect(JSON.parse(writes.find(write => write.path === "/api/skills/install/github")!.body)).toEqual({ url: "https://github.com/owner/skills", subdir: "skills/storyboard", tag: "creative" });
            expect(writes.filter(write => write.path === "/api/skills/github/sync").length).toBe(1);
            await page.keyboard.press("Escape");
            await detail.waitFor({ state: "hidden" });
            failList = true;
            await page.reload();
            await page.getByText("技能列表暂不可用", { exact: true }).waitFor();
            failList = false;
            await page.getByRole("button", { name: "重新加载" }).click();
            await page.getByRole("heading", { name: "创意文案", exact: true }).waitFor();
        }
        expect(errors).toEqual([]);
    } catch (error) {
        await page.screenshot({ path: screenshotDir + "/failure-" + width + "-" + dark + ".png", fullPage: true });
        throw error;
    } finally { await page.close(); }
}, 30000);
