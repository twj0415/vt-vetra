import { runBackendGenerationTask, type BackendGenerationResult } from "@/services/api/generation-task";
import { defaultModelCapabilityConfig, imageLayerDecompositionEnabled } from "@/lib/model-capabilities";
import { channelHasGenerationCredential, defaultConfig, encodeChannelModel, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";
import type { ModelProtocol } from "@/lib/model-protocols";
import { MEDIA_KIND_LABELS } from "@/constants/labels";
import { probeComfyVideo } from "@/services/api/comfy-video";
import { probeAutoDLVideo } from "@/services/api/autodl-video";

export async function testChannelModelConnection(channel: ModelChannel, model: string, capability: ModelCapability, protocol: ModelProtocol, runTask = runBackendGenerationTask) {
    if (!channel.baseUrl.trim()) throw new Error("请先填写 Base URL");
    if (protocol === "autodl-video") {
        if (model !== "minimax-h3-cloud") throw new Error("请添加视频模型 minimax-h3-cloud");
        await probeAutoDLVideo(channel);
        return "AutoDL H3 网关已就绪，支持文生视频、首尾帧和全能参考。生成鉴权在提交时验证。";
    }
    if (protocol === "comfyui-video") {
        if (model !== "minimax-h3-int8") throw new Error("请添加工作流 minimax-h3-int8");
        await probeComfyVideo(channel);
        return "优云智算 ComfyUI 已连接，H3 首尾帧与全能参考节点可用，未提交生成任务";
    }
    if (!channelHasGenerationCredential(channel, model)) {
        throw new Error("请先填写 API Key");
    }
    const selectedModel = encodeChannelModel(channel.id, model);
    const modelProfile = channel.modelProfiles?.find((item) => item.model === model);
    if (capability === "image" && imageLayerDecompositionEnabled(modelProfile?.capabilityConfig, protocol)) {
        throw new Error("图片拆层需要一张源图，当前无源图生成测试不适用。配置可保存，专用拆层测试入口尚未接入。");
    }
    const limits = modelProfile?.capabilityConfig || defaultModelCapabilityConfig(protocol, model);
    const duration = limits?.video?.duration;
    const durations = duration?.values?.filter((value) => Number.isFinite(value) && value > 0) || [];
    const seconds = duration?.selection === "enum" && durations.length ? Math.min(...durations) : duration?.default;
    const resolution = [...(limits?.video?.resolutions || [])].sort((a, b) => resolutionRank(a) - resolutionRank(b))[0];
    const testProtocol = channel.apiFormat === "gemini" && !modelProfile?.protocol ? undefined : protocol;
    const testChannel: ModelChannel = {
        ...channel,
        models: channel.models.includes(model) ? channel.models : [...channel.models, model],
        modelProfiles: [
            {
                model,
                displayName: modelProfile?.displayName,
                capability,
                protocol: testProtocol,
                authType: modelProfile?.authType,
                capabilityConfig: modelProfile?.capabilityConfig,
            },
            ...(channel.modelProfiles || []).filter((item) => item.model !== model),
        ],
    };
    const config = {
        ...defaultConfig,
        channelMode: "remote" as const,
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat: channel.apiFormat,
        channels: [testChannel],
        model: selectedModel,
        imageModel: selectedModel,
        videoModel: selectedModel,
        textModel: selectedModel,
        audioModel: selectedModel,
        models: [selectedModel],
        imageModels: capability === "image" ? [selectedModel] : [],
        videoModels: capability === "video" ? [selectedModel] : [],
        textModels: capability === "text" ? [selectedModel] : [],
        audioModels: capability === "audio" ? [selectedModel] : [],
        count: "1",
        size: capability === "image" ? limits?.image?.size.default || "1024x1024" : limits?.video?.defaultRatio || "16:9",
        quality: limits?.image?.quality.default || "auto",
        videoSeconds: String(seconds || 6),
        vquality: resolution || limits?.video?.defaultResolution || "720",
        videoGenerateAudio: "false",
    };

    const prompt = capability === "text" ? "Reply with OK." : capability === "audio" ? "Model test." : "A static gray circle on a white background.";
    const result = await runTask({ mode: capability, config, prompt, streamText: false, metadata: { source: "model-connection-test" } });
    return modelConnectionResultDetail(result, capability);
}

export function modelConnectionResultDetail(result: BackendGenerationResult, capability: ModelCapability) {
    const media = capability === "image" ? result.images?.[0] : capability === "video" ? result.video : result.audio;
    if (capability === "text" ? !result.text?.trim() : !(media?.storageKey || media?.dataUrl || media?.url)) {
        throw new Error("任务已结束，但没有返回可用结果。请在任务中心查看详情。");
    }
    return capability === "text" ? "已收到文本响应" : `已完成${MEDIA_KIND_LABELS[capability]}生成，可在任务中心查看结果`;
}

function resolutionRank(value: string) {
    const normalized = value.trim().toUpperCase();
    const standard = normalized.match(/^(\d+)(P)?$/);
    if (standard) return Number(standard[1]);
    const kilo = normalized.match(/^(\d+(?:\.\d+)?)K$/);
    return kilo ? Number(kilo[1]) * 540 : Number.POSITIVE_INFINITY;
}
