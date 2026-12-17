import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { access, cp, link, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const videoFixture = "test/fixtures/desktop-video-smoke.mp4";
const target = join(repo, "desktop/src-tauri/target");
const root = join(target, `vetra-p3-smoke-${randomUUID()} with spaces`);
const profile = join(root, "webview");
const workspace = join(root, "workspace");
const runtimeDirectory = join(root, ".vetra/runtime");
const sidecar = join(root, "vetra-sidecar.exe");
const args = process.argv.slice(2);
const reveal = args.includes("--verify-reveal");
const confirmBatch = args.includes("--verify-batch");
const verifyMinimize = args.includes("--verify-minimize");
const verifyFullscreen = args.includes("--verify-fullscreen");
const verifyMediaEdit = args.includes("--verify-media-edit");
const verifyWindow = args.includes("--verify-native-window");
const verifyDisplays = args.includes("--verify-displays");
const verifyMicrophone = args.includes("--verify-microphone");
const verifyInput = args.includes("--verify-input");
const verifyNativeInput = args.includes("--verify-native-input-manual");
const profileLargeVideo = args.includes("--profile-large-video");
const verifyCanvasSave = args.includes("--verify-canvas-save");
const verifyCanvasTrim = args.includes("--verify-canvas-trim");
const verifyCanvasWindow = args.includes("--verify-canvas-window");
const verifyPackagedRuntime = args.includes("--verify-packaged-runtime");
const verifyImports = args.includes("--verify-imports");
const standaloneFlags = [verifyCanvasSave, verifyCanvasTrim, verifyCanvasWindow, verifyNativeInput, verifyPackagedRuntime, verifyImports];
const hostPaths = args.filter((arg) => !arg.startsWith("--"));
assert.ok(hostPaths.length <= 1 && args.every((arg) => !arg.startsWith("--") || ["--verify-reveal", "--verify-batch", "--verify-minimize", "--verify-fullscreen", "--verify-media-edit", "--verify-native-window", "--verify-displays", "--verify-microphone", "--verify-input", "--verify-native-input-manual", "--profile-large-video", "--verify-canvas-save", "--verify-canvas-trim", "--verify-canvas-window", "--verify-packaged-runtime", "--verify-imports"].includes(arg)));
if (standaloneFlags.some(Boolean)) assert.equal(args.length - hostPaths.length, 1, "run the selected scenario separately");
if (profileLargeVideo) {
    assert.equal(args.length - hostPaths.length, 1, "run the memory profile as a separate scenario");
    assert.ok(process.env.VETRA_P4_LARGE_VIDEO, "set VETRA_P4_LARGE_VIDEO to a local MP4 fixture");
}
const host = resolve(hostPaths[0] || join(target, verifyMediaEdit || verifyCanvasTrim ? "workspace-media-host" : "workspace-host", "debug/vetra-desktop.exe"));
const exec = promisify(execFile);

await mkdir(profile, { recursive: true });
await mkdir(workspace);
await mkdir(join(root, "storage-targets"));
await writeFile(join(root, ".vetra-p2-fixture"), "P3 workspace smoke\n", { flag: "wx" });
if (verifyPackagedRuntime) {
    const payload = process.env.VETRA_TEST_DESKTOP_PAYLOAD;
    assert.ok(payload && isAbsolute(payload), "set VETRA_TEST_DESKTOP_PAYLOAD to an absolute Windows release payload directory");
    for (const directory of ["agent-host", "cli", "plugin-packages", "media-runtime"]) {
        await cp(join(payload, directory), join(root, directory), { recursive: true });
    }
    await writeFile(join(workspace, "local-model-config.json"), JSON.stringify({
        schemaVersion: 1, revision: 1,
        config: { textModel: "fixture::fixture-model", channels: [{
            id: "fixture", enabled: true, apiKey: "fixture-key", baseUrl: "https://example.invalid/v1",
            modelProfiles: [{ model: "fixture-model", capability: "text", protocol: "chat-completion" }],
        }] },
    }));
}
execFileSync("go", ["build", "-o", sidecar, "./cmd/desktop-sidecar"], { cwd: join(repo, "backend"), stdio: "inherit" });

function reservePort() {
    return new Promise((accept, reject) => {
        const listener = createServer();
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", () => {
            const { port } = listener.address();
            listener.close((error) => error ? reject(error) : accept(port));
        });
    });
}

async function withWorkspace(check, fresh = false) {
    const port = await reservePort();
    const endpoint = `http://127.0.0.1:${port}`;
    const child = spawn(host, ["--fixture-root", root, ...(fresh ? ["--fresh-webview"] : [])], {
        env: { ...process.env, ...(verifyPackagedRuntime ? { VETRA_AGENT_MAX_REQUESTS: "0" } : {}),
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
            VETRA_FIXTURE_PICK_FROM_ROOT: confirmBatch ? "1" : "0" },
        stdio: ["ignore", "ignore", "pipe"],
    });
    const exited = new Promise((resolve, reject) => {
        child.once("exit", resolve);
        child.once("error", reject);
    });
    let stages = "";
    child.stderr.on("data", (chunk) => { stages = `${stages}${chunk}`.slice(-3000); });
    let browser;
    let page;
    const errors = [];
    try {
        const deadline = Date.now() + 50_000;
        while (Date.now() < deadline) {
            if (child.exitCode !== null) throw new Error(`Host exited with code ${child.exitCode}`);
            try {
                const ready = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(1000) });
                const targets = await ready.json();
                if (Array.isArray(targets) && targets.some(({ url }) => /^http:\/\/tauri\.localhost(?:\/|$)/u.test(url))) break;
            } catch { /* The isolated WebView is still starting. */ }
            await pause(250);
        }
        browser = await chromium.connectOverCDP(endpoint, { timeout: 5000, isLocal: true });
        const pageDeadline = Date.now() + 12_000;
        do {
            page = browser.contexts().flatMap((context) => context.pages()).find((item) => new URL(item.url()).origin === "http://tauri.localhost");
            if (!page) await pause(150);
        } while (!page && child.exitCode === null && Date.now() < pageDeadline);
        assert.ok(page, "missing isolated Tauri WebView");
        page.on("pageerror", (error) => { if (errors.length < 8) errors.push(error.message.slice(0, 350)); });
        page.on("requestfailed", (request) => {
            if (errors.length < 8) errors.push(`${new URL(request.url()).pathname}: ${request.failure()?.errorText}`);
        });
        const sendNativeClose = () => {
            const closed = execFileSync("pwsh", ["-NoProfile", "-Command", `[Diagnostics.Process]::GetProcessById(${child.pid}).CloseMainWindow()`], { encoding: "utf8" });
            assert.match(closed, /True/u);
        };
        const killGo = async () => {
            const dir = runtimeDirectory;
            const descriptors = (await readdir(dir)).filter((file) => file.endsWith(".json"));
            assert.equal(descriptors.length, 1);
            const { pid } = JSON.parse(await readFile(join(dir, descriptors[0]), "utf8"));
            assert.ok(Number.isSafeInteger(pid) && pid > 0);
            // Restrict termination to the executable and parent created by this fixture.
            execFileSync("pwsh", ["-NoProfile", "-Command", [
                `$p = [Diagnostics.Process]::GetProcessById(${pid})`,
                `$facts = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'`,
                `if ($p.Path -ne '${sidecar.replaceAll("'", "''")}' -or $facts.ParentProcessId -ne ${child.pid}) { throw 'Unexpected fixture child' }`,
                "$p.Kill()",
                "if (!$p.WaitForExit(3000)) { throw 'Fixture child did not exit' }",
            ].join("\n")]);
        };
        const closeSent = await check(page, sendNativeClose, killGo, child.pid);
        if (!closeSent) sendNativeClose();
        const signal = AbortSignal.timeout(35_000);
        const exitCode = await Promise.race([exited, pause(35_000, null, { signal, ref: false }).catch(() => null)]);
        assert.equal(exitCode, 0, "host did not close gracefully");
        const runtime = await readdir(runtimeDirectory);
        assert.equal(runtime.filter((file) => file.endsWith(".json")).length, 0, "Go did not remove the runtime descriptor");
    } catch (error) {
        const status = await page?.locator("h1, [role=alert]").allTextContents().catch(() => []);
        console.error({ stages, route: page?.url(), status, errors });
        throw error;
    } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exited;
        await browser?.close().catch(() => undefined);
    }
}

const title = `P3 Canvas ${randomUUID().slice(0, 8)}`;
let projectId;

