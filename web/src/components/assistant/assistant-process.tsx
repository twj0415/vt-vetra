import { Collapse } from "antd";
import { Brain, Check, ChevronDown, ChevronRight, CircleSlash, CircleX, Dot, LoaderCircle } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { aceternityMotion } from "@/lib/aceternity-motion";
import { assistantActivityAction, assistantElapsedText, assistantStateText, type AssistantActivityState } from "@/lib/assistant-activity-copy";
import { buildProcessView, progressiveTitle, type ProcessInput, type ProcessRow, type ProcessTool, type ProcessView } from "@/lib/assistant-process-model";
import "./assistant-process.css";

/** 一次工具调用；创作页旧记录（无 contentParts）也会转换成这个形状。 */
export type AssistantProcessTool = ProcessTool;
export type { ProcessGeneration as AssistantProcessGeneration } from "@/lib/assistant-process-model";

export type AssistantProcessProps = ProcessInput & {
    /** 运行中是否在顶部走秒（页面另有计时时传 false）；结束后总是带总耗时。 */
    showElapsed?: boolean;
    /** 创作页的纯状态行退出时平滑收回高度，其他入口保持原行为。 */
    animateExit?: boolean;
    receipt?: ReactNode;
};

const PANEL = "process";

const canvasIcons = { completed: Check, running: LoaderCircle, pending: Dot, interrupted: CircleSlash, failed: CircleX };

function CanvasPlan({ steps }: { steps: NonNullable<ProcessView["plan"]> }) {
    return <ol className="assistant-process-plan" aria-label="任务步骤">
        {steps.map(step => {
            const Icon = canvasIcons[step.state];
            return <li key={step.id} data-state={step.state} aria-current={step.state === "running" ? "step" : undefined}>
                <Icon size={12} aria-hidden />
                <span className="assistant-process-text">{step.title}</span>
                <span className="sr-only">{assistantStateText(step.state)}</span>
            </li>;
        })}
    </ol>;
}

/** 创作页的时间线标记。 */
function StateMark({ state }: { state: AssistantActivityState }) {
    if (state === "running") return <span className="assistant-process-dot" aria-hidden />;
    if (state === "failed") return <CircleX size={14} aria-hidden />;
    if (state === "interrupted") return <CircleSlash size={14} aria-hidden />;
    if (state === "pending") return <span className="assistant-process-dot" data-idle aria-hidden />;
    return <span className="assistant-process-mark" aria-hidden />;
}

/** 文件、图片、技能名称以标签展示；同类合并时一行列出全部对象。 */
function RowView({ row, stopped, canvas }: { row: ProcessRow; stopped: boolean; canvas?: boolean }) {
    // 文件和图片可能同名（多张“image.png”）：每次读取各占一个标签，只有技能按名称去重。
    const names = (row.subjects || []).map(subject => subject.replace(/^《|》$/g, "")).filter(subject => subject && !/^\d/.test(subject));
    const subjects = row.activityGroup === "skill" ? [...new Set(names)] : names;
    const tagged = Boolean(row.toolName && subjects.length);
    const stateText = stopped && row.state === "interrupted" ? "已停止" : assistantStateText(row.state);
    return <li className="assistant-process-row assistant-process-tool-row" data-state={row.state} data-stage={canvas && !row.toolName || undefined}>
        {!canvas && <StateMark state={row.state} />}
        <span className="assistant-process-text">{tagged ? <>{assistantActivityAction(row.toolName!, row.state)}
            {subjects.map((subject, index) => <span key={`${index}:${subject}`} className="assistant-process-target" title={subject}>{subject}</span>)}</> : row.label}
            {row.note ? <span className="assistant-process-reason">{row.note}</span> : null}</span>
        {!canvas && row.state !== "completed" ? <span className="assistant-process-state-label" aria-hidden="true">{stateText}</span> : null}
        <span className="sr-only">{stateText}</span>
    </li>;
}

function useElapsed(start: string | undefined, end: string | undefined, ticking: boolean) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (!ticking) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [ticking]);
    const from = Date.parse(start || "");
    const to = ticking ? now : Date.parse(end || "");
    return Number.isFinite(from) && Number.isFinite(to) && to >= from ? to - from : undefined;
}

/**
 * 助手执行流程的唯一展示：顶部一行（状态 + 总时间 + 展开箭头）加可展开的有序步骤。
 * 展开收起用 AntD Collapse（折叠面板语义），不是按钮；状态、文案和计时规则都在 assistant-process-model。
 */
