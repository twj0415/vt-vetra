export const ASSISTANT_ATTACHMENT_LIMIT = 16;
export const ASSISTANT_ATTACHMENT_LIMIT_TEXT = `每条消息最多添加 ${ASSISTANT_ATTACHMENT_LIMIT} 个附件`;
export type AssistantAttachmentFileKind = "image" | "video" | "audio" | "file";
export type AssistantAttachmentFileType = { kind: AssistantAttachmentFileKind; label: string; extensions: readonly string[] };

export const ASSISTANT_ATTACHMENT_FILE_TYPES: readonly AssistantAttachmentFileType[] = [
    { kind: "image", label: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "svg"] },
    { kind: "video", label: "视频", extensions: ["mp4", "mov", "m4v", "webm", "mkv", "avi"] },
    { kind: "audio", label: "音频", extensions: ["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus", "weba", "aif", "aiff"] },
    { kind: "file", label: "文本", extensions: ["txt", "md", "csv", "json", "html", "htm", "xml"] },
];

export function assistantAttachmentFileAccept(types: readonly AssistantAttachmentFileType[]) {
    return types.flatMap(type => type.extensions.map(extension => `.${extension}`)).join(",");
}

export function assistantAttachmentFileKind(file: Pick<File, "name" | "type">, types = ASSISTANT_ATTACHMENT_FILE_TYPES): AssistantAttachmentFileKind | null {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!file.name.includes(".") || !extension) return null;
    const kind = types.find(type => type.extensions.includes(extension))?.kind;
    if (!kind) return null;
    const mediaType = /^(image|video|audio)\//i.exec(file.type)?.[1].toLowerCase();
    return mediaType && mediaType !== kind ? null : kind;
}
