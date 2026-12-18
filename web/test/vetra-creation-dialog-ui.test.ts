import { expect, test } from "bun:test";
const page = await Bun.file(new URL("../src/pages/create/index.tsx", import.meta.url)).text();
const composer = await Bun.file(new URL("../src/components/assistant/assistant-composer.tsx", import.meta.url)).text();
const controls = await Bun.file(new URL("../src/pages/create/creation-mode-controls.tsx", import.meta.url)).text();
const tabs = await Bun.file(new URL("../src/components/creation/creation-mode-tabs.tsx", import.meta.url)).text();
const attachments = await Bun.file(new URL("../src/pages/create/creation-input-attachments.tsx", import.meta.url)).text();

test("创作模式共用输入框，媒体参数由底部摘要展开", () => {
    expect(page).toContain("<AssistantComposer");
    expect(page).toContain("useAssistantSession(scope)");
    // 模式是贴在输入框左上角的标签页，不再放在底栏里。
    expect(page).toContain("<CreationModeTabs");
    expect(tabs).toContain('role="tablist"');
    expect(page).toContain("<CreationMediaControls");
    expect(controls).toContain('placement="topLeft"');
    expect(controls).toContain("creation-parameter-trigger");
    expect(controls).toContain('className="creation-parameter-count"');
    expect(controls).not.toContain("promptStyle");
    expect(controls).not.toContain("表达方式");
    // 参数平铺在一屏（不再分"画面 / 输出"两页），单选都用多选一按钮组。
    expect(controls).not.toContain('label: "画面"');
    expect(controls).toContain("creation-parameter-row");
    expect(controls).toContain("<ChoiceGroup");
    expect(composer).toContain("onDrop=");
});

test("创作输入栏按参考、技能、模型、模式、参数排序，帧位在附件区", () => {
    const toolbar = page.slice(page.indexOf("modelContent={tools =>"), page.indexOf("includeAssetLibrary={false}"));
    expect(toolbar.indexOf("{tools}")).toBeGreaterThanOrEqual(0);
    expect(toolbar.indexOf("{tools}")).toBeLessThan(toolbar.indexOf("<AssistantModelPicker"));
    expect(controls.indexOf("{tools}")).toBeLessThan(controls.indexOf("<ChannelModelSelect"));
    expect(controls.indexOf("<ChannelModelSelect")).toBeLessThan(controls.indexOf("<VideoModePicker"));
    expect(controls.indexOf("<VideoModePicker")).toBeLessThan(controls.indexOf("<SlidersHorizontal"));
    expect(controls).not.toContain("<VideoMaterialTools");
    expect(attachments).toContain("<VideoMaterialTools");
    expect(controls).not.toContain("afterModel");
});

test("媒体由显式生成命令提交，页面不再挂载确认卡和模型设置弹窗", () => {
    expect(page).toContain("submitCreationGeneration");
    expect(page).toContain("creationChatApi.resolve");
    expect(page).not.toContain("CreationModelDialog");
    expect(page).not.toContain("CreationDraftCard");
    expect(page).not.toContain("creationImageConfirmation");
    expect(page).not.toContain("creationVideoConfirmation");
});
