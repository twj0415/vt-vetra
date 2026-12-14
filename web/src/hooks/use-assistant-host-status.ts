import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ApiError } from "@/services/api/request";
import { resolveAssistantModel } from "@/lib/assistant-model";
import { assistantStatusNotice } from "@/lib/assistant-status";
import { getActiveUserScope, getActiveUserScopeEpoch, subscribeUserScope } from "@/lib/user-scope";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { getAgentHostStatus, restartAgentHost, type AgentHostStatus } from "@/services/api/agent-assistant";
import { flushModelConfig } from "@/services/model-config-repository";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { useEffectiveConfig } from "@/stores/use-config-store";

type Monitor = {
    scope: ReturnType<typeof captureUserScope>;
    controller: AbortController;
    timer?: ReturnType<typeof setTimeout>;
    pending?: Promise<AgentHostStatus | undefined>;
};

/** 两个助手共用连接恢复；只重新读取状态，重启仍须由用户明确触发。 */
export function useAssistantHostStatus(enabled = true) {
    const config = useEffectiveConfig();
    const selectedModel = useMemo(() => resolveAssistantModel(config), [config]);
    // 渠道数组在无关配置变化时也可能换成新引用：按内容比较，只有渠道真的变了才重新检查宿主，
    // 避免状态被清空后重查造成提示闪烁。
    const channelsKey = useMemo(() => JSON.stringify(config.channels ?? []), [config.channels]);
    const accountIdentity = useSyncExternalStore(subscribeUserScope, () => JSON.stringify([getActiveUserScope(), getActiveUserScopeEpoch()]), () => "");
    const [status, setStatus] = useState<AgentHostStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const monitor = useRef<Monitor | null>(null);

    const refresh = useCallback(async (restart = false): Promise<AgentHostStatus | undefined> => {
        const current = monitor.current;
        if (!current || current.controller.signal.aborted || !userScopeMatches(current.scope)) return;
        if (current.pending) {
            if (!restart) return current.pending;
            await current.pending;
            if (monitor.current !== current) return;
            return refresh(true);
        }
        if (current.timer) clearTimeout(current.timer);
        const active = () => monitor.current === current && !current.controller.signal.aborted && userScopeMatches(current.scope);
        setBusy(true);
        const request = (async () => {
            let next: AgentHostStatus | undefined;
            try {
                if (workspaceCapabilities().local) await flushModelConfig();
                if (!active()) return;
                if (restart) await restartAgentHost(current.controller.signal);
                if (!active()) return;
                next = await getAgentHostStatus(current.controller.signal);
            } catch (cause) {
                if (!active()) return;
                // 重试被拒绝时后端会说明是模型或凭据问题：保留这个原因，界面才会引导去配置而不是继续「重试」。
                const configReason = restart && cause instanceof ApiError && /^(model|credential)_[a-z_]+$/.test(cause.reason || "") ? cause.reason : undefined;
                next = { available: false, reason: configReason || (restart ? "host_start_failed" : "host_unreachable") };
            } finally {
                if (active()) {
                    setBusy(false);
                    current.pending = undefined;
                    const retrySoon = next && !next.available && ["host_starting", "host_unreachable", "host_start_failed"].includes(next.reason || "");
                    current.timer = setTimeout(() => { void refresh(); }, retrySoon ? 2000 : 15000);
                }
            }
            if (active() && next) { setStatus(next); return next; }
        })();
        current.pending = request;
        return request;
    }, []);

    useEffect(() => {
        setStatus(null);
        setBusy(false);
        if (!enabled) return;
        const current: Monitor = { scope: captureUserScope(), controller: new AbortController() };
        monitor.current = current;
        void refresh();
        const wake = () => { if (document.visibilityState !== "hidden") void refresh(); };
        window.addEventListener("focus", wake);
        window.addEventListener("online", wake);
        document.addEventListener("visibilitychange", wake);
        return () => {
            current.controller.abort();
            if (current.timer) clearTimeout(current.timer);
            if (monitor.current === current) monitor.current = null;
            window.removeEventListener("focus", wake);
            window.removeEventListener("online", wake);
            document.removeEventListener("visibilitychange", wake);
        };
    }, [enabled, accountIdentity, config.assistantModel, config.textModel, channelsKey, refresh]);

    const notice = status && !status.available ? assistantStatusNotice(status.reason) : null;
    const modelBlocked = !selectedModel || notice?.action === "model-settings";
    return { status, busy, refresh, setStatus, notice, selectedModel, modelBlocked };
}
