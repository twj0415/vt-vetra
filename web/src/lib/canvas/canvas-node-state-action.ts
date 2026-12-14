import type { GenerationStateAction } from "@/lib/generation-state-view";

/** 卡片和任务列表只暴露已连接的操作；缺少入口时明确显示「详情」。 */
export function resolveCanvasNodeStateAction(action: GenerationStateAction | null, handlers: {
    retry?: () => void;
    reload?: () => void;
    retrieve?: () => void;
    details?: () => void;
    edit?: () => void;
    upload?: () => void;
    checkChannel?: () => void;
}): { action: GenerationStateAction; run: () => void } | null {
    if (!action) return null;
    if (action === "check_channel" && handlers.checkChannel) return { action, run: handlers.checkChannel };
    const fallback = handlers.details ? { action: "details" as const, run: handlers.details } : null;
    const run = action === "retry" || action === "retry_failed" || action === "history" ? handlers.retry
        : action === "retrieve" ? handlers.retrieve
        : action === "reload" || action === "save" ? handlers.reload
        : action === "edit_prompt" || action === "edit_settings" || action === "edit_references" || action === "edit_input" ? handlers.edit
        : action === "reupload" ? handlers.upload
        : handlers.details;
    return run ? { action: ["check_channel", "reconnect"].includes(action) ? "details" : action, run } : fallback;
}
