import { expect, test } from "bun:test";
import { applySkinTheme, DEFAULT_CLASSIC_SKIN, skinCSSVariables } from "../src/lib/skin-themes";
import { getAntThemeConfig, getWorkspaceAntThemeConfig } from "../src/lib/app-theme";

test("custom skins map workspace tokens and clear them when returning to classic", () => {
    const skin = structuredClone(DEFAULT_CLASSIC_SKIN);
    skin.id = "workspace-test";
    skin.tokens.light.canvas = "#101112";
    skin.tokens.light.surface = "#202122";
    skin.tokens.light.primary = "#303132";
    skin.tokens.components.controlHeightSmall = 28;
    skin.tokens.components.inputRadius = 7;

    const variables = skinCSSVariables(skin, "light");
    expect(variables["--user-page-bg"]).toBe("#101112");
    expect(variables["--user-sidebar-bg"]).toBe("#202122");
    expect(variables["--user-action-bg"]).toBe("#303132");
    for (const theme of [getAntThemeConfig(false, skin), getWorkspaceAntThemeConfig(skin)]) {
        expect(variables["--user-control-height-sm"]).toBe(`${theme.token?.controlHeightSM}px`);
        expect(variables["--user-radius-control"]).toBe(`${theme.components?.Input?.borderRadius}px`);
    }

    const values = new Map<string, string>();
    const root = {
        style: {
            setProperty: (name: string, value: string) => values.set(name, value),
            removeProperty: (name: string) => values.delete(name),
        },
        dataset: {} as Record<string, string>,
    };
    const targetDocument = { documentElement: root } as unknown as Document;

    applySkinTheme(skin, "light", targetDocument);
    expect(values.get("--user-page-bg")).toBe("#101112");
    expect(values.get("--user-sidebar-bg")).toBe("#202122");
    expect(values.get("--user-action-bg")).toBe("#303132");

    applySkinTheme(DEFAULT_CLASSIC_SKIN, "light", targetDocument);
    expect(values.size).toBe(0);
    expect(root.dataset.skin).toBe("classic");
});

test("classic workspace sidebar follows the neutral navigation layer", () => {
    expect(skinCSSVariables(DEFAULT_CLASSIC_SKIN, "light")["--user-sidebar-bg"]).toBe(DEFAULT_CLASSIC_SKIN.tokens.light.surfaceSubtle);
    expect(skinCSSVariables(DEFAULT_CLASSIC_SKIN, "dark")["--user-sidebar-bg"]).toBe(DEFAULT_CLASSIC_SKIN.tokens.dark.surface);
});
