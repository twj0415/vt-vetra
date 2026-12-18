import type { ModelChannel, ModelCapability } from "@/stores/use-config-store";
import { buildApiUrl, channelHasGenerationCredential } from "@/stores/use-config-store";
import { inferProtocolCapabilityFromModel, modelProtocolCapability, type ModelProtocolDefinition } from "@/lib/model-protocols";
import { catalogEndpointCapability, changeModelProtocol, refreshModelCapabilities, type ChannelModelCatalogItem } from "@/lib/channel-model-catalog";

export const MODEL_SERVICE_PRESETS = [
    { id: "compatible", name: "第三方模型服务", subtitle: "OpenAI 兼容 API · 中转服务", icon: "OpenAI", baseUrl: "", apiFormat: "openai" },
    { id: "openai", name: "OpenAI", subtitle: "文本 · 图片 · 视频", icon: "OpenAI", baseUrl: "https://api.openai.com/v1", apiFormat: "openai" },
    { id: "gemini", name: "Google Gemini", subtitle: "文本 · 图片 · Veo 视频", icon: "Gemini", baseUrl: "https://generativelanguage.googleapis.com", apiFormat: "gemini" },
    { id: "ark", name: "火山方舟", subtitle: "文本 · Seedream 图片 · Seedance 视频", icon: "Volcengine", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", apiFormat: "openai" },
] as const;
export type ModelServicePresetId = typeof MODEL_SERVICE_PRESETS[number]["id"] | "metaso";
export type SelectableModelServicePresetId = typeof MODEL_SERVICE_PRESETS[number]["id"];

export function servicePresetFor(channel: ModelChannel): ModelServicePresetId {
    try {
        const url = new URL(channel.baseUrl);
        const host = url.hostname;
        if (url.origin === "https://metaso.cn" && /^\/api\/minimax(?:\/v1)?\/?$/.test(url.pathname)) return "metaso";
        if (host === "api.openai.com") return "openai";
        if (host === "generativelanguage.googleapis.com") return "gemini";
        if (/^ark\.[a-z0-9-]+\.volces\.com$/.test(host) || host === "ark.ap-southeast.bytepluses.com") return "ark";
    } catch { /* An unfinished connection has no provider identity yet. */ }
    return "compatible";
}

export function metasoVideoUpgrades(channel: ModelChannel, protocols: ModelProtocolDefinition[]) {
    if (servicePresetFor(channel) !== "metaso") return [];
    const provider = protocols.find(item => item.value === "metaso-video" && item.enabled !== false);
    if (!provider?.modelCapabilities) return [];
    const upgrades = [];
    for (const model of channel.models) {
        if (!Object.hasOwn(provider.modelCapabilities, model)) continue;
        const profile = channel.modelProfiles?.find(item => item.model === model);
        if ((profile?.protocol || channel.interfaceType) !== "minimax-video") continue;
        upgrades.push(refreshModelCapabilities({
            ...profile, model, capability: "video", protocol: provider.value, authType: provider.authType, defaultOptions: undefined,
        }, provider, undefined, true));
    }
    return upgrades;
}

// Endpoint metadata is a hint, only resolve to protocols the host actually offers.
export function serviceModelProfile(channel: ModelChannel, item: ChannelModelCatalogItem, protocols: ModelProtocolDefinition[], explicitCapability?: ModelCapability): NonNullable<ModelChannel["modelProfiles"]>[number] {
    const existing = channel.modelProfiles?.find((profile) => profile.model === item.id);
    const fullvideoFull = ["sd-native-full-2.0", "sd-native-full-2.5", "原生不卡人脸-全参2.0", "原生不卡人脸-全参2.5"].includes(item.id);
    const inferredCapability = inferProtocolCapabilityFromModel(item.id);
    const modelIdentityCapability = inferredCapability === "text" ? undefined : inferredCapability;
    const videoHint = fullvideoFull || item.videoCapabilities || item.options?.durationSeconds?.length || item.defaultParameters?.durationSeconds;
    const catalogCapability = item.modelType || catalogEndpointCapability(item) || (videoHint ? "video" : undefined);
    const preset = channel.apiFormat === "gemini" ? "gemini" : servicePresetFor(channel);
    const template = protocols.find(p => p.enabled !== false && Object.hasOwn(p.modelCapabilities || {}, item.id) && (p.value === channel.interfaceType || (preset === "metaso" && p.value.startsWith("metaso-"))));
    const savedMediaType = existing?.protocol && existing.capability !== "text" ? existing.capability : undefined;
    const knownCapability = explicitCapability || template?.capability || catalogCapability || savedMediaType || modelIdentityCapability;
    const capability = knownCapability || existing?.capability || modelProtocolCapability(channel.interfaceType, protocols) || inferredCapability;
    if (existing?.protocol && !explicitCapability) {
        const definition = protocols.find((protocol) => protocol.value === existing.protocol && protocol.enabled !== false);
        const protocolCapability = definition?.capability || modelProtocolCapability(existing.protocol, protocols);
        if (!knownCapability || !protocolCapability || protocolCapability === capability) {
            if (definition?.modelCapabilities && !existing.capabilityConfig?.[capability]) return refreshModelCapabilities({ ...existing, capability, authType: definition.authType }, definition, item);
            if (definition && definition.authType !== existing.authType) return { ...existing, capability, authType: definition.authType };
            return existing.capability === capability ? existing : { ...existing, capability };
        }
    }
    const candidates: Record<ModelServicePresetId, Partial<Record<ModelCapability, string>>> = {
        metaso: { video: "metaso-video" },
        compatible: { text: "chat-completion", image: "openai-image", audio: "openai-audio" },
        openai: { text: "openai-response", image: "openai-image", video: "openai-video" },
        gemini: { text: "gemini-generate-content", image: "gemini-image", video: "gemini-veo" },
        ark: { text: "chat-completion", image: "volcengine-ark-image", video: "volcengine-ark-video" },
    };
    const endpoints: Record<string, string> = { "responses": "openai-response", "openai-responses": "openai-response", "chat.completions": "chat-completion", "chat-completions": "chat-completion", "images.generations": "openai-image", "image-generation": "openai-image", "audio.speech": "openai-audio", "openai-video": "openai-video", "openai-videos": "openai-video", "video-generations-json": "video-generations-json", "volcengine-ark-video": "volcengine-ark-video" };
    const endpoint = item.supportedEndpointTypes?.map((value) => endpoints[value.trim().toLowerCase()]).find((id) => protocols.some((p) => p.value === id && p.capability === capability && p.enabled !== false));
    const inherited = protocols.find((p) => p.value === channel.interfaceType && p.capability === capability && p.enabled !== false)?.value;
    const matchingTemplate = template?.capability === capability ? template.value : undefined;
    let proposed = matchingTemplate || inherited || endpoint || candidates[preset][capability];
    // Model names identify a family, not a provider's wire protocol. Ask the
    // user to select its contract unless the catalog explicitly declares it.
    if (fullvideoFull && capability === "video" && !inherited) proposed = item.supportedEndpointTypes?.includes("full-video") ? "full-video" : undefined;
    const definition = protocols.find((p) => p.value === proposed && p.capability === capability && p.enabled !== false);
    const profile = { ...existing, model: item.id, displayName: existing?.displayName || item.displayName, capability: existing?.capability || capability };
    if (item.videoPricing !== undefined) profile.videoPricing = item.videoPricing;
    if (existing && existing.protocol === definition?.value && existing.capability === capability) {
        return refreshModelCapabilities({ ...profile, authType: definition?.authType }, definition, item);
    }
    return changeModelProtocol(profile, capability, definition, item);
}

export function channelAllowsEmptyAPIKey(channel: Pick<ModelChannel, "models" | "modelProfiles" | "interfaceType">, protocols?: ModelProtocolDefinition[]) {
    const models = (channel.models || []).map((model) => model.trim()).filter(Boolean);
    if (!models.length) return Boolean(instanceVideoProtocol(channel) && protocols?.some(item => item.value === channel.interfaceType && item.enabled !== false && item.authType === "none"));
    return models.every((model) => {
        const profile = channel.modelProfiles?.find((item) => item.model === model);
        const protocolId = profile?.protocol || channel.interfaceType;
        if (!protocolId) return false;
        const listed = protocols?.find((item) => item.value === protocolId);
        const auth = listed ? listed.authType : profile?.authType;
        return auth === "none";
    });
}

export function serviceConnectionError(channel: ModelChannel, options?: { protocols?: ModelProtocolDefinition[]; requireCredential?: boolean }): string {
    if (channel.referenceAssetOrigin?.trim()) {
        try {
            const origin = new URL(channel.referenceAssetOrigin.trim());
            if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") return "素材服务地址只填写源站，不包含路径、账号或查询参数。公网请使用 HTTPS；本机、局域网或 CGNAT 可使用 HTTP 和端口";
        } catch { return "请填写完整的素材服务地址"; }
    }
    try {
        const url = new URL(channel.baseUrl.trim());
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return "请填写不含账号、查询参数或片段的 HTTP(S) 服务地址";
        if (/\/(chat\/completions|responses|images\/generations|models)\/?$/i.test(url.pathname)) return "请填写服务的基础地址，不要包含模型或生成接口路径";
    } catch { return "请填写完整的服务地址，例如 https://api.example.com/v1"; }
    if (options?.requireCredential !== false && !channelHasGenerationCredential(channel) && !channel.hasApiKey && !channelAllowsEmptyAPIKey(channel, options?.protocols)) return "请填写 API Key";
    return "";
}

export function instanceVideoProtocol(channel: Pick<ModelChannel, "interfaceType" | "models" | "modelProfiles">) {
    const configured = channel.interfaceType;
    if (configured === "comfyui-video" || configured === "autodl-video") return configured;
    const protocols = channel.models.map(model => channel.modelProfiles?.find(item => item.model === model)?.protocol);
    const first = protocols[0];
    if ((first === "comfyui-video" || first === "autodl-video") && protocols.every(protocol => protocol === first)) return first;
}

export function modelCatalogRequestURL(channel: ModelChannel) {
    if (!channel.baseUrl.trim()) return "";
    try {
        const protocol = instanceVideoProtocol(channel);
        const base = channel.baseUrl.trim().replace(/\/+$/, "");
        if (protocol === "comfyui-video") return `${base}/object_info`;
        if (protocol === "autodl-video") return `${base.replace(/\/v1$/, "")}/v1/capabilities`;
        if (channel.apiFormat === "gemini") return `${channel.baseUrl.replace(/\/+$/, "").replace(/\/v1beta$/, "")}/v1beta/models`;
        return buildApiUrl(channel.baseUrl, "/models");
    } catch { return ""; }
}
