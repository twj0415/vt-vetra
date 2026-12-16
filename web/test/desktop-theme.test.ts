import { afterEach, expect, test } from "bun:test";

import { syncDesktopWindowTheme } from "../src/services/desktop-theme";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
});

test("native window follows light, dark, and returning light themes", () => {
    const calls: unknown[] = [];
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
            location: new URL("http://tauri.localhost/index.html"),
            __TAURI__: { core: { invoke: async (command: string, args: unknown) => { calls.push({ command, args }); } } },
        },
    });

    syncDesktopWindowTheme("light");
    syncDesktopWindowTheme("dark");
    syncDesktopWindowTheme("light");
    expect(calls).toEqual(["light", "dark", "light"].map(theme => ({ command: "set_workspace_theme", args: { theme, startup: false } })));
});

test("browser and non-window environments need no native runtime", () => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: new URL("https://vetra.test/") } });
    expect(() => syncDesktopWindowTheme("light")).not.toThrow();
    Reflect.deleteProperty(globalThis, "window");
    expect(() => syncDesktopWindowTheme("dark")).not.toThrow();
});