function waveFixture() {
    const sampleRate = 16_000;
    const samples = sampleRate * 12;
    const bytes = Buffer.alloc(44 + samples * 2);
    bytes.write("RIFF", 0);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write("WAVEfmt ", 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(sampleRate, 24);
    bytes.writeUInt32LE(sampleRate * 2, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write("data", 36);
    bytes.writeUInt32LE(samples * 2, 40);
    return bytes;
}

async function exerciseMedia(page) {
    let resourceId, videoPath;
    const video = await readFile(join(repo, "web", videoFixture));
    for (const { kind, bytes, mime, file } of [
        { kind: "video", bytes: video, mime: "video/mp4", file: "fixture.mp4" },
        { kind: "audio", bytes: waveFixture(), mime: "audio/wav", file: "fixture.wav" },
    ]) {
        const range = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith("/playback-stream")
            && res.request().resourceType() === "media" && res.status() === 206, { timeout: 30_000 });
        const [result, nativeResponse] = await Promise.all([page.evaluate(async ({ kind, payload, mime, file }) => {
            const rt = await window.__TAURI__.core.invoke("runtime_bootstrap");
            const headers = { "X-Desktop-Token": rt.launchToken };
            const form = new FormData();
            form.append("kind", kind);
            form.append("file", new Blob([Uint8Array.from(atob(payload), (ch) => ch.charCodeAt(0))], { type: mime }), file);
            const uploaded = await fetch(`${rt.baseURL}/resources`, { method: "POST", headers, body: form });
            const body = await uploaded.json();
            if (!uploaded.ok || !body.data?.resource?.id) throw new Error(`media fixture upload failed: ${uploaded.status}`);
            const url = `${rt.baseURL}/resources/${encodeURIComponent(body.data.resource.id)}/playback-stream`;
            const rendererDenied = await fetch(url).then((response) => !response.ok, () => true);
            const head = await fetch(url, { method: "HEAD", headers });
            const read = await fetch(url, { headers: { ...headers, Range: "bytes=8-15", "If-Range": head.headers.get("ETag") } });
            const section = Array.from(new Uint8Array(await read.arrayBuffer()));
            const media = document.createElement(kind);
            media.preload = "metadata";
            media.muted = true;
            const wait = (event) => new Promise((resolve, reject) => {
                media.addEventListener(event, resolve, { once: true, signal: AbortSignal.timeout(12_000) });
                media.addEventListener("error", () => reject(new Error(`${kind} failed: ${media.error?.code} ${media.error?.message}`)), { once: true });
                setTimeout(() => reject(new Error(`${kind} timed out: ${event}`)), 12_000);
            });
            const loaded = wait("loadedmetadata");
            if (kind === "video") {
                media.crossOrigin = "anonymous";
                media.style.cssText = "position:fixed;top:0;left:0;width:96px;height:96px;z-index:9999999";
            }
            media.src = url;
            document.body.appendChild(media);
            try {
                await loaded;
                const seeked = wait("seeked");
                const target = media.duration * 0.25;
                media.currentTime = target;
                await seeked;
                const didSeek = Math.abs(media.currentTime - target) < 0.1;
                await media.play();
                let pixels = true;
                if (kind === "video") {
                    const canvas = document.createElement("canvas");
                    const ctx = canvas.getContext("2d");
                    pixels = false;
                    for (let i = 0; i < 15 && !pixels; i++) {
                        ctx.drawImage(media, 0, 0, 16, 16);
                        pixels = ctx.getImageData(0, 0, 16, 16).data.some((byte, i) => i % 4 === 3 && byte > 0);
                        if (!pixels) await new Promise((resolve) => setTimeout(resolve, 30));
                    }
                }
                return { url, resourceId: body.data.resource.id, objectKey: body.data.resource.objectKey, rendererDenied, first: media.readyState >= 2, didSeek, duration: media.duration,
                    head: head.status, length: Number(head.headers.get("Content-Length")), status: read.status, section, pixels };
            } finally {
                media.pause();
                media.removeAttribute("src");
                media.load();
                media.remove();
            }
        }, { kind, payload: bytes.toString("base64"), mime, file }), range]);
        assert.deepEqual(result.section, [...bytes.subarray(8, 16)]);
        assert.equal(result.rendererDenied, true);
        assert.equal((await fetch(result.url)).status, 403);
        assert.equal(result.head, 200);
        assert.equal(result.length, bytes.length);
        assert.equal(result.status, 206);
        assert.ok(result.first && result.didSeek && result.duration > 0);
        assert.ok(result.pixels, "video did not produce readable canvas pixels");
        assert.match(nativeResponse.headers()["content-range"], /^bytes \d+-\d+\/\d+$/u);
        if (kind === "video") {
            resourceId = result.resourceId;
            assert.equal(typeof result.objectKey, "string");
            const resources = join(workspace, "resources");
            const candidate = resolve(resources, result.objectKey);
            const inside = relative(resources, candidate);
            assert.ok(inside && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
            assert.deepEqual(await readFile(candidate), bytes);
            videoPath = candidate;
        }
    }
    console.log("P4 Windows WebView2: video/audio playback, decoded canvas pixels, seek, HEAD/Range and unauthenticated denial verified");
    return { resourceId, video, videoPath };
}

async function exerciseMediaEdit(page, resourceId) {
    const [result, plan] = await Promise.all([
        page.evaluate(async (id) => {
            const { baseURL } = await window.__TAURI__.core.invoke("runtime_bootstrap");
            await import(`${location.origin}/static/media-acceptance.js`);
            if (!window.vetraVerifyMediaEdit) throw new Error("missing media acceptance entry; build with -MediaAcceptance");
            return window.vetraVerifyMediaEdit(`${baseURL}/resources/${encodeURIComponent(id)}/file?proxy=1`);
        }, resourceId),
        page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/timeline/render-plan", { timeout: 180_000 }),
    ]);
    assert.equal(plan.status(), 200);
    assert.equal((await plan.json()).code, 0);
    const { input, frames, segment, cropped, merged, exported } = result;
    assert.deepEqual(frames.map(({ timeMs }) => timeMs), [500, 1000]);
    for (const frame of frames) {
        assert.equal(frame.type, "image/png");
        assert.equal(frame.width, input.width);
        assert.equal(frame.height, input.height);
        assert.ok(frame.bytes > 0);
    }
    const check = (label, output, width, height, durationMs) => {
        assert.equal(output.width, width, `${label} width`);
        assert.equal(output.height, height, `${label} height`);
        assert.ok(Math.abs(output.durationMs - durationMs) <= 150, `${label} duration: ${output.durationMs}, expected ${durationMs}`);
        assert.ok(output.bytes > 0, `${label} bytes`);
    };
    check("trim", segment, input.width, input.height, 1000);
    check("crop", cropped, Math.floor(input.width / 4) * 2, Math.floor(input.height / 4) * 2, input.durationMs);
    check("merge", merged, input.width, input.height, input.durationMs * 2);
    check("timeline", exported, 320, 180, 1000);
    console.log(`P4 Windows WebView2 media editing: ${JSON.stringify(result)}`);
}

async function exerciseRendererInput(page) {
    const result = await page.evaluate(async () => {
        const source = URL.createObjectURL(new Blob(["self.onmessage = ({ data }) => self.postMessage(data * 2);"], { type: "text/javascript" }));
        const worker = new Worker(source, { type: "module" });
        try {
            return await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("Workspace module worker did not respond")), 5000);
                worker.onmessage = ({ data }) => { clearTimeout(timer); resolve(data); };
                worker.postMessage(21);
            });
        } finally {
            worker.terminate();
            URL.revokeObjectURL(source);
        }
    });
    assert.equal(result, 42);
    const uploaded = page.waitForResponse((event) => event.ok() && event.request().method() === "POST"
        && new URL(event.url()).pathname === "/api/resources", { timeout: 15_000 });
    const viewport = page.locator("[data-canvas-viewport]:visible").first();
    await viewport.evaluate(async (element) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 8;
        const ctx = canvas.getContext("2d");
        ctx.fillRect(0, 0, 8, 8);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve));
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([blob], "p4-dropped.png", { type: "image/png" }));
        const bounds = element.getBoundingClientRect();
        for (const type of ["dragenter", "dragover", "drop"]) {
            element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: bounds.left + bounds.width * 0.55, clientY: bounds.top + bounds.height * 0.6 }));
        }
    });
    const body = await (await uploaded).json();
    assert.equal(body.code, 0);
    assert.ok(body.data.resource.id);
    await viewport.locator("[data-node-id]").first().waitFor({ timeout: 10_000 });
    await viewport.click({ position: { x: 180, y: 180 } });
    console.log("P4 WebView2 canvas DOM file drop and module worker verified");
}

async function exerciseNativeWindow(page, pid) {
    const run = async (action, x = 0, y = 0) => {
        const { stdout } = await exec("pwsh", ["-NoProfile", "-File", join(repo, "desktop", "exercise-workspace-window.ps1"),
            "-FixturePid", String(pid), "-FixtureHost", host, "-Action", action, "-X", String(x), "-Y", String(y)], { timeout: 15_000, windowsHide: true });
        return JSON.parse(stdout);
    };
    const geometry = async (dpi) => {
        await page.waitForFunction((expected) => Math.abs(devicePixelRatio - expected) < 0.01, dpi / 96, { timeout: 8000 });
        return page.locator(".desktop-title-bar-title").evaluate((label) => {
            const { x, y, width, height } = label.getBoundingClientRect();
            const bar = label.closest(".desktop-title-bar").getBoundingClientRect();
            if (bar.height !== 32 || x + width > innerWidth || y + height > innerHeight) throw new Error("caption layout changed across displays");
            return { x: Math.round((x + width / 2) * devicePixelRatio), y: Math.round((y + height / 2) * devicePixelRatio) };
        });
    };
    const first = await run("Inspect");
    const drag = async (window) => {
        const point = await geometry(window.dpi);
        const dragged = await run("Drag", point.x, point.y);
        assert.equal(dragged.monitor, window.monitor);
        assert.equal(dragged.width, window.width);
        assert.equal(dragged.height, window.height);
        console.log(`P4 Windows native caption moved by ${dragged.x - window.x}, ${dragged.y - window.y} physical pixels at ${window.dpi} DPI`);
    };
    try {
        await geometry(first.dpi);
        if (verifyWindow) await drag(first);
        if (verifyDisplays) {
            const second = await run("OtherMonitor");
            assert.notEqual(second.monitor, first.monitor);
            await geometry(second.dpi);
            assert.notEqual(second.dpi, first.dpi, "second display was tested, but the displays use equal scaling");
            console.log(`P4 Windows native second display: ${first.dpi} -> ${second.dpi} DPI, WebView scale and caption layout verified`);
            if (verifyWindow) await drag(second);
        }
    } finally {
        const restored = await run("Restore", first.x, first.y);
        assert.equal(restored.monitor, first.monitor);
        await geometry(first.dpi);
    }
}

async function exercisePasteHandling(page) {
    const session = await page.context().newCDPSession(page);
    const { targetInfo } = await session.send("Target.getTargetInfo");
    const scope = targetInfo.browserContextId ? { browserContextId: targetInfo.browserContextId } : {};
    const origin = new URL(page.url()).origin;
    assert.equal(origin, "http://tauri.localhost");
    const text = "\u526a\u8d34\u677f\u6d4b\u8bd5";
    const viewport = page.locator("[data-canvas-viewport]:visible").first();
    try {
        // Do not read, write, or clear the user's OS clipboard.
        await session.send("Browser.setPermission", { ...scope, origin, permission: { name: "clipboard-read" }, setting: "denied" });
        assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: "clipboard-read" })).state), "denied");
        const before = await viewport.locator("[data-node-id]").count();
        await viewport.evaluate((element, value) => {
            const transfer = new DataTransfer();
            transfer.setData("text/plain", value);
            element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
        }, text);
        await viewport.locator("[data-node-id]").filter({ hasText: text }).first().waitFor({ timeout: 8000 });
        assert.equal(await viewport.locator("[data-node-id]").count(), before + 1);
        await page.keyboard.press("Escape");
        await viewport.click({ position: { x: 180, y: 180 } });
        const uploaded = page.waitForResponse((response) => response.ok() && response.request().method() === "POST"
            && new URL(response.url()).pathname === "/api/resources", { timeout: 15_000 });
        await viewport.evaluate(async (element) => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 8;
            canvas.getContext("2d").fillRect(1, 1, 4, 4);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve));
            const transfer = new DataTransfer();
            transfer.items.add(new File([blob], "p4-paste-fixture.png", { type: "image/png" }));
            element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
        });
        const result = await (await uploaded).json();
        assert.equal(result.code, 0);
        assert.ok(result.data.resource.id);
        await viewport.locator("[data-node-id]").nth(before + 1).waitFor({ timeout: 8000 });
        await viewport.click({ position: { x: 180, y: 180 } });
    } finally {
        try { await session.send("Browser.resetPermissions", scope); }
        finally { await session.detach(); }
    }
    console.log("P4 Windows WebView2: canvas text and PNG paste handlers passed with OS clipboard reads denied");
}

async function exerciseComposedTitle(page, renameButton, input) {
    const value = "\u4e2d\u6587\u753b\u5e03\u8f93\u5165";
    const session = await page.context().newCDPSession(page);
    let events;
    try {
        await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
        await renameButton.click({ timeout: 15_000 });
        await input.fill("");
        events = await input.evaluateHandle((element) => {
            const seen = [];
            for (const name of ["compositionstart", "compositionupdate", "compositionend", "input", "blur"]) {
                element.addEventListener(name, (event) => seen.push({ name, data: event.data, composing: event.isComposing, trusted: event.isTrusted }));
            }
            return seen;
        });
        await session.send("Input.imeSetComposition", { text: "zhongwen", selectionStart: 8, selectionEnd: 8 });
        assert.ok(await input.count(), `title editor lost during composition: ${JSON.stringify(await events.jsonValue())}`);
        assert.equal(await input.inputValue({ timeout: 3000 }), "zhongwen");
        await session.send("Input.insertText", { text: value });
        assert.equal(await input.inputValue({ timeout: 3000 }), value);
        const observed = await events.jsonValue();
        assert.ok(observed.some((event) => event.name === "compositionstart" && event.trusted));
        assert.ok(observed.some((event) => event.name === "compositionupdate" && event.data === "zhongwen" && event.trusted));
        const inserted = observed.findIndex((event) => event.name === "input" && event.data === value && event.trusted);
        const ended = observed.findIndex((event) => event.name === "compositionend" && event.data === value);
        assert.ok(inserted >= 0 && ended > inserted, JSON.stringify(observed));
        await input.press("Enter");
        await page.getByRole("button", { name: value, exact: true }).waitFor({ timeout: 8000 });
        await page.keyboard.press("Control+s");
        await page.waitForFunction(async ({ id, value }) => {
            const rt = await window.__TAURI__.core.invoke("runtime_bootstrap");
            const response = await fetch(`${rt.baseURL}/canvas-projects/${encodeURIComponent(id)}`, {
                headers: { "X-Desktop-Token": rt.launchToken },
            });
            return response.ok && (await response.json()).data?.project?.title === value;
        }, { id: projectId, value }, { polling: 300, timeout: 12_000 });
    } finally {
        try {
            await events?.dispose();
            await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
        } finally { await session.detach(); }
    }
    console.log("P4 Windows WebView2: emulated composition, trusted Unicode input and persisted title verified");
}

