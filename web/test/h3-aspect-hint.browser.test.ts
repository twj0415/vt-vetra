import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const errors: string[] = [];

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/h3-aspect-hint-harness.tsx"], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "source", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    // Use the same PostCSS plugin as Vite, compiling current source rather than stale dist assets.
    const cssPath = import.meta.dir + "/../src/styles/globals.css";
    const css = (await postcss([tailwind({ base: import.meta.dir + "/.." })]).process(readFileSync(cssPath, "utf8"), { from: cssPath })).css
        + readFileSync(import.meta.dir + "/../src/styles/vetra-local-overrides.css", "utf8")
        + readFileSync(import.meta.dir + "/../src/styles/workspace-product.css", "utf8")
        + await build.outputs.find((output) => output.path.endsWith(".css"))!.text();
    server = Bun.serve({ port: 0, fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (url.pathname === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (url.pathname.startsWith("/api/")) return Response.json({ code: 0, data: {}, msg: "ok" });
        const dark = url.searchParams.get("theme") === "dark";
        return new Response(`<html class="${dark ? "dark" : ""}"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><body class="app-product-overlays"><div id="root" class="app-product-workspace"></div><script type="module" src="/harness.js"></script></body></html>`, { headers: { "Content-Type": "text/html" } });
    } });
    if (!(await fetch(`${server.url}harness.css`)).ok) throw new Error("Product CSS failed to load");
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);

afterAll(async () => { server?.stop(true); await browser?.close(); }, 30000);

async function open(width = 1280, dark = false) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.url.toString() + (dark ? "?theme=dark" : ""));
    await page.getByRole("button", { name: /高级设置：.*随首帧图片/ }).waitFor();
    return page;
}

async function assertLocked(page: Page, frame = "首帧", savedSize = "9:16") {
    await page.getByRole("button", { name: new RegExp(`高级设置：.*随${frame}图片`) }).click();
    const panel = page.locator(".canvas-image-settings-popover");
    const help = `视频比例由${frame}图片决定。需要其他比例时，请先裁切或扩图，再生成视频。`;
    await panel.getByText(help, { exact: true }).waitFor();
    expect(await panel.getByRole("button", { name: "9:16", exact: true }).count()).toBe(0);
    expect(await panel.getByText(/^W\s/).count()).toBe(0);
    expect(await page.getByTestId("saved-size").textContent()).toBe(savedSize);
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await panel.evaluate((element) => getComputedStyle(element).getPropertyValue("--fs-label").trim())).toBe("11px");
}

async function closePanel(page: Page) {
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "视频设置" }).waitFor({ state: "hidden" });
}

async function assertCharacterWarning(page: Page) {
    await page.getByRole("button", { name: /高级设置：.*16:9/ }).click();
    const panel = page.locator(".canvas-image-settings-popover");
    await panel.getByText("角色卡带参考图时，不能与指定的首尾帧同时使用。请移除角色卡，或取消首尾帧指定后再生成。", { exact: true }).waitFor();
    expect(await panel.getByRole("button", { name: "9:16", exact: true }).isVisible()).toBe(true);
}

test("Metaso H3 keeps optional controls collapsed and limits 2K to 15 seconds", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    try {
        await page.goto(`${server.url}?theme=dark&metaso=1`);
        const trigger = page.getByRole("button", { name: /高级设置：.*768P/ });
        await trigger.click();
        const panel = page.getByRole("dialog", { name: "视频设置" });
        await panel.getByRole("button", { name: "自适应" }).click();
        expect(await panel.locator("details[open]").count()).toBe(0);
        expect(await panel.evaluate(element => element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth)).toBe(true);
        if (process.env.VETRA_UI_EVIDENCE_DIR) {
            mkdirSync(process.env.VETRA_UI_EVIDENCE_DIR, { recursive: true });
            await panel.screenshot({ path: `${process.env.VETRA_UI_EVIDENCE_DIR}/metaso-h3.png` });
        }
        await panel.getByRole("group", { name: "生成音频" }).getByRole("button", { name: "关闭" }).click();
        const seconds = panel.getByRole("spinbutton", { name: "视频时长（秒）" });
        await seconds.fill("30");
        await seconds.press("Enter");
        const warning = panel.getByText("超过 15 秒，视频积分翻倍。", { exact: true });
        await warning.waitFor();
        expect(await warning.evaluate(element => element.closest(".generation-heading")?.querySelector("input")?.value)).toBe("30");
        if (process.env.VETRA_UI_EVIDENCE_DIR) {
            await panel.screenshot({ path: `${process.env.VETRA_UI_EVIDENCE_DIR}/metaso-h3-duration.png` });
        }
        await panel.getByRole("button", { name: "2K", exact: true }).click();
        expect(await seconds.inputValue()).toBe("15");
        expect(await warning.isVisible()).toBe(false);
        expect(await panel.getByRole("slider").getAttribute("max")).toBe("15");
        await panel.getByRole("slider").press("ArrowLeft");
        expect(await seconds.inputValue()).toBe("14");
        await panel.locator("summary").first().click();
        expect(await panel.getByText(/提示词增强|预览增强词|秘塔素材 ID|优先通道|预估积分|回调地址|随机种子/).count()).toBe(0);
        expect(await panel.getByText("提取尾帧", { exact: true }).isVisible()).toBe(true);
        await panel.getByRole("button", { name: "原任务升级 2K" }).click();
        expect(await panel.getByRole("textbox", { name: "原 768P 任务 ID" }).isVisible()).toBe(true);
        await panel.getByRole("button", { name: "生成视频", exact: true }).click();
        await closePanel(page);
        expect(await page.getByRole("button", { name: /高级设置：.*2K.*自适应.*14s.*静音/ }).isVisible()).toBe(true);
    } finally { await page.close(); }
}, 30000);

