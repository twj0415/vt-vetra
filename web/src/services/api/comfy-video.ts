import type { ModelChannel } from "@/stores/use-config-store";
import { modelCatalogRequestURL } from "@/lib/model-service-presets";
import { createChannelTransport } from "./channel-transport";

export async function probeComfyVideo(channel: ModelChannel, signal?: AbortSignal) {
    const transport = createChannelTransport({ ...channel, apiFormat: "openai", localChannelId: channel.id }, "video");
    const url = modelCatalogRequestURL({ ...channel, interfaceType: "comfyui-video" });
    const nodes = await transport.get<Record<string, unknown>>(url, { signal });
    const required = ["MiniMaxH3ImageToVideo", "MiniMaxH3ReferenceToVideo", "VHS_VideoCombine", "VHS_LoadVideo", "VHS_LoadAudioUpload", "PathchSageAttentionKJ", "EasyCache", "ModelPatchTorchSettings"];
    const missing = required.filter(name => !nodes?.[name]);
    if (missing.length) throw new Error(`ComfyUI 缺少 H3 节点 ${missing.join("、")}`);
}