async function exerciseMicrophone(page) {
    const origin = new URL(page.url()).origin;
    assert.equal(origin, "http://tauri.localhost");
    const session = await page.context().newCDPSession(page);
    const { targetInfo } = await session.send("Target.getTargetInfo");
    // Only the isolated WebView profile is overridden; no system consent or app policy is changed.
    const scope = targetInfo.browserContextId ? { browserContextId: targetInfo.browserContextId } : {};
    const setPermission = (setting) => session.send("Browser.setPermission", { ...scope, origin, permission: { name: "microphone" }, setting });
    const permissionState = () => page.evaluate(async () => (await navigator.permissions.query({ name: "microphone" })).state);
    const initial = await permissionState();
    try {
        assert.equal(await page.evaluate(() => window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function"), true);
        await setPermission("denied");
        assert.equal(await permissionState(), "denied");
        const denial = await page.evaluate(async () => {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                for (const track of stream.getTracks()) track.stop();
                return "unexpected_success";
            } catch (error) { return error.name; }
        });
        assert.equal(denial, "NotAllowedError");
        await setPermission("granted");
        assert.equal(await permissionState(), "granted");
        const recorded = await page.evaluate(async () => {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const tracks = stream.getAudioTracks();
            const live = tracks.some((track) => track.readyState === "live");
            let bytes = 0;
            try {
                const recorder = new MediaRecorder(stream);
                await new Promise((resolve, reject) => {
                    let stop;
                    const timeout = setTimeout(() => {
                        clearTimeout(stop);
                        if (recorder.state !== "inactive") recorder.stop();
                        reject(new Error("fixture recorder timed out"));
                    }, 1800);
                    const finish = () => { clearTimeout(timeout); clearTimeout(stop); };
                    recorder.ondataavailable = (event) => { bytes += event.data.size; };
                    recorder.onerror = () => { finish(); reject(new Error("fixture recorder failed")); };
                    recorder.onstop = () => { finish(); resolve(); };
                    try { recorder.start(); } catch (error) { finish(); reject(error); return; }
                    stop = setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); }, 250);
                });
            } finally {
                for (const track of stream.getTracks()) track.stop();
            }
            return { live, producedBytes: bytes > 0, released: tracks.length > 0 && tracks.every((track) => track.readyState === "ended") };
        });
        assert.deepEqual(recorded, { live: true, producedBytes: true, released: true });
    } finally {
        try {
            await session.send("Browser.resetPermissions", scope);
            assert.equal(await permissionState(), initial);
        } finally { await session.detach(); }
    }
    console.log(`P4 Windows WebView2 microphone: deny, grant, short in-memory recording, track stop and reset to ${initial} verified`);
}

async function exerciseFullscreen(page, resourceId) {
    const selector = "[data-fixture-fullscreen-toggle]";
    await page.evaluate(async ({ resourceId, selector }) => {
        const { baseURL } = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const video = document.createElement("video");
        const toggle = document.createElement("button");
        toggle.setAttribute(selector.slice(1, -1), "");
        toggle.type = "button";
        toggle.textContent = "Fixture fullscreen";
        toggle.style.cssText = "position:fixed;left:24px;bottom:24px;z-index:2147483647";
        video.muted = true;
        video.style.cssText = "position:fixed;top:0;left:0;width:96px;height:96px;z-index:2147483646";
        const ready = new Promise((resolve, reject) => {
            const controller = new AbortController();
            const timer = setTimeout(() => finish(new Error("fullscreen fixture did not load")), 12_000);
            const finish = (error) => {
                clearTimeout(timer);
                controller.abort();
                if (error) reject(error); else resolve();
            };
            video.addEventListener("loadeddata", () => finish(), { signal: controller.signal });
            video.addEventListener("error", () => finish(new Error("fullscreen fixture video failed")), { signal: controller.signal });
        });
        toggle.onclick = () => {
            video.requestFullscreen().catch((err) => { toggle.dataset.error = err.name; });
        };
        toggle.append(video);
        document.body.append(toggle);
        video.src = `${baseURL}/resources/${encodeURIComponent(resourceId)}/playback-stream`;
        await ready;
    }, { resourceId, selector });
    const toggle = page.locator(selector);
    try {
        await toggle.click();
        const request = await page.waitForFunction((selector) => {
            const toggle = document.querySelector(selector);
            if (toggle.dataset.error) return { error: toggle.dataset.error };
            if (document.fullscreenElement !== toggle.querySelector("video")) return null;
            const { width, height } = document.fullscreenElement.getBoundingClientRect();
            return { width, height, viewportWidth: innerWidth, viewportHeight: innerHeight };
        }, selector, { timeout: 10_000 });
        const result = await request.jsonValue();
        assert.equal(result.error, undefined);
        assert.ok(result.width > 96 && result.height > 96);
        assert.ok(Math.abs(result.width - result.viewportWidth) < 1 && Math.abs(result.height - result.viewportHeight) < 1,
            `fullscreen video did not cover the viewport: ${JSON.stringify(result)}`);
        await page.evaluate(() => document.exitFullscreen());
        await page.waitForFunction(() => !document.fullscreenElement);
        const restored = await toggle.locator("video").boundingBox();
        assert.ok(restored && Math.abs(restored.width - 96) < 1 && Math.abs(restored.height - 96) < 1);
        console.log("P4 WebView2: media element entered and left DOM fullscreen at viewport size");
    } finally {
        await toggle.evaluate(async (node) => {
            if (document.fullscreenElement) await document.exitFullscreen();
            const video = node.querySelector("video");
            video.removeAttribute("src");
            video.load();
            node.remove();
        });
    }
}

async function exerciseLargeVideo(page, path, beforePlayback) {
    const file = await openAsBlob(path, { type: "video/mp4" });
    assert.ok(file.size >= 64 * 1024 ** 2, "large playback fixture must be at least 64 MiB");
    const { baseURL, launchToken } = await page.evaluate(() => window.__TAURI__.core.invoke("runtime_bootstrap"));
    assert.equal(new URL(baseURL).hostname, "127.0.0.1");
    const form = new FormData();
    form.append("kind", "video");
    form.append("file", file, "large-playback-fixture.mp4");
    const uploaded = await fetch(`${baseURL}/resources`, {
        method: "POST", body: form, headers: { "X-Desktop-Token": launchToken },
        redirect: "error", signal: AbortSignal.timeout(80_000),
    });
    const result = await uploaded.json();
    assert.ok(uploaded.ok && result.data?.resource?.id, `large playback fixture upload failed: ${uploaded.status}`);
    const url = `${baseURL}/resources/${encodeURIComponent(result.data.resource.id)}/playback-stream`;
    let mediaRanges = 0;
    const onResponse = (response) => {
        if (response.url() === url && response.request().resourceType() === "media" && response.status() === 206) mediaRanges++;
    };
    page.on("response", onResponse);
    try {
        await beforePlayback?.();
        const observation = await page.evaluate(async (url) => {
            const videos = Array.from({ length: 2 }, () => {
                const video = document.createElement("video");
                video.muted = true;
                video.preload = "metadata";
                document.body.append(video);
                return video;
            });
            const waitFor = (video, name, action) => new Promise((resolve, reject) => {
                const controller = new AbortController();
                const done = (error) => {
                    clearTimeout(timeout);
                    controller.abort();
                    if (error) reject(error); else resolve();
                };
                const timeout = setTimeout(() => done(new Error(`large video timeout: ${name}`)), 15_000);
                video.addEventListener(name, () => done(), { signal: controller.signal });
                video.addEventListener("error", () => done(new Error(`large video error: ${video.error?.code}`)), { signal: controller.signal });
                action?.();
            });
            try {
                await Promise.all(videos.map((video) => waitFor(video, "loadedmetadata", () => { video.src = url; })));
                const [main, other] = videos;
                const initial = [main.currentTime, other.currentTime];
                await Promise.all(videos.map((video) => video.play()));
                await new Promise((resolve) => setTimeout(resolve, 2200));
                const advanced = videos.map((video, i) => video.currentTime - initial[i]);
                videos.forEach((video) => video.pause());
                const actual = [];
                for (const position of [0.8, 0.2, 0.65, 0.35]) {
                    const time = main.duration * position;
                    await waitFor(main, "seeked", () => { main.currentTime = time; });
                    actual.push(Math.abs(main.currentTime - time));
                }
                return { duration: main.duration, advanced, actual };
            } finally {
                for (const video of videos) {
                    video.pause();
                    video.removeAttribute("src");
                    video.load();
                    video.remove();
                }
            }
        }, url);
        assert.ok(observation.duration >= 30 && Number.isFinite(observation.duration), "large video fixture must be at least 30 seconds");
        assert.ok(observation.advanced.every((advance) => advance >= 1), `parallel playback stalled: ${observation.advanced}`);
        assert.ok(observation.actual.every((delta) => delta < 0.25), `seek errors: ${observation.actual}`);
        assert.ok(mediaRanges >= 2, `expected actual media range responses, got ${mediaRanges}`);
        console.log(`P4 large video: ${file.size} bytes, ${observation.duration}s, parallel playback, four seeks, ${mediaRanges} WebView2 range responses`);
    } finally {
        page.off("response", onResponse);
    }
}

async function profileWorkspaceVideo(path) {
    const directory = join(root, "process-profile");
    await mkdir(directory);
    let capture;
    let profilingError;
    let hostPid;
    const waitForSamples = async (phase) => {
        const ready = join(directory, `${phase}-ready`);
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
            if (profilingError) throw profilingError;
            if (await access(ready).then(() => true, (error) => {
                if (error.code !== "ENOENT") throw error;
                return false;
            })) return;
            await pause(100);
        }
        throw new Error(`Timed out sampling process phase: ${phase}`);
    };
    let stdout;
    try {
        await withWorkspace(async (page, close, _killGo, pid) => {
            hostPid = pid;
            await page.locator(".desktop-title-bar").waitFor({ timeout: 20_000 });
            await exerciseLargeVideo(page, path, async () => {
                capture = exec("pwsh", ["-NoProfile", "-File", join(repo, "desktop", "sample-workspace-processes.ps1"),
                    "-FixturePid", String(pid), "-FixtureHost", host, "-SampleDirectory", directory],
                { timeout: 175_000, maxBuffer: 2 * 1024 ** 2, windowsHide: true });
                capture.catch((error) => { profilingError = error; });
                await waitForSamples("baseline");
                await writeFile(join(directory, "playback"), "", { flag: "wx" });
            });
            await writeFile(join(directory, "released"), "", { flag: "wx" });
            await waitForSamples("released");
            await writeFile(join(directory, "closing"), "", { flag: "wx" });
            close();
            return true;
        });
        await writeFile(join(directory, "closed"), "", { flag: "wx" });
        await waitForSamples("closed");
    } finally {
        if (capture) {
            await writeFile(join(directory, "stop"), "", { flag: "wx" });
            ({ stdout } = await capture);
            await writeFile(join(directory, "samples.jsonl"), stdout, { flag: "wx" });
        }
    }
    const samples = stdout.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
    const phases = Object.fromEntries(["baseline", "playback", "released", "closed"].map((phase) => {
        const rows = samples.filter((row) => row.phase === phase);
        assert.ok(rows.length >= 3, `too few samples for ${phase}: ${rows.length}`);
        if (phase === "closed") {
            assert.ok(rows.every(({ processes }) => !processes.length), `fixture descendants survived host close: ${JSON.stringify(rows)}`);
        } else {
            for (const { processes } of rows) {
                assert.ok(processes.some(({ pid }) => pid === hostPid), `fixture host missing from ${phase}`);
                assert.ok(processes.some(({ name }) => name === "vetra-sidecar.exe"), `Go sidecar missing from ${phase}`);
                assert.ok(processes.some(({ name }) => name === "msedgewebview2.exe"), `WebView2 missing from ${phase}`);
                assert.ok(processes.every(({ privateBytes, workingSetBytes }) => privateBytes > 0 && workingSetBytes > 0), `missing process counters in ${phase}`);
            }
        }
        const totals = (field) => rows.map(({ processes }) => processes.reduce((sum, process) => sum + process[field], 0));
        const toMiB = (bytes) => Number((bytes / 1024 ** 2).toFixed(1));
        const privateTotals = totals("privateBytes");
        return [phase, { samples: rows.length, peakPrivateMiB: toMiB(Math.max(...privateTotals)),
            lastPrivateMiB: toMiB(privateTotals.at(-1)), peakWorkingSetMiB: toMiB(Math.max(...totals("workingSetBytes"))) }];
    }));
    console.log("P4 Windows process sample:", JSON.stringify(phases), join(directory, "samples.jsonl"));
}

function chooseExportDialog(pid, selected, kind = "save", extension = "") {
    return exec("pwsh", ["-NoProfile", "-STA", "-File", join(repo, "desktop", "exercise-save-dialog.ps1")], {
        timeout: 20_000, windowsHide: true,
        env: { ...process.env, VETRA_FIXTURE_DIALOG_PID: String(pid), VETRA_FIXTURE_DIALOG_HOST: host, VETRA_FIXTURE_DIALOG_PATH: selected,
            VETRA_FIXTURE_DIALOG_KIND: kind, VETRA_FIXTURE_DIALOG_EXTENSION: extension },
    });
}