export function AssistantProcess({ showElapsed = true, animateExit = false, receipt, ...input }: AssistantProcessProps) {
    const root = useRef<HTMLDivElement>(null);
    const reducedMotion = useReducedMotion();
    const view = buildProcessView(input);
    const elapsed = useElapsed(view.timing.start, view.timing.end, view.timing.live && showElapsed);
    const [choice, setChoice] = useState<{ live: boolean; open: boolean }>();
    // 画布在本轮结束时收起过程，之后仍可独立展开历史详情。
    const open = input.canvas ? choice?.live === view.live && choice.open : choice?.open ?? view.phase === "working";
    const steps = view.plan?.length || view.rows.length;
    const visible = Boolean(steps || view.live || input.waitingForAnswer || receipt);
    const motionDisabled = reducedMotion || Boolean(root.current?.closest(".no-motion"));
    // 没有可展开的内容（或只有生成状态）时只显示顶部一行，不出箭头。
    const expandable = Boolean(receipt || view.plan?.length || view.rows.some(row => !row.id.startsWith("generation:")));

    if (!visible && !animateExit) return null;

    const time = elapsed !== undefined && (!view.live || showElapsed) ? assistantElapsedText(elapsed) : "";
    const meta = [view.detail, time && input.canvas && !view.live ? `耗时 ${time}` : time].filter(Boolean).join(" · ");
    const CanvasIcon = canvasIcons[view.state];
    const Chevron = input.canvas ? ChevronDown : ChevronRight;
    const stopped = input.outcome === "stopped";
    const expanded = expandable && open;
    // 一行：状态标记、标题（过长省略）、时间、箭头（紧跟时间），不换行、垂直居中。
    const head = <span className="assistant-process-heading">
        <span className="assistant-process-head-icon">
            {input.canvas ? <CanvasIcon size={12} aria-hidden /> : view.state === "completed" ? <Brain size={14} aria-hidden /> : <StateMark state={view.state} />}
        </span>
        <span className="assistant-process-label" title={view.label}>{view.label}</span>
        {meta ? <span className="assistant-process-meta">{meta}</span> : null}
        {expandable ? <Chevron size={input.canvas ? 12 : 14} className="assistant-process-chevron" aria-hidden /> : null}
    </span>;
    const body = <div className="assistant-process-body-inner" role="region" aria-label="处理过程详情" data-canvas-wheel-scroll={input.canvas ? undefined : true} data-canvas-no-zoom>
        {view.plan?.length && input.canvas ? <CanvasPlan steps={view.plan} /> : null}
        {view.plan?.length && !input.canvas ? <ol className="assistant-process-steps" aria-label="创作计划">{view.plan.map(step => <li key={step.id} className="assistant-process-row" data-state={step.state}>
            <StateMark state={step.state} />
            <div className="assistant-process-text">{step.state === "running" ? progressiveTitle(step.title) : step.title}</div>
            <span className="sr-only">{assistantStateText(step.state)}</span>
        </li>)}</ol> : null}
        {view.rows.length ? <ol className="assistant-process-steps" aria-label={input.canvas ? "执行记录" : undefined}>
            {view.rows.map(row => <RowView key={row.id} row={row} stopped={stopped} canvas={input.canvas} />)}
        </ol> : null}
        {view.recovered > 0 ? <p className="assistant-process-foot">{view.recovered} 项操作重试后已完成。</p> : null}
        {receipt}
    </div>;

    const content = <div ref={root} className="assistant-process" aria-label="处理过程" data-canvas={input.canvas || undefined} data-state={view.state} data-open={expanded} data-static={expandable ? undefined : true} data-animate-exit={animateExit || undefined}>
        {/* 没有可展开的步骤时只是一行状态，不套折叠面板，避免读成“可展开”。 */}
        {expandable ? <Collapse ghost className="assistant-process-collapse" activeKey={expanded ? [PANEL] : []}
            onChange={keys => setChoice({ live: view.live, open: keys.includes(PANEL) })}
            classNames={{ header: "assistant-process-head", body: "assistant-process-body" }}
            items={[{ key: PANEL, label: head, showArrow: false, forceRender: !input.canvas || !view.live, children: body }]} /> : <div className="assistant-process-head" data-static>{head}</div>}
        {view.live ? <span className="sr-only" role="status">{view.label}</span> : null}
        {input.waitingForAnswer && !input.canvas ? <p className="assistant-process-attention" role="status">请在下方回答问题，确认后继续。</p> : null}
    </div>;
    if (!animateExit) return content;
    return <AnimatePresence initial={false}>
        {visible ? <motion.div key="process" initial={false} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: motionDisabled ? 0 : aceternityMotion.duration.state, ease: aceternityMotion.easing.exit }}
            className="assistant-process-presence">{content}</motion.div> : null}
    </AnimatePresence>;
}
