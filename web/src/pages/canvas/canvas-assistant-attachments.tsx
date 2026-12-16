import { Button, Tooltip } from "antd";
import { CircleAlert, FileText, Film, ImageIcon, Music2, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { AssistantAttachmentOptions, AssistantCompactAttachment, AttachmentPreview } from "@/components/assistant/assistant-attachments";
import { AssistantMessageAttachments } from "@/components/assistant/assistant-message-attachments";
import { assistantAttachmentFileKind } from "@/lib/assistant-attachment-files";
import { attachmentRangeError } from "@/services/assistant-attachments";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { CanvasReferenceShelf, type ReferenceItem } from "./canvas-assistant-references";

export function CanvasAssistantAttachments({ attachments, selection }: { attachments: AssistantAttachment[]; selection: ReferenceItem[] }) {
    if (!attachments.length) return <CanvasReferenceShelf items={selection} />;
    return <AssistantMessageAttachments attachments={attachments} showPurpose renderTriggers={select => {
        const files = attachments.map((item, index) => {
            const preview = <AttachmentPreview attachment={item} compact />;
            return {
                key: `attachment:${index}`, title: item.name, kind: item.kind, preview,
                chip: <button type="button" className="canvas-ref-chip canvas-ref-trigger" title={item.name}
                    aria-label={`查看附件 ${item.name}`} onClick={() => select(index)}>{preview}<span className="canvas-ref-title">{item.name}</span></button>,
            };
        });
        return <CanvasReferenceShelf items={[...selection, ...files]} />;
    }} />;
}

export type CanvasAssistantInputAttachment = { id: string } & (
    | { status: "ready"; attachment: AssistantAttachment }
    | { status: "uploading"; file: File }
    | { status: "failed"; file: File; error: string }
);

type AttachmentActions = {
    disabled: boolean;
    onChange: (id: string, attachment: AssistantAttachment) => void;
    onRemove: (id: string) => void;
    onRetry: (id: string, file: File) => void;
};

const attachmentIcons = { file: FileText, video: Film, audio: Music2, image: ImageIcon };

function CanvasAssistantInputAttachmentCard({ item, progress, disabled, onChange, onRemove, onRetry }: AttachmentActions & {
    item: CanvasAssistantInputAttachment;
    progress?: number;
}) {
    const name = item.status === "ready" ? item.attachment.name : item.file.name;
    const kind = item.status === "ready" ? item.attachment.kind : assistantAttachmentFileKind(item.file) || "file";
    // Keep the original preview visible while the upload is registered as a saved attachment.
    const [localImage] = useState(() => kind === "image" && item.status !== "ready" ? item.file : null);
    const [localUrl, setLocalUrl] = useState("");
    useEffect(() => {
        if (!localImage) return;
        const url = URL.createObjectURL(localImage);
        setLocalUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [localImage]);

    const image = localUrl ? <img src={localUrl} alt={name} onError={() => setLocalUrl("")} /> : null;
    const Icon = attachmentIcons[kind];
    const rangeError = item.status === "ready" ? attachmentRangeError(item.attachment) : null;
    const progressText = progress === 100 ? "正在保存素材" : progress === undefined ? "正在上传" : `正在上传 ${progress}%`;

    return <AssistantCompactAttachment name={name} kind={kind} fileNameInTrigger
        preview={image || (item.status === "ready" ? <AttachmentPreview attachment={item.attachment} compact /> : <Icon size={18} aria-hidden />)}
        expanded={<>
            <span className="assistant-attachment-expanded-name">{name}</span>
            {image || (item.status === "ready" ? <AttachmentPreview attachment={item.attachment} /> : null)}
            {item.status === "ready" && kind !== "file" && !disabled ? <AssistantAttachmentOptions attachment={item.attachment} onChange={value => onChange(item.id, value)} /> : null}
            {item.status === "uploading" ? <span role="status">{progressText}</span> : null}
            {item.status === "failed" ? <span className="assistant-attachment-range-error">{item.error}</span> : null}
        </>}
        feedback={<>
            {item.status === "uploading" ? <Tooltip title={progressText}>
                <span className="canvas-assistant-attachment-progress" role="progressbar" aria-label={`${name} ${progressText}`} aria-valuenow={progress}>
                    <span style={progress === undefined ? undefined : { width: `${progress}%` }} />
                </span>
            </Tooltip> : null}
            {item.status === "failed" ? <>
                <Tooltip title={`${item.error}，点击重试`}>
                    <Button type="text" size="small" className="canvas-assistant-attachment-retry" aria-label={`重试上传 ${name}`} disabled={disabled}
                        onClick={() => onRetry(item.id, item.file)} icon={<RotateCcw size={13} aria-hidden />} />
                </Tooltip>
                <span className="sr-only" role="alert">{name} 上传失败，{item.error}</span>
            </> : null}
            {rangeError ? <Tooltip title={rangeError}><span className="canvas-assistant-attachment-invalid" role="status">
                <CircleAlert size={13} aria-hidden /><span className="sr-only">{rangeError}</span>
            </span></Tooltip> : null}
        </>}
        onRemove={() => onRemove(item.id)} removeDisabled={disabled} />;
}

export function CanvasAssistantInputAttachments({ items, progress, selection, ...actions }: AttachmentActions & {
    items: CanvasAssistantInputAttachment[];
    selection: ReferenceItem[];
    progress: ReadonlyMap<string, number>;
}) {
    const files = items.map((item): ReferenceItem => {
        const kind = item.status === "ready" ? item.attachment.kind : assistantAttachmentFileKind(item.file) || "file";
        const Icon = attachmentIcons[kind];
        return {
            key: `attachment:${item.id}`, title: item.status === "ready" ? item.attachment.name : item.file.name, kind,
            preview: item.status === "ready" ? <AttachmentPreview attachment={item.attachment} compact /> : <Icon size={16} aria-hidden />,
            issue: item.status === "failed" ? "上传失败" : item.status === "uploading" ? "正在上传" : attachmentRangeError(item.attachment) || undefined,
            chip: <CanvasAssistantInputAttachmentCard item={item} progress={progress.get(item.id)} {...actions} />,
        };
    });
    return <CanvasReferenceShelf editing items={[...selection, ...files]} />;
}