async function createCanvas(page) {
    const creation = page.waitForResponse((item) => item.ok() && item.request().method() === "PUT" && /^\/api\/canvas-projects\/[^/]+$/u.test(new URL(item.url()).pathname), { timeout: 30_000 });
    await page.evaluate(() => { location.hash = "/canvas?mode=new"; });
    const created = await creation;
    assert.equal((await created.json()).code, 0);
    const id = decodeURIComponent(new URL(created.url()).pathname.split("/").at(-1));
    await page.waitForURL((url) => url.hash.split("?")[0] === `#/canvas/${id}`);
    return id;
}

async function exerciseImports(page, id) {
    const fixtures = [
        { name: "LibTV", provider: "libtv", field: "uuid", value: "123456781234123412341234567890ab", kind: "image", content: "" },
        { name: "TapNow", provider: "tapnow", field: "shareId", value: "p7_fixture", kind: "text", content: "P7 TapNow fixture text" },
    ];
    for (const fixture of fixtures) {
        const { name, provider, field, value, kind, content } = fixture;
        const path = `/api/canvas-projects/${id}/import/${provider}`;
        const match = (url) => url.hostname === "127.0.0.1" && url.pathname === path;
        const nativeStatus = await page.evaluate(async ({ provider, id, field, value }) => {
            const { baseURL, launchToken } = await window.__TAURI__.core.invoke("runtime_bootstrap");
            const response = await fetch(`${baseURL}/canvas-projects/${id}/import/${provider}`, {
                method: "POST", headers: { "Content-Type": "application/json", "X-Desktop-Token": launchToken },
                body: JSON.stringify({ [field]: value }), signal: AbortSignal.timeout(5000),
            });
            return response.status;
        }, { provider, id, field, value });
        assert.equal(nativeStatus, 404, `${name} desktop route contract changed`);
        const ids = [randomUUID(), randomUUID()];
        const nodes = ids.map((nodeId, i) => ({
            id: nodeId, type: kind, title: `P7 ${name} ${i + 1}`, x: i * 360, y: 0, width: 200, height: 140,
            content, metadata: { provider, batchId: `p7-${provider}`, [provider === "libtv" ? "projectUuid" : field]: value,
                [provider === "libtv" ? "nodeKey" : "nodeId"]: nodeId },
        }));
        const connections = [{ id: randomUUID(), fromNodeId: ids[0], toNodeId: ids[1] }];
        const response = { code: 0, msg: "ok", data: {
            [provider === "libtv" ? "projectUuid" : field]: value, projectName: `P7 ${name} fixture`, batchId: `p7-${provider}`,
            batchCreatedAt: "2026-11-24T00:00:00Z", nodes, connections, importedNodeCount: 2, importedConnectionCount: 1,
            skippedNodes: [], skippedConnections: [], warnings: [], multiResultNodeCount: 0, staleNodeCount: 0,
            reusedFailedNodeCount: 0, placeholderNodeCount: kind === "image" ? 2 : 0, convertedSpecialCount: 0,
        } };
        await page.route(match, (route) => route.request().method() === "POST"
            ? route.fulfill({ json: response, headers: { "Access-Control-Allow-Origin": "http://tauri.localhost" } })
            : route.continue());
        await page.getByRole("button", { name: "更多画布操作", exact: true }).click();
        await page.getByRole("menuitem", { name: `从 ${name} 导入画布` }).click();
        const dialog = page.getByRole("dialog", { name: `导入 ${name} 画布` });
        await dialog.getByRole("textbox").fill(value);
        const requestEvent = page.waitForRequest((request) => request.method() === "POST" && match(new URL(request.url())));
        await dialog.getByRole("button", { name: "读取画布" }).click();
        const request = await requestEvent;
        assert.deepEqual(request.postDataJSON(), { [field]: value });
        assert.ok(request.headers()["x-desktop-token"], "missing desktop transport authentication");
        await dialog.getByText(`P7 ${name} fixture`, { exact: true }).waitFor();
        const committed = page.waitForResponse((item) => item.request().method() === "POST"
            && new URL(item.url()).pathname === "/api/ops/canvas.document.commit"
            && item.request().postDataJSON()?.params?.document?.nodes?.some(({ id }) => id === ids[0]));
        const [receipt] = await Promise.all([
            committed.then((item) => item.json()),
            dialog.getByRole("button", { name: "确认导入" }).click(),
        ]).catch(async (error) => {
            const notices = await page.locator(".ant-message-notice").allTextContents();
            throw new Error(`${name} confirm did not reach Go. Notices: ${notices.join(" | ")}`, { cause: error });
        });
        assert.equal(receipt.code, 0, JSON.stringify(receipt));
        await dialog.waitFor({ state: "hidden" });
        await page.unroute(match);
        Object.assign(fixture, { ids, connections });
    }
    return fixtures;
}

async function exercisePackagedRuntime(page) {
    const projectId = await createCanvas(page);
    const api = (path, options = {}) => page.evaluate(async ({ path, options }) => {
        const runtime = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const response = await fetch(`${runtime.baseURL}${path}`, {
            method: options.method ?? "GET",
            headers: { "Content-Type": "application/json", "X-Desktop-Token": runtime.launchToken,
                ...(options.uiBootstrap ? { "X-vetra-UI-Bootstrap": runtime.uiBootstrapToken } : {}) },
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
            signal: AbortSignal.timeout(12_000),
        });
        const envelope = await response.json();
        return { status: response.status, code: envelope.code, data: envelope.data, reason: envelope.reason };
    }, { path, options });

    const plugins = await api("/plugins");
    assert.equal(plugins.code, 0, `plugin listing failed with HTTP ${plugins.status}`);
    const protocolRoster = JSON.parse(await readFile(join(repo, "plugin-packages", "desktop-protocols.json"), "utf8"));
    const catalog = await api("/plugins/catalog?scope=user.custom-channel");
    assert.equal(catalog.code, 0, `protocol catalog failed with HTTP ${catalog.status}`);
    assert.deepEqual(catalog.data.providers.map(({ id }) => id).sort(), Object.values(protocolRoster).sort());
    const packageName = "openai-images.vetra-plugin";
    const protocolPlugin = plugins.data.plugins.find(({ fileName }) => fileName === packageName);
    assert.equal(protocolPlugin?.management?.kind, "protocol");
    const protocolBytes = await readFile(join(root, "plugin-packages", packageName));
    assert.equal(protocolPlugin.sha256, createHash("sha256").update(protocolBytes).digest("hex"));
    const eagleId = "eagle-asset-connector";
    assert.equal(plugins.data.states[eagleId]?.canToggle, true);
    assert.ok(plugins.data.states["editor-shell"]);
    const enabled = !plugins.data.states[eagleId].userEnabled;
    const activation = await api(`/plugins/${eagleId}/activation`, { method: "PUT", body: { enabled } });
    assert.equal(activation.code, 0);
    assert.equal(activation.data.state.userEnabled, enabled);

    const session = await api("/assistant/ui-session", { method: "POST", uiBootstrap: true, body: {} });
    assert.equal(session.code, 0);
    assert.equal(session.data.bootstrap.desktopShell, true);
    assert.ok(session.data.token);
    const deadline = Date.now() + 40_000;
    let assistant;
    do {
        assistant = await api("/assistant/status");
        if (assistant.data?.available) break;
        await pause(500);
    } while (Date.now() < deadline);
    assert.equal(assistant.data?.available, true, `assistant unavailable: ${assistant.data?.reason ?? assistant.reason ?? assistant.status}`);
    assert.equal(assistant.data.model.id, "fixture-model");
    const requestLog = await readFile(join(workspace, "agent-requests.jsonl"), "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
    });
    assert.equal(requestLog.trim(), "");

    const ownerToken = (await readFile(join(workspace, "agent_owner_token"), "utf8")).trim();
    const runtime = await page.evaluate(() => window.__TAURI__.core.invoke("runtime_bootstrap"));
    const base = new URL(runtime.baseURL);
    assert.equal(base.protocol, "http:");
    assert.equal(base.hostname, "127.0.0.1");
    const registration = await fetch(`${runtime.baseURL}/ops/clients`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Desktop-Token": runtime.launchToken, "X-vetra-Owner": ownerToken },
        body: JSON.stringify({ label: "tauri-runtime-smoke", mode: "read-only" }), signal: AbortSignal.timeout(12_000),
    });
    assert.ok(registration.ok, `fixture CLI registration failed with HTTP ${registration.status}`);
    const client = await registration.json();
    assert.ok(client.data?.client?.id && client.data?.token);
    const cli = join(root, "cli", "vetra.exe");
    const env = { ...process.env, USERPROFILE: root, VETRA_DATA_DIR: workspace, VETRA_BASE_URL: "", VETRA_DESKTOP_TOKEN: "", VETRA_OWNER_TOKEN: "",
        VETRA_CLIENT_ID: client.data.client.id, VETRA_CLIENT_TOKEN: client.data.token };
    const result = await exec(cli, ["canvas", "get", "--canvas", projectId, "--json"], { env, timeout: 15_000 });
    assert.ok(result.stdout.includes(projectId), "bundled CLI did not read the fixture canvas");
    await assert.rejects(exec(cli, ["ops", "list", "--read-only", "--json"], {
        env: { ...env, VETRA_CLIENT_TOKEN: "invalid-fixture-token" }, timeout: 15_000,
    }), (error) => Number.isInteger(error.code) && error.code !== 0);
    await page.screenshot({ path: join(root, "p7-canvas.png") });
    console.log("P7 Tauri WebView2: bundled assistant, plugin activation and CLI workspace discovery verified");
    return { enabled, projectId };
}

