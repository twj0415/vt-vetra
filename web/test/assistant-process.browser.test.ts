import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser, server: ReturnType<typeof Bun.serve>, script: string;

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: ["process-harness"], target: "browser", define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"', __VETRA_HEAVY_MEDIA_ENABLED__: "false" }, plugins: [{ name: "process-fixture", setup(builder) {
        builder.onResolve({ filter: /^process-harness$/ }, () => ({ path: "fixture", namespace: "fixture" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "tsx", resolveDir: import.meta.dir, contents: `
            import { createRoot } from 'react-dom/client';
            import { useState } from 'react';
            import { AssistantProcess } from '@/components/assistant/assistant-process';
            import '@/pages/canvas/canvas-assistant-sidebar.css';
            const fixture = window.fixture;
            function Harness() {
                const [running, setRunning] = useState(Boolean(fixture.running));
                const [writing, setWriting] = useState(false);
                const parts = fixture.parts ?? [
                    { type: 'tool', id: 'skill', toolCallId: 'skill', toolName: 'skill_load', subject: '《镜头语言》', state: 'completed' },
                    { type: 'thinking', id: 'private', text: 'The user asked for a private internal reasoning trace.' },
                    { type: 'tool', id: 'read', toolCallId: 'read', toolName: 'document_read', subject: '《场景资料》', state: 'completed' },
                    { type: 'tool', id: 'edit', toolCallId: 'edit', toolName: 'canvas_nodes_create', subject: '3 个节点', state: running ? 'running' : 'completed' },
                ];
                return <main style={{ maxWidth: 680, margin: '40px auto', padding: 16 }}>
                    <h1 style={{ fontSize: 18, marginBottom: 24 }}>创作助手</h1>
                    <div className={fixture.canvas ? 'canvas-assistant-log' : ''} style={{maxHeight: 360}}>
                        <div className={fixture.canvas ? 'canvas-assistant-turn' : ''}>
                            <AssistantProcess canvas={fixture.canvas} animateExit={!fixture.canvas} parts={writing ? [...parts, { type: 'text', id: 'reply', text: '正在输出的回复' }] : parts} plan={fixture.plan} startedAt={fixture.startedAt} completedAt={fixture.completedAt} waitingForAnswer={fixture.waiting} running={running} />
                        </div>
                    </div>
                    <p>这是正文，保留完整的创作结果。</p>
                    <button onClick={() => setWriting(true)}>开始写回复</button>
                    <button onClick={() => setRunning(false)}>结束本轮</button>
                </main>;
            }
            createRoot(document.getElementById('root')).render(<Harness />);
        ` }));
    } }] });
    if (!build.success) throw Error(build.logs.join("\n"));
    script = await build.outputs.find(file => file.path.endsWith(".js"))!.text();
    const css = await productCss() + (await Promise.all(build.outputs.filter(file => file.path.endsWith(".css")).map(file => file.text()))).join("\n");
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
        return new Response(`<html><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><body class="app-user-workspace" style="background:var(--user-page-bg);color:var(--user-ink)"><div id="root"></div></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

async function open(fixture: Record<string, unknown> = {}, width = 960) {
    const page = await browser.newPage({ viewport: { width, height: 760 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    await page.goto(String(server.url));
    await page.evaluate(value => { (window as any).fixture = value; }, fixture);
    await page.addScriptTag({ content: script });
    return page;
}

test("only readable actions are shown, with one disclosure and responsive layout", async () => {
    for (const width of [375, 960]) {
        const page = await open({ running: true }, width);
        try {
            const head = page.locator(".assistant-process-head");
            expect(await head.getAttribute("aria-expanded")).toBe("true");
            expect(await page.locator(".assistant-process-head").count()).toBe(1);
            expect(await page.locator(".assistant-process-thinking-toggle").count()).toBe(0);
            expect(await page.locator(".assistant-process").innerText()).not.toContain("The user asked");
            expect(await page.locator(".assistant-process").innerText()).toContain("读取技能镜头语言");
            expect(await page.locator(".assistant-process").innerText()).toContain("正在添加 3 个节点");
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            await page.getByRole("button", { name: "结束本轮" }).click();
            expect(await head.getAttribute("aria-expanded")).toBe("false");
            expect(await head.innerText()).toContain("已完成");
            expect(await head.locator(".assistant-process-head-icon .lucide-brain").isVisible()).toBe(true);
        } finally { await page.close(); }
    }
});

test("creation keeps the user's disclosure choice while writing and after completion", async () => {
    for (const expanded of [true, false]) {
        const page = await open({ running: true });
        try {
            const head = page.locator(".assistant-process-head");
            await head.click();
            if (expanded) await head.press("Enter");
            expect(await head.getAttribute("aria-expanded")).toBe(String(expanded));
            await page.getByRole("button", { name: "开始写回复" }).click();
            expect(await head.getAttribute("aria-expanded")).toBe(String(expanded));
            await page.getByRole("button", { name: "结束本轮" }).click();
            expect(await head.innerText()).toContain("已完成");
            expect(await head.getAttribute("aria-expanded")).toBe(String(expanded));
        } finally { await page.close(); }
    }
});

test("canvas collapses on completion and lets the reader reopen the plan and actions", async () => {
    const page = await open({ canvas: true, running: true, plan: [{ id: "one", title: "核对素材", status: "completed" }],
        startedAt: "2026-10-08T00:00:00Z", completedAt: "2026-10-08T00:01:28Z" }, 320);
    try {
        const head = page.locator(".assistant-process-head");
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        await head.click();
        expect(await head.getAttribute("aria-expanded")).toBe("true");
        await page.getByRole("button", { name: "结束本轮" }).click();
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        expect(await head.innerText()).toContain("已完成 1 个步骤");
        expect(await head.innerText()).toContain("耗时 1 分 28 秒");
        expect(await head.locator(".assistant-process-head-icon .lucide-check").isVisible()).toBe(true);
        await head.press("Enter");
        expect(await head.getAttribute("aria-expanded")).toBe("true");
        expect(await page.getByRole("list", { name: "任务步骤" }).getByText("核对素材", { exact: false }).isVisible()).toBe(true);
        expect(await page.getByRole("list", { name: "执行记录" }).isVisible()).toBe(true);
        expect(await page.locator(".assistant-process").innerText()).not.toMatch(/任务步骤|思考过程/);
        expect(await page.locator(".assistant-process-steps").count()).toBe(1);
        expect(await page.locator(".assistant-process").innerText()).not.toContain("private internal");
    } finally { await page.close(); }
});

test("long canvas detail scrolls with the conversation in both themes", async () => {
    const parts = Array.from({ length: 50 }, (_, index) => ({ type: "tool", id: String(index), toolCallId: String(index),
        toolName: index % 2 ? "canvas_get" : "canvas_node_update", state: "completed" }));
    const page = await open({ canvas: true, running: true, parts, startedAt: new Date(Date.now() - 88000).toISOString(), plan: [
        { id: "read", title: "核对素材", status: "completed" }, { id: "edit", title: "整理分镜并重新核对现有视频提示词和参考素材", status: "in_progress" },
    ] }, 320);
    try {
        const head = page.locator(".assistant-process-head");
        expect(await head.innerText()).toContain("正在整理分镜");
        expect(await page.getByRole("progressbar").count()).toBe(0);
        expect(await head.innerText()).not.toContain("1/2");
        expect(await page.locator(".assistant-process").evaluate(node => node.getBoundingClientRect().height)).toBe(24);
        expect(await head.locator(".assistant-process-label").evaluate(node => getComputedStyle(node).fontSize)).toBe("12px");
        expect(await head.locator(".assistant-process-meta").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        expect(await page.locator(".assistant-process-tool-row").count()).toBe(0);
        await head.press("Enter");
        await page.locator(".assistant-process-tool-row").first().waitFor();
        const plan = page.getByRole("list", { name: "任务步骤" });
        expect(await plan.locator('[aria-current="step"]').innerText()).toContain("整理分镜");
        expect(await plan.locator('[aria-current="step"] svg').evaluate(icon => getComputedStyle(icon).animationName)).toBe("none");
        expect(await plan.getByRole("checkbox").count()).toBe(0);
        await page.waitForFunction(() => {
            const log = document.querySelector(".canvas-assistant-log")!;
            return log.scrollHeight > log.clientHeight;
        });
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            expect(await plan.evaluate(node => getComputedStyle(node).borderTopWidth)).toBe("0px");
            expect(await plan.locator('[aria-current="step"]').evaluate(node => getComputedStyle(node).fontWeight)).toBe("400");
            expect(await plan.evaluate(node => getComputedStyle(node, "::before").content)).toBe("none");
            expect(await page.getByRole("list", { name: "执行记录" }).evaluate(node => getComputedStyle(node, "::before").content)).toBe("none");
            expect(await page.locator(".assistant-process-tool-row").first().evaluate(node => getComputedStyle(node).fontSize)).toBe("11px");
            expect(await page.locator(".assistant-process-body").evaluate(node => getComputedStyle(node).overflowY)).toBe("visible");
            const log = page.locator(".canvas-assistant-log");
            expect(await log.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
            expect(await log.evaluate(node => { node.scrollTop = 40; return node.scrollTop; })).toBeGreaterThan(0);
        }
    } finally { await page.close(); }
});

test("plan fallback uses one unlabeled timeline when there are no tool events", async () => {
    const page = await open({ parts: [], plan: [
        { id: "one", title: "查找技能", status: "completed" },
        { id: "two", title: "整理画面", status: "in_progress" },
    ] });
    try {
        expect(await page.locator(".assistant-process-section-label").count()).toBe(0);
        expect(await page.locator(".assistant-process-steps").count()).toBe(1);
        expect(await page.locator(".assistant-process-row").count()).toBe(2);
    } finally { await page.close(); }
    const simple = await open({ parts: [] });
    try { expect(await simple.locator(".assistant-process").count()).toBe(0); }
    finally { await simple.close(); }
});

test("failure and unanswered questions remain visible", async () => {
    const page = await open({ waiting: true, parts: [{ type: "tool", id: "fail", toolCallId: "fail", toolName: "document_read", state: "failed" }] });
    try {
        expect(await page.getByText("请在下方回答问题，确认后继续。", { exact: true }).isVisible()).toBe(true);
        // 失败不再在顶部另写一行总结；展开后失败的那一步标红。
        expect(await page.getByText("项操作失败", { exact: false }).count()).toBe(0);
        await page.locator(".assistant-process-head").click();
        expect(await page.locator('.assistant-process-tool-row[data-state="failed"]').isVisible()).toBe(true);
    } finally { await page.close(); }
});
