import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { chromium, type Browser, type Page } from "playwright";
import type { AssistantInputDraft } from "../src/services/assistant-attachments";
import { productCss } from "./fixtures/product-css";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
const nativeOrigin = "http://tauri.localhost";
const nativeLaunchToken = "c".repeat(64);
let scratch: string;
const resources = new Map<string, { bytes: Buffer; kind: string; mimeType: string }>();
const chats: Record<string, any>[] = [], supplements: Record<string, any>[] = [];
const externalConnections: Record<string, any>[] = [];
const undoRequests: Record<string, any>[] = [];
let rejectNextUndo = false;
let running = false, cancelled = false, nextId = 0, failNextAsset = false;
let activePermissionMode: string | undefined;
let holdNextAsset = false, releaseAsset: (() => void) | null = null;
let finishAnswer: (() => void) | undefined;
let assetHeld: (() => void) | null = null;
const uploadKeys: string[] = [];
const uploadMetadata: { name: string; width: string | null; height: string | null; durationMs: string | null }[] = [];
const registeredAssets: Record<string, any>[] = [];
let assetScope = "guest";
const turns: Record<string, any>[] = [];
let png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=", "base64");
let wav: Buffer, longWav: Buffer, video: Buffer, jpeg: Buffer;
const mediaRequests: { path: string; token: string | null }[] = [];
const selectedSkill = { skillId: "story", versionId: "story-v1", contentHash: "a".repeat(64), skillName: "分镜", version: "1.0", status: 1, isAdded: true };
let installedSkills = [selectedSkill];

async function openAttachmentDetails(page: Page, name: string) {
    const row = page.getByRole("group", { name: "参考附件" });
    await row.getByRole("button", { name: `预览 ${name}`, exact: true }).click();
    await page.getByRole("combobox", { name: `${name} 的用途` }).waitFor();
}

async function waitForDraft(page: Page, matches: (draft: AssistantInputDraft) => boolean) {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
        const draft: AssistantInputDraft | null = await page.evaluate(() => (window as any).assistantInputFixture.draft());
        if (draft && matches(draft)) return draft;
        await Bun.sleep(25);
    }
    throw new Error("等待附件草稿保存超时");
}

async function openNativeSidebar() {
    const fixtureOrigin = `http://127.0.0.1:${server.port}`;
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()); });
    await page.addInitScript(bootstrap => Object.assign(window, { assistantFixtureBootstrap: bootstrap }), {
        epoch: 1,
        workspaceId: "assistant-fixture",
        baseURL: fixtureOrigin + "/api",
        launchToken: nativeLaunchToken,
        uiBootstrapToken: "d".repeat(64),
    });
    await page.route(nativeOrigin + "/**", async route => {
        const { pathname, search } = new URL(route.request().url());
        const response = await route.fetch({ url: fixtureOrigin + pathname + search });
        await route.fulfill({ response });
    });
    await page.route(fixtureOrigin + "/api/**", async route => {
        const response = await route.fetch({ headers: { ...await route.request().allHeaders(), origin: nativeOrigin } });
        await route.fulfill({ response });
    });
    await page.goto(nativeOrigin + "/");
    await page.getByRole("textbox", { name: "给助手的消息" }).waitFor({ timeout: 5000 }).catch(error => {
        throw new Error(`${error.message}\n${pageErrors.join("\n")}`);
    });
    return page;
}

beforeAll(async () => {
    scratch = mkdtempSync(tmpdir() + "/assistant-input-");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=0.25", scratch + "/beat.wav"]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=12", scratch + "/long-beat.wav"]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=64x48:r=24:d=0.25", "-c:v", "libx264", "-pix_fmt", "yuv420p", scratch + "/motion.mp4"]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x48", "-frames:v", "1", "-threads", "1", scratch + "/portrait.png"]);
    png = readFileSync(scratch + "/portrait.png");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x48", "-frames:v", "1", "-threads", "1", scratch + "/portrait.jpg"]);
    jpeg = readFileSync(scratch + "/portrait.jpg");
    wav = readFileSync(scratch + "/beat.wav"); video = readFileSync(scratch + "/motion.mp4");
    longWav = readFileSync(scratch + "/long-beat.wav");
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/assistant-input-harness.tsx"], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
        "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "test-source", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text(), css = await build.outputs.find(output => output.path.endsWith(".css"))?.text() || "";
    const ok = (data: unknown) => Response.json({ code: 0, data });
    async function fixtureResponse(req: Request) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/harness.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
        if (pathname === "/harness.css") return new Response(css, { headers: { "content-type": "text/css" } });
        if (pathname === "/api/agent-clients" && req.method === "POST") {
            externalConnections.push(await req.json());
            return ok({ client: { id: "external-fixture", kind: "codex", label: "Codex", mode: "read-write" }, setup: { kind: "codex", title: "Codex", command: "vetra connect fixture-only" } });
        }
        if (pathname === "/api/resources" && req.method === "POST") {
            uploadKeys.push(req.headers.get("X-Idempotency-Key") || "");
            const form = await req.formData(), file = form.get("file") as File, kind = String(form.get("kind"));
            uploadMetadata.push({ name: file.name, width: form.get("width") as string | null, height: form.get("height") as string | null, durationMs: form.get("durationMs") as string | null });
            const id = "r" + (++nextId); resources.set(id, { bytes: Buffer.from(await file.arrayBuffer()), kind, mimeType: file.type });
            // The real local resource service can omit dimensions/duration in a ready receipt.
            return ok({ resource: { id, status: "ready", kind, mimeType: file.type, size: file.size } });
        }
        if (pathname.startsWith("/api/resources/") && pathname.endsWith("/file")) {
            mediaRequests.push({ path: new URL(req.url).pathname + new URL(req.url).search, token: req.headers.get("X-Desktop-Token") });
            const expectedToken = req.headers.get("Origin") === nativeOrigin ? nativeLaunchToken : "synthetic-desktop-preview";
            if (req.headers.get("X-Desktop-Token") !== expectedToken) return Response.json({ code: 403 }, { status: 403 });
            const file = resources.get(pathname.split("/")[3]) || { bytes: png, mimeType: "image/png" };
            return new Response(file.bytes, { headers: { "content-type": file.mimeType } });
        }
        if (/^\/api\/resources\/[^/]+$/.test(pathname)) {
            const id = pathname.split("/")[3], file = resources.get(id);
            return ok({ resource: { id, status: "ready", provider: "local", kind: file?.kind || "image", mimeType: file?.mimeType || "image/png", playbackStatus: file?.kind === "video" ? "ready" : "none" } });
        }
        if (pathname.startsWith("/api/assets/") && req.method === "PUT") {
            if (failNextAsset) { failNextAsset = false; return Response.json({ code: 500, message: "素材登记失败" }, { status: 500 }); }
            const body = await req.json();
            if (holdNextAsset) { holdNextAsset = false; await new Promise<void>(resolve => { releaseAsset = resolve; assetHeld?.(); }); }
            registeredAssets.push(body.asset);
            return ok({ asset: { id: body.asset.id } });
        }
        if (pathname === "/test/asset-scope") { assetScope = (await req.json()).scope; return ok({}); }
        if (pathname === "/api/assets" && req.method === "GET") {
            const assets = assetScope === "guest" ? registeredAssets : [];
            return ok({ assets, page: 1, pageSize: 100, total: assets.length, hasMore: false });
        }
        if (pathname.endsWith("/skills/available")) return ok({ skills: installedSkills });
        if (pathname.endsWith("/assistant/ui-session")) return ok({ token: "synthetic-only", expiresAt: new Date(Date.now() + 1800000).toISOString() });
        if (pathname.endsWith("/assistant/status")) return ok({ available: true });
        if (pathname.endsWith("/assistant/sessions")) return ok({ currentSessionId: "s1", sessions: [] });
        if (pathname.endsWith("/assistant/history")) return ok({ sessionId: "s1", turns, active: running && !cancelled ? { turnId: "busy", userText: "继续创作", permissionMode: activePermissionMode, selectedNodeIds: [], attachments: [], skills: [], supplements: [], status: "running", createdAt: "2026-10-08" } : null });
        if (pathname.endsWith("/assistant/steer")) { supplements.push(await req.json()); return ok({ accepted: true }); }
        if (pathname.endsWith("/assistant/cancel")) { cancelled = true; running = false; return ok({ accepted: true }); }
        if (pathname.includes("/assistant/turns/") && pathname.endsWith("/undo")) {
            undoRequests.push(await req.json());
            if (rejectNextUndo) { rejectNextUndo = false; return Response.json({ code: 409, reason: "canvas_changed_since_turn" }, { status: 409 }); }
            return ok({ revision: 3 });
        }
        if (pathname.endsWith("/assistant/chat")) {
            const body = await req.json(); chats.push(body);
            const mainChange = { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["main-new"], updatedNodeIds: [], deletedNodeIds: ["gone"], createdEdgeIds: [], deletedEdgeIds: ["old-edge"] };
            const change = body.message === "改两个画布" ? { ...mainChange, canvasChanges: [
                { ...mainChange, canvasId: "input-canvas", operationIds: ["op1"] },
                { revisionBefore: 4, revisionAfter: 5, createdNodeIds: ["other-new"], updatedNodeIds: [], createdEdgeIds: [], timelineUpdated: true, canvasId: "other-canvas", operationIds: ["op2"] },
            ] } : null;
            const turn = { turnId: "t" + chats.length, userText: body.message, permissionMode: body.permissionMode, selectedNodeIds: body.selectedNodeIds, reply: "已读取提供的参考素材。", attachments: body.attachments, skills: body.skills,
                toolCalls: [], proposals: [], change, error: null, cancelled: false, createdAt: "2026-10-08",
                ...(body.message === "整理旧对话" ? { compactionReport: { status: "compacted", mode: "model" } } : {}) };
            if (body.questionAnswer) {
                const response = { ...turn, questionAnswer: body.questionAnswer, change: mainChange, reply: "已完成排版。" };
                return new Response(new ReadableStream({ start(controller) {
                    const send = (event: object) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
                    send({ type: "questions_accepted", turnId: turn.turnId });
                    const progress = { type: "lifecycle", phase: "tool_end", success: true, canvasProgress: mainChange };
                    send(progress);
                    send(progress);
                    finishAnswer = () => {
                        turns.push(response);
                        send({ type: "turn_end", ...response });
                        controller.close();
                        finishAnswer = undefined;
                    };
                } }), { headers: { "content-type": "application/x-ndjson" } });
            }
            turns.push(turn);
            return new Response(JSON.stringify({ type: "turn_end", ...turn }) + "\n", { headers: { "content-type": "application/x-ndjson" } });
        }
        if (pathname.startsWith("/api/")) return ok({});
        return new Response(`<html><meta name="viewport" content="width=device-width">
            <style>
                :root {
                    --background: #fff; --foreground: #222; --muted: #f4f4f4; --muted-foreground: #666;
                    --border: #ddd; --card: #fff; --fs-body: 14px; --fs-caption: 12px;
                    --space-1: 4px; --space-1-half: 6px; --space-2: 8px; --space-3: 12px; --space-4: 16px;
                    --space-5: 20px; --space-6: 24px; --space-8: 32px; --space-20: 80px;
                    --modal-width-wide: 960px;
                    --radius-sm: 6px; --radius-md: 8px; --r-full: 999px;
                    --btn-solid-bg: #18181b; --btn-solid-fg: #fff; --progress-bar-fill: #4b7bec; --destructive: #c13939;
                }
                * { box-sizing: border-box; }
                body { margin: 0; }
                .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
            </style>
            <link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>
        </html>`, { headers: { "content-type": "text/html" } });
    }
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
        if (req.headers.get("Origin") !== nativeOrigin) return fixtureResponse(req);
        const response = req.method === "OPTIONS" ? new Response(null, { status: 204 }) : await fixtureResponse(req);
        response.headers.set("Access-Control-Allow-Origin", nativeOrigin);
        response.headers.set("Access-Control-Allow-Credentials", "true");
        response.headers.set("Access-Control-Allow-Private-Network", "true");
        response.headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
        response.headers.set("Access-Control-Allow-Headers", req.headers.get("Access-Control-Request-Headers") ?? "");
        return response;
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((item): item is string => Boolean(item && existsSync(item)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); server?.stop(true); if (scratch) rmSync(scratch, { recursive: true, force: true }); });
beforeEach(() => {
    for (const records of [registeredAssets, chats, supplements, externalConnections, undoRequests, uploadKeys, uploadMetadata, turns, mediaRequests]) {
        records.length = 0;
    }
    resources.clear();
    assetScope = "guest";
    nextId = 0;
    running = cancelled = rejectNextUndo = failNextAsset = holdNextAsset = false;
    activePermissionMode = undefined;
    installedSkills = [selectedSkill];
});
afterEach(async () => {
    finishAnswer?.();
    releaseAsset?.();
    releaseAsset = assetHeld = null;
    await Promise.all(browser.contexts().map(context => context.close()));
});

