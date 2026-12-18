import type { VideoCapabilityConfig } from "./model-capabilities";

export const videoModes = ["text_to_video", "reference_to_video", "image_to_video"] as const;
export type VideoMode = (typeof videoModes)[number];
export type VideoInputs = { imageCount: number; videoCount: number; audioCount: number; characterCount?: number };
export type VideoSelection = {
    videoMode?: VideoMode;
    videoStartFrameNodeId?: string;
    videoEndFrameNodeId?: string;
    videoMutedInputs?: string[];
    videoReferenceOrder?: string[];
};
export type VideoFrameRole = "first" | "last";

// 画布连线、粘贴和批量上传都可能只带图片顺序，展示和提交使用同样的补位规则。
export function videoFramePair(selection: VideoSelection, imageIds: string[], allowEnd = true) {
    let first = selection.videoStartFrameNodeId, last = selection.videoEndFrameNodeId;
    if (!first && !last) {
        first = imageIds[0];
        if (allowEnd) last = imageIds[1];
    } else if (allowEnd && imageIds.length === 2 && imageIds.includes((first || last)!)) {
        first ??= imageIds.find(id => id !== last);
        last ??= imageIds.find(id => id !== first);
    }
    return { first, last };
}

export function assignVideoFrame(pair: ReturnType<typeof videoFramePair>, role: VideoFrameRole, id?: string) {
    const other = role === "first" ? "last" : "first";
    const next = { ...pair, [role]: id };
    if (id && pair[other] === id) next[other] = pair[role];
    return { videoStartFrameNodeId: next.first, videoEndFrameNodeId: next.last };
}

export function videoModeLabel(mode: VideoMode, profile: VideoCapabilityConfig) {
    if (mode === "text_to_video") return "文生视频";
    if (mode === "reference_to_video") return "全能参考";
    return supportsEndFrame(profile) ? "首尾帧" : "首帧生成";
}

export function supportsEndFrame(profile: VideoCapabilityConfig) {
    return profile.endFrame ?? (profile.lastFrameOnly || profile.references.maxImages >= 2);
}

export function availableVideoModes(profile: VideoCapabilityConfig) {
    return videoModes.filter(mode => profile.operations.includes(mode) || (mode === "reference_to_video" && profile.operations.includes("audio_to_video")));
}

export function activeVideoMode(profile: VideoCapabilityConfig, input: VideoInputs, selection: VideoSelection & { videoEditOperation?: string }): VideoMode {
    if (selection.videoMode) return selection.videoMode;
    if (selection.videoEditOperation === "reference_to_video" || selection.videoEditOperation === "image_to_video") return selection.videoEditOperation;
    if (selection.videoStartFrameNodeId || selection.videoEndFrameNodeId) return "image_to_video";
    if (input.videoCount || input.audioCount || input.characterCount) return "reference_to_video";
    if (input.imageCount) return profile.operations.includes("reference_to_video") ? "reference_to_video" : "image_to_video";
    const available = availableVideoModes(profile);
    return available.includes("text_to_video") ? "text_to_video" : available[0] ?? "text_to_video";
}

export function videoWireOperation(mode: VideoMode, input: VideoInputs): VideoMode | "audio_to_video" {
    return mode === "reference_to_video" && !input.imageCount && !input.characterCount && !input.videoCount && input.audioCount ? "audio_to_video" : mode;
}

