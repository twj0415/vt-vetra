import { useRef, type ReactNode } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { CanvasNodeContent, CanvasPreviewImage } from "./canvas-node-content";

type Props = {
    node: CanvasNodeData;
    projectId: string;
    theme: CanvasTheme;
    readOnly: boolean;
    panel: ReactNode;
    members?: CanvasNodeData[];
    onLocate?: (id: string) => void;
    onClose: () => void;
    renderNodeContent: (node: CanvasNodeData) => ReactNode;
    onContentChange: (id: string, value: string) => void;
};

export function CanvasExpandedNode({ node, projectId, theme, readOnly, panel, members, onLocate, onClose, renderNodeContent, onContentChange }: Props) {
    const textarea = useRef<HTMLTextAreaElement>(null);
    const compact = Boolean(panel);
    const source = node.metadata?.composerContent || node.metadata?.prompt;
    return (
        <AppModal open centered title={node.title} footer={null} destroyOnHidden width={compact ? "min(860px, 94vw)" : "min(1380px, 94vw)"} onCancel={onClose}>
            <div data-canvas-no-zoom data-canvas-wheel-scroll className="thin-scrollbar relative max-h-[80vh] overflow-auto overscroll-contain">
                {node.type === CanvasNodeType.Frame ? (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
                        {!members?.length && <p>组内暂无内容</p>}
                        {members?.map(child => (
                            <button key={child.id} type="button" disabled={!onLocate} className="min-w-0 rounded-[var(--r-md)] border border-foreground/10 p-2 text-left enabled:hover:bg-foreground/5 focus-visible:outline-2" onClick={() => onLocate?.(child.id)}>
                                <div className="relative h-32 overflow-hidden text-sm">
                                    {child.type === CanvasNodeType.Image ? <CanvasPreviewImage node={child} /> : <p className="line-clamp-5 whitespace-pre-wrap">{child.metadata?.prompt || (child.type === CanvasNodeType.Text || child.type === CanvasNodeType.Markdown ? child.metadata?.content : child.title)}</p>}
                                </div>
                                <div className="mt-2 truncate font-medium">{child.title}</div>
                            </button>
                        ))}
                    </div>
                ) : node.type === CanvasNodeType.Script ? (
                    <div className="select-text whitespace-pre-wrap leading-7">
                        {node.metadata?.storyboard?.rows.map(row => <section key={row.id} className="border-b border-foreground/10 py-3">
                            <h3 className="font-semibold">镜头 {row.shotNumber} · {row.durationSeconds} 秒</h3>
                            {[row.plotDescription, row.narrativeIntent, row.imageGenerationPrompt, row.videoMotionPrompt, row.dialogue].filter(Boolean).join("\n")}
                        </section>)}
                    </div>
                ) : panel ? (
                    readOnly ? <p className="select-text whitespace-pre-wrap">{source || "暂无提示词"}</p> : panel
                ) : (
                    <div className="relative h-[76vh] min-h-0" inert={readOnly && node.type === CanvasNodeType.BatchTable}>
                        <CanvasNodeContent node={node} theme={theme} selected isEditingContent={false} textareaRef={textarea}
                            isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false}
                            renderNodeContent={renderNodeContent} drawingProjectId={projectId} expandedView mediaActive scale={1} mentionReferences={[]}
                            onContentChange={readOnly ? () => {} : onContentChange} onStopEditing={onClose} />
                    </div>
                )}
            </div>
        </AppModal>
    );
}
