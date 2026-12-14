import type { AssistantTurn } from "@/services/api/agent-assistant";

export type CreationPreparationTurn = Pick<AssistantTurn, "clientRequestId" | "turnId" | "generationContext" | "error" | "cancelled" | "completedAt">;

export type CreationPreparationState =
    | { state: "waiting" }
    | { state: "ready"; turn: CreationPreparationTurn }
    | { state: "settled" }
    | { state: "failed"; message: string; error: boolean };

export function resolveCreationPreparation(clientRequestId: string, turns: CreationPreparationTurn[]): CreationPreparationState {
    const turn = turns.find((item) => item.clientRequestId === clientRequestId);
    if (!turn) return { state: "waiting" };
    if (turn.error || turn.cancelled) {
        return {
            state: "failed",
            message: turn.error || "生成准备尚未返回可用结果，可从原消息重试。",
            error: Boolean(turn.error || turn.cancelled),
        };
    }
    if (turn.generationContext?.status === "ready") return { state: "ready", turn };
    if (turn.generationContext) return { state: "settled" };
    if (turn.completedAt) {
        return { state: "failed", message: "生成准备尚未返回可用结果，可从原消息重试。", error: false };
    }
    return { state: "waiting" };
}