test("回答受理即收起问题卡，写入进度合并刷新，整轮结束后才开放撤销", async () => {
    turns.push({ turnId: "ask", userText: "整理这些镜头", reply: "", selectedNodeIds: [], toolCalls: [], proposals: [],
        questions: [{ id: "layout", question: "用哪种布局？", status: "waiting_user", options: [{ id: "row", label: "横向排列" }] }],
        createdAt: "2026-10-08", completedAt: "2026-10-08" });
    const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(4500);
    await page.goto(server.url.toString());
    await page.getByRole("radio", { name: "横向排列" }).click();
    await page.getByRole("button", { name: "发送回答" }).click();
    const answered = page.locator("details.creation-question-history-group");
    await answered.getByText("已回答追问", { exact: true }).waitFor();
    await page.waitForFunction(() => (window as any).assistantInputFixture.changedCanvases().length > 0);
    const progress = page.locator('.assistant-process[data-state="running"]');
    const head = progress.locator('.assistant-process-head[aria-expanded="false"]');
    await head.waitFor();
    expect(await progress.innerText()).not.toContain("已新建 1 个节点");
    await head.click();
    await progress.getByText("已新建 1 个节点，删除 1 个节点，删除 1 条线", { exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas"]);
    expect(await answered.locator("li").filter({ hasText: "横向排列" }).count()).toBe(1);
    expect(await answered.locator("li").isVisible()).toBe(false);
    expect(await page.getByRole("button", { name: /发送回答|撤销/ }).count()).toBe(0);
    finishAnswer!();
    await page.getByText("已完成排版。", { exact: true }).waitFor();
    expect(await page.locator(".assistant-process-head").last().getAttribute("aria-expanded")).toBe("false");
    await page.getByRole("button", { name: /撤销/ }).waitFor();
    expect(await answered.count()).toBe(1);
    expect(await answered.locator("li").isVisible()).toBe(false);
    await answered.locator("summary").press("Enter");
    await answered.locator("li").filter({ hasText: "横向排列" }).waitFor();
}, 15000);

test("重开画布时整组回答和执行过程各自折叠，展开后任务步骤位于执行记录上方", async () => {
    const page = await browser.newPage({ viewport: { width: 400, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const questions = ["视频时长怎么设置？", "光影和运镜规则用哪种来源？"].map((question, i) => ({ id: `q${i}`, question, options: [] }));
    const questionAnswers = ["按镜头需要决定", "自动匹配"].map((text, i) => ({ turnId: "ask", questionId: questions[i].id, text }));
    const ask = { turnId: "ask", userText: "请根据最新的分镜脚本，把提示词和时长写入对应的视频节点。", reply: "", selectedNodeIds: [], toolCalls: [], proposals: [], questions, createdAt: "2026-10-08" };
    const active = { turnId: "active", userText: questionAnswers.map((item, i) => `${questions[i].question}\n${item.text}`).join("\n\n"), questionAnswers,
        selectedNodeIds: [], status: "running", createdAt: new Date(Date.now() - 37000).toISOString(),
        plan: [{ id: "one", title: "核对分镜和素材", status: "completed" }, { id: "two", title: "编写视频提示词", status: "in_progress" }, { id: "three", title: "保存镜头时长", status: "pending" }],
        contentParts: ["skill_load", "skill_file", "skill_file", "skill_file", "canvas_get", "canvas_get", "canvas_nodes_update"].map((toolName, index) => ({
            type: "tool", id: `step-${index}`, toolName, toolCallId: `call-${index}`, state: index === 6 ? "running" : "completed",
        })) };
    await page.route("**/assistant/history?*", route => route.fulfill({ json: { code: 0, data: { sessionId: "s1", turns: [ask], active } } }));
    await page.goto(server.url.toString());
    await page.addStyleTag({ content: await productCss() });
    await page.evaluate(() => {
        document.body.classList.add("app-user-workspace");
        (window as any).assistantInputFixture.theme("dark");
    });
    const disclosure = page.getByText("已回答 2 个问题", { exact: true });
    await disclosure.waitFor();
    expect(await page.locator(".canvas-assistant-user").count()).toBe(1);
    expect(await page.getByRole("button", { name: "发送回答" }).count()).toBe(0);
    const answer = page.getByText("按镜头需要决定", { exact: false });
    expect(await answer.isVisible()).toBe(false);
    await disclosure.press("Enter");
    await answer.waitFor();
    await disclosure.press("Enter");
    const activeTurn = page.locator(".canvas-assistant-turn").last();
    const head = activeTurn.locator(".assistant-process-head");
    expect(await head.getAttribute("aria-expanded")).toBe("false");
    expect(await activeTurn.innerText()).not.toContain("正在读取最新结果");
    await head.press("Enter");
    const plan = page.getByRole("list", { name: "任务步骤" });
    const actions = page.getByRole("list", { name: "执行记录" });
    await actions.waitFor();
    expect(await activeTurn.innerText()).toContain("正在读取最新结果");
    expect((await plan.boundingBox())!.x).toBeCloseTo((await head.locator(".assistant-process-label").boundingBox())!.x, 0);
    expect(await page.locator(".assistant-process progress").count()).toBe(0);
    expect(await plan.getByRole("listitem").count()).toBe(3);
    expect((await plan.boundingBox())!.y).toBeLessThan((await actions.boundingBox())!.y);
}, 15000);

test("助手标题可以搜索和切换历史对话，保留输入草稿", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 660 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(5000);
    let currentSessionId = "s1";
    const sessions = ["风景参考", "角色设计"].map((title, index) => ({ title, sessionId: `s${index + 1}`, turnCount: index + 1, updatedAt: "2026-10-08" }));
    await page.route(/\/api\/assistant\/sessions(?:\/activate)?(?:\?|$)/, route => {
        if (route.request().method() === "POST") currentSessionId = route.request().postDataJSON().sessionId;
        return route.fulfill({ json: { code: 0, data: { currentSessionId, sessions, sessionId: currentSessionId } } });
    });
    await page.route("**/assistant/history?*", route => route.fulfill({ json: { code: 0, data: { sessionId: currentSessionId, turns: [] } } }));
    try {
        await page.goto(server.url.toString());
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.waitFor().catch(error => { throw new Error(`${error.message}\n${errors.join("\n")}`); });
        await editor.fill("保留草稿");
        const title = page.getByRole("button", { name: "历史对话" });
        await title.getByText("风景参考").click();
        await page.getByRole("textbox", { name: "搜索历史对话" }).fill("角色");
        const matches = page.locator(".canvas-assistant-history .thin-scrollbar button");
        expect(await matches.count()).toBe(1);
        await matches.click();
        await title.getByText("角色设计").waitFor();
        expect(await editor.innerText()).toContain("保留草稿");
    } finally { await page.close(); }
}, 15000);

test("画布助手回到底部按钮随执行状态切换，并继续跟随新回复", async () => {
    const page = await browser.newPage({ viewport: { width: 760, height: 660 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    const paragraphs = (label: string) => Array.from({ length: 24 }, (_, index) => `${label} ${index + 1}`).join("\n\n");
    const active = {
        turnId: "live", userText: "整理分镜", reply: paragraphs("初始片段"), status: "running",
        selectedNodeIds: [], attachments: [], createdAt: new Date().toISOString(),
    };
    let completed = false;
    await page.route("**/assistant/history?*", route => route.fulfill({ json: { code: 0, data: {
        sessionId: "s1", active: completed ? null : active,
        turns: completed ? [{ ...active, toolCalls: [], proposals: [], completedAt: new Date().toISOString() }] : [],
    } } }));
    await page.goto(server.url.toString());
    await page.addStyleTag({ content: await productCss() });
    await page.evaluate(() => document.body.classList.add("app-user-workspace"));

    const log = page.getByRole("region", { name: "对话记录" });
    const button = page.getByRole("button", { name: "回到底部" });
    const dots = button.locator(".assistant-transcript-jump-dots > i");
    const waitAtBottom = () => page.waitForFunction(() => {
        const log = document.querySelector(".canvas-assistant-log");
        return log && log.scrollHeight > log.clientHeight && log.scrollHeight - log.clientHeight - log.scrollTop <= 1;
    });
    await page.getByText("初始片段 24", { exact: true }).waitFor();
    await waitAtBottom();
    await button.waitFor({ state: "hidden" });

    await log.evaluate(node => { node.scrollTop = 0; });
    await dots.first().waitFor();
    expect(await dots.first().evaluate(dot => getComputedStyle(dot).animationName)).toBe("none");
    expect((await button.innerText()).trim()).toBe("");
    await button.click();
    await waitAtBottom();
    await button.waitFor({ state: "hidden" });

    await page.evaluate(() => (window as any).assistantInputFixture.theme("dark"));
    await page.getByRole("button", { name: "浮动画布助手" }).click();
    await page.locator(".canvas-assistant-sidebar.is-floating[data-canvas-theme='dark']").waitFor();
    await waitAtBottom();
    await log.evaluate(node => { node.scrollTop = 0; });
    await dots.first().waitFor();
    const buttonBox = (await button.boundingBox())!;
    const composerBox = (await page.locator(".canvas-assistant-composer").boundingBox())!;
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(composerBox.y);
    expect(Math.abs(buttonBox.x + buttonBox.width / 2 - composerBox.x - composerBox.width / 2)).toBeLessThan(2);

    active.reply += `\n\n${paragraphs("回看时到达的片段")}`;
    await page.getByText("回看时到达的片段 24", { exact: true }).waitFor();
    expect(await log.evaluate(node => node.scrollTop)).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => {
        const dot = document.querySelector(".assistant-transcript-jump-dots > i");
        return dot && getComputedStyle(dot).animationName === "assistant-transcript-dot-pulse";
    });
    await button.press("Enter");
    await waitAtBottom();
    await button.waitFor({ state: "hidden" });
    expect(await log.evaluate(node => node === document.activeElement)).toBe(true);

    active.reply += `\n\n${paragraphs("恢复跟随后到达的片段")}`;
    await page.getByText("恢复跟随后到达的片段 24", { exact: true }).waitFor();
    await waitAtBottom();
    await button.waitFor({ state: "hidden" });

    await log.evaluate(node => { node.scrollTop = 0; });
    await dots.first().waitFor();
    completed = true;
    await button.locator("svg").waitFor();
    expect(await dots.count()).toBe(0);
    expect(await log.evaluate(node => node.scrollTop)).toBe(0);
    await button.click();
    await waitAtBottom();
    await button.waitFor({ state: "hidden" });
}, 20000);

test("canvas sidebar keeps the draft when the model lacks credentials", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.route("**/api/assistant/status", route => route.fulfill({ json: { code: 0, data: { available: false, reason: "credential_missing" } } }));
    await page.goto(server.url.toString());
    await page.getByText("请先配置模型的 API Key", { exact: true }).waitFor();
    const banner = page.locator(".assistant-status-banner");
    expect(await banner.getAttribute("data-tone")).toBe("warning");
    await page.locator('input[type="file"]:enabled').setInputFiles({ name: "异常格式.docx", mimeType: "application/octet-stream", buffer: Buffer.from("docx") });
    await banner.getByText(/已跳过 1 个不支持的文件/).waitFor();
    expect(await page.locator(".assistant-status-banner").count()).toBe(1);
    await banner.getByRole("button", { name: "关闭操作提示" }).click();
    await banner.getByText("请先配置模型的 API Key", { exact: true }).waitFor();
    expect(uploadKeys).toHaveLength(0);
    const editor = page.getByRole("textbox", { name: "给助手的消息" });
    await editor.fill("你好");
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(await page.getByRole("combobox", { name: "助手模型" }).isEnabled()).toBe(true);
    await editor.press("Enter");
    expect(await editor.innerText()).toBe("你好");
    expect(chats).toHaveLength(0);
});

test("attachment overflow shows a temporary warning outside the composer", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    const addMaterial = page.getByRole("button", { name: "添加素材", exact: true });
    const fileInput = page.locator('input[type="file"]:enabled');
    const composer = page.locator(".canvas-assistant-composer");
    const limitText = "每条消息最多添加 16 个附件";
    const banner = page.locator(".assistant-status-banner");
    const warning = banner.getByText(limitText, { exact: true });
    const files = Array.from({ length: 17 }, (_, index) => ({ name: `reference-${index}.jpg`, mimeType: "image/jpeg", buffer: jpeg }));

    await fileInput.setInputFiles(files);
    await warning.waitFor();
    expect(await banner.getAttribute("data-tone")).toBe("warning");
    expect(await banner.evaluate(element => {
        const bar = element.getBoundingClientRect();
        const input = element.nextElementSibling!.getBoundingClientRect();
        return bar.bottom < input.top && bar.left === input.left && bar.right === input.right;
    })).toBe(true);
    expect(await composer.getByText(limitText, { exact: true }).count()).toBe(0);
    expect(uploadKeys).toHaveLength(0);
    await warning.waitFor({ state: "hidden", timeout: 6000 });

    await fileInput.setInputFiles(files.slice(0, 16));
    await waitForDraft(page, draft => draft.attachments.length === 16);
    const folded = composer.getByRole("button", { name: /^\+\d+$/ });
    await folded.waitFor();
    expect(await composer.locator(".canvas-ref-items").evaluate(element => element.clientHeight)).toBeLessThanOrEqual(54);
    await folded.click();
    expect(await composer.locator(".assistant-attachment-thumbnail").count()).toBe(16);
    await composer.getByRole("button", { name: "收起", exact: true }).click();
    await addMaterial.click();
    await page.getByRole("menuitem", { name: "从当前画布添加素材" }).click();
    await page.getByRole("button", { name: "画布人像", exact: true }).click();
    await warning.waitFor();
    expect(await composer.getByText(limitText, { exact: true }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "预览 画布人像", exact: true }).count()).toBe(0);
    await banner.getByRole("button", { name: "关闭操作提示" }).click();
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
    expect(chats[0].attachments).toHaveLength(16);
}, 20000);

test("canvas history keeps inline references, the process and the reply together after renaming nodes", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 690 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        const ids = ["pic0", "pic1", "pic2", "pic3"];
        for (const id of ids) resources.set(`sample-${id.slice(3)}`, { bytes: png, kind: "image", mimeType: "image/png" });
        turns.push({ turnId: "layout", userText: "把这四张图片放到画布上，按顺序排成一行。", selectedNodeIds: ids,
            referenceLabels: ["毛毛.jpeg", "天天.jpeg", "小克.jpeg", "珠珠.jpeg"].map((title, i) => ({ token: `@[node:${ids[i]}]`, kind: "image", title })),
            reply: "已把四张图片从左到右排成一行，保留了原图比例。", createdAt: "2026-10-08T00:00:00Z", completedAt: "2026-10-08T00:00:08Z",
            toolCalls: [{ tool: "canvas.nodes.create" }, { tool: "canvas.node.bind_asset" }, { tool: "canvas.node.move" }], contentParts: [],
            change: { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ids, updatedNodeIds: ids, createdEdgeIds: [] }, proposals: [] });
        await page.goto(new URL("?bulk", server.url).toString());
        await page.addStyleTag({ content: await productCss() });
        await page.evaluate(() => {
            document.body.classList.add("app-user-workspace");
            (window as any).assistantInputFixture.theme("dark");
            (window as any).assistantInputFixture.select(["group", "pic0", "pic1", "pic2", "pic3"]);
        });
        const bubble = page.locator(".canvas-assistant-user");
        await bubble.getByRole("button", { name: "定位 毛毛.jpeg" }).waitFor();
        expect(await bubble.locator(".canvas-ref-chip").count()).toBe(4);
        const process = page.locator(".assistant-process");
        const head = process.getByRole("button", { name: /已完成.*耗时 8 秒/ });
        await head.waitFor();
        const reply = page.locator(".canvas-assistant-reply");
        const typography = await reply.evaluate(node => {
            const style = getComputedStyle(node);
            return [style.fontSize, style.lineHeight];
        });
        expect(typography).toEqual(["14px", "24px"]);
        const box = (await process.boundingBox())!;
        expect((await reply.boundingBox())!.y - box.y - box.height).toBe(12);
        await head.click();
        await process.getByText("调整节点位置").waitFor();
        await process.getByText("已新建 4 个节点", { exact: true }).waitFor();
        await bubble.locator("img").nth(3).waitFor();
        await head.click();
        await process.locator(".assistant-process-body").waitFor({ state: "hidden" });
        await bubble.getByRole("button", { name: "定位 毛毛.jpeg" }).click();
        expect(await page.evaluate(() => (window as any).assistantInputFixture.locatedNodes())).toEqual([["pic0"]]);
    } finally { await page.close(); }
}, 20000);

test("输入文字后单击、改选、多选和框选立即更新引用，移除标签同步取消选中", async () => {
    const page = await browser.newPage({ viewport: { width: 1080, height: 740 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    await page.goto(new URL("?canvas", server.url).toString());
    const composer = page.locator(".canvas-assistant-composer");
    const editor = composer.getByRole("textbox", { name: "给助手的消息" });
    const first = page.locator('[data-node-id="n1"]');
    const second = page.locator('[data-node-id="n2"]');
    const removeFirst = composer.getByRole("button", { name: "移除 画布人像" });
    const removeSecond = composer.getByRole("button", { name: "移除 未保存的画布图片" });
    await editor.fill("调整布局");
    await first.click();
    await removeFirst.waitFor();
    await second.click();
    await removeSecond.waitFor();
    expect(await removeFirst.count()).toBe(0);
    await first.click({ modifiers: ["Shift"] });
    await removeFirst.waitFor();
    expect(await removeSecond.count()).toBe(1);
    await removeSecond.click();
    expect(await second.getAttribute("aria-pressed")).toBe("false");
    expect(await first.getAttribute("aria-pressed")).toBe("true");
    await first.click({ modifiers: ["Control"] });
    await composer.locator(".canvas-assistant-materials").waitFor({ state: "detached" });
    await page.mouse.move(10, 10);
    await page.mouse.down();
    await page.mouse.move(340, 170, { steps: 5 });
    await page.mouse.up();
    await removeFirst.waitFor();
    await removeSecond.waitFor();
    await removeFirst.click();
    await removeSecond.click();
    expect(await second.getAttribute("aria-pressed")).toBe("false");
    expect(await composer.locator(".canvas-assistant-materials").count()).toBe(0);
    await first.click();
    await removeFirst.waitFor();
    await editor.press("Enter");
    await page.locator(".canvas-assistant-user").getByRole("button", { name: "定位 画布人像" }).waitFor();
    await second.click();
    await removeSecond.waitFor();
    await page.locator(".canvas-assistant-user").getByRole("button", { name: "定位 画布人像" }).click();
    expect(await removeSecond.count()).toBe(1);
    expect(chats[0].message).toBe("调整布局");
    expect(chats[0].selectedNodeIds).toEqual(["n1"]);
}, 20000);

test("点击空白处只清除选区，保留正文中的 @ 引用和手动添加的附件", async () => {
    const page = await browser.newPage({ viewport: { width: 1080, height: 740 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    await page.goto(new URL("?canvas", server.url).toString());
    const composer = page.locator(".canvas-assistant-composer");
    const editor = composer.getByRole("textbox", { name: "给助手的消息" });
    await editor.fill("参考");
    await editor.press("End");
    await page.keyboard.insertText("@");
    await page.locator(".canvas-resource-mention-menu .canvas-resource-mention-item").filter({ hasText: "画布人像" }).click();
    await editor.locator(".canvas-resource-inline-mention").waitFor();
    await page.locator('input[type="file"]').setInputFiles({ name: "guide.jpg", mimeType: "image/jpeg", buffer: jpeg });
    await waitForDraft(page, draft => draft.attachments.length === 1);
    await page.locator('[data-node-id="n1"]').click();
    const remove = composer.getByRole("button", { name: "移除 画布人像" });
    await remove.waitFor();
    await page.mouse.click(20, 210);
    await remove.waitFor({ state: "detached" });
    expect(await editor.locator(".canvas-resource-inline-mention").count()).toBe(1);
    await composer.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
    expect(chats[0].selectedNodeIds).toEqual([]);
    expect(chats[0].message).toContain("@[node:n1]");
    expect(chats[0].attachments.map((item: { name: string }) => item.name)).toEqual(["guide.jpg"]);
}, 20000);

test("继续处理在画布上选中仍存在的节点，改选后发送当前选区", async () => {
    turns.push({ turnId: "paused", userText: "整理画面", selectedNodeIds: ["n1", "deleted"], reply: "", toolCalls: [], proposals: [],
        error: "timeout", errorReason: "turn_timeout", cancelled: false, createdAt: "2026-10-08" });
    const page = await browser.newPage({ viewport: { width: 1080, height: 740 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    await page.goto(new URL("?canvas", server.url).toString());
    const composer = page.locator(".canvas-assistant-composer");
    await composer.getByRole("textbox", { name: "给助手的消息" }).waitFor();
    await page.getByRole("button", { name: "继续处理" }).click();
    await composer.getByRole("button", { name: "移除 画布人像" }).waitFor();
    expect(await page.locator('[data-node-id="n1"]').getAttribute("aria-pressed")).toBe("true");
    expect(await composer.locator(".canvas-ref-chip").count()).toBe(1);
    await page.locator('[data-node-id="n2"]').click();
    await composer.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
    expect(chats[0].message).toContain("整理画面");
    expect(chats[0].selectedNodeIds).toEqual(["n2"]);
}, 20000);

test("selected images pack from the left, reflow on resize and clear with the canvas selection", async () => {
    const page = await browser.newPage({ viewport: { width: 540, height: 690 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("?bulk", server.url).toString());
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.waitFor();
        await page.addStyleTag({ content: await productCss() });
        await page.evaluate(() => {
            document.body.classList.add("app-user-workspace");
            (window as any).assistantInputFixture.theme("dark");
            (window as any).assistantInputFixture.select(Array.from({ length: 9 }, (_, index) => `pic${index}`));
        });
        const composer = page.locator(".canvas-assistant-composer");
        const row = composer.locator(".canvas-ref-items");
        await row.evaluate(el => { el.style.width = "440px"; });
        const tags = row.locator(".canvas-ref-chip:visible");
        await tags.nth(8).waitFor();
        const rects = await tags.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON()));
        expect(rects[1].left - rects[0].right).toBeCloseTo(4, 0);
        expect(rects[5].left).toBe(rects[0].left);
        await row.evaluate(el => { el.style.width = "265px"; });
        const more = row.getByRole("button", { name: /^\+\d+$/ });
        await more.waitFor();
        expect(await row.evaluate(el => el.clientHeight)).toBeLessThanOrEqual(54);
        await more.click();
        expect(await tags.count()).toBe(9);
        await editor.fill("只回复文字");
        await page.evaluate(() => (window as any).assistantInputFixture.select([]));
        await composer.locator(".canvas-assistant-materials").waitFor({ state: "detached" });
        await composer.getByRole("button", { name: "发送", exact: true }).click();
        await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
        expect(chats[0].selectedNodeIds).toEqual([]);
    } finally { await page.close(); }
}, 20000);

test("large selections follow the canvas while editing and only the sent message keeps a snapshot", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 660 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("?bulk", server.url).toString());
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.waitFor();
        const ids = Array.from({ length: 101 }, (_, index) => `pic${index}`);
        await page.evaluate(ids => (window as any).assistantInputFixture.select(ids), ids);
        const composer = page.locator(".canvas-assistant-composer");
        const summary = composer.getByRole("button", { name: "101 张图片" });
        await summary.waitFor();
        expect(await composer.locator(".canvas-ref-item").count()).toBe(0);
        await summary.click();
        expect(await composer.locator(".canvas-ref-item").count()).toBe(50);
        await composer.getByRole("textbox", { name: "搜索引用" }).fill("镜头100");
        await composer.getByRole("button", { name: "移除 镜头100" }).click();
        await composer.getByRole("button", { name: "100 张图片" }).click();
        await editor.fill("按原顺序排版");
        const saved = await waitForDraft(page, draft => draft.text === "按原顺序排版");
        expect(saved).not.toHaveProperty("selectedNodeIds");
        await page.reload();
        await editor.getByText("按原顺序排版").waitFor();
        expect(await composer.locator(".canvas-assistant-materials").count()).toBe(0);
        await page.evaluate(() => (window as any).assistantInputFixture.select(["group"]));
        await composer.getByRole("button", { name: "移除 第一组" }).waitFor();
        expect(await composer.locator(".canvas-ref-count").innerText()).toBe("101");
        await composer.getByRole("button", { name: "选中组内 101 个节点" }).click();
        await summary.click();
        await composer.getByRole("textbox", { name: "搜索引用" }).fill("镜头100");
        await composer.getByRole("button", { name: "移除 镜头100" }).click();
        await composer.getByRole("button", { name: "100 张图片" }).click();
        await composer.getByRole("button", { name: "发送", exact: true }).click();
        const bubble = page.locator(".canvas-assistant-user");
        await bubble.getByRole("button", { name: "100 张图片" }).waitFor();
        expect(chats[0].selectedNodeIds).toEqual(ids.slice(0, 100));
        expect(chats[0].attachments ?? []).toHaveLength(0);
        await page.evaluate(() => (window as any).assistantInputFixture.select(["group"]));
        await composer.getByRole("button", { name: "移除 第一组" }).waitFor();
        expect(await bubble.getByRole("button", { name: "100 张图片" }).count()).toBe(1);
        await page.addStyleTag({ content: await productCss() });
        await page.evaluate(() => document.body.classList.add("app-user-workspace"));
        for (const theme of ["dark", "light"]) {
            await page.evaluate(theme => (window as any).assistantInputFixture.theme(theme), theme);
            await page.locator(`[data-canvas-theme="${theme}"]`).waitFor();
            expect(await bubble.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
            expect(await composer.evaluate(el => el.scrollHeight <= el.clientHeight && el.clientHeight <= 280)).toBe(true);
        }
        await page.evaluate(ids => (window as any).assistantInputFixture.select(ids), ids.slice(0, 50));
        await composer.getByRole("button", { name: "50 张图片" }).click();
        const search = composer.getByRole("textbox", { name: "搜索引用" });
        await search.fill("镜头49");
        await composer.getByRole("button", { name: "移除 镜头49" }).click();
        await search.fill("");
        expect(await composer.locator(".canvas-ref-item").count()).toBe(49);
    } finally { await page.close(); }
}, 20000);

test("canvas material feedback stays outside the composer and saved materials remain selectable", async () => {
    const page = await browser.newPage();
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    const add = page.getByRole("button", { name: "添加素材", exact: true });
    const composer = page.locator(".canvas-assistant-composer");
    await add.click();
    await page.getByRole("menuitem", { name: "从资产库添加素材" }).click();
    await page.locator('.assistant-status-banner[data-tone="info"]').getByText("资产库暂无可用素材", { exact: true }).waitFor();
    expect(await composer.locator(".canvas-assistant-picker").count()).toBe(0);

    await add.click();
    await page.getByRole("menuitem", { name: "从当前画布添加素材" }).click();
    const unsaved = "这个素材还没有保存到工作区，请先保存素材";
    await page.getByRole("button", { name: "未保存的画布图片" }).click();
    const warning = page.locator('.assistant-status-banner[data-tone="warning"]').getByText(unsaved, { exact: true });
    await warning.waitFor();
    expect(await composer.getByText(unsaved, { exact: true }).count()).toBe(0);
    await page.getByRole("button", { name: "画布人像", exact: true }).click();
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "画布人像"));
    await warning.waitFor({ state: "hidden" });
});

test("canvas draft messages offer working retries without taking up input space", async () => {
    const page = await browser.newPage();
    await page.addInitScript(() => {
        const flags = { blockWrite: false };
        Object.assign(window, { assistantDraftFailures: flags });
        const get = IDBObjectStore.prototype.get;
        let failRead = true;
        IDBObjectStore.prototype.get = function (key) {
            if (failRead && key === "guest:input-canvas" && this.transaction.db.name === "vetra-assistant-input") {
                failRead = false;
                throw new Error("fixture draft read failure");
            }
            return get.call(this, key);
        };
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, key) {
            if (flags.blockWrite && key === "guest:input-canvas" && this.transaction.db.name === "vetra-assistant-input") {
                throw new Error("fixture draft write failure");
            }
            return put.call(this, value, key);
        };
    });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    const notices = page.locator('.assistant-status-banner[data-tone="error"]');
    const composer = page.locator(".canvas-assistant-composer");
    const retryRead = notices.getByRole("button", { name: "重新读取草稿" });
    await retryRead.waitFor();
    expect(await composer.getByRole("button", { name: "重新读取草稿" }).count()).toBe(0);
    await retryRead.click();
    await retryRead.waitFor({ state: "hidden" });
    await waitForDraft(page, draft => draft.text === "");
    await page.evaluate(() => { (window as any).assistantDraftFailures.blockWrite = true; });
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("要保留的草稿");
    const retrySave = notices.getByRole("button", { name: "重新保存草稿" });
    await retrySave.waitFor();
    expect(await composer.getByText("草稿未保存，请保持窗口打开", { exact: true }).count()).toBe(0);
    await page.evaluate(() => { (window as any).assistantDraftFailures.blockWrite = false; });
    await retrySave.click();
    await waitForDraft(page, draft => draft.text === "要保留的草稿");
    await retrySave.waitFor({ state: "hidden" });
}, 15000);

test("canvas compaction is announced when the turn finishes and not replayed with history", async () => {
    const page = await browser.newPage();
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("整理旧对话");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const note = "较早的对话已自动整理，助手仍能查看之前的原话和交付内容。";
    await page.locator('.assistant-status-banner[data-tone="info"]').getByText(note, { exact: true }).waitFor();
    expect(await page.locator(".canvas-assistant-log").getByText(note, { exact: true }).count()).toBe(0);
    await page.reload();
    await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
    expect(await page.getByText(note, { exact: true }).count()).toBe(0);
}, 15000);

test("real Sidebar handles file, paste, drop, attachment-only, purpose/range, draft restore and busy supplement", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    await page.locator('input[type="file"]').setInputFiles({ name: "portrait.jpg", mimeType: "image/jpeg", buffer: jpeg });
    const row = page.getByRole("group", { name: "参考附件" });
    const portrait = row.getByRole("button", { name: "预览 portrait.jpg", exact: true });
    await portrait.locator("img").waitFor();
    expect(await portrait.locator("img").getAttribute("src")).toMatch(/^blob:/);
    expect(await portrait.locator("img").evaluate(image => getComputedStyle(image).objectFit)).toBe("contain");
    expect(await portrait.locator("..").evaluate(element => element.offsetHeight)).toBe(25);
    expect(await portrait.innerText()).toContain("portrait.jpg");
    await waitForDraft(page, draft => draft.attachments[0]?.name === "portrait.jpg");
    await page.reload();
    await openAttachmentDetails(page, "portrait.jpg");
    await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>('.assistant-attachment-expanded img[alt="portrait.jpg"]');
        return image?.src.startsWith("blob:") && image.complete && image.naturalWidth === 64;
    });
    expect(mediaRequests.some(item => item.token === "synthetic-desktop-preview" && item.path.includes("proxy=1"))).toBe(true);
    await page.getByRole("combobox", { name: "portrait.jpg 的用途" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("首帧", { exact: true }).waitFor();
    const imagePurposes = await (await page.waitForFunction(() => { const labels = [...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")].map(item => item.textContent); return labels.length === 6 ? labels : null; })).jsonValue();
    expect(imagePurposes).toContain("首帧"); expect(imagePurposes).toContain("人物参考");
    expect(imagePurposes).not.toContain("声音参考"); expect(imagePurposes).not.toContain("节奏参考");
    await page.getByRole("combobox", { name: "portrait.jpg 的用途" }).press("Escape");
    const skillEditor = page.getByRole("textbox", { name: "给助手的消息" });
    await skillEditor.fill("/");
    await page.locator(".canvas-resource-mention-menu .canvas-resource-mention-item").filter({ hasText: "分镜" }).click();
    await skillEditor.locator(".canvas-resource-inline-mention.is-skill").waitFor();
    expect(await skillEditor.textContent()).toContain("✦分镜");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
    expect(chats[0]?.message).toBe("@[skill:story]"); expect(chats[0]?.attachments[0]?.assetId).toBeDefined();
    expect(chats[0]?.references).toEqual([{ kind: "asset", id: chats[0]?.attachments[0]?.assetId }]);
    expect(chats[0]?.skills).toEqual([{ skillId: "story", versionId: "story-v1", contentHash: "a".repeat(64) }]);
    await page.evaluate(bytes => { const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], "paste.png", { type: "image/png" })); document.querySelector('.canvas-assistant-composer')!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: transfer })); }, [...png]);
    await row.getByRole("button", { name: "预览 paste.png", exact: true }).locator("img").waitFor();
    await page.evaluate(bytes => { const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], "motion.mp4", { type: "video/mp4" })); document.querySelector('.canvas-assistant-composer')!.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer })); }, [...video]);
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "motion.mp4"));
    await openAttachmentDetails(page, "motion.mp4");
    await page.waitForFunction(() => { const video = document.querySelector<HTMLVideoElement>('video[aria-label="motion.mp4"]'); return video?.src.startsWith("blob:") && video.readyState >= 1 && video.videoWidth === 64; });
    expect(mediaRequests.some(item => item.path.includes("variant=playback") && item.token === "synthetic-desktop-preview")).toBe(true);
    await page.getByRole("combobox", { name: "motion.mp4 的用途" }).click(); await page.locator('.ant-select-item-option-content').getByText("运镜参考", { exact: true }).click();
    await page.getByRole("spinbutton", { name: "motion.mp4 起始秒" }).fill("0"); await page.getByRole("spinbutton", { name: "motion.mp4 结束秒" }).fill("0.2");
    await page.getByRole("spinbutton", { name: "motion.mp4 结束秒" }).press("Tab");
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "motion.mp4" && item.end === 0.2));
    await page.reload(); await openAttachmentDetails(page, "motion.mp4");
    expect(await page.getByRole("spinbutton", { name: "motion.mp4 结束秒" }).inputValue()).toBe("0.2");
    await page.getByRole("button", { name: "添加素材", exact: true }).click(); await page.getByRole("menuitem", { name: "从当前画布添加素材" }).click(); await page.getByRole("button", { name: "画布人像", exact: true }).click();
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.canvas-assistant-log .canvas-assistant-reply').length === 2);
    expect(chats[1]?.attachments.some((item: any) => item.name === "motion.mp4" && item.purpose === "motion" && item.end === 0.2)).toBe(true);
    expect(chats[1]?.attachments.some((item: any) => item.nodeId === "n1" && item.resourceId === "existing")).toBe(true);
    running = true; await page.reload(); await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
    await page.locator('input[type="file"]').setInputFiles({ name: "beat.wav", mimeType: "audio/wav", buffer: wav });
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "beat.wav"));
    await openAttachmentDetails(page, "beat.wav");
    await page.waitForFunction(() => { const audio = document.querySelector<HTMLAudioElement>('audio[aria-label="beat.wav"]'); return audio?.src.startsWith("blob:") && audio.readyState >= 1; });
    expect(mediaRequests.every(item => item.token === "synthetic-desktop-preview")).toBe(true);
    await page.getByRole("combobox", { name: "beat.wav 的用途" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("声音参考", { exact: true }).waitFor();
    const audioPurposes = await (await page.waitForFunction(() => { const labels = [...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")].map(item => item.textContent); return labels.length === 3 ? labels : null; })).jsonValue();
    expect(audioPurposes).toEqual(["仅分析", "节奏参考", "声音参考"]);
    expect(audioPurposes).not.toContain("首帧"); expect(audioPurposes).not.toContain("人物参考");
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("声音参考", { exact: true }).click();
    await page.getByRole("button", { name: /^补\s*充$/ }).click({ timeout: 8000 }).catch(async error => { throw new Error(error.message + " UI " + await page.locator('body').innerText()); }); await page.getByText("已收到", { exact: true }).waitFor({ timeout: 8000 });
    expect(supplements).toHaveLength(1); expect(supplements[0]?.message).toBe(""); expect(supplements[0]?.attachments[0]?.kind).toBe("audio"); expect(supplements[0]?.attachments[0]?.purpose).toBe("sound");
    expect(chats).toHaveLength(2);
    running = false;
    turns.push({ turnId: "busy", userText: "继续创作", selectedNodeIds: [], reply: "补充的音频已加入本次创作。", attachments: [], skills: [], supplements: [], supplementInputs: supplements.map(item => ({ message: item.message, attachments: item.attachments, skills: item.skills })), toolCalls: [], proposals: [], change: null, error: null, cancelled: false, createdAt: "2026-10-08" });
    await page.getByText("补充的音频已加入本次创作。", { exact: true }).waitFor({ timeout: 8000 });
    expect(await page.getByRole("button", { name: "停止回复", exact: true }).count()).toBe(0);
    expect(chats).toHaveLength(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: scratch + "/vetra-assistant-input-ui.png" }); await page.close();
}, 50000);

test("compact attachments keep insertion order and wrap while an image uploads", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.getByRole("textbox", { name: "给助手的消息" }).waitFor();
    const input = page.locator('input[type="file"]');
    const held = new Promise<void>(resolve => { assetHeld = resolve; });
    holdNextAsset = true;
    await input.setInputFiles({ name: "first.jpg", mimeType: "image/jpeg", buffer: jpeg });
    await held;
    const row = page.getByRole("group", { name: "参考附件" });
    const first = row.getByRole("button", { name: "预览 first.jpg", exact: true });
    const thumb = await first.locator("img").getAttribute("src");
    expect(thumb).toMatch(/^blob:/);
    await row.getByRole("progressbar").waitFor();

    const files = [1, 2, 3, 4].map(number => ({ name: `notes-${number}.txt`, mimeType: "text/plain", buffer: Buffer.from("story notes") }));
    await input.setInputFiles(files);
    await waitForDraft(page, draft => draft.attachments.length === 4);
    const triggers = row.locator(".assistant-attachment-thumbnail");
    const labels = () => triggers.evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")));
    const expectedOrder = ["预览 first.jpg", ...files.map(file => `预览 ${file.name}`)];
    expect(await labels()).toEqual(expectedOrder);
    expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);

    releaseAsset!();
    await waitForDraft(page, draft => draft.attachments[0]?.name === "first.jpg");
    expect(await labels()).toEqual(expectedOrder);
    expect(await first.locator("img").getAttribute("src")).toBe(thumb);
    expect(await row.getByRole("progressbar").count()).toBe(0);

    const lastFile = row.getByRole("button", { name: "预览 notes-4.txt", exact: true });
    await lastFile.click();
    await page.locator(".assistant-attachment-expanded").getByText("notes-4.txt", { exact: true }).waitFor();
    expect(await row.evaluate(element => element.scrollLeft)).toBe(0);
    await page.close();
}, 15000);

test("asset registration failure remains unsent; explicit upload retry keeps its idempotency key and invalid range blocks send", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    const before = chats.length, firstKey = uploadKeys.length;
    failNextAsset = true;
    await page.locator('input[type="file"]').setInputFiles({ name: "retry.png", mimeType: "image/png", buffer: png });
    const retry = page.getByRole("button", { name: "重试上传 retry.png", exact: true });
    await retry.waitFor();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.assets())).toEqual([]);
    expect(await page.evaluate(() => (window as any).assistantInputFixture.libraryInvalidated())).toBe(false);
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(chats).toHaveLength(before);
    await retry.click();
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "retry.png"));
    expect(uploadKeys[firstKey]).not.toBe(""); expect(uploadKeys[firstKey + 1]).toBe(uploadKeys[firstKey]);
    await page.locator('input[type="file"]').setInputFiles({ name: "range.wav", mimeType: "audio/wav", buffer: wav });
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "range.wav"));
    await openAttachmentDetails(page, "range.wav");
    await page.getByRole("spinbutton", { name: "range.wav 结束秒" }).fill("3");
    await page.locator(".assistant-attachment-options").getByText("结束时间超过素材时长", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(chats).toHaveLength(before);
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "range.wav" && item.end === 3));
    await page.evaluate(() => new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open("vetra-assistant-input");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
            const database = opening.result, transaction = database.transaction("drafts", "readwrite"), store = transaction.objectStore("drafts");
            const read = store.get("guest:input-canvas");
            read.onsuccess = () => { const draft = read.result; draft.attachments.find((item: { kind: string }) => item.kind === "audio").purpose = "first-frame"; store.put(draft, "guest:input-canvas"); };
            transaction.oncomplete = () => { database.close(); resolve(); };
            transaction.onerror = () => reject(transaction.error);
        };
    }));
    await page.reload();
    await openAttachmentDetails(page, "range.wav");
    const legacy = page.locator('.assistant-attachment-options');
    await legacy.locator('.ant-select').getByText("首帧", { exact: true }).waitFor({ timeout: 4000 }).catch(async error => { throw new Error(error.message + " UI " + await page.locator("body").innerText()); });
    expect(await legacy.locator('.ant-select').innerText()).toBe("首帧");
    await page.getByRole("combobox", { name: "range.wav 的用途" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("声音参考", { exact: true }).waitFor();
    expect(await (await page.waitForFunction(() => { const labels = [...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")].map(item => item.textContent); return labels.length === 3 ? labels : null; })).jsonValue()).toEqual(["仅分析", "节奏参考", "声音参考"]);
    await page.getByRole("combobox", { name: "range.wav 的用途" }).press("Escape");
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "range.wav" && item.purpose === "first-frame"));
    expect(await legacy.locator('.ant-select').innerText()).toBe("首帧");
    await page.close();
}, 15000);

test("native-local Sidebar publishes accepted uploads for asset-library reuse, while removal and scope changes preserve ownership", async () => {
    const page = await openNativeSidebar();
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    expect(await page.evaluate(() => (window as any).assistantInputFixture.nativeLocal())).toBe(true);
    await page.locator('input[type="file"]').setInputFiles({ name: "reuse.jpg", mimeType: "image/jpeg", buffer: jpeg });
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "reuse.jpg"));
    expect(registeredAssets).toHaveLength(1);
    const registered = await page.evaluate(() => (window as any).assistantInputFixture.assets());
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({ title: "reuse.jpg", kind: "image" });
    expect(registered[0].data).toMatchObject({ width: 64, height: 48 });
    expect(registeredAssets.find(asset => asset.id === registered[0].id)?.data).toEqual(registered[0].data);
    expect(uploadMetadata.find(upload => upload.name === "reuse.jpg")).toMatchObject({ width: "64", height: "48" });
    expect(await page.evaluate(() => (window as any).assistantInputFixture.libraryInvalidated())).toBe(true);
    await page.getByRole("button", { name: "预览 reuse.jpg", exact: true }).hover();
    await page.getByRole("button", { name: "移除 reuse.jpg", exact: true }).click();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.assets())).toEqual(registered);
    await page.getByRole("button", { name: "添加素材", exact: true }).click();
    await page.getByRole("menuitem", { name: "从资产库添加素材" }).click();
    await page.getByRole("button", { name: "reuse.jpg", exact: true }).click();
    const before = chats.length;
    const sent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await sent;
    await page.getByText("已读取提供的参考素材。", { exact: true }).last().waitFor();
    expect(chats).toHaveLength(before + 1);
    expect(chats[before]?.message).toBe("");
    expect(chats[before]?.attachments).toEqual([expect.objectContaining({ name: "reuse.jpg" })]);

    const held = new Promise<void>(resolve => { assetHeld = resolve; });
    holdNextAsset = true;
    await page.locator('input[type="file"]').setInputFiles({ name: "old-account.png", mimeType: "image/png", buffer: png });
    await held;
    await page.evaluate(() => (window as any).assistantInputFixture.switchScope());
    releaseAsset!();
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).assistantInputFixture.assets())).toEqual([]);
    expect(await page.getByRole("button", { name: "预览 old-account.png", exact: true }).count()).toBe(0);
    await page.close();
}, 15000);

