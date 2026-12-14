import { App } from "antd";
import { useCallback, type Dispatch, type SetStateAction } from "react";
import { canvasGenerationConfigIssueNode, canvasGenerationConfigIssueTitle, clearCanvasGenerationConfigIssue } from "@/lib/canvas/canvas-generation-config-issue";
import { generationConfigIssue, type AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";

export function useCanvasGenerationConfigCheck(setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>) {
    const { message } = App.useApp();
    return useCallback((nodeId: string, config: AiConfig, model = config.model) => {
        const issue = generationConfigIssue(config, model);
        setNodes(current => current.map(node => {
            if (node.id !== nodeId) return node;
            return issue ? canvasGenerationConfigIssueNode(node, issue) : clearCanvasGenerationConfigIssue(node);
        }));
        if (issue) message.error(canvasGenerationConfigIssueTitle(issue));
        return !issue;
    }, [message, setNodes]);
}
