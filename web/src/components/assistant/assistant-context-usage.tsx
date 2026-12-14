import { Popover } from "antd";
import { useRef, useState } from "react";
import { resolveAssistantModel } from "@/lib/assistant-model";
import { textModelLimits } from "@/lib/model-capabilities";
import { decodeChannelModel, useEffectiveConfig } from "@/stores/use-config-store";
import type { AssistantContextUsage } from "@/services/api/agent-assistant";
import "./assistant-context-usage.css";

const tokenCount = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1, notation: "compact", compactDisplay: "short" });
function formatTokens(value: number) {
    return value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : tokenCount.format(value);
}

export function AssistantContextUsageIndicator({ usage, busy }: { usage?: AssistantContextUsage | null; busy: boolean }) {
    const config = useEffectiveConfig();
    const [open, setOpen] = useState(false);
    const pointerFocus = useRef(false);
    const [supportsHover] = useState(() => globalThis.matchMedia?.("(hover: hover)").matches ?? true);
    const selected = decodeChannelModel(resolveAssistantModel(config));
    if (!selected) return null;
    const profile = config.channels.find(channel => channel.id === selected.channelId)?.modelProfiles?.find(item => item.model === selected.model && item.capability === "text");
    const limits = textModelLimits(profile?.capabilityConfig?.text);
    // Idle selection may already differ from the previous request's model.
    const window = busy && usage ? usage.contextWindow : limits.contextWindow;
    const reserve = busy && usage ? usage.outputReserveTokens : limits.maxOutputTokens;
    const used = usage?.usedTokens;
    const known = typeof used === "number" && Number.isFinite(used) && used >= 0;
    const percent = known ? Math.round(used / window * 100) : null;
    const progress = known ? Math.min(100, Math.max(0, used / window * 100)) : 0;
    const warning = known && used + reserve >= window;
    const label = percent === null ? "上下文用量：暂无用量数据" : `上下文用量：约 ${percent}% 已用`;
    return <Popover open={open} onOpenChange={setOpen} trigger={supportsHover ? ["hover", "click"] : ["click"]} placement="top" arrow={false}
        classNames={{ root: "assistant-context-usage-popover" }} content={<div className={`assistant-context-usage-detail${warning ? " is-warning" : ""}`}>
            <span className="assistant-context-usage-title">上下文窗口</span>
            <div className="assistant-context-usage-progress">
                <div className="assistant-context-usage-bar" role={known ? "meter" : undefined} aria-label={known ? "上下文用量" : undefined}
                aria-valuemin={known ? 0 : undefined} aria-valuemax={known ? 100 : undefined} aria-valuenow={known ? progress : undefined}
                aria-valuetext={known ? `约 ${percent}% 已用` : undefined} aria-hidden={!known || undefined}>
                    <div className="assistant-context-usage-fill" style={{ width: `${progress}%` }} />
                </div>
                <strong>{percent === null ? "—" : `${percent}%`}</strong>
            </div>
            <div className="assistant-context-usage-values">
                <span>{known ? `约 ${formatTokens(used)} / ${formatTokens(window)} token` : `暂无用量数据 · ${formatTokens(window)} token`}</span>
            </div>
        </div>}>
        <button type="button" className={`assistant-context-usage${warning ? " is-warning" : ""}`} aria-label={label}
            onPointerDown={() => { pointerFocus.current = true; }}
            onFocus={() => { if (!pointerFocus.current) setOpen(true); pointerFocus.current = false; }}
            onBlur={() => { pointerFocus.current = false; setOpen(false); }}
            aria-expanded={open} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}>
            <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
                <circle className="assistant-context-usage-track" cx="10" cy="10" r="7" fill="none" strokeWidth="2.5" />
                {known ? <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="2.5" pathLength="100"
                    strokeDasharray={`${Math.min(100, Math.max(0, percent!))} 100`} transform="rotate(-90 10 10)" strokeLinecap="round" /> : null}
            </svg>
        </button>
    </Popover>;
}
