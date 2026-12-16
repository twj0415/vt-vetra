import { Button, InputNumber, Popover, Select, Tooltip } from "antd";
import { FileText, Film, ImageIcon, Music2, X } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { resourceStorageKey } from "@/services/api/resources";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { cacheResourceObjectUrl, peekCachedResourceObjectUrl } from "@/services/resource-blob-cache";
import { getActiveUserScope, getActiveUserScopeEpoch, subscribeUserScope } from "@/lib/user-scope";
import { captureUserScope, userScopeMatches, assertUserScope } from "@/lib/user-scope-guard";
import { ASSISTANT_ATTACHMENT_PURPOSES, assistantAttachmentPurposes, attachmentRangeError } from "@/services/assistant-attachments";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import "./assistant-attachments.css";

export function AttachmentPreview({ attachment, compact = false }: { attachment: AssistantAttachment; compact?: boolean }) {
    const accountIdentity = useSyncExternalStore(subscribeUserScope, () => JSON.stringify([getActiveUserScope(), getActiveUserScopeEpoch()]), () => "");
    const expected = useMemo(() => captureUserScope(), [accountIdentity]);
    const storageKey = resourceStorageKey(attachment.resourceId);
    const video = useResourceVideoPlayback(storageKey, "", !compact && attachment.kind === "video");
    const identity = `${accountIdentity}:${attachment.kind}:${attachment.resourceId}`;
    const [retry, setRetry] = useState(0);
    const [preview, setPreview] = useState<{ identity: string; url: string; error: boolean } | null>(null);
    useEffect(() => {
        let cancelled = false;
        setPreview(null);
        if (attachment.kind === "video" || attachment.kind === "file" || (compact && attachment.kind !== "image")) return;
        const load = async () => {
            assertUserScope(expected);
            return cacheResourceObjectUrl(storageKey, retry > 0);
        };
        void load().then(url => {
            if (!cancelled && userScopeMatches(expected)) setPreview({ identity, url, error: !url });
        }).catch(() => {
            if (!cancelled && userScopeMatches(expected)) setPreview({ identity, url: "", error: true });
        });
        return () => { cancelled = true; };
    }, [attachment.kind, compact, expected, identity, retry, storageKey]);
    const current = preview?.identity === identity ? preview : null;
    const Icon = attachment.kind === "video" ? Film : attachment.kind === "audio" ? Music2 : attachment.kind === "file" ? FileText : ImageIcon;
    if (compact && attachment.kind !== "image") return <Icon size={22} aria-hidden />;
    if (attachment.kind === "file") return <span className="canvas-assistant-meta">{/\.(txt|md|csv|json|html?|xml)$/i.test(attachment.name) ? "纯文本参考 · 按有界文本读取" : "文档已上传 · 首版不解析 PDF / Office 正文"}</span>;
    const url = attachment.kind === "video" ? video.url : current?.url || peekCachedResourceObjectUrl(storageKey);
    if (current?.error || video.error) return compact ? <Icon size={22} aria-hidden /> : <span className="canvas-assistant-meta" role="status">预览暂时无法显示<Button size="small" onClick={() => attachment.kind === "video" ? video.retry() : setRetry(value => value + 1)}>重读预览</Button></span>;
    if (!url) return compact ? <Icon size={22} aria-hidden /> : <span className="canvas-assistant-meta" role="status">正在读取预览…</span>;
    const onError = () => setPreview({ identity, url: "", error: true });
    return attachment.kind === "image" ? <img src={url} alt={attachment.name} loading="lazy" onError={onError} />
        : attachment.kind === "video" ? <video src={url} aria-label={attachment.name} controls preload="metadata" onError={() => { if (!video.requestCompatible()) video.fail(); }} /> : <audio src={url} aria-label={attachment.name} controls preload="metadata" onError={onError} />;
}

export function AssistantCompactAttachment({ name, kind, preview, expanded, feedback, onRemove, removeDisabled, fileNameInTrigger }: {
    name: string;
    kind: AssistantAttachment["kind"];
    preview: ReactNode;
    expanded?: ReactNode;
    feedback?: ReactNode;
    onRemove?: () => void;
    removeDisabled?: boolean;
    fileNameInTrigger?: boolean;
}) {
    const showFileNameInTrigger = Boolean(expanded) && fileNameInTrigger;
    const thumbnail = expanded ? <Popover trigger="click" placement="top" destroyOnHidden content={<div className="assistant-attachment-expanded">{expanded}</div>}>
        <button type="button" className={`assistant-attachment-thumbnail${showFileNameInTrigger ? " assistant-attachment-file-trigger" : ""}`} title={showFileNameInTrigger ? name : undefined} aria-label={`预览 ${name}`}>
            {preview}{showFileNameInTrigger ? <span className="assistant-attachment-name">{name}</span> : null}
        </button>
    </Popover> : <span className="assistant-attachment-file-icon">{preview}</span>;
    return <div className={`assistant-attachment-compact assistant-attachment-simple ${kind === "image" ? "assistant-attachment-image" : "assistant-attachment-file"}`}>
        {thumbnail}
        {kind !== "image" && !showFileNameInTrigger ? <Tooltip title={name} trigger={["hover", "focus"]}><span className="assistant-attachment-name" tabIndex={0}>{name}</span></Tooltip> : null}
        {onRemove ? <Tooltip title={kind === "image" ? "移除图片" : "移除文件"}><Button type="text" size="small" className="assistant-attachment-remove" aria-label={`移除 ${name}`} disabled={removeDisabled} icon={<X size={16} strokeWidth={2.5} />} onClick={onRemove} /></Tooltip> : null}
        {feedback}
    </div>;
}
export function AssistantAttachmentOptions({ attachment, onChange }: {
    attachment: AssistantAttachment;
    onChange: (attachment: AssistantAttachment) => void;
}) {
    const error = attachmentRangeError(attachment);
    return <div className="assistant-attachment-options">
        <label>素材用途<Select size="small" aria-label={`${attachment.name} 的用途`} value={attachment.purpose} options={assistantAttachmentPurposes(attachment.kind)}
            labelRender={({ value }) => ASSISTANT_ATTACHMENT_PURPOSES.find(item => item.value === value)?.label || value}
            onChange={purpose => onChange({ ...attachment, purpose })} /></label>
        {(attachment.kind === "video" || attachment.kind === "audio") ? <div>
            <span>引用片段（秒）</span>
            <div className="canvas-assistant-attachment-range">
                <InputNumber size="small" min={0} changeOnBlur={false} aria-label={`${attachment.name} 起始秒`} placeholder="起始秒" value={attachment.start} onChange={start => onChange({ ...attachment, start: start ?? undefined })} />
                <span>—</span><InputNumber size="small" min={0} changeOnBlur={false} aria-label={`${attachment.name} 结束秒`} placeholder="结束秒" value={attachment.end} onChange={end => onChange({ ...attachment, end: end ?? undefined })} />
            </div>
        </div> : null}
        {error ? <span className="assistant-attachment-range-error" role="status">{error}</span> : null}
    </div>;
}
