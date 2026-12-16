import { Button, Tooltip } from "antd";
import { ChevronLeft, ChevronRight, Download, FileText } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppDialog } from "@/components/ui/product/app-modal";
import { getActiveUserScope, getActiveUserScopeEpoch, subscribeUserScope } from "@/lib/user-scope";
import { assertUserScope, captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { resourceStorageKey } from "@/services/api/resources";
import { ASSISTANT_ATTACHMENT_PURPOSES } from "@/services/assistant-attachments";
import { getCachedResourceBlob } from "@/services/resource-blob-cache";
import { downloadOwnedOrBrowserMedia, supportsNativeOwnedMediaSave, saveOwnedOrBrowserBlob } from "@/services/desktop-media-save";
import { AttachmentPreview } from "./assistant-attachments";
import { AssistantPdfPreview } from "./assistant-pdf-preview";
import "./assistant-message-attachments.css";
import { getErrorMessage } from "@/lib/errors";

const MAX_TEXT_BYTES = 256 * 1024;

function AttachmentFileContent({ attachment }: { attachment: AssistantAttachment }) {
    const [content, setContent] = useState<{ text?: string; pdf?: Blob; notice?: string; error?: string } | null>(null);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let active = true;
        const expected = captureUserScope();
        setContent(null);
        const load = async () => {
            const isPdf = attachment.mimeType === "application/pdf" || /\.pdf$/i.test(attachment.name);
            const isDocx = /\.docx$/i.test(attachment.name);
            const isText = attachment.mimeType.startsWith("text/") || /\.(txt|md|csv|json|html?|xml)$/i.test(attachment.name);
            if (!isPdf && !isDocx && !isText) return { notice: "此格式暂不支持在线预览，可下载后查看。" };
            assertUserScope(expected);
            const blob = await getCachedResourceBlob(resourceStorageKey(attachment.resourceId));
            assertUserScope(expected);
            if (!blob) throw new Error("文件暂时无法读取，请重试。");
            if (!active) return null;
            if (isPdf) return { pdf: blob };
            if (isDocx) {
                if (blob.size > 16 * 1024 * 1024) return { notice: "文档较大，请下载后查看完整内容。" };
                const { extractRawText } = await import("mammoth");
                const result = await extractRawText({ arrayBuffer: await blob.arrayBuffer() });
                return { text: result.value.slice(0, MAX_TEXT_BYTES), notice: result.value.length > MAX_TEXT_BYTES ? "仅预览部分正文，下载可查看完整内容。" : undefined };
            }
            return { text: await blob.slice(0, MAX_TEXT_BYTES).text(), notice: blob.size > MAX_TEXT_BYTES ? "仅预览前 256 KB，下载可查看完整内容。" : undefined };
        };
        void load().then(value => { if (active && userScopeMatches(expected) && value) setContent(value); }).catch(() => {
            if (active && userScopeMatches(expected)) setContent({ error: "文件暂时无法读取，请重试或下载后查看。" });
        });
        return () => { active = false; };
    }, [attachment.resourceId, attachment.name, attachment.mimeType, retry]);
    if (!content) return <p role="status">正在读取文件…</p>;
    if (content.error) return <div role="alert">{content.error}<Button aria-label="重试文件预览" onClick={() => setRetry(value => value + 1)}>重试</Button></div>;
    return <>{content.notice ? <p role="status">{content.notice}</p> : null}{content.pdf ? <AssistantPdfPreview file={content.pdf} name={attachment.name} /> : content.text !== undefined ? <pre className="assistant-message-file-text thin-scrollbar">{content.text || "文件内容为空"}</pre> : <FileText size={40} aria-hidden />}</>;
}

