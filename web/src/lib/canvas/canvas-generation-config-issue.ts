import type { GenerationConfigIssue } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";

export function canvasGenerationConfigIssueTitle(issue: GenerationConfigIssue) {
    switch (issue.reason) {
        case "api_key_missing": return "缺少 API Key";
        case "base_url_missing": return "缺少服务地址";
        case "workflow_missing": return "工作流未配置";
        case "model_missing": return "模型不可用";
    }
}

export function canvasGenerationConfigIssueNode(node: CanvasNodeData, issue: GenerationConfigIssue): CanvasNodeData {
    const hasResult = Boolean(node.metadata?.content || node.metadata?.storageKey);
    return { ...node, metadata: { ...node.metadata, generationConfigIssue: issue, ...(hasResult || node.metadata?.taskId ? {} : { status: "error" }) } };
}

export function clearCanvasGenerationConfigIssue(node: CanvasNodeData): CanvasNodeData {
    const metadata = node.metadata;
    if (!metadata?.generationConfigIssue) return node;
    return {
        ...node,
        metadata: {
            ...metadata,
            generationConfigIssue: undefined,
            status: metadata.status === "error" && !metadata.taskId && !metadata.errorDetails ? "idle" : metadata.status,
        },
    };
}
