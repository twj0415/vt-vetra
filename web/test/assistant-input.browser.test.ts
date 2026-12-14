import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { chromium, type Browser, type Page } from "playwright";
import type { AssistantInputDraft } from "../src/services/assistant-attachments";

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
            const turn = { turnId: "t" + chats.length, userText: body.message, permissionMode: body.permissionMode, selectedNodeIds: [], reply: "已读取提供的参考素材。", attachments: body.attachments, skills: body.skills,
                toolCalls: [], proposals: [], change, error: null, cancelled: false, createdAt: "2026-10-08" };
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
    releaseAsset?.();
    releaseAsset = assetHeld = null;
    await Promise.all(browser.contexts().map(context => context.close()));
});

test("canvas sidebar keeps the draft when the model lacks credentials", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.route("**/api/assistant/status", route => route.fulfill({ json: { code: 0, data: { available: false, reason: "credential_missing" } } }));
    await page.goto(server.url.toString());
    await page.getByText("请先配置模型的 API Key", { exact: true }).waitFor();
    const editor = page.getByRole("textbox", { name: "给助手的消息" });
    await editor.fill("你好");
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(await page.getByRole("combobox", { name: "助手模型" }).isEnabled()).toBe(true);
    await editor.press("Enter");
    expect(await editor.innerText()).toBe("你好");
    expect(chats).toHaveLength(0);
});

test("real Sidebar handles file, paste, drop, attachment-only, purpose/range, draft restore and busy supplement", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    await page.locator('input[type="file"]').setInputFiles({ name: "portrait.jpg", mimeType: "image/jpeg", buffer: jpeg });
    const row = page.getByRole("group", { name: "参考附件" });
    const portrait = row.getByRole("button", { name: "预览 portrait.jpg", exact: true });
    await portrait.locator("img").waitFor();
    expect(await portrait.locator("img").getAttribute("src")).toMatch(/^blob:/);
    expect(await portrait.locator("img").evaluate(image => getComputedStyle(image).objectFit)).toBe("contain");
    expect(await portrait.locator("..").evaluate(element => [element.offsetWidth, element.offsetHeight])).toEqual([44, 44]);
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

test("compact attachments keep insertion order and scroll horizontally while an image uploads", async () => {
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
    expect(await row.evaluate(element => element.scrollWidth > element.clientWidth && getComputedStyle(element).flexWrap === "nowrap")).toBe(true);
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
    expect(await row.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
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
    await page.getByRole("button", { name: "在画布上查看", exact: true }).click();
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

test("sent canvas attachments stay above the message and a stopped write keeps its committed result visible", async () => {
    turns.push({ turnId: "partial", userText: "把角色放到画布上", selectedNodeIds: [], reply: "", cancelled: true,
        attachments: [{ resourceId: "existing", kind: "image", name: "角色三视图.png", mimeType: "image/png", bytes: 478 * 1024, purpose: "analysis" }],
        change: { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["main-new", "a", "b", "c", "d"], updatedNodeIds: ["existing-node"], createdEdgeIds: [] },
        toolCalls: [], proposals: [], error: null, createdAt: "2026-10-08",
        contentParts: [{ type: "tool", id: "failed", toolCallId: "failed", toolName: "canvas.something.new", state: "failed" }],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        const group = page.locator(".canvas-assistant-user-group");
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
        await result.getByRole("button", { name: "在画布上查看" }).click();
        expect(await result.getByRole("button", { name: "撤销这一轮" }).isVisible()).toBe(true);
        expect(await page.getByText("未能修改画布", { exact: false }).isVisible()).toBe(false);
        await result.getByRole("button", { name: "查看处理详情" }).click();
        await result.getByText("未能修改画布", { exact: false }).waitFor();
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
