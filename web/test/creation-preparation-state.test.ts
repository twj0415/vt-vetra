import { expect, test } from "bun:test";
import { resolveCreationPreparation } from "@/pages/create/creation-preparation-state";
import type { AssistantTurn } from "@/services/api/agent-assistant";

const turn = (overrides: Partial<AssistantTurn> = {}) => ({
    turnId: "turn-1",
    clientRequestId: "context:request-1",
    generationPreparation: "image" as const,
    generationContext: {
        schemaVersion: 1 as const,
        status: "ready" as const,
        operation: "create" as const,
        rawPrompt: "猫",
        prompt: "猫",
        historyRevision: "revision-1",
        constraints: [],
        references: [],
    },
    error: null,
    cancelled: false,
    ...overrides,
});

test("creation preparation distinguishes a settled turn from a ready one", () => {
    const ready = turn({ completedAt: "2026-12-11T00:00:00Z" });
    expect(resolveCreationPreparation("context:request-1", [ready])).toEqual({ state: "ready", turn: ready });
    expect(resolveCreationPreparation("context:request-2", [ready])).toEqual({ state: "waiting" });
    expect(resolveCreationPreparation("context:request-1", [turn({ generationContext: { status: "needs_clarification", question: "修改哪一张？" } })])).toEqual({ state: "settled" });
    expect(resolveCreationPreparation("context:request-1", [turn({ generationContext: { status: "not_generation", reply: "先聊聊创作方向。" } })])).toEqual({ state: "settled" });
});

test("creation preparation retains failure, cancellation and incomplete-completion semantics", () => {
    expect(resolveCreationPreparation("context:request-1", [turn({ error: "上游不可用" })])).toEqual({ state: "failed", message: "上游不可用", error: true });
    expect(resolveCreationPreparation("context:request-1", [turn({ cancelled: true, error: null })])).toEqual({ state: "failed", message: "生成准备尚未返回可用结果，可从原消息重试。", error: true });
    expect(resolveCreationPreparation("context:request-1", [turn({ generationContext: undefined, completedAt: "2026-12-11T00:00:00Z" })])).toEqual({ state: "failed", message: "生成准备尚未返回可用结果，可从原消息重试。", error: false });
});
