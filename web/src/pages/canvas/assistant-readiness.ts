import { ASSISTANT_MODEL_UNSAVED_TEXT, getAgentHostStatus, type AgentHostStatus } from "@/services/api/agent-assistant";
import { resolveAssistantModel } from "@/lib/assistant-model";
import { assistantStatusNotice } from "@/lib/assistant-status";
import { ApiError, getTransportFailureKind } from "@/services/api/request";
import { flushModelConfig, getModelConfigPersistenceState } from "@/services/model-config-repository";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { decodeChannelModel, effectiveConfigForCustomChannels, useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

class AssistantNotReadyError extends Error {
    constructor(readonly reason?: string) { super(assistantStatusNotice(reason).text); }
}

export function isAssistantConnectionFailure(error: unknown): boolean {
    return error instanceof AssistantNotReadyError
        ? ["host_starting", "host_unreachable", "host_start_failed"].includes(error.reason || "")
        : error instanceof ApiError && (error.retryable || Boolean(getTransportFailureKind(error)));
}

function currentAssistantModel() {
    const config = effectiveConfigForCustomChannels(useConfigStore.getState().config, useUserStore.getState().features.customChannelsEnabled);
    return resolveAssistantModel(config);
}

export const ASSISTANT_MODEL_CHANGED_TEXT = "助手模型已变更，请确认模型后重新发送";

/** 保存或等待启动期间可能切换了渠道，发送前核对本地选择和宿主实际使用的模型。 */
export async function prepareAssistantSend(signal: AbortSignal, selected: string) {
    const expected = decodeChannelModel(selected);
    if (!expected) throw new AssistantNotReadyError("model_not_configured");
    if (workspaceCapabilities().local) {
        await flushModelConfig();
        const persistence = getModelConfigPersistenceState();
        if (persistence.dirty || persistence.status === "error") throw new Error(ASSISTANT_MODEL_UNSAVED_TEXT);
    }
    const ready = await waitForAssistant(signal);
    const model = ready.model;
    if (currentAssistantModel() !== selected || (model && (model.channelId !== expected.channelId || model.id !== expected.model))) {
        throw new Error(ASSISTANT_MODEL_CHANGED_TEXT);
    }
    return ready;
}

/** Only wait before dispatch. Never replay a chat whose outcome might already include writes. */
export async function waitForAssistant(signal: AbortSignal, readStatus = getAgentHostStatus, attempts = 20): Promise<AgentHostStatus> {
    for (let attempt = 0; attempt < attempts; attempt++) {
        signal.throwIfAborted();
        try {
            const status = await readStatus(signal);
            signal.throwIfAborted();
            if (status.available) return status;
            throw new AssistantNotReadyError(status.reason);
        } catch (error) {
            signal.throwIfAborted();
            if (!isAssistantConnectionFailure(error)) throw error;
        }
        if (attempt + 1 === attempts) break;
        await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(timer); reject(new DOMException("Stopped", "AbortError")); };
            const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 500);
            signal.addEventListener("abort", abort, { once: true });
        });
    }
    throw new AssistantNotReadyError("host_unreachable");
}
