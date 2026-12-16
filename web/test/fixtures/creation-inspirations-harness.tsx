import { createRoot } from "react-dom/client";
import { useState } from "react";
import { App, ConfigProvider } from "antd";
import { CreationInspirationGallery } from "@/pages/create/creation-inspiration-gallery";
import { useCreationInput } from "@/pages/create/use-creation-input";
import { useCreationInspiration } from "@/pages/create/use-creation-inspiration";
import { createModelChannel, defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { configureApiRuntime } from "./browser-api-runtime";
import { getActiveUserScope, setActiveUserScope } from "@/lib/user-scope";
import { captureUserScope } from "@/lib/user-scope-guard";
import { readAssistantInputDraft, type CreationInputSettings } from "@/services/assistant-attachments";
import { getAntThemeConfig } from "@/lib/app-theme";
import { streamAgentChat } from "@/services/api/agent-assistant";

configureApiRuntime(location.origin + "/api", "fixture");
const videoModel = "dreamina-seedance-2-5-260628";
const configured: AiConfig = { ...defaultConfig, channels: [createModelChannel({ id: "fixture", baseUrl: "https://models.example", models: ["gpt-image-2", videoModel], modelProfiles: [{ model: "gpt-image-2", protocol: "openai-image", capability: "image" }, { model: videoModel, protocol: "volcengine-ark-video", capability: "video" }] })] };
const initial: CreationInputSettings = { mode: "text", image: { model: "fixture::gpt-image-2", count: 1, options: {} }, video: { model: `fixture::${videoModel}`, count: 1, options: {} } };
function Harness() {
    const [scope, setScope] = useState(getActiveUserScope), [dark, setDark] = useState(false);
    const [config, setConfig] = useState(configured);
    const input = useCreationInput("new", scope), creation = input.creation || initial;
    const inspiration = useCreationInspiration(input, creation, config, "", false, () => {}, async () => {});
    Object.assign(window, { inspirationFixture: {
        switchScope: (next: string) => { setActiveUserScope(next); setScope(next); },
        draft: () => readAssistantInputDraft("creation:new", captureUserScope()),
        state: () => ({ text: input.text, attachments: input.attachments, skills: input.skills, creation }),
        prepare: () => streamAgentChat({ kind: "creation", id: "fixture-conversation" }, input.text, {}, { attachments: input.attachments, clientRequestId: "context:fixture-request", generationPreparation: "image", generationPreferences: { requestId: "fixture-request", model: creation.image.model, count: creation.image.count, options: {} }, permissionMode: "read-only" }),
        setCreation: (next: CreationInputSettings) => input.setCreation(next),
        setConfigured: (value: boolean) => setConfig(value ? configured : defaultConfig),
        dark: () => { document.documentElement.classList.add("dark"); setDark(true); },
    } });
    return <ConfigProvider theme={getAntThemeConfig(dark)}><App><main className="workspace-product" data-scope={scope} style={{ minHeight: "100dvh", background: "var(--user-page-bg)", color: "var(--user-ink)" }}>
        <div style={{ padding: "24px", maxWidth: "800px", margin: "auto" }}><textarea aria-label="创作草稿" value={input.text} disabled={!input.ready} onChange={event => input.setText(event.target.value)} style={{ width: "100%", minHeight: "80px" }} /><p data-testid="attachments">{input.attachments.map(item => item.name).join("、")}</p><p data-testid="skills">{input.skills.map(item => item.skillName).join("、")}</p></div>
        <CreationInspirationGallery key={scope} creation={creation} disabled={!input.ready || inspiration.busy} hasDraft={Boolean(input.text || input.attachments.length || input.skills.length)} onUse={inspiration.apply} />
    </main></App></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
