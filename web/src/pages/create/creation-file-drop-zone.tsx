import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { FileDown } from "lucide-react";
import { ASSISTANT_ATTACHMENT_LIMIT, type AssistantAttachmentFileType } from "@/lib/assistant-attachment-files";
import type { VideoFrameRole } from "@/lib/video-mode";

export function CreationFileDropZone({ children, className, disabled, fileTypes, remaining, limit = ASSISTANT_ATTACHMENT_LIMIT, onFiles }: {
    children: ReactNode;
    className: string;
    disabled: boolean;
    fileTypes: readonly AssistantAttachmentFileType[];
    remaining: number;
    limit?: number;
    onFiles: (files: File[], role?: VideoFrameRole) => void;
}) {
    const [dragging, setDragging] = useState(false);
    const depth = useRef(0);
    const clear = () => { depth.current = 0; setDragging(false); };
    const isFileDrag = (event: DragEvent<HTMLElement>) => event.currentTarget.contains(event.target as Node) && event.dataTransfer.types.includes("Files");
    const frameAt = (event: DragEvent<HTMLElement>) => {
        const role = event.target instanceof Element && event.target.closest<HTMLElement>("[data-video-frame]")?.dataset.videoFrame;
        return role === "first" || role === "last" ? role : undefined;
    };
    useEffect(() => { clear(); }, [disabled, fileTypes, remaining]);
    useEffect(() => {
        const escape = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };
        window.addEventListener("blur", clear);
        window.addEventListener("dragend", clear);
        window.addEventListener("drop", clear);
        window.addEventListener("keydown", escape);
        return () => {
            window.removeEventListener("blur", clear);
            window.removeEventListener("dragend", clear);
            window.removeEventListener("drop", clear);
            window.removeEventListener("keydown", escape);
        };
    }, []);
    return <section className={className}
        onDragEnterCapture={event => {
            if (!isFileDrag(event)) return;
            event.preventDefault(); event.stopPropagation();
            if (!disabled) { depth.current += 1; setDragging(true); }
        }}
        onDragOverCapture={event => {
            if (!isFileDrag(event)) return;
            event.preventDefault(); event.stopPropagation();
            event.dataTransfer.dropEffect = disabled || (!remaining && !frameAt(event)) || !fileTypes.length ? "none" : "copy";
        }}
        onDragLeaveCapture={event => {
            if (!event.currentTarget.contains(event.target as Node) || !depth.current) return;
            event.stopPropagation(); depth.current = Math.max(0, depth.current - 1);
            if (!depth.current) setDragging(false);
        }}
        onDropCapture={event => {
            if (!isFileDrag(event)) return;
            event.preventDefault(); event.stopPropagation(); clear();
            if (!disabled) onFiles(Array.from(event.dataTransfer.files), frameAt(event));
        }}>
        {children}
        {dragging ? <div className="creation-file-drop" role="status" aria-atomic="true">
            <div className="creation-file-drop-content">
                <span className="creation-file-drop-icon"><FileDown size={48} strokeWidth={1.5} aria-hidden /></span>
                <h2>{!remaining ? "附件数量已达上限" : !fileTypes.length ? "当前模型不支持参考文件" : "在此处拖放文件"}</h2>
                <p>{!remaining ? "请先移除附件，再添加文件" : !fileTypes.length ? "请切换支持参考素材的模型" : "松开以添加参考素材"}</p>
                <p>每条消息最多 {limit} 个附件 · 还可添加 {remaining} 个</p>
                {fileTypes.length ? <ul aria-label="支持的文件格式">{fileTypes.map(type => <li key={type.kind}><strong>{type.label}</strong><span>{type.extensions.join("、")}</span></li>)}</ul> : null}
                <p className="creation-file-drop-note">{fileTypes.some(type => type.kind === "file") ? "文本文件需使用 UTF-8 编码；暂不支持 PDF、Word、Excel、PPT。" : "仅支持当前模式和模型可用的参考素材。"}<br />不支持的文件会自动跳过并提示。</p>
            </div>
        </div> : null}
    </section>;
}
