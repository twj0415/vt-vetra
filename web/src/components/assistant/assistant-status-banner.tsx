import { Button } from "antd";
import { CircleAlert, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { AssistantStatusNotice } from "@/lib/assistant-status";
import "./assistant-status-banner.css";

const icons = { info: Info, loading: LoaderCircle, warning: TriangleAlert, error: CircleAlert };

export type AssistantNotice = {
    text: string;
    tone?: keyof typeof icons;
    actionLabel?: string;
    onAction?: () => void;
    busy?: boolean;
    disabled?: boolean;
    onClose?: () => void;
    required?: boolean;
};

export function hostStatusBanner(notice: AssistantStatusNotice, busy: boolean, onSettings: () => void, onRetry: () => void): AssistantNotice {
    return {
        ...notice,
        busy: notice.action === "retry" && busy,
        onAction: notice.action === "model-settings" ? onSettings : onRetry,
    };
}

/** 短消息只临时覆盖当前状态，重复触发时重新计时。 */
export function useAssistantFeedback(scope: string) {
    const [feedback, setFeedback] = useState<AssistantNotice | null>(null);
    const clearFeedback = useCallback(() => setFeedback(null), []);
    const notify = useCallback((text: string, tone: "info" | "warning" = "warning") => {
        setFeedback({ text, tone, onClose: clearFeedback });
    }, [clearFeedback]);
    useEffect(clearFeedback, [clearFeedback, scope]);
    useEffect(() => {
        if (!feedback) return;
        const timer = window.setTimeout(clearFeedback, 3000);
        return () => window.clearTimeout(timer);
    }, [clearFeedback, feedback]);
    return { feedback, notify, clearFeedback };
}

export function AssistantStatusBanner({ notice, feedback }: { notice?: AssistantNotice | null; feedback?: AssistantNotice | null }) {
    const [dismissed, setDismissed] = useState(false);
    useEffect(() => setDismissed(false), [notice?.text, notice?.tone]);
    const current = feedback || (dismissed ? null : notice);
    if (!current) return null;
    const { tone = "warning", text, actionLabel, onAction, busy, disabled, onClose, required } = current;
    const Icon = icons[tone];
    return <div className="assistant-status-banner" data-tone={tone} data-canvas-no-zoom>
        <Icon size={16} className={tone === "loading" ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden />
        <span role={tone === "error" ? "alert" : "status"} data-canvas-wheel-scroll>{text}</span>
        {actionLabel && onAction ? <Button className="assistant-status-action" type="text" size="small" autoInsertSpace={false} loading={busy} disabled={disabled} onClick={onAction}>{actionLabel}</Button> : null}
        {!required ? <Button type="text" size="small" aria-label="关闭操作提示" icon={<X size={15} aria-hidden />} onClick={onClose ?? (() => setDismissed(true))} /> : null}
    </div>;
}