test("missing resource duration is recovered from a real twelve-second WAV for registration, draft and range validation", async () => {
    const page = await openNativeSidebar();
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    await page.locator('input[type="file"]').setInputFiles({ name: "twelve-seconds.wav", mimeType: "audio/wav", buffer: longWav });
    await waitForDraft(page, draft => draft.attachments.some(item => item.name === "twelve-seconds.wav" && item.durationMs === 12000));
    await openAttachmentDetails(page, "twelve-seconds.wav");
    expect(uploadMetadata.find(upload => upload.name === "twelve-seconds.wav")?.durationMs).toBe("12000");
    const draft = await page.evaluate(() => (window as any).assistantInputFixture.draft());
    expect(draft.attachments[0].durationMs).toBe(12000);
    expect(registeredAssets.find(asset => asset.title === "twelve-seconds.wav")?.data.durationMs).toBe(12000);
    expect((await page.evaluate(() => (window as any).assistantInputFixture.assets()))[0].data.durationMs).toBe(12000);
    const before = chats.length;
    await page.getByRole("spinbutton", { name: "twelve-seconds.wav 结束秒" }).fill("12.1");
    await page.locator(".assistant-attachment-options").getByText("结束时间超过素材时长", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(chats).toHaveLength(before);
    await page.close();
}, 15000);

test("permission choices persist by workspace; trusted active mode locks the turn and supplements cannot elevate it", async () => {
    running = false; cancelled = false;
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    const permission = () => page.getByRole("button", { name: /^助手权限：/ });
    await page.getByRole("button", { name: "助手权限：当前画布" }).waitFor();
    await permission().click();
    await page.getByRole("menuitem", { name: /完全访问/ }).click();
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("查看全部项目");
    const sent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
    await page.getByRole("button", { name: "发送", exact: true }).click(); await sent;
    expect(chats.at(-1)?.permissionMode).toBe("full-access");
    await page.reload();
    await page.getByRole("button", { name: "助手权限：完全访问" }).waitFor();
    activePermissionMode = "read-only"; running = true;
    await page.reload(); await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
    expect(await permission().isDisabled()).toBe(true);
    expect(await permission().getAttribute("aria-label")).toBe("助手权限：只读");
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("继续分析");
    const supplemented = page.waitForResponse(response => response.url().endsWith("/assistant/steer"));
    await page.getByRole("button", { name: /^补\s*充$/ }).click(); await supplemented;
    expect(supplements.at(-1)?.permissionMode).toBeUndefined();
    activePermissionMode = undefined;
    await page.reload(); await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
    expect(await permission().getAttribute("aria-label")).toBe("助手权限：当前画布");
    expect(await permission().isDisabled()).toBe(true);
    running = false;
    await page.reload();
    await page.getByRole("button", { name: "助手权限：完全访问" }).waitFor();
    await page.evaluate(() => (window as any).assistantInputFixture.switchScope("other-workspace"));
    await page.getByRole("button", { name: "助手权限：当前画布" }).waitFor();
    await permission().click(); await page.getByRole("menuitem", { name: /只读/ }).click();
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("只分析");
    const readonlySent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
    await page.getByRole("button", { name: "发送", exact: true }).click(); await readonlySent;
    expect(chats.at(-1)?.permissionMode).toBe("read-only");
    await page.evaluate(() => (window as any).assistantInputFixture.switchScope("guest"));
    await page.getByRole("button", { name: "助手权限：完全访问" }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.close();
}, 20000);
test("external Agent connection has no permission chooser and submits only the client kind", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.getByRole("button", { name: "连接外部 Agent", exact: true }).click();
    const panel = page.locator(".agent-connect-panel");
    await panel.getByText("连接后可使用 Vetra 的全部创作工具。每次操作的审批由 Codex 负责。", { exact: true }).waitFor();
    expect(await panel.getByRole("radio").count()).toBe(0);
    const connected = page.waitForResponse(response => response.url().endsWith("/agent-clients"));
    await panel.getByRole("button", { name: "生成连接配置", exact: true }).click(); await connected;
    expect(externalConnections.at(-1)).toEqual({ kind: "codex" });
    await panel.getByRole("status").filter({ hasText: "等待工具连接" }).waitFor();
    await page.screenshot({ path: scratch + "/vetra-external-agent-connect.png" });
    await page.close();
}, 15000);

test("cross-canvas receipts report every target and one atomic undo refreshes all canvases only after success", async () => {
    running = false;
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.getByRole("button", { name: "助手权限：当前画布" }).click();
    await page.getByRole("menuitem", { name: /完全访问/ }).click();
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("改两个画布");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByText("修改了 2 个画布，新建 2 个节点，删除 1 个节点，删除 1 条线，修改时间线", { exact: true }).waitFor();
    await page.getByText("撤销会恢复这 2 个画布本轮的全部改动。", { exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas", "other-canvas"]);
    await page.getByRole("button", { name: "定位新增节点", exact: true }).click();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.locatedNodes())).toEqual([["main-new"]]);
    const before = undoRequests.length;
    rejectNextUndo = true;
    await page.getByRole("button", { name: "撤销这一轮", exact: true }).click();
    await page.getByText("其中一个画布后来又改过，这一轮未撤销。", { exact: true }).waitFor();
    expect(undoRequests).toHaveLength(before + 1);
    expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas", "other-canvas"]);
    await page.getByRole("button", { name: "撤销这一轮", exact: true }).click();
    await page.getByText("已撤销这一轮全部画布改动", { exact: true }).waitFor();
    expect(undoRequests).toHaveLength(before + 2);
    expect(undoRequests.at(-1)).toEqual({ canvasId: "input-canvas" });
    expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas", "other-canvas", "input-canvas", "other-canvas"]);
    await page.screenshot({ path: scratch + "/vetra-assistant-cross-canvas-undo.png" });
    await page.close();
}, 15000);

test("sent canvas attachments share one bubble and a stopped write keeps its committed result visible", async () => {
    turns.push({ turnId: "partial", userText: "把角色放到画布上", selectedNodeIds: [], reply: "", cancelled: true,
        attachments: [{ resourceId: "existing", kind: "image", name: "角色三视图.png", mimeType: "image/png", bytes: 478 * 1024, purpose: "analysis" }],
        change: { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["main-new", "a", "b", "c", "d"], updatedNodeIds: ["existing-node"], createdEdgeIds: [] },
        toolCalls: [], proposals: [], error: null, createdAt: "2026-10-08",
        contentParts: [{ type: "tool", id: "failed", toolCallId: "failed", toolName: "canvas.something.new", state: "failed" }],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        const group = page.locator(".canvas-assistant-user");
        const thumbnail = group.getByRole("button", { name: "查看附件 角色三视图.png" });
        await thumbnail.locator("img").waitFor();
        expect(await thumbnail.locator("img").evaluate(image => getComputedStyle(image).objectFit)).toBe("contain");
        expect((await thumbnail.boundingBox())!.y).toBeLessThan((await group.getByText("把角色放到画布上").boundingBox())!.y);
        await thumbnail.click();
        const dialog = page.getByRole("dialog");
        await dialog.locator("img[alt='角色三视图.png']").waitFor();
        await dialog.getByText("478 KB · 仅分析", { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "关闭", exact: true }).click();

        const result = page.locator(".canvas-assistant-change");
        await result.getByText("已新建 5 个节点，修改 1 个节点", { exact: true }).waitFor();
        await result.getByText("本轮已停止", { exact: true }).waitFor();
        await result.getByRole("button", { name: "定位新增节点" }).click();
        expect(await result.getByRole("button", { name: "撤销这一轮" }).isVisible()).toBe(true);
        expect(await page.getByText("未能修改画布", { exact: false }).isVisible()).toBe(false);
        await page.getByRole("button", { name: /已停止/ }).click();
        await page.locator(".assistant-process").getByText("未能修改画布", { exact: false }).waitFor();
    } finally { await page.close(); }
}, 15000);

test("assistant selects installed skills through slash and keeps the selected version scoped to its account", async () => {
    running = false; installedSkills = [selectedSkill];
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        await page.getByRole("button", { name: "管理技能", exact: true }).waitFor();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("/");
        await page.locator(".canvas-resource-mention-menu .canvas-resource-mention-item").filter({ hasText: "分镜" }).click();
        const chip = editor.locator(".canvas-resource-inline-mention.is-skill");
        await chip.waitFor();
        expect(await chip.textContent()).toBe("✦分镜");
        expect(await editor.getByRole("button", { name: "移除技能 分镜" }).count()).toBe(0);
        await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.text === "@[skill:story] ");
        await page.reload(); await chip.waitFor();
        await editor.press("End");
        await editor.press("Backspace"); await editor.press("Backspace");
        await chip.waitFor({ state: "hidden" });
        await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.skills.length === 0);
        await editor.fill("/");
        await page.locator(".canvas-resource-mention-menu .canvas-resource-mention-item").filter({ hasText: "分镜" }).click();
        await chip.waitFor();
        await editor.press("End"); await editor.pressSequentially("请审查短片");
        installedSkills = [{ ...selectedSkill, versionId: "story-v2", version: "2.0", contentHash: "b".repeat(64) }];
        const sent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click(); await sent;
        expect(chats.at(-1)?.skills).toEqual([{ skillId: "story", versionId: "story-v1", contentHash: "a".repeat(64) }]);
        expect(chats.at(-1)?.message).toMatch(/^@\[skill:story\]\s*请审查短片$/);
        turns.at(-1)!.skills = [selectedSkill];
        await page.reload();
        const historyChip = page.locator(".canvas-assistant-user .assistant-skill-chip");
        await historyChip.waitFor();
        expect(await historyChip.textContent()).toBe("✦分镜");
        expect(await historyChip.getAttribute("title")).toContain("1.0");
        await editor.fill("/");
        await page.locator(".canvas-resource-mention-menu .canvas-resource-mention-item").filter({ hasText: "分镜" }).click();
        await chip.waitFor();
        await page.evaluate(() => (window as any).assistantInputFixture.switchScope("replacement"));
        await chip.waitFor({ state: "hidden" });
        await editor.fill("新账号的草稿");
        const replacementSent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click(); await replacementSent;
        expect(chats.at(-1)?.skills).toBeUndefined();
    } finally { await page.close(); }
}, 20000);
