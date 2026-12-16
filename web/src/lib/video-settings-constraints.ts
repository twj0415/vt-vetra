import { isH3Model } from "./h3-video";
import { seedanceSettingsConstraints, type SeedanceSettingsConstraints } from "./seedance-task-constraints";
import { modelOptionName, resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeMetadata } from "@/types/canvas";

export type VideoSettingsConstraints = SeedanceSettingsConstraints & { ratioHelp?: string };

export function videoSettingsConstraints(
    config: AiConfig,
    input: { imageCount?: number; videoCount?: number; audioCount?: number; characterCount?: number },
    metadata?: Pick<CanvasNodeMetadata, "videoEditOperation" | "videoStartFrameNodeId" | "videoEndFrameNodeId" | "videoMiddleFrameNodeId">,
): VideoSettingsConstraints {
    const model = modelOptionName(config.model);
    const imageCount = input.imageCount || 0;
    const videoCount = input.videoCount || 0;
    const audioCount = input.audioCount || 0;
    const first = metadata?.videoStartFrameNodeId;
    const last = metadata?.videoEndFrameNodeId;
    const resolved = resolveModelRequestConfig(config, config.model);
    if (resolved.interfaceType === "metaso-video") return {};
    // Native MiniMax maps explicit frame roles to ratio=adaptive. Other
    // protocols keep their own ratio semantics even for the same model name.
    if (resolved.interfaceType === "minimax-video" && isH3Model(model.toLowerCase())) {
        if (metadata?.videoEditOperation === "reference_to_video") return {};
        if (input.characterCount) {
            return { ratioHelp: first || last
                ? "角色卡带参考图时，不能与指定的首尾帧同时使用。请移除角色卡，或取消首尾帧指定后再生成。"
                : "普通参考生成使用所选比例；指定首尾帧后，视频比例随对应图片。" };
        }
        if (!imageCount || (!first && !last)) return {};
        const frame = last && !first ? "尾帧" : "首帧";
        return {
            ratioLabel: `随${frame}图片`,
            ratioHelp: `视频比例由${frame}图片决定。需要其他比例时，请先裁切或扩图，再生成视频。`,
        };
    }
    return seedanceSettingsConstraints(model, imageCount, videoCount, audioCount, metadata?.videoEditOperation, Boolean(first || last));
}