test("actual prompt panel follows explicit frames and preserves the selected ratio", async () => {
    const page = await open();
    try {
        await assertLocked(page);
        await closePanel(page);
        await page.getByRole("button", { name: "只用尾帧", exact: true }).click();
        await assertLocked(page, "尾帧");
        await closePanel(page);
        await page.getByRole("button", { name: "首尾帧", exact: true }).click();
        await assertLocked(page);
        await closePanel(page);
        await page.getByRole("button", { name: "断开图片", exact: true }).click();
        await page.getByRole("button", { name: /高级设置：.*9:16/ }).click();
        await page.locator(".canvas-image-settings-popover").getByRole("button", { name: "16:9", exact: true }).click();
        expect(await page.getByTestId("saved-size").textContent()).toBe("16:9");
        await closePanel(page);
        await page.getByRole("button", { name: "接入图片", exact: true }).click();
        for (const model of ["minimax-h3", "minimax-h3-max", "minimax-h3-max-turbo"]) {
            await page.getByRole("button", { name: model, exact: true }).click();
            await assertLocked(page, "首帧", "16:9");
            await closePanel(page);
        }
        await page.getByRole("button", { name: "加入角色卡", exact: true }).click();
        await assertCharacterWarning(page);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30000);

test("keyframe explanation fits light desktop and dark 390px panels", async () => {
    for (const [width, dark] of [[1280, false], [390, true]] as const) {
        const page = await open(width, dark);
        try {
            await assertLocked(page);
            expect(await page.getByText("视频比例由首帧图片决定。需要其他比例时，请先裁切或扩图，再生成视频。", { exact: true }).evaluate((element) => getComputedStyle(element).fontSize)).toBe("12px");
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
            if (process.env.VETRA_UI_EVIDENCE_DIR) {
                mkdirSync(process.env.VETRA_UI_EVIDENCE_DIR, { recursive: true });
                await page.locator(".canvas-image-settings-popover").screenshot({ path: `${process.env.VETRA_UI_EVIDENCE_DIR}/h3-aspect-${dark ? "dark-390" : "light-desktop"}.png` });
            }
            expect(errors).toEqual([]);
        } finally { await page.close(); }
    }
}, 30000);

test("reference mode stays editable and Styles uses explicit native frame roles", async () => {
    const page = await open();
    try {
        await page.getByRole("button", { name: "普通参考", exact: true }).click();
        await page.getByRole("button", { name: /高级设置：.*9:16/ }).click();
        const panel = page.locator(".canvas-image-settings-popover");
        await panel.getByRole("button", { name: "16:9", exact: true }).click();
        expect(await page.getByTestId("saved-size").textContent()).toBe("16:9");
        await closePanel(page);
        await page.getByRole("button", { name: "仅角色卡", exact: true }).click();
        await page.getByRole("button", { name: /高级设置：.*16:9/ }).click();
        await panel.getByText("普通参考生成使用所选比例；指定首尾帧后，视频比例随对应图片。", { exact: true }).waitFor();
        await closePanel(page);
        await page.getByRole("button", { name: "断开图片", exact: true }).click();
        await page.getByRole("button", { name: "接入图片", exact: true }).click();
        await page.getByRole("button", { name: "H3 手绘", exact: true }).click();
        await assertLocked(page, "首帧", "16:9");
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30000);
