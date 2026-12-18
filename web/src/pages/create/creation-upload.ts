import { ASSISTANT_ATTACHMENT_FILE_TYPES, ASSISTANT_ATTACHMENT_LIMIT } from "@/lib/assistant-attachment-files";
import type { ModelCapabilityConfig } from "@/lib/model-capabilities";
import { assignVideoFrame, creationVideoSelection, videoFramePair, type VideoFrameRole, type VideoSelection } from "@/lib/video-mode";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import type { CreationInputSettings } from "@/services/assistant-attachments";

export type CreationFrameTarget = { role: VideoFrameRole; replaceId?: string; model: string };

export function creationMediaId(attachment: AssistantAttachment) {
    return attachment.assetId || attachment.resourceId;
}

export function withVideoSelection(settings: CreationInputSettings, selection: VideoSelection) {
    const options = { ...settings.video.options, videoIntent: JSON.stringify(selection) };
    return { ...settings, video: { ...settings.video, options } };
}

export function insertCreationMaterial(attachments: AssistantAttachment[], creation: CreationInputSettings | undefined, item: AssistantAttachment, target?: CreationFrameTarget) {
    const existing = attachments.find(entry => entry.resourceId === item.resourceId);
    const appended = existing ? attachments : [...attachments, item];
    if (!target || item.kind !== "image" || creation?.mode !== "video" || creation.video.model !== target.model) return { attachments: appended, creation };
    let selection: VideoSelection;
    try {
        selection = creationVideoSelection(creation.video.options.videoIntent);
    } catch {
        return { attachments: appended, creation };
    }
    const pair = videoFramePair(selection, attachments.filter(entry => entry.kind === "image").map(creationMediaId));
    // 上传期间用户可能已切换模式或换过该帧。保留新素材，避免覆盖后来的选择。
    if ((selection.videoMode && selection.videoMode !== "image_to_video") || pair[target.role] !== target.replaceId) return { attachments: appended, creation };
    const patch = assignVideoFrame(pair, target.role, creationMediaId(existing || item));
    return {
        attachments: existing ? appended : appended.filter(entry => creationMediaId(entry) !== target.replaceId),
        creation: withVideoSelection(creation, { ...selection, ...patch, videoMode: "image_to_video" }),
    };
}

export function creationAttachmentLimit(mode: "text" | "image" | "video", capability?: ModelCapabilityConfig) {
    const refs = mode === "video" && capability?.video?.references;
    if (!refs) return ASSISTANT_ATTACHMENT_LIMIT;
    return Math.min(70, capability?.video?.maxReferenceFiles ?? 70, Math.max(ASSISTANT_ATTACHMENT_LIMIT, refs.maxImages + refs.maxVideos + refs.maxAudios));
}

export function creationUploadTypes(mode: "text" | "image" | "video", capability?: ModelCapabilityConfig) {
    return ASSISTANT_ATTACHMENT_FILE_TYPES.filter(type => {
        if (mode === "text") return true;
        if (mode === "image") return type.kind === "image" && (!capability?.image || capability.image.references.maxImages > 0);
        const refs = capability?.video?.references;
        return type.kind === "image" ? !refs || refs.maxImages > 0
            : type.kind === "video" ? !refs || refs.maxVideos > 0
                : type.kind === "audio" && (!refs || refs.maxAudios > 0);
    });
}