async function exerciseManualNativeInput(page, pid) {
    const timeout = Number(process.env.VETRA_NATIVE_INPUT_TIMEOUT_MS ?? 180_000);
    assert.ok(Number.isSafeInteger(timeout) && timeout >= 3000 && timeout <= 600_000);
    const id = await createCanvas(page);
    const viewport = page.locator("[data-canvas-viewport]:visible").first();
    const nodes = viewport.locator("[data-node-id]");
    await viewport.waitFor();
    assert.equal(await nodes.count(), 0);

    const file = "p4-explorer-drop.png";
    const path = join(root, file);
    const bytes = await readFile(join(repo, "web/public/lighting-presets/sunset.png"));
    await writeFile(path, bytes, { flag: "wx" });
    await page.evaluate((file) => {
        const events = { drop: false, paste: false, imagePaste: false, start: false, end: false, blur: false, refocus: false };
        window.__vetraP4NativeEvents = events;
        addEventListener("drop", (event) => {
            if (event.isTrusted && event.target.closest?.("[data-canvas-viewport]") && event.dataTransfer?.files[0]?.name === file) events.drop = true;
        }, true);
        addEventListener("paste", (event) => {
            if (!event.isTrusted) return;
            events.paste = true;
            if (Array.from(event.clipboardData?.items ?? []).some((item) => item.kind === "file" && item.type === "image/png")) {
                events.imagePaste = true;
            }
        }, true);
        addEventListener("compositionstart", (event) => { if (event.isTrusted && event.target.matches?.("input")) events.start = true; }, true);
        addEventListener("compositionend", (event) => { if (events.start && event.isTrusted && event.target.matches?.("input")) events.end = true; }, true);
        addEventListener("blur", (event) => { if (events.end && event.isTrusted && event.target === window) events.blur = true; });
        addEventListener("focus", (event) => { if (events.blur && event.isTrusted && event.target === window) events.refocus = true; });
    }, file);
    const waitForEvent = (key) => page.waitForFunction((key) => window.__vetraP4NativeEvents[key], key, { timeout });

    console.log(`1. Open this folder in Explorer and drag ${file} onto empty canvas: ${root}`);
    const [resource] = await Promise.all([waitForMediaUpload(page, "image", timeout), waitForEvent("drop"), nodes.first().waitFor({ timeout })]);
    assert.deepEqual(await readWorkspaceResource(resource), bytes);
    console.log("PASS: native drop, image node and identical stored resource");

    const text = `P4 clipboard ${randomUUID().slice(0, 8)}`;
    await page.evaluate(() => { window.__vetraP4NativeEvents.paste = false; });
    console.log(`2. In Notepad type and copy this test text, then click empty canvas and press Ctrl+V: ${text}`);
    await Promise.all([waitForEvent("paste"), nodes.filter({ hasText: text }).first().waitFor({ timeout })]);
    console.log("PASS: native clipboard paste and matching text node");

    await page.evaluate(() => { window.__vetraP4NativeEvents.imagePaste = false; });
    const pasteUpload = waitForMediaUpload(page, "image", timeout);
    console.log(`3. Open ${file} in Paint, press Ctrl+A and Ctrl+C, then click empty canvas and press Ctrl+V.`);
    const [pasted] = await Promise.all([pasteUpload, waitForEvent("imagePaste"), nodes.nth(2).waitFor({ timeout })]);
    const pastedBytes = await readWorkspaceResource(pasted);
    // The OS or browser may re-encode the PNG; compare its signature and the IHDR dimensions.
    assert.ok(pastedBytes.length > 24);
    assert.deepEqual(pastedBytes.subarray(0, 8), bytes.subarray(0, 8));
    assert.deepEqual(pastedBytes.subarray(12, 24), bytes.subarray(12, 24));
    console.log("PASS: native PNG clipboard paste, image node and stored image dimensions");

    const title = "\u4e2d\u6587\u8f93\u5165";
    const saved = page.waitForResponse(async (response) => {
        return response.ok() && response.request().method() === "POST"
            && new URL(response.url()).pathname === "/api/ops/canvas.document.commit"
            && response.request().postDataJSON()?.params?.document?.title === title
            && (await response.json()).code === 0;
    }, { timeout });
    console.log(`4. Rename the canvas using the Windows Chinese IME candidate list to enter ${title}. After choosing the characters, switch to Notepad and back, then finish renaming and press Ctrl+S.`);
    await Promise.all([saved, waitForEvent("end"), waitForEvent("refocus")]);
    assert.equal(await page.evaluate(async ({ id, title }) => {
        const { baseURL, launchToken } = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const response = await fetch(`${baseURL}/canvas-projects/${encodeURIComponent(id)}`, { headers: { "X-Desktop-Token": launchToken } });
        return response.ok && (await response.json()).data?.project?.title === title;
    }, { id, title }), true);
    console.log("PASS: native IME composition, foreground switch and Go title readback");

    const inspect = async () => JSON.parse((await exec("pwsh", ["-NoProfile", "-File", join(repo, "desktop/exercise-workspace-window.ps1"),
        "-FixturePid", String(pid), "-FixtureHost", host, "-Action", "Inspect"], { timeout: 10_000, windowsHide: true })).stdout);
    const before = await inspect();
    console.log("5. With the mouse, drag the title bar at least 40 pixels on the same screen, without resizing or snapping.");
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const after = await inspect();
        if (after.monitor === before.monitor && after.width === before.width && after.height === before.height
            && Math.hypot(after.x - before.x, after.y - before.y) >= 40) {
            console.log("PASS: window moved without resizing during the manual title-bar step");
            return;
        }
        await pause(600);
    }
    throw new Error("Manual title-bar step timed out without the expected window movement");
}

async function exerciseCanvasWindow(page) {
    await page.setViewportSize({ width: 1100, height: 720 });
    const id = await createCanvas(page);
    await page.evaluate((id) => { location.hash = `/canvas/${id}`; }, id);
    await page.waitForURL((url) => url.hash === `#/canvas/${id}`);
    const openerUrl = page.url();
    const context = page.context();
    const identity = (tab) => tab.evaluate(async () => {
        const { workspaceId, epoch, baseURL } = await window.__TAURI__.core.invoke("runtime_bootstrap");
        return { workspaceId, epoch, baseURL };
    });
    const openingIdentity = await identity(page);
    async function openCanvasWindow(tab) {
        const [next] = await Promise.all([
            context.waitForEvent("page", { timeout: 15000 }),
            tab.evaluate((id) => { window.open(`${location.origin}/#/canvas/${id}`, "_blank", "noopener,noreferrer"); }, id),
        ]);
        await next.waitForURL((url) => url.hash === `#/canvas/${id}`);
        await next.getByRole("button", { name: "\u641c\u7d22\u753b\u5e03\u8282\u70b9", exact: true }).waitFor();
        assert.deepEqual(await identity(next), openingIdentity);
        assert.equal(await next.evaluate(() => window.opener === null), true);
        return next;
    }
    const close = (tab) => tab.locator(".desktop-title-bar").getByRole("button", { name: "\u5173\u95ed", exact: true }).click();
    const status = (tab) => tab.evaluate(() => window.__TAURI__.core.invoke("runtime_status"));
    async function closeAndWait(tab, label) {
        await close(tab);
        for (let attempt = 0; attempt < 150 && !tab.isClosed(); attempt++) await pause(100);
        if (!tab.isClosed()) throw new Error(`${label} did not close: ${JSON.stringify(await status(tab))}`);
    }
    const secondary = await openCanvasWindow(page);
    assert.equal(page.url(), openerUrl);
    await Promise.all([
        assert.rejects(context.waitForEvent("page", { timeout: 800 }), { name: "TimeoutError" }),
        secondary.evaluate(() => { window.open(`${location.origin}/#/settings`, "_blank", "noopener,noreferrer"); }),
    ]);
    const childTitle = `P4 Secondary ${randomUUID().slice(0, 8)}`;
    await secondary.getByRole("button", { name: "\u91cd\u547d\u540d\u753b\u5e03", exact: true }).click();
    await secondary.getByRole("textbox", { name: "\u753b\u5e03\u540d\u79f0", exact: true }).fill(childTitle);
    const receipt = secondary.waitForResponse((response) => response.request().method() === "POST"
        && new URL(response.url()).pathname === "/api/ops/canvas.document.commit"
        && response.request().postDataJSON()?.params?.document?.title === childTitle, { timeout: 15000 });
    const [confirmed] = await Promise.all([receipt.then((response) => response.json()), closeAndWait(secondary, "secondary canvas window")]);
    assert.equal(confirmed.code, 0);
    assert.equal(confirmed.data.result.canvasId, id);
    assert.deepEqual(await identity(page), openingIdentity);
    const last = await openCanvasWindow(page);
    assert.equal((await status(page)).state, "ready");
    await closeAndWait(page, "main canvas window");
    assert.deepEqual(await identity(last), openingIdentity);
    await close(last);
    console.log("P4 canvas window: shared workspace, denied other route, independent closes and final drain");
    return true;
}

function waitForMediaUpload(page, kind, timeout = 25_000) {
    return page.waitForResponse(async (response) => response.ok() && response.request().method() === "POST"
        && new URL(response.url()).pathname === "/api/resources"
        && (await response.json()).data?.resource?.kind === kind, { timeout }).then(async (uploaded) => {
        const body = await uploaded.json();
        assert.equal(body.code, 0);
        return body.data.resource;
    });
}

function readWorkspaceResource(resource) {
    const resources = join(workspace, "resources");
    const stored = resolve(resources, resource.objectKey);
    const inside = relative(resources, stored);
    assert.ok(inside && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
    return readFile(stored);
}

async function uploadCanvasMedia(page, file, name, mimeType, kind) {
    const input = await readFile(join(repo, "web", file));
    const picker = page.locator('input[type="file"][multiple][accept^="image/*,video/*,.mp4"]');
    const [resource] = await Promise.all([waitForMediaUpload(page, kind), picker.setInputFiles({ name, mimeType, buffer: input }, { timeout: 12_000 })]);
    assert.deepEqual(await readWorkspaceResource(resource), input);
    return resource;
}

async function downloadCanvasNode(page, pid, node, destination) {
    await node.hover();
    const download = page.getByRole("toolbar", { name: "节点快捷工具" }).getByRole("button", { name: "下载", exact: true });
    await download.waitFor({ timeout: 10_000 });
    await Promise.all([download.click(), chooseExportDialog(pid, destination, "save", extname(destination))]);
    const notice = page.getByText("已保存到所选位置", { exact: true });
    await notice.waitFor({ timeout: 15_000 });
    const bytes = await readFile(destination);
    await notice.waitFor({ state: "hidden", timeout: 15_000 });
    return bytes;
}

async function exerciseCanvasSave(page, pid) {
    await createCanvas(page);
    const directory = join(root, "exports");
    await mkdir(directory);
    const viewport = page.locator("[data-canvas-viewport]:visible").first();
    for (const [kind, file, mime, exportName] of [
        ["image", "public/images/canvas/folder-default-cover.png", "image/png", "canvas-original.png"],
        ["video", videoFixture, "video/mp4", "canvas-original.mp4"],
    ]) {
        const resource = await uploadCanvasMedia(page, file, `fixture-${exportName}`, mime, kind);
        const ownedBytes = await readWorkspaceResource(resource);
        const node = viewport.locator(`[data-node-id][data-canvas-node-type="${kind}"]`);
        await node.waitFor({ timeout: 15_000 });
        assert.deepEqual(await downloadCanvasNode(page, pid, node, join(directory, exportName)), ownedBytes);
        console.log(`P4 canvas ${kind}: toolbar to native Save As, ${ownedBytes.length} matching bytes`);
    }
    assert.deepEqual((await readdir(directory)).sort(), ["canvas-original.mp4", "canvas-original.png"]);
}

async function inspectSavedClip(page, projectId, resourceId, nodeId) {
    return page.evaluate(async ({ projectId, resourceId, nodeId }) => {
        const rt = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const get = (path) => fetch(rt.baseURL + path, { headers: { "X-Desktop-Token": rt.launchToken }, signal: AbortSignal.timeout(8000) });
        const response = await get(`/canvas-projects/${encodeURIComponent(projectId)}`);
        const body = await response.json();
        if (!response.ok || body.code !== 0) throw new Error("Cannot read persisted canvas");
        const node = body.data.project.nodes.find((item) => item.id === nodeId);
        if (node?.metadata?.storageKey !== `resource:${resourceId}`) return null;
        const media = await get(`/resources/${encodeURIComponent(resourceId)}/file`);
        if (!media.ok) throw new Error(`Cannot read clip: ${media.status}`);
        const blob = await media.blob();
        const url = URL.createObjectURL(blob);
        const video = document.createElement("video");
        try {
            const loaded = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("Clip metadata timed out")), 8000);
                video.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
                video.onerror = () => { clearTimeout(timer); reject(new Error("Cannot decode clip")); };
            });
            video.src = url;
            await loaded;
            return { node, canvasTitle: body.data.project.title, connections: body.data.project.connections, durationMs: Math.round(video.duration * 1000),
                width: video.videoWidth, height: video.videoHeight, bytes: blob.size };
        } finally {
            video.removeAttribute("src");
            video.load();
            URL.revokeObjectURL(url);
        }
    }, { projectId, resourceId, nodeId });
}

