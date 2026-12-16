import { ASSISTANT_ATTACHMENT_FILE_TYPES, ASSISTANT_ATTACHMENT_LIMIT } from "@/lib/assistant-attachment-files";
import type { ModelCapabilityConfig } from "@/lib/model-capabilities";

export function creationAttachmentLimit(mode: "text" | "image" | "video", capability?: ModelCapabilityConfig) {
    const refs = mode === "video" && capability?.video?.references;
    if (!refs) return ASSISTANT_ATTACHMENT_LIMIT;
    return Math.min(70, Math.max(ASSISTANT_ATTACHMENT_LIMIT, refs.maxImages + refs.maxVideos + refs.maxAudios));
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
