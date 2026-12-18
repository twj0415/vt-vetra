import type { ModelChannel } from "@/stores/use-config-store";
import { modelCatalogRequestURL } from "@/lib/model-service-presets";
import { createChannelTransport } from "./channel-transport";

export async function probeAutoDLVideo(channel: ModelChannel, signal?: AbortSignal) {
    const transport = createChannelTransport({ ...channel, apiFormat: "openai", localChannelId: channel.id }, "video");
    const url = modelCatalogRequestURL({ ...channel, interfaceType: "autodl-video" });
    const health = await transport.get<{ status?: string; comfyui?: string }>(url.replace(/\/v1\/capabilities$/, "/health"), { signal });
    if (health?.status !== "ok" || health.comfyui !== "ready") {
        throw new Error("AutoDL H3 网关或 ComfyUI 尚未就绪，请检查实例的 6006 服务");
    }
    const capabilities = await transport.get<{ modes?: string[]; preset_names?: string[] }>(url, { signal });
    const modes = capabilities?.modes;
    const presets = capabilities?.preset_names;
    if (!Array.isArray(modes) || !["t2va", "i2va", "l2va", "fl2va", "ref2va"].every(mode => modes.includes(mode)) ||
        !Array.isArray(presets) || !["draft", "balanced", "quality"].every(preset => presets.includes(preset))) {
        throw new Error("当前网关缺少生成模式或画质档位，请核对 MiniMax H3 Manhua Cloud 1.3 镜像");
    }
}
