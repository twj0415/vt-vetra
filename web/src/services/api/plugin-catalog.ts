import { http } from "@/services/api/request";
import type { ModelProtocolDefinition, ProtocolCapability } from "@/lib/model-protocols";

type PluginProviderCatalogItem = {
    modelCapabilities?: ModelProtocolDefinition["modelCapabilities"];
    id: string;
    version: string;
    name: string;
    vendor: string;
    origin?: string;
    categories: string[];
    scopes: string[];
    create?: string;
    poll?: string;
    contentType?: string;
    enabled: boolean;
    unavailableReason?: string;
    baseUrl?: string;
    authType?: string;
    workflows?: Array<{
        id: string;
        label: string;
        providerId: string;
        capability: ProtocolCapability;
        parameters: Array<{ name: string; type: string; required?: boolean; description?: string; values?: string[]; mapping?: string }>;
        defaults?: Record<string, string | number | boolean>;
    }>;
};

export async function fetchPluginProviderCatalog(scope: string, capability?: ProtocolCapability) {
    try {
        const result = await http.get<{ providers: PluginProviderCatalogItem[] }>("/plugins/catalog", { params: { scope, capability } });
        return result.providers.filter((item) => item.enabled && !item.unavailableReason).map(toProviderDefinition);
    } catch (error) {
        // The local desktop profile can run without the optional plugin center.
        // Keep the built-in OpenAI-compatible protocols available so a custom
        // channel remains usable even when protocol metadata is unavailable.
        if (scope === "user.custom-channel") {
            const fallback = BUILTIN_OPENAI_PROTOCOLS.filter((item) => !capability || item.capability === capability);
            if (fallback.length) return fallback.map((item) => ({ ...item, sourceLabel: "内置" as const }));
        }
        throw error;
    }
}

const BUILTIN_OPENAI_PROTOCOLS: ModelProtocolDefinition[] = [
    { value: "chat-completion", label: "OpenAI Chat Completions", vendor: "OpenAI", capability: "text", create: "POST /v1/chat/completions", contentType: "application/json", media: "内置协议", enabled: true },
    { value: "openai-response", label: "OpenAI Responses", vendor: "OpenAI", capability: "text", create: "POST /v1/responses", contentType: "application/json", media: "内置协议", enabled: true },
    { value: "openai-image", label: "OpenAI Images", vendor: "OpenAI", capability: "image", create: "POST /v1/images/generations", contentType: "application/json", media: "内置协议", enabled: true },
    { value: "openai-video", label: "OpenAI Videos", vendor: "OpenAI compatible", capability: "video", create: "POST /v1/videos", poll: "GET /v1/videos/{task_id}", contentType: "multipart/form-data", media: "内置协议", enabled: true },
];

// 随安装包提供的可选协议，在渠道设置中归入「导入」。
const optionalProtocols = new Set(["metaso-video", "agnes-image", "comfyui-video", "autodl-video"]);

function toProviderDefinition(item: PluginProviderCatalogItem): ModelProtocolDefinition {
    return {
        value: item.id,
        label: item.name,
        vendor: item.vendor,
        capability: (item.categories[0] || "text") as ProtocolCapability,
        create: item.create || "",
        poll: item.poll,
        contentType: item.contentType || "application/json",
        media: `${item.vendor} · ${item.version}`,
        sourceLabel: item.origin === "uploaded" || optionalProtocols.has(item.id) ? "导入" : "内置",
        enabled: item.enabled && !item.unavailableReason,
        baseUrl: item.baseUrl,
        authType: item.authType,
        modelCapabilities: item.modelCapabilities,
        workflows: item.workflows || [],
    };
}