export function AssistantMessageAttachments({ attachments, showPurpose = false, renderTriggers }: {
    attachments: AssistantAttachment[];
    showPurpose?: boolean;
    renderTriggers?: (select: (position: number) => void) => ReactNode;
}) {
    const accountIdentity = useSyncExternalStore(subscribeUserScope, () => JSON.stringify([getActiveUserScope(), getActiveUserScopeEpoch()]), () => "");
    const expected = useMemo(() => captureUserScope(), [accountIdentity]);
    const [selection, setSelection] = useState<{ account: string; resourceId: string; position: number } | null>(null);
    const [saving, setSaving] = useState(false), [error, setError] = useState("");
    useEffect(() => { setSaving(false); setError(""); setSelection(null); }, [accountIdentity]);
    const index = selection?.account === accountIdentity && attachments[selection.position]?.resourceId === selection.resourceId ? selection.position : -1;
    const attachment = attachments[index];
    const select = (value: number) => { setSelection({ account: accountIdentity, resourceId: attachments[value].resourceId, position: value }); setError(""); };
    const download = async () => {
        if (!attachment || saving) return;
        setSaving(true); setError("");
        try {
            assertUserScope(expected);
            if (supportsNativeOwnedMediaSave()) {
                await downloadOwnedOrBrowserMedia({ fileName: attachment.name, resourceId: attachment.resourceId });
                return;
            }
            const blob = await getCachedResourceBlob(resourceStorageKey(attachment.resourceId));
            assertUserScope(expected);
            if (!blob) throw new Error("原文件暂不可用，请稍后重试。");
            await saveOwnedOrBrowserBlob(attachment.name, blob);
        } catch (cause) { if (userScopeMatches(expected)) setError(getErrorMessage(cause, "下载失败，请重试。")); }
        finally { if (userScopeMatches(expected)) setSaving(false); }
    };
    if (!attachments.length && !renderTriggers) return null;
    const previewMetadata = attachment && showPurpose ? [
        attachment.bytes > 0 ? `${Math.max(1, Math.round(attachment.bytes / 1024))} KB` : "已保存素材",
        ASSISTANT_ATTACHMENT_PURPOSES.find(item => item.value === attachment.purpose)?.label || "仅分析",
        attachment.durationMs ? `${(attachment.durationMs / 1000).toFixed(1)} 秒` : "",
        attachment.start !== undefined || attachment.end !== undefined ? `${attachment.start ?? 0} — ${attachment.end ?? "末尾"} 秒` : "",
    ].filter(Boolean).join(" · ") : undefined;
    return <>
        {renderTriggers ? renderTriggers(select) : <div className="assistant-message-attachments" aria-label="随消息发送的附件">{attachments.map((item, position) => <button type="button" key={`${item.resourceId}:${position}`} className={`assistant-message-attachment is-${item.kind}`} aria-label={`查看附件 ${item.name}`} onClick={() => select(position)}>
            <span className="assistant-message-attachment-preview"><AttachmentPreview attachment={item} compact /></span>
            <span className="assistant-message-attachment-details"><span className="assistant-message-attachment-name">{item.name}</span><span className="assistant-message-attachment-meta">{item.kind === "file" ? item.name.split(".").pop()?.toUpperCase() || "文件" : item.kind === "image" ? "图片" : item.kind === "video" ? "视频" : "音频"}{item.bytes > 0 ? ` · ${Math.max(1, Math.round(item.bytes / 1024))} KB` : ""}</span></span>
        </button>)}</div>}
        {attachment ? <AppDialog open title={attachment.name} subtitle={previewMetadata} size="wide" onClose={() => setSelection(null)} footer={<div className="assistant-message-preview-footer">
            <div className="assistant-message-preview-navigation">{attachments.length > 1 ? <><Tooltip title="上一个附件"><Button type="text" aria-label="上一个附件" disabled={index === 0} icon={<ChevronLeft size={18} />} onClick={() => select(index - 1)} /></Tooltip><span aria-live="polite">{index + 1} / {attachments.length}</span><Tooltip title="下一个附件"><Button type="text" aria-label="下一个附件" disabled={index === attachments.length - 1} icon={<ChevronRight size={18} />} onClick={() => select(index + 1)} /></Tooltip></> : null}</div>
            <Tooltip title="下载附件"><Button type="text" aria-label="下载附件" loading={saving} icon={<Download size={18} />} onClick={() => void download()} /></Tooltip>
        </div>}><div className="assistant-message-preview" key={`${accountIdentity}:${attachment.resourceId}`} tabIndex={0} aria-label="附件预览内容" onKeyDown={event => { if (event.target !== event.currentTarget) return; if (event.key === "ArrowLeft" && index > 0) { event.preventDefault(); select(index - 1); } if (event.key === "ArrowRight" && index + 1 < attachments.length) { event.preventDefault(); select(index + 1); } }}>
            {attachment.kind === "file" ? <AttachmentFileContent attachment={attachment} /> : <AttachmentPreview attachment={attachment} />}
        </div>{error ? <p role="alert">{error}</p> : null}</AppDialog> : null}
    </>;
}
