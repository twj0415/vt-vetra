import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { APP_EVENTS } from "../src/constants/events";

test("unchanged activity polls leave the canvas idle and React timings are released on task updates", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-idle-harness.tsx"],
        target: "browser",
        define: {
            "process.env.NODE_ENV": '"development"',
            "import.meta.env.DEV": "true",
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
        },
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        const task = { id: "test", projectId: "idle", status: "running" };
        let active = false;
        await page.route("http://canvas.test/", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
        await page.route("http://canvas.test/api/tasks?*", route => route.fulfill({ json: { code: 0, data: active ? [task] : [], msg: "ok" } }));
        await page.goto("http://canvas.test/");
        await page.addScriptTag({ content: await build.outputs[0].text(), type: "module" });
        const output = page.locator("output");
        await page.locator('output[data-renders="2"]').waitFor();
        const poll = await page.waitForResponse(response => response.url().includes("/api/tasks?"));
        await poll.finished();

        active = true;
        await page.evaluate(({ name, task }) => window.dispatchEvent(new CustomEvent(name, { detail: { task } })), { name: APP_EVENTS.taskCreated, task });
        await page.locator("output:text-is('1')").waitFor();
        expect(await output.getAttribute("data-renders")).toBe("3");
        active = false;
        await page.locator("output:text-is('0')").waitFor();
        expect(await output.getAttribute("data-renders")).toBe("4");
        await page.waitForFunction(() => performance.getEntriesByType("measure").length === 1);
        expect(await page.evaluate(() => performance.getEntriesByType("measure").map(entry => entry.name))).toEqual(["workspace-start"]);
    } finally {
        await browser.close();
    }
}, 45_000);
