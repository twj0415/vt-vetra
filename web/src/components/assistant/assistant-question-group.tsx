import { useLayoutEffect, useRef, useState } from "react";
import { Button, Tooltip } from "antd";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CreationQuestion, CreationQuestionAnswer } from "@/services/api/agent-assistant";
import { createClientId } from "@/lib/client-id";
import { CreationQuestionCard, QuestionChoices, QuestionNote } from "./assistant-question-card";
import "./assistant-question-card.css";
import { getErrorMessage } from "@/lib/errors";

type Draft = { optionId: string; text: string };
const EMPTY_DRAFT: Draft = { optionId: "", text: "" };

const answerText = (question: CreationQuestion, draft?: Draft) => [question.options.find(option => option.id === draft?.optionId)?.label, draft?.text.trim()].filter(Boolean).join("；");

/** 汇总后的 message：每个问题一行，模型和历史都能读到完整对应关系。 */
export function questionGroupMessage(pairs: { question: CreationQuestion; answer: CreationQuestionAnswer }[]) {
    return pairs.length === 1 ? pairs[0].answer.text : pairs.map(({ question, answer }) => `${question.question}\n${answer.text}`).join("\n\n");
}

export function CreationQuestionGroup({ questions, turnId, answers, disabled, expired, onAnswer, onAnswerGroup, onCancel, cancelDisabled, hint, collapseAnswers }: {
    questions: CreationQuestion[];
    turnId: string;
    answers: (CreationQuestionAnswer | undefined)[];
    disabled: boolean;
    expired: (question: CreationQuestion) => boolean;
    onAnswer: (answer: CreationQuestionAnswer, clientRequestId: string) => Promise<void>;
    onAnswerGroup: (answers: CreationQuestionAnswer[], message: string, clientRequestId: string) => Promise<void>;
    onCancel?: (groupId: string) => Promise<void>;
    cancelDisabled?: boolean;
    collapseAnswers?: boolean;
    /** 回答会带来额外后果时才传，例如画布里提醒付费生成仍需确认。 */
    hint?: string;
}) {
    const open = questions.filter((question, index) => !answers[index] && question.status !== "cancelled" && !expired(question));
    const [drafts, setDrafts] = useState<Record<string, Draft>>({});
    const [activeQuestionId, setActiveQuestionId] = useState<string>();
    const [busy, setBusy] = useState<"answer" | "cancel" | null>(null), [error, setError] = useState("");
    const submitting = useRef(false), requestId = useRef<string | null>(null);
    const heading = useRef<HTMLHeadingElement>(null);
    const focusNextHeading = useRef(false);
    const activeIndex = Math.max(0, open.findIndex(question => question.id === activeQuestionId));
    const question = open[activeIndex];
    const draft = question ? drafts[question.id] ?? EMPTY_DRAFT : EMPTY_DRAFT;
    useLayoutEffect(() => {
        if (!focusNextHeading.current) return;
        focusNextHeading.current = false;
        heading.current?.focus();
    }, [question?.id]);
    const groupId = open[0]?.groupId;
    const cancelGroup = groupId && onCancel && open.every(question => question.groupId === groupId) ? () => onCancel(groupId) : undefined;

    // 一组问题都答完后收进同一个回执，单题也使用相同的入口。
    const answered = questions.flatMap((question, index) => answers[index] ? [{ question, answer: answers[index]! }] : []);
    if (answered.length && answered.length === questions.length && (collapseAnswers || answered.length > 1)) {
        const single = answered.length === 1;
        const title = single ? "已回答追问" : `已回答 ${answered.length} 个问题`;
        const record = <>
            <ol>{answered.map(({ question, answer }) => <li key={question.id}><span>{question.question}</span>{answer.text}</li>)}</ol>
            {answered.some(({ question }) => question.decision?.constraintIds.length) ? <p className="assistant-question-hint">{single ? "已按此回答更新当前任务的要求。" : "已按这些回答更新当前任务的要求。"}</p> : null}
        </>;
        if (collapseAnswers) return <details className="creation-question-history-group">
            <summary>{title}<ChevronRight size={14} aria-hidden /></summary>
            {record}
        </details>;
        return <div className="creation-question-history-group" aria-label="已回答的澄清问题"><p>{title}：</p>{record}</div>;
    }
    if (questions.length > 1 && questions.every(question => question.status === "cancelled")) return <div className="creation-question-history-group">
        <p>已取消追问</p>
        <ol>{questions.map(question => <li key={question.id}>{question.question}</li>)}</ol>
    </div>;
    // 只剩一题（含旧会话里逐题回答的情形）：保持原来的单卡行为。
    if (open.length <= 1) return <>{questions.map((question, index) => <CreationQuestionCard key={question.id} question={question} turnId={turnId} answer={answers[index]} disabled={disabled} expired={expired(question)} onAnswer={onAnswer} onCancel={question === open[0] ? cancelGroup : undefined} cancelDisabled={cancelDisabled} hint={hint} />)}</>;

    const locked = disabled || busy !== null;
    const last = activeIndex === open.length - 1;
    const ready = last ? open.every(item => answerText(item, drafts[item.id])) : Boolean(answerText(question, draft));
    const update = (next: Draft) => {
        requestId.current = null;
        setError("");
        setDrafts(value => ({ ...value, [question.id]: next }));
    };
    const goTo = (index: number) => {
        focusNextHeading.current = true;
        setError("");
        setActiveQuestionId(open[index].id);
    };
    const submit = async () => {
        if (submitting.current || disabled || !ready || !last) return;
        const pairs = open.map(item => {
            const itemDraft = drafts[item.id];
            return { question: item, answer: { turnId, questionId: item.id, workItemId: item.workItemId, revision: item.revision, optionId: item.options.find(option => option.id === itemDraft?.optionId)?.id, text: answerText(item, itemDraft) } };
        });
        submitting.current = true; setBusy("answer"); setError("");
        try { await onAnswerGroup(pairs.map(pair => pair.answer), questionGroupMessage(pairs), requestId.current ??= createClientId()); }
        catch (cause) { setError(getErrorMessage(cause, "回答未发送，请重试")); }
        finally { submitting.current = false; setBusy(null); }
    };
    const cancel = async () => {
        if (!cancelGroup || submitting.current || cancelDisabled) return;
        submitting.current = true; setBusy("cancel"); setError("");
        try { await cancelGroup(); }
        catch (cause) { setError(getErrorMessage(cause, "取消追问失败，请重试")); }
        finally { submitting.current = false; setBusy(null); }
    };
    return <section className="creation-question creation-question-group" aria-label="创作澄清问题">
        <header>
            <h3 ref={heading} tabIndex={-1}>{question.question}</h3>
            <div className="creation-question-navigation">
                <Tooltip title="上一题">
                    <Button type="text" size="small" aria-label="上一题" icon={<ChevronLeft size={16} aria-hidden />} disabled={locked || activeIndex === 0} onClick={() => goTo(activeIndex - 1)} />
                </Tooltip>
                <span className="creation-question-progress" aria-label={`第 ${activeIndex + 1} 题，共 ${open.length} 题`} aria-live="polite">{activeIndex + 1}/{open.length}</span>
                <Tooltip title="下一题">
                    <Button type="text" size="small" aria-label="下一题" icon={<ChevronRight size={16} aria-hidden />} disabled={locked || last || !ready} onClick={() => goTo(activeIndex + 1)} />
                </Tooltip>
            </div>
        </header>
        <div className="creation-question-body" key={question.id}>
            {question.reason ? <p className="assistant-question-hint">{question.reason}</p> : null}
            <QuestionChoices question={question} optionId={draft.optionId} disabled={locked} onOption={optionId => update({ ...draft, optionId })} />
            <QuestionNote question={question} value={draft.text} disabled={locked} onChange={text => update({ ...draft, text })}
                label="你的回答" placeholder={question.options.length ? "或直接输入答案" : undefined} />
            {error ? <p role="alert" className="assistant-question-error">{error}</p> : null}
        </div>
        {last && hint ? <p className="assistant-question-hint creation-question-submit-hint">{hint}</p> : null}
        <footer>
            {cancelGroup ? <Button type="text" size="small" disabled={cancelDisabled || busy === "answer"} loading={busy === "cancel"} onClick={() => void cancel()}>取消追问</Button> : null}
            <Button className="creation-question-submit" type="primary" size="small" autoInsertSpace={false} loading={busy === "answer"} disabled={locked || !ready} onClick={() => last ? void submit() : goTo(activeIndex + 1)}>确定</Button>
        </footer>
    </section>;
}
