import { hydrateModelConfig } from "@/services/model-config-repository";
import { createModelChannel, defaultConfig, useConfigStore } from "@/stores/use-config-store";

export async function setupAssistantModel() {
    await hydrateModelConfig();
    const channel = createModelChannel({
        id: "fixture", name: "测试渠道", apiKey: "fixture", models: ["chat"],
        modelProfiles: [{ model: "chat", capability: "text", protocol: "chat-completion" }],
    });
    useConfigStore.getState().replaceConfig({ ...defaultConfig, channels: [channel], textModel: "fixture::chat" });
}
