import { FileText } from "lucide-react";

import { AIMessageMarkdown } from "@/components/ai/ai-message-markdown";
import { useUpstreamNodes } from "@/components/canvas/canvas-node-graph-context";
import { canvasDocumentSource } from "@/lib/canvas/canvas-document-source";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";

type MarkdownNodeContentProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
};

/**
 * Markdown 展示节点。
 *
 * 内容取自身 metadata.content；为空时回落到上游文本素材——这样「AI 写文档 → 连一根线 →
 * 排版好的文档」不需要先把内容搬进本节点。上游取用统一经 CanvasNodeGraphContext，
 * 判定文本素材复用注册表的 resourceKind，不在这里另立一套判断。
 */
export function MarkdownNodeContent({ node, theme }: MarkdownNodeContentProps) {
    const upstream = useUpstreamNodes(node.id);
    const source = canvasDocumentSource(node, upstream);

    if (!source.trim()) {
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.muted }}>
                <FileText className="size-5 opacity-60" />
                <span style={{ fontSize: "var(--fs-label)" }}>连接文本节点，或双击打开文档</span>
            </div>
        );
    }

    return (
        <div className="flex size-full min-h-0 flex-col" data-canvas-browse style={{ color: theme.node.text }}>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-3"
                data-canvas-wheel-scroll data-canvas-wheel-intent>
                <AIMessageMarkdown>{source}</AIMessageMarkdown>
            </div>
            <div className="shrink-0 border-t px-4 py-1.5 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                {source.length.toLocaleString()} 字
            </div>
        </div>
    );
}
