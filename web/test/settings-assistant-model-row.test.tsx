import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import { ModelDefaultGrid } from "@/pages/settings/model-default-grid";
import { createModelChannel, defaultConfig, normalizeConfigSnapshot, type AiConfig } from "@/stores/use-config-store";

function configWithTextChannel(overrides: Partial<AiConfig> = {}): AiConfig {
    const channels = [
        createModelChannel({
            id: "a",
            name: "本地渠道",
            models: ["chat-1", "chat-2"],
            modelProfiles: [
                { model: "chat-1", capability: "text", protocol: "chat-completion" },
                { model: "chat-2", capability: "text", protocol: "claude-api" },
            ],
        }),
    ];
    return normalizeConfigSnapshot({ config: { ...defaultConfig, channels, textModel: "a::chat-1", ...overrides } }).config;
}

function renderGrid(config: AiConfig) {
    return renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
        <ModelDefaultGrid config={config} onChange={() => {}} />
    </QueryClientProvider>);
}

function assistantSelection(config: AiConfig) {
    const markup = renderGrid(config);
    const start = markup.indexOf('id="default-assistant-title"');
    const end = markup.indexOf('id="default-audio-title"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return markup.slice(start, end).match(/class="ant-select-content[^"]*" title="([^"]*)"/)?.[1];
}

describe("模型配置页的助手模型一行", () => {
    test("排在默认文本模型之后、默认音频模型之前", () => {
        const markup = renderGrid(configWithTextChannel());
        const textIndex = markup.indexOf("默认文本模型");
        const assistantIndex = markup.indexOf("助手模型");
        const audioIndex = markup.indexOf("默认音频模型");
        expect(textIndex).toBeGreaterThan(-1);
        expect(assistantIndex).toBeGreaterThan(textIndex);
        expect(audioIndex).toBeGreaterThan(assistantIndex);
    });

    test("默认显示实际模型，并提供可访问的助手模型选择框", () => {
        const markup = renderGrid(configWithTextChannel());
        expect(markup).toContain("默认 · chat-1 · 本地渠道");
        expect(markup).toContain('aria-label="助手模型"');
        expect(markup).toContain("chat-1");
    });

    test("助手模型为空时显示生效的默认文本模型，手动选择优先", () => {
        expect(assistantSelection(configWithTextChannel())).toBe("默认 · chat-1 · 本地渠道");
        expect(assistantSelection(configWithTextChannel({ assistantModel: "a::chat-2" }))).toBe("chat-2 · 本地渠道");
        // 失效的显式选择不能悄悄改用默认模型。
        expect(assistantSelection(configWithTextChannel({ assistantModel: "gone::chat-1" }))).toBeUndefined();
        const unavailable = renderGrid(configWithTextChannel({ assistantModel: "gone::chat-1" }));
        expect(unavailable).toContain("已选模型不可用，请重新选择");
    });

    test("首次没有模型时五行统一显示空态，不显示默认模型不可用", () => {
        const markup = renderGrid(defaultConfig);
        expect(assistantSelection(defaultConfig)).toBeUndefined();
        expect(markup.match(/暂无可用模型/g)).toHaveLength(5);
        expect(markup).not.toContain("跟随默认文本模型");
        expect(markup).not.toContain("默认文本模型不可用");
    });

    test("有模型但未选默认值时提示选择，显式助手选择仍正常显示", () => {
        const config = { ...configWithTextChannel(), textModel: "", assistantModel: "" };
        const markup = renderGrid(config);
        expect(assistantSelection(config)).toBeUndefined();
        expect(markup).toContain("请选择模型");
        expect(assistantSelection({ ...config, assistantModel: "a::chat-2" })).toBe("chat-2 · 本地渠道");
    });
});
