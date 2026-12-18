import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium, type Browser, type ElementHandle, type Page } from "playwright";
import { zipSync, strToU8 } from "fflate";
import { productCss } from "./fixtures/product-css";
setDefaultTimeout(30000);

let browser: Browser, server: ReturnType<typeof Bun.serve>;
let hostStatus: { available: boolean; reason?: string; model?: { channelId: string; id: string } } = { available: true };
let hostRestarts = 0;
beforeEach(() => { hostStatus = { available: true }; hostRestarts = 0; });
let directBodies: any[] = [], directHold: Promise<void> | undefined, directTaskInitialStatus: "queued" | "running" = "running";
let providerQueries = 0, providerStatus = "processing";
let retriedTaskIds: string[] = [], retryReplyLost = false;
beforeEach(() => { retriedTaskIds = []; retryReplyLost = false; });
beforeEach(() => { providerQueries = 0; providerStatus = "processing"; });
let streams: ReadableStreamDefaultController<Uint8Array>[] = [];
let chatBodies: Record<string, any>[] = [], steerBodies: Record<string, any>[] = [];
let drafts: any[] = [], history: any[] = [], tasks: Record<string, any> = {};
let rejectSteer = false, prepareCount = 0, confirmCount = 0, saveCount = 0;
let cancelDraftCount = 0, cancelDraftFailure = false;
let confirmReplyLost = false, receiptFailure = false, receiptReads = 0;
let receiptHold: Promise<void> | undefined;
let createCount = 0, rejectCreate = false, rejectChat = false;
let createHold: Promise<void> | undefined, chatHold: Promise<void> | undefined, delaySession = false;
let lostAdmission = false;
let fixtureConfig: Record<string, unknown> = {}, preparedBodies: any[] = [], savedModelConfig: Record<string, unknown> = {};
beforeEach(() => { fixtureConfig = {}; preparedBodies = []; savedModelConfig = {}; });
let conflictState: "open" | "settled" | "unknown" | undefined;
beforeEach(() => { conflictState = undefined; });
let renewUiSession = false, rejectUiSession = false;
beforeEach(() => { renewUiSession = false; rejectUiSession = false; });
let createdRecords: any[] = [];
let historyPages: Record<string, { turns: any[]; hasMore: boolean; nextBefore?: string }> = {};
let olderHistoryHold: Promise<void> | undefined;
let historyCursors: string[] = [];
let taskReads: Record<string, number> = {}, deliveryRecoverCount = 0, deliveryRecoverFailure = false;
let taskReadFailure = false, confirmationRejected = false, mediaReads = 0, assistantCancelCount = 0, mediaCancelCount = 0;
let assistantCancelHold: Promise<void> | undefined;
let cancelTaskPatch: Record<string, unknown> = {};
beforeEach(() => { taskReads = {}; deliveryRecoverCount = 0; deliveryRecoverFailure = false; taskReadFailure = false; confirmationRejected = false; cancelTaskPatch = {}; mediaReads = 0; assistantCancelCount = 0; mediaCancelCount = 0; assistantCancelHold = undefined; });
beforeEach(() => { historyPages = {}; olderHistoryHold = undefined; historyCursors = []; });
beforeEach(() => { createCount = 0; rejectCreate = false; rejectChat = false; createdRecords = []; createHold = undefined; chatHold = undefined; delaySession = false; });
beforeEach(() => { lostAdmission = false; });
let mediaFailure = false, metadataFailure = false;
let videoMedia = false;
let needsVideoCompatibility = false, playbackPrepareCount = 0;
let uploadFailure = false, uploadHold: Promise<void> | undefined;
let uploadedNames: string[] = [];
let conversationDeletes = 0, deleteRejected = false;
beforeEach(() => { conversationDeletes = 0; deleteRejected = false; });
let archivedIds = new Set<string>();
beforeEach(() => { archivedIds = new Set(); });
// 每个会话的派生状态由会话接口给出，前端只负责展示。
let recordStatuses: Record<string, Record<string, unknown>> = {};
beforeEach(() => { recordStatuses = {}; });
const videoBytes = new Uint8Array(await Bun.file(import.meta.dir + "/../../backend/internal/app/testdata/reference-fragmented-30fps.mp4").arrayBuffer());
const pageErrors = new Map<Page, string[]>();
const pdfWorker = Bun.file(createRequire(import.meta.url).resolve("pdfjs-dist/build/pdf.worker.min.mjs"));
const desktopCsp = (await Bun.file(import.meta.dir + "/../../desktop/src-tauri/tauri.conf.json").json()).app.security.csp as string;
const skillFixture = (id: string, version = "1") => ({ skillId: id, skillName: `创作技能${id}`, description: `剧本分镜用途${id}`, versionId: `version-${version}`, version, contentHash: "a".repeat(64), status: 1, sourceType: "markdown", fileCount: 1, totalBytes: 10, createdAt: "", updatedAt: "", tag: "creative", isOwner: true });
let availableSkills: ReturnType<typeof skillFixture>[] = [], skillsFailure = false, loadedSkills: any[] = [];
let favoriteSkillIds = new Set<string>();
let referenceAssets: any[] = [];
let attachmentFiles: Record<string, { resource: Record<string, unknown>; content: string | Uint8Array }> = {};
beforeEach(() => { attachmentFiles = {}; });
beforeEach(() => { availableSkills = []; skillsFailure = false; loadedSkills = []; referenceAssets = []; });
const initialTurn = { turnId: "t1", userText: "帮我创作", selectedNodeIds: [], reply: "请选择作品方向。", toolCalls: [], proposals: [], change: null, error: null, cancelled: false, createdAt: "2026-10-20T00:00:00Z", completedAt: "2026-10-20T00:00:08Z" };
const question = { id: "q1", question: "想创作哪种作品？", options: [{ id: "1", label: "图片", description: "先生成一张图" }, { id: "2", label: "视频", description: "制作一段视频" }] };
const plan = [{ id: "a", title: "确认创作方向", status: "completed" }, { id: "b", title: "整理生成草稿", status: "in_progress" }];
const ok = (data: unknown) => Response.json({ code: 0, data, msg: "ok" });
const line = (data: unknown) => new TextEncoder().encode(JSON.stringify(data) + "\n");
const baseTask = (id: string, patch: Record<string, unknown> = {}) => ({ id, type: "canvas_image", status: "running", progress: 25, stage: "generating", prompt: "一只猫", attempts: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: patch.status === "succeeded" ? "2026-10-20T00:03:18Z" : undefined, ...patch });
const makeDraft = (id: string, kind = "image", status = "draft") => ({ run: { id, conversationId: "creation-A", originTurnId: "t1", revision: 1, status, createdAt: "2026-10-20T00:00:00Z", state: { id, conversationId: "creation-A", expectedRevision: 1, kind, prompt: "一只窗边的猫，柔和自然光", model: kind === "image" ? "studio::image" : "studio::video", count: 1, options: { size: "16:9", ...(kind === "video" ? { videoSeconds: "5" } : {}) }, references: [] } }, submissions: [] as any[] });
beforeEach(() => { directBodies = []; directHold = undefined; directTaskInitialStatus = "running"; streams = []; chatBodies = []; steerBodies = []; drafts = []; history = []; tasks = {}; rejectSteer = false; prepareCount = 0; confirmCount = 0; saveCount = 0; cancelDraftCount = 0; cancelDraftFailure = false; confirmReplyLost = false; receiptFailure = false; receiptReads = 0; receiptHold = undefined; mediaFailure = false; metadataFailure = false; videoMedia = false; needsVideoCompatibility = false; playbackPrepareCount = 0; uploadFailure = false; uploadHold = undefined; uploadedNames = []; });
beforeAll(async () => {
    const stubs: Record<string, string> = {
        "@/components/model-logo": "export function ModelLogo(){return null}",
        "@/components/canvas/asset-picker-modal": 'import { createPortal } from "react-dom"; import { captureUserScope } from "@/lib/user-scope-guard"; export function AssetPickerModal({open,onClose,onInsert}){return open ? createPortal(<div role="dialog" aria-label="资产库" style={{position:"fixed",inset:0,zIndex:9999}}><button onClick={async () => { await onInsert([{kind:"image",title:"人物参考",assetId:"ref-image",storageKey:"resource:media",width:640,height:360,bytes:220,mimeType:"image/svg+xml"}], captureUserScope()); onClose(); }}>选择人物参考</button><button onClick={onClose}>关闭资产库</button></div>, document.body) : null}',
    };
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/creation-interaction-harness.tsx"], target: "browser", define: { "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"', __APP_VERSION__: '"fixture"', __VETRA_HEAVY_MEDIA_ENABLED__: "false" }, plugins: [{ name: "fixture", setup(builder) {
        builder.onResolve({ filter: /^@\// }, args => args.path in stubs ? { path: args.path, namespace: "stub" } : { path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) });
        builder.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ contents: stubs[args.path], loader: "tsx" }));
        if (process.env.VETRA_CREATION_BASELINE === "index") builder.onLoad({ filter: /.*/ }, args => {
            const relative = args.path.replaceAll("\\", "/").split("/web/")[1];
            if (!relative || !(relative.startsWith("src/pages/create/") || ["src/components/assistant/assistant-composer.tsx", "src/services/api/task-center.ts", "src/services/api/skills.ts", "src/services/skill-runtime.ts"].includes(relative))) return;
            const result = Bun.spawnSync(["git", "show", ":web/" + relative], { cwd: import.meta.dir + "/../..", stdout: "pipe", stderr: "pipe" });
            if (result.exitCode !== 0) throw new Error("无法读取索引基线：" + relative);
            return { contents: result.stdout.toString(), loader: relative.endsWith(".css") ? "css" : relative.endsWith(".tsx") ? "tsx" : "ts" };
        });
    } }] });
    if (!build.success) throw Error(build.logs.join("\n"));
    const js = await build.outputs.find(file => file.path.endsWith(".js"))!.text();
    const css = (await build.outputs.find(file => file.path.endsWith(".css"))?.text() || "") + await productCss();
    server = Bun.serve({ port: 0, async fetch(req) {
        const url = new URL(req.url), path = url.pathname;
        if (path === "/app.js") return new Response(js, { headers: { "content-type": "text/javascript" } });
        if (path === "/style.css") return new Response(css, { headers: { "content-type": "text/css" } });
        if (path === "/pdf-preview/pdf.worker.js") return new Response(pdfWorker, { headers: { "content-type": "text/javascript", "content-security-policy": desktopCsp } });
        if (path === "/api/inspirations") return ok({ inspirations: [] });
        if (path === "/api/workspace/model-config") {
            if (req.method === "PUT") { const body = await req.json() as any; savedModelConfig = body.config; return ok({ saved: true, revision: body.expectedRevision + 1 }); }
            return ok({ config: savedModelConfig, revision: 0, source: "local" });
        }
        if (path.endsWith("/assistant/ui-session")) return rejectUiSession ? Response.json({ code: 503, reason: "unavailable" }, { status: 503 }) : ok({ token: "fixture", expiresAt: renewUiSession ? new Date(Date.now() + 10_000).toISOString() : "2099-01-01T00:00:00Z" });
        if (path.endsWith("/assistant/status")) return ok(hostStatus);
        if (path.endsWith("/assistant/host/restart")) { hostRestarts++; hostStatus = { available: true }; return ok({ restarted: true }); }
        if (path.endsWith("/assistant/sessions")) return ok({ sessionId: "s1" });
        if (path.endsWith("/assistant/history")) {
            const cursor = url.searchParams.get("beforeTurnId");
            if (cursor) { historyCursors.push(cursor); await olderHistoryHold; return ok({ sessionId: "s1", ...historyPages[cursor] }); }
            return ok({ sessionId: "s1", turns: history, loadedSkills, hasMore: Object.keys(historyPages).length > 0, nextBefore: Object.keys(historyPages)[0] });
        }
        if (path.endsWith("/assistant/chat")) {
            const body = await req.json() as Record<string, any>; chatBodies.push(body);
            if (typeof body.clientRequestId !== "string" || !body.clientRequestId || new TextEncoder().encode(body.clientRequestId).length > 80 || body.clientRequestId.trim() !== body.clientRequestId) return Response.json({ code: 400, reason: "bad_request", msg: "请求标识无效" }, { status: 400, headers: { "X-vetra-Turn-Admission": "rejected" } });
            await chatHold;
            if (conflictState) return Response.json({ code: 409, reason: "turn_id_conflict", details: conflictState === "unknown" ? {} : { conflictingTurn: { turnId: "a".repeat(64), state: conflictState } } }, { status: 409, headers: { "X-vetra-Turn-Admission": "rejected" } });
            if (rejectChat) return Response.json({ code: 403, reason: "media_not_referenced", msg: "引用未通过校验" }, { status: 403, headers: { "X-vetra-Turn-Admission": "rejected" } });
            const turnId = "t" + (chatBodies.length + 1);
            return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); controller.enqueue(delaySession || lostAdmission ? new TextEncoder().encode("\n") : line({ type: "session", sessionId: "s1", turnId })); } }), { headers: { "content-type": "application/x-ndjson", ...lostAdmission ? {} : { "X-vetra-Turn-Admission": "admitted", "X-vetra-Turn-Id": turnId } } });
        }
        if (path.endsWith("/assistant/steer")) { steerBodies.push(await req.json() as Record<string, any>); return rejectSteer ? Response.json({ code: 503, reason: "host_unreachable" }, { status: 503 }) : ok({ accepted: true }); }
        if (path.endsWith("/assistant/cancel")) { assistantCancelCount++; await assistantCancelHold; return ok({ accepted: true }); }
        if (path === "/api/creation-conversations") {
            if (req.method === "POST") {
                createCount++; if (rejectCreate) return Response.json({ code: 503, msg: "创建失败，请重试" }, { status: 503 }); await createHold;
                const record = { id: "creation-new", runtimeKind: "durable", revision: 1, document: { id: "creation-new", title: "首页创作", messages: [] } }; createdRecords.push(record); return ok(record);
            }
            return ok({ conversations: [{ id: "creation-A", runtimeKind: "durable", revision: 1, document: { id: "creation-A", title: "猫的创作", messages: [] } }, ...createdRecords].map(record => ({ ...record, ...recordStatuses[record.id], ...(archivedIds.has(record.id) ? { archivedAt: "2026-10-30T00:00:00Z" } : {}) })), deletedIds: [] });
        }
        if (path === "/api/creation-conversations/summary") return ok({ unread: 0, running: 0 });
        if (/\/api\/creation-conversations\/[^/]+\/(read|archive|unarchive)$/.test(path) && req.method === "POST") {
            const [, id, action] = path.match(/\/api\/creation-conversations\/([^/]+)\/(read|archive|unarchive)$/)!;
            if (action === "archive") archivedIds.add(id); else if (action === "unarchive") archivedIds.delete(id);
            const record = [{ id: "creation-A", runtimeKind: "durable", revision: 1, document: { id: "creation-A", title: "猫的创作", messages: [] } }, ...createdRecords].find(item => item.id === id);
            // 后端在查看后把非运行状态回落为 idle，并清掉未读；状态是持久化的，重开列表也不会复原。
            if (action === "read") recordStatuses[id] = { status: "idle", unread: false };
            return ok({ ...record, ...recordStatuses[id], ...(action === "read" ? { status: "idle", unread: false } : { archivedAt: archivedIds.has(id) ? "2026-10-30T00:00:00Z" : undefined }) });
        }
        if (path === "/api/creation-conversations/creation-A" && req.method === "DELETE") { conversationDeletes++; return deleteRejected ? Response.json({ code: 409, msg: "请先完成或取消正在运行的生成任务" }, { status: 409 }) : ok({ id: "creation-A", revision: 2, deleted: true }); }
        if (path === "/api/creation-conversations/creation-A" && req.method === "PATCH") { const body = await req.json() as any; return ok({ id: "creation-A", runtimeKind: "durable", revision: 2, document: { id: "creation-A", title: body.title, messages: [] } }); }
        if (path.endsWith("/generate")) {
            const body = await req.json() as any; directBodies.push(body); await directHold;
            if (confirmationRejected) return Response.json({ code: 422, reason: "invalid_params", msg: "当前参数未被接纳，请重新核对" }, { status: 422 });
            if (Object.entries(body.draft.options || {}).some(([key, value]) => String(body.request.input.config[key] ?? "").trim() !== value)) return Response.json({ code: 409, reason: "conflict", msg: "生成参数与草稿不同" }, { status: 409 });
            let draft = drafts.find(item => item.requestId === body.clientRequestId);
            if (!draft) {
                draft = makeDraft("direct-" + body.clientRequestId, body.draft.kind, "submitted");
                draft.requestId = body.clientRequestId; draft.run.originTurnId = body.originTurnId || ""; draft.run.createdAt = new Date().toISOString(); draft.run.state = { ...body.draft, id: draft.run.id, expectedRevision: 1 };
                draft.submissions = Array.from({ length: body.draft.count }, (_, i) => { const id = draft.run.id + "-" + i; tasks[id] = baseTask(id, { type: body.draft.kind === "image" ? "canvas_image" : "canvas_video", status: directTaskInitialStatus, stage: directTaskInitialStatus === "queued" ? "等待队列调度" : "generating", inputJson: JSON.stringify(body.request.input) }); return { id: "sub-" + id, taskId: id }; });
                drafts.push(draft);
            }
            return confirmReplyLost ? Response.json({ code: 503 }, { status: 503 }) : ok(draft);
        }
        if (path.includes("/generation-requests/")) {
            receiptReads++; await receiptHold;
            if (receiptFailure) return Response.json({ code: 503 }, { status: 503 });
            const id = path.split("/")[5], found = drafts.find(item => item.requestId === id);
            if (found) return ok(found);
            // 与 http-api 合同一致：只读回执在原请求尚无运行记录时返回 404 creation_request_pending，界面据此自行提交；
            // resolve 才把未接纳的请求封存为取消。
            if (req.method === "GET" && !path.endsWith("/events")) return Response.json({ code: 404, reason: "creation_request_pending", msg: "生成请求尚未受理" }, { status: 404 });
            return ok({ run: { id: "fenced", status: "cancelled", state: {} }, submissions: [] });
        }
        if (path.endsWith("/drafts")) return ok(drafts);
        if (path === "/api/ops/creation.draft.upsert") {
            saveCount++;
            const body = await req.json() as any, params = body.params;
            const item = drafts.find(draft => draft.run.id === params.id);
            if (item) { item.run.state = { ...params }; item.run.revision++; return ok({ result: item }); }
            const created = makeDraft("retry-draft"); drafts.push(created); return ok({ result: created });
        }
        if (path.endsWith("/prepare")) { prepareCount++; const body = await req.json() as any; preparedBodies.push(body); return ok({ snapshotHash: "snapshot", revision: body.revision, count: body.count, model: body.request.model, fee: null, feeNote: "请核对后确认生成" }); }
        if (path.startsWith("/api/creation-drafts/") && path.endsWith("/cancel")) {
            cancelDraftCount++;
            if (cancelDraftFailure) return Response.json({ code: 503, msg: "取消未完成，请重试" }, { status: 503 });
            const body = await req.json() as any, draft = drafts.find(item => item.run.id === path.split("/")[3]);
            if (!draft || draft.run.status !== "draft" || draft.run.revision !== body.revision) return Response.json({ code: 409 }, { status: 409 });
            draft.run.status = "cancelled"; draft.run.revision++; draft.submissions = [];
            return ok(draft);
        }
        if (path.startsWith("/api/creation-runs/") && req.method === "GET") { receiptReads++; await receiptHold; return receiptFailure ? Response.json({ code: 503 }, { status: 503 }) : ok(drafts.find(item => item.run.id === path.split("/")[3])); }
        if (path.endsWith("/confirm")) { confirmCount++; if (confirmationRejected) return Response.json({ code: 422, reason: "invalid_params", msg: "当前参数未被接纳，请重新核对" }, { status: 422 }); const body = await req.json() as any; const draft = drafts.find(item => item.run.id === path.split("/")[3])!; draft.run.status = "submitted"; const confirmed = Array.from({ length: body.count }, (_, i) => baseTask(i ? `confirmed-${i}` : "confirmed", { type: draft.run.state.kind === "image" ? "canvas_image" : "canvas_video", inputJson: JSON.stringify(body.request.input) })); draft.submissions = confirmed.map(task => ({ id: `sub-${task.id}`, taskId: task.id })); for (const task of confirmed) tasks[task.id] = task; return confirmReplyLost ? Response.json({ code: 503 }, { status: 503 }) : ok(confirmed); }
        const taskMatch = path.match(/^\/api\/tasks\/([^/]+)$/);
        if (taskMatch) { const id = taskMatch[1]; taskReads[id] = (taskReads[id] || 0) + 1; return taskReadFailure ? Response.json({ code: 503 }, { status: 503 }) : ok(tasks[id]); }
        if (path.endsWith("/retry") && path.startsWith("/api/tasks/")) {
            const id = path.split("/")[3]; retriedTaskIds.push(id);
            tasks[id] = { ...tasks[id], status: "queued", error: "", stage: "等待队列调度", updatedAt: new Date(Math.max(Date.now(), Date.parse(tasks[id].updatedAt) + 1)).toISOString() };
            return retryReplyLost ? Response.json({code: 503}, {status: 503}) : ok(tasks[id]);
        }
        if (path.endsWith("/recover-delivery")) { deliveryRecoverCount++; if (deliveryRecoverFailure) return Response.json({ code: 503, msg: "保存恢复暂不可用" }, { status: 503 }); const id = path.split("/")[3]; tasks[id] = { ...tasks[id], resultState: "MATERIALIZING", stage: "正在取回结果" }; return ok(tasks[id]); }
        if (path.endsWith("/query-provider")) {
            providerQueries++;
            const id = path.split("/")[3];
            if (providerStatus === "failed") tasks[id] = { ...tasks[id], stage: "provider_failed", canQueryProviderResult: false, errorCode: "async_failed", error: "生成任务没有完成", updatedAt: new Date(Math.max(Date.now(), Date.parse(tasks[id].updatedAt) + 1)).toISOString() };
            return ok({ task: tasks[id], providerStatus, recovered: false });
        }
        if (path.endsWith("/cancel") && path.startsWith("/api/tasks/")) { mediaCancelCount++; const id = path.split("/")[3]; tasks[id] = { ...tasks[id], status: "cancelled", providerCancelStatus: "confirmed", ...cancelTaskPatch }; return ok(tasks[id]); }
        if (path === "/api/resources" && req.method === "POST") {
            const form = await req.formData(), file = form.get("file") as File;
            const name = file.name;
            uploadedNames.push(name);
            await uploadHold;
            if (uploadFailure && name === "失败.txt") return Response.json({ code: 503, msg: "上传失败，请重试" }, { status: 503 });
            const resource = { id: "uploaded-" + name, kind: String(form.get("kind") || "file"), status: "ready", mimeType: file.type || "text/plain", size: file.size, width: Number(form.get("width")) || undefined, height: Number(form.get("height")) || undefined };
            attachmentFiles["uploaded-" + name] = { resource, content: await file.text() };
            return ok({ resource });
        }
        if (path === "/api/assets" && req.method === "GET") return ok({ assets: referenceAssets, page: 1, pageSize: 100, total: referenceAssets.length, hasMore: false });
        if (path.startsWith("/api/assets/") && req.method === "PUT") { const body = await req.json() as any; return ok({ asset: body.asset }); }
        const attachmentId = decodeURIComponent(path.split("/")[3] || ""), attachmentFile = attachmentFiles[attachmentId];
        if (path.startsWith("/api/resources/") && attachmentFile) {
            if (path.endsWith("/file")) return mediaFailure ? new Response("unavailable", { status: 503 }) : new Response(attachmentFile.content, { headers: { "content-type": String(attachmentFile.resource.mimeType) } });
            return ok({ resource: attachmentFile.resource });
        }
        if (path.startsWith("/api/resources/media")) mediaReads++;
        if (path === "/api/resources/media/playback") { playbackPrepareCount++; return ok({ resource: { id: "media", playbackStatus: "ready" } }); }
        if (path === "/api/resources/media/file") return mediaFailure ? new Response("unavailable", { status: 503 }) : videoMedia ? new Response(needsVideoCompatibility && url.searchParams.get("variant") !== "playback" ? "undecodable-original" : videoBytes, { headers: { "content-type": "video/mp4", ...(url.searchParams.get("variant") === "playback" ? { etag: '"fixture:pb"' } : {}) } }) : new Response('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#d3c4b1"/><circle cx="320" cy="180" r="90" fill="#514940"/></svg>', { headers: { "content-type": "image/svg+xml" } });
        if (path === "/api/resources/media") return metadataFailure ? Response.json({ code: 503, msg: "unavailable" }, { status: 503 }) : ok({ resource: { id: "media", provider: "local", kind: videoMedia ? "video" : "image", status: "ready", mimeType: videoMedia ? "video/mp4" : "image/svg+xml", size: videoMedia ? videoBytes.length : 220, width: 640, height: 360, ...(videoMedia ? { durationMs: 1000 } : {}) } });
        if (path === "/api/skills/favorites") return ok({ skillIds: [...favoriteSkillIds] });
        if (path === "/api/skills/favorites/import") {
            const body = await req.json() as { skillIds: string[] };
            for (const id of body.skillIds) if (availableSkills.some(skill => skill.skillId === id)) favoriteSkillIds.add(id);
            return ok({ skillIds: [...favoriteSkillIds] });
        }
        if (path.endsWith("/favorite") && req.method === "PUT") {
            const { enabled } = await req.json() as { enabled: boolean }, id = path.split("/")[3];
            if (enabled) favoriteSkillIds.add(id); else favoriteSkillIds.delete(id);
            return ok({ enabled });
        }
        if (path === "/api/skills/available") return skillsFailure ? Response.json({ code: 500, msg: "技能目录读取失败", reason: "invalid_argument" }, { status: 500 }) : ok({ skills: availableSkills });
        if (path === "/api/skills") return skillsFailure ? Response.json({ code: 500, msg: "技能目录读取失败" }, { status: 500 }) : ok({ skills: availableSkills, categories: [{value:"creative",label:"创意设计"},{value:"drama",label:"短剧影视"}], hasMore: false, totalCount: availableSkills.length });
        if (path === "/api/skills/install") { availableSkills = [...availableSkills, skillFixture("installed")]; return ok({ skill: availableSkills.at(-1) }); }
        if (path.startsWith("/api/skills/")) {
            if (path.endsWith("/files")) return ok({ files: [{ path: "SKILL.md", kind: "markdown", size: 20 }] });
            if (path.endsWith("/file")) return ok({ file: { file: { path: "SKILL.md", kind: "markdown", size: 20 }, content: "# 创作技能", binary: false } });
            return ok({ skill: availableSkills.find(skill => skill.skillId === path.split("/")[3]) });
        }
        if (path.startsWith("/api/")) return ok({ items: [] });
        const headers = new Headers({ "content-type": "text/html" });
        if (url.searchParams.has("desktop-csp")) headers.set("content-security-policy", desktopCsp);
        return new Response('<html><head><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>', { headers });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { for (const controller of streams) { try { controller.close(); } catch {} } await browser?.close(); server?.stop(true); });
async function open(width = 1280, dark = false, hasTouch = false, nativeResources = false, commonSkillIds: string[] = [], useDesktopCsp = false) { favoriteSkillIds = new Set(commonSkillIds); const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce", hasTouch }); await page.addInitScript(({ config }) => {
    (window as any).creationFixtureConfig = config;
}, { config: fixtureConfig, ids: commonSkillIds }); pageErrors.set(page, []); page.on("pageerror", error => pageErrors.get(page)!.push(error.message)); page.setDefaultTimeout(7000); const url = new URL(nativeResources ? server.url.toString().replace("localhost", "127.0.0.1") : server.url.toString()); if (dark) url.searchParams.set("dark", ""); if (useDesktopCsp) url.searchParams.set("desktop-csp", ""); await page.goto(url.href, { waitUntil: "domcontentloaded" }); await page.getByRole("heading", { name: "猫的创作", exact: true }).waitFor(); await page.getByRole("textbox", { name: "给助手的消息" }).waitFor({ state: "visible" }); await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") === "true"); return page; }
async function setCommonSkills(page: Page, ids: string[]) {
    await page.evaluate(async ids => {
        const current = await fetch("/api/skills/favorites").then(response => response.json()) as { data: { skillIds: string[] } };
        for (const id of new Set([...current.data.skillIds, ...ids])) await fetch(`/api/skills/${id}/favorite`, {
            method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: ids.includes(id) }),
        });
        dispatchEvent(new Event("vetra:skills-changed"));
    }, ids);
}
function finish(index: number, patch: Record<string, unknown> = {}) {
    const request = chatBodies[index];
    const source = request?.retryOfTurnId && history.find(turn => turn.turnId === request.retryOfTurnId);
    const record = { ...initialTurn, turnId: "t" + (index + 2), ...(source ? {userText: source.userText, logicalTurnId: source.logicalTurnId || source.turnId, retryOfTurnId: source.turnId, createdAt: source.createdAt} : {}), ...patch };
    if (source) history = history.map(turn => turn === source ? record : turn);
    streams[index].enqueue(line({ type: "turn_end", ...record })); streams[index].close();
}
// 图片 / 视频先经过一轮准备（/assistant/chat，带 generationPreparation）；准备轮次返回 ready 的生成上下文后，页面才提交 /generate。
async function finishPreparation(index: number, kind: "image" | "video", prompt: string, references: { resourceId: string; role: string; attachment: object }[] = []) {
    for (const deadline = Date.now() + 7000; streams.length <= index; await Bun.sleep(10)) if (Date.now() > deadline) throw new Error("准备轮次没有发出");
    expect(chatBodies[index].generationPreparation).toBe(kind);
    const prepared = { ...initialTurn, turnId: "t" + (index + 2), userText: prompt, reply: "", clientRequestId: chatBodies[index].clientRequestId, generationPreparation: kind, generationContext: { schemaVersion: 1, status: "ready", operation: references.length ? "reference" : "create", rawPrompt: prompt, prompt, historyRevision: "fixture", constraints: [], references } };
    history = [...history, prepared]; finish(index, prepared);
}

for (const dark of [false, true]) test(`assistant onboarding: empty models lead to configuration dark=${dark}`, async () => {
    fixtureConfig = { channels: [], textModel: "", assistantModel: "" };
    hostStatus = { available: false, reason: "model_not_configured" };
    const page = await open(dark ? 390 : 1280, dark);
    try {
        const notice = page.locator(".creation-chat-input .assistant-status-banner");
        await notice.getByText("配置模型后即可开始创作", { exact: true }).waitFor();
        expect(await page.locator(".assistant-status-banner").count()).toBe(1);
        expect(await notice.getAttribute("data-tone")).toBe("warning");
        await notice.hover();
        expect(await notice.evaluate(element => {
            const bar = element.getBoundingClientRect();
            const input = document.querySelector(".canvas-assistant-composer")!.getBoundingClientRect();
            const tabs = document.querySelector(".creation-mode-tabs")!.getBoundingClientRect();
            return bar.bottom <= tabs.top && tabs.bottom <= input.top + 1 && bar.left === input.left && bar.right === input.right;
        })).toBe(true);
        expect(await notice.getByRole("button", { name: "重试", exact: true }).count()).toBe(0);
        expect(await page.getByRole("combobox", { name: "助手模型" }).isDisabled()).toBe(true);
        expect(await page.locator(".canvas-assistant-model").textContent()).toContain("暂无可用模型");
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("你好");
        expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
        await editor.press("Enter");
        expect(await editor.innerText()).toBe("你好");
        expect(chatBodies).toHaveLength(0);
        expect(await page.locator("body").textContent()).not.toContain("默认文本模型不可用");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/assistant-empty-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        await notice.getByRole("button", { name: "去配置", exact: true }).click();
        await page.waitForFunction(() => document.querySelector("[data-creation-route]")?.textContent === "/settings?section=channels");
        expect(hostRestarts).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("assistant onboarding: a missing selection keeps the first draft at home even with a ready host", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    try {
        await page.goto(server.url + "?home");
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const send = page.getByRole("button", { name: "发送", exact: true });
        await editor.fill("你好");
        await page.evaluate(() => {
            const fixture = (window as any).creationPreferenceFixture;
            fixture.updateConfig("assistantModel", "");
            fixture.updateConfig("textModel", "");
        });
        const picker = page.locator(".canvas-assistant-model");
        await picker.getByText("请选择模型", { exact: true }).waitFor();
        expect(await send.isDisabled()).toBe(true);
        await editor.press("Enter");
        expect(await editor.innerText()).toBe("你好");
        expect(await page.locator(".creation-chat-user").count()).toBe(0);
        expect(createCount).toBe(0);
        expect(chatBodies).toHaveLength(0);
        await page.evaluate(() => (window as any).creationPreferenceFixture.updateConfig("textModel", "studio::chat-alternate"));
        await picker.getByText("默认 · chat-alternate · 创作渠道", { exact: true }).waitFor();
        expect(await send.isEnabled()).toBe(true);
        expect(await editor.innerText()).toBe("你好");
        expect(createCount).toBe(0);
        await page.evaluate(() => (window as any).creationPreferenceFixture.updateConfig("assistantModel", "gone::chat"));
        await picker.getByText("已选模型不可用，请重新选择", { exact: true }).waitFor();
        expect(await send.isDisabled()).toBe(true);
        await editor.press("Enter");
        expect(await editor.innerText()).toBe("你好");
        expect(createCount).toBe(0);
        expect(chatBodies).toHaveLength(0);
    } finally { await page.close(); }
});

test("创作首页模式切换、输入区与小屏边界", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url + "?home&dark");
        const composer = page.locator(".creation-chat.is-home .canvas-assistant-composer-chat");
        await composer.waitFor();
        expect((await composer.boundingBox())!.width).toBe(880);
        expect((await composer.boundingBox())!.height).toBe(152);
        const tabs = page.locator(".creation-mode-tabs");
        expect((await tabs.boundingBox())!.height).toBe(38);
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/home-dark.png", animations: "disabled" });
        await page.setViewportSize({ width: 390, height: 844 });
        await tabs.getByRole("tab", { name: /图片/ }).click();
        expect(await composer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/home-narrow.png", animations: "disabled" });
    } finally { await page.close(); }
});

test("assistant onboarding: first send uses the visible default without saving an override", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    try {
        const model = "global:deepseek-v4.1-flash";
        const channel = { id: "studio", name: "Workbuddy", apiKey: "fixture", models: [model], modelProfiles: [{ model, capability: "text", protocol: "chat-completion" }] };
        hostStatus = { available: true, model: { channelId: channel.id, id: model } };
        await page.addInitScript(config => { (window as any).creationFixtureConfig = config; }, { assistantModel: "", textModel: `studio::${model}`, channels: [channel] });
        await page.goto(server.url + "?home&dark");
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("你好");
        const selected = page.locator(".canvas-assistant-model .ant-select-content");
        const label = `默认 · ${model} · ${channel.name}`;
        expect(await selected.textContent()).toBe(label);
        const request = page.waitForRequest("**/api/assistant/chat");
        await editor.press("Enter");
        await request;
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(createCount).toBe(1);
        expect(chatBodies).toHaveLength(1);
        expect(chatBodies[0].message).toBe("你好");
        expect(await page.evaluate(() => (window as any).creationPreferenceFixture.config().assistantModel)).toBe("");
        finish(0, { userText: "你好", reply: "你好！" });
        await page.getByText("你好！", { exact: true }).waitFor();
        expect(await selected.textContent()).toBe(label);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/assistant-default-dark.png", animations: "disabled" });
        expect(await selected.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
    } finally { await page.close(); }
});

test("assistant onboarding: switching model while creating the conversation restores the original draft", async () => {
    let releaseCreate!: () => void;
    createHold = new Promise(resolve => { releaseCreate = resolve; });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    try {
        await page.goto(server.url + "?home");
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("请保留首条消息");
        const creating = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/api/creation-conversations"));
        await editor.press("Enter");
        await creating;
        await page.evaluate(() => (window as any).creationPreferenceFixture.updateConfig("assistantModel", "studio::chat-alternate"));
        releaseCreate();
        await page.getByText("助手模型已变更，请确认模型后重新发送", { exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.textContent === "请保留首条消息");
        expect(createCount).toBe(1);
        expect(chatBodies).toHaveLength(0);
        expect(await page.locator(".creation-chat-user").count()).toBe(0);
    } finally { releaseCreate(); await page.close(); }
});

test("assistant onboarding: a different host channel blocks dispatch and restores the draft", async () => {
    hostStatus = { available: true, model: { channelId: "other", id: "chat" } };
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("先保留这句话");
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.getByText("助手模型已变更，请确认模型后重新发送", { exact: true }).waitFor();
        expect(await editor.innerText()).toBe("先保留这句话");
        expect(chatBodies).toHaveLength(0);
    } finally { await page.close(); }
});

test("assistant onboarding: connection failure retries the host and preserves input", async () => {
    hostStatus = { available: false, reason: "host_unreachable" };
    const page = await open();
    try {
        const notice = page.locator(".creation-chat-input .assistant-status-banner");
        await notice.getByText("助手连接失败，请重试", { exact: true }).waitFor();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("先保留我的创作想法");
        expect(await notice.getAttribute("data-tone")).toBe("error");
        await notice.getByRole("button", { name: "重试", exact: true }).click();
        await notice.waitFor({ state: "hidden" });
        expect(hostRestarts).toBe(1);
        expect(await editor.innerText()).toBe("先保留我的创作想法");
        expect(chatBodies).toHaveLength(0);
        await page.waitForFunction(() => !document.querySelector(".assistant-status-banner"));
    } finally { await page.close(); }
});

test("assistant onboarding: starting automatically becomes ready without a retry button", async () => {
    hostStatus = { available: false, reason: "host_starting" };
    const page = await browser.newPage();
    try {
        await page.goto(server.url + "?home");
        const notice = page.locator(".creation-chat-input .assistant-status-banner");
        await notice.getByText("助手正在启动…", { exact: true }).waitFor();
        expect(await notice.getByRole("button", { name: "重试", exact: true }).count()).toBe(0);
        hostStatus = { available: true };
        await notice.waitFor({ state: "hidden" });
        expect(hostRestarts).toBe(0);
    } finally { await page.close(); }
});

test("assistant connection: slow startup survives the ordinary API timeout and serializes focus checks", async () => {
    const page = await browser.newPage();
    let reads = 0;
    try {
        const started = page.waitForRequest("**/api/assistant/status");
        const ready = page.waitForResponse("**/api/assistant/status");
        await page.route("**/api/assistant/status", async route => {
            reads++;
            await new Promise(resolve => setTimeout(resolve, 4600));
            await route.fulfill({ json: { code: 0, data: { available: true } } });
        });
        await page.goto(server.url + "?home");
        await started;
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("慢启动时保留输入");
        await page.evaluate(() => { for (let i = 0; i < 5; i++) dispatchEvent(new Event("focus")); });
        await new Promise(resolve => setTimeout(resolve, 4200));
        expect(await page.getByText("助手连接失败，请重试", { exact: true }).count()).toBe(0);
        await ready;
        expect(reads).toBe(1);
        expect(hostRestarts).toBe(0);
        expect(chatBodies).toHaveLength(0);
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).innerText()).toBe("慢启动时保留输入");
    } finally { await page.close(); }
});

test("assistant connection: a transient failure during use recovers without restart", async () => {
    const page = await browser.newPage();
    let reads = 0;
    try {
        await page.route("**/api/assistant/status", route => {
            reads++;
            return reads === 2
                ? route.fulfill({ status: 503, json: { code: 503, reason: "host_unreachable" } })
                : route.fulfill({ json: { code: 0, data: { available: true } } });
        });
        const ready = page.waitForResponse("**/api/assistant/status");
        await page.goto(server.url + "?home");
        await ready;
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("继续保留创作内容");
        await page.evaluate(() => dispatchEvent(new Event("focus")));
        const notice = page.locator(".creation-chat-input .assistant-status-banner");
        await notice.getByText("助手连接失败，请重试", { exact: true }).waitFor();
        await notice.waitFor({ state: "hidden" });
        expect(reads).toBe(3);
        expect(hostRestarts).toBe(0);
        expect(chatBodies).toHaveLength(0);
        expect(await editor.innerText()).toBe("继续保留创作内容");
    } finally { await page.close(); }
});

test("assistant connection: initial history failure automatically recovers read access", async () => {
    const page = await browser.newPage();
    let reads = 0;
    try {
        await page.route("**/api/assistant/history?*", route => {
            reads++;
            return reads === 1
                ? route.fulfill({ status: 503, json: { code: 503, reason: "host_unreachable" } })
                : route.fulfill({ json: { code: 0, data: { sessionId: "s1", turns: [initialTurn] } } });
        });
        await page.goto(server.url.toString());
        await page.getByText(initialTurn.reply, { exact: true }).waitFor({ timeout: 12000 });
        expect(reads).toBe(2);
        expect(hostRestarts).toBe(0);
        expect(chatBodies).toHaveLength(0);
    } finally { await page.close(); }
});

test("assistant onboarding: invalid skill data is reported in the slash menu, not the composer, and can recover", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    try {
        await page.route("**/api/skills/favorites", route => route.fulfill({ json: { code: 0, data: {} } }));
        const failed = page.waitForResponse("**/api/skills/favorites");
        await page.goto(server.url + "?home");
        await failed;
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("保留创作想法");
        // 技能是次要能力：还没打开技能入口时，输入卡片里不出现读取失败。
        expect(await page.getByText("技能读取失败，请重试", { exact: true }).count()).toBe(0);
        await editor.press("Control+End"); await page.keyboard.insertText(" /");
        const error = page.locator(".canvas-resource-mention-empty").filter({ hasText: "技能读取失败，请重试" });
        await error.waitFor();
        expect(await page.locator("body").textContent()).not.toContain("Cannot read properties");
        await page.unroute("**/api/skills/favorites");
        await error.getByRole("button", { name: "重试", exact: true }).click();
        await error.waitFor({ state: "hidden" });
        expect(await editor.innerText()).toContain("保留创作想法");
    } finally { await page.close(); }
});

test("assistant onboarding: changing the model refreshes a stale configuration notice", async () => {
    hostStatus = { available: false, reason: "model_not_configured" };
    const page = await open();
    try {
        const notice = page.locator(".creation-chat-input .assistant-status-banner");
        await notice.getByText("配置模型后即可开始创作", { exact: true }).waitFor();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("保留草稿");
        expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
        hostStatus = { available: true };
        await page.getByRole("combobox", { name: "助手模型" }).click();
        await page.locator(".ant-cascader-menu").first().getByText("创作渠道", { exact: true }).click();
        await page.locator(".ant-cascader-menu").last().getByText("chat-alternate", { exact: true }).click();
        await notice.waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-model")?.textContent?.includes("chat-alternate"));
        expect(await editor.innerText()).toBe("保留草稿");
        expect(await page.getByRole("button", { name: "发送", exact: true }).isEnabled()).toBe(true);
        expect(chatBodies).toHaveLength(0);
        expect(savedModelConfig.assistantModel).toBe("studio::chat-alternate");
    } finally { await page.close(); }
});

for (const failureSummary of [
    { reason: "模型服务暂时不可用", action: "请稍后重试" },
    { reason: "提示词或参考素材未通过内容安全审核", action: "请调整提示词或参考素材后重新生成" },
]) for (const dark of [false, true]) test(`text failure summary: live reply and reloaded history show the log reason and action ${failureSummary.reason} dark=${dark}`, async () => {
    const page = await open(1280, dark);
    try {
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("你好");
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.waitForFunction(() => document.querySelector(".assistant-process") !== null);
        expect(streams).toHaveLength(1);
        finish(0, { reply: "", error: "raw provider error", errorReason: "model_error", failureSummary });
        const failure = page.locator(".creation-failure");
        await failure.getByText(failureSummary.reason, { exact: true }).waitFor();
        expect(await failure.innerText()).toContain(failureSummary.action);
        expect(await failure.innerText()).not.toContain("模型没有完成回复");
        expect(await failure.innerText()).not.toContain("raw provider error");
        expect(await failure.getByRole("alert").innerText()).toContain(failureSummary.reason);
        expect(await failure.getByRole("alert").innerText()).toContain(failureSummary.action);
        expect(await failure.locator(".creation-failure-record").count()).toBe(0);
        expect(await page.locator(".assistant-status-banner").count()).toBe(0);
        expect(await failure.getByRole("button", { name: "重新生成", exact: true }).isEnabled()).toBe(true);
        expect(await failure.getByRole("button", { name: "查看详情", exact: true }).isEnabled()).toBe(true);
        history = [{ ...initialTurn, turnId: "t2", reply: "", error: "raw provider error", errorReason: "model_error", failureSummary }];
        await page.reload();
        await page.locator(".creation-failure").getByText(failureSummary.reason, { exact: true }).waitFor();
        expect(await page.locator(".creation-failure").innerText()).toContain(failureSummary.action);
        const colors = await failure.getByText(failureSummary.reason, { exact: true }).evaluate(element => {
            const probe = document.createElement("span");
            probe.style.color = "var(--status-error)"; element.append(probe);
            const actual = getComputedStyle(element).color, expected = getComputedStyle(probe).color;
            const action = getComputedStyle(element.parentElement!.querySelector(".creation-failure-message")!).color;
            probe.remove(); return { actual, expected, action };
        });
        expect(colors.actual).toBe(colors.expected);
        expect(colors.action).toBe(colors.expected);
        const line = await failure.evaluate(element => {
            const alert = element.querySelector('[role="alert"]')!.getBoundingClientRect();
            const actions = element.querySelector('[aria-label="错误操作"]')!.getBoundingClientRect();
            return { alertBottom: alert.bottom, actionsTop: actions.top };
        });
        expect(line.actionsTop).toBeGreaterThanOrEqual(line.alertBottom);
        expect(await page.locator(".assistant-status-banner").count()).toBe(0);
        await failure.getByRole("button", { name: "查看详情", exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "复制排查信息", exact: true }).waitFor();
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`creation references: @ only lists materials while skill library stays in its management entry dark=${dark}`, async () => {
    availableSkills = Array.from({ length: 33 }, (_, index) => skillFixture(`library${index}`));
    const page = await open(dark ? 390 : 1280, dark);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("@");
        const mentions = page.locator(".canvas-resource-mention-menu");
        await mentions.getByText("先从电脑或资产库添加素材，再用 @ 引用", { exact: true }).waitFor();
        expect(await mentions.locator(".canvas-resource-mention-item").count()).toBe(0);
        await editor.press("Enter");
        expect(chatBodies).toHaveLength(0);
        await mentions.getByRole("textbox", { name: "搜索已添加素材" }).fill("创作技能library0");
        await mentions.getByText("没有匹配的引用", { exact: true }).waitFor();
        await mentions.getByRole("textbox", { name: "搜索已添加素材" }).press("Escape");
        await mentions.waitFor({ state: "hidden" });
        await page.locator(".canvas-assistant-composer-tools").getByRole("button", { name: "打开技能库", exact: true }).click();
        const menu = page.getByRole("dialog", { name: /^技能库(?:\s|$)/u });
        await menu.getByRole("button", { name: "创作技能library0", exact: true }).waitFor();
        await menu.getByRole("group", { name: "技能筛选" }).getByRole("button", { name: "常用", exact: true }).click();
        await menu.getByText("还没有常用技能", { exact: true }).waitFor();
        await menu.getByRole("button", { name: "关闭技能库" }).click();
        await menu.waitFor({ state: "hidden" });
        await editor.fill(""); await editor.fill("@");
        expect(await mentions.getByRole("button", { name: "打开技能库", exact: true }).count()).toBe(0);
        expect(await page.locator("[data-creation-route]").textContent()).toContain("/create");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: slash adds structured skill context while @ stays material-only", async () => {
    availableSkills = [skillFixture("story")];
    const page = await open(1280);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("1 /");
        await page.locator(".canvas-resource-mention-menu").waitFor();
        await page.locator(".canvas-resource-mention-section h4").filter({ hasText: "创意设计" }).waitFor();
        expect(await page.locator(".canvas-resource-mention-section h4").innerText()).toContain("创意设计");
        expect(await page.getByRole("textbox", { name: "搜索本地技能" }).getAttribute("placeholder")).toBe("搜索本地技能");
        expect(await page.locator(".canvas-resource-mention-menu").getByRole("button", { name: "添加素材", exact: true }).count()).toBe(0);
        expect(await page.locator(".canvas-resource-mention-menu .creation-mention-actions").count()).toBe(0);
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能story" }).waitFor();
        const storySkill = page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能story" });
        await storySkill.waitFor();
        await editor.press("ArrowDown");
        await editor.press("Enter");
        expect(await editor.locator(".canvas-resource-inline-mention.is-skill").count()).toBe(1);
        expect(await editor.textContent()).toContain("1 ✦创作技能story");
        await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能story" }).waitFor();
        expect(chatBodies).toHaveLength(0);
        await editor.press("Control+End"); await page.keyboard.insertText("这个技能干嘛的");
        const inlineLayout = await editor.evaluate(element => {
            const chip = element.querySelector(".canvas-resource-inline-mention.is-skill")!;
            const before = document.createRange(); before.selectNodeContents(element.firstChild!);
            const after = document.createRange(); after.selectNodeContents(element.lastChild!);
            const bounds = chip.getBoundingClientRect(), first = before.getBoundingClientRect(), last = after.getBoundingClientRect();
            return { before: first.bottom > bounds.top && first.top < bounds.bottom, after: last.bottom > bounds.top && last.top < bounds.bottom };
        });
        expect(inlineLayout).toEqual({ before: true, after: true });
        if (process.env.CREATION_SKILL_SCREENSHOTS) {
            if (!existsSync("../.local/cache/skill-chip-preview")) mkdirSync("../.local/cache/skill-chip-preview", { recursive: true });
            await page.locator(".creation-chat-input").screenshot({ path: "../.local/cache/skill-chip-preview/input-inline.png" });
        }
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.waitForResponse(
            (response) => response.url().endsWith("/assistant/chat") && response.status() === 200,
        );
        await page.waitForFunction(() => !document.querySelector('[aria-label="给助手的消息"]')?.textContent?.trim());
        expect(chatBodies[0].skills).toEqual([{ skillId: "story", versionId: "version-1", contentHash: "a".repeat(64) }]);
        expect(chatBodies[0].message).toBe("1 @[skill:story] 这个技能干嘛的");
        expect(await page.locator(".creation-chat-user").last().locator(".assistant-skill-chip").count()).toBe(1);
        const receipt = { ...availableSkills[0], source: "selected", turnId: "t2" };
        finish(0, { userText: chatBodies[0].message, skills: [receipt], loadedSkills: [receipt], reply: "已完成剧本" });
        await page.locator(".creation-chat-answer .assistant-process-head").filter({ hasText: "已完成" }).waitFor();
        expect(await page.locator(".creation-chat-user").last().textContent()).toBe("1 ✦创作技能story 这个技能干嘛的");
        expect(await page.locator(".creation-chat-user-group > .assistant-skills").count()).toBe(0);
        if (process.env.CREATION_SKILL_SCREENSHOTS) {
            if (!existsSync("../.local/cache/skill-chip-preview")) mkdirSync("../.local/cache/skill-chip-preview", { recursive: true });
            await page.locator(".creation-chat-user").last().screenshot({ path: "../.local/cache/skill-chip-preview/message.png" });
        }
        expect(await page.locator(".creation-chat-user").last().innerText()).not.toContain("@[skill:");
        expect(await editor.locator(".canvas-resource-inline-mention").count()).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: empty slash menu excludes material actions while @ retains them", async () => {
    availableSkills = [];
    const page = await open(1280, true);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const menu = page.locator(".canvas-resource-mention-menu");
        await editor.fill("/");
        await menu.getByText("还没有已安装的本地技能", { exact: true }).waitFor();
        expect(await menu.getByRole("textbox", { name: "搜索本地技能" }).count()).toBe(1);
        expect(await menu.getByRole("button", { name: "添加素材", exact: true }).count()).toBe(0);
        expect(await menu.locator(".creation-mention-actions").count()).toBe(0);
        expect(await menu.getByRole("group", { name: "引用来源" }).count()).toBe(0);
        await editor.press("Escape");
        await editor.fill("@");
        await menu.getByRole("button", { name: "添加素材", exact: true }).waitFor();
        expect(await menu.getByRole("textbox", { name: "搜索已添加素材" }).count()).toBe(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: selected skills remain independent from @ material references", async () => {
    availableSkills = [skillFixture("own"), { ...skillFixture("system"), sourceType: "builtin", isOwner: false }, skillFixture("favorite")];
    const page = await open(1280, false, false, false, ["favorite"]);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.waitFor();
        await page.locator(".canvas-assistant-composer-tools").getByRole("button", { name: "打开技能库", exact: true }).click();
        const menu = page.getByRole("dialog", { name: /^技能库(?:\s|$)/u });
        await menu.getByRole("button", { name: "创作技能favorite", exact: true }).waitFor();
        expect(await menu.locator(".vetra-skill-card").count()).toBe(3);
        await menu.getByRole("group", { name: "技能筛选" }).getByRole("button", { name: "常用", exact: true }).click();
        expect(await menu.locator(".vetra-skill-card").count()).toBe(1);
        expect(await menu.getByRole("button", { name: /^使用技能 / }).count()).toBe(0);
        expect(await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").count()).toBe(0);
        await menu.getByRole("button", { name: "关闭技能库" }).click(); await menu.waitFor({ state: "hidden" });
        await editor.fill("/favorite");
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能favorite" }).click();
        await page.getByRole("button", { name: "打开技能库", exact: true }).click(); await menu.waitFor();
        await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能favorite" }).waitFor();
        await menu.getByRole("button", { name: "关闭技能库" }).click();
        await menu.waitFor({ state: "hidden" });
        await editor.press("Control+End"); await page.keyboard.insertText(" @");
        await page.locator(".canvas-resource-mention-menu").waitFor();
        expect(await page.locator(".canvas-resource-mention-section h4 span").count()).toBe(0);
        expect(await page.locator(".canvas-resource-mention-menu").getByLabel("常用技能", { exact: true }).count()).toBe(0);
        await page.getByRole("textbox", { name: "搜索已添加素材" }).fill("创作技能own");
        await page.getByText("没有匹配的引用", { exact: true }).waitFor();
        expect(await page.locator(".canvas-resource-mention-item").count()).toBe(0);
        await page.getByRole("textbox", { name: "搜索已添加素材" }).fill("");
        await editor.press("Escape");
        await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能favorite" }).waitFor();
        await setCommonSkills(page, []);
        expect(await editor.innerText()).toContain("创作技能favorite");
        await page.locator(".canvas-assistant-composer-tools").getByRole("button", { name: "打开技能库", exact: true }).click();
        await menu.waitFor();
        await menu.getByRole("group", { name: "技能筛选" }).getByRole("button", { name: "常用", exact: true }).click();
        await menu.getByText("还没有常用技能", { exact: true }).waitFor();
        expect(await menu.locator(".vetra-skill-card").count()).toBe(0);
        await menu.getByRole("button", { name: "关闭技能库" }).click();
        await menu.waitFor({ state: "hidden" });
        await page.waitForTimeout(500);
        await page.reload();
        await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能favorite" }).waitFor();
        await editor.press("Control+End"); await page.keyboard.insertText(" @");
        await page.locator(".canvas-resource-mention-menu").waitFor();
        expect(await page.locator(".canvas-resource-mention-item").count()).toBe(0);
        await editor.press("Escape");
        await editor.fill("");
        expect(await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能favorite" }).count()).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: library search import and nested dialogs preserve the conversation", async () => {
    skillsFailure = true;
    const receipt = { ...skillFixture("old"), source: "tool", turnId: "t1" };
    loadedSkills = [receipt]; history = [{ ...initialTurn, loadedSkills: [receipt] }];
    const page = await open(390, true, false, false, ["new"]);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("保留草稿");
        await page.getByRole("button", { name: "打开技能库", exact: true }).click();
        const library = page.getByRole("dialog", { name: /^技能库(?:\s|$)/u });
        await library.getByRole("button", { name: "重新加载", exact: true }).waitFor();
        skillsFailure = false; availableSkills = [skillFixture("new")];
        await library.getByRole("button", { name: "重新加载", exact: true }).click();
        await library.getByRole("button", { name: "搜索技能", exact: true }).click();
        await library.getByRole("textbox", { name: "搜索技能", exact: true }).fill("分镜用途new");
        await library.getByRole("button", { name: "创作技能new", exact: true }).waitFor();
        await library.getByRole("button", { name: "导入技能", exact: true }).click();
        const install = page.getByRole("dialog", { name: /^导入技能(?:\s|$)/u });
        await install.waitFor();
        await install.getByRole("button", { name: /取\s*消/ }).click();
        await install.waitFor({ state: "hidden" });
        expect(await library.isVisible()).toBe(true);
        await library.getByRole("button", { name: "导入技能", exact: true }).click();
        await install.locator('input[type="file"]').setInputFiles({ name: "SKILL.md", mimeType: "text/markdown", buffer: Buffer.from("# 测试技能") });
        await install.getByRole("button", { name: "导入技能", exact: true }).click();
        await install.waitFor({ state: "hidden" });
        const detail = page.locator('.skill-package-modal');
        await detail.locator(".app-dialog-title").filter({ hasText: "创作技能installed" }).waitFor();
        await page.keyboard.press("Escape"); await detail.waitFor({ state: "hidden" });
        expect(await library.isVisible()).toBe(true);
        await library.getByRole("button", { name: "创作技能installed", exact: true }).waitFor();
        expect(await library.getByRole("button", { name: /^使用技能 / }).count()).toBe(0);
        expect(await library.isVisible()).toBe(true);
        await library.getByRole("button", { name: "关闭技能库", exact: true }).click();
        await library.waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "给助手的消息");
        expect(await editor.innerText()).toContain("保留草稿");
        expect(await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").count()).toBe(0);
        await editor.fill("保留草稿 /installed");
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能installed" }).click();
        expect(await editor.locator(".canvas-resource-inline-mention.is-skill").count()).toBe(1);
        await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能installed" }).waitFor();
        const process = page.locator(".creation-chat-answer .assistant-process").first();
        await process.locator(".assistant-process-head").click();
        expect(await process.innerText()).toContain("创作技能old");
        expect(await page.locator("[data-creation-route]").textContent()).toContain("/create");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: favorites save on the server and failed writes retain the star", async () => {
    availableSkills = [skillFixture("saved")];
    const page = await open();
    try {
        await page.getByRole("button", { name: "打开技能库", exact: true }).click();
        const library = page.getByRole("dialog", { name: /^技能库(?:\s|$)/u });
        await library.getByRole("button", { name: "加入常用：创作技能saved", exact: true }).click();
        await library.getByRole("button", { name: "移出常用：创作技能saved", exact: true }).waitFor();
        expect([...favoriteSkillIds]).toEqual(["saved"]);
        await page.reload();
        await page.getByRole("button", { name: "打开技能库", exact: true }).click();
        const selected = library.getByRole("button", { name: "移出常用：创作技能saved", exact: true });
        await selected.waitFor();
        await page.route("**/api/skills/saved/favorite", route => route.fulfill({ status: 500, json: { code: 500, msg: "常用技能未保存", reason: "internal_error" } }));
        await selected.click();
        await page.getByText("常用技能未保存", { exact: true }).waitFor();
        expect(await selected.getAttribute("aria-pressed")).toBe("true");
        expect([...favoriteSkillIds]).toEqual(["saved"]);
        await page.unroute("**/api/skills/saved/favorite");
        await selected.click();
        await library.getByRole("button", { name: "加入常用：创作技能saved", exact: true }).waitFor();
        expect([...favoriteSkillIds]).toEqual([]);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: library management leaves request selection to slash", async () => {
    availableSkills = [skillFixture("story"), skillFixture("extra")];
    const page = await open(1280);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("前文后文");
        await page.getByRole("button", { name: "打开技能库", exact: true }).click();
        const library = page.getByRole("dialog", { name: /^技能库(?:\s|$)/u });
        await library.getByRole("button", { name: "创作技能story", exact: true }).waitFor();
        expect(await library.getByRole("button", { name: /^使用技能 / }).count()).toBe(0);
        expect(await library.isVisible()).toBe(true);
        await library.getByRole("button", { name: "关闭技能库", exact: true }).click();
        await library.waitFor({ state: "hidden" });
        expect(await editor.innerText()).toBe("前文后文");
        expect(await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").count()).toBe(0);
        await editor.fill("前文后文 /story");
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能story" }).click();
        expect(await editor.textContent()).toContain("前文后文 ✦创作技能story");
        await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能story" }).waitFor();
        await page.getByRole("button", { name: "打开技能库", exact: true }).click();
        expect(await library.getByRole("button", { name: /^使用技能 / }).count()).toBe(0);
        await library.getByRole("button", { name: "关闭技能库" }).click(); await library.waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "给助手的消息");
        await editor.press("Control+End"); await page.keyboard.insertText("/");
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能extra" }).click();
        await library.waitFor({ state: "hidden" });
        expect(await editor.textContent()).toContain("✦创作技能extra");
        expect(await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").count()).toBe(2);
        await editor.press("Control+End"); await page.keyboard.insertText("后续要求");
        await page.getByRole("button", { name: "发送", exact: true }).click(); await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies[0].skills).toHaveLength(2); expect(chatBodies[0].message).toBe("前文后文 @[skill:story] @[skill:extra] 后续要求");
        finish(0, { userText: chatBodies[0].message, skills: chatBodies[0].skills });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`creation skills: colored chips stay compact and removable dark=${dark}`, async () => {
    const longName = "长名称技能".repeat(30);
    availableSkills = [skillFixture("a"), { ...skillFixture("b"), skillName: longName }];
    const page = await open(dark ? 390 : 1280, dark);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        for (const name of ["创作技能a", longName]) {
            await editor.press("Control+End"); await page.keyboard.insertText("/");
            await page.locator(".canvas-resource-mention-item").filter({ hasText: name }).click();
        }
        const group = editor;
        const chips = group.locator(".canvas-resource-inline-mention.is-skill");
        expect(await chips.count()).toBe(2);
        expect(await group.locator(".assistant-skills-label").count()).toBe(0);
        expect(await chips.locator(".canvas-resource-inline-label").allTextContents()).toEqual(["创作技能a", longName]);
        expect(await chips.first().getAttribute("title")).toContain("创作技能a");
        const longLabel = chips.last().locator(".canvas-resource-inline-label");
        expect(await longLabel.evaluate(element => getComputedStyle(element).textOverflow)).toBe("ellipsis");
        expect(await longLabel.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
        const styles = await chips.evaluateAll(elements => elements.map(element => {
            const style = getComputedStyle(element);
            return { color: style.color, background: style.backgroundColor, borderWidth: style.borderTopWidth, radius: style.borderTopLeftRadius, width: element.getBoundingClientRect().width, parentWidth: element.parentElement!.getBoundingClientRect().width };
        }));
        expect(styles[0].color).not.toBe(styles[1].color);
        for (const style of styles) {
            expect(style.background).toBe("rgba(0, 0, 0, 0)");
            expect(style.borderWidth).toBe("1px");
            expect(parseFloat(style.radius)).toBeLessThanOrEqual(6);
            expect(style.width).toBeLessThanOrEqual(style.parentWidth + 1);
        }
        if (process.env.CREATION_SKILL_SCREENSHOTS) {
            if (!existsSync("../.local/cache/skill-chip-preview")) mkdirSync("../.local/cache/skill-chip-preview", { recursive: true });
            await page.locator(".creation-chat-input").screenshot({ path: `../.local/cache/skill-chip-preview/${dark ? "dark" : "light"}.png` });
        }
        await editor.press("Control+End");
        await editor.press("Backspace");
        expect(await chips.count()).toBe(1);
        expect(await chips.locator(".canvas-resource-inline-label").innerText()).toBe("创作技能a");
        await editor.fill(""); expect(await chips.count()).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: slash menu groups skills by category", async () => {
    availableSkills = [skillFixture("first"), { ...skillFixture("drama"), tag: "drama" }, skillFixture("last")];
    const page = await open(1280, true);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("/");
        const slash = page.locator(".canvas-resource-mention-menu");
        await slash.locator(".canvas-resource-mention-item").nth(2).waitFor();
        expect(await slash.locator("h4 span").allTextContents()).toEqual(["创意设计", "短剧影视"]);
        expect(await slash.locator(".canvas-resource-mention-item strong").allTextContents()).toEqual(["创作技能first", "创作技能last", "创作技能drama"]);
        await slash.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能last" }).click();
        expect(await editor.textContent()).toContain("✦创作技能last");
        await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能last" }).waitFor();
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`creation skills: material shortcut opens computer selection and footer icons expose tooltips dark=${dark}`, async () => {
    const page = await open(1280, dark);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("保留正文 @");
        const mentions = page.locator(".canvas-resource-mention-menu");
        await mentions.getByRole("button", { name: "添加素材", exact: true }).click();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "从电脑选择文件", exact: true }).click();
        await (await chooser).setFiles({ name: "参考.txt", mimeType: "text/plain", buffer: Buffer.from("窗边的猫") });
        await page.locator(".canvas-assistant-composer .assistant-attachments-compact").getByRole("button", { name: "移除 参考.txt", exact: true }).waitFor();
        expect(await mentions.isVisible()).toBe(false);
        expect(await editor.innerText()).toContain("保留正文");
        expect(await editor.innerText()).not.toMatch(/@\s*$/);
        await editor.press("Control+End"); await page.keyboard.insertText(" @");
        await mentions.waitFor();
        await mentions.getByRole("button", { name: "添加素材", exact: true }).click();
        await page.getByRole("menuitem", { name: "从资产库添加素材", exact: true }).click();
        await page.getByRole("dialog", { name: "资产库", exact: true }).waitFor();
        await page.getByRole("button", { name: "关闭资产库", exact: true }).click();
        await page.waitForFunction(() => !document.querySelector('.canvas-resource-mention-menu'));
        expect(await editor.innerText()).toContain("保留正文");
        expect(await editor.innerText()).not.toMatch(/@\s*$/);
        const footer = page.locator(".canvas-assistant-composer-footer");
        for (const name of ["添加素材", "打开技能库", "发送"]) {
            await footer.getByRole("button", { name, exact: true }).hover();
            await page.getByRole("tooltip", { name, exact: true }).waitFor();
            await editor.hover();
        }
        await chooseMode(page, "image");
        expect(await footer.getByRole("button", { name: /^图片参数 / }).getAttribute("title")).toBe("生成设置");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`视频模式与模型同底色，帧位在提示词上方且可交换 dark=${dark}`, async () => {
    fixtureConfig = { channels: [{ id: "studio", name: "创作渠道", baseUrl: "https://fixture.example", apiKey: "fixture", models: ["chat", "video"], modelProfiles: [
        { model: "chat", capability: "text", protocol: "chat-completion" },
        { model: "video", capability: "video", protocol: "full-video" },
    ] }] };
    const page = await open(1280, dark);
    try {
        await chooseMode(page, "video");
        const trigger = page.locator(".video-mode-trigger");
        const selectMode = async (name: string) => {
            await trigger.click();
            await page.getByRole("group", { name: "视频生成模式" }).getByRole("button", { name, exact: true }).click();
        };
        await selectMode("首尾帧");
        await page.mouse.move(0, 0);
        await page.getByRole("button", { name: "添加尾帧" }).waitFor();
        const layout = await page.evaluate(() => {
            const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
            const bg = (selector: string) => getComputedStyle(document.querySelector(selector)!).backgroundColor;
            return {
                mode: bg(".video-mode-trigger"), model: bg(".creation-media-model"),
                tops: [".video-mode-trigger", ".creation-media-model", ".creation-parameter-trigger"].map(selector => rect(selector).top),
                above: rect(".video-frame-pair").bottom <= rect('[aria-label="给助手的消息"]').top,
            };
        });
        expect(layout.mode).toBe(layout.model);
        expect(layout.mode).not.toBe("rgba(0, 0, 0, 0)");
        expect(new Set(layout.tops).size).toBe(1);
        expect(layout.above).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.locator(".canvas-assistant-composer").screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/video-frames-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        await page.getByRole("button", { name: "添加尾帧" }).click();
        await page.getByRole("menuitem", { name: "从资产库选择" }).click();
        await page.getByRole("button", { name: "选择人物参考" }).click();
        await page.getByRole("button", { name: "预览尾帧 人物参考" }).waitFor();
        await page.getByRole("menuitem", { name: "从资产库选择" }).waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "添加首帧" }).click();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "从本地上传" }).click();
        await (await chooser).setFiles({ name: "frame.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="25"/></svg>') });
        await page.getByRole("button", { name: "预览首帧 frame.svg" }).waitFor();
        expect(await page.locator(".creation-input-attachments .assistant-attachment-simple").count()).toBe(0);
        await page.getByRole("button", { name: "交换首尾帧" }).click();
        await page.getByRole("button", { name: "预览首帧 人物参考" }).waitFor();
        await selectMode("全能参考");
        expect(await page.locator(".video-reference-label").allTextContents()).toEqual(["图片1", "图片2"]);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) for (const kind of ["image", "video"] as const) test(`creation materials: ${kind} mention shortcut exposes both sources dark=${dark}`, async () => {
    const page = await open(1280, dark);
    try {
        await chooseMode(page, kind);
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("保留正文 @");
        const mentions = page.locator(".canvas-resource-mention-menu");
        const openMaterials = async () => {
            await mentions.getByRole("button", { name: "添加素材", exact: true }).click();
            for (const name of ["从电脑选择文件", "从资产库添加素材"]) {
                const item = page.getByRole("menuitem", { name, exact: true });
                await item.waitFor();
                expect(await item.evaluate(element => {
                    const rect = element.getBoundingClientRect();
                    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
                })).toBe(true);
            }
        };
        await openMaterials();
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/material-shortcut-${kind}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "从电脑选择文件", exact: true }).click();
        await (await chooser).setFiles([]);
        expect(await mentions.isVisible()).toBe(false);
        expect(await editor.innerText()).toContain("保留正文");
        expect(await editor.innerText()).not.toMatch(/@\s*$/);
        await editor.press("Control+End"); await page.keyboard.insertText(" @");
        await openMaterials();
        await page.getByRole("menuitem", { name: "从资产库添加素材", exact: true }).click();
        await page.getByRole("dialog", { name: "资产库", exact: true }).getByRole("button", { name: "选择人物参考", exact: true }).click();
        const attachments = page.locator(".canvas-assistant-composer .assistant-attachments-compact");
        if (kind === "video") await attachments.getByRole("button", { name: "预览首帧 人物参考", exact: true }).waitFor();
        await attachments.getByRole("button", { name: kind === "video" ? "移除首帧" : "移除 人物参考", exact: true }).waitFor();
        expect(await mentions.isVisible()).toBe(false);
        expect(await editor.innerText()).toContain("保留正文");
        expect(await editor.innerText()).not.toMatch(/@\s*$/);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`creation skills: ${kind} slash selects skills and submits them with generation preparation`, async () => {
    availableSkills = [skillFixture("story")];
    const page = await open(1280);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await chooseMode(page, kind);
        expect(await page.getByRole("button", { name: "打开技能库", exact: true }).count()).toBe(1);
        await editor.fill("/story");
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能story" }).click();
        const selected = page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").filter({ hasText: "创作技能story" });
        await selected.waitFor();
        await chooseMode(page, "text");
        await selected.waitFor();
        await chooseMode(page, kind);
        await selected.waitFor();
        await editor.press("Control+End"); await page.keyboard.insertText("窗边的猫");
        const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: kind === "image" ? "生成图片" : "生成视频", exact: true }).click();
        await admitted;
        await page.waitForFunction(() => !document.querySelector('[aria-label="给助手的消息"]')?.textContent?.trim());
        expect(chatBodies).toHaveLength(1);
        expect(chatBodies[0].generationPreparation).toBe(kind);
        expect(chatBodies[0].skills).toEqual([{ skillId: "story", versionId: "version-1", contentHash: "a".repeat(64) }]);
        expect(await selected.count()).toBe(0);
        const receipt = { ...availableSkills[0], source: "selected", turnId: "t2" };
        finish(0, { userText: "窗边的猫", clientRequestId: chatBodies[0].clientRequestId, generationPreparation: kind, skills: [receipt], loadedSkills: [receipt], generationContext: { status: "ready", operation: "create", prompt: "窗边的猫", references: [] } });
        await page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位").first().waitFor();
        expect(directBodies).toHaveLength(1);
        expect(directBodies[0].originTurnId).toBe("t2");
        expect(directBodies[0].request.prompt).toBe("窗边的猫");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation skills: mention limit rejects a fifth skill and selected versions survive refresh", async () => {
    availableSkills = ["a", "b", "c", "d", "e"].map(id => skillFixture(id));
    const page = await open(1280);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        for (const id of ["a", "b", "c", "d"]) {
            await editor.press("Control+End"); await page.keyboard.insertText("/");
            await page.locator(".canvas-resource-mention-item").filter({ hasText: `创作技能${id}` }).click();
        }
        await editor.press("Control+End"); await page.keyboard.insertText("/");
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "创作技能e" }).click();
        await page.getByRole("alert").filter({ hasText: "最多选择 4 个技能" }).waitFor();
        expect((await editor.innerText()).endsWith("/")).toBe(true);
        expect(await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").count()).toBe(4);
        availableSkills = availableSkills.map(skill => skill.skillId === "d" ? skillFixture("d", "2") : skill);
        await page.locator(".canvas-assistant-composer-tools").getByRole("button", { name: "打开技能库", exact: true }).click();
        await page.getByRole("button", { name: "关闭技能库", exact: true }).click();
        await editor.press("Control+End"); await editor.press("Backspace"); await page.keyboard.insertText("保留技能草稿");
        await page.waitForFunction(() => !document.querySelector(".creation-chat-error"));
        await page.waitForTimeout(500);
        await page.reload();
        await page
            .locator(".creation-chat-input .canvas-resource-inline-mention.is-skill")
            .filter({ hasText: "创作技能d" })
            .waitFor();
        expect(await editor.innerText()).toContain("保留技能草稿");
        expect(await page.locator(".creation-chat-input .canvas-resource-inline-mention.is-skill").count()).toBe(4);
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies[0].skills.find((skill: any) => skill.skillId === "d").versionId).toBe("version-1");
        finish(0, { userText: chatBodies[0].message, skills: chatBodies[0].skills });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`message attachments: two asset images survive direct generation and reload dark=${dark}`, async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="#d3c4b1"/></svg>';
    referenceAssets = ["猫", "狗"].map((name, index) => {
        const id = `reference-${index}`;
        attachmentFiles[id] = { resource: { id, kind: "image", status: "ready", mimeType: "image/svg+xml", size: svg.length }, content: svg.replace("#d3c4b1", index ? "#514940" : "#d3c4b1") };
        return { id: `asset-${index}`, kind: "image", title: name, coverUrl: "", tags: [], createdAt: "2026-10-21T00:00:00Z", updatedAt: "2026-10-21T00:00:00Z", status: "confirmed", category: "material", data: { dataUrl: "", storageKey: `resource:${id}`, width: 160, height: 160, bytes: svg.length, mimeType: "image/svg+xml" } };
    });
    const page = await open(dark ? 375 : 1280, dark, false, true);
    try {
        await chooseMode(page, "image");
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("@猫"); await page.locator(".canvas-resource-mention-item").filter({ hasText: "猫" }).click();
        await editor.press("Control+End"); await editor.pressSequentially(" @狗");
        await page.locator(".canvas-resource-mention-item").filter({ hasText: "狗" }).click();
        await editor.press("Control+End"); await editor.pressSequentially(" 在一起吃饭");
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        const cards = page.locator(".creation-generation-record .assistant-message-attachment");
        await cards.nth(1).waitFor();
        expect(directBodies[0].draft.references).toEqual(["reference-0", "reference-1"]);
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".assistant-message-attachment img")].length === 2 && [...document.querySelectorAll<HTMLImageElement>(".assistant-message-attachment img")].every(image => image.naturalWidth > 0));
        expect(await page.locator(".canvas-assistant-composer .assistant-message-attachments").count()).toBe(0);
        expect(await page.locator(".creation-generation-record .creation-chat-user").innerText()).toBe("在一起吃饭");
        expect(directBodies[0].draft.prompt).toMatch(/^@猫\s+@狗\s+在一起吃饭$/);
        expect(directBodies[0].request.input.prompt).toBe(directBodies[0].draft.prompt);
        await page.getByRole("button", { name: "查看附件 猫", exact: true }).click();
        let dialog = page.getByRole("dialog", { name: "猫", exact: true });
        await dialog.waitFor();
        expect(await dialog.getByRole("button", { name: "上一个附件" }).isEnabled()).toBe(false);
        await dialog.getByRole("button", { name: "下一个附件" }).click();
        dialog = page.getByRole("dialog", { name: "狗", exact: true });
        await dialog.waitFor();
        await dialog.locator(".assistant-message-preview").focus();
        await dialog.locator(".assistant-message-preview").press("ArrowLeft");
        await page.getByRole("dialog", { name: "猫", exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.reload(); await cards.nth(1).waitFor();
        await page.getByRole("button", { name: "查看附件 猫", exact: true }).waitFor();
        expect(await cards.count()).toBe(2);
        expect(await page.locator(".creation-generation-record .creation-chat-user").innerText()).toBe("在一起吃饭");
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        expect(overflow).toBe(false);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/message-attachments-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("message attachments: uploaded text can be opened before and after history reload", async () => {
    const page = await open(1280, false, false, true);
    try {
        await page.getByRole("button", { name: "添加素材", exact: true }).click();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "从电脑选择文件", exact: true }).click();
        await (await chooser).setFiles({ name: "参考资料.txt", mimeType: "text/plain", buffer: Buffer.from("猫和狗在一起吃饭。\n<script>window.attachmentExecuted=true</script>") });
        await page.getByRole("textbox", { name: "给助手的消息" }).locator(".canvas-resource-inline-mention").filter({ hasText: "参考资料.txt" }).waitFor();
        await page.getByRole("button", { name: "发送", exact: true }).click();
        const card = page.getByRole("button", { name: "查看附件 参考资料.txt", exact: true });
        await card.waitFor(); await card.press("Enter");
        expect(await page.locator(".creation-chat-user").count()).toBe(0);
        const dialog = page.getByRole("dialog", { name: "参考资料.txt", exact: true });
        await dialog.locator("pre").filter({ hasText: "猫和狗在一起吃饭。" }).waitFor();
        expect(await page.evaluate(() => (window as any).attachmentExecuted)).toBeUndefined();
        expect(await dialog.getByRole("button", { name: "下载附件", exact: true }).count()).toBe(1);
        await page.keyboard.press("Escape");
        finish(0, { userText: chatBodies[0].message, attachments: chatBodies[0].attachments });
        history = [{ ...initialTurn, turnId: "t2", userText: chatBodies[0].message, attachments: chatBodies[0].attachments }];
        await page.reload(); await card.click();
        expect(await page.locator(".creation-chat-user").count()).toBe(0);
        await dialog.locator("pre").filter({ hasText: "猫和狗在一起吃饭。" }).waitFor();
        await dialog.evaluate(async element => {
            const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            // rc-motion installs the entry animation after the dialog first becomes visible.
            await frame(); await frame(); await frame();
            await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined)));
            await frame(); await frame();
        });
        expect(await dialog.locator("pre").evaluate(element => {
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return getComputedStyle(element.closest('[role="dialog"]')!).opacity === "1" && (element === hit || element.contains(hit));
        })).toBe(true);
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/message-file-preview.png" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("message attachments: text and supplements show cards without duplicate references or empty paragraphs", async () => {
    const attachment = { resourceId: "notes", kind: "file", name: "资料.txt", mimeType: "text/plain", bytes: 12, purpose: "analysis" };
    history = [{ ...initialTurn, userText: "@[attachment:notes] 总结这份资料", attachments: [attachment], supplementInputs: [
        { message: "@[attachment:notes] 保留人物设定\n再补充环境", attachments: [attachment] },
        { message: "@[attachment:notes]", attachments: [attachment] },
    ] }];
    const page = await open(375, true, false, true);
    try {
        await page.getByRole("button", { name: "查看附件 资料.txt", exact: true }).nth(2).waitFor();
        expect(await page.locator(".creation-chat-user").innerText()).toBe("总结这份资料");
        const supplements = page.getByLabel("用户补充", { exact: true });
        expect(await supplements.nth(0).locator("p:not(.creation-chat-ack)").innerText()).toBe("保留人物设定\n再补充环境");
        expect(await supplements.nth(1).locator("p:not(.creation-chat-ack)").count()).toBe(0);
        expect(await page.locator(".creation-chat-thread").innerText()).not.toContain("@资料.txt");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("message attachments: failed file preview retries and unsupported documents offer download", async () => {
    attachmentFiles["notes"] = { resource: { id: "notes", kind: "file", status: "ready", mimeType: "text/plain", size: 12 }, content: "参考资料正文" };
    history = [{ ...initialTurn, attachments: [{ resourceId: "notes", kind: "file", name: "资料.txt", mimeType: "text/plain", bytes: 12, purpose: "analysis" }, { resourceId: "sheet", kind: "file", name: "预算.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: 1024, purpose: "analysis" }] }];
    mediaFailure = true;
    const page = await open(375, true, false, true);
    try {
        await page.getByRole("button", { name: "查看附件 资料.txt", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("alert").filter({ hasText: "文件暂时无法读取" }).waitFor();
        mediaFailure = false; await dialog.getByRole("button", { name: "重试文件预览", exact: true }).click();
        await dialog.locator("pre").filter({ hasText: "参考资料正文" }).waitFor();
        await dialog.getByRole("button", { name: "下一个附件" }).click();
        await dialog.getByRole("status").filter({ hasText: "此格式暂不支持在线预览" }).waitFor();
        expect(await dialog.getByRole("button", { name: "下载附件", exact: true }).isEnabled()).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("message attachments: image preview recovers after an unavailable original", async () => {
    history = [{ ...initialTurn, attachments: [{ resourceId: "media", kind: "image", name: "参考.png", mimeType: "image/png", bytes: 220, purpose: "analysis" }] }];
    mediaFailure = true;
    const page = await open(375, true, false, true);
    try {
        await page.getByRole("button", { name: "查看附件 参考.png", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("status").filter({ hasText: "预览暂时无法显示" }).waitFor();
        mediaFailure = false; await dialog.getByRole("button", { name: "重读预览" }).click();
        await page.waitForFunction(() => (document.querySelector('.assistant-message-preview img') as HTMLImageElement)?.naturalWidth > 0);
        const bounds = await dialog.boundingBox();
        expect(bounds!.width).toBeLessThanOrEqual(375);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("message attachments: Word PDF and large text show bounded previews and download originals under desktop CSP", async () => {
    const docx = zipSync({
        "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
        "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
        "word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>猫和狗的 Word 资料</w:t></w:r></w:p></w:body></w:document>'),
    });
    attachmentFiles["word"] = { resource: { id: "word", kind: "file", status: "ready", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: docx.length }, content: docx };
    const pdfContent = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]>>endobj\n4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
    attachmentFiles["pdf"] = { resource: { id: "pdf", kind: "file", status: "ready", mimeType: "application/pdf", size: pdfContent.length }, content: pdfContent };
    const largeText = "A".repeat(300 * 1024);
    attachmentFiles["large"] = { resource: { id: "large", kind: "file", status: "ready", mimeType: "text/plain", size: largeText.length }, content: largeText };
    history = [{ ...initialTurn, attachments: [["word", "资料.docx"], ["pdf", "资料.pdf"], ["large", "资料.txt"]].map(([resourceId, name]) => ({ resourceId, name, kind: "file", mimeType: attachmentFiles[resourceId].resource.mimeType, bytes: attachmentFiles[resourceId].resource.size, purpose: "analysis" })) }];
    const page = await open(1280, false, false, true, [], true);
    try {
        await page.getByRole("button", { name: "查看附件 资料.docx", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.locator("pre").filter({ hasText: "猫和狗的 Word 资料" }).waitFor();
        await dialog.getByRole("button", { name: "下一个附件" }).click();
        const pdf = dialog.getByRole("region", { name: "预览 资料.pdf" });
        await pdf.getByRole("img", { name: "PDF 第 1 页" }).waitFor();
        await pdf.getByRole("button", { name: "下一页 PDF" }).click();
        await pdf.getByRole("img", { name: "PDF 第 2 页" }).waitFor();
        await dialog.getByRole("button", { name: "下一个附件" }).click();
        await dialog.getByRole("status").filter({ hasText: "仅预览前 256 KB" }).waitFor();
        expect((await dialog.locator("pre").textContent())?.length).toBe(256 * 1024);
        const downloaded = page.waitForEvent("download");
        await dialog.getByRole("button", { name: "下载附件", exact: true }).click();
        const receipt = await downloaded;
        expect(receipt.suggestedFilename()).toBe("资料.txt");
        expect((await Bun.file((await receipt.path())!).text()).length).toBe(300 * 1024);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const [width, dark] of [[375, false], [1280, true]] as const) test(`creation references stay compact width=${width} dark=${dark}`, async () => {
    referenceAssets = [{ id: "ref-image", kind: "image", title: "人物参考", coverUrl: "", tags: [], createdAt: "2026-10-21T00:00:00Z", updatedAt: "2026-10-21T00:00:00Z", status: "confirmed", category: "character", data: { dataUrl: "", storageKey: "resource:media", width: 640, height: 360, bytes: 220, mimeType: "image/svg+xml" } }];
    const page = await open(width, dark, false, true);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("@人物");
        const mentions = page.locator(".canvas-resource-mention-menu");
        await mentions.waitFor();
        expect(await mentions.locator(".canvas-resource-mention-item").count()).toBe(0);
        expect(await mentions.getByRole("button", { name: "打开资产库", exact: true }).count()).toBe(0);
        await editor.press("Escape");
        await editor.fill("");
        const selectAsset = async () => {
            await page.getByRole("button", { name: "添加素材", exact: true }).click();
            await page.getByRole("menuitem", { name: "从资产库添加素材", exact: true }).click();
            await page.getByRole("dialog", { name: "资产库", exact: true }).getByRole("button", { name: "选择人物参考", exact: true }).click();
            await page.locator(".canvas-assistant-composer .assistant-attachment-image").waitFor();
        };
        await selectAsset();
        const imageAttachment = page.locator(".canvas-assistant-composer .assistant-attachment-image");
        expect(await imageAttachment.innerText()).toBe("");
        expect(await imageAttachment.locator(".canvas-assistant-meta").count()).toBe(0);
        const thumbnail = imageAttachment.locator(".assistant-attachment-thumbnail");
        const thumbnailSize = await thumbnail.boundingBox();
        expect(thumbnailSize?.width).toBeGreaterThanOrEqual(60);
        expect(thumbnailSize?.width).toBeLessThanOrEqual(64);
        expect(thumbnailSize?.height).toBeGreaterThanOrEqual(60);
        expect(thumbnailSize?.height).toBeLessThanOrEqual(64);
        await thumbnail.click();
        await page.locator(".assistant-attachment-expanded img").waitFor();
        await page.keyboard.press("Escape");
        await editor.click();
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "创作参考.txt", mimeType: "text/plain", buffer: Buffer.from("参考资料") });
        const fileAttachment = page.locator(".canvas-assistant-composer .assistant-attachment-file");
        await fileAttachment.waitFor();
        expect(await fileAttachment.innerText()).toBe("创作参考.txt");
        expect(await fileAttachment.locator(".canvas-assistant-meta").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.locator(".canvas-assistant-composer").screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/compact-attachments-${width}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        await fileAttachment.getByRole("button", { name: "移除 创作参考.txt", exact: true }).click();
        await fileAttachment.waitFor({ state: "detached" });
        await editor.press("Control+End"); await page.keyboard.insertText(" @");
        await mentions.waitFor();
        expect(await mentions.locator(".canvas-resource-mention-item:not(.is-skill)").count()).toBe(1);
        expect(await mentions.locator(".canvas-resource-mention-item strong").allTextContents()).toEqual(["人物参考"]);
        await editor.press("Escape");
        await imageAttachment.getByRole("button", { name: "移除 人物参考", exact: true }).click();
        await imageAttachment.waitFor({ state: "detached" });
        await editor.fill("");
        await selectAsset();
        const sent = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await sent;
        await page.waitForFunction(() => !document.querySelector('[aria-label="给助手的消息"]')?.textContent?.trim());
        expect(chatBodies[0].attachments[0]).toMatchObject({ resourceId: "media", assetId: "ref-image", kind: "image" });
        expect(chatBodies[0].message).not.toContain("@[asset:ref-image]");
        await page.getByRole("button", { name: "查看附件 人物参考", exact: true }).waitFor();
        expect(await page.locator(".creation-chat-user").count()).toBe(0);
        finish(0, { userText: chatBodies[0].message, attachments: chatBodies[0].attachments });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`desktop creation unified material menu and inline rename dark=${dark}`, async () => {
    createdRecords = Array.from({ length: 24 }, (_, index) => ({ id: `history-${index}`, runtimeKind: "durable", revision: 1, document: { id: `history-${index}`, title: `历史对话 ${index} ${"长标题".repeat(16)}`, messages: [] } }));
    const page = await open(1280, dark);
    try {
        expect(await page.getByRole("button", { name: "添加参考素材", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "引用素材", exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "添加素材", exact: true }).click();
        await page.getByRole("menuitem", { name: "从电脑选择文件", exact: true }).waitFor();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "从电脑选择文件", exact: true }).click();
        await (await chooser).setFiles({ name: "参考.txt", mimeType: "text/plain", buffer: Buffer.from("窗边的猫") });
        await page.getByRole("textbox", { name: "给助手的消息" }).locator(".canvas-resource-inline-mention").filter({ hasText: "参考.txt" }).waitFor();
        await page.getByRole("button", { name: "添加素材", exact: true }).click();
        await page.getByRole("menuitem", { name: "从资产库添加素材", exact: true }).click();
        await page.getByRole("dialog", { name: "资产库", exact: true }).waitFor();
        await page.getByRole("button", { name: "关闭资产库", exact: true }).click();
        await page.getByRole("button", { name: "重命名当前对话", exact: true }).click();
        const title = page.getByRole("textbox", { name: "对话标题", exact: true });
        expect(await page.getByRole("dialog", { name: "重命名对话", exact: true }).count()).toBe(0);
        const longTitle = "窗边故事和一段特别长特别长的对话标题用来检查横向溢出";
        await title.fill(longTitle);
        await title.press("Enter");
        await page.getByRole("heading", { name: longTitle, exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "历史对话", exact: true }).click();
        expect(await page.locator(".creation-chat-history").getByRole("button", { name: "新对话", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "新对话", exact: true }).count()).toBe(1);
        const historyScroll = page.locator(".creation-chat-history-scroll");
        await historyScroll.waitFor();
        const dimensions = await historyScroll.evaluate(element => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight }));
        expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
        expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);
        await historyScroll.evaluate(element => { element.scrollTop = 120; });
        expect(await historyScroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
        await historyScroll.evaluate(element => { element.scrollTop = 0; });
        const row = page.locator(".creation-chat-history-row").filter({ has: page.getByRole("button", { name: longTitle, exact: true }) });
        // 未归档的会话不提供删除入口，必须先归档。
        expect(await row.getByRole("button", { name: "删除对话", exact: true }).count()).toBe(0);
        expect(await row.getByRole("button", { name: "归档对话", exact: true }).count()).toBe(1);
        await row.hover();
        await row.getByRole("button", { name: "重命名对话", exact: true }).click();
        const historyTitle = page.getByRole("textbox", { name: "对话标题", exact: true });
        expect(await page.getByRole("dialog", { name: "重命名对话", exact: true }).count()).toBe(0);
        await historyTitle.fill("历史内联标题");
        await historyTitle.press("Enter");
        const renamedRow = page.locator(".creation-chat-history-row").filter({ has: page.getByRole("button", { name: "历史内联标题", exact: true }) });
        await renamedRow.getByRole("button", { name: "历史内联标题", exact: true }).waitFor();
        await renamedRow.hover();
        await renamedRow.getByRole("button", { name: "重命名对话", exact: true }).click();
        await historyTitle.fill("取消的标题");
        await historyTitle.press("Escape");
        await renamedRow.getByRole("button", { name: "历史内联标题", exact: true }).waitFor();
        expect(await historyScroll.isVisible()).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("desktop creation deletion confirms scope and preserves dialog after rejection", async () => {
    const page = await open();
    try {
        await page.getByRole("button", { name: "历史对话", exact: true }).click();
        // 删除只在已归档列表提供，先归档再切到已归档页签。
        await page.locator(".creation-chat-history-row").first().hover();
        await page.getByRole("button", { name: "归档对话", exact: true }).click();
        await page.getByRole("tab", { name: /^已归档/ }).click();
        await page.locator(".creation-chat-history-row").first().hover();
        const deleteColor = await page.getByRole("button", { name: "删除对话", exact: true }).evaluate(element => getComputedStyle(element).color.match(/[\d.]+/g)?.slice(0, 3).map(Number) || []);
        expect(deleteColor[0]).toBeGreaterThan(deleteColor[1]);
        expect(deleteColor[0]).toBeGreaterThan(deleteColor[2]);
        await page.getByRole("button", { name: "删除对话", exact: true }).click();
        // AppDialog 的标题内还放着关闭按钮，可访问名称是“删除对话 关闭”，这里用前缀匹配。
        const dialog = page.getByRole("dialog", { name: /^删除对话/ });
        await dialog.getByText("已保存到资产库的作品和画布内容会保留。正在运行的回复或生成任务需先停止或完成。", { exact: true }).waitFor();
        expect(conversationDeletes).toBe(0);
        await dialog.getByRole("button", { name: /^取\s*消$/ }).click();
        await dialog.waitFor({ state: "hidden" });
        expect(conversationDeletes).toBe(0);
        await page.locator(".creation-chat-history-row").first().hover();
        await page.getByRole("button", { name: "删除对话", exact: true }).click();
        deleteRejected = true;
        await dialog.getByRole("button", { name: "删除对话", exact: true }).click();
        await dialog.getByRole("alert").waitFor();
        expect(conversationDeletes).toBe(1);
        expect(await page.getByRole("heading", { name: "猫的创作", exact: true }).count()).toBe(1);
        deleteRejected = false;
        // 失败后按钮要等 busy 复位才可再次点击，避免读到一个仍在提交中的按钮。
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('.ant-modal button.ant-btn-dangerous')?.disabled);
        await dialog.getByRole("button", { name: "删除对话", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        expect(conversationDeletes).toBe(2);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`creation history searches titles in the current tab dark=${dark}`, async () => {
    createdRecords = [
        { id: "city-active", runtimeKind: "durable", revision: 1, document: { id: "city-active", title: "City 城市草图", messages: [] } },
        { id: "city-archived", runtimeKind: "durable", revision: 1, document: { id: "city-archived", title: "CITY 归档参考", messages: [] } },
        { id: "other-archived", runtimeKind: "durable", revision: 1, document: { id: "other-archived", title: "森林旧稿", messages: [] } },
    ];
    archivedIds = new Set(["city-archived", "other-archived"]);
    const page = await open(dark ? 390 : 1280, dark);
    try {
        const openHistory = page.getByRole("button", { name: "历史对话", exact: true });
        await openHistory.click();
        const search = page.getByRole("textbox", { name: "搜索对话标题", exact: true });
        const scroll = page.locator(".creation-chat-history-scroll");
        expect(await scroll.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        const panel = page.getByRole("tabpanel");
        const titles = panel.locator(".creation-chat-history-title");
        await search.fill("  ciTy  ");
        expect(await titles.allInnerTexts()).toEqual(["City 城市草图"]);

        await page.getByRole("tab", { name: /^已归档/ }).click();
        expect(await search.inputValue()).toBe("  ciTy  ");
        expect(await titles.allInnerTexts()).toEqual(["CITY 归档参考"]);
        await search.fill("没有这个标题");
        await panel.getByText("没有匹配的对话", { exact: true }).waitFor();
        await page.locator(".creation-chat-history .ant-input-clear-icon").click();
        expect(await titles.allInnerTexts()).toEqual(["CITY 归档参考", "森林旧稿"]);

        await search.fill("归档参考");
        await panel.getByRole("button", { name: "CITY 归档参考", exact: true }).click();
        await page.getByRole("heading", { name: "CITY 归档参考", exact: true }).waitFor();
        await openHistory.click();
        expect(await search.inputValue()).toBe("");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation history keeps one activity-ordered list and clears status after viewing", async () => {
    createdRecords = [
        { id: "running-one", runtimeKind: "durable", revision: 1, document: { id: "running-one", title: "正在写的剧本", messages: [] } },
        { id: "failed-one", runtimeKind: "durable", revision: 1, document: { id: "failed-one", title: "失败的分镜", messages: [] } },
    ];
    recordStatuses = { "running-one": { status: "running" }, "failed-one": { status: "failed" } };
    const page = await open();
    try {
        await page.getByRole("button", { name: "历史对话", exact: true }).click();
        // 不按状态重组：顺序完全沿用后端的活动时间倒序。
        const titles = page.locator(".creation-chat-history-title");
        expect(await titles.allInnerTexts()).toEqual(["猫的创作", "正在写的剧本", "失败的分镜"]);
        expect(await page.getByRole("tab", { name: /^对话/ }).innerText()).toContain("3");
        expect(await page.getByRole("tab", { name: /^已归档/ }).innerText()).toContain("0");
        // 状态既用颜色，也用可读名称表达。
        expect(await page.getByRole("img", { name: "正在执行", exact: true }).count()).toBe(1);
        expect(await page.getByRole("img", { name: "生成失败", exact: true }).count()).toBe(1);
        // 看过即清空状态：选中失败会话会关闭抽屉，重新打开后它的红点消失，进行中的仍然保留。
        await titles.filter({ hasText: "失败的分镜" }).click();
        await page.getByRole("button", { name: "历史对话", exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.creation-chat-history-row [data-status="failed"]') === null);
        expect(await page.getByRole("img", { name: "正在执行", exact: true }).count()).toBe(1);
        // 未归档的会话没有删除入口；仍在执行的会话不能归档，结束后才能进入“已归档”页签。
        const running = page.locator(".creation-chat-history-row").filter({ hasText: "正在写的剧本" });
        await running.hover();
        expect(await running.getByRole("button", { name: "删除对话", exact: true }).count()).toBe(0);
        expect(await running.getByRole("button", { name: "归档对话", exact: true }).isDisabled()).toBe(true);
        const settled = page.locator(".creation-chat-history-row").filter({ hasText: "失败的分镜" });
        await settled.hover();
        await settled.getByRole("button", { name: "归档对话", exact: true }).click();
        await page.getByRole("tab", { name: /^已归档/ }).click();
        expect(await titles.allInnerTexts()).toEqual(["失败的分镜"]);
        const archived = page.locator(".creation-chat-history-row").first();
        await archived.hover();
        await archived.getByRole("button", { name: "取消归档", exact: true }).click();
        await page.getByText("还没有归档的对话。", { exact: true }).waitFor();
        await page.getByRole("tab", { name: /^对话/ }).click();
        expect(await titles.allInnerTexts()).toEqual(["猫的创作", "正在写的剧本", "失败的分镜"]);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`desktop creation saves original despite preview failure dark=${dark}`, async () => {
    const draft = makeDraft("native-file", "image", "submitted");
    draft.submissions = [{ id: "native-file", taskId: "native-file" }]; drafts = [draft];
    tasks["native-file"] = baseTask("native-file", { status: "succeeded", outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", materializedAssetId: "asset-native" }] });
    mediaFailure = true;
    const page = await browser.newPage({ viewport: { width: 1100, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    pageErrors.set(page, []); page.on("pageerror", error => pageErrors.get(page)!.push(error.message));
    await page.addInitScript(() => {
        const state = (window as any); state.nativeSaved = []; state.nativeRevealed = []; state.nativeOutcome = "cancel";
        state.go = { main: { DesktopApp: { SaveOwnedMedia: async (name: string, id: string) => { state.nativeSaved.push({ name, id }); if (state.nativeOutcome === "error") throw new Error("所选位置无法写入"); return state.nativeOutcome === "saved"; }, RevealOwnedMedia: async (id: string) => { state.nativeRevealed.push(id); } } } };
    });
    try {
        await page.goto(server.url.toString() + (dark ? "?dark" : ""));
        await page.getByRole("button", { name: "重新加载预览", exact: true }).waitFor();
        const save = page.getByRole("button", { name: "另存为", exact: true });
        await save.click();
        await page.waitForFunction(() => (window as any).nativeSaved.length === 1);
        expect(await page.getByText("已保存", { exact: true }).count()).toBe(0);
        expect(await page.getByText("已保存到所选位置", { exact: true }).count()).toBe(0);
        await page.evaluate(() => { (window as any).nativeOutcome = "error"; });
        await save.click(); await page.getByText("所选位置无法写入", { exact: true }).waitFor();
        await page.evaluate(() => { (window as any).nativeOutcome = "saved"; });
        await save.click(); await page.getByText("已保存到所选位置", { exact: true }).waitFor();
        expect(await page.evaluate(() => (window as any).nativeSaved)).toEqual(Array(3).fill({ name: "生成图片_media.svg", id: "media" }));
        await page.getByRole("group", { name: "作品操作", exact: true }).getByRole("button", { name: "更多", exact: true }).click();
        expect(await page.getByText("任务信息", { exact: true }).count()).toBe(0);
        expect(await page.locator(".creation-task-info").count()).toBe(0);
        await page.getByRole("button", { name: "在本地打开", exact: true }).click();
        await page.locator(".creation-file-menu").waitFor({ state: "hidden" });
        expect(await page.evaluate(() => (window as any).nativeRevealed)).toEqual(["media"]);
        expect(await page.getByRole("link", { name: "下载", exact: true }).count()).toBe(0);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/desktop-file-${dark ? "dark" : "light"}.png` });
        expect(await page.getByRole("button", { name: "查看资产", exact: true }).count()).toBe(0);
        expect(await page.locator(".creation-media-actions").evaluate(element => getComputedStyle(element).flexWrap)).toBe("nowrap");
        expect(await save.getAttribute("title")).toBeNull();
        expect(pageErrors.get(page)).toEqual([]);
        expect(directBodies).toHaveLength(0); expect(chatBodies).toHaveLength(0);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"]) for (const mediaFirst of [true, false]) test(`mixed creation timeline follows actual time across timezone formats ${kind} mediaFirst=${mediaFirst}`, async () => {
    const draft = makeDraft("mixed-media", kind, "submitted");
    draft.run.originTurnId = "";
    draft.run.createdAt = mediaFirst ? "2026-10-21T12:57:04+08:00" : "2026-10-21T04:57:10Z";
    draft.submissions = [{ id: "mixed-submission", taskId: "mixed-task" }];
    drafts = [draft];
    tasks["mixed-task"] = baseTask("mixed-task", { type: kind === "image" ? "canvas_image" : "canvas_video" });
    history = [{ ...initialTurn, userText: "后续文字消息", reply: "文字聊天回复", createdAt: mediaFirst ? "2026-10-21T04:57:10Z" : "2026-10-21T12:57:04+08:00" }];
    const page = await open(1280, kind === "video");
    try {
        for (const reload of [false, true]) {
            if (reload) await page.reload();
            await page.getByText("文字聊天回复", { exact: true }).waitFor();
            await page.locator('[data-run-id="mixed-media"]').waitFor();
            expect(await page.locator(".creation-chat-thread > .creation-chat-turn").evaluateAll(elements => elements.map(item => item.classList.contains("creation-generation-record")))).toEqual([mediaFirst, !mediaFirst]);
        }
        expect(pageErrors.get(page)).toEqual([]);
        expect(directBodies).toHaveLength(0); expect(chatBodies).toHaveLength(0);
    } finally { await page.close(); }
});

test("generation preferences never submit a plain analysis or prompt reply", async () => {
    fixtureConfig = { creationImageConfirmation: false, creationVideoConfirmation: false };
    const page = await open();
    try {
        await send(page, "只分析这段图片提示词，先不要生成");
        finish(0, { reply: "可以让主体和背景更清晰。" });
        await page.getByText("可以让主体和背景更清晰。", { exact: true }).waitFor();
        expect(confirmCount).toBe(0); expect(prepareCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

async function send(page: Page, text = "一只猫") { await page.getByRole("textbox", { name: "给助手的消息" }).fill(text); const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200); await page.getByRole("button", { name: "发送", exact: true }).click(); await admitted; await page.getByRole("button", { name: process.env.VETRA_CREATION_BASELINE === "index" ? "停止" : "停止回复", exact: true }).waitFor(); }

for (const dark of [false, true]) test("home hands off files once and preserves rejected input through retry dark=" + dark, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 }, reducedMotion: "reduce" }); pageErrors.set(page, []); page.on("pageerror", error => pageErrors.get(page)!.push(error.message)); page.setDefaultTimeout(7000);
    try {
        await page.goto(server.url.toString() + "?home" + (dark ? "&dark" : ""));
        await page.getByRole("heading", { name: "把你的想法，变成作品", exact: true }).waitFor();
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("参考资料，写一段猫的故事");
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "开场.txt", mimeType: "text/plain", buffer: Buffer.from("窗边，一只猫醒来。") });
        await editor.locator(".canvas-resource-inline-mention").filter({ hasText: "开场.txt" }).waitFor();
        await chooseMode(page, "image"); await chooseMode(page, "text");
        expect(await editor.innerText()).toContain("参考资料，写一段猫的故事"); expect(await editor.locator(".canvas-resource-inline-mention").filter({ hasText: "开场.txt" }).count()).toBe(1);
        rejectCreate = true; await page.getByRole("button", { name: "发送", exact: true }).click(); await page.getByText("创建失败，请重试", { exact: true }).waitFor();
        expect(await editor.innerText()).toContain("参考资料，写一段猫的故事"); expect(chatBodies).toHaveLength(0);
        rejectCreate = false; rejectChat = true; const rejected = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 403); await page.getByRole("button", { name: "发送", exact: true }).click(); await rejected;
        await page.getByRole("heading", { name: "首页创作", exact: true }).waitFor();
        await page.getByRole("button", { name: "发送", exact: true }).waitFor(); await page.waitForFunction(() => !(document.querySelector('[aria-label="发送"]') as HTMLButtonElement)?.disabled);
        expect(chatBodies).toHaveLength(1); const requestId = chatBodies[0].clientRequestId; expect(requestId).toBeTruthy();
        expect(await editor.innerText()).toContain("参考资料，写一段猫的故事");
        rejectChat = false; const accepted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200); await page.getByRole("button", { name: "发送", exact: true }).click(); await accepted; await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies).toHaveLength(2); expect(chatBodies[1].clientRequestId).toBe(requestId); expect(chatBodies[1].scope).toEqual({ kind: "creation", id: "creation-new" }); expect(chatBodies[1].attachments[0].resourceId).toBe("uploaded-开场.txt");
        expect(createCount).toBe(2); expect(uploadedNames).toEqual(["开场.txt"]);
        finish(0, { reply: "窗边的猫睁开眼睛。" }); await page.getByRole("button", { name: "发送", exact: true }).waitFor(); expect(await editor.innerText()).toBe("");
        await page.getByRole("button", { name: "新对话", exact: true }).click(); await page.getByRole("heading", { name: "把你的想法，变成作品", exact: true }).waitFor();
        expect(await editor.innerText()).toBe(""); expect(await page.locator(".creation-chat-input .assistant-attachment-compact").count()).toBe(0); expect(confirmCount).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("创作页助手回复时可查看模型，切换时提示并保留原选择", async () => {
    const page = await open();
    try {
        await send(page);
        const selection = page.locator(".canvas-assistant-model");
        const original = await selection.textContent();
        await page.getByRole("combobox", { name: "助手模型" }).click();
        await page.locator(".ant-cascader-menu").last().getByText("chat-alternate", { exact: true }).click();
        await page.getByText("助手正在执行任务，请等待本轮结束后再切换模型。", { exact: true }).waitFor();
        expect(await selection.textContent()).toBe(original);
        finish(0);
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor({ state: "hidden" });
    } finally { await page.close(); }
});

test("live text tools keep the draft and show only stop during reply", async () => {
    const page = await open();
    try {
        await send(page);
        expect(await page.locator(".canvas-assistant-composer-actions button").count()).toBe(1);
        expect(await page.getByRole("button", { name: "发送", exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        drafts = [makeDraft("draft-1")];
        streams[0].enqueue(line({ type: "lifecycle", phase: "tool", toolName: "creation_draft_upsert", toolCallId: "a" }));
        const processView = page.locator(".assistant-process");
        await processView.locator(".assistant-process-label").filter({ hasText: "正在写生成草稿" }).waitFor();
        streams[0].enqueue(line({ type: "lifecycle", phase: "tool_end", toolName: "creation_draft_upsert", toolCallId: "a", success: true }));
        streams[0].enqueue(line({ type: "creation_plan", steps: plan }));
        expect(directBodies).toHaveLength(0);
        await processView.getByText("正在整理生成草稿", { exact: true }).first().waitFor();
        const head = processView.locator(".assistant-process-head");
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        await head.click();
        // 用户收起后，后续计划更新不会再把它展开。
        await head.click();
        streams[0].enqueue(line({ type: "creation_plan", steps: plan.map(step => ({ ...step })) }));
        await page.evaluate(() => new Promise(requestAnimationFrame));
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("改成竖屏");
        expect(await page.getByRole("button", { name: "发送", exact: true }).count()).toBe(0);
        expect(await page.locator(".canvas-assistant-composer-actions button").count()).toBe(1);
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).innerText()).toBe("改成竖屏");
        expect(await page.getByRole("button", { name: "打开技能库", exact: true }).isDisabled()).toBe(false);
        expect(steerBodies).toHaveLength(0);
        expect(chatBodies).toHaveLength(1);
        finish(0, { reply: "草稿已准备。", plan, questions: [question] });
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        expect(await page.locator(".assistant-process").textContent()).not.toContain("进行中");
        expect(await page.locator(".assistant-process-head").textContent()).toContain("等待你的回答");
    } finally { await page.close(); }
});

test("custom question answer submits once without selecting a recommended option", async () => {
    history = [{ ...initialTurn, questions: [question] }];
    const page = await open();
    try {
        await page.getByRole("textbox", { name: "补充创作要求" }).fill("先写一段故事，再讨论画面");
        await page.getByRole("button", { name: "发送回答", exact: true }).evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click(); });
        await page.locator(".creation-chat-user").getByText("先写一段故事，再讨论画面", { exact: true }).waitFor();
        expect(await page.locator(".creation-question").count()).toBe(0);
        expect(chatBodies).toHaveLength(1); expect(chatBodies[0].questionAnswer).toEqual({ turnId: "t1", questionId: "q1", text: "先写一段故事，再讨论画面" });
        expect(confirmCount).toBe(0); finish(0, { reply: "好的，先讨论故事。" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("submitted history with a missing task receipt offers read-only recovery", async () => {
    drafts = [makeDraft("missing-receipt", "image", "submitted")]; history = [initialTurn];
    const page = await open();
    try {
        await page.getByRole("button", { name: "查看提交结果", exact: true }).waitFor();
        await page.getByText("不确定这次提交有没有成功", { exact: true }).waitFor();
        drafts[0].submissions = [{ id: "s", taskId: "recovered-receipt" }]; tasks["recovered-receipt"] = baseTask("recovered-receipt");
        await page.getByRole("button", { name: "查看提交结果", exact: true }).click();
        await page.getByLabel("图片生成占位").waitFor(); expect(confirmCount).toBe(0); expect(prepareCount).toBe(0); expect(receiptReads).toBe(1); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test("composer theme contrast and parameter popover preserve input dark=" + dark, async () => {
    const page = await open(390, dark);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const contrast = async (selector: string) => page.locator(selector).evaluate(element => {
            const color = getComputedStyle(element).color, surface = getComputedStyle(document.querySelector(".canvas-assistant-composer")!).backgroundColor;
            const canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
            const luminance = (value: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1); const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => { const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4; }); return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722; };
            const a = luminance(color), b = luminance(surface); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        });
        expect(await contrast("[data-mention-placeholder]")).toBeGreaterThanOrEqual(4.5);
        await editor.fill("保留这段未发送要求"); expect(await contrast('[aria-label="给助手的消息"]')).toBeGreaterThanOrEqual(4.5);
        await chooseMode(page, "image");
        await page.getByRole("button", { name: /^图片参数 / }).click();
        await page.getByRole("dialog", { name: "图片参数", exact: true }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.keyboard.press("Escape");
        expect(await editor.innerText()).toBe("保留这段未发送要求"); expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("square media and input remain usable in a short landscape viewport", async () => {
    history = [initialTurn]; const draft = makeDraft("square", "image", "submitted"); draft.submissions = [{ id: "square", taskId: "square" }]; drafts = [draft];
    tasks.square = baseTask("square", { inputJson: JSON.stringify({ config: { size: "1:1" } }) });
    const page = await open(844, true);
    try {
        await page.setViewportSize({ width: 844, height: 390 });
        const frame = page.getByLabel("图片生成占位"); await frame.waitFor();
        const rect = (await frame.boundingBox())!; expect(Math.abs(rect.width / rect.height - 1)).toBeLessThan(.01);
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("继续调整构图"); await editor.focus();
        const input = (await editor.boundingBox())!; expect(input.y).toBeGreaterThanOrEqual(0); expect(input.y + input.height).toBeLessThanOrEqual(390);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test("shared canvas composer keeps theme and drag paste input behavior dark=" + dark, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString() + "?sidebar" + (dark ? "&dark" : ""));
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.waitFor(); await editor.fill("保留画布要求");
        expect(await editor.evaluate(element => {
            const probe = document.createElement("span"); probe.style.color = "var(--foreground)"; element.parentElement!.append(probe);
            const matches = getComputedStyle(element).color === getComputedStyle(probe).color; probe.remove(); return matches;
        })).toBe(true);
        const composer = page.locator(".canvas-assistant-composer");
        await composer.evaluate(element => { const data = new DataTransfer(); data.items.add(new File(["图像"], "画布参考.png", { type: "image/png" })); element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: data })); });
        await page.getByText("松开以添加参考素材", { exact: true }).waitFor();
        await composer.evaluate(element => { const data = new DataTransfer(); data.items.add(new File(["图像"], "画布参考.png", { type: "image/png" })); element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data })); });
        await page.getByText("已接收文件：画布参考.png", { exact: true }).waitFor();
        await editor.evaluate(element => { const data = new DataTransfer(); data.items.add(new File(["音频"], "画布声音.wav", { type: "audio/wav" })); element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data })); });
        await page.getByText("已接收文件：画布参考.png、画布声音.wav", { exact: true }).waitFor();
        expect(await editor.innerText()).toBe("保留画布要求"); expect(await page.getByText("松开以添加参考素材", { exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "发送", exact: true }).click(); await page.getByText("发送次数：1", { exact: true }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.close(); }
});

test("pasting a file keeps the existing request and does not send automatically", async () => {
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("结合这份资料");
        await editor.evaluate(element => { const data = new DataTransfer(); data.items.add(new File(["参考内容"], "粘贴.txt", { type: "text/plain" })); element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data })); });
        await editor.locator(".canvas-resource-inline-mention").filter({ hasText: "粘贴.txt" }).waitFor();
        expect(await editor.innerText()).toContain("结合这份资料"); expect(uploadedNames).toEqual(["粘贴.txt"]); expect(chatBodies).toHaveLength(0);
        expect(await page.getByRole("button", { name: "发送", exact: true }).isEnabled()).toBe(true); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`question answer uses a bounded identity and preserves it after rejection dark=${dark}`, async () => {
    const turnId = "a".repeat(64), questionId = "call_" + "b".repeat(96);
    history = [{ ...initialTurn, turnId, questions: [{ ...question, id: questionId }] }];
    rejectChat = true;
    const page = await open(1280, dark);
    try {
        await page.getByRole("radio", { name: "图片 先生成一张图" }).click();
        await page.getByRole("textbox", { name: "补充创作要求" }).fill("一只可爱的狗");
        await page.getByRole("button", { name: "发送回答", exact: true }).click();
        await page.locator(".creation-question [role=alert]").waitFor();
        expect(chatBodies).toHaveLength(1);
        const request = chatBodies[0];
        expect(request.clientRequestId.length).toBeGreaterThan(0);
        expect(new TextEncoder().encode(request.clientRequestId).length).toBeLessThanOrEqual(80);
        expect(request.questionAnswer).toEqual({ turnId, questionId, optionId: "1", text: "图片；一只可爱的狗" });
        expect(await page.getByRole("textbox", { name: "补充创作要求" }).inputValue()).toBe("一只可爱的狗");
        rejectChat = false;
        await page.getByRole("button", { name: "发送回答", exact: true }).click();
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies).toHaveLength(2);
        expect(chatBodies[1].clientRequestId).toBe(request.clientRequestId);
        expect(chatBodies[1].questionAnswer).toEqual(request.questionAnswer);
        expect(await page.locator(".creation-question").count()).toBe(0);
        finish(0, { reply: "已收到要求。", questionAnswer: request.questionAnswer });
        await page.getByText("已收到要求。", { exact: true }).waitFor();
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("question needs explicit answer, sends identity once and restores answered history", async () => {
    history = [{ ...initialTurn, questions: [question] }];
    const page = await open();
    try {
        expect(await page.locator(".assistant-process-label").innerText()).toBe("等待你的回答");
        expect(await page.getByText('请在下方回答问题，确认后继续。', { exact: true }).isVisible()).toBe(true);
        await page.getByRole("radio", { name: "图片 先生成一张图" }).click();
        expect(chatBodies).toHaveLength(0);
        const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: "发送回答", exact: true }).click();
        await admitted;
        const receipt = page.locator("details.creation-question-history-group");
        const summary = receipt.locator("summary").filter({ hasText: "已回答追问" });
        await summary.waitFor();
        expect(await receipt.locator("ol").isVisible()).toBe(false);
        expect(await page.locator(".creation-chat-user").getByText("图片", { exact: true }).count()).toBe(0);
        expect(chatBodies).toHaveLength(1);
        expect(chatBodies[0].questionAnswer).toEqual({ turnId: "t1", questionId: "q1", optionId: "1", text: "图片" });
        const answeredTurn = { ...initialTurn, turnId: "t2", userText: "图片", reply: "准备图片草稿", questionAnswer: chatBodies[0].questionAnswer };
        finish(0, answeredTurn);
        history = [...history, answeredTurn];
        await page.reload(); await summary.waitFor();
        expect(await receipt.locator("ol").isVisible()).toBe(false);
        await summary.press("Enter");
        expect(await receipt.getByText(question.question, { exact: true }).isVisible()).toBe(true);
        expect(await receipt.locator("li").innerText()).toContain("图片");
        expect(await page.locator(".creation-question").count()).toBe(0);
        expect(await page.getByText(initialTurn.reply, { exact: true }).count()).toBe(0);
        expect(await receipt.count()).toBe(1);
        expect(await page.locator(".creation-chat-user").getByText("图片", { exact: true }).count()).toBe(0);
        expect(confirmCount).toBe(0);
    } finally { await page.close(); }
});

test("grouped questions preserve drafts when going back and submit once at the end", async () => {
    history = [{ ...initialTurn, questions: [
        { ...question, groupId: "g1", status: "waiting_user", options: question.options.map(option => ({ ...option, recommended: option.id === "1" })) },
        { id: "q2", groupId: "g1", status: "waiting_user", question: "想要什么风格？", options: [{ id: "1", label: "复古", recommended: true }, { id: "2", label: "现代" }] },
    ] }];
    const page = await open();
    try {
        const card = page.getByRole("region", { name: "创作澄清问题" });
        const first = card.getByRole("heading", { name: question.question });
        const second = card.getByRole("heading", { name: "想要什么风格？" });
        const header = card.locator("header");
        const next = header.getByRole("button", { name: "下一题", exact: true });
        const previous = header.getByRole("button", { name: "上一题", exact: true });
        const image = card.getByRole("radio", { name: "图片（推荐） 先生成一张图" });
        const note = card.getByRole("textbox", { name: "你的回答" });
        const confirm = card.locator("footer").getByRole("button", { name: "确定", exact: true });
        await first.waitFor();
        expect(await second.count()).toBe(0);
        expect(await previous.isDisabled()).toBe(true);
        expect(await next.isDisabled()).toBe(true);
        expect(await confirm.isDisabled()).toBe(true);
        expect(await note.isVisible()).toBe(true);
        expect(await image.getAttribute("aria-checked")).toBe("false");
        await image.click();
        expect(await confirm.isEnabled()).toBe(true);
        await note.fill("一只可爱的狗");
        await confirm.click();
        await second.waitFor();
        expect(chatBodies).toHaveLength(0);
        expect(await card.getByRole("button", { name: /^用默认/ }).count()).toBe(0);
        expect(await card.getByRole("radio", { name: "复古（推荐）", exact: true }).getAttribute("aria-checked")).toBe("false");
        expect(await card.getByRole("radio", { name: "现代", exact: true }).isVisible()).toBe(true);
        expect(await first.count()).toBe(0);
        expect(await next.isDisabled()).toBe(true);
        expect(await confirm.isDisabled()).toBe(true);
        expect(await note.isVisible()).toBe(true);
        await note.fill("柔和自然光");
        expect(await confirm.isEnabled()).toBe(true);
        await previous.click();
        expect(await image.getAttribute("aria-checked")).toBe("true");
        expect(await note.inputValue()).toBe("一只可爱的狗");
        await note.fill("一只窗边的猫");
        await next.click();
        expect(await note.inputValue()).toBe("柔和自然光");
        expect(chatBodies).toHaveLength(0);
        await confirm.click();
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies).toHaveLength(1);
        expect(chatBodies[0].questionAnswers).toEqual([
            { turnId: "t1", questionId: "q1", optionId: "1", text: "图片；一只窗边的猫" },
            { turnId: "t1", questionId: "q2", text: "柔和自然光" },
        ]);
        finish(0, { reply: "已收到回答。", questionAnswers: chatBodies[0].questionAnswers });
        await page.getByText("已收到回答。", { exact: true }).waitFor();
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("cancelling an assistant question exits waiting and survives reload", async () => {
    const pendingQuestion = { ...question, groupId: "g1", status: "waiting_user" };
    history = [{ ...initialTurn, questions: [pendingQuestion] }];
    const page = await open();
    try {
        const cancellations: unknown[] = [];
        await page.route("**/api/assistant/questions/cancel", async route => {
            cancellations.push(route.request().postDataJSON());
            history = [{ ...initialTurn, questions: [{ ...pendingQuestion, status: "cancelled" }] }];
            await route.fulfill({ json: { code: 0, data: { questionIds: [question.id] }, msg: "ok" } });
        });
        const cancel = page.getByRole("button", { name: "取消追问", exact: true });
        await page.getByText("等待你的回答", { exact: true }).waitFor();
        await cancel.click();
        await page.getByText("已取消追问", { exact: true }).waitFor();
        expect(cancellations).toEqual([{ scope: { kind: "creation", id: "creation-A" }, sessionId: "s1", turnId: "t1", groupId: "g1" }]);
        expect(await page.getByText("等待你的回答", { exact: true }).count()).toBe(0);
        await page.reload();
        await page.getByText("已取消追问", { exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "发送回答", exact: true }).count()).toBe(0);
        expect(chatBodies).toHaveLength(0);
        const composer = page.getByRole("textbox", { name: "给助手的消息" });
        await composer.fill("换个话题");
        const nextMessage = page.waitForRequest(request =>
            new URL(request.url()).pathname === "/api/assistant/chat" && request.method() === "POST",
        );
        await composer.press("Enter");
        expect((await nextMessage).postDataJSON().message).toBe("换个话题");
    } finally { await page.close(); }
});

test("question selection with added requirements remains one complete user message", async () => {
    history = [{ ...initialTurn, questions: [question] }];
    const page = await open();
    try {
        await page.getByRole("radio", { name: "图片 先生成一张图" }).click();
        await page.getByRole("textbox", { name: "补充创作要求" }).fill("保留自然光");
        await page.getByRole("button", { name: "发送回答", exact: true }).click();
        await page.locator(".creation-chat-user").getByText("图片；保留自然光", { exact: true }).waitFor();
        expect(await page.getByText("已选择：图片", { exact: true }).count()).toBe(0);
        expect(await page.locator(".creation-question").count()).toBe(0);
        finish(0, { reply: "好的，使用自然光。", questionAnswer: chatBodies[0].questionAnswer });
        history = [{ ...initialTurn, questions: [question] }, { ...initialTurn, turnId: "t2", userText: chatBodies[0].message, reply: "好的，使用自然光。", questionAnswer: chatBodies[0].questionAnswer }];
        await page.reload(); await page.getByText("好的，使用自然光。", { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-user").getByText("图片；保留自然光", { exact: true }).count()).toBe(1);
        expect(await page.locator(".creation-question-history").count()).toBe(0);
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("question admission failure keeps choices available and ordinary matching text stays visible", async () => {
    history = [{ ...initialTurn, questions: [question] }]; rejectChat = true;
    const page = await open();
    try {
        await page.getByRole("radio", { name: "图片 先生成一张图" }).click();
        await page.getByRole("button", { name: "发送回答", exact: true }).click();
        await page.locator(".creation-question [role=alert]").waitFor();
        expect(await page.locator(".creation-question").count()).toBe(1);
        expect(await page.getByRole("radio", { name: "图片 先生成一张图" }).getAttribute("aria-checked")).toBe("true");
        expect(await page.getByText("已选择：图片", { exact: true }).count()).toBe(0);
        history = [{ ...initialTurn, questions: [question] }, { ...initialTurn, turnId: "t2", userText: "图片" }];
        await page.reload(); await page.locator(".creation-chat-user").getByText("图片", { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-user").getByText("图片", { exact: true }).count()).toBe(1);
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("text and prompt requests do not masquerade as media generation", async () => {
    const page = await open();
    try {
        for (const text of ["写一段故事", "只帮我写一段图片提示词", "分析参考图的构图，不生成"]) {
            await send(page, text);
            expect(await page.getByLabel("图片生成占位").count()).toBe(0);
            expect(await page.getByLabel("视频生成占位").count()).toBe(0);
            finish(streams.length - 1, { reply: "这是本次文字分析。" });
            await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        }
        expect(confirmCount).toBe(0); expect(prepareCount).toBe(0); expect(Object.keys(tasks)).toHaveLength(0);
    } finally { await page.close(); }
});

test("answering a question preserves the unsent request and its attachments", async () => {
    history = [{ ...initialTurn, questions: [question] }];
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("这段需求稍后发送");
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "未发送.txt", mimeType: "text/plain", buffer: Buffer.from("参考资料") });
        await editor.locator(".canvas-resource-inline-mention").filter({ hasText: "未发送.txt" }).waitFor();
        await page.getByRole("radio", { name: "图片 先生成一张图" }).click();
        await page.getByRole("button", { name: "发送回答", exact: true }).click();
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(await editor.innerText()).toContain("这段需求稍后发送");
        expect(await editor.locator(".canvas-resource-inline-mention").filter({ hasText: "未发送.txt" }).count()).toBe(1);
        expect(chatBodies[0].questionAnswer.questionId).toBe("q1");
        expect(chatBodies[0].attachments || []).toHaveLength(0);
        finish(0, { reply: "已收到方向。", questionAnswer: chatBodies[0].questionAnswer });
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies[1].message).toContain("这段需求稍后发送");
        expect(chatBodies[1].message).toMatch(/@\[(?:asset|attachment):/);
        expect(chatBodies[1].attachments[0].resourceId).toBe("uploaded-未发送.txt");
        expect(chatBodies[1].clientRequestId).not.toBe(chatBodies[0].clientRequestId);
        finish(1); expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("stopping a reply has one pending request and never cancels the independent video", async () => {
    history = [initialTurn]; const draft = makeDraft("independent-video", "video", "submitted");
    draft.submissions = [{ id: "s", taskId: "independent-video" }]; drafts = [draft];
    tasks["independent-video"] = baseTask("independent-video", { type: "canvas_video" });
    let release!: () => void; assistantCancelHold = new Promise(resolve => { release = resolve; });
    const page = await open();
    try {
        await send(page, "补充说明这个镜头");
        expect(await page.locator(".canvas-assistant-composer-actions button").count()).toBe(1);
        expect(await page.getByRole("button", { name: "补充", exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "停止回复", exact: true }).evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click(); });
        await page.waitForFunction(() => (document.querySelector(".canvas-assistant-composer-actions button:last-child") as HTMLButtonElement)?.disabled === true);
        expect(assistantCancelCount).toBe(1); expect(mediaCancelCount).toBe(0);
        history = [...history, { ...initialTurn, turnId: "t2", cancelled: true }];
        release();
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        expect(await page.locator(".canvas-assistant-composer-actions button").count()).toBe(1);
        await page.getByLabel("视频生成占位").waitFor();
        expect(tasks["independent-video"].status).toBe("running");
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("下一版要求");
        expect(await page.getByRole("button", { name: "发送", exact: true }).isEnabled()).toBe(true);
        expect(mediaCancelCount).toBe(0); expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

for (const kind of ["image", "video"]) for (const resultState of ["FAILED_RETRYABLE", "FAILED_PERMANENT"]) {
    test(`unsubmitted ${kind} request with ${resultState} does not claim a work needs saving`, async () => {
        history = [initialTurn]; const draft = makeDraft("not-sent", kind, "submitted");
        draft.submissions = [{ id: "s", taskId: "not-sent" }]; drafts = [draft];
        tasks["not-sent"] = baseTask("not-sent", { type: `canvas_${kind}`, status: "failed", stage: "任务失败", resultState, errorCode: "request_not_sent", error: "未能连接服务，本次请求尚未提交" });
        const page = await open(390, true);
        try {
            const result = page.locator('[data-task-id="not-sent"]');
            await result.getByRole("alert").filter({ hasText: "本次请求尚未提交" }).waitFor();
            expect(await result.getByRole("alert").count()).toBe(1);
            expect(await result.getByRole("button", { name: "重试", exact: true }).count()).toBe(1);
            expect(await result.getByText("作品尚未保存完整", { exact: false }).count()).toBe(0);
            expect(await result.getByText("已显示的作品仍可预览", { exact: false }).count()).toBe(0);
            expect(await result.getByRole("button", { name: /重新读取结果|重试保存|继续保存/ }).count()).toBe(0);
            expect(await result.locator(".creation-chat-hint").count()).toBe(0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            expect(deliveryRecoverCount).toBe(0); expect(confirmCount).toBe(0); expect(createCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
        } finally { await page.close(); }
    });
}

test("successful generation keeps observing delivery and reconnects without another generation", async () => {
    history = [initialTurn]; const draft = makeDraft("delivery", "image", "submitted");
    draft.submissions = [{ id: "s", taskId: "delivery" }]; drafts = [draft];
    tasks.delivery = baseTask("delivery", { status: "succeeded", resultState: "MATERIALIZING", completedAt: new Date().toISOString() });
    const page = await open(390, true);
    try {
        await page.locator(".creation-media-state .creation-image-progress").waitFor();
        expect(await page.locator(".creation-task-status").innerText()).toContain("正在存入素材库");
        expect(await page.locator(".creation-task-status-progress").count()).toBe(0);
        expect(await page.getByText("任务已完成，但结果无法解析", { exact: false }).count()).toBe(0);
        expect(await page.getByRole("progressbar").count()).toBe(1);
        taskReadFailure = true;
        await page.getByRole("button", { name: "重新连接状态", exact: true }).waitFor();
        expect(await page.getByLabel("图片生成占位").count()).toBe(1);
        taskReadFailure = false;
        tasks.delivery = { ...tasks.delivery, resultState: "READY", resultJson: JSON.stringify({ images: [{ url: "https://expired.example/output.png" }] }), outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", providerArtifactRef: "resource:media", materializedAssetId: "delivered-asset" }] };
        await page.getByRole("button", { name: "重新连接状态", exact: true }).click();
        await page.getByRole("button", { name: "继续修改", exact: true }).waitFor();
        expect(await page.getByLabel("图片生成占位").count()).toBe(0);
        expect(confirmCount).toBe(0); expect(saveCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("delivery-only recovery preserves ready outputs and requests saving on the original task", async () => {
    history = [initialTurn]; const draft = makeDraft("partial-delivery", "image", "submitted");
    draft.submissions = [{ id: "s", taskId: "partial-delivery" }]; drafts = [draft];
    tasks["partial-delivery"] = baseTask("partial-delivery", { status: "succeeded", resultState: "FAILED_RETRYABLE", resultJson: JSON.stringify({ images: [{ storageKey: "resource:media" }, null] }), outputs: [{ outputIndex: 0, mediaType: "image", materializedAssetId: "ready-asset" }, { outputIndex: 1, mediaType: "image", materializationErrorCode: "download_failed" }] });
    const page = await open();
    try {
        await page.getByRole("button", { name: "预览生成图片" }).waitFor();
        expect(await page.getByText("作品尚未保存完整", { exact: false }).count()).toBe(0);
        expect(await page.getByText("有 1 项没存进素材库，已显示的作品仍可预览。", { exact: false }).count()).toBe(1);
        await page.getByRole("button", { name: "重试保存", exact: true }).click();
        await page.getByText("已保存 1/2 项作品，入库中。", { exact: true }).waitFor();
        expect(deliveryRecoverCount).toBe(1); expect(confirmCount).toBe(0); expect(saveCount).toBe(0);
        tasks["partial-delivery"] = { ...tasks["partial-delivery"], resultState: "READY", resultJson: JSON.stringify({ images: [{ storageKey: "resource:media" }, { storageKey: "resource:media" }] }), outputs: [{ outputIndex: 0, mediaType: "image", materializedAssetId: "ready-asset" }, { outputIndex: 1, mediaType: "image", materializedAssetId: "restored-asset" }] };
        await page.waitForFunction(() => document.querySelectorAll('[aria-label="预览生成图片"]').length === 2);
        expect(await page.getByText("已保存 1/2 项作品，入库中。", { exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "重试保存", exact: true }).count()).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("single preview explains saving and clears stale progress after durable completion", async () => {
    history = [initialTurn]; const draft = makeDraft("single-delivery", "image", "submitted");
    draft.submissions = [{ id: "s", taskId: "single-delivery" }]; drafts = [draft];
    const staleDelivery = { outputs: [{ outputIndex: 0, downloadedBytes: 50, totalBytes: 100, bytesPerSecond: 0, state: "retrying" }] };
    tasks["single-delivery"] = baseTask("single-delivery", { status: "succeeded", resultState: "MATERIALIZING", resultJson: JSON.stringify({ images: [{ storageKey: "resource:media" }] }), outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", providerArtifactRef: "resource:media" }] });
    const page = await open(390, true);
    try {
        await page.getByRole("button", { name: "预览生成图片" }).waitFor();
        await page.locator(".creation-media-frame .creation-image-progress").waitFor();
        expect(await page.locator(".creation-task-status").innerText()).toContain("正在存入素材库");
        expect(await page.locator(".creation-task-status-progress").count()).toBe(0);
        expect(await page.getByText("部分作品已就绪", { exact: false }).count()).toBe(0);
        tasks["single-delivery"] = { ...tasks["single-delivery"], resultState: "READY", delivery: staleDelivery, outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", materializedAssetId: "saved-single" }] };
        await page.locator(".creation-media-frame .creation-image-progress").waitFor({ state: "detached" });
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[aria-label="继续修改"]')?.disabled);
        expect(await page.getByRole("progressbar").count()).toBe(0);
        expect(await page.getByText("下载中断", { exact: false }).count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.reload();
        await page.getByRole("button", { name: "预览生成图片" }).waitFor();
        expect(await page.getByText("正在存进素材库", { exact: false }).count()).toBe(0);
        expect(await page.getByRole("progressbar").count()).toBe(0);
        expect(deliveryRecoverCount).toBe(0); expect(confirmCount).toBe(0); expect(saveCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("save recovery failure is actionable and retry never submits another generation", async () => {
    history = [initialTurn]; const draft = makeDraft("retry-delivery", "image", "submitted");
    draft.submissions = [{ id: "s", taskId: "retry-delivery" }]; drafts = [draft];
    tasks["retry-delivery"] = baseTask("retry-delivery", { status: "succeeded", resultState: "FAILED_RETRYABLE", resultJson: JSON.stringify({ images: [{ storageKey: "resource:media" }] }), outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", materializationErrorCode: "download_failed" }] });
    deliveryRecoverFailure = true;
    const page = await open(390, true);
    try {
        await page.getByRole("button", { name: "重试保存", exact: true }).click();
        await page.getByRole("alert").filter({ hasText: "暂时未能恢复保存，已有作品仍保留，请稍后重试。" }).waitFor();
        expect(await page.getByRole("button", { name: "预览生成图片" }).count()).toBe(1);
        deliveryRecoverFailure = false;
        await page.getByRole("button", { name: "重试保存", exact: true }).click();
        await page.getByRole("progressbar", { name: "入库中", exact: true }).waitFor();
        expect(deliveryRecoverCount).toBe(2); expect(confirmCount).toBe(0); expect(saveCount).toBe(0); expect(createCount).toBe(0);
        expect(await page.getByRole("alert").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        tasks["retry-delivery"] = { ...tasks["retry-delivery"], resultState: "READY", outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", materializedAssetId: "saved-retry" }] };
        await page.getByRole("progressbar", { name: "入库中", exact: true }).waitFor({ state: "detached" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const [id, stage, resultState, actionLabel] of [["paused-delivery", "delivery_paused", "FAILED_RETRYABLE", "继续保存"], ["permanent-delivery", "delivery_failed", "FAILED_PERMANENT", "重新读取结果"]]) {
    test(`${id} exposes the appropriate save action despite stale download progress`, async () => {
        history = [initialTurn]; const draft = makeDraft(id, "image", "submitted");
        draft.submissions = [{ id: "s", taskId: id }]; drafts = [draft];
        tasks[id] = baseTask(id, { status: "succeeded", stage, resultState, resultJson: JSON.stringify({ images: [{ storageKey: "resource:media" }] }), outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", materializationErrorCode: "download_failed" }], delivery: { outputs: [{ outputIndex: 0, downloadedBytes: 50, totalBytes: 100, bytesPerSecond: 0, state: "retrying" }] } });
        const page = await open();
        try {
            await page.getByRole("button", { name: "预览生成图片" }).waitFor();
            expect(await page.getByText("正在重试", { exact: false }).count()).toBe(0);
            expect(await page.getByRole("button", { name: "重试保存", exact: true }).count()).toBe(0);
            await page.getByRole("button", { name: actionLabel, exact: true }).click();
            if (resultState === "FAILED_PERMANENT") expect(deliveryRecoverCount).toBe(0);
            else {
                await page.getByRole("progressbar", { name: "下载重试中", exact: true }).waitFor();
                expect(deliveryRecoverCount).toBe(1);
            }
            expect(confirmCount).toBe(0); expect(saveCount).toBe(0); expect(createCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
        } finally { await page.close(); }
    });
}

for (const [stage, title, actionLabel] of [["delivery_paused", "作品保存已暂停", "继续保存"], ["delivery_timed_out", "作品保存超时", "重试保存"]]) {
    test(`${stage} without a preview resumes the original save instead of showing an empty result`, async () => {
        history = [initialTurn]; const draft = makeDraft(stage, "image", "submitted");
        draft.submissions = [{ id: "s", taskId: stage }]; drafts = [draft];
        tasks[stage] = baseTask(stage, { status: "succeeded", stage, resultState: "MATERIALIZING", outputs: [{ outputIndex: 0, mediaType: "image", providerArtifactRef: "original-output" }], delivery: { outputs: [{ outputIndex: 0, downloadedBytes: 50, totalBytes: 100, bytesPerSecond: 0, state: "retrying" }] } });
        const page = await open(390, true);
        try {
            await page.getByText(title, { exact: true }).waitFor();
            expect(await page.getByText("任务结束但没有可用结果", { exact: true }).count()).toBe(0);
            expect(await page.getByText("已显示的作品仍可预览", { exact: false }).count()).toBe(0);
            expect(await page.getByLabel("图片生成占位").count()).toBe(0);
            expect(await page.getByRole("button", { name: actionLabel, exact: true }).count()).toBe(1);
            await page.getByRole("button", { name: actionLabel, exact: true }).click();
            await page.getByLabel("图片生成占位").waitFor();
            await page.getByText("下载中断，正在重试", { exact: true }).waitFor();
            expect(await page.locator(".creation-failure").count()).toBe(0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
            expect(deliveryRecoverCount).toBe(1); expect(confirmCount).toBe(0); expect(saveCount).toBe(0); expect(createCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
        } finally { await page.close(); }
    });
}

for (const kind of ["image", "video"] as const) test(`media ${kind} keeps generation available and blocks duplicate submission without cancellation`, async () => {
    history = [initialTurn];
    const existing = makeDraft("existing-" + kind, kind, "submitted");
    existing.submissions = [{ id: "existing-sub", taskId: "existing-" + kind }];
    drafts = [existing]; tasks["existing-" + kind] = baseTask("existing-" + kind, { type: "canvas_" + kind });
    let release!: () => void;
    directHold = new Promise<void>(resolve => { release = resolve; });
    const page = await open();
    try {
        const placeholderLabel = kind === "image" ? "图片生成占位" : "视频生成占位";
        const actionLabel = kind === "image" ? "生成图片" : "生成视频";
        await page.getByLabel(placeholderLabel).waitFor();
        await chooseMode(page, kind);
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("第一个新版本");
        expect(await page.getByRole("button", { name: actionLabel, exact: true }).isEnabled()).toBe(true);
        expect(await page.getByRole("button", { name: "取消生成", exact: true }).count()).toBe(0);
        const admitted = page.waitForResponse(response => response.url().endsWith("/api/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: actionLabel, exact: true }).click();
        await admitted;
        await page.getByRole("button", { name: "正在提交", exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.textContent === "");
        await editor.fill("第二个新版本");
        await chooseMode(page, "text");
        expect(await page.getByRole("button", { name: "正在提交", exact: true }).isDisabled()).toBe(true);
        expect(await page.getByRole("button", { name: "停止回复", exact: true }).count()).toBe(0);
        await editor.press("Enter");
        await chooseMode(page, kind);
        const prepared = { ...initialTurn, turnId: "t2", userText: "第一个新版本", reply: "", clientRequestId: chatBodies[0].clientRequestId, generationPreparation: kind, generationContext: { status: "ready", operation: "create", prompt: "第一个新版本", references: [] } };
        history = [...history, prepared];
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        finish(0, prepared); await submitted;
        expect(await page.getByRole("button", { name: "正在提交", exact: true }).isDisabled()).toBe(true);
        await editor.press("Enter");
        expect(chatBodies).toHaveLength(1); expect(directBodies).toHaveLength(1);
        release();
        await page.waitForFunction(label => document.querySelectorAll(`[aria-label="${label}"]`).length === 2, placeholderLabel);
        await page.waitForFunction(label => Boolean(document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]:not(:disabled)`)), actionLabel);
        const nextAdmitted = page.waitForResponse(response => response.url().endsWith("/api/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: actionLabel, exact: true }).click();
        await nextAdmitted;
        const nextPrepared = { ...prepared, turnId: "t3", userText: "第二个新版本", clientRequestId: chatBodies[1].clientRequestId, generationContext: { ...prepared.generationContext, prompt: "第二个新版本" } };
        history = [...history, nextPrepared]; finish(1, nextPrepared);
        await page.waitForFunction(label => document.querySelectorAll(`[aria-label="${label}"]`).length === 3, placeholderLabel);
        expect(directBodies).toHaveLength(2);
        expect(directBodies.map(body => body.draft.prompt)).toEqual(["第一个新版本", "第二个新版本"]);
        expect(directBodies[0].clientRequestId).not.toBe(directBodies[1].clientRequestId);
        expect(Object.values(tasks).every(task => task.status === "running")).toBe(true);
        expect(assistantCancelCount).toBe(0); expect(mediaCancelCount).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

test("historical cancellation does not block new video generation or discard a late successful work", async () => {
    history = [initialTurn]; const draft = makeDraft("cancel-race", "video", "submitted");
    draft.submissions = [{ id: "s", taskId: "cancel-race" }]; drafts = [draft]; videoMedia = true;
    tasks["cancel-race"] = baseTask("cancel-race", { type: "canvas_video", providerCancelStatus: "requested" });
    const page = await open();
    try {
        await page.getByLabel("视频生成占位").waitFor();
        await chooseMode(page, "video");
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("再做一个版本");
        expect(await page.locator(".canvas-assistant-composer-actions button").count()).toBe(1);
        expect(await page.getByRole("button", { name: "生成视频", exact: true }).isEnabled()).toBe(true);
        expect(await page.getByRole("button", { name: "取消生成", exact: true }).count()).toBe(0);
        await page.getByText("取消待确认", { exact: true }).waitFor();
        expect(await page.locator(".canvas-assistant-composer-actions button").count()).toBe(1);
        expect(mediaCancelCount).toBe(0);
        expect(await page.getByText("渠道已确认取消", { exact: true }).count()).toBe(0);
        tasks["cancel-race"] = { ...tasks["cancel-race"], status: "succeeded", providerCancelStatus: "uncertain", resultState: "READY", resultJson: JSON.stringify({ video: { storageKey: "resource:media" } }), outputs: [{ outputIndex: 0, mediaType: "video", materializedAssetId: "late-video" }] };
        await page.getByLabel("生成视频预览").waitFor();
        await page.getByRole("button", { name: "生成视频", exact: true }).waitFor();
        expect(await page.locator(".canvas-assistant-composer-actions button").count()).toBe(1);
        expect(await page.getByText("取消待确认", { exact: true }).count()).toBe(0);
        await page.reload(); await page.getByLabel("生成视频预览").waitFor();
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) for (const width of [375, 390, 1280]) test("media, questions and plan preserve theme and fit viewport " + width + " dark=" + dark, async () => {
    history = [{ ...initialTurn, questions: [question], plan }];
    const draft = makeDraft("video-1", "video", "submitted"); draft.submissions = [{ id: "s", taskId: "video-task" }]; drafts = [draft]; tasks["video-task"] = baseTask("video-task", { type: "canvas_video", progress: 0, inputJson: JSON.stringify({ config: { size: "9:16" } }) });
    const page = await open(width, dark);
    try {
        await page.getByLabel("视频生成占位").waitFor();
        expect(await page.getByRole("progressbar").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const style = await page.locator(".creation-media-pending").evaluate(element => ({ image: getComputedStyle(element).backgroundColor, animation: getComputedStyle(element, "::before").animationName }));
        expect(style.animation).toBe("none"); expect(style.image).not.toContain("rgb(59, 130, 246)");
        const rect = await page.getByLabel("视频生成占位").boundingBox();
        expect(Math.abs(rect!.width / rect!.height - 9 / 16)).toBeLessThan(.01);
        await page.getByLabel("视频生成占位").scrollIntoViewIfNeeded();
        expect(pageErrors.get(page)).toEqual([]);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/" + width + "-" + (dark ? "dark" : "light") + ".png" });
        await chooseMode(page, "video");
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("继续生成一个视频");
        expect(await page.getByRole("button", { name: "生成视频", exact: true }).isEnabled()).toBe(true);
        expect(await page.getByRole("button", { name: "取消生成", exact: true }).count()).toBe(0);
        expect(mediaCancelCount).toBe(0);
        expect(confirmCount).toBe(0);
    } finally { await page.close(); }
});

test("partial failure retries only the failed item and preserves successful outputs", async () => {
    history = [initialTurn];
    const draft = makeDraft("batch", "image", "submitted");
    draft.submissions = [{ id: "good", taskId: "good" }, { id: "bad", taskId: "bad" }]; drafts = [draft];
    tasks.good = baseTask("good", { status: "succeeded", resultJson: JSON.stringify({ images: [null, { storageKey: "resource:media" }, { storageKey: "resource:media" }] }), outputs: [{ outputIndex: 1, mediaType: "image", materializedAssetId: "asset-1" }, { outputIndex: 2, mediaType: "image", materializedAssetId: "asset-2" }] });
    tasks.bad = baseTask("bad", { status: "failed", error: "HTTP 503 Service Unavailable" });
    const page = await open();
    try {
        await page.getByText("模型服务暂时不可用", { exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelectorAll('button[aria-label="预览生成图片"]').length === 2);
        expect(await page.getByRole("button", { name: "预览生成图片" }).count()).toBe(2);
        await page.getByRole("button", { name: "重试", exact: true }).click();
        await page.getByLabel("图片生成占位").waitFor();
        expect(retriedTaskIds).toEqual(["bad"]);
        expect(directBodies).toHaveLength(0);
        expect(drafts).toHaveLength(1);
        expect(Object.keys(tasks)).toEqual(["good", "bad"]);
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(saveCount).toBe(0); expect(confirmCount).toBe(0);
        expect(await page.getByRole("button", { name: "预览生成图片" }).count()).toBe(2);
        await page.reload();
        await page.getByLabel("图片生成占位").waitFor();
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(directBodies).toHaveLength(0);
        expect(retriedTaskIds).toEqual(["bad"]);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`creation business failure shows its reason and action dark=${dark}`, async () => {
    history = [initialTurn];
    const draft = makeDraft("business-failure", "image", "submitted");
    const cases = [
        { id: "moderation", code: "moderation_input", reason: "提示词或参考素材未通过内容安全审核", action: "请调整提示词或参考素材后重新生成" },
        { id: "quota", code: "quota_user", reason: "当前账号可用额度不足", action: "请检查账号余额，补充额度或调整令牌、套餐额度后重试" },
        { id: "auth", code: "auth", reason: "模型服务鉴权失败", action: "请检查 API Key 后重试" },
        { id: "parameters", code: "invalid_params", reason: "模型不接受当前参数", action: "请检查模型、尺寸、时长、格式或数量后重试" },
    ];
    draft.submissions = cases.map(item => ({ id: item.id, taskId: item.id })); drafts = [draft];
    for (const item of cases) tasks[item.id] = baseTask(item.id, { status: "failed", errorCode: item.code, error: item.reason, failureDiagnostics: { source: "upstream_response", httpStatus: 200 } });
    const page = await open(dark ? 375 : 1280, dark, true);
    try {
        for (const item of cases) {
            const failure = page.locator(`[data-task-id="${item.id}"] .creation-media-state`);
            await failure.getByText(item.reason, { exact: true }).waitFor();
            expect(await failure.textContent()).not.toContain("正在确认结果");
            await failure.locator(".creation-media-failure").click();
            const dialog = page.getByRole("dialog");
            await dialog.getByText(item.action, { exact: true }).waitFor();
            expect(await dialog.locator("pre").innerText()).toContain(item.code);
            await dialog.getByRole("button", { name: "关闭", exact: true }).click();
            await dialog.waitFor({ state: "hidden" });
        }
        expect(await page.locator('[data-task-id="moderation"]').getByRole("button", { name: "重试", exact: true }).count()).toBe(0);
        expect(directBodies).toHaveLength(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        const moderation = page.locator('[data-task-id="moderation"] .creation-media-state');
        await moderation.scrollIntoViewIfNeeded();
        await moderation.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/business-failure-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`unified failure layout copies safe diagnostics on narrow screens dark=${dark}`, async () => {
    const recordId = "cda5fe98-3ccd-4c2d-a2e7-36f520013b28";
    const failureSummary = { reason: "模型服务暂时不可用", action: "请稍后重试" };
    history = [{ ...initialTurn, turnId: recordId, reply: "", error: "HTTP 503 Service temporarily unavailable", failureSummary }];
    const page = await open(375, dark, true);
    try {
        const failure = page.locator(".creation-failure");
        await failure.getByText(failureSummary.reason, { exact: true }).waitFor();
        expect(await failure.getByRole("button", { name: "重试", exact: true }).isEnabled()).toBe(true);
        expect(await failure.innerText()).not.toContain("HTTP");
        expect(await failure.getByRole("link").count()).toBe(0);
        expect(await failure.innerText()).not.toContain(recordId);
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await failure.getByRole("button", { name: "复制错误", exact: true }).click();
        const diagnostics = await page.evaluate(() => navigator.clipboard.readText());
        expect(diagnostics).toContain(recordId);
        expect(diagnostics).toContain(failureSummary.reason);
        expect(diagnostics).toContain(failureSummary.action);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await failure.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/failure-layout-${dark ? "dark" : "light"}.png` });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"]) test(`unified ${kind} failure retries the same task across a lost response and reload`, async () => {
    history = [initialTurn]; const draft = makeDraft("failure-" + kind, kind, "submitted");
    draft.run.state.references = ["media"]; draft.submissions = [{ id: "s", taskId: "failure-" + kind }]; drafts = [draft];
    const original = baseTask("failure-" + kind, { type: "canvas_" + kind, status: "failed", error: "HTTP 503 Service temporarily unavailable", prompt: draft.run.state.prompt, model: draft.run.state.model, inputJson: JSON.stringify({ referenceImages: [{ storageKey: "resource:media" }], size: "16:9" }) });
    tasks[original.id] = original;
    const page = await open(390, true, true);
    try {
        await page.getByText("模型服务暂时不可用", { exact: true }).waitFor();
        const failure = page.locator(".creation-media-state");
        expect(await failure.textContent()).not.toContain("HTTP");
        expect(await failure.getByRole("button", { name: "复制错误", exact: true }).count()).toBe(1);
        expect(await failure.innerText()).not.toContain(`failure-${kind}`);
        retryReplyLost = true;
        await failure.getByRole("button", { name: "重试", exact: true }).click();
        await page.getByLabel(kind === "video" ? "视频生成占位" : "图片生成占位").waitFor();
        expect(retriedTaskIds).toEqual([original.id]);
        expect(directBodies).toHaveLength(0); expect(drafts).toHaveLength(1);
        expect(Object.keys(tasks)).toEqual([original.id]);
        expect(tasks[original.id]).toMatchObject({ prompt: original.prompt, model: original.model, inputJson: original.inputJson, createdAt: original.createdAt });
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        await page.reload();
        await page.getByLabel(kind === "video" ? "视频生成占位" : "图片生成占位").waitFor();
        expect(retriedTaskIds).toEqual([original.id]);
        expect(directBodies).toHaveLength(0); expect(drafts).toHaveLength(1);
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(pageErrors.get(page)).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/failure-" + kind + ".png" });
    } finally { await page.close(); }
});

test("unified text failure retries original content and retains the partial reply", async () => {
    history = [{ ...initialTurn, turnId: "text-failure", userText: "写猫的故事", reply: "已完成的开头。", error: "HTTP 503", attachments: [{ resourceId: "media", kind: "image", name: "参考图", mimeType: "image/png", bytes: 220, purpose: "analysis" }] }];
    const page = await open();
    try {
        await page.getByText("回复未完成", { exact: true }).waitFor();
        await page.getByText("已完成的开头。", { exact: true }).waitFor();
        const failure = page.locator(".creation-failure");
        expect(await failure.getByRole("button", { name: "复制错误", exact: true }).count()).toBe(1);
        expect(await failure.innerText()).not.toContain("text-failure");
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("还没发送的新想法");
        const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await failure.getByRole("button", { name: "重试", exact: true }).click();
        await admitted;
        await page.getByText("正在理解你的需求", { exact: true }).waitFor();
        expect(chatBodies).toHaveLength(1); expect(chatBodies[0].message).toBe("写猫的故事");
        expect(chatBodies[0].retryOfTurnId).toBe("text-failure");
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(chatBodies[0].attachments[0].resourceId).toBe("media");
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).innerText()).toBe("还没发送的新想法");
        streams[0].enqueue(line({ type: "text_delta", delta: "重试中保留的正文。" }));
        finish(0, { reply: "", error: "503" });
        await page.getByText("重试中保留的正文。", { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        await page.reload();
        await page.getByText("写猫的故事", { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(chatBodies).toHaveLength(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("media preparation retry retains the original prompt model count and options", async () => {
    const preferences = { requestId: "original-generation", model: "studio::image", count: 2, options: { size: "1:1", quality: "high" } };
    history = [{ ...initialTurn, turnId: "original-preparation", userText: "一只狗", reply: "", error: "HTTP 503", generationPreparation: "image", generationPreferences: preferences }];
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("还没发送的新想法");
        const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: "重试", exact: true }).click();
        await admitted;
        expect(chatBodies[0].retryOfTurnId).toBe("original-preparation");
        expect(chatBodies[0].message).toBe("一只狗");
        expect(chatBodies[0].generationPreparation).toBe("image");
        finish(0, { generationPreparation: "image", generationPreferences: preferences, generationContext: { status: "ready", operation: "create", prompt: "不应替换用户原文的模型扩写", references: [] } });
        await page.waitForFunction(() => document.querySelectorAll('[aria-label="图片生成占位"]').length === 2);
        expect(directBodies).toHaveLength(1);
        expect(directBodies[0]).toMatchObject({ clientRequestId: preferences.requestId, originTurnId: "original-preparation", draft: { prompt: "一只狗", model: preferences.model, count: 2, options: { size: "1:1", quality: "high" } } });
        expect(directBodies[0].request.prompt).toBe("一只狗");
        expect(drafts).toHaveLength(1);
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(await editor.innerText()).toBe("还没发送的新想法");
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll('[aria-label="图片生成占位"]').length === 2);
        expect(directBodies).toHaveLength(1);
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const manuallySelected of [false, true]) test(`image editing retains frozen output size despite a different reference ratio manuallySelected=${manuallySelected}`, async () => {
    const prompt = "透明背景，logo改成黑色";
    const preferences = { requestId: "edit-output-size", model: "studio::image", count: 1, options: { size: "1536x1024", quality: "high", transparentBackground: "false" }, ...(manuallySelected ? { imageSizeManuallySelected: true } : {}) };
    const attachment = { resourceId: "media", kind: "image", name: "logo.png", mimeType: "image/png", bytes: 220, width: 66, height: 96, purpose: "analysis" };
    history = [{ ...initialTurn, turnId: "edit-preparation", userText: prompt, reply: "", error: "HTTP 503", attachments: [attachment], generationPreparation: "image", generationPreferences: preferences }];
    const page = await open();
    try {
        const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: "重试", exact: true }).click();
        await admitted;
        expect(chatBodies[0].generationPreferences.options).toEqual(preferences.options);
        finish(0, { generationPreparation: "image", generationPreferences: preferences, generationContext: { schemaVersion: 1, status: "ready", operation: "edit", rawPrompt: prompt, prompt, historyRevision: "fixture", constraints: [], references: [{ resourceId: "media", role: "edit-target", attachment }] } });
        await page.getByLabel("图片生成占位", { exact: true }).waitFor();
        expect(directBodies).toHaveLength(1);
        expect(directBodies[0].draft.options).toMatchObject(preferences.options);
        expect(directBodies[0].request.input.config).toMatchObject(preferences.options);
        expect(directBodies[0].draft.references).toEqual(["media"]);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("media preparation retry reuses the run Go already submitted instead of submitting again", async () => {
    const preferences = { requestId: "go-submitted-generation", model: "studio::image", count: 2, options: { size: "1:1", quality: "high" } };
    history = [{ ...initialTurn, turnId: "original-preparation", userText: "一只狗", reply: "", error: "HTTP 503", generationPreparation: "image", generationPreferences: preferences }];
    const page = await open();
    try {
        const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: "重试", exact: true }).click();
        await admitted;
        // Go admits the settled retry under the original request identity before the turn ends.
        const run = makeDraft("go-" + preferences.requestId, "image", "submitted") as any;
        run.requestId = preferences.requestId; run.run.originTurnId = "original-preparation"; run.run.createdAt = new Date().toISOString();
        run.run.state = { ...run.run.state, prompt: "一只狗", model: preferences.model, count: 2, options: preferences.options };
        run.submissions = [0, 1].map(i => { const id = `${run.run.id}-${i}`; tasks[id] = baseTask(id); return { id: "sub-" + id, taskId: id }; });
        drafts.push(run);
        finish(0, { generationPreparation: "image", generationPreferences: preferences, generationContext: { status: "ready", operation: "create", prompt: "一只狗", references: [] } });
        await page.waitForFunction(() => document.querySelectorAll('[aria-label="图片生成占位"]').length === 2);
        expect(directBodies).toHaveLength(0);
        expect(drafts).toHaveLength(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`${kind} result recovery queries the original job without requeuing`, async () => {
    history = [initialTurn]; const draft = makeDraft("provider-failure", kind, "submitted");
    draft.submissions = [{ id: "s", taskId: "provider-failure" }]; drafts = [draft];
    tasks["provider-failure"] = baseTask("provider-failure", { type: `canvas_${kind}`, status: "failed", error: "HTTP 503", providerRequestId: "upstream-original", canQueryProviderResult: true });
    const page = await open();
    try {
        await page.getByRole("button", { name: "重新获取结果", exact: true }).waitFor();
        await page.waitForFunction(() => Boolean(document.querySelector('[data-task-id="provider-failure"]')));
        expect(retriedTaskIds).toHaveLength(0);
        providerStatus = "failed";
        await page.getByRole("button", { name: "重新获取结果", exact: true }).click();
        await page.getByText("生成未完成", { exact: true }).waitFor();
        expect(directBodies).toHaveLength(0); expect(retriedTaskIds).toHaveLength(0);
        expect(drafts).toHaveLength(1); expect(Object.keys(tasks)).toEqual(["provider-failure"]);
        expect(providerQueries).toBeGreaterThan(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("malformed task result can be reread and resource failures recover without another generation", async () => {
    history = [initialTurn]; const draft = makeDraft("recover", "image", "submitted");
    draft.submissions = [{ id: "recover", taskId: "recover" }]; drafts = [draft];
    tasks.recover = baseTask("recover", { status: "succeeded", resultJson: '{"images":[null,42]}' });
    const page = await open();
    let fileReads = 0;
    page.on("request", request => { if (new URL(request.url()).pathname === "/api/resources/media/file") fileReads++; });
    try {
        await page.getByText("任务结束但没有可用结果", { exact: true }).waitFor();
        mediaFailure = true; metadataFailure = true;
        tasks.recover = { ...tasks.recover, resultJson: JSON.stringify({ images: [{ storageKey: "resource:media" }] }), outputs: [{ outputIndex: 0, mediaType: "image", materializedAssetId: "asset-1" }] };
        await page.getByRole("button", { name: "重新读取结果", exact: true }).click();
        await page.getByRole("button", { name: "重新加载预览", exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "继续修改", exact: true }).isDisabled()).toBe(true);
        mediaFailure = false; metadataFailure = false;
        await page.getByRole("button", { name: "重新加载预览", exact: true }).click();
        await page.waitForFunction(() => { const image = document.querySelector<HTMLImageElement>('img[alt="生成结果"]'); return image?.complete && image.naturalWidth > 0; });
        expect(await page.getByRole("button", { name: "继续修改", exact: true }).isDisabled()).toBe(true);
        const previousFileReads = fileReads;
        const image = await page.locator('img[alt="生成结果"]').elementHandle();
        await page.getByRole("button", { name: "重新读取素材", exact: true }).click();
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="继续修改"]')?.disabled);
        expect(await page.getByRole("button", { name: "继续修改", exact: true }).isEnabled()).toBe(true);
        expect(fileReads).toBe(previousFileReads);
        expect(await image!.evaluate(element => element === document.querySelector('img[alt="生成结果"]') && element.isConnected)).toBe(true);
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("multiple drafts offer one copy action and continue with the selected output identity", async () => {
    history = [initialTurn];
    drafts = ["first", "second"].map(id => {
        const draft = makeDraft(id, "image", "submitted");
        draft.submissions = [{ id, taskId: id }];
        tasks[id] = baseTask(id, { status: "succeeded", resultJson: JSON.stringify({ images: [{ storageKey: "resource:media" }, { storageKey: "resource:media" }] }), outputs: [0, 1].map(outputIndex => ({ outputIndex, mediaType: "image", materializedAssetId: `${id}-${outputIndex}` })) });
        return draft;
    });
    const page = await open(390);
    try {
        await page.waitForFunction(() => document.querySelectorAll('button[aria-label="预览生成图片"]').length === 4);
        expect(await page.getByRole("button", { name: "复制提示词", exact: true }).count()).toBe(1);
        expect(await page.getByRole("button", { name: "复制回复", exact: true }).count()).toBe(0);
        const edit = page.locator('[data-task-id="second"]').getByRole("button", { name: "继续修改", exact: true }).nth(1);
        await page.waitForFunction(() => !document.querySelectorAll<HTMLButtonElement>('[data-task-id="second"] button[aria-label="继续修改"]')[1]?.disabled);
        await edit.click();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        expect(await editor.innerText()).toBe("请修改这个作品，");
        expect(await page.locator(".creation-chat-input .assistant-attachment-compact").count()).toBe(1);
        expect(await page.getByRole("button", { name: "生成图片", exact: true }).isEnabled()).toBe(true);
        expect(chatBodies).toHaveLength(0); expect(directBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("history pagination preserves the reading anchor and deduplicates overlapping turns", async () => {
    history = Array.from({ length: 40 }, (_, index) => ({ ...initialTurn, turnId: "recent-" + index, userText: "最近需求 " + index, reply: "这是一段用于核对历史分页的已保存回复。".repeat(6) }));
    historyPages["recent-0"] = { turns: [...Array.from({ length: 39 }, (_, index) => ({ ...initialTurn, turnId: "older-" + index, userText: "更早需求 " + index })), history[0]], hasMore: false };
    const page = await open(390, true);
    try {
        const older = page.getByRole("button", { name: "加载更早的消息", exact: true });
        await older.scrollIntoViewIfNeeded();
        const anchor = page.getByText("最近需求 0", { exact: true });
        const before = (await anchor.boundingBox())!.y;
        await older.click();
        await page.getByText("更早需求 0", { exact: true }).waitFor({ state: "attached" });
        await page.waitForFunction(() => !Array.from(document.querySelectorAll("button")).some(element => element.textContent?.includes("加载更早的消息")));
        await page.evaluate(() => new Promise(requestAnimationFrame));
        expect(Math.abs((await anchor.boundingBox())!.y - before)).toBeLessThan(4);
        expect(await anchor.count()).toBe(1);
        expect(await page.locator(".creation-chat-user").count()).toBe(79);
        expect(historyCursors).toEqual(["recent-0"]);
        expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("late pagination cannot scroll or populate a newly selected conversation", async () => {
    history = Array.from({ length: 40 }, (_, index) => ({ ...initialTurn, turnId: "recent-" + index, userText: "当前需求 " + index }));
    historyPages["recent-0"] = { turns: [{ ...initialTurn, turnId: "older-only", userText: "旧会话分页内容" }], hasMore: false };
    let release!: () => void; olderHistoryHold = new Promise(resolve => { release = resolve; });
    const page = await open();
    try {
        await page.getByRole("button", { name: "加载更早的消息", exact: true }).click();
        await page.waitForFunction(() => Array.from(document.querySelectorAll("button")).some(element => element.textContent?.includes("加载更早的消息") && element.classList.contains("ant-btn-loading")));
        await page.getByRole("button", { name: "新对话", exact: true }).click();
        await page.getByRole("heading", { name: "新对话", exact: true }).waitFor();
        const response = page.waitForResponse(value => value.url().includes("beforeTurnId=recent-0"));
        release(); await response; await page.evaluate(() => new Promise(requestAnimationFrame));
        expect(await page.getByText("旧会话分页内容", { exact: true }).count()).toBe(0);
        expect(await page.locator(".creation-chat-scroll").evaluate(element => element.scrollTop)).toBe(0);
        expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

for (const mediaKind of ["image", "video"]) test("long history remains editable during streaming and multiple task updates: " + mediaKind, async () => {
    history = Array.from({ length: 40 }, (_, index) => ({ ...initialTurn, turnId: "long-" + index, userText: "长对话需求 " + index, reply: "保留历史中的创作说明。".repeat(12) }));
    videoMedia = mediaKind === "video";
    const draft = makeDraft("parallel-media", mediaKind, "submitted");
    draft.submissions = Array.from({ length: 4 }, (_, index) => ({ id: "part-" + index, taskId: "part-" + index }));
    tasks = Object.fromEntries(draft.submissions.map(item => [item.taskId, baseTask(item.taskId)])); drafts = [draft];
    const page = await open(390, true); let timer: ReturnType<typeof setInterval> | undefined;
    try {
        const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable");
        const beforeMetrics = await cdp.send("Performance.getMetrics");
        await page.evaluate(() => {
            const state = { oldHistoryMutations: 0, longTaskMs: 0, observer: undefined as MutationObserver | undefined, performanceObserver: undefined as PerformanceObserver | undefined };
            state.observer = new MutationObserver(records => { state.oldHistoryMutations += records.filter(record => record.target.parentElement?.closest(".creation-chat-turn")?.textContent?.includes("长对话需求")).length; });
            state.observer.observe(document.querySelector(".creation-chat-thread")!, { subtree: true, childList: true, characterData: true });
            state.performanceObserver = new PerformanceObserver(list => { for (const entry of list.getEntries()) state.longTaskMs += entry.duration; });
            state.performanceObserver.observe({ type: "longtask", buffered: false });
            (window as any).__creationPerformance = state;
        });
        await send(page, "继续整理故事");
        let batches = 0; const start = performance.now();
        timer = setInterval(() => { if (batches < 60) { streams[0].enqueue(line({ type: "text_delta", delta: "连续回复内容。" })); batches++; } }, 5);
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const typed = "我正在补充第二段的情节，已有文字应该始终保留。";
        await editor.pressSequentially(typed, { delay: 8 });
        expect(await editor.innerText()).toBe(typed);
        await page.waitForFunction(() => document.querySelector(".creation-chat-assistant:last-of-type")?.textContent?.includes("连续回复内容。") || document.querySelector(".creation-chat-thread")?.textContent?.includes("连续回复内容。"));
        clearInterval(timer); timer = undefined;
        for (const id of Object.keys(tasks)) tasks[id] = { ...tasks[id], status: "succeeded", resultJson: JSON.stringify(mediaKind === "image" ? { images: [{ storageKey: "resource:media" }] } : { video: { storageKey: "resource:media" } }), outputs: [{ outputIndex: 0, mediaType: mediaKind, resourceId: "media", materializedAssetId: "asset-" + id }] };
        const reply = "连续回复内容。".repeat(batches); finish(0, { reply });
        await page.waitForFunction(kind => document.querySelectorAll(kind === "image" ? '[aria-label="预览生成图片"]' : '[aria-label="生成视频预览"]').length === 4, mediaKind);
        expect(await editor.innerText()).toBe(typed); expect(chatBodies).toHaveLength(1); expect(confirmCount).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
        const afterMetrics = await cdp.send("Performance.getMetrics");
        const metric = (data: typeof afterMetrics, name: string) => data.metrics.find(value => value.name === name)?.value || 0;
        const dom = await page.evaluate(() => { const state = (window as any).__creationPerformance; state.observer.disconnect(); state.performanceObserver.disconnect(); return { oldHistoryMutations: state.oldHistoryMutations, longTaskMs: Math.round(state.longTaskMs) }; });
        console.log(JSON.stringify({ observation: "fixture-long-history", mediaKind, source: process.env.VETRA_CREATION_BASELINE || "working-tree", historyTurns: 40, mediaTasks: 4, textBatches: batches, inputCharacters: typed.length, elapsedMs: Math.round(performance.now() - start), taskReads: Object.values(taskReads).reduce((sum, count) => sum + count, 0), mediaReads, mainThreadMs: Math.round((metric(afterMetrics, "TaskDuration") - metric(beforeMetrics, "TaskDuration")) * 1000), heapMiB: Math.round(metric(afterMetrics, "JSHeapUsedSize") / 1024 / 1024), domNodes: metric(afterMetrics, "Nodes"), ...dom }));
    } finally { if (timer) clearInterval(timer); await page.close(); }
});

test("reading older messages keeps position during media growth and jump returns to latest", async () => {
    history = Array.from({ length: 18 }, (_, index) => ({ ...initialTurn, turnId: "old-" + index, userText: "需求 " + index, reply: "这是保留在历史里的创作内容。".repeat(8) }));
    const page = await open();
    try {
        await send(page);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        const scroll = page.locator(".creation-chat-scroll");
        await scroll.evaluate(element => { element.scrollTop = 200; element.dispatchEvent(new Event("scroll")); });
        const jump = page.getByRole("button", { name: "回到底部", exact: true });
        const dots = jump.locator(".assistant-transcript-jump-dots > i");
        await dots.first().waitFor();
        expect(await dots.count()).toBe(3);
        expect((await jump.innerText()).trim()).toBe("");
        const before = await scroll.evaluate(element => element.scrollTop);
        drafts = [makeDraft("late-media")];
        streams[0].enqueue(line({ type: "lifecycle", phase: "tool_end", toolName: "creation_draft_upsert", toolCallId: "late", success: true }));
        await page.getByRole("button", { name: "将原生成内容放入输入区", exact: true }).waitFor({ state: "attached" });
        await page.waitForTimeout(100);
        expect(Math.abs(await scroll.evaluate(element => element.scrollTop) - before)).toBeLessThan(3);
        finish(0);
        await jump.locator("svg").waitFor();
        expect(await dots.count()).toBe(0);
        expect(Math.abs(await scroll.evaluate(element => element.scrollTop) - before)).toBeLessThan(3);
        await jump.click();
        await page.waitForFunction(() => {
            const element = document.querySelector(".creation-chat-scroll")!;
            return element.scrollHeight - element.scrollTop - element.clientHeight <= 1;
        });
        await jump.waitFor({ state: "hidden" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("unknown image submission confirms automatically without offering another generation", async () => {
    history = [initialTurn]; drafts = [makeDraft("uncertain", "image", "submitted")];
    drafts[0].submissions = [{ id: "uncertain-submission", taskId: "uncertain-task" }];
    tasks["uncertain-task"] = baseTask("uncertain-task", { status: "failed", stage: "submission_unknown", resultState: "FAILED_PERMANENT", error: "HTTP 502", failureDiagnostics: { source: "upstream_http", httpStatus: 502 } });
    const page = await open();
    let reads = 0, writes = 0;
    page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/tasks/uncertain-task" && request.method() === "GET") reads++;
        if (["POST", "PUT", "PATCH"].includes(request.method())) writes++;
    });
    try {
        await page.getByText("生成结果待核对", { exact: true }).waitFor();
        expect(await page.locator('[data-task-id="uncertain-task"]').textContent()).toContain("渠道未确认是否收到，为免重复扣费暂不重试");
        expect(await page.getByText("作品尚未保存完整", { exact: false }).count()).toBe(0);
        expect(await page.getByText("已显示的作品仍可预览", { exact: false }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "重新读取结果", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "核对交付状态", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "更多", exact: true }).count()).toBe(0);
        expect(await page.locator(".creation-task-info").count()).toBe(0);
        expect(await page.locator('[data-task-id="uncertain-task"]').textContent()).toContain("渠道未确认是否收到，为免重复扣费暂不重试");
        expect(await page.getByRole("button", { name: "重试", exact: true }).count()).toBe(0);
        const previousReads = reads, previousWrites = writes;
        await page.waitForResponse(response => new URL(response.url()).pathname === "/api/tasks/uncertain-task");
        expect(reads).toBeGreaterThan(previousReads); expect(writes).toBe(previousWrites);
        expect(confirmCount).toBe(0); expect(saveCount).toBe(0);
        await page.reload(); await page.getByText("生成结果待核对", { exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "重试", exact: true }).count()).toBe(0);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/submission-unknown.png" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const compatible of [false, true]) test("video result plays real media and supports download and canvas handoff compatible=" + compatible, async () => {
    videoMedia = true; needsVideoCompatibility = compatible; history = [initialTurn];
    const draft = makeDraft("playback", "video", "submitted"); draft.submissions = [{ id: "s", taskId: "playback" }]; drafts = [draft];
    tasks.playback = baseTask("playback", { type: "canvas_video", status: "succeeded", resultJson: JSON.stringify({ video: { storageKey: "resource:media" } }), outputs: [{ outputIndex: 0, mediaType: "video", materializedAssetId: "video-asset" }] });
    const page = await open();
    try {
        const video = page.locator(".creation-media-frame video");
        await video.waitFor();
        await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>(".creation-media-frame video")?.readyState || 0) >= 2);
        await video.evaluate(async element => { element.muted = true; await element.play(); });
        await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>(".creation-media-frame video")?.currentTime || 0) > .1);
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "另存为", exact: true }).click();
        expect(await (await download).failure()).toBeNull();
        expect(await page.getByRole("button", { name: "继续修改", exact: true }).isEnabled()).toBe(true);
        expect(playbackPrepareCount).toBe(compatible ? 1 : 0);
        await page.getByRole("button", { name: "添加到画布", exact: true }).click();
        expect(confirmCount).toBe(0); expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("unsupported video references show actionable error before direct submission", async () => {
    const attachment = { resourceId: "media", assetId: "audio-asset", kind: "audio", name: "旁白", mimeType: "audio/wav", bytes: 220, durationMs: 1000, purpose: "analysis" };
    history = [{ ...initialTurn, attachments: [attachment] }];
    const draft = makeDraft("unsupported", "video"); draft.run.state.references = ["media"]; drafts = [draft];
    draft.run.state.options.vquality = "720p";
    const page = await open();
    try {
        await page.getByRole("button", { name: "将原生成内容放入输入区", exact: true }).click();
        await page.getByRole("button", { name: "生成视频", exact: true }).click();
        await finishPreparation(0, "video", draft.run.state.prompt, [{ resourceId: attachment.resourceId, role: "audio", attachment }]);
        await page.locator(".assistant-status-banner [role=alert]").filter({ hasText: "参考音频" }).waitFor();
        expect(directBodies).toHaveLength(0);
        expect(prepareCount).toBe(0); expect(confirmCount).toBe(0);
        expect(await page.getByRole("button", { name: "确认生成", exact: true }).count()).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) for (const width of [375, 1280]) for (const dark of [false, true]) test(`media placeholder stays neutral and respects motion preferences kind=${kind} width=${width} dark=${dark}`, async () => {
    history = [initialTurn];
    const draft = makeDraft("particles", kind, "submitted");
    draft.submissions = [{ id: "particles", taskId: "particles" }]; drafts = [draft];
    const ratio = kind === "image" ? "16:9" : "9:16";
    tasks.particles = baseTask("particles", { type: kind === "image" ? "canvas_image" : "canvas_video", progress: kind === "image" ? 25 : 0, inputJson: JSON.stringify({ config: { size: ratio } }) });
    const page = await open(width, dark);
    try {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        const frame = page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位"); await frame.waitFor();
        expect(await frame.locator(".creation-media-grain, .creation-media-dots").count()).toBe(0);
        expect(await frame.evaluate(element => getComputedStyle(element, "::before").animationName)).toBe("creation-media-develop");
        expect(await frame.evaluate(element => getComputedStyle(element, "::after").animationName)).toBe(kind === "image" ? "none" : "creation-media-sweep");
        if (kind === "image") expect(await frame.evaluate(element => getComputedStyle(element, "::after").content)).toBe("none");
        expect(await frame.locator(".creation-media-pending-mark svg").count()).toBe(1);
        const motion = await frame.evaluate(element => {
            const animations = element.getAnimations({ subtree: true });
            for (const animation of animations) { animation.pause(); animation.currentTime = 600; }
            const start = getComputedStyle(element, "::before").transform;
            const sweepStart = getComputedStyle(element, "::after").transform;
            for (const animation of animations) animation.currentTime = 3600;
            return { count: animations.length, start, end: getComputedStyle(element, "::before").transform, sweepStart, sweepEnd: getComputedStyle(element, "::after").transform };
        });
        expect(motion.count).toBe(kind === "image" ? 1 : 2); expect(motion.end).not.toBe(motion.start);
        if (kind === "video") expect(motion.sweepEnd).not.toBe(motion.sweepStart);
        await frame.evaluate(element => { for (const animation of element.getAnimations({ subtree: true })) { animation.pause(); animation.currentTime = 0; } });
        const stillScreenshot = await frame.screenshot();
        await frame.evaluate(element => { for (const animation of element.getAnimations({ subtree: true })) animation.currentTime = 1700; });
        expect(await frame.screenshot()).not.toEqual(stillScreenshot);
        const rect = (await frame.boundingBox())!;
        const stateRect = (await page.locator(".creation-media-state").boundingBox())!;
        expect(rect.x).toBe(stateRect.x); expect(rect.x + rect.width).toBeLessThanOrEqual(stateRect.x + stateRect.width + 1);
        expect(Math.abs(rect.width / rect.height - (kind === "image" ? 16 / 9 : 9 / 16))).toBeLessThan(.01);
        expect(await page.getByRole("progressbar").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await frame.scrollIntoViewIfNeeded();
        await page.locator(".creation-media-state").screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/clean-pending-${kind}-${width}-${dark ? "dark" : "light"}.png` });
        const originalSurface = await frame.evaluate(element => getComputedStyle(element).backgroundColor);
        const originalSweep = await frame.evaluate(element => getComputedStyle(element, "::before").backgroundImage);
        await page.evaluate(() => document.documentElement.style.setProperty("--status-loading", "rgb(113, 53, 24)"));
        expect(await frame.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(originalSurface);
        expect(await frame.evaluate(element => getComputedStyle(element, "::before").backgroundImage)).toBe(originalSweep);
        await frame.evaluate(element => (element as HTMLElement).style.setProperty("--foreground", "rgb(113, 53, 24)"));
        expect(await frame.evaluate(element => getComputedStyle(element, "::before").backgroundImage)).not.toBe(originalSweep);
        await frame.evaluate(element => (element as HTMLElement).style.removeProperty("--foreground"));
        await page.evaluate(() => document.documentElement.classList.add("no-motion"));
        expect(await frame.evaluate(element => getComputedStyle(element, "::before").animationName)).toBe("none");
        expect(await frame.evaluate(element => getComputedStyle(element, "::after").display)).toBe("none");
        await page.evaluate(() => document.documentElement.classList.remove("no-motion"));
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await frame.evaluate(element => getComputedStyle(element, "::before").animationName)).toBe("none");
        expect(await frame.evaluate(element => getComputedStyle(element, "::after").display)).toBe("none");
        expect(await frame.boundingBox()).toEqual(rect);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("wide image pending retains its ratio while feedback stays outside the frame", async () => {
    history = [initialTurn]; const draft = makeDraft("wide", "image", "submitted"); draft.submissions = [{ id: "wide", taskId: "wide" }]; drafts = [draft];
    tasks.wide = baseTask("wide", { inputJson: JSON.stringify({ config: { size: "16:9" } }) });
    const page = await open(390);
    try {
        const frame = page.getByLabel("图片生成占位"); await frame.waitFor();
        const rect = (await frame.boundingBox())!;
        expect(Math.abs(rect.width / rect.height - 16 / 9)).toBeLessThan(.01);
        const heading = (await page.getByText("正在生成图片", { exact: true }).boundingBox())!;
        expect(heading.y + heading.height).toBeLessThan(rect.y);
        const elapsed = page.locator(".creation-media-pending-copy .creation-task-elapsed"); await elapsed.waitFor();
        const elapsedRect = (await elapsed.boundingBox())!;
        expect(elapsedRect.x).toBeGreaterThan(heading.x + heading.width);
        expect(Math.abs(elapsedRect.y + elapsedRect.height / 2 - heading.y - heading.height / 2)).toBeLessThan(2);
        expect(await page.locator(".creation-media-pending-footer").count()).toBe(0);
        expect(await page.locator('[data-task-id="wide"]').getByRole("button", { name: "更多", exact: true }).count()).toBe(0);
        expect(await frame.getByRole("progressbar").count()).toBe(0);
        const before = await frame.evaluate(element => getComputedStyle(element).backgroundColor);
        await page.evaluate(() => document.documentElement.style.setProperty("--status-loading", "rgb(113, 53, 24)"));
        expect(await frame.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(before);
        await page.evaluate(() => document.documentElement.style.removeProperty("--status-loading"));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await frame.scrollIntoViewIfNeeded(); await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/390-image-light.png" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const width of [375, 1280]) for (const dark of [false, true]) test(`creation file drag overlay width=${width} dark=${dark}`, async () => {
    const page = await open(width, dark);
    try {
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("保留创作要求");
        const area = page.locator(".creation-chat-scroll");
        await area.evaluate(element => {
            const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File(["参考"], "参考.md", { type: "" }));
            (window as any).fixtureDrag = dataTransfer;
            element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }));
        });
        const overlay = page.locator(".creation-file-drop");
        await overlay.getByRole("heading", { name: "在此处拖放文件" }).waitFor();
        expect(await overlay.innerText()).toContain("每条消息最多 16 个附件 · 还可添加 16 个");
        expect(await overlay.getByRole("list", { name: "支持的文件格式" }).innerText()).toContain("txt、md、csv、json、html、htm、xml");
        const bounds = await overlay.boundingBox(), pageBounds = await page.locator(".creation-chat").boundingBox();
        expect(bounds!.width).toBe(pageBounds!.width); expect(bounds!.height).toBe(pageBounds!.height);
        expect(await overlay.evaluate(element => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/file-drop-${width}-${dark ? "dark" : "light"}.png` });
        await page.keyboard.press("Escape"); await overlay.waitFor({ state: "detached" });
        const composer = page.locator(".canvas-assistant-composer");
        await composer.evaluate(element => element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag })));
        await page.getByRole("textbox", { name: "给助手的消息" }).evaluate(element => {
            element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag }));
            element.dispatchEvent(new DragEvent("dragleave", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag }));
        });
        await overlay.waitFor();
        await composer.evaluate(element => element.dispatchEvent(new DragEvent("dragleave", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag })));
        await overlay.waitFor({ state: "detached" });
        await area.evaluate(element => element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag })));
        await overlay.waitFor();
        await area.evaluate(element => element.dispatchEvent(new DragEvent("dragleave", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag })));
        await overlay.waitFor({ state: "detached" });
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).innerText()).toBe("保留创作要求");
        expect(uploadedNames).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation reference overflow shows a message outside the composer", async () => {
    history = [{ ...initialTurn, attachments: [{ resourceId: "history-reference", kind: "file", name: "历史参考.txt", mimeType: "text/plain", bytes: 12, purpose: "analysis" }] }];
    const page = await open();
    try {
        const files = Array.from({ length: 16 }, (_, index) => ({ name: `参考${index}.txt`, mimeType: "text/plain", buffer: Buffer.from("参考内容") }));
        await page.getByLabel("添加参考素材文件").setInputFiles(files);
        const composer = page.locator(".canvas-assistant-composer");
        await page.waitForFunction(() => document.querySelectorAll(".canvas-assistant-composer .assistant-attachment-file").length === 16);
        await composer.getByRole("textbox", { name: "给助手的消息" }).fill("@");
        await page.locator(".canvas-resource-mention-menu .canvas-resource-mention-item").filter({ hasText: "历史参考.txt" }).click();
        const warning = "每条消息最多添加 16 个附件";
        await page.locator('.assistant-status-banner[data-tone="warning"]').getByText(warning, { exact: true }).waitFor();
        expect(await composer.getByText(warning, { exact: true }).count()).toBe(0);
        expect(await composer.getByRole("button", { name: "移除 历史参考.txt", exact: true }).count()).toBe(0);
    } finally { await page.close(); }
});

test("creation draft save and read failures offer retries outside the composer", async () => {
    const page = await open();
    try {
        await page.evaluate(() => {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (value, key) {
                if (this.transaction.db.name === "vetra-assistant-input" && typeof key === "string" && key.endsWith(":creation:creation-A")) {
                    throw new Error("fixture draft write failure");
                }
                return put.call(this, value, key);
            };
            Object.assign(window, { restoreCreationDraftWrites: () => { IDBObjectStore.prototype.put = put; } });
        });
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("要重新保存的草稿");
        const retry = page.locator('.assistant-status-banner[data-tone="error"]').getByRole("button", { name: "重新保存输入" });
        await retry.waitFor();
        expect(await page.locator(".canvas-assistant-composer").getByRole("button", { name: "重新保存输入" }).count()).toBe(0);
        await page.evaluate(() => (window as any).restoreCreationDraftWrites());
        await retry.click();
        await retry.waitFor({ state: "hidden" });
        await page.addInitScript(() => {
            const get = IDBObjectStore.prototype.get;
            IDBObjectStore.prototype.get = function (key) {
                if (this.transaction.db.name === "vetra-assistant-input" && typeof key === "string" && key.endsWith(":creation:creation-A")) {
                    IDBObjectStore.prototype.get = get;
                    throw new Error("fixture draft read failure");
                }
                return get.call(this, key);
            };
        });
        await page.reload();
        const retryRead = page.locator('.assistant-status-banner[data-tone="error"]').getByRole("button", { name: "重新读取草稿" });
        await retryRead.click();
        await retryRead.waitFor({ state: "hidden" });
        await editor.getByText("要重新保存的草稿", { exact: true }).waitFor();
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation compaction is announced when the turn finishes and not replayed with history", async () => {
    const compacted = { ...initialTurn, turnId: "t2", userText: "整理旧对话", reply: "整理完成。", compactionReport: { status: "compacted", mode: "model" } };
    const page = await open(1280, true);
    try {
        await page.getByRole("textbox", { name: "给助手的消息" }).fill(compacted.userText);
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        finish(0, compacted);
        const note = "较早的对话已自动整理，助手仍能查看之前的原话和交付内容。";
        await page.locator('.assistant-status-banner[data-tone="info"]').getByText(note, { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-thread").getByText(note, { exact: true }).count()).toBe(0);
        history = [compacted];
        await page.reload();
        await page.getByText(compacted.reply, { exact: true }).waitFor();
        expect(await page.getByText(note, { exact: true }).count()).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation file picker drop and paste reject unsupported batches before uploading", async () => {
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("保留我的文字");
        const input = page.getByLabel("添加参考素材文件");
        const accept = await input.getAttribute("accept");
        expect(accept).toContain(".txt"); expect(accept).toContain(".htm");
        for (const extension of [".pdf", ".doc", ".xls", ".ppt", "*"]) expect(accept).not.toContain(extension);
        await input.setInputFiles([{ name: "选中.pdf", mimeType: "application/pdf", buffer: Buffer.from("unsupported") }, { name: "选中.txt", mimeType: "text/plain", buffer: Buffer.from("支持的文本") }]);
        await page.locator('.assistant-status-banner[data-tone="warning"]').getByText("有 1 个文件不支持：选中.pdf；本次选择的文件均未导入").waitFor();
        expect(await page.locator(".assistant-attachment-file, .creation-chat-upload").count()).toBe(0);
        expect(await page.locator(".canvas-assistant-composer .assistant-status-banner").count()).toBe(0);
        await page.locator(".creation-chat-scroll").evaluate(element => {
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File(["unsupported"], "拖入.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
            dataTransfer.items.add(new File(["文本"], "拖入.MD", { type: "" }));
            element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
        });
        await page.getByText("有 1 个文件不支持：拖入.docx；本次选择的文件均未导入").waitFor();
        expect(await page.locator(".assistant-attachment-file, .creation-chat-upload").count()).toBe(0);
        await editor.evaluate(element => {
            const clipboardData = new DataTransfer(); clipboardData.items.add(new File(["unsupported"], "粘贴.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
            clipboardData.items.add(new File(["文本"], "粘贴.txt", { type: "text/plain" }));
            element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
        });
        await page.getByText("有 1 个文件不支持：粘贴.xlsx；本次选择的文件均未导入").waitFor();
        expect(await page.locator(".assistant-attachment-file, .creation-chat-upload").count()).toBe(0);
        expect(uploadedNames).toEqual([]);
        await input.setInputFiles([{ name: "合规.txt", mimeType: "text/plain", buffer: Buffer.from("支持的文本") }]);
        await page.locator(".assistant-attachment-file").filter({ hasText: "合规.txt" }).waitFor();
        await chooseMode(page, "image");
        expect(await input.getAttribute("accept")).not.toContain(".mp4");
        expect(await input.getAttribute("accept")).not.toContain(".txt");
        await chooseMode(page, "video");
        expect(await input.getAttribute("accept")).toContain(".png");
        expect(await input.getAttribute("accept")).not.toContain(".mp3");
        await editor.evaluate(element => { const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File(["audio"], "当前模型不支持.wav", { type: "audio/wav" })); element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer })); });
        await page.getByText("有 1 个文件不支持：当前模型不支持.wav；本次选择的文件均未导入").waitFor();
        expect(uploadedNames).toEqual(["合规.txt"]);
        expect(await editor.innerText()).toContain("保留我的文字");
        expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation attachment batches reject over-limit selections without partial imports", async () => {
    const page = await open(375);
    try {
        const files = Array.from({ length: 17 }, (_, index) => ({ name: `参考-${index}.txt`, mimeType: "text/plain", buffer: Buffer.from("支持的文本") }));
        const input = page.getByLabel("添加参考素材文件");
        await input.setInputFiles(files);
        await page.getByText("本次选择 17 个文件，超过当前可添加的 16 个，不能导入（每条消息上限 16 个）；本次选择的文件均未导入").waitFor();
        expect(await page.locator(".assistant-attachment-file, .creation-chat-upload").count()).toBe(0);
        expect(uploadedNames).toHaveLength(0);
        await input.setInputFiles(files.slice(0, 15));
        await page.waitForFunction(() => document.querySelectorAll(".canvas-assistant-composer .assistant-attachment-file").length === 15);
        await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('[aria-label="发送"]')?.disabled === false);
        await input.setInputFiles(files.slice(15));
        await page.getByText("本次选择 2 个文件，超过当前可添加的 1 个，不能导入（每条消息上限 16 个）；本次选择的文件均未导入").waitFor();
        expect(await page.locator(".canvas-assistant-composer .assistant-attachment-file").count()).toBe(15);
        expect(uploadedNames).toHaveLength(15);
        await input.setInputFiles(files.slice(15, 16));
        await page.waitForFunction(() => document.querySelectorAll(".canvas-assistant-composer .assistant-attachment-file").length === 16);
        await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('[aria-label="发送"]')?.disabled === false);
        expect(await page.locator(".assistant-status-banner").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(uploadedNames).toHaveLength(16); expect(uploadedNames).not.toContain("参考-16.txt");
        await page.locator(".creation-chat-scroll").evaluate(element => {
            const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File(["文本"], "更多.txt", { type: "text/plain" }));
            (window as any).fixtureDrag = dataTransfer;
            element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }));
        });
        await page.getByRole("heading", { name: "附件数量已达上限" }).waitFor();
        expect(await page.locator(".creation-file-drop").innerText()).toContain("还可添加 0 个");
        await page.locator(".canvas-assistant-composer").evaluate(element => element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag })));
        await page.locator(".creation-file-drop").waitFor({ state: "detached" });
        await page.getByText("本次选择 1 个文件，超过当前可添加的 0 个，不能导入（每条消息上限 16 个）；本次选择的文件均未导入").waitFor();
        expect(uploadedNames).toHaveLength(16); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("fast attachment uploads keep the card without flashing a progress indicator", async () => {
    let release!: () => void; uploadHold = new Promise<void>(resolve => { release = resolve; });
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("保留输入");
        await page.clock.install();
        await page.evaluate(() => {
            (window as any).fixtureProgressFlashed = false;
            new MutationObserver(records => {
                for (const record of records) for (const node of record.addedNodes) if (node instanceof Element && (node.matches(".creation-attachment-progress") || node.querySelector(".creation-attachment-progress"))) (window as any).fixtureProgressFlashed = true;
            }).observe(document.querySelector(".canvas-assistant-composer")!, { childList: true, subtree: true });
        });
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "快速.txt", mimeType: "text/plain", buffer: Buffer.from("资料") });
        const card = page.locator(".assistant-attachment-compact").filter({ hasText: "快速.txt" }); await card.waitFor();
        await card.evaluate(element => { (window as any).fixtureUploadCard = element; });
        const before = await editor.boundingBox();
        await page.clock.runFor(100); release();
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[aria-label="发送"]')?.disabled);
        await page.clock.runFor(1000);
        expect(await page.evaluate(() => (window as any).fixtureProgressFlashed)).toBe(false);
        expect(await card.evaluate(element => element === (window as any).fixtureUploadCard)).toBe(true);
        expect(await editor.boundingBox()).toEqual(before);
        expect(await editor.innerText()).toBe("保留输入"); expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

for (const [width, dark] of [[375, false], [1280, true]] as const) test(`slow attachment uploads preserve previews and layout width=${width} dark=${dark}`, async () => {
    let release!: () => void; uploadHold = new Promise<void>(resolve => { release = resolve; });
    const page = await open(width, dark);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("参考这张图，保留输入中的想法");
        await page.evaluate(() => {
            const revoke = URL.revokeObjectURL.bind(URL); (window as any).fixtureRevokedUrls = [];
            URL.revokeObjectURL = url => { (window as any).fixtureRevokedUrls.push(url); revoke(url); };
        });
        await page.getByLabel("添加参考素材文件").setInputFiles([
            { name: "参考.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#d3c4b1"/><circle cx="40" cy="40" r="22" fill="#514940"/></svg>') },
            { name: "创作设定.txt", mimeType: "text/plain", buffer: Buffer.from("创作参考内容") },
        ]);
        const thumbnail = page.locator(".creation-input-attachments .assistant-attachment-image img"); await thumbnail.waitFor();
        await page.waitForFunction(() => { const img = document.querySelector<HTMLImageElement>(".creation-input-attachments .assistant-attachment-image img"); return img?.complete && img.naturalWidth > 0; });
        const previewUrl = await thumbnail.getAttribute("src");
        const before = await editor.boundingBox();
        await thumbnail.evaluate(element => { (window as any).fixtureThumbnail = element; });
        await page.locator(".creation-attachment-progress").first().waitFor();
        expect(await page.locator(".creation-attachment-progress").count()).toBe(2);
        expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
        expect(await page.locator(".assistant-attachment-image .assistant-attachment-name").count()).toBe(0);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/attachment-upload-${width}-${dark ? "dark" : "light"}.png` });
        release();
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[aria-label="发送"]')?.disabled || document.querySelector(".creation-attachment-retry"));
        expect(await page.locator(".creation-input-attachments [role=alert]").allTextContents()).toEqual([]);
        expect(await page.locator(".creation-attachment-progress").count()).toBe(0);
        expect(await thumbnail.evaluate(element => element === (window as any).fixtureThumbnail)).toBe(true);
        expect(await thumbnail.getAttribute("src")).toBe(previewUrl);
        expect(await editor.boundingBox()).toEqual(before);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/attachment-ready-${width}-${dark ? "dark" : "light"}.png` });
        await thumbnail.hover();
        await page.getByRole("button", { name: "移除 参考.svg", exact: true }).click();
        expect(await page.evaluate(url => (window as any).fixtureRevokedUrls.includes(url), previewUrl)).toBe(true);
        expect(await editor.innerText()).toBe("参考这张图，保留输入中的想法"); expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

test("file drag feedback, partial upload retry and persisted references preserve input", async () => {
    let release!: () => void; uploadHold = new Promise<void>(resolve => { release = resolve; }); uploadFailure = true;
    const page = await open(390);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("保留这段需求");
        await page.locator(".canvas-assistant-composer").evaluate(element => {
            const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File(["参考资料"], "参考.txt", { type: "text/plain" })); dataTransfer.items.add(new File(["补充内容"], "失败.txt", { type: "text/plain" }));
            (window as any).fixtureDrag = dataTransfer; element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }));
        });
        await page.getByText("松开以添加参考素材", { exact: true }).waitFor();
        await page.locator(".canvas-assistant-composer").evaluate(element => element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: (window as any).fixtureDrag })));
        await page.waitForFunction(() => document.querySelectorAll(".creation-input-attachments .assistant-attachment-compact").length === 2);
        await page.locator(".creation-attachment-progress").first().waitFor();
        await page.locator(".assistant-attachment-compact").filter({ hasText: "参考.txt" }).evaluate(element => { (window as any).fixtureUploadCard = element; });
        const cardRect = await page.locator(".assistant-attachment-compact").filter({ hasText: "参考.txt" }).boundingBox();
        expect(await page.getByText("松开以添加参考素材", { exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
        release(); await page.locator(".assistant-attachment-compact").filter({ hasText: "参考.txt" }).waitFor();
        await page.getByRole("button", { name: "重试导入 失败.txt", exact: true }).waitFor();
        expect(await page.locator(".assistant-attachment-compact").filter({ hasText: "参考.txt" }).evaluate(element => element === (window as any).fixtureUploadCard)).toBe(true);
        expect(await page.locator(".assistant-attachment-compact").filter({ hasText: "参考.txt" }).boundingBox()).toEqual(cardRect);
        expect(await page.locator(".creation-attachment-progress").count()).toBe(0);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/attachment-upload-retry-390-light.png" });
        expect(await editor.innerText()).toContain("保留这段需求"); expect(chatBodies).toHaveLength(0);
        uploadFailure = false; await page.getByRole("button", { name: "重试导入 失败.txt", exact: true }).click();
        await page.getByRole("button", { name: "重试导入 失败.txt", exact: true }).waitFor({ state: "detached" });
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[aria-label="发送"]')?.disabled);
        expect(uploadedNames.filter(name => name === "参考.txt")).toHaveLength(1); expect(uploadedNames.filter(name => name === "失败.txt")).toHaveLength(2);
        await page.waitForTimeout(550); await page.reload(); await editor.waitFor();
        await page.locator(".assistant-attachment-compact").filter({ hasText: "参考.txt" }).waitFor();
        await page.locator(".assistant-attachment-compact").filter({ hasText: "失败.txt" }).waitFor();
        expect(await editor.innerText()).toContain("保留这段需求");
        expect(await page.locator(".creation-input-attachments .assistant-attachment-compact").count()).toBe(2);
        await page.getByRole("button", { name: "发送", exact: true }).click(); await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies[0].attachments.map((item: any) => item.resourceId).sort()).toEqual(["uploaded-参考.txt", "uploaded-失败.txt"].sort());
        expect(chatBodies[0].attachments.every((item: any) => item.assetId && item.kind === "file")).toBe(true);
        finish(0); expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

for (const [width, dark] of [[390, false], [1280, true]] as const) test(`composer prompt hints hide during composition and return when cleared width=${width} dark=${dark}`, async () => {
    const page = await open(width, dark);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const placeholder = page.locator("[data-mention-placeholder]");
        await placeholder.waitFor();
        await editor.focus();
        expect(await placeholder.isVisible()).toBe(true);
        await editor.evaluate(element => element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
        await placeholder.waitFor({ state: "hidden" });
        await editor.evaluate(element => {
            element.textContent = "b";
            element.dispatchEvent(new InputEvent("input", { data: "b", inputType: "insertCompositionText", isComposing: true, bubbles: true }));
        });
        expect(await placeholder.count()).toBe(0);
        expect(await editor.innerText()).toBe("b");
        await editor.evaluate(element => {
            element.textContent = "";
            element.dispatchEvent(new CompositionEvent("compositionend", { data: "", bubbles: true }));
        });
        await placeholder.waitFor();
        expect(await editor.evaluate(element => document.activeElement === element)).toBe(true);
        await editor.evaluate(element => {
            element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
            element.textContent = "你好";
            element.dispatchEvent(new CompositionEvent("compositionend", { data: "你好", bubbles: true }));
        });
        await placeholder.waitFor({ state: "hidden" });
        expect(await editor.innerText()).toBe("你好");
        await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.press("Backspace");
        await placeholder.waitFor();
        expect(await editor.evaluate(element => document.activeElement === element)).toBe(true);
        await editor.evaluate(element => {
            element.innerHTML = "<br>";
            element.dispatchEvent(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true }));
        });
        await page.waitForFunction(() => Boolean(document.querySelector("[data-mention-placeholder]")));
        expect(await placeholder.isVisible()).toBe(true);
        expect(await editor.getAttribute("aria-placeholder")).toBe("聊想法、写内容");
        expect(await placeholder.getAttribute("aria-hidden")).toBe("true");
        expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/prompt-hints-empty-${width}-${dark ? "dark" : "light"}.png` });
        await editor.fill("正在输入新的创作要求");
        expect(await placeholder.count()).toBe(0);
        expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("composer prompt hints stream capabilities and stop for input and reduced motion", async () => {
    availableSkills = [skillFixture("hint-skill")];
    const page = await open(1280, true, false, false, ["hint-skill"]);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const hint = page.locator("[data-assistant-prompt-hint]");
        const skillHint = "输入 @ 引用已添加素材，输入 / 选择本轮技能";
        await page.clock.install();
        await page.clock.runFor(8000);
        expect(await hint.innerText()).toBe("聊想法、写内容");
        await page.clock.resume();
        await editor.fill("切换动效偏好");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.waitForFunction(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
        await editor.fill(""); await hint.waitFor();
        await page.waitForFunction(full => {
            const text = document.querySelector("[data-assistant-prompt-hint]")?.textContent || "";
            return text.length > 0 && full.startsWith(text) && text.length < full.length;
        }, skillHint);
        const partial = await hint.innerText();
        expect(skillHint.startsWith(partial)).toBe(true);
        expect(partial.length).toBeGreaterThan(0); expect(partial.length).toBeLessThan(skillHint.length);
        await page.waitForFunction(full => document.querySelector("[data-assistant-prompt-hint]")?.textContent === full, skillHint);
        expect(await hint.innerText()).toBe(skillHint);
        expect((await editor.innerText()).trim()).toBe("");
        expect(await editor.getAttribute("aria-placeholder")).toBe("聊想法、写内容");
        const bounds = await page.locator(".canvas-assistant-composer").boundingBox();
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-interaction/prompt-hints-skills-dark.png" });
        await editor.fill("@");
        await page.locator(".canvas-resource-mention-menu").waitFor();
        expect(await page.locator(".canvas-resource-mention-item.is-skill").count()).toBe(0);
        expect(await hint.count()).toBe(0);
        await page.keyboard.press("Escape"); await editor.fill("写一段开场");
        expect(await hint.count()).toBe(0); expect(await editor.innerText()).toBe("写一段开场");
        await editor.fill(""); await hint.waitFor();
        expect(await hint.innerText()).toBe("聊想法、写内容");
        const restoredBounds = await page.locator(".canvas-assistant-composer").boundingBox();
        expect(restoredBounds?.height).toBe(bounds?.height);
        await page.waitForFunction(full => document.querySelector("[data-assistant-prompt-hint]")?.textContent === full, skillHint);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.waitForFunction(() => document.querySelector("[data-assistant-prompt-hint]")?.textContent === "聊想法、写内容");
        await page.clock.runFor(12000);
        expect(await hint.innerText()).toBe("聊想法、写内容");
        expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("composer prompt hints switch to media capabilities without advertising skills", async () => {
    const page = await open(390, false);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const hint = page.locator("[data-assistant-prompt-hint]");
        for (const kind of ["image", "video"] as const) {
            await chooseMode(page, kind);
            const initial = kind === "image" ? "描述想生成的图片" : "描述画面、动作与声音";
            expect(await hint.innerText()).toBe(initial);
            await page.emulateMedia({ reducedMotion: "no-preference" });
            await page.waitForFunction(full => document.querySelector("[data-assistant-prompt-hint]")?.textContent === full, kind === "image" ? "描述主体、构图和风格，把想法变成画面" : "描述人物动作、镜头运动和氛围，让画面动起来");
            expect(await hint.innerText()).toBe(kind === "image" ? "描述主体、构图和风格，把想法变成画面" : "描述人物动作、镜头运动和氛围，让画面动起来");
            expect(await hint.innerText()).not.toContain("@");
            expect(await editor.innerText()).toBe("");
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/prompt-hints-${kind}-390-light.png` });
            await page.emulateMedia({ reducedMotion: "reduce" });
            await page.waitForFunction(text => document.querySelector("[data-assistant-prompt-hint]")?.textContent === text, initial);
        }
        expect(chatBodies).toHaveLength(0); expect(directBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("composition enter never submits, shift enter adds a line and plain enter submits once", async () => {
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("一只猫");
        await editor.evaluate(element => { element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true, cancelable: true })); });
        expect(chatBodies).toHaveLength(0);
        await editor.evaluate(element => element.dispatchEvent(new CompositionEvent("compositionend", { data: "猫", bubbles: true })));
        await page.keyboard.press("Shift+Enter"); await page.keyboard.type("窗边");
        expect(await editor.innerText()).toContain("\n"); expect(chatBodies).toHaveLength(0);
        await page.keyboard.press("Enter"); await page.getByRole("button", { name: "停止回复", exact: true }).waitFor();
        expect(chatBodies).toHaveLength(1); expect(chatBodies[0].message).toContain("窗边"); finish(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("activity keeps user expansion through terminal events and respects explicit collapse", async () => {
    const page = await open();
    try {
        await send(page); streams[0].enqueue(line({ type: "lifecycle", phase: "tool", toolName: "document_read", toolCallId: "read" }));
        const head = page.locator(".assistant-process-head");
        await page.locator('.assistant-process-head[aria-expanded="true"]').waitFor();
        await head.click();
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        await head.click();
        expect(await head.getAttribute("aria-expanded")).toBe("true");
        streams[0].enqueue(line({ type: "lifecycle", phase: "tool_end", toolName: "document_read", toolCallId: "read", success: false }));
        finish(0, { toolCalls: [{ tool: "document_read", toolCallId: "read", isError: true }] });
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        // 结束后的自动收起不能覆盖用户展开。
        await page.waitForTimeout(1200);
        expect(await head.getAttribute("aria-expanded")).toBe("true"); await head.click();
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        expect(await head.textContent()).toContain("未能读取参考文档"); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test("finished reply collapses process and plan into one summary across reload dark=" + dark, async () => {
    const page = await open(dark ? 1280 : 390, dark);
    try {
        await send(page, "先写开场方案，不生成作品");
        streams[0].enqueue(line({ type: "lifecycle", phase: "tool", toolName: "document_read", toolCallId: "read" }));
        streams[0].enqueue(line({ type: "creation_plan", steps: plan }));
        const turn = page.locator(".creation-chat-turn").last();
        const head = turn.locator(".assistant-process-head");
        await turn.locator(".assistant-process-steps").waitFor({ state: 'attached' });
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        expect(await head.innerText()).toContain('已完成 1/2 步');
        expect(await turn.getByRole("button", { name: "复制回复", exact: true }).count()).toBe(0);
        streams[0].enqueue(line({ type: "lifecycle", phase: "tool_end", toolName: "document_read", toolCallId: "read", success: true }));
        const completed = { ...initialTurn, turnId: "t2", reply: "开场方案：\n\n1. 环境：薄雾中的遗迹。\n2. 人物：机械师走进画面。", toolCalls: [{ tool: "document_read", toolCallId: "read", isError: false }], plan: plan.map(step => ({ ...step, status: "completed" })) };
        finish(0, completed);
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector(".creation-chat-turn:last-of-type .assistant-process-head")?.getAttribute("aria-expanded") === "false");
        expect(await head.innerText()).toContain("处理完成"); expect(await head.innerText()).toContain("2 步");
        // 摘要在正文上方。
        expect(await turn.evaluate(element => { const process = element.querySelector(".assistant-process"), text = element.querySelector(".ai-message-markdown, .creation-chat-answer-content p"); return Boolean(process && text && process.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING); })).toBe(true);
        expect(await turn.innerText()).toContain("机械师走进画面");
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await turn.getByRole("button", { name: "复制回复", exact: true }).click();
        expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(completed.reply);
        await turn.getByRole("status").filter({ hasText: "已复制" }).waitFor();
        expect(await page.locator(".ant-message-notice").count()).toBe(0);
        history = [completed]; await page.reload();
        await page.getByRole("button", { name: "复制回复", exact: true }).waitFor();
        expect(await page.locator(".assistant-process-head").getAttribute("aria-expanded")).toBe("false");
        expect(await page.locator(".creation-chat-answer-content").innerText()).toContain("机械师走进画面");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test("completed text keeps stale plan steps interrupted instead of marking them done dark=" + dark, async () => {
    const page = await open(dark ? 1280 : 390, dark);
    try {
        await send(page, "按计划写完短篇");
        streams[0].enqueue(line({ type: "creation_plan", steps: plan }));
        streams[0].enqueue(line({ type: "text_delta", delta: "故事正文。\n\n（全文完）" }));
        const contentParts = [
            { type: "text", id: "intro", text: "开始写作。" },
            { type: "tool", id: "plan-1", toolCallId: "plan-1", toolName: "creation_plan", state: "completed" },
            { type: "text", id: "body", text: "故事正文。\n\n（全文完）" },
            { type: "tool", id: "plan-2", toolCallId: "plan-2", toolName: "creation.plan", state: "running" },
        ];
        streams[0].enqueue(line({ type: "assistant_content", parts: contentParts }));
        const turn = page.locator(".creation-chat-turn").last();
        await turn.locator('.assistant-process-head').click();
        await turn.locator(".assistant-process-steps").waitFor();
        await turn.getByText("（全文完）", { exact: true }).waitFor();
        expect(await turn.locator('.assistant-process-steps > .assistant-process-row[data-state="running"]').count()).toBe(1);
        expect(await turn.locator(".assistant-process").innerText()).not.toContain("安排步骤");
        const completed = { ...initialTurn, turnId: "t2", reply: "故事正文。\n\n（全文完）", plan,
            contentParts: contentParts.map(part => part.type === "tool" ? { ...part, state: "completed" } : part) };
        finish(0, completed);
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        expect(await turn.innerText()).toContain("（全文完）");
        expect(await turn.locator(".assistant-process-head").innerText()).toContain("处理已中断");
        expect(plan[1].status).toBe("in_progress");
        history = [completed]; await page.reload();
        await page.getByRole("button", { name: "复制回复", exact: true }).waitFor();
        expect(await page.locator(".assistant-process-head").innerText()).toContain("处理已中断");
        expect(await page.locator(".creation-chat-answer-content").innerText()).not.toContain("安排步骤");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const outcome of ["cancelled", "failed", "tool-failed", "tool-interrupted", "question"]) test("incomplete execution plan stays visible after " + outcome, async () => {
    history = [{ ...initialTurn, reply: "已有部分正文。", plan,
        ...(outcome === "cancelled" ? { cancelled: true } : outcome === "failed" ? { error: "输出被截断", errorReason: "model_output_limit" } : outcome === "tool-failed" ? { toolCalls: [{ tool: "document_read", toolCallId: "read", isError: true }] } : outcome === "tool-interrupted" ? { contentParts: [{ type: "text", id: "text", text: "已有部分正文。" }, { type: "tool", id: "tool", toolCallId: "read", toolName: "document_read", state: "interrupted" }] } : { questions: [question] }),
    }];
    const page = await open();
    try {
        const view = page.locator(".assistant-process");
        await view.waitFor(); await view.locator(".assistant-process-head").click();
        const expectedSummary = outcome === "question" ? "等待你的回答" : outcome === "tool-failed" ? "未能读取参考文档" : outcome === "tool-interrupted" ? "共 2 步中断" : outcome === "cancelled" ? "已停止" : outcome === "failed" ? "处理遇到问题" : "处理已中断";
        expect(await view.locator(".assistant-process-head").innerText()).toContain(expectedSummary);
        expect(await view.locator('.assistant-process-steps > .assistant-process-row[data-state="running"]').count()).toBe(0);
        expect(await view.locator(".assistant-process-spin").count()).toBe(0);
        if (outcome === "question") await page.getByLabel("创作澄清问题").waitFor();
        else expect(await page.locator(".creation-chat-answer-content").innerText()).toContain("已有部分正文");
        await page.reload(); await page.locator(".assistant-process").waitFor();
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("lost final receipt keeps plan in reconciliation instead of claiming completion", async () => {
    const page = await open();
    try {
        await send(page, "写一篇短篇");
        streams[0].enqueue(line({ type: "creation_plan", steps: plan }));
        streams[0].enqueue(line({ type: "text_delta", delta: "正文已写完。" }));
        await page.locator(".assistant-process-steps").waitFor({ state: 'attached' });
        streams[0].close();
        await page.locator(".assistant-process-head").filter({ hasText: "正在确认进度" }).waitFor();
        expect(await page.getByRole("button", { name: "发送", exact: true }).count()).toBe(0);
        expect(await page.locator(".creation-chat-answer-content").innerText()).toContain("正文已写完");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("empty process has no disclosure control and leaves after one second with reduced motion", async () => {
    const page = await open();
    try {
        await send(page, "简单回复即可");
        const process = page.locator(".creation-chat-turn:last-of-type .assistant-process");
        const head = process.locator(".assistant-process-head");
        await head.waitFor();
        expect(await head.getAttribute("data-static")).not.toBeNull();
        expect(await head.getAttribute("aria-expanded")).toBeNull();
        expect(await head.locator(".assistant-process-chevron").count()).toBe(0);
        finish(0, { contentParts: [], toolCalls: [], plan: [], reply: "收到。" });
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        await process.waitFor({ state: "hidden", timeout: 2500 });

        await send(page, "需要查看步骤");
        const processWithContent = page.locator(".creation-chat-turn:last-of-type .assistant-process");
        finish(1, { contentParts: [{ type: "tool", id: "read", toolCallId: "read", toolName: "document_read", state: "completed" }],
            toolCalls: [{ tool: "document_read", toolCallId: "read", isError: false }], plan: [], reply: "已读取。",
            attemptStartedAt: initialTurn.createdAt, completedAt: initialTurn.completedAt });
        const summary = processWithContent.locator(".assistant-process-head");
        await summary.waitFor();
        expect(await processWithContent.locator(".assistant-process-steps").evaluate(element => getComputedStyle(element, "::before").backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        await page.waitForFunction(() => document.querySelector(".creation-chat-turn:last-of-type .assistant-process-head")?.getAttribute("aria-expanded") === "false");
        const labelBox = await summary.locator(".assistant-process-label").boundingBox();
        const metaBox = await summary.locator(".assistant-process-meta").boundingBox();
        expect(labelBox).not.toBeNull(); expect(metaBox).not.toBeNull();
        const headingGap = await summary.locator(".assistant-process-heading").evaluate(element => parseFloat(getComputedStyle(element).columnGap));
        expect(metaBox!.x - (labelBox!.x + labelBox!.width)).toBeCloseTo(headingGap, 1);
        await summary.hover();
        expect(await summary.evaluate(element => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
        const hoverInk = await summary.locator(".assistant-process-meta").evaluate(element => getComputedStyle(element).color);
        expect(await summary.locator(".assistant-process-label").evaluate(element => getComputedStyle(element).color)).toBe(hoverInk);
        await summary.evaluate(element => (element as HTMLElement).focus({ focusVisible: true }));
        expect(await summary.evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe("none");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("failed reply copy explains the problem beside its button without a global message", async () => {
    history = [{ ...initialTurn, reply: "这段内容应保留以便手动复制。" }];
    const page = await open();
    try {
        await page.evaluate(() => {
            Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async () => { throw new DOMException("denied", "NotAllowedError"); } });
            Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
        });
        await page.getByRole("button", { name: "复制回复", exact: true }).click();
        await page.getByRole("tooltip").getByText("复制未成功，请选择正文后复制", { exact: true }).waitFor();
        expect(await page.locator(".ant-message-notice").count()).toBe(0);
        expect(await page.locator(".creation-chat-answer-content").innerText()).toContain("这段内容应保留");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("generation updates hide handoff prose without hiding failed or stopped replies", async () => {
    const saved = makeDraft("existing"); saved.run.originTurnId = "earlier-turn"; drafts = [saved];
    history = [
        { ...initialTurn, reply: "已有草稿修改完成，点击最新确认卡。", toolCalls: [{ tool: "creation.draft.upsert", args: { id: "existing" }, isError: false }] },
        { ...initialTurn, turnId: "failed-write", reply: "草稿保存失败，请检查配置。", toolCalls: [{ tool: "creation_draft_upsert", isError: true }] },
        { ...initialTurn, turnId: "failed-turn", reply: "已保留的部分分析。", error: "本轮回复未完成", toolCalls: [{ tool: "creation_draft_upsert", isError: false }] },
        { ...initialTurn, turnId: "stopped-turn", reply: "停止前的有效说明。", cancelled: true, toolCalls: [{ tool: "creation_draft_upsert", isError: false }] },
    ];
    const page = await open();
    try {
        await page.getByRole("button", { name: "将原生成内容放入输入区", exact: true }).waitFor();
        expect(await page.getByText(history[0].reply, { exact: true }).count()).toBe(0);
        for (const turn of history.slice(1)) expect(await page.getByText(turn.reply, { exact: true }).count()).toBe(1);
        expect(await page.locator(".creation-chat-turn").filter({ hasText: "已保留的部分分析。" }).getByRole("alert").count()).toBe(1);
        // 这一轮没有提交过生成，停止提示不再说“生成会继续”。
        expect(await page.getByText("已停止。", { exact: true }).count()).toBe(1);
        expect(await page.getByText("已停止。已经提交的生成会继续，可以在下方查看。", { exact: true }).count()).toBe(0);
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const state of ["settled", "open", "unknown"] as const) test(`conflicting request ${state} preserves references and releases only a confirmed settled identity`, async () => {
    history = [initialTurn];
    const draft = makeDraft("conflict-result", "image", "submitted"); draft.submissions = [{ id: "s", taskId: "conflict-result" }]; drafts = [draft];
    tasks["conflict-result"] = baseTask("conflict-result", { status: "succeeded", outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "media", materializedAssetId: "asset-continuation", providerArtifactRef: "resource:media" }] });
    const page = await open();
    try {
        await page.getByRole("button", { name: "继续修改", exact: true }).click();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("参考原图修改光线");
        await chooseMode(page, "text");
        conflictState = state;
        const rejected = page.waitForResponse(r => r.url().endsWith("/assistant/chat") && r.status() === 409);
        await page.getByRole("button", { name: "发送", exact: true }).click(); await rejected;
        await page.locator(".assistant-status-banner [role=alert]").waitFor();
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        expect(chatBodies).toHaveLength(1);
        expect(await editor.innerText()).toBe("参考原图修改光线");
        expect(await page.locator(".creation-chat-input .assistant-attachment-compact").count()).toBe(1);
        expect(await page.locator(".creation-chat-thread > .creation-chat-turn").count()).toBe(1);
        const originalId = chatBodies[0].clientRequestId;
        if (state === "settled") {
            expect(await page.locator(".assistant-status-banner [role=alert]").innerText()).toContain("上一次请求已结束");
            await page.waitForTimeout(600); await page.reload();
            await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") === "true");
            expect(await editor.innerText()).toBe("参考原图修改光线");
        }
        conflictState = undefined;
        const accepted = page.waitForResponse(r => r.url().endsWith("/assistant/chat") && r.status() === 200);
        await page.getByRole("button", { name: "发送", exact: true }).click(); await accepted;
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.textContent === "");
        expect(chatBodies).toHaveLength(2);
        if (state === "settled") expect(chatBodies[1].clientRequestId).not.toBe(originalId);
        else expect(chatBodies[1].clientRequestId).toBe(originalId);
        expect(chatBodies[1].attachments).toEqual(chatBodies[0].attachments);
        finish(0); expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("first text submission switches from home to chat without dropping the pending message", async () => {
    let releaseCreate!: () => void, releaseChat!: () => void;
    createHold = new Promise<void>(resolve => { releaseCreate = resolve; });
    chatHold = new Promise<void>(resolve => { releaseChat = resolve; });
    const page = await open();
    try {
        await page.getByRole("heading", { name: "今天，想创作些什么？", exact: true }).waitFor();
        await page.evaluate(() => {
            const samples: Array<{ home: boolean; message: string; contenteditable: string | null }> = [];
            let pendingSeen = false;
            const snapshot = () => {
                const chat = document.querySelector<HTMLElement>(".creation-chat");
                if (!chat) return;
                const message = chat.querySelector(".creation-chat-user")?.textContent || "";
                if (message.includes("首条消息保持连续")) pendingSeen = true;
                if (!pendingSeen) return;
                samples.push({
                    home: chat.classList.contains("is-home"),
                    message,
                    contenteditable: document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") || null,
                });
            };
            Object.assign(window, { firstSendTransitionSamples: samples });
            new MutationObserver(snapshot).observe(document.querySelector("#root")!, { subtree: true, childList: true, characterData: true, attributes: true });
        });
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("首条消息保持连续");
        const requested = page.waitForRequest(request => request.url().endsWith("/api/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click();
        const pendingMessage = page.locator(".creation-chat-user").filter({ hasText: "首条消息保持连续" });
        await pendingMessage.waitFor();
        releaseCreate();
        await requested;
        await page.waitForFunction(() => !document.querySelector(".creation-chat")?.classList.contains("is-home"));
        expect(await pendingMessage.count()).toBe(1);
        const samples = await page.evaluate(() => (window as typeof window & { firstSendTransitionSamples: Array<{ home: boolean; message: string; contenteditable: string | null }> }).firstSendTransitionSamples);
        expect(samples.length).toBeGreaterThan(0);
        expect(samples.every(sample => sample.message === "首条消息保持连续")).toBe(true);
        expect(samples.some(sample => sample.home && !sample.message && sample.contenteditable !== "false")).toBe(false);
        expect(await editor.innerText()).toBe("");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { releaseCreate?.(); releaseChat?.(); await page.close(); }
});

for (const width of [390, 1280]) for (const dark of [false, true]) test(`first message shows as a pending bubble at once and keeps it through admission width=${width} dark=${dark}`, async () => {
    let release!: () => void; chatHold = new Promise<void>(resolve => { release = resolve; });
    const page = await open(width, dark);
    try {
        await page.getByRole("heading", { name: "今天，想创作些什么？", exact: true }).waitFor();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("你好");
        const requested = page.waitForRequest(request => request.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click(); await requested;
        // 受理前就显示为气泡：输入框立即清空并保持可编辑，只锁住发送按钮。
        expect(await page.locator(".creation-chat-empty").count()).toBe(0);
        expect(await page.locator(".creation-chat-turn").count()).toBe(1);
        expect(await page.locator(".creation-chat-user").innerText()).toBe("你好");
        expect(await editor.innerText()).toBe("");
        expect(await editor.getAttribute("contenteditable")).toBe("true");
        const submit = page.getByRole("button", { name: "正在提交", exact: true });
        expect(await submit.isDisabled()).toBe(true);
        expect(await submit.locator(".ant-btn-loading-icon").count()).toBe(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        // 标记待受理气泡的 DOM，受理后必须还是同一个节点，不能卸载重挂。
        await page.locator(".creation-chat-turn").evaluate(element => { (element as HTMLElement).dataset.pendingProbe = "1"; });
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/first-send-${width}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        const accepted = page.waitForResponse(response => response.url().endsWith("/assistant/chat")); release(); await accepted;
        await page.locator(".creation-chat-user").waitFor();
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(await page.locator(".creation-chat-user").innerText()).toBe("你好");
        expect(await page.locator(".creation-chat-turn").getAttribute("data-pending-probe")).toBe("1");
        expect(await editor.innerText()).toBe("");
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") === "true");
        finish(0, { userText: "你好" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

test("rejected first message keeps its text and references without publishing a message", async () => {
    rejectChat = true;
    let release!: () => void; chatHold = new Promise<void>(resolve => { release = resolve; });
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("参考这份设定");
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "setting.txt", mimeType: "text/plain", buffer: Buffer.from("setting") });
        const attachment = page.locator(".creation-chat-input .assistant-attachment-compact").filter({ hasText: "setting.txt" });
        await attachment.waitFor();
        const requested = page.waitForRequest(request => request.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click(); await requested;
        // 待受理时文字和素材已离开输入框，显示在待受理气泡里。
        expect(await page.locator(".creation-chat-turn").count()).toBe(1);
        expect(await page.locator(".creation-chat-user").innerText()).toContain("参考这份设定");
        expect(await editor.innerText()).toBe("");
        expect(await attachment.count()).toBe(0);
        expect(await page.getByRole("button", { name: "正在提交", exact: true }).isDisabled()).toBe(true);
        const rejected = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 403); release(); await rejected;
        // 明确拒绝后气泡撤下，文字和素材放回输入框。
        await page.getByRole("heading", { name: "今天，想创作些什么？", exact: true }).waitFor();
        expect(await editor.innerText()).toContain("参考这份设定");
        expect(await attachment.count()).toBe(1);
        expect(await page.locator(".creation-chat-turn").count()).toBe(0);
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") === "true");
        expect(await page.getByRole("button", { name: "移除 setting.txt", exact: true }).isDisabled()).toBe(false);
        rejectChat = false;
        await send(page, await editor.innerText());
        expect(chatBodies).toHaveLength(2);
        expect(chatBodies[1].clientRequestId).toBe(chatBodies[0].clientRequestId);
        finish(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

test("pending message leaves the composer editable and keeps text typed before admission", async () => {
    let release!: () => void; chatHold = new Promise<void>(resolve => { release = resolve; });
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("先写故事");
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("first") });
        const attachments = page.locator(".creation-chat-input .assistant-attachment-compact");
        await attachments.filter({ hasText: "first.txt" }).waitFor();
        const requested = page.waitForRequest(request => request.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click(); await requested;
        // 发送的内容已在待受理气泡里；输入框可以继续写下一条，但发送按钮保持锁定。
        expect(await page.locator(".creation-chat-user").innerText()).toBe("先写故事");
        expect(await editor.innerText()).toBe("");
        expect(await editor.getAttribute("contenteditable")).toBe("true");
        expect(await attachments.count()).toBe(0);
        await editor.focus(); await page.keyboard.insertText("下一条构思");
        expect(await editor.innerText()).toBe("下一条构思");
        expect(await page.getByRole("button", { name: "正在提交", exact: true }).isDisabled()).toBe(true);
        const accepted = page.waitForResponse(response => response.url().endsWith("/assistant/chat")); release(); await accepted;
        await page.locator(".creation-chat-user").waitFor();
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        // 受理只清掉已发送的内容，等待期间新写的文字保留。
        expect(await editor.innerText()).toBe("下一条构思");
        expect(await attachments.count()).toBe(0);
        await editor.fill("");
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "next.txt", mimeType: "text/plain", buffer: Buffer.from("next") });
        await attachments.filter({ hasText: "next.txt" }).waitFor();
        await editor.fill("新的构思");
        expect(await editor.innerText()).toBe("新的构思");
        const nextRemove = page.getByRole("button", { name: "移除 next.txt", exact: true });
        expect(await nextRemove.isDisabled()).toBe(false);
        await attachments.filter({ hasText: "next.txt" }).hover();
        await nextRemove.click();
        expect(await attachments.count()).toBe(0);
        finish(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

for (const recover of [false, true, "reload"]) test(`late admission keeps the pending bubble and the send lock until reconciliation recovery=${recover}`, async () => {
    lostAdmission = recover !== false;
    let release!: () => void; chatHold = new Promise<void>(resolve => { release = resolve; }); delaySession = true;
    const page = await open();
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("第一条要求");
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("first") });
        const attachments = page.locator(".creation-chat-input .assistant-attachment-compact");
        await attachments.filter({ hasText: "first.txt" }).waitFor();
        const requested = page.waitForRequest(request => request.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click(); await requested;
        expect(await page.locator(".creation-chat-user").innerText()).toBe("第一条要求");
        expect(await editor.innerText()).toBe("");
        expect(await attachments.count()).toBe(0);
        const accepted = page.waitForResponse(response => response.url().endsWith("/assistant/chat")); release(); await accepted;
        if (recover) {
            if (recover === true) {
                streams[0].enqueue(line({ type: "observer_error", reason: "interrupted" })); streams[0].close();
                await page.locator('.assistant-status-banner[data-tone="warning"]').getByRole("button", { name: "重新读取", exact: true }).waitFor();
                // 结果未确认：待受理气泡留在原处，发送按钮继续锁定，不能重复提交。
                expect(await page.locator(".creation-chat-turn").count()).toBe(1);
                const submit = page.getByRole("button", { name: "正在提交", exact: true });
                expect(await submit.isDisabled()).toBe(true);
                expect(await submit.locator(".ant-btn-loading-icon").count()).toBe(1);
                expect(await editor.innerText()).toBe("");
                expect(await attachments.count()).toBe(0);
            }
            history = [{ ...initialTurn, turnId: "t2", clientRequestId: chatBodies[0].clientRequestId, userText: chatBodies[0].message, attachments: chatBodies[0].attachments, reply: "第一条已完成。" }];
            if (recover === "reload") {
                await page.waitForTimeout(600);
                const beforeReload = await page.evaluate(async () => { const db = await new Promise<IDBDatabase>(resolve => { const request = indexedDB.open("vetra-assistant-input"); request.onsuccess = () => resolve(request.result); }); try { return await new Promise(resolve => { const request = db.transaction("drafts").objectStore("drafts").getAll(); request.onsuccess = () => resolve(request.result); }); } finally { db.close(); } });
                expect(beforeReload).toEqual([expect.objectContaining({ text: expect.stringContaining("第一条要求") })]);
                await page.reload({ waitUntil: "domcontentloaded" });
                await page.getByRole("button", { name: "发送", exact: true }).waitFor();
                await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") === "true");
            }
            else await page.locator(".assistant-status-banner").getByRole("button", { name: "重新读取", exact: true }).click();
        }
        if (!recover) { streams[0].enqueue(line({ type: "session", sessionId: "s1", turnId: "t2" })); finish(0, { reply: "第一条已完成。" }); }
        await attachments.filter({ hasText: "first.txt" }).waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "发送", exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") === "true");
        expect(await editor.innerText()).toBe("");
        expect(await attachments.count()).toBe(0);
        await editor.fill("尚未发送的下一条");
        await page.getByLabel("添加参考素材文件").setInputFiles({ name: "next.txt", mimeType: "text/plain", buffer: Buffer.from("next") });
        await attachments.filter({ hasText: "next.txt" }).waitFor();
        expect(await editor.innerText()).toContain("尚未发送的下一条");
        expect(await page.getByRole("button", { name: "移除 next.txt", exact: true }).isDisabled()).toBe(false);
        lostAdmission = false;
        const nextAccepted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await nextAccepted;
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.textContent === "");
        expect(chatBodies).toHaveLength(2);
        expect(chatBodies[1].message).toContain("尚未发送的下一条");
        expect(chatBodies[1].attachments.map((item: any) => item.resourceId)).toEqual(["uploaded-next.txt"]);
        expect(chatBodies[1].clientRequestId).not.toBe(chatBodies[0].clientRequestId);
        finish(1); expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

test("each conversation uses its own dated action row without duplicating multi output timestamps", async () => {
    history = [{ ...initialTurn, createdAt: "2026-10-18T01:02:03Z", completedAt: "2026-10-18T01:02:11Z" }, { ...initialTurn, turnId: "text", reply: "这是一条单独的文字回复。", createdAt: "2026-10-20T04:05:06Z", completedAt: "2026-10-20T04:06:09Z" }];
    const draft = makeDraft("multi-clock", "image", "submitted");
    draft.submissions = [{ id: "first-clock", taskId: "first-clock" }, { id: "second-clock", taskId: "second-clock" }]; drafts = [draft];
    const output = { outputIndex: 0, mediaType: "image", resourceId: "media", materializedAssetId: "asset-clock", providerArtifactRef: "resource:media" };
    tasks["first-clock"] = baseTask("first-clock", { status: "succeeded", completedAt: "2026-10-18T01:03:08Z", outputs: [output, { ...output, outputIndex: 1 }] });
    tasks["second-clock"] = baseTask("second-clock", { status: "succeeded", outputs: [output] });
    const page = await open();
    try {
        await page.getByRole("group", { name: "作品操作", exact: true }).nth(2).waitFor();
        const times = page.locator(".creation-message-time");
        expect(await times.count()).toBe(2);
        expect(await times.evaluateAll(elements => elements.map(element => element.getAttribute("datetime")))).toEqual(["2026-10-18T01:02:11.000Z", "2026-10-20T04:06:09.000Z"]);
        expect(await page.locator(".creation-chat-turn").first().locator(".creation-media-actions .creation-message-time").count()).toBe(1);
        expect(await page.locator(".creation-chat-turn").last().locator(".creation-chat-reply-actions .creation-message-time").count()).toBe(1);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("group", { name: "作品操作", exact: true }).nth(2).waitFor();
        expect(await times.evaluateAll(elements => elements.map(element => element.getAttribute("datetime")))).toEqual(["2026-10-18T01:02:11.000Z", "2026-10-20T04:06:09.000Z"]);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"]) test(kind + " reply timestamp uses assistant end independently of generation and delivery", async () => {
    videoMedia = kind === "video"; history = [initialTurn];
    const draft = makeDraft("clock", kind, "submitted"); draft.submissions = [{ id: "clock", taskId: "clock" }]; drafts = [draft];
    tasks.clock = baseTask("clock", { type: kind === "video" ? "canvas_video" : "canvas_image", status: "queued", createdAt: "2026-10-19T01:00:00Z", completedAt: "2026-10-19T01:00:01Z" });
    const page = await open();
    try {
        await page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位").waitFor();
        const time = page.locator(".creation-message-time");
        expect(await time.count()).toBe(1);
        expect(await time.getAttribute("datetime")).toBe("2026-10-20T00:00:08.000Z");
        expect(await time.getAttribute("title")).toContain("回复结束时间");
        tasks.clock = { ...tasks.clock, status: "succeeded", completedAt: "2026-10-20T00:03:18Z", outputs: [{ outputIndex: 0, mediaType: kind, resourceId: "media", materializedAssetId: "clock-asset" }] };
        for (const patch of [{ resultState: "MATERIALIZING" }, { resultState: "FAILED_RETRYABLE" }, { resultState: undefined }, { completedAt: "invalid" }, { completedAt: undefined }]) {
            tasks.clock = { ...tasks.clock, ...patch };
            await page.reload({ waitUntil: "domcontentloaded" }); await page.getByRole("group", { name: "作品操作", exact: true }).waitFor();
            expect(await time.count()).toBe(1);
            expect(await time.getAttribute("datetime")).toBe("2026-10-20T00:00:08.000Z");
            expect(await time.getAttribute("title")).toContain("回复结束时间");
        }
        tasks.clock = { ...tasks.clock, completedAt: "2026-10-20T00:03:18Z" };
        for (const completedAt of [undefined, "invalid"]) {
            history = [{ ...initialTurn, completedAt }];
            await page.reload({ waitUntil: "domcontentloaded" }); await page.getByRole("group", { name: "作品操作", exact: true }).waitFor();
            expect(await time.count()).toBe(0);
        }
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`text reply elapsed updates while streaming and survives completion and refresh dark=${dark}`, async () => {
    history = [];
    const page = await open(dark ? 1280 : 375, dark);
    const createdAt = "2026-10-22T00:00:00Z", completedAt = "2026-10-22T00:01:03Z";
    try {
        await send(page, "写一段猫的故事");
        const elapsed = page.locator('[aria-label^="回复耗时 "]');
        const runningElapsed = page.locator('.assistant-process[data-state="running"] .assistant-process-meta');
        await runningElapsed.waitFor();
        const first = await runningElapsed.textContent();
        await page.waitForFunction(previous => document.querySelector('.assistant-process[data-state="running"] .assistant-process-meta')?.textContent !== previous, first);
        streams[0].enqueue(line({ type: "text_delta", delta: "窗边的一只猫" }));
        await page.getByText("窗边的一只猫", { exact: true }).waitFor();
        expect(await elapsed.count()).toBe(0);
        expect(await runningElapsed.count()).toBe(1);
        expect(await page.locator(".ai-message-markdown-streaming").count()).toBe(1);
        const caret = await page.locator(".ai-message-markdown-streaming").evaluate(element => {
            const paragraph = element.querySelector(".ai-message-markdown-paragraph")!;
            return { trailing: getComputedStyle(element, "::after").display, inline: getComputedStyle(paragraph, "::after").display, width: getComputedStyle(paragraph, "::after").width };
        });
        expect(caret).toEqual({ trailing: "none", inline: "inline-block", width: "2px" });
        expect(await page.locator(".creation-chat-reply-actions time").count()).toBe(0);
        const heading = await page.locator('.assistant-process[data-state="running"] .assistant-process-heading').evaluate(element => {
            const label = element.querySelector('.assistant-process-label')!.getBoundingClientRect();
            const timer = element.querySelector('.assistant-process-meta')!.getBoundingClientRect();
            return { labelRight: label.right, labelY: label.y, timerX: timer.x, timerY: timer.y };
        });
        expect(heading.timerX).toBeGreaterThan(heading.labelRight);
        expect(Math.abs(heading.timerY - heading.labelY)).toBeLessThan(2);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/text-running-${dark ? "dark" : "light"}.png` });
        finish(0, { reply: "窗边的一只猫醒来了。", createdAt, attemptStartedAt: createdAt, completedAt });
        const finished = page.locator('.creation-chat-reply-actions [aria-label="回复耗时 1 分 3 秒"]');
        await finished.waitFor();
        expect(await finished.textContent()).toBe("1 分 3 秒");
        expect(await elapsed.count()).toBe(1);
        expect(await page.locator(".creation-chat-result-actions").count()).toBe(0);
        history = [{ ...initialTurn, turnId: "t2", reply: "窗边的一只猫醒来了。", createdAt, completedAt }];
        await page.reload(); await finished.waitFor();
        expect(await finished.textContent()).toBe("1 分 3 秒");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/text-elapsed-${dark ? "dark" : "light"}.png` });
        for (const patch of [{ completedAt: undefined }, { completedAt: "invalid" }, { createdAt: "invalid" }, { completedAt: "2026-10-21T00:00:00Z" }]) {
            history = [{ ...initialTurn, reply: "已完成的回复。", createdAt, completedAt, ...patch }];
            await page.reload(); await page.getByRole("button", { name: "复制回复", exact: true }).waitFor();
            expect(await elapsed.count()).toBe(0);
        }
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const dark of [false, true]) test(`empty and truncated replies show a short notice with manual retry dark=${dark}`, async () => {
    const page = await open(dark ? 390 : 1280, dark);
    try {
        for (const sample of [
            { errorReason: "model_empty_response", reply: "", title: "本次未返回内容" },
            { errorReason: "model_output_limit", reply: "已生成的部分内容", title: "回复未完成" },
        ]) {
            history = [{ ...initialTurn, ...sample, error: "failure" }];
            await page.reload();
            const notice = page.getByRole("alert").filter({ hasText: sample.title });
            await notice.waitFor();
            const failure = page.locator(".creation-failure").filter({ has: notice });
            expect(await failure.getByRole("button", { name: "重试", exact: true }).count()).toBe(1);
            expect(await notice.innerText()).not.toContain("token");
            if (sample.reply) await page.getByText(sample.reply, { exact: true }).waitFor();
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/${sample.errorReason}-${dark ? "dark" : "light"}.png` });
        }
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("empty live responses settle visibly and retry only on click", async () => {
    const page = await open();
    try {
        await send(page, "写一个简单页面");
        finish(0, { userText: chatBodies[0].message, reply: "", error: "本次未返回内容", errorReason: "model_empty_response" });
        const failure = page.locator(".creation-failure").filter({ hasText: "本次未返回内容" });
        await failure.waitFor();
        expect(chatBodies).toHaveLength(1);
        const admitted = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 200);
        await failure.getByRole("button", { name: "重试", exact: true }).click();
        await admitted;
        expect(chatBodies).toHaveLength(2);
        expect(chatBodies[1].message).toBe(chatBodies[0].message);
        expect(chatBodies[1].clientRequestId).not.toBe(chatBodies[0].clientRequestId);
        expect(chatBodies[1].retryOfTurnId).toBe("t2");
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        finish(1, { turnId: "retry-finished", reply: "已完成页面" });
        await page.getByText("已完成页面", { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("text reply elapsed remains available for empty failed and cancelled replies", async () => {
    const page = await open();
    try {
        for (const patch of [{ error: "HTTP 503", cancelled: false }, { error: null, cancelled: true }]) {
            history = [{ ...initialTurn, reply: "", ...patch }];
            await page.reload();
            const elapsed = page.getByLabel("回复耗时 8 秒", { exact: true });
            await elapsed.waitFor();
            expect(await elapsed.textContent()).toBe("8 秒");
            expect(await page.locator(".creation-task-elapsed").count()).toBe(1);
        }
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("text reply timestamps appear only after settlement and survive refresh without start time fallback", async () => {
    history = [];
    const page = await open();
    try {
        await send(page, "解释这个画面");
        expect(await page.locator(".creation-message-time").count()).toBe(0);
        finish(0, { reply: "画面的主体是一只猫。", completedAt: "2026-10-20T00:04:19Z" });
        const time = page.locator(".creation-chat-reply-actions .creation-message-time"); await time.waitFor();
        expect(await time.getAttribute("datetime")).toBe("2026-10-20T00:04:19.000Z");
        expect(await time.getAttribute("title")).toContain("回复结束时间");
        history = [{ ...initialTurn, reply: "画面的主体是一只猫。", completedAt: "2026-10-20T00:04:19Z" }];
        await page.reload({ waitUntil: "domcontentloaded" }); await time.waitFor();
        expect(await time.getAttribute("datetime")).toBe("2026-10-20T00:04:19.000Z");
        for (const completedAt of [undefined, "invalid"]) {
            history = [{ ...initialTurn, completedAt }];
            await page.reload({ waitUntil: "domcontentloaded" }); await page.getByRole("button", { name: "复制回复", exact: true }).waitFor();
            expect(await time.count()).toBe(0);
        }
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("resolved questions and hidden draft narration leave no orphan timestamp action rows", async () => {
    history = [{ ...initialTurn, questions: [question] }, { ...initialTurn, turnId: "answer", userText: "图片", questionAnswer: { turnId: "t1", questionId: "q1", optionId: "1", text: "图片" }, reply: "已准备好草稿。" }];
    const draft = makeDraft("answer-draft"); draft.run.originTurnId = "answer"; drafts = [draft];
    const page = await open();
    try {
        for (let reload = 0; reload < 2; reload++) {
            if (reload) await page.reload({ waitUntil: "domcontentloaded" });
            await page.getByText("已选择：图片", { exact: true }).waitFor();
            await page.getByRole("button", { name: "将原生成内容放入输入区", exact: true }).waitFor();
            expect(await page.locator(".creation-chat-reply-actions").count()).toBe(0);
            expect(await page.locator(".creation-message-time").count()).toBe(0);
            expect(await page.locator(".creation-chat-user").getByText("图片", { exact: true }).count()).toBe(0);
        }
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"]) for (const width of [390, 1280]) test(`finished ${kind} keeps compact artifact commands above metadata width=${width}`, async () => {
    videoMedia = kind === "video"; history = [{ ...initialTurn, reply: "作品已准备好，可以继续调整。" }];
    const draft = makeDraft("toolbar", kind, "submitted"); draft.submissions = [{ id: "toolbar", taskId: "toolbar" }]; drafts = [draft];
    tasks.toolbar = baseTask("toolbar", { type: kind === "video" ? "canvas_video" : "canvas_image", status: "succeeded", outputs: [{ outputIndex: 0, mediaType: kind, resourceId: "media", materializedAssetId: "asset-toolbar", providerArtifactRef: "resource:media" }] });
    const page = await open(width, width === 1280, width === 390);
    try {
        const actions = page.getByRole("group", { name: "作品操作", exact: true });
        const commands = actions.locator(".creation-media-commands");
        await commands.getByRole("button", { name: "更多", exact: true }).waitFor();
        expect(await commands.getByRole("button").evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")))).toEqual(["继续修改", "更多"]);
        expect(await actions.getByRole("button", { name: /复制/u }).count()).toBe(0);
        expect(await page.locator(".creation-chat-reply-actions").count()).toBe(0);
        expect(await actions.getByRole("button", { name: "继续修改", exact: true }).isEnabled()).toBe(true);
        expect(await actions.getByRole("button", { name: "生成视频", exact: true }).count()).toBe(0);
        const commandRects = await actions.locator("button, a").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { x: rect.x, right: rect.right, y: rect.y, width: rect.width, height: rect.height, centerY: rect.y + rect.height / 2 }; }));
        if (width === 390) expect(await actions.locator("button, a").evaluateAll(elements => elements.flatMap(element => { const rect = element.getBoundingClientRect(); return rect.width >= 44 && rect.height >= 44 ? [] : [{ name: element.getAttribute("aria-label"), width: rect.width, height: rect.height, coarse: matchMedia("(pointer: coarse)").matches, minHeight: getComputedStyle(element).minHeight }]; }))).toEqual([]);
        expect(Math.max(...commandRects.map(rect => rect.centerY)) - Math.min(...commandRects.map(rect => rect.centerY))).toBeLessThan(2);
        for (const command of await commands.locator("button, a").all()) {
            expect(await command.evaluate(element => { const bounds = element.closest(".creation-media-commands")!.getBoundingClientRect(), rect = element.getBoundingClientRect(); return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1; })).toBe(true);
        }
        expect(await commands.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(await actions.locator("button, a").evaluateAll(elements => elements.every(element => !element.textContent?.trim()))).toBe(true);
        expect(await page.locator(".creation-task-details, .creation-submitted-summary").count()).toBe(0);
        expect(await page.getByText("任务信息", { exact: true }).count()).toBe(0);
        const time = actions.locator(".creation-message-time");
        expect(await time.getAttribute("datetime")).toBe("2026-10-20T00:00:08.000Z");
        expect(await time.textContent()).toMatch(/^2026[/]10[/]20 \d{2}:00:08$/);
        expect(await time.evaluate(element => { const commands = element.closest(".creation-media-actions")!.querySelector(".creation-media-commands")!; return element.getBoundingClientRect().top >= commands.getBoundingClientRect().bottom; })).toBe(true);
        expect(await time.evaluate(element => { const bounds = element.parentElement!.getBoundingClientRect(), rect = element.getBoundingClientRect(); return rect.right <= Math.min(bounds.right, innerWidth) && rect.left >= bounds.left; })).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/result-${kind}-${width}.png` });
        expect(await page.locator(".creation-chat-answer-content").innerText()).toBe("");
        const more = commands.getByRole("button", { name: "更多", exact: true });
        await more.focus(); await page.keyboard.press("Enter");
        const menu = page.locator(".creation-artifact-more:visible");
        await menu.waitFor();
        expect(await menu.getByRole("button", { name: "另存为", exact: true }).isEnabled()).toBe(true);
        expect(await menu.getByRole("button", { name: "生成视频", exact: true }).count()).toBe(kind === "image" ? 1 : 0);
        if (kind === "image") expect(await menu.getByRole("button", { name: "生成视频", exact: true }).isEnabled()).toBe(true);
        expect(await menu.getByRole("button", { name: "添加到画布", exact: true }).isEnabled()).toBe(true);
        await page.waitForFunction(() => Boolean(document.activeElement?.closest(".creation-artifact-more")));
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "更多" && document.activeElement.getAttribute("aria-expanded") === "false");
        await more.click(); await menu.waitFor();
        await menu.getByRole("button", { name: kind === "image" ? "生成视频" : "添加到画布", exact: true }).click();
        if (kind === "image") {
            await page.locator(".creation-generate-button").filter({ hasText: "生成视频" }).waitFor();
            expect(directBodies).toHaveLength(0);
        }
        expect(await page.locator(".ant-message-notice").count()).toBe(0);
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const [kind, ratio] of [["image", "16:9"], ["image", "9:16"], ["video", "16:9"]] as const) for (const count of kind === "image" ? [4, 5, 6] : [4]) for (const layout of ["mobile", "desktop", "narrow-container"] as const) test(`batch ${kind} keeps compact cards and complete actions count=${count} ratio=${ratio} layout=${layout}`, async () => {
    videoMedia = kind === "video"; history = [initialTurn];
    const draft = makeDraft("batch-toolbar", kind, "submitted"); draft.run.state.count = count;
    draft.run.state.options.size = ratio;
    if (ratio === "9:16") attachmentFiles.media = { resource: { id: "media", provider: "local", kind: "image", status: "ready", mimeType: "image/svg+xml", size: 220, width: 360, height: 640 }, content: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="640"><rect width="360" height="640" fill="#d3c4b1"/></svg>' };
    draft.submissions = Array.from({ length: count }, (_, index) => ({ id: `sub-${index}`, taskId: `toolbar-${index}` })); drafts = [draft];
    for (let index = 0; index < count; index++) tasks[`toolbar-${index}`] = baseTask(`toolbar-${index}`, { type: kind === "image" ? "canvas_image" : "canvas_video", status: "succeeded", resultState: "READY", createdAt: "2026-10-20T00:00:00Z", outputs: [{ outputIndex: 0, mediaType: kind, resourceId: "media", materializedAssetId: `asset-${index}`, providerArtifactRef: "resource:media" }] });
    const page = await open(layout === "mobile" ? 390 : 1280, layout === "desktop", layout === "mobile");
    try {
        if (layout === "narrow-container") await page.addStyleTag({ content: ".creation-generation-results { width: 560px; max-width: 100%; }" });
        const gallery = page.locator(`.creation-generation-gallery[data-count="${count}"]`);
        await gallery.waitFor();
        const batchMetadata = page.locator(".creation-generation-metadata");
        await batchMetadata.locator(".creation-task-elapsed").waitFor();
        const actions = gallery.getByRole("group", { name: "作品操作", exact: true });
        await actions.nth(count - 1).getByRole("button", { name: "更多", exact: true }).waitFor();
        expect(await gallery.locator(".creation-chat-media").count()).toBe(count);
        const columns = kind === "image" ? layout === "mobile" ? 2 : Math.min(count, 5) : layout === "desktop" ? 4 : 2;
        expect(await gallery.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(columns);
        const rects = await gallery.locator(".creation-media-frame").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }; }));
        expect(Math.abs(rects[0].top - rects[columns - 1].top)).toBeLessThan(2);
        if (count > columns) {
            expect(rects[columns].top).toBeGreaterThan(rects[0].bottom);
            expect(rects[columns].left).toBeCloseTo(rects[0].left, 0);
        }
        if (kind === "image") {
            expect(await gallery.getAttribute("data-overflow")).toBeNull();
            expect(await gallery.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        }
        if (kind === "image") for (const rect of rects) {
            expect(rect.right - rect.left).toBeLessThanOrEqual(180);
            expect(rect.bottom - rect.top).toBeLessThanOrEqual(180);
            expect((rect.right - rect.left) / (rect.bottom - rect.top)).toBeCloseTo(ratio === "9:16" ? 9 / 16 : 16 / 9, 2);
        }
        if (kind === "image" && layout !== "mobile") {
            expect(rects[0].left).toBeCloseTo((await gallery.boundingBox())!.x, 0);
            for (let index = 1; index < columns; index++) expect(rects[index].left - rects[index - 1].right).toBeCloseTo(16, 0);
        }
        expect(await actions.count()).toBe(count);
        for (const item of await actions.all()) {
            const commands = item.locator(".creation-media-commands");
            expect(await commands.getByRole("button").evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")))).toEqual(["继续修改", "更多"]);
            const commandRects = await commands.getByRole("button").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { width: rect.width, height: rect.height, top: rect.top }; }));
            expect(commandRects.map(rect => [rect.width, rect.height])).toEqual(Array.from({ length: 2 }, () => layout === "mobile" ? [44, 44] : [24, 24]));
            expect(Math.max(...commandRects.map(rect => rect.top)) - Math.min(...commandRects.map(rect => rect.top))).toBeLessThan(2);
            expect(await commands.locator("button svg").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return [rect.width, rect.height]; }))).toEqual([[14, 14], [14, 14]]);
            expect(await commands.evaluate(element => { const bounds = element.getBoundingClientRect(); return element.scrollWidth <= element.clientWidth && Array.from(element.querySelectorAll("button")).every(button => { const rect = button.getBoundingClientRect(); return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1; }); })).toBe(true);
            expect(await item.locator(".creation-media-metadata").isVisible()).toBe(false);
            expect(await item.locator(".creation-media-metadata").textContent()).toBe("");
        }
        expect(await page.locator(".creation-generation-results-heading, .creation-generation-item-heading").count()).toBe(0);
        expect(await page.getByText(/次提交/u).count()).toBe(0);
        expect(await page.locator(".creation-task-elapsed").count()).toBe(1);
        expect(await batchMetadata.locator(".creation-task-elapsed").textContent()).toMatch(/^\d/u);
        expect(await gallery.locator(".creation-message-time").count()).toBe(0);
        expect(await batchMetadata.locator(".creation-message-time").count()).toBe(1);
        expect(await batchMetadata.locator(".creation-message-time").getAttribute("datetime")).toBe("2026-10-20T00:03:18.000Z");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await gallery.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/batch-${kind}-${count}-${ratio.replace(":", "-")}-${layout}.png` });
        expect(confirmCount).toBe(0); expect(directBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const width of [390, 1280]) test(`single task image outputs wrap after five compact cards width=${width}`, async () => {
    history = [initialTurn];
    const draft = makeDraft("multi-output-toolbar", "image", "submitted");
    draft.run.state.count = 1;
    draft.submissions = [{ id: "multi-output-toolbar", taskId: "multi-output-toolbar" }];
    drafts = [draft];
    tasks["multi-output-toolbar"] = baseTask("multi-output-toolbar", { status: "succeeded", resultState: "READY", outputs: Array.from({ length: 6 }, (_, outputIndex) => ({ outputIndex, mediaType: "image", resourceId: "media", materializedAssetId: `asset-${outputIndex}`, providerArtifactRef: "resource:media" })) });
    const page = await open(width, false, width === 390);
    try {
        const grid = page.locator('.creation-media-grid[data-count="6"]');
        await grid.getByRole("button", { name: "更多", exact: true }).nth(5).waitFor();
        const columns = width === 390 ? 2 : 5;
        expect(await grid.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(columns);
        const rects = await grid.locator(".creation-media-frame").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }; }));
        expect(rects).toHaveLength(6);
        expect(Math.abs(rects[0].top - rects[columns - 1].top)).toBeLessThan(2);
        expect(rects[columns].top).toBeGreaterThan(rects[0].bottom);
        expect(rects[columns].left).toBeCloseTo(rects[0].left, 0);
        expect(await grid.getAttribute("data-overflow")).toBeNull();
        expect(await grid.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await grid.getByRole("button", { name: "更多", exact: true }).nth(5).click();
        await page.locator(".creation-artifact-more:visible").getByRole("button", { name: "另存为", exact: true }).waitFor();
        expect(directBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

async function chooseMode(page: Page, kind: "text" | "image" | "video") {
    // 对话中的模式标签平时藏在输入框后面，鼠标进入输入区才升起。
    await page.locator(".canvas-assistant-composer").hover();
    await page.getByRole("tablist", { name: "创作模式", exact: true }).locator(`[role="tab"][data-mode="${kind}"]`).click();
}
for (const width of [390, 1440]) for (const dark of [false, true]) test(`creation quick preferences sync with basic settings width=${width} dark=${dark}`, async () => {
    const page = await open(width, dark);
    try {
        await page.evaluate(() => (window as any).creationPreferenceFixture.navigate("/create"));
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await page.getByRole("heading", { name: "灵感作品", exact: true }).waitFor();
        await editor.fill("保留这份创作草稿");
        // 思考等级与技能加载策略只在设置页维护，创作输入区不再重复提供。
        expect(await page.getByRole("combobox", { name: "思考等级", exact: true }).count()).toBe(0);
        expect(await page.getByRole("combobox", { name: "本轮创作技能", exact: true }).count()).toBe(0);
        const trigger = page.getByRole("button", { name: "创作快捷设置", exact: true });
        await trigger.hover();
        const quick = page.getByRole("dialog", { name: "创作快捷设置", exact: true });
        await quick.waitFor();
        await quick.hover();
        expect(await quick.getByRole("button").count()).toBe(0);
        expect(await quick.getByRole("combobox").count()).toBe(0);
        expect(await quick.getAttribute("aria-modal")).toBe("false");
        expect(await page.locator(".ant-modal-mask:visible, .ant-drawer-mask:visible").count()).toBe(0);
        await quick.getByRole("switch", { name: "显示灵感", exact: true }).click();
        expect(await page.locator(".creation-inspirations").count()).toBe(0);
        await quick.getByRole("switch", { name: "显示上下文用量", exact: true }).click();
        expect(await page.locator(".assistant-context-usage").count()).toBe(0);
        expect(await editor.innerText()).toBe("保留这份创作草稿");
        // 输入草稿按 400ms 防抖落盘；先等落盘再切路由，避免测到防抖窗口内的竞态。
        await page.waitForTimeout(600);
        await editor.hover();
        await quick.waitFor({ state: "hidden" });
        await trigger.hover();
        await quick.waitFor();
        expect(await quick.evaluate(element => { const rect = element.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth; })).toBe(true);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/quick-settings-${width}-${dark}.png`, animations: "disabled" });
        await page.evaluate(() => (window as any).creationPreferenceFixture.navigate("/settings?section=basic"));
        const inspiration = page.getByRole("switch", { name: "显示灵感作品", exact: true });
        await inspiration.waitFor();
        const contextUsage = page.getByRole("switch", { name: "显示上下文用量", exact: true });
        expect(await contextUsage.getAttribute("aria-checked")).toBe("false");
        await contextUsage.click();
        expect(await inspiration.getAttribute("aria-checked")).toBe("false");
        await inspiration.click();
        await page.evaluate(() => (window as any).creationPreferenceFixture.navigate("/create"));
        await page.getByRole("heading", { name: "灵感作品", exact: true }).waitFor();
        expect(await editor.innerText()).toBe("保留这份创作草稿");
        await page.reload();
        await page.evaluate(() => (window as any).creationPreferenceFixture.navigate("/create"));
        await page.getByRole("heading", { name: "灵感作品", exact: true }).waitFor();
        await trigger.hover();
        await quick.waitFor();
        await quick.getByRole("switch", { name: "显示灵感", exact: true }).click();
        await editor.hover();
        await quick.waitFor({ state: "hidden" });
        await page.reload();
        await page.evaluate(() => (window as any).creationPreferenceFixture.navigate("/create"));
        await editor.waitFor();
        expect(await page.locator(".creation-inspirations").count()).toBe(0);
        await page.evaluate(() => (window as any).creationPreferenceFixture.updateConfig("agentThinkingLevel", "high"));
        await send(page);
        expect(chatBodies[0].agentConfig.agentThinkingLevel).toBe("high");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        finish(0, { reply: "已收到" });
        expect(pageErrors.get(page)).toEqual([]);
    } catch (cause) {
        console.error("quick preferences diagnostic", pageErrors.get(page), (await page.locator("body").innerText()).slice(0, 1200));
        throw cause;
    } finally { await page.close(); }
});
for (const width of [375, 1280]) for (const dark of [false, true]) test(`creation reference overlay width=${width} dark=${dark}`, async () => {
    availableSkills = Array.from({ length: 24 }, (_, index) => skillFixture(`overlay${index}`));
    referenceAssets = [{ id: "ref-image", kind: "image", title: "人物参考", coverUrl: "", tags: [], createdAt: "2026-10-21T00:00:00Z", updatedAt: "2026-10-21T00:00:00Z", status: "confirmed", category: "character", data: { dataUrl: "", storageKey: "resource:media", width: 640, height: 360, bytes: 220, mimeType: "image/svg+xml" } }];
    const page = await open(width, dark, false, true);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("创作一段故事");
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const composer = page.locator(".canvas-assistant-composer");
        let initial = (await composer.boundingBox())!;
        let thread = (await page.locator(".creation-chat-thread").boundingBox())!;
        const verify = async (panel: ReturnType<Page["locator"]>) => {
            const box = (await panel.boundingBox())!, current = (await composer.boundingBox())!;
            expect(Math.abs(box.x - initial.x)).toBeLessThan(2);
            expect(Math.abs(box.width - initial.width)).toBeLessThan(2);
            expect(box.y).toBeGreaterThanOrEqual(8);
            expect(box.y + box.height).toBeLessThanOrEqual(initial.y - 7);
            expect(current).toEqual(initial);
            expect(await page.locator(".creation-chat-thread").boundingBox()).toEqual(thread);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        };
        await page.getByRole("button", { name: "打开技能库", exact: true }).click();
        const skills = page.getByRole("dialog", { name: /^技能库(?:\s|$)/u });
        await skills.getByRole("button", { name: "创作技能overlay0", exact: true }).waitFor();
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const filters = skills.getByRole("group", { name: "技能筛选", exact: true });
        expect(await filters.evaluate(element => getComputedStyle(element).flexWrap)).toBe("nowrap");
        expect(await skills.getByRole("group", { name: "技能范围" }).count()).toBe(0);
        expect(await skills.getByRole("group", { name: "技能分类" }).count()).toBe(0);
        const filterTops = await filters.getByRole("button").evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().top)));
        expect(new Set(filterTops).size).toBe(1);
        const results = skills.getByLabel("技能列表");
        const pagination = skills.locator(".creation-skill-library-pagination");
        const toolbarBox = (await skills.locator(".creation-skill-library-toolbar").boundingBox())!;
        const paginationBox = (await pagination.boundingBox())!;
        const stableModalBox = (await skills.boundingBox())!;
        expect(await results.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
        await results.evaluate(element => { element.scrollTop = 120; });
        expect(await results.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
        expect((await skills.locator(".creation-skill-library-toolbar").boundingBox())!.y).toBe(toolbarBox.y);
        expect(await pagination.boundingBox()).toEqual(paginationBox);
        await skills.getByRole("button", { name: "搜索技能", exact: true }).click();
        await skills.getByRole("textbox", { name: "搜索技能", exact: true }).fill("no matching skill");
        await skills.getByText("没有找到匹配技能", { exact: true }).waitFor();
        expect(await skills.boundingBox()).toEqual(stableModalBox);
        expect(await pagination.isVisible()).toBe(true);
        await skills.getByRole("textbox", { name: "搜索技能", exact: true }).fill("");
        await skills.getByRole("button", { name: "创作技能overlay0", exact: true }).waitFor();
        const modalBox = (await skills.boundingBox())!;
        expect(modalBox.x).toBeGreaterThanOrEqual(0);
        expect(modalBox.x + modalBox.width).toBeLessThanOrEqual(width);
        expect(modalBox.y).toBeGreaterThanOrEqual(0);
        expect(modalBox.y + modalBox.height).toBeLessThanOrEqual(850);
        expect(await composer.boundingBox()).toEqual(initial);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-reference-overlay", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-reference-overlay/skills-${width}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        await skills.getByRole("button", { name: "关闭技能库" }).click(); await skills.waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "给助手的消息");
        await editor.fill("@");
        const mentions = page.locator('.canvas-resource-mention-menu[data-layout="composer"]');
        await mentions.waitFor();
        const openBounds = (await composer.boundingBox())!;
        const openThread = (await page.locator(".creation-chat-thread").boundingBox())!;
        await editor.press("Escape");
        await mentions.waitFor({ state: "hidden" });
        expect(await composer.boundingBox()).toEqual(openBounds);
        expect(await page.locator(".creation-chat-thread").boundingBox()).toEqual(openThread);
        initial = openBounds; thread = openThread;
        await editor.press("ArrowLeft"); await editor.press("ArrowRight");
        await mentions.waitFor();
        await verify(mentions);
        expect(await mentions.locator(".canvas-resource-mention-item.is-skill").count()).toBe(0);
        expect(await mentions.locator(".canvas-resource-mention-item").filter({ hasText: "人物参考" }).count()).toBe(0);
        expect(await mentions.locator(".canvas-resource-mention-section h4 span").count()).toBe(0);
        await mentions.getByText("先从电脑或资产库添加素材，再用 @ 引用", { exact: true }).waitFor();
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-reference-overlay/mentions-${width}-${dark ? "dark" : "light"}.png`, animations: "disabled" });
        await editor.press("Escape");
        await mentions.waitFor({ state: "hidden" });
        await editor.fill("保留正文 @"); await mentions.waitFor();
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        initial = (await composer.boundingBox())!; thread = (await page.locator(".creation-chat-thread").boundingBox())!;
        expect(await mentions.getByRole("button", { name: "打开技能库", exact: true }).count()).toBe(0);
        expect(await mentions.locator(".canvas-resource-mention-item").count()).toBe(0);
        await mentions.getByRole("button", { name: "添加素材", exact: true }).click();
        await page.getByRole("menuitem", { name: "从资产库添加素材", exact: true }).click();
        const assetPicker = page.getByRole("dialog", { name: "资产库", exact: true });
        await assetPicker.waitFor();
        expect(await mentions.isVisible()).toBe(false);
        expect(await composer.boundingBox()).toEqual(initial);
        expect(await page.locator(".creation-chat-thread").boundingBox()).toEqual(thread);
        await assetPicker.getByRole("button", { name: "选择人物参考", exact: true }).click();
        await editor.locator(".canvas-resource-inline-mention").waitFor();
        expect(await editor.innerText()).toContain("保留正文");
        expect(await editor.locator(".canvas-resource-inline-mention").count()).toBe(1);
        expect(chatBodies).toHaveLength(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const width of [375, 1280]) for (const dark of [false, true]) test(`creation modes compact footer width=${width} dark=${dark}`, async () => {
    const page = await open(width, dark);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("一只狗");
        const tabs = page.getByRole("tablist", { name: "创作模式", exact: true });
        const selectedTab = tabs.locator('[role="tab"][aria-selected="true"]');
        expect(await selectedTab.innerText()).toContain("文本");
        const colors = new Set<string>();
        const textColors = new Set<string>();
        const checkLayout = async (kind: string) => {
            // 标签平时藏在面板后面，悬停面板让它升起后再量位置。
            await page.locator(".canvas-assistant-composer").hover();
            const footer = page.locator(".canvas-assistant-composer-footer");
            const tabsBox = (await tabs.boundingBox())!;
            const panelBox = (await page.locator(".canvas-assistant-composer").boundingBox())!;
            const modelBox = (await footer.locator(".canvas-assistant-model").boundingBox())!;
            const materialsBox = (await footer.getByLabel("添加素材", { exact: true }).boundingBox())!;
            const actionBox = (await footer.locator(".canvas-assistant-composer-actions").boundingBox())!;
            const centerY = (box: { y: number; height: number }) => box.y + box.height / 2;
            // 模式标签贴在面板左上角，底边与面板顶边相接。
            expect(Math.abs(tabsBox.y + tabsBox.height - panelBox.y)).toBeLessThan(2);
            expect(Math.abs(tabsBox.x - panelBox.x)).toBeLessThan(2);
            expect(modelBox.width).toBeGreaterThan(120);
            expect(Math.abs(centerY(materialsBox) - centerY(actionBox))).toBeLessThan(2);
            if (width < 760) expect(materialsBox.y).toBeGreaterThanOrEqual(modelBox.y + modelBox.height);
            else expect(modelBox.x).toBeGreaterThanOrEqual(materialsBox.x + materialsBox.width);
            if (kind !== "text") {
                const parametersBox = (await footer.locator(".creation-parameter-trigger").boundingBox())!;
                expect(Math.abs(centerY(parametersBox) - centerY(actionBox))).toBeLessThan(2);
                expect(parametersBox.x).toBeGreaterThanOrEqual(materialsBox.x + materialsBox.width);
                expect(parametersBox.x + parametersBox.width).toBeLessThanOrEqual(actionBox.x);
            }
        };
        const checkMode = async (kind: string) => {
            expect(await selectedTab.getAttribute("data-mode")).toBe(kind);
            // 选中文字和图标在 thumb 滑动途中才变色；读颜色前等标签条上的过渡结束。
            await tabs.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)));
            const appearance = await selectedTab.evaluate(element => {
                const style = getComputedStyle(element), context = document.createElement("canvas").getContext("2d")!;
                const luminance = (color: string) => {
                    context.fillStyle = color; context.fillRect(0, 0, 1, 1);
                    const channels = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3).map(value => { const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4; });
                    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
                };
                const iconColor = getComputedStyle(element.querySelector("svg")!).color;
                // 选中标签的文字落在滑动底色（thumb）上，对比度以 thumb 颜色为准。
                const thumb = element.parentElement!.querySelector(".creation-mode-tabs-thumb")!;
                const foreground = luminance(style.color), background = luminance(getComputedStyle(thumb).backgroundColor), icon = luminance(iconColor);
                return { color: style.color, iconColor, contrast: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05), iconContrast: (Math.max(icon, background) + .05) / (Math.min(icon, background) + .05) };
            });
            colors.add(appearance.iconColor);
            textColors.add(appearance.color);
            expect(appearance.contrast).toBeGreaterThanOrEqual(4.5);
            expect(appearance.iconContrast).toBeGreaterThanOrEqual(3);
        };
        await checkMode("text");
        await checkLayout("text");
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-modes", { recursive: true });
        await page.locator(".canvas-assistant-composer").screenshot({ path: import.meta.dir + `/../../.local/cache/creation-modes/text-composer-${width}-${dark ? "dark" : "light"}.png` });
        for (const kind of ["image", "video"] as const) {
            await chooseMode(page, kind);
            await page.mouse.move(0, 0);
            await checkMode(kind);
            await checkLayout(kind);
            expect(await editor.innerText()).toBe("一只狗");
            const model = page.getByRole("combobox", { name: kind === "image" ? "图片模型" : "视频模型" });
            await model.waitFor();
            expect(await model.evaluate(element => element.closest(".canvas-assistant-composer-footer") !== null)).toBe(true);
            expect(await page.getByRole("dialog", { name: kind === "image" ? "图片参数" : "视频参数", exact: true }).count()).toBe(0);
            const trigger = page.getByRole("button", { name: kind === "image" ? /^图片参数 / : /^视频参数 / });
            await trigger.click();
            const panel = page.getByRole("dialog", { name: kind === "image" ? "图片参数" : "视频参数", exact: true });
            await panel.waitFor();
            if (kind === "image") { await panel.getByRole("radiogroup", { name: "快捷数量" }).getByRole("radio", { name: "2", exact: true }).click(); }
            else { await panel.getByRole("radio", { name: "视频比例 9:16", exact: true }).click(); }
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            const box = await panel.boundingBox(); expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(width);
            mkdirSync(import.meta.dir + "/../../.local/cache/creation-modes", { recursive: true });
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-modes/${kind}-${width}-${dark ? "dark" : "light"}-open.png` });
            await page.keyboard.press("Escape"); await panel.waitFor({ state: "hidden" });
            await page.locator(".creation-chat-empty h2").click();
            await page.locator(".canvas-assistant-composer").screenshot({ path: import.meta.dir + `/../../.local/cache/creation-modes/${kind}-composer-${width}-${dark ? "dark" : "light"}.png` });
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-modes/${kind}-${width}-${dark ? "dark" : "light"}.png` });
        }
        expect(colors.size).toBe(3);
        expect(textColors.size).toBe(1);
        await chooseMode(page, "image"); expect(await page.getByRole("button", { name: /^图片参数 / }).innerText()).toContain("2 张");
        await page.waitForTimeout(550); await page.reload(); await page.getByRole("button", { name: /^图片参数 / }).waitFor();
        expect(await editor.innerText()).toBe("一只狗"); expect(await page.getByRole("button", { name: /^图片参数 / }).innerText()).toContain("2 张");
        expect(chatBodies).toHaveLength(0); expect(directBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});
for (const width of [375, 1280]) test(`creation parameters remain accessible in short window width=${width}`, async () => {
    const page = await open(width, true);
    try {
        await page.setViewportSize({ width, height: 520 });
        for (const kind of ["image", "video"] as const) {
            await chooseMode(page, kind);
            await page.getByRole("button", { name: kind === "image" ? /^图片参数 / : /^视频参数 / }).click();
            const panel = page.getByRole("dialog", { name: kind === "image" ? "图片参数" : "视频参数", exact: true });
            await panel.waitFor();
            // 参数平铺在一屏，没有分页 tab。
            expect(await panel.getByRole("tab").count()).toBe(0);
            const box = (await panel.boundingBox())!; expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(520);
            expect(box.height).toBeLessThan(441);
            if (kind === "image") await panel.getByRole("spinbutton", { name: "图片数量" }).fill("3");
            else if (await panel.getByRole("radiogroup", { name: "视频比例" }).count()) expect(await panel.getByRole("radiogroup", { name: "视频比例" }).getByRole("radio").count()).toBeGreaterThan(0);
            const custom = panel.locator(".image-size-custom summary");
            if (kind === "image" && await custom.count()) {
                await custom.click();
                const input = panel.getByRole("textbox", { name: "自定义比例或尺寸" });
                await input.scrollIntoViewIfNeeded();
                const inputBox = (await input.boundingBox())!; expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(520);
                expect(await panel.getByRole("spinbutton", { name: "图片数量" }).inputValue()).toBe("3");
            }
            mkdirSync(import.meta.dir + "/../../.local/cache/creation-modes", { recursive: true });
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-modes/${kind}-${width}-short.png` });
            await page.keyboard.press("Escape"); await panel.waitFor({ state: "hidden" });
            expect(await page.getByRole("button", { name: kind === "image" ? /^图片参数 / : /^视频参数 / }).evaluate(element => element === document.activeElement)).toBe(true);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});
test("creation model menu shrinks to a few models", async () => {
    const page = await open(375, true);
    try {
        await page.setViewportSize({ width: 375, height: 520 });
        await chooseMode(page, "image");
        await page.getByRole("combobox", { name: "图片模型" }).click();
        const popup = page.locator(".channel-model-select-popup:not(.ant-select-dropdown-hidden)");
        await popup.locator(".ant-cascader-menu").nth(1).waitFor();
        await page.waitForFunction(() => { const box = document.querySelector(".channel-model-select-popup:not(.ant-select-dropdown-hidden)")?.getBoundingClientRect(); return box && box.x >= 0 && box.x + box.width <= innerWidth; });
        const box = (await popup.boundingBox())!; expect(box.height).toBeLessThan(180);
        expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(375);
        expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(520);
        await page.screenshot({ path: import.meta.dir + "/../../.local/cache/creation-modes/model-few-short.png" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});
test("text reply transfers image references into direct generation", async () => {
    const prompt = "参考这张图片，画一只窗边的猫";
    history = [{ ...initialTurn, reply: `**图片提示词**\n\n> ${prompt}\n\n可以调整后再生成。`, attachments: [{ resourceId: "media", assetId: "asset-1", kind: "image", name: "参考.png", mimeType: "image/png", bytes: 1234, purpose: "analysis" }] }];
    const page = await open();
    try {
        await page.getByRole("button", { name: "用于图片", exact: true }).click();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        expect(await editor.innerText()).toContain(prompt);
        await editor.locator('.canvas-resource-inline-mention').filter({ hasText: "参考.png" }).waitFor();
        expect(directBodies).toHaveLength(0);
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        await page.getByLabel("图片生成占位").first().waitFor();
        expect(directBodies).toHaveLength(1);
        expect(directBodies[0].request.input.prompt).toBe(`${prompt} @参考.png`);
        expect(directBodies[0].draft.references).toEqual(["media"]);
        expect(directBodies[0].request.input.referenceImages[0]).toMatchObject({ storageKey: "resource:media", type: "image/png" });
        expect(chatBodies).toHaveLength(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`text reply selects a named prompt for ${kind} without sending the whole reply`, async () => {
    const prompt = "一只橘白短毛猫，蹲坐在浅色木地板上。";
    history = [{ ...initialTurn, reply: `这是一只猫的图片提示词，可以直接用：\n\n**主版本（写实摄影）**\n\n> ${prompt}\n\n**English 版**\n\n> A cat sitting on a light wood floor.\n\n反向词：水印\n\n我现在是文本模式，切到图片模式再生成。` }];
    const page = await open(kind === "image" ? 1280 : 375, kind === "video");
    try {
        await page.getByRole("button", { name: kind === "image" ? "用于图片" : "用于视频", exact: true }).click();
        const menu = page.getByRole("group", { name: "选择提示词", exact: true }); await menu.waitFor();
        await page.waitForFunction(() => { const box = document.querySelector('.creation-reply-prompts')?.getBoundingClientRect(); return box && box.x >= 0 && box.x + box.width <= innerWidth; });
        const box = (await menu.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
        expect(await menu.getByRole("button", { name: "使用完整回复", exact: true }).count()).toBe(1);
        await menu.getByRole("button", { name: "主版本（写实摄影）", exact: true }).focus();
        await page.keyboard.press("Escape"); await menu.waitFor({ state: "hidden" });
        const trigger = page.getByRole("button", { name: kind === "image" ? "用于图片" : "用于视频", exact: true });
        expect(await trigger.evaluate(element => element === document.activeElement)).toBe(true);
        await trigger.click(); await menu.waitFor();
        await page.waitForFunction(() => { const box = document.querySelector('.creation-reply-prompts')?.getBoundingClientRect(); return box && box.width >= 200 && box.x >= 0 && box.x + box.width <= innerWidth; });
        await page.waitForFunction(() => { const popup = document.querySelector('.creation-reply-prompts')?.closest('.ant-popover'); return popup && Number(getComputedStyle(popup).opacity) >= .99; });
        await page.waitForFunction(() => { const box = document.querySelector('.creation-reply-prompts')?.closest('.ant-popover')?.getBoundingClientRect(); return box && box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; });
        const time = page.locator(".creation-chat-reply-actions time");
        const timeBox = (await time.boundingBox())!; expect(timeBox.x + timeBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
        const selected = kind === "image" ? prompt : "A cat sitting on a light wood floor.";
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/prompt-transfer-${kind}.png`, animations: "disabled" });
        await menu.getByRole("button", { name: kind === "image" ? "主版本（写实摄影）" : "English 版", exact: true }).click();
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).innerText()).toBe(selected);
        expect(directBodies).toHaveLength(0); expect(chatBodies).toHaveLength(0);
        await page.getByRole("button", { name: kind === "image" ? "生成图片" : "生成视频", exact: true }).click();
        await page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位").first().waitFor();
        expect(directBodies).toHaveLength(1); expect(directBodies[0].draft.prompt).toBe(selected);
        expect(directBodies[0].request.input.prompt).toBe(selected);
        expect(confirmCount).toBe(0); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`prepared media ${kind} clears admitted input and renders one prompt after reload`, async () => {
    const page = await open();
    try {
        await chooseMode(page, kind);
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("一只狗");
        const admitted = page.waitForResponse(response => response.url().endsWith("/api/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: kind === "image" ? "生成图片" : "生成视频", exact: true }).click();
        await admitted;
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.textContent === "");
        expect(directBodies).toHaveLength(0);
        await editor.fill("下一条构思");
        const prepared = { ...initialTurn, turnId: "t2", userText: "一只狗", reply: "", clientRequestId: chatBodies[0].clientRequestId, generationPreparation: kind, generationContext: { schemaVersion: 1, status: "ready", operation: "create", rawPrompt: "一只狗", prompt: "一只狗", historyRevision: "fixture", constraints: [], references: [] } };
        history = [prepared]; finish(0, prepared);
        const placeholder = page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位").first();
        await page.locator(".creation-generation-record[data-run-id]").waitFor();
        await placeholder.waitFor();
        expect(directBodies).toHaveLength(1);
        expect(directBodies[0].originTurnId).toBe("t2");
        expect(directBodies[0].draft.prompt).toBe("一只狗");
        expect(directBodies[0].request.prompt).toBe("一只狗");
        expect(directBodies[0].request.input.prompt).toBe("一只狗");
        expect(chatBodies[0].clientRequestId).toBe(`context:${directBodies[0].clientRequestId}`);
        expect(await page.getByText("一只狗", { exact: true }).count()).toBe(1);
        expect(await editor.innerText()).toBe("下一条构思");
        await page.reload(); await placeholder.waitFor();
        expect(await page.getByText("一只狗", { exact: true }).count()).toBe(1);
        expect(await editor.innerText()).toBe("下一条构思");
        expect(directBodies).toHaveLength(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) for (const contextual of [false, true]) test(`generation receipt preserves the preparation media slot kind=${kind} contextual=${contextual}`, async () => {
    let release!: () => void;
    directHold = new Promise(resolve => release = resolve);
    let admit!: () => void;
    chatHold = new Promise(resolve => admit = resolve);
    const page = await open();
    try {
        const prompt = contextual ? "基于上一版，画一只狗" : "一只狗";
        await chooseMode(page, kind);
        await page.getByRole("textbox", { name: "给助手的消息" }).fill(prompt);
        const admitted = page.waitForResponse(response => response.url().endsWith("/api/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: kind === "image" ? "生成图片" : "生成视频", exact: true }).click();
        const pendingCard = page.locator(".creation-pending-generation");
        const label = kind === "image" ? "图片生成占位" : "视频生成占位";
        const placeholder = page.getByLabel(label);
        const submit = page.getByRole("button", { name: "正在提交", exact: true });
        await submit.waitFor();
        expect(await submit.isDisabled()).toBe(true);
        expect(await submit.locator(".ant-btn-loading-icon").count()).toBe(1);
        expect(await placeholder.count()).toBe(0);
        const message = page.locator(".creation-chat-thread > .creation-chat-turn").filter({ hasText: prompt });
        await message.waitFor();
        expect(await message.count()).toBe(1);
        const originalMessage = await message.elementHandle();
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).innerText()).toBe("");
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).getAttribute("contenteditable")).toBe("true");
        admit();
        await admitted;
        let original: ElementHandle<HTMLElement> | undefined;
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).getAttribute("contenteditable")).toBe("true");
        expect(await originalMessage!.evaluate(element => element.isConnected)).toBe(true);
        expect(await message.count()).toBe(1);
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        const prepared = { ...initialTurn, turnId: "t2", userText: prompt, clientRequestId: chatBodies[0].clientRequestId, generationPreparation: kind, generationContext: { schemaVersion: 1, status: "ready", operation: "create", rawPrompt: prompt, prompt, historyRevision: "fixture", constraints: [], references: [] } };
        history = [prepared]; finish(0, prepared);
        await submitted;
        await placeholder.waitFor();
        expect(await placeholder.count()).toBe(1);
        if (!original) {
            original = await pendingCard.locator(".creation-generation-item").elementHandle() as ElementHandle<HTMLElement>;
            await page.evaluate(label => {
                const element = document.querySelector(`[aria-label="${label}"]`)!.closest(".creation-generation-item")!;
                const observations = { detached: false, duplicate: false };
                (window as any).placeholderTransition = observations;
                const observer = new MutationObserver(() => {
                    observations.detached ||= !element.isConnected;
                    observations.duplicate ||= document.querySelectorAll(".creation-generation-record .creation-generation-item").length > 1;
                });
                observer.observe(document.body, { childList: true, subtree: true });
                (window as any).placeholderObserver = observer;
            }, label);
        }
        await pendingCard.locator(".creation-media-status-overlay").getByText(`正在提交${kind === "image" ? "图片" : "视频"}任务`, { exact: true }).waitFor();
        expect(await pendingCard.locator(".creation-progress-heading > .creation-task-elapsed").count()).toBe(1);
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).getAttribute("contenteditable")).toBe("true");
        expect(await originalMessage!.evaluate(element => element.isConnected)).toBe(true);
        expect(await message.count()).toBe(1);
        expect(await original!.evaluate(element => element.isConnected)).toBe(true);
        expect(await placeholder.count()).toBe(1);
        release();
        await page.locator(".creation-generation-record[data-run-id]").waitFor();
        await page.locator(".creation-pending-generation").waitFor({ state: "detached" });
        await page.waitForFunction(() => document.querySelector('[aria-label="给助手的消息"]')?.getAttribute("contenteditable") === "true");
        expect(await original!.evaluate(element => element.isConnected && element === document.querySelector(".creation-generation-record .creation-generation-item"))).toBe(true);
        expect(await page.evaluate(() => { (window as any).placeholderObserver.disconnect(); return (window as any).placeholderTransition; })).toEqual({ detached: false, duplicate: false });
        expect(await placeholder.count()).toBe(1);
        expect(directBodies).toHaveLength(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { admit?.(); release?.(); await page.close(); }
});

for (const [kind, count, width] of [["image", 1, 1280], ["image", 4, 1280], ["image", 4, 390], ["video", 1, 1280]] as const) test(`live generation receipt updates in place kind=${kind} count=${count} width=${width}`, async () => {
    fixtureConfig = { creationImageCount: String(count) };
    videoMedia = kind === "video";
    if (kind === "image") directTaskInitialStatus = "queued";
    let release!: () => void; directHold = new Promise(resolve => release = resolve);
    const page = await open(width, width === 1280);
    try {
        await chooseMode(page, kind);
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("窗边的猫");
        await page.locator(".creation-generate-button").click();
        const record = page.locator(".creation-generation-record");
        const settledRecord = page.locator(".creation-generation-record:not(.creation-pending-generation)");
        const pendingCard = page.locator(".creation-pending-generation");
        let pendingFrame: ElementHandle<HTMLElement> | undefined;
        await page.locator(".creation-chat-answer .creation-progress").getByText("正在理解需求", { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-answer .creation-progress").count()).toBe(1);
        expect(await page.locator(".creation-chat-answer .creation-progress-heading > .creation-task-elapsed").count()).toBe(1);
        expect(await pendingCard.count()).toBe(0);
        expect(await (kind === "image" ? settledRecord : record).count()).toBe(0);
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        const prepared = { ...initialTurn, turnId: "t2", userText: "窗边的猫", clientRequestId: chatBodies[0].clientRequestId, generationPreparation: kind, generationContext: { schemaVersion: 1, status: "ready", operation: "create", rawPrompt: "窗边的猫", prompt: "窗边的猫", historyRevision: "fixture", constraints: [], references: [] } };
        history = [prepared]; finish(0, prepared); await submitted;
        if (kind === "image") {
            const placeholder = pendingCard.getByLabel("图片生成占位").first();
            await placeholder.waitFor();
            expect(await pendingCard.getByLabel("图片生成占位").count()).toBe(count);
            pendingFrame = await placeholder.elementHandle() as ElementHandle<HTMLElement>;
            await pendingCard.locator(".creation-media-status-overlay").getByText("正在提交图片任务", { exact: true }).first().waitFor();
            expect(await pendingFrame!.evaluate(element => element.isConnected)).toBe(true);
        }
        const statusGap = await record.locator(".creation-progress-heading").evaluate(element => {
            const status = element.querySelector('[role="status"]')!.getBoundingClientRect();
            const elapsed = element.querySelector(".creation-task-elapsed")!.getBoundingClientRect();
            return { gap: elapsed.left - status.right, top: Math.abs(elapsed.top - status.top) };
        });
        if (statusGap) { expect(statusGap.gap).toBeGreaterThanOrEqual(0); expect(statusGap.gap).toBeLessThanOrEqual(16); expect(statusGap.top).toBeLessThan(5); }
        const gallery = (kind === "image" ? pendingCard : record).locator(".creation-generation-gallery");
        expect(await gallery.locator(".creation-generation-item").count()).toBe(count);
        const frames = await gallery.locator(".creation-media-pending").elementHandles();
        const pendingFrameBounds = count === 1 ? await frames[0].evaluate(element => {
            const { width, height } = element.getBoundingClientRect();
            return { width, height };
        }) : undefined;
        const generationResponse = page.waitForResponse(response => response.url().endsWith("/generate") && response.status() === 200);
        release();
        await generationResponse;
        const activeRecord = kind === "image" ? settledRecord : record;
        const activeGallery = activeRecord.locator(".creation-generation-gallery");
        await activeRecord.locator(".creation-chat-result[data-task-id]:not([data-task-id=''])").first().waitFor();
        const taskIds = drafts[0].submissions.map((item: any) => item.taskId) as string[];
        expect(taskIds).toHaveLength(count);
        if (kind === "image") {
            {
                await activeRecord.locator(".creation-task-status").getByText("排队中", { exact: true }).first().waitFor();
                const statusLayout = await activeRecord.locator(".creation-chat-result[data-task-id]").first().evaluate(element => {
                    const frame = element.querySelector(".creation-media-pending")!;
                    const frameRect = frame.getBoundingClientRect();
                    const overlayRect = element.querySelector(".creation-media-status-overlay")!.getBoundingClientRect();
                    return { overlayInsideFrame: overlayRect.top >= frameRect.top && overlayRect.bottom <= frameRect.bottom && overlayRect.left >= frameRect.left && overlayRect.right <= frameRect.right };
                });
                expect(statusLayout.overlayInsideFrame).toBe(true);
            }
            for (const id of taskIds) tasks[id] = { ...tasks[id], status: "running", stage: "generating", updatedAt: new Date(Date.now() + 1).toISOString() };
            await activeRecord.locator(".creation-task-status").getByText("正在生成图片", { exact: true }).first().waitFor();
        }
        expect(await activeRecord.locator(".creation-media-pending").count()).toBe(count);
        for (const id of taskIds) await activeRecord.locator(`[data-task-id="${id}"] .creation-media-pending`).waitFor();
        {
            expect(await activeRecord.locator(".creation-task-elapsed").count()).toBe(1);
            const runningGap = await activeRecord.locator(".creation-progress-heading").evaluate(element => {
                const statusElement = element.matches('[role="status"]') ? element : element.querySelector('[role="status"]')!;
                const status = (statusElement.querySelector(".creation-working-label") || statusElement).getBoundingClientRect();
                const elapsed = element.querySelector(".creation-task-elapsed")!.getBoundingClientRect();
                return { gap: elapsed.left - status.right, top: Math.abs(elapsed.top - status.top) };
            });
            expect(runningGap.gap).toBeGreaterThanOrEqual(0); expect(runningGap.gap).toBeLessThanOrEqual(16); expect(runningGap.top).toBeLessThan(5);
        }
        const complete = (id: string) => { const completedAt = new Date(Math.max(Date.now(), Date.parse(tasks[id].updatedAt) + 1)).toISOString(); tasks[id] = { ...tasks[id], status: "succeeded", resultState: "READY", updatedAt: completedAt, completedAt, outputs: [{ outputIndex: 0, mediaType: kind, resourceId: "media", materializedAssetId: `asset-${id}`, providerArtifactRef: "resource:media" }] }; };
        const completionRead = page.waitForResponse(response => new URL(response.url()).pathname === `/api/tasks/${taskIds[0]}` && response.request().method() === "GET");
        complete(taskIds[0]);
        await completionRead;
        const finalFrame = activeRecord.locator(`[data-task-id="${taskIds[0]}"] .creation-media-frame.is-ready`);
        await finalFrame.waitFor();
        if (pendingFrameBounds) {
            const finalBounds = await finalFrame.evaluate(element => {
                const { width, height } = element.getBoundingClientRect();
                return { width, height };
            });
            expect(Math.abs(finalBounds.width - pendingFrameBounds.width)).toBeLessThan(1);
            expect(Math.abs(finalBounds.height - pendingFrameBounds.height)).toBeLessThan(1);
        }
        if (count > 1) {
            await activeRecord.locator(".creation-progress").getByText("进行中", { exact: true }).waitFor();
            expect(await activeRecord.locator(".creation-progress-heading > .creation-task-elapsed").count()).toBe(1);
            expect(await activeRecord.locator(".creation-generation-metadata").count()).toBe(0);
            expect(await activeGallery.locator(".creation-media-pending").count()).toBe(3);
            const rects = await activeGallery.locator(".creation-generation-item").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { top: rect.top, right: rect.right, width: rect.width }; }));
            expect(Math.abs(rects[0].top - rects[1].top)).toBeLessThan(2);
            expect(rects.every(rect => rect.width <= 216 && rect.right <= width)).toBe(true);
            const failedAt = new Date(Math.max(Date.now(), Date.parse(tasks[taskIds[1]].updatedAt) + 1)).toISOString();
            tasks[taskIds[1]] = { ...tasks[taskIds[1]], status: "failed", errorCode: "invalid_params", error: "尺寸不受支持", updatedAt: failedAt, completedAt: failedAt };
            for (const id of taskIds.slice(2)) complete(id);
            await activeRecord.locator(`[data-task-id="${taskIds[1]}"] .creation-task-status[data-group="failed"]`).waitFor();
            for (const id of taskIds.slice(2)) await activeRecord.locator(`[data-task-id="${id}"] .creation-media-frame.is-ready`).waitFor();
            await activeRecord.locator(".creation-generation-metadata .creation-task-elapsed").waitFor();
            expect(await activeRecord.locator(".creation-media-frame.is-ready").count()).toBe(3);
            expect(await activeRecord.locator(".creation-task-status[data-group=running]").count()).toBe(0);
        }
        expect(await activeRecord.locator(".creation-task-elapsed").count()).toBe(1);
        expect(await activeRecord.locator(".creation-progress").count()).toBe(0);
        expect(await activeRecord.locator(".creation-generation-metadata time").count()).toBe(1);
        expect(directBodies).toHaveLength(1); expect(chatBodies).toHaveLength(1); expect(confirmCount).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { release?.(); await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`generation recovery shows one status without an internal identifier kind=${kind}`, async () => {
    const prompt = "窗边的猫";
    const page = await open(kind === "image" ? 1280 : 390, kind === "image");
    try {
        await chooseMode(page, kind);
        await page.getByRole("textbox", { name: "给助手的消息" }).fill(prompt);
        const admitted = page.waitForResponse(response => response.url().endsWith("/api/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: kind === "image" ? "生成图片" : "生成视频", exact: true }).click();
        await admitted;
        const pendingCard = page.locator(".creation-pending-generation");
        const placeholder = page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位");
        if (kind === "image") {
            // The admission response alone does not prove the assistant classified
            // this as image generation, so do not render a guessed media card yet.
            expect(await placeholder.count()).toBe(0);
        } else {
            await page.getByText("正在理解需求", { exact: true }).first().waitFor();
        }
        streams[0].enqueue(line({ type: "observer_error", reason: "interrupted" })); streams[0].close();
        await page.getByText("连接断了一下，正在确认进度", { exact: true }).waitFor();
        // Recovery stays visible on the turn until the assistant has confirmed the media intent.
        const turn = page.locator(".creation-chat-turn").filter({ hasText: "连接断了一下，正在确认进度" });
        expect(await page.getByText("连接断了一下，正在确认进度", { exact: true }).count()).toBe(1);
        expect(await page.getByText("正在理解需求", { exact: true }).count()).toBe(0);
        expect(await page.getByText("正在确认结果", { exact: true }).count()).toBe(0);
        expect(await turn.getByRole("button", { name: "复制诊断编号", exact: true }).count()).toBe(1);
        expect(await turn.innerText()).not.toContain("记录编号");
        expect(await turn.locator(".creation-task-elapsed").count()).toBe(1);
        expect(await turn.locator(".creation-progress-heading > .creation-task-elapsed").count()).toBe(1);
        if (kind === "image") {
            expect(await pendingCard.count()).toBe(0);
            expect(await placeholder.count()).toBe(0);
        } else {
            expect(await pendingCard.count()).toBe(0);
            expect(await placeholder.count()).toBe(0);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(directBodies).toHaveLength(0);
        expect(chatBodies).toHaveLength(1);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await page.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/recovery-progress-${kind}.png`, animations: "disabled" });
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        history = [{ ...initialTurn, turnId: "t2", userText: prompt, clientRequestId: chatBodies[0].clientRequestId, generationPreparation: kind, generationContext: { schemaVersion: 1, status: "ready", operation: "create", rawPrompt: prompt, prompt, historyRevision: "fixture", constraints: [], references: [] } }];
        await submitted;
        await page.locator(".creation-generation-record[data-run-id]").waitFor();
        expect(await placeholder.count()).toBe(1);
        expect(await page.getByText("连接断了一下，正在确认进度", { exact: true }).count()).toBe(0);
        expect(chatBodies).toHaveLength(1);
        expect(directBodies).toHaveLength(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("prepared media lost receipt restores one prompt without resubmitting", async () => {
    confirmReplyLost = true; const page = await open();
    const prompt = "一只狗";
    try {
        await chooseMode(page, "image");
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill(prompt);
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        await submitted;
        await page.getByLabel("图片生成占位").first().waitFor();
        await page.reload();
        await page.getByLabel("图片生成占位").first().waitFor();
        await page.getByText("正在确认任务状态", { exact: true }).waitFor({ state: "hidden" });
        expect(receiptReads).toBeGreaterThan(0);
        expect(directBodies).toHaveLength(1); expect(chatBodies).toHaveLength(0);
        expect(await page.getByText(prompt, { exact: true }).count()).toBe(1);
        expect(await editor.innerText()).toBe("");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation generation leaving during assistant preparation resumes once with one placeholder", async () => {
    const prompt = "基于上一版，画一只狗";
    let release!: () => void;
    directHold = new Promise(resolve => release = resolve);
    const page = await open();
    try {
        await chooseMode(page, "image");
        await page.getByRole("textbox", { name: "给助手的消息" }).fill(prompt);
        const admitted = page.waitForResponse(response => response.url().endsWith("/api/assistant/chat") && response.status() === 200);
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        await admitted;
        await page.getByText("正在理解你的需求", { exact: true }).waitFor();
        expect(await page.locator(".creation-pending-generation").count()).toBe(0);
        expect(await page.getByLabel("图片生成占位").count()).toBe(0);
        expect(directBodies).toHaveLength(0);

        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        const request = chatBodies[0];
        history = [{ ...initialTurn, turnId: "prepared-after-return", logicalTurnId: "prepared-after-return", userText: prompt, clientRequestId: request.clientRequestId, generationPreparation: "image", generationContext: { schemaVersion: 1, status: "ready", operation: "create", rawPrompt: prompt, prompt, historyRevision: "fixture", constraints: [], references: [] } }];
        await page.goto(server.url.toString() + "/assets", { waitUntil: "domcontentloaded" });
        await page.goto(server.url.toString() + "/", { waitUntil: "domcontentloaded" });
        await page.getByRole("heading", { name: "猫的创作", exact: true }).waitFor();
        await page.locator(".creation-pending-generation").waitFor();
        await submitted;
        expect(await page.getByLabel("图片生成占位").count()).toBe(1);
        release();
        await page.locator(".creation-pending-generation").waitFor({ state: "detached" });
        expect(await page.getByLabel("图片生成占位").count()).toBe(1);
        expect(chatBodies).toHaveLength(1);
        expect(directBodies).toHaveLength(1);
        expect(directBodies[0].draft.prompt).toBe(prompt);
        expect(directBodies[0].originTurnId).toBe("prepared-after-return");
        expect(receiptReads).toBe(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { release?.(); await page.close(); }
});

test("prepared media rejected message retains unsent input", async () => {
    rejectChat = true; const page = await open();
    const prompt = "基于上一版，画一只狗";
    try {
        await chooseMode(page, "image");
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill(prompt);
        const rejected = page.waitForResponse(response => response.url().endsWith("/assistant/chat") && response.status() === 403);
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        await page.locator(".creation-chat-thread > .creation-chat-turn").filter({ hasText: prompt }).waitFor();
        await rejected;
        await page.waitForFunction(expected => document.querySelector('[aria-label="给助手的消息"]')?.textContent === expected, prompt);
        expect(await editor.innerText()).toBe(prompt);
        expect(await page.locator(".creation-chat-thread > .creation-chat-turn").filter({ hasText: prompt }).count()).toBe(0);
        expect(directBodies).toHaveLength(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("first media message appears while a new conversation is being created and restores after rejection", async () => {
    rejectChat = true;
    let releaseCreate!: () => void;
    createHold = new Promise(resolve => releaseCreate = resolve);
    const page = await open();
    try {
        await page.getByRole("button", { name: "新对话", exact: true }).click();
        await page.getByRole("heading", { name: "新对话", exact: true }).waitFor();
        await chooseMode(page, "image");
        const prompt = "把刚上传的照片改成水彩风格";
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill(prompt);
        const rejected = page.waitForResponse(response => response.url().endsWith("/api/assistant/chat") && response.status() === 403);
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        const message = page.locator(".creation-chat-thread > .creation-chat-turn").filter({ hasText: prompt });
        await message.waitFor();
        expect(createCount).toBe(1);
        expect(await editor.innerText()).toBe("");
        expect(await message.count()).toBe(1);
        releaseCreate();
        await rejected;
        await page.waitForFunction(expected => document.querySelector('[aria-label="给助手的消息"]')?.textContent === expected, prompt);
        expect(await editor.innerText()).toBe(prompt);
        expect(await message.count()).toBe(0);
        expect(chatBodies).toHaveLength(1);
        expect(chatBodies[0].clientRequestId).toMatch(/^context:/);
        expect(directBodies).toHaveLength(0);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { releaseCreate?.(); await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`first ${kind} message in a new conversation is admitted and prepared once`, async () => {
    let releaseCreate!: () => void;
    createHold = new Promise(resolve => releaseCreate = resolve);
    const page = await open();
    try {
        await page.getByRole("button", { name: "新对话", exact: true }).click();
        await page.getByRole("heading", { name: "新对话", exact: true }).waitFor();
        await chooseMode(page, kind);
        const prompt = kind === "image" ? "新会话首条图片构思" : "新会话首条视频构思";
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill(prompt);
        const requested = page.waitForRequest(request => request.url().endsWith("/api/assistant/chat"));
        await page.getByRole("button", { name: kind === "image" ? "生成图片" : "生成视频", exact: true }).click();
        const message = page.locator(".creation-chat-thread > .creation-chat-turn").filter({ hasText: prompt });
        await message.waitFor();
        expect(await editor.innerText()).toBe("");
        releaseCreate();
        await requested;
        expect(chatBodies).toHaveLength(1);
        expect(chatBodies[0].scope).toEqual({ kind: "creation", id: "creation-new" });
        expect(chatBodies[0].message).toBe(prompt);
        expect(chatBodies[0].generationPreparation).toBe(kind);
        expect(chatBodies[0].clientRequestId).toMatch(/^context:/);
        await finishPreparation(0, kind, prompt);
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        await submitted;
        await page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位").first().waitFor();
        expect(await message.count()).toBe(1);
        expect(await page.locator(".creation-chat-user").count()).toBe(1);
        expect(await editor.innerText()).toBe("");
        expect(directBodies).toHaveLength(1);
        expect(directBodies[0].draft.prompt).toBe(prompt);
        expect(directBodies[0].draft.kind).toBe(kind);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { releaseCreate?.(); await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`prepared media ${kind} keeps task end time without repeating prompt`, async () => {
    history = [{ ...initialTurn, generationPreparation: kind }];
    const draft = makeDraft("prepared-result", kind, "submitted");
    draft.submissions = [{ id: "sub", taskId: "prepared-result-task" }];
    drafts = [draft]; tasks["prepared-result-task"] = baseTask("prepared-result-task", { type: kind === "image" ? "canvas_image" : "canvas_video", status: "succeeded", completedAt: "2026-10-21T01:02:03Z", resultJson: JSON.stringify(kind === "image" ? { images: [{ storageKey: "resource:media" }] } : { video: { storageKey: "resource:media" } }) });
    const page = await open();
    try {
        const record = page.locator(".creation-generation-record");
        await record.locator("time").waitFor();
        expect(await record.locator("time").getAttribute("datetime")).toBe("2026-10-21T01:02:03.000Z");
        expect(await record.locator("time").getAttribute("title")).toContain("生成结束时间");
        expect(await record.locator(".creation-generation-metadata time").count()).toBe(1);
        expect(await record.locator(".creation-chat-thinking").count()).toBe(0);
        expect(await record.locator(".creation-media-frame").evaluate(element => Math.round(element.getBoundingClientRect().width))).toBe(216);
        expect(await record.getByText(draft.run.state.prompt, { exact: true }).count()).toBe(0);
        mkdirSync(import.meta.dir + "/../../.local/cache/creation-interaction", { recursive: true });
        await record.screenshot({ path: import.meta.dir + `/../../.local/cache/creation-interaction/${kind}-completed.png`, animations: "disabled" });
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`direct ${kind} result keeps end time and removes duplicate reuse command`, async () => {
    const draft = makeDraft("direct-result", kind, "submitted");
    draft.run.originTurnId = ""; draft.run.state.options.size = kind === "image" ? "1824x1024" : "16:9"; draft.submissions = [{ id: "sub", taskId: "direct-result-task" }];
    drafts = [draft]; tasks["direct-result-task"] = baseTask("direct-result-task", { type: kind === "image" ? "canvas_image" : "canvas_video", status: "succeeded", completedAt: "2026-10-21T01:02:03Z", resultJson: JSON.stringify(kind === "image" ? { images: [{ storageKey: "resource:media" }] } : { video: { storageKey: "resource:media" } }) });
    const page = await open();
    try {
        const record = page.locator(".creation-generation-record");
        await record.locator("time").waitFor();
        expect(await record.locator("time").getAttribute("datetime")).toBe("2026-10-21T01:02:03.000Z");
        expect(await record.locator("time").getAttribute("title")).toContain("生成结束时间");
        expect(await record.locator(".creation-generation-metadata time").count()).toBe(1);
        expect(await record.locator(".creation-chat-thinking").count()).toBe(0);
        expect(await record.locator(".creation-media-frame").evaluate(element => Math.round(element.getBoundingClientRect().width))).toBe(216);
        expect(await record.getByRole("button", { name: "使用这些参数继续创作", exact: true }).count()).toBe(0);
        await page.reload(); await record.locator("time").waitFor();
        expect(await record.locator("time").getAttribute("datetime")).toBe("2026-10-21T01:02:03.000Z");
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

for (const kind of ["image", "video"] as const) test(`creation modes ${kind} prepares once then submits one snapshot without confirmation`, async () => {
    if (kind === "image") fixtureConfig = { creationImageOptions: { quality: "auto" } };
    const page = await open();
    try {
        await chooseMode(page, kind); await page.getByRole("textbox", { name: "给助手的消息" }).fill("一只狗");
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        await page.getByRole("button", { name: kind === "image" ? "生成图片" : "生成视频", exact: true }).click();
        await finishPreparation(0, kind, "一只狗");
        await submitted;
        await page.getByLabel(kind === "image" ? "图片生成占位" : "视频生成占位").first().waitFor();
        expect(directBodies).toHaveLength(1); expect(directBodies[0].draft.prompt).toBe("一只狗"); expect(directBodies[0].draft.kind).toBe(kind);
        const generationConfig = directBodies[0].request.input.config;
        for (const [key, value] of Object.entries(directBodies[0].draft.options || {})) expect(String(generationConfig[key])).toBe(value);
        if (kind === "image") { expect(generationConfig.quality).toBeUndefined(); expect(directBodies[0].draft.options).not.toHaveProperty("quality"); }
        expect(chatBodies).toHaveLength(1); expect(prepareCount).toBe(0); expect(confirmCount).toBe(0);
        expect(await page.getByRole("button", { name: /^确认生成/ }).count()).toBe(0);
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("下一条构思");
        await chooseMode(page, "text"); await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.getByRole("button", { name: "停止回复", exact: true }).waitFor(); expect(chatBodies).toHaveLength(2); expect(directBodies).toHaveLength(1);
        finish(1, { userText: "下一条构思", reply: "接着讨论故事。", createdAt: new Date(Date.now() + 1000).toISOString() });
        await page.getByText("接着讨论故事。", { exact: true }).waitFor();
        expect(await page.locator(".creation-chat-thread > .creation-chat-turn").evaluateAll(elements => elements.map(item => item.classList.contains("creation-generation-record")))).toEqual([true, false]);
        await page.getByRole("button", { name: "用于图片", exact: true }).click(); expect(await editor.innerText()).toBe("接着讨论故事。"); expect(directBodies).toHaveLength(1);
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});
test("creation modes unknown response resolves original receipt across reload without resubmission", async () => {
    confirmReplyLost = true; const page = await open();
    try {
        await chooseMode(page, "image"); await page.getByRole("textbox", { name: "给助手的消息" }).fill("一只狗");
        const submitted = page.waitForRequest(request => request.url().endsWith("/generate"));
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        await finishPreparation(0, "image", "一只狗");
        await submitted;
        await page.reload(); await page.getByLabel("图片生成占位").first().waitFor();
        await page.getByText("正在确认任务状态", { exact: true }).waitFor({ state: "hidden" });
        expect(directBodies).toHaveLength(1); expect(receiptReads).toBe(1); expect(chatBodies).toHaveLength(1); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});
test("creation modes pending admission preserves edits and freezes parameters", async () => {
    let release!: () => void; directHold = new Promise(resolve => release = resolve); const page = await open();
    try {
        await chooseMode(page, "image"); const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("第一张图");
        await page.getByRole("button", { name: "生成图片", exact: true }).click(); await finishPreparation(0, "image", "第一张图"); await page.waitForFunction(() => document.querySelector('[aria-label="正在提交"]'));
        await editor.fill("第二张图"); await chooseMode(page, "video"); release();
        await page.getByLabel("图片生成占位").first().waitFor(); expect(await editor.innerText()).toBe("第二张图"); expect(directBodies[0].draft.kind).toBe("image"); expect(directBodies[0].draft.prompt).toBe("第一张图"); expect(pageErrors.get(page)).toEqual([]);
    } finally { release(); await page.close(); }
});

test("creation mode tabs switch with arrow keys and keep the draft", async () => {
    const page = await open(375, true, true);
    try {
        const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("未发送的想法");
        const tabs = page.getByRole("tablist", { name: "创作模式", exact: true });
        const text = tabs.getByRole("tab", { name: "文本", exact: true });
        expect(await tabs.getByRole("tab").count()).toBe(3);
        expect(await text.getAttribute("aria-selected")).toBe("true");
        await text.focus(); await page.keyboard.press("ArrowRight");
        const image = tabs.getByRole("tab", { name: "图片", exact: true });
        expect(await image.getAttribute("aria-selected")).toBe("true");
        expect(await image.evaluate(element => document.activeElement === element)).toBe(true);
        await page.keyboard.press("ArrowLeft");
        expect(await text.getAttribute("aria-selected")).toBe("true");
        expect(await editor.innerText()).toBe("未发送的想法");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await chooseMode(page, "image");
        expect(await page.locator(".creation-composer-meteor, .creation-composer-spark").count()).toBe(0);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await chooseMode(page, "video");
        expect(await page.locator(".creation-composer-meteor, .creation-composer-spark").count()).toBe(0);
        expect(directBodies).toHaveLength(0); expect(chatBodies).toHaveLength(0);
    } finally { await page.close(); }
});

test("creation footer controls follow mode model materials and skills order", async () => {
    const page = await open();
    try {
        const footer = page.locator(".canvas-assistant-composer-footer");
        // 底栏顺序：参考 → 技能 → 模型 →（参数）→ 发送；模式已移到面板左上角的标签。
        const labels = ["添加素材", "打开技能库", "助手模型"];
        const order = await footer.locator("[aria-label]").evaluateAll((elements, wanted) => elements.map(element => element.getAttribute("aria-label")).filter(label => wanted.includes(label!)), labels);
        expect(order).toEqual(labels);
        expect(await footer.getByLabel("创作模式", { exact: true }).count()).toBe(0);
        const boxes = await Promise.all(labels.map(label => footer.getByLabel(label, { exact: true }).boundingBox()));
        expect(boxes.every(Boolean)).toBe(true);
        for (let index = 1; index < boxes.length; index++) expect(boxes[index]!.x).toBeGreaterThan(boxes[index - 1]!.x);
        const actions = (await footer.locator(".canvas-assistant-composer-actions").boundingBox())!;
        expect(actions.x).toBeGreaterThan(boxes[boxes.length - 1]!.x);
        for (const mode of ["image", "video"] as const) {
            await chooseMode(page, mode);
            const modelLabel = mode === "image" ? "图片模型" : "视频模型";
            const materialBox = await footer.getByLabel("添加素材", { exact: true }).boundingBox();
            const modelBox = await footer.getByLabel(modelLabel, { exact: true }).boundingBox();
            const parameterBox = await footer.getByRole("button", { name: mode === "image" ? /^图片参数 / : /^视频参数 / }).boundingBox();
            expect(modelBox!.x).toBeGreaterThan(materialBox!.x);
            expect(parameterBox!.x).toBeGreaterThan(modelBox!.x);
        }
        expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
    const mobile = await open(375);
    try {
        const footer = mobile.locator(".canvas-assistant-composer-footer");
        const labels = ["添加素材", "打开技能库", "助手模型"];
        const order = await footer.locator("[aria-label]").evaluateAll((elements, wanted) => elements.map(element => element.getAttribute("aria-label")).filter(label => wanted.includes(label!)), labels);
        expect(order).toEqual(labels);
        expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        for (const label of labels) {
            const box = await footer.getByLabel(label, { exact: true }).boundingBox();
            expect(box!.x).toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width).toBeLessThanOrEqual(375);
        }
        expect(pageErrors.get(mobile)).toEqual([]);
    } finally { await mobile.close(); }
});

test("creation modes rejected generation keeps input and a new explicit submission uses a fresh identity", async () => {
    confirmationRejected = true; const page = await open();
    try {
        await chooseMode(page, "image"); const editor = page.getByRole("textbox", { name: "给助手的消息" }); await editor.fill("一只狗");
        await page.getByRole("button", { name: "生成图片", exact: true }).click();
        await finishPreparation(0, "image", "一只狗");
        await page.getByText("当前参数未被接纳，请重新核对", { exact: true }).waitFor();
        expect(await editor.innerText()).toBe("一只狗"); expect(await page.getByRole("button", { name: "查询原请求", exact: true }).count()).toBe(0);
        confirmationRejected = false; const resubmitted = page.waitForRequest(request => request.url().endsWith("/generate")); await page.getByRole("button", { name: "生成图片", exact: true }).click();
        await finishPreparation(1, "image", "一只狗");
        // 占位在提交阶段就会出现，早于 /generate；等到请求发出再核对请求体。
        await resubmitted; await page.getByLabel("图片生成占位").waitFor();
        expect(directBodies).toHaveLength(2); expect(directBodies[0].clientRequestId).not.toBe(directBodies[1].clientRequestId);
        expect(Object.keys(tasks)).toHaveLength(1); expect(chatBodies).toHaveLength(2); expect(pageErrors.get(page)).toEqual([]);
    } finally { await page.close(); }
});

test("creation modes late receipt never populates a newly selected conversation", async () => {
    confirmReplyLost = true; receiptFailure = true; const page = await open(); let release!: () => void;
    try {
        await chooseMode(page, "video"); await page.getByRole("textbox", { name: "给助手的消息" }).fill("狗在草地上奔跑");
        await page.getByRole("button", { name: "生成视频", exact: true }).click();
        await finishPreparation(0, "video", "狗在草地上奔跑");
        await page.getByText("正在确认任务状态", { exact: true }).waitFor();
        receiptHold = new Promise(resolve => release = resolve);
        const request = page.waitForRequest(request => request.url().endsWith("/resolve"));
        await request; receiptFailure = false;
        await page.getByRole("button", { name: "新对话", exact: true }).click();
        await page.getByRole("heading", { name: "把你的想法，变成作品", exact: true }).waitFor();
        const response = page.waitForResponse(response => response.url().endsWith("/resolve")); release(); await response;
        expect(await page.locator(".creation-generation-record").count()).toBe(0);
        expect(await page.getByRole("textbox", { name: "给助手的消息" }).innerText()).toBe("");
        expect(await page.getByRole("tablist", { name: "创作模式", exact: true }).getByRole("tab", { selected: true }).innerText()).toContain("文本");
        expect(directBodies).toHaveLength(1); expect(pageErrors.get(page)).toEqual([]);
    } finally { release?.(); await page.close(); }
});