async function exerciseCanvasTrim(page, pid) {
    const projectId = await createCanvas(page);
    const original = await uploadCanvasMedia(page, videoFixture, "trim-source.mp4", "video/mp4", "video");
    const videos = page.locator('[data-canvas-viewport]:visible [data-node-id][data-canvas-node-type="video"]');
    const source = videos.first();
    await source.waitFor({ timeout: 15_000 });
    const sourceId = await source.getAttribute("data-node-id");
    await source.hover();
    await page.getByRole("button", { name: "视频处理", exact: true }).click();
    await page.getByRole("menuitem", { name: "视频剪辑", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "视频片段剪辑" });
    const length = editor.getByLabel("所选片段时长");
    const end = editor.getByRole("button", { name: "调整片段终点" });
    await end.waitFor();
    const before = Number.parseFloat(await length.textContent());
    assert.ok(before >= 5);
    const handle = await end.boundingBox();
    const strip = await editor.locator("[data-video-trim-filmstrip]").boundingBox();
    assert.ok(handle && strip);
    const visibleLeft = Math.max(handle.x, strip.x);
    const visibleRight = Math.min(handle.x + handle.width, strip.x + strip.width);
    assert.ok(visibleRight > visibleLeft, "trim end handle is outside the filmstrip");
    const x = (visibleLeft + visibleRight) / 2;
    const y = handle.y + handle.height / 2;
    assert.ok(await end.evaluate((button, { x, y }) => button.contains(document.elementFromPoint(x, y)), { x, y }), "trim end handle is not the pointer target");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - strip.width * 0.7, y, { steps: 10 });
    await page.mouse.up();
    const selectedMs = Math.round(Number.parseFloat(await length.textContent()) * 1000);
    assert.ok(selectedMs >= 1000 && selectedMs <= 3000, `unexpected selected length: ${selectedMs}ms`);
    const [resource] = await Promise.all([waitForMediaUpload(page, "video", 90_000), editor.getByRole("button", { name: "确认剪辑" }).click()]);
    assert.notEqual(resource.id, original.id);
    await editor.waitFor({ state: "hidden", timeout: 30_000 });
    const output = videos.nth(1);
    await output.waitFor({ timeout: 15_000 });
    const nodeId = await output.getAttribute("data-node-id");
    assert.ok(nodeId && nodeId !== sourceId);
    await page.keyboard.press("Control+s");
    let saved;
    for (let attempt = 0; attempt < 25 && !saved; attempt++) {
        saved = await inspectSavedClip(page, projectId, resource.id, nodeId);
        if (!saved) await pause(300);
    }
    assert.ok(saved, "clip node not committed to Go");
    assert.equal(saved.node.metadata.videoTrimSourceNodeId, sourceId);
    assert.ok(saved.connections.some(({ fromNodeId, toNodeId }) => fromNodeId === sourceId && toNodeId === nodeId));
    assert.ok(Math.abs(saved.durationMs - selectedMs) <= 150, `expected ${selectedMs}ms, got ${saved.durationMs}ms`);
    assert.deepEqual([saved.width, saved.height], [1280, 720]);
    const ownedBytes = await readWorkspaceResource(resource);
    assert.equal(ownedBytes.length, saved.bytes);
    const directory = join(root, "exports");
    await mkdir(directory);
    assert.deepEqual(await downloadCanvasNode(page, pid, output, join(directory, "canvas-clip.mp4")), ownedBytes);
    console.log(`P4 canvas trim: selected ${selectedMs}ms, decoded ${saved.durationMs}ms, ${saved.width}x${saved.height}, ${saved.bytes} matching exported bytes`);
    return { projectId, nodeId, resourceId: resource.id, title: saved.node.title, canvasTitle: saved.canvasTitle };
}

async function exerciseSave(page, pid, resourceId, bytes, sourcePath) {
    const directory = join(root, "exports");
    await mkdir(directory);
    const destination = join(directory, "native-copy.mp4");
    const withDialog = (request, selected, kind) => Promise.race([
        Promise.all([request, chooseExportDialog(pid, selected, kind)]).then(([result]) => result),
        pause(25_000, undefined, { ref: false }).then(() => { throw new Error("Native dialog did not finish"); }),
    ]);
    const request = (id = resourceId) => page.evaluate(async (resourceId) => {
        const { epoch } = await window.__TAURI__.core.invoke("runtime_status");
        return window.__TAURI__.core.invoke("save_owned_media", { epoch, resourceId, fileName: "native-copy.mp4" })
            .then((receipt) => ({ receipt }), (error) => ({ error: String(error) }));
    }, id);
    assert.deepEqual(await withDialog(request(), ""), { receipt: "cancelled" });
    assert.deepEqual(await readdir(directory), []);
    assert.deepEqual(await withDialog(request(), destination), { receipt: "saved" });
    assert.deepEqual(await readFile(destination), bytes);
    const existingBytes = Buffer.from("old file retained unless the native prompt confirms replacement");
    await writeFile(destination, existingBytes);
    assert.deepEqual(await withDialog(request(), destination, "decline"), { receipt: "cancelled" });
    assert.deepEqual(await readFile(destination), existingBytes);
    assert.deepEqual(await withDialog(request(), destination, "overwrite"), { receipt: "saved" });
    assert.deepEqual(await readFile(destination), bytes);
    const sourceAlias = join(directory, "source-alias.mp4");
    await link(sourcePath, sourceAlias);
    assert.deepEqual(await withDialog(request(), sourceAlias, "overwrite"), { error: "destination_invalid" });
    assert.deepEqual(await readFile(sourceAlias), bytes);
    await unlink(sourceAlias);
    assert.deepEqual(await withDialog(request("nonexistent-resource"), join(directory, "denied.mp4")), { error: "resource_unavailable" });
    assert.deepEqual(await readdir(directory), ["native-copy.mp4"]);
    console.log("P4 Windows native Save As: cancel, exact bytes, declining/confirming overwrite and unavailable resource verified");
    const stage = (discard = false) => page.evaluate(async (discard) => {
        const runtime = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const url = `${runtime.baseURL}/desktop/export-artifacts`;
        const headers = { "X-Desktop-Token": runtime.launchToken, "X-vetra-UI-Bootstrap": runtime.uiBootstrapToken };
        const response = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: new Blob(["staged SRT\n"]) });
        const body = await response.json();
        if (response.status !== 201 || !/^[0-9a-f]{32}$/.test(body.data?.artifactId)) throw new Error(`Staging failed: ${response.status} ${body.reason}`);
        const artifactId = body.data.artifactId;
        if (discard) {
            const removed = await fetch(url, { method: "DELETE", headers: { ...headers, "X-Vetra-Export-Artifact": artifactId } });
            if (!removed.ok) throw new Error(`Staging cleanup failed: ${removed.status}`);
        }
        return artifactId;
    }, discard);
    const saveArtifact = (artifactId, stale = false) => page.evaluate(async ({ artifactId, stale }) => {
        const { epoch } = await window.__TAURI__.core.invoke("runtime_status");
        return window.__TAURI__.core.invoke("save_staged_artifact", { epoch: stale ? epoch - 1 : epoch, artifactId, fileName: "native-copy.mp4" })
            .then((receipt) => ({ receipt }), (error) => ({ error: String(error) }));
    }, { artifactId, stale });
    const artifact = await stage();
    assert.deepEqual(await saveArtifact(artifact, true), { error: "export_not_started" });
    const stagedDirectory = join(root, "staged-exports");
    await mkdir(stagedDirectory);
    const stagedFile = join(stagedDirectory, "native-copy.mp4");
    assert.deepEqual(await withDialog(saveArtifact(artifact), ""), { receipt: "cancelled" });
    assert.deepEqual(await readdir(stagedDirectory), []);
    assert.deepEqual(await withDialog(saveArtifact(artifact), stagedFile), { receipt: "saved" });
    assert.equal(await readFile(stagedFile, "utf8"), "staged SRT\n");
    await writeFile(stagedFile, existingBytes);
    assert.deepEqual(await withDialog(saveArtifact(await stage()), stagedFile, "overwrite"), { receipt: "saved" });
    assert.equal(await readFile(stagedFile, "utf8"), "staged SRT\n");
    assert.deepEqual(await withDialog(saveArtifact(await stage(true)), join(stagedDirectory, "discarded.mp4")), { error: "resource_unavailable" });
    console.log("P4 WebView2 staged export: exact bytes, confirmed overwrite, discard, cancellation and stale epoch verified");
    const batch = (items) => page.evaluate(async (items) => {
        const { epoch } = await window.__TAURI__.core.invoke("runtime_status");
        return window.__TAURI__.core.invoke("save_owned_media_batch", { epoch, items })
            .then((receipt) => ({ receipt }), (error) => ({ error: String(error) }));
    }, items);
    const items = [
        { resourceId, fileName: "native-copy.mp4" },
        { resourceId: "nonexistent-resource", fileName: "denied.mp4" },
        { resourceId, fileName: "batch-copy.mp4" },
    ];
    assert.deepEqual(await batch([]), { error: "invalid_export_batch" });
    assert.deepEqual(await batch(Array.from({ length: 201 }, () => items[0])), { error: "invalid_export_batch" });
    assert.deepEqual(await withDialog(batch(items), ""), { receipt: null });
    assert.deepEqual((await readdir(directory)).sort(), ["native-copy.mp4"]);
    console.log("P4 Windows native batch dialog: cancellation and item limits verified");
    if (!confirmBatch) return;
    await writeFile(destination, existingBytes);
    assert.deepEqual(await withDialog(batch(items), directory, "batch"), {
        receipt: ["saved", "resource_unavailable", "saved"],
    });
    assert.deepEqual(await readFile(join(directory, "batch-copy.mp4")), bytes);
    assert.deepEqual(await readFile(destination), existingBytes);
    assert.deepEqual(await readFile(join(directory, "native-copy (2).mp4")), bytes);
    assert.deepEqual((await readdir(directory)).sort(), ["batch-copy.mp4", "native-copy (2).mp4", "native-copy.mp4"]);
    console.log("Windows native batch dialog: mixed receipt, exact bytes, numbered copy, cancellation and item limits verified");
    const selection = () => page.evaluate(async () => {
        const { epoch } = await window.__TAURI__.core.invoke("runtime_status");
        return window.__TAURI__.core.invoke("select_workspace_directory", { epoch });
    });
    const workspaceTarget = join(root, "migration-target");
    await mkdir(workspaceTarget);
    assert.equal(await withDialog(selection(), ""), null);
    assert.equal(await withDialog(selection(), workspaceTarget, "batch"), workspaceTarget);
    assert.deepEqual(await readdir(workspaceTarget), []);
    console.log("P4 Windows native directory selection: selected path and no workspace writes verified");
}

async function exerciseReveal(page, resourceId, videoPath) {
    const request = (resourceId, stale = false) => page.evaluate(async ({ resourceId, stale }) => {
        const { epoch } = await window.__TAURI__.core.invoke("runtime_status");
        return window.__TAURI__.core.invoke("reveal_owned_media", { epoch: epoch - Number(stale), resourceId })
            .then((result) => ({ result }), (error) => ({ error: String(error) }));
    }, { resourceId, stale });
    assert.deepEqual(await request("nonexistent-resource"), { error: "resource_unavailable" });
    assert.deepEqual(await request("../native-copy.mp4"), { error: "resource_unavailable" });
    assert.deepEqual(await request(resourceId, true), { error: "reveal_not_started" });
    assert.deepEqual(await request(resourceId), { result: null });
    await exec("pwsh", ["-NoProfile", "-STA", "-Command", [
        "$ErrorActionPreference = 'Stop'",
        "$shell = New-Object -ComObject Shell.Application",
        "$until = [DateTime]::UtcNow.AddSeconds(8)",
        "$folder = Split-Path -LiteralPath $env:VETRA_FIXTURE_REVEAL_PATH",
        "do {",
        "  foreach ($window in $shell.Windows()) {",
        "    if ($window.Document.Folder.Self.Path -ne $folder) { continue }",
        "    foreach ($item in $window.Document.SelectedItems()) {",
        "      if ($item.Path -eq $env:VETRA_FIXTURE_REVEAL_PATH) { exit 0 }",
        "    }",
        "  }",
        "  Start-Sleep -Milliseconds 150",
        "} until ([DateTime]::UtcNow -ge $until)",
        "throw 'Explorer did not select the expected fixture resource'",
    ].join("\n")], { timeout: 15_000, windowsHide: true, env: { ...process.env, VETRA_FIXTURE_REVEAL_PATH: videoPath } });
    console.log("P4 Windows Explorer: exact owned resource selected, scope failures rejected and no path returned to WebView");
}