export function videoModeIssue(profile: VideoCapabilityConfig, mode: VideoMode, input: VideoInputs, submit = false) {
    const images = input.imageCount + (input.characterCount || 0);
    const total = images + input.videoCount + input.audioCount;
    if (!availableVideoModes(profile).includes(mode)) return "当前模型不支持此模式，请切换模式或模型";
    if (mode === "text_to_video") return total ? "已添加媒体素材，请先移除素材再使用文生视频" : "";
    if (!total) {
        if (!submit) return "";
        return mode === "image_to_video" ? "请添加关键帧图片" : "请添加参考素材";
    }
    if (mode === "image_to_video") {
        if (input.videoCount || input.characterCount || (input.audioCount && !profile.frameAudio)) return "请使用全能参考，或移除当前模式不支持的素材";
        if (images > (supportsEndFrame(profile) ? 2 : 1)) return "图片数量超过关键帧上限，请使用全能参考";
        if (!images && submit) return "请指定首帧图片";
    } else {
        if (!profile.operations.includes(videoWireOperation(mode, input))) return !images && !input.videoCount ? "当前模型需要同时提供图片或视频" : "当前模型只支持音频参考";
        if (profile.maxReferenceFiles && total > profile.maxReferenceFiles) return `全能参考最多添加 ${profile.maxReferenceFiles} 个文件`;
    }
    const limits = profile.references;
    if (images > limits.maxImages) return `最多支持 ${limits.maxImages} 张图片`;
    if (input.videoCount > limits.maxVideos) return `最多支持 ${limits.maxVideos} 段视频`;
    if (input.audioCount > limits.maxAudios) return `最多支持 ${limits.maxAudios} 段音频`;
    return "";
}

export function videoBindings(profile: VideoCapabilityConfig, input: VideoInputs, imageIds: string[], selection: VideoSelection) {
    const mode = activeVideoMode(profile, input, selection);
    const issue = videoModeIssue(profile, mode, input, true);
    if (issue) throw new Error(issue);
    if (mode === "image_to_video" && (imageIds.length !== input.imageCount || imageIds.some(id => !id) || new Set(imageIds).size !== imageIds.length)) {
        throw new Error("关键帧图片标识为空或重复，请重新选择");
    }
    const { first, last } = videoFramePair(selection, mode === "image_to_video" ? imageIds : [], supportsEndFrame(profile));
    if (first && first === last) throw new Error("首尾帧需要选择不同的图片");
    if (first && !imageIds.includes(first)) throw new Error("已配置的首帧参考图未连接或不可用，请重新选择后再生成");
    if (last && !imageIds.includes(last)) throw new Error("已配置的尾帧参考图未连接或不可用，请重新选择后再生成");
    if (last && (!supportsEndFrame(profile) || (!first && !profile.lastFrameOnly))) throw new Error("当前模型不支持此尾帧组合，请检查首帧和尾帧");
    if (mode === "reference_to_video" && (first || last) && !profile.mixedFrameReferences) throw new Error("当前模型的全能参考不能同时绑定首尾帧");
    if (mode === "reference_to_video" && (first || last) && (input.videoCount || input.audioCount)) throw new Error("请取消首尾帧绑定后再添加视频或音频参考");
    if (mode === "image_to_video" && imageIds.some(id => id !== first && id !== last)) throw new Error("请为每张图片指定首帧或尾帧，或切换至全能参考");
    return { videoMode: mode, videoEditOperation: videoWireOperation(mode, input), videoStartFrameNodeId: first, videoEndFrameNodeId: last };
}

export function creationVideoSelection(value?: string): VideoSelection {
    if (!value) return {};
    let selection: VideoSelection;
    try {
        selection = JSON.parse(value);
    } catch {
        throw new Error("请重新选择视频生成模式");
    }
    if (!selection || typeof selection !== "object" || Array.isArray(selection)) throw new Error("请重新选择视频生成模式");
    const { videoMode, videoStartFrameNodeId, videoEndFrameNodeId, videoMutedInputs } = selection;
    if (videoMode !== undefined && !videoModes.includes(videoMode)) throw new Error("请重新选择视频生成模式");
    if ([videoStartFrameNodeId, videoEndFrameNodeId].some(id => id !== undefined && (typeof id !== "string" || !id.trim()))) throw new Error("请重新选择首尾帧");
    if (videoMutedInputs !== undefined && (!Array.isArray(videoMutedInputs) || videoMutedInputs.some(id => typeof id !== "string" || !id.trim()))) throw new Error("请重新设置视频原声");
    return { videoMode, videoStartFrameNodeId, videoEndFrameNodeId, videoMutedInputs };
}
