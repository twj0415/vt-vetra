import { useMemo, useRef, useState } from "react";
import { Popover } from "antd";
import { useQuery } from "@tanstack/react-query";

import { cn } from "@/lib/utils";
import { CATALOG_CATEGORIES, type CatalogCategory } from "@/lib/generation-failure/catalog";
import { getModelCallHealth, type ModelCallHealth } from "@/services/api/request-logs";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { QUERY_KEYS } from "@/constants/query-keys";

const RECENT_SLOTS = 10;


/** 只在选择器打开时读取；记录来自本机请求日志，后端不可用时不展示伪造状态。 */
export function useModelCallHealth(open: boolean) {
    // 用户在创作快捷设置或基础设置中关闭后，不请求也不展示。
    const visible = useCreationPreferencesStore((state) => state.preferences.showModelCallHealth !== false);
    const query = useQuery({
        queryKey: QUERY_KEYS.modelCallHealth,
        queryFn: ({ signal }) => getModelCallHealth(signal),
        enabled: open && visible,
        // 每次打开都后台重读，刚结束的请求立即可见；重读期间先显示上次结果。
        staleTime: 0,
        retry: false,
    });
    return useMemo(() => {
        const models = new Map<string, ModelCallHealth>();
        const channels = new Map<string, ModelCallHealth>();
        for (const item of query.data?.models || []) models.set(healthKey(item.channelId, item.model || ""), item);
        for (const item of query.data?.channels || []) channels.set(item.channelId, item);
        return {
            loaded: visible && query.isSuccess,
            forModel: (channelId: string, model: string) => models.get(healthKey(channelId, model)),
            forChannel: (channelId: string) => channels.get(channelId),
        };
    }, [query.data, query.isSuccess, visible]);
}

function healthKey(channelId: string, model: string) {
    return `${channelId}\u0000${model}`;
}

function healthSummary(health?: ModelCallHealth) {
    const results = health?.recentResults || [];
    const success = results.filter(Boolean).length;
    return { results, success, failed: results.length - success };
}

export function ModelRecentHealthTrack({ health, inPopover = false }: { health?: ModelCallHealth; inPopover?: boolean }) {
    const { results, success, failed } = healthSummary(health);
    const title = results.length ? `最近 ${results.length} 次调用：${success} 成功，${failed} 失败` : "近期暂无调用记录";
    return (
        <span className={cn("model-call-health-track", inPopover && "in-popover")} role="img" aria-label={title} title={inPopover ? undefined : title}>
            {Array.from({ length: RECENT_SLOTS }, (_, index) => {
                const state = index < results.length ? (results[index] ? "is-success" : "is-failed") : "is-empty";
                return <span key={index} className={cn("model-call-health-pill", state)} />;
            })}
        </span>
    );
}

export function ModelHealthBadge({ health }: { health?: ModelCallHealth }) {
    const badgeRef = useRef<HTMLSpanElement>(null);
    const [popupZIndex, setPopupZIndex] = useState<number>();
    const handleOpenChange = (open: boolean) => {
        if (!open) return;
        // Cascader 不向选项提供浮层层级上下文；挂到 body 的详情需高于实际菜单。
        const menu = badgeRef.current?.closest<HTMLElement>(".channel-model-select-popup");
        const menuZIndex = menu ? Number.parseInt(getComputedStyle(menu).zIndex, 10) : NaN;
        setPopupZIndex(Number.isFinite(menuZIndex) ? menuZIndex + 1 : undefined);
    };
    const { results, success, failed } = healthSummary(health);
    const label = results.length ? `${success}/${results.length}` : "暂无";
    const code = health?.lastFailureCode;
    const reason = code && Object.hasOwn(CATALOG_CATEGORIES, code) ? CATALOG_CATEGORIES[code as CatalogCategory].short : undefined;
    const sample24h = health?.sampleCount24h || 0;
    const rate24h = sample24h ? `${Math.round(((health?.successCount24h || 0) / sample24h) * 100)}%` : "暂无数据";
    const content = (
        <div className="model-call-health-popover">
            <div className="model-call-health-popover-head">
                <strong>最近 {RECENT_SLOTS} 次调用</strong>
                <span className={cn(failed > 0 && "has-failures")}>{results.length ? `${success} 成功 / ${failed} 失败` : "暂无调用记录"}</span>
            </div>
            <ModelRecentHealthTrack health={health} inPopover />
            {reason && <div className="model-call-health-popover-head"><strong>上次调用失败</strong><span className="has-failures">{reason}</span></div>}
            <div className="model-call-health-popover-head">
                <strong>近 24 小时成功率</strong>
                <span>{rate24h}</span>
            </div>
            <p className="model-call-health-popover-meta">
                24 小时内 {sample24h} 次{health?.lastCalledAt ? ` · 最近 ${new Date(health.lastCalledAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}
            </p>
            <p className="model-call-health-popover-meta">绿成功 · 红失败 · 灰无记录，左旧右新</p>
        </div>
    );
    return (
        <Popover content={content} trigger="hover" placement="topRight" arrow={false} mouseEnterDelay={0.3} zIndex={popupZIndex} onOpenChange={handleOpenChange} classNames={{ root: "model-call-health-popover-root" }}>
            <span ref={badgeRef} className={cn("model-call-health-badge", !results.length && "is-empty")}>
                {/* 圆点和文字各占固定宽度，所有行的圆点、文字上下对齐。 */}
                <ModelRecentHealthTrack health={health} />
                <span className="model-call-health-label">{label}</span>
            </span>
        </Popover>
    );
}