if (profileLargeVideo) {
    await profileWorkspaceVideo(process.env.VETRA_P4_LARGE_VIDEO);
    process.exit(0);
}
if (verifyCanvasSave) {
    await withWorkspace((page, _close, _killGo, pid) => exerciseCanvasSave(page, pid));
    process.exit(0);
}
if (verifyCanvasWindow) {
    await withWorkspace(exerciseCanvasWindow);
    process.exit(0);
}
if (verifyImports) {
    let fixtures;
    await withWorkspace(async (page) => {
        projectId = await createCanvas(page);
        fixtures = await exerciseImports(page, projectId);
    });
    await mkdir(join(root, "webview-fresh"));
    await withWorkspace(async (page) => {
        const opened = page.waitForResponse((response) => response.ok() && response.request().method() === "GET"
            && new URL(response.url()).pathname === `/api/canvas-projects/${projectId}`);
        await page.evaluate((id) => { location.hash = `/canvas/${id}`; }, projectId);
        const envelope = await (await opened).json();
        assert.equal(envelope.code, 0);
        const { nodes, connections } = envelope.data.project;
        for (const fixture of fixtures) {
            for (const [i, id] of fixture.ids.entries()) {
                const node = nodes.find((candidate) => candidate.id === id);
                assert.equal(node?.title, `P7 ${fixture.name} ${i + 1}`);
                assert.equal(node.metadata.importSource.provider, fixture.provider);
            }
            assert.ok(connections.some(({ id }) => id === fixture.connections[0].id));
        }
        await page.getByRole("button", { name: "搜索画布节点", exact: true }).waitFor();
        await page.screenshot({ path: join(root, "tauri-canvas-imports.png") });
    }, true);
    console.log(`P7 LibTV and TapNow fixture imports persisted through Go and a fresh WebView. Evidence: ${root}`);
    process.exit(0);
}
if (verifyPackagedRuntime) {
    let verification;
    await withWorkspace(async (page) => { verification = await exercisePackagedRuntime(page); });
    await withWorkspace(async (page) => {
        const { enabled, projectId } = verification;
        const opened = page.waitForResponse((response) => response.ok() && response.request().method() === "GET"
            && new URL(response.url()).pathname === `/api/canvas-projects/${projectId}`, { timeout: 30_000 });
        await page.evaluate((id) => { location.hash = `/canvas/${id}`; }, projectId);
        assert.equal((await (await opened).json()).code, 0);
        await page.getByRole("button", { name: "\u641c\u7d22\u753b\u5e03\u8282\u70b9", exact: true }).waitFor({ timeout: 15_000 });
        await page.waitForFunction(async (expected) => {
            const status = await window.__TAURI__.core.invoke("runtime_status");
            if (status.state !== "ready") return false;
            const runtime = await window.__TAURI__.core.invoke("runtime_bootstrap");
            const response = await fetch(`${runtime.baseURL}/plugins/status`, { headers: { "X-Desktop-Token": runtime.launchToken } });
            const envelope = await response.json();
            return response.ok && envelope.code === 0 && envelope.data.states["eagle-asset-connector"]?.userEnabled === expected;
        }, enabled, { timeout: 30_000, polling: 500 });
    });
    const holdScript = join(root, "hold-assistant-startup.mjs");
    const marker = join(root, "assistant-starting");
    await writeFile(holdScript, [
        'import { writeFileSync } from "node:fs";',
        'writeFileSync(process.argv[2], "starting");',
        'setTimeout(() => process.exit(0), 15_000);',
    ].join("\n"));
    await writeFile(join(workspace, "agent_config.json"), JSON.stringify({
        hostCommand: join(root, "agent-host", "runtime", "node.exe"), hostArgs: [holdScript, marker],
    }));
    await withWorkspace(async (page, close) => {
        const deadline = Date.now() + 15_000;
        while (!await access(marker).then(() => true, () => false)) {
            assert.ok(Date.now() < deadline, "the startup fixture did not launch");
            await pause(100);
        }
        assert.equal(await page.evaluate(async () => (await window.__TAURI__.core.invoke("runtime_status")).state), "starting");
        assert.equal((await readdir(runtimeDirectory)).filter((file) => file.endsWith(".json")).length, 1);
        close();
        return true;
    });
    console.log("P7 closing before readiness removed the Go runtime descriptor");
    console.log(`P7 plugin state survived graceful close and reopen. Evidence: ${root}`);
    process.exit(0);
}
if (verifyNativeInput) {
    assert.equal(process.platform, "win32", "native input acceptance requires interactive Windows");
    let acceptanceError;
    await withWorkspace(async (page, _close, _killGo, pid) => {
        try { await exerciseManualNativeInput(page, pid); }
        catch (error) { acceptanceError = error; }
    });
    if (acceptanceError) throw acceptanceError;
    process.exit(0);
}
if (verifyCanvasTrim) {
    let clip;
    await withWorkspace(async (page, _close, _killGo, pid) => { clip = await exerciseCanvasTrim(page, pid); });
    await mkdir(join(root, "webview-fresh"));
    await withWorkspace(async (page) => {
        await page.evaluate(() => { location.hash = "/canvas"; });
        await page.getByRole("button", { name: `打开画布 ${clip.canvasTitle}`, exact: true }).click({ timeout: 25_000 });
        await page.waitForURL((url) => url.hash.split("?")[0] === `#/canvas/${clip.projectId}`);
        assert.ok(await inspectSavedClip(page, clip.projectId, clip.resourceId, clip.nodeId));
        assert.match(clip.nodeId, /^[\w-]+$/u);
        await page.getByRole("button", { name: "搜索画布节点", exact: true }).click();
        const search = page.getByRole("dialog", { name: "搜索画布节点", exact: true });
        await search.getByRole("textbox", { name: "搜索画布节点", exact: true }).fill(clip.title);
        await search.locator(`[id="canvas-node-search-result-${clip.nodeId}"]`).click({ timeout: 15_000 });
        const node = page.locator(`[data-canvas-viewport]:visible [data-node-id="${clip.nodeId}"]`);
        await node.getByRole("button", { name: `播放 ${clip.title}`, exact: true }).click({ timeout: 15_000 });
        const video = node.locator("video");
        await video.waitFor({ timeout: 15_000 });
        await video.evaluate((element) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Reopened clip did not play")), 12_000);
            const check = () => {
                if (element.readyState >= 2 && element.currentTime > 0.2) {
                    clearTimeout(timer);
                    element.removeEventListener("timeupdate", check);
                    element.pause();
                    resolve();
                }
            };
            element.addEventListener("timeupdate", check);
            check();
        }));
        console.log("P4 canvas trim: opened from library, found the saved node and played it in an independent WebView profile");
    }, true);
    process.exit(0);
}

await withWorkspace(async (page, sendNativeClose, killGo, pid) => {
    await page.waitForFunction(() => Boolean(window.__TAURI__?.core), undefined, { timeout: 20_000 });
    assert.equal(await page.evaluate(() => window.__TAURI__.core.invoke("plugin:window|close").then(() => false, () => true)), true);
    const titleBar = page.locator(".desktop-title-bar");
    await titleBar.waitFor({ timeout: 20_000 });
    assert.equal(await titleBar.evaluate((element) => element.getBoundingClientRect().height), 32);
    const maximize = titleBar.getByRole("button", { name: "\u6700\u5927\u5316", exact: true });
    const restore = titleBar.getByRole("button", { name: "\u5411\u4e0b\u8fd8\u539f", exact: true });
    await maximize.click();
    await restore.waitFor({ timeout: 10_000 });
    await restore.click();
    await maximize.waitFor({ timeout: 10_000 });
    await titleBar.locator(".desktop-title-bar-title").dblclick();
    await restore.waitFor({ timeout: 10_000 });
    await restore.click();
    await maximize.waitFor({ timeout: 10_000 });
    console.log("Windows custom title bar: legacy height, maximize, restore and caption double click verified");
    if (verifyWindow || verifyDisplays) await exerciseNativeWindow(page, pid);
    if (verifyMinimize) {
        const { stdout: handle } = await exec("pwsh", ["-NoProfile", "-Command", `[Diagnostics.Process]::GetProcessById(${pid}).MainWindowHandle.ToInt64()`], { timeout: 8000, windowsHide: true });
        assert.match(handle.trim(), /^[1-9][0-9]*$/u, "fixture must have a main HWND before minimizing");
        await titleBar.getByRole("button", { name: "最小化", exact: true }).click();
        await exec("pwsh", ["-NoProfile", "-Command", [
            "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class WindowSmoke { [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr hwnd); [DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr hwnd, int command); }'",
            `$window = [IntPtr]${handle.trim()}`,
            "$until = [DateTime]::UtcNow.AddSeconds(4)",
            "while (![WindowSmoke]::IsIconic($window) -and [DateTime]::UtcNow -lt $until) { Start-Sleep -Milliseconds 50 }",
            "if (![WindowSmoke]::IsIconic($window)) { throw 'Fixture did not minimize' }",
            "if (![WindowSmoke]::ShowWindowAsync($window, 9)) { throw 'Could not restore fixture window' }",
        ].join("\n")], { timeout: 12_000, windowsHide: true });
        console.log("Windows custom title bar: native minimize state verified");
    }
    await page.evaluate(() => window.__TAURI__.core.invoke("set_workspace_theme", { theme: "light", startup: true }));
    assert.equal(await readFile(join(profile, "vetra-window-theme"), "utf8"), "light");
    await page.evaluate(() => window.__TAURI__.core.invoke("set_workspace_theme", { theme: "dark", startup: false }));
    projectId = await createCanvas(page);
    const search = page.getByRole("button", { name: "搜索画布节点", exact: true });
    await search.click();
    const searchDialog = page.getByRole("dialog", { name: "搜索画布节点" });
    await searchDialog.waitFor();
    await page.keyboard.press("Escape");
    await searchDialog.waitFor({ state: "hidden" });
    const more = page.getByRole("button", { name: "更多画布操作", exact: true });
    await more.click();
    for (const label of ["从 LibTV 导入画布", "从 TapNow 导入画布"]) {
        await page.getByRole("menuitem", { name: label }).waitFor();
    }
    await more.click();
    const openAssistant = page.getByRole("button", { name: "打开画布助手", exact: true });
    const closeAssistant = page.getByRole("button", { name: "关闭画布助手", exact: true });
    await closeAssistant.or(openAssistant).waitFor();
    const initiallyOpen = await closeAssistant.isVisible();
    if (initiallyOpen) await closeAssistant.click();
    await openAssistant.click();
    await closeAssistant.waitFor();
    await openAssistant.waitFor({ state: "hidden" });
    await closeAssistant.click();
    await openAssistant.waitFor();
    if (initiallyOpen) await openAssistant.click();
    console.log("P4 WebView2 canvas: search, LibTV/TapNow menu entries and assistant launcher verified");
    await exerciseRendererInput(page);
    if (verifyInput) await exercisePasteHandling(page);
    const canvasScreenshot = join(root, "tauri-canvas-titlebar.png");
    await page.screenshot({ path: canvasScreenshot });
    console.log(`Windows workspace screenshot: ${canvasScreenshot}`);
    const { resourceId, video, videoPath } = await exerciseMedia(page);
    if (verifyFullscreen) await exerciseFullscreen(page, resourceId);
    if (verifyMicrophone) await exerciseMicrophone(page);
    if (verifyMediaEdit) await exerciseMediaEdit(page, resourceId);
    if (process.env.VETRA_P4_LARGE_VIDEO) await exerciseLargeVideo(page, process.env.VETRA_P4_LARGE_VIDEO);
    if (!reveal || confirmBatch) await exerciseSave(page, pid, resourceId, video, videoPath);
    if (reveal) await exerciseReveal(page, resourceId, videoPath);
    const renameButton = page.getByRole("button", { name: "\u91cd\u547d\u540d\u753b\u5e03", exact: true });
    const titleInput = page.getByRole("textbox", { name: "\u753b\u5e03\u540d\u79f0", exact: true });
    if (verifyInput) await exerciseComposedTitle(page, renameButton, titleInput);
    await renameButton.click({ timeout: 15_000 });
    await titleInput.fill(title);
    const commitRoute = /\/api\/ops\/canvas\.document\.commit$/u;
    let rejected = 0;
    await page.route(commitRoute, async (route) => {
        if (route.request().postDataJSON()?.params?.document?.title !== title) return route.continue();
        rejected += 1;
        await route.fulfill({ status: 503, json: { code: 503, data: null, msg: "fixture unavailable", reason: "fixture_unavailable" } });
    });
    await titleBar.getByRole("button", { name: "\u5173\u95ed", exact: true }).click();
    const failed = page.getByRole("dialog", { name: "\u6709\u6539\u52a8\u5c1a\u672a\u786e\u8ba4\u4fdd\u5b58" });
    await failed.waitFor({ timeout: 15_000 });
    assert.ok(rejected > 0, "the close attempt did not submit the edited canvas");
    assert.equal((await readdir(runtimeDirectory)).filter((file) => file.endsWith(".json")).length, 1);
    await failed.getByRole("button", { name: "\u8fd4\u56de\u5de5\u4f5c\u533a" }).click();
    await failed.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: title, exact: true }).waitFor({ timeout: 10_000 });
    await page.unroute(commitRoute);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Debugger.enable");
    const paused = new Promise((resolve) => cdp.once("Debugger.paused", resolve));
    await cdp.send("Debugger.pause");
    await paused;
    try {
        sendNativeClose();
        await pause(13_000);
    } finally {
        await cdp.send("Debugger.resume");
        await cdp.detach();
    }
    const expired = page.getByRole("dialog", { name: "\u4fdd\u5b58\u786e\u8ba4\u8d85\u65f6" });
    await expired.waitFor({ timeout: 10_000 });
    assert.equal(await page.evaluate(async () => {
        const { close } = await window.__TAURI__.core.invoke("runtime_status");
        return window.__TAURI__.core.invoke("runtime_resolve_close", { ticket: close.ticket, decision: "saved" }).then(() => false, () => true);
    }), true, "host accepted a late save reply");
    await expired.getByRole("button", { name: "\u8fd4\u56de\u5de5\u4f5c\u533a" }).click();
    await expired.waitFor({ state: "hidden" });

    const { taskId, cursor, epoch, workspaceId, previousToken, previousUiToken } = await page.evaluate(async () => {
        const runtime = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const post = async (path, payload) => {
            const response = await fetch(runtime.baseURL + path, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Desktop-Token": runtime.launchToken, "X-vetra-UI-Bootstrap": runtime.uiBootstrapToken },
                body: JSON.stringify(payload),
            });
            const body = await response.json();
            if (!response.ok || body.code !== 0) throw new Error(`replay setup failed: ${response.status} ${body.reason ?? body.msg}`);
            return body.data;
        };
        const task = await post("/tasks", {
            type: "canvas_text", prompt: "fixture", model: "fixture-text",
            input: { replay: true, mode: "text", prompt: "fixture", config: { baseUrl: "https://fixture.invalid/v1", apiKey: "fixture-only", model: "fixture-text" } },
        });
        if (task.status !== "text_replay") throw new Error(`expected durable replay task, got ${task.status}`);
        const first = await post(`/tasks/${task.id}/text-deltas`, { content: "first" });
        const stream = await fetch(`${runtime.baseURL}/tasks/${task.id}/text-events`, {
            headers: { "X-Desktop-Token": runtime.launchToken }, signal: AbortSignal.timeout(8000),
        });
        if (!stream.ok || !stream.body) throw new Error(`initial replay failed: ${stream.status}`);
        const reader = stream.body.getReader();
        const decoder = new TextDecoder();
        let events = "";
        try {
            while (!events.includes('"content":"first"')) {
                const { done, value } = await reader.read();
                if (done) throw new Error("first delta missing");
                events += decoder.decode(value, { stream: true });
            }
            if (!events.includes(`id: ${first.sequence}\n`)) throw new Error("first SSE cursor differs from the saved sequence");
        } finally { await reader.cancel(); }
        await post(`/tasks/${task.id}/text-deltas`, { content: "second" });
        const assistant = await post("/assistant/ui-session", {});
        return { taskId: task.id, cursor: first.sequence, epoch: runtime.epoch, workspaceId: runtime.workspaceId, previousToken: runtime.launchToken, previousUiToken: assistant.token };
    });
    const reconnectNotice = page.getByText("\u6b63\u5728\u91cd\u8fde\u672c\u5730\u540e\u7aef", { exact: true });
    const noticed = reconnectNotice.waitFor({ timeout: 10_000 });
    const canvasEvents = page.waitForResponse(response => response.ok()
        && new URL(response.url()).pathname === `/api/canvas-projects/${encodeURIComponent(projectId)}/events`
        && response.request().headers()["x-desktop-token"] !== previousToken, { timeout: 25_000 });
    await killGo();
    await noticed;
    await page.waitForFunction(async (oldEpoch) => {
        const status = await window.__TAURI__.core.invoke("runtime_status");
        return status.state === "ready" && status.epoch === oldEpoch + 1;
    }, epoch, { timeout: 20_000, polling: 200 });
    await reconnectNotice.waitFor({ state: "hidden", timeout: 10_000 });
    await canvasEvents;
    await page.getByRole("button", { name: title, exact: true }).waitFor({ timeout: 10_000 });
    const resumed = await page.evaluate(async ({ taskId, cursor, workspaceId, previousUiToken }) => {
        const next = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const issued = await fetch(`${next.baseURL}/assistant/ui-session`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Desktop-Token": next.launchToken, "X-vetra-UI-Bootstrap": next.uiBootstrapToken },
            body: "{}",
        });
        const nextUi = await issued.json();
        const assistantSessionRotated = issued.ok && nextUi.code === 0 && nextUi.data?.bootstrap?.desktopShell === true
            && typeof nextUi.data.token === "string" && nextUi.data.token !== previousUiToken;
        const endpoint = `${next.baseURL}/tasks/${taskId}/text-events?after=${cursor}`;
        const response = await fetch(endpoint, { headers: { "X-Desktop-Token": next.launchToken }, signal: AbortSignal.timeout(8000) });
        if (!response.ok || !response.body) throw new Error(`replay reconnect failed: ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let events = "";
        try {
            while (!events.includes('"content":"second"')) {
                const { done, value } = await reader.read();
                if (done) break;
                events += decoder.decode(value, { stream: true });
            }
        } finally { await reader.cancel(); }
        return { sameWorkspace: next.workspaceId === workspaceId, assistantSessionRotated, endpoint, events };
    }, { taskId, cursor, workspaceId, previousUiToken });
    assert.equal(resumed.sameWorkspace, true);
    assert.equal(resumed.assistantSessionRotated, true);
    const old = await fetch(resumed.endpoint, { headers: { "X-Desktop-Token": previousToken, Origin: "http://tauri.localhost" }, signal: AbortSignal.timeout(3000) });
    assert.equal(old.status, 403);
    assert.match(resumed.events, /"content":"second"/u);
    assert.doesNotMatch(resumed.events, /"content":"first"/u);

    const finalTitle = `${title} final`;
    await renameButton.click();
    await titleInput.fill(finalTitle);
    const saving = page.waitForResponse((item) => item.request().method() === "POST"
        && new URL(item.url()).pathname === "/api/ops/canvas.document.commit"
        && item.request().postDataJSON()?.params?.document?.title === finalTitle, { timeout: 15_000 });
    sendNativeClose();
    const receipt = await (await saving).json();
    assert.deepEqual({ code: receipt.code, reason: receipt.reason }, { code: 0, reason: undefined });
    assert.equal(receipt.data.result.canvasId, projectId);
    return true;
});

// Reopen with no browser cache; the workspace itself is kept intact.
await mkdir(join(root, "webview-fresh"));
await withWorkspace(async (page) => {
    await page.evaluate(() => { location.hash = "/canvas"; });
    await page.getByRole("button", { name: `\u6253\u5f00\u753b\u5e03 ${title} final`, exact: true }).waitFor({ timeout: 30_000 });
    const persistedTitle = await page.evaluate(async (id) => {
        const runtime = await window.__TAURI__.core.invoke("runtime_bootstrap");
        const response = await fetch(`${runtime.baseURL}/canvas-projects/${encodeURIComponent(id)}`, {
            headers: { "X-Desktop-Token": runtime.launchToken },
        });
        return (await response.json()).data.project.title;
    }, projectId);
    assert.equal(persistedTitle, `${title} final`);

    const readRuntime = () => page.evaluate(() => window.__TAURI__.core.invoke("runtime_bootstrap"));
    const before = await readRuntime();
    await page.evaluate(() => { location.hash = "/settings?section=storage"; });
    const panel = page.getByRole("region", { name: "本地存储" });
    const directory = panel.getByRole("textbox", { name: "新存储目录" });
    const migrate = panel.locator(".storage-directory-actions button").last();
    const sources = join(root, "storage-targets");
    const nonempty = join(sources, "not empty");
    const destination = join(sources, "migrated workspace");
    await mkdir(nonempty);
    await writeFile(join(nonempty, "keep.txt"), "unrelated bytes");
    await panel.getByText(`当前目录：${workspace}`, { exact: true }).waitFor();
    const references = page.getByRole("region", { name: "参考素材对象存储" });
    const secret = "synthetic-workspace-smoke-secret";
    await references.getByRole("textbox", { name: "Access Key ID", exact: true }).fill("synthetic-workspace-smoke");
    await references.getByLabel("Secret Access Key", { exact: true }).fill(secret);
    await references.getByRole("button", { name: "保存对象存储配置", exact: true }).click();
    await references.getByPlaceholder("已保存，留空保持").waitFor();
    assert.equal((await readFile(join(workspace, "reference-storage.json"), "utf8")).includes(secret), false);
    console.log("P4 WebView2 reference storage: existing panel saved fixture credential without plaintext on disk");
    await directory.fill(nonempty);
    await migrate.click();
    await panel.getByText("请选择空文件夹，避免覆盖已有文件", { exact: true }).waitFor();
    assert.equal(await readFile(join(nonempty, "keep.txt"), "utf8"), "unrelated bytes");
    assert.equal((await readRuntime()).epoch, before.epoch);

    const lockedPath = join(workspace, "locked-fixture.txt");
    await writeFile(lockedPath, "locked fixture");
    const locked = spawn("pwsh", ["-NoProfile", "-Command", "& { $f = [IO.File]::Open($env:VETRA_LOCK_FIXTURE, 'Open', 'Read', 'None'); try { [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() } }"], {
        env: { ...process.env, VETRA_LOCK_FIXTURE: lockedPath }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    const released = new Promise((resolve) => locked.once("exit", resolve));
    try {
        await new Promise((resolve, reject) => {
            locked.stdout.once("data", (chunk) => String(chunk).trim() === "locked" ? resolve() : reject(new Error("fixture lock not acquired")));
            locked.once("error", reject);
            locked.once("exit", () => reject(new Error("fixture lock helper exited early")));
        });
        await directory.fill(destination);
        assert.equal(await directory.inputValue(), destination);
        await migrate.click();
        await panel.getByText("迁移未完成，已恢复原工作区，存储目录未更改。请查看错误详情", { exact: true }).waitFor({ timeout: 30_000 });
        assert.match(await panel.getByText("错误详情", { exact: true }).locator("..").textContent(), /locked-fixture\.txt/u);
        const rollback = await readRuntime();
        assert.equal(rollback.workspaceId, before.workspaceId);
        assert.ok(rollback.epoch > before.epoch);
        assert.notEqual(rollback.launchToken, before.launchToken);
        await assert.rejects(readFile(join(workspace, "storage-location.json")), { code: "ENOENT" });
    } finally {
        locked.stdin.end("release\n");
        await released;
    }
    await unlink(lockedPath);
    await writeFile(join(workspace, "migration-fixture.txt"), "migrate these bytes");
    await pause(400); // Let the renderer install the rollback runtime epoch before retrying.
    await migrate.click();
    await panel.getByText(`当前目录：${destination}`, { exact: true }).waitFor({ timeout: 40_000 });
    const after = await readRuntime();
    assert.equal(after.workspaceId, before.workspaceId);
    await page.screenshot({ path: join(root, "tauri-storage-migrated.png") });
    assert.equal(await readFile(join(destination, "migration-fixture.txt"), "utf8"), "migrate these bytes");
    assert.equal(JSON.parse(await readFile(join(workspace, "storage-location.json"), "utf8")).dataDir, destination);
    const clear = panel.getByRole("button", { name: "清理原目录，释放磁盘空间" });
    await clear.click();
    const confirmation = page.getByRole("dialog").filter({ hasText: "清理原目录" });
    await confirmation.getByRole("button", { name: "取消", exact: true }).click();
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(await readFile(join(workspace, "migration-fixture.txt"), "utf8"), "migrate these bytes");
    await clear.click();
    await confirmation.getByRole("button", { name: "确认并清理", exact: true }).click();
    await clear.waitFor({ state: "hidden", timeout: 30_000 });
    await assert.rejects(readFile(join(workspace, "migration-fixture.txt")), { code: "ENOENT" });
    assert.equal(await readFile(join(destination, "migration-fixture.txt"), "utf8"), "migrate these bytes");
}, true);

await withWorkspace(async (page) => {
    await page.evaluate(() => { location.hash = "/canvas"; });
    await page.getByRole("button", { name: `打开画布 ${title} final`, exact: true }).waitFor({ timeout: 30_000 });
    await page.evaluate(() => { location.hash = "/settings?section=storage"; });
    await page.getByText(`当前目录：${join(root, "storage-targets", "migrated workspace")}`, { exact: true }).waitFor();
    await page.getByRole("region", { name: "参考素材对象存储" }).getByPlaceholder("已保存，留空保持").waitFor();
}, true);

console.log("PASS: Windows Tauri recovered Go, saved on native close, migrated storage with rollback and confirmed cleanup, and reopened the relocated workspace");
