import { Button, Tooltip, Typography } from "antd";
import { Crosshair, Undo2 } from "lucide-react";
import { Fragment, memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { ASSISTANT_PROPOSAL_UNDONE_TEXT, ASSISTANT_TURN_INCOMPLETE_TEXT, agentAssistantFailureText, type AgentToolCall, type AssistantAttachment, type AssistantGenerationProposal, type AssistantSkillSelection, type AssistantTurn } from "@/services/api/agent-assistant";
import { assistantFailureResolved, assistantResolvedFailureIds } from "@/lib/assistant-tool-resolution";
import { assistantAnswerEchoed, assistantRecordedAnswer } from "@/lib/assistant-question-answers";

import { ASSISTANT_UNDONE_INCOMPLETE_TEXT, assistantChangeSummary, assistantChangedNodeIds, assistantProposalActionLabel, assistantProposalText, assistantTurnCanContinue, assistantUnresolvedFailures, assistantUndoFailureText, assistantVisibleReply, canvasReplyContent } from "./canvas-assistant-copy";
import { modelChannelLabel } from "@/lib/model-picker-options";
import { dismissedProposalKey, type AssistantTurnStatus } from "./use-canvas-assistant";
import { modelOptionName, resolveModelChannel, useEffectiveConfig } from "@/stores/use-config-store";
import { portraitPriceLines, seedancePortraitModel, seedancePortraitLabel } from "@/lib/seedance-portrait";
import { portraitGenerationError } from "@/lib/model-selection";
import { CanvasAssistantAttachments } from "./canvas-assistant-attachments";
import { CanvasAssistantOutputs } from "./canvas-assistant-outputs";
import { AssistantCopyButton } from "@/components/assistant/assistant-copy-button";
import { canvasReferenceItem, selectedReferenceItems, type MessageReferences } from "./canvas-assistant-references";
import { AssistantSkillChip } from "@/components/assistant/assistant-skills";
import { assistantSkillMessageParts } from "@/lib/assistant-skill-mentions";
import { AssistantProcess, type AssistantProcessProps } from "@/components/assistant/assistant-process";
import { processToolsFromCalls } from "@/lib/assistant-process-model";
import { DEFAULT_NAMES } from "@/constants/default-names";
import { CreationQuestionGroup } from "@/components/assistant/assistant-question-group";
import type { CreationQuestionAnswer } from "@/services/api/agent-assistant";

type Props = {
    turn: AssistantTurn;
    references?: MessageReferences;
    /** 整个会话的轮次：用来把回答对回原问题，并去掉只复述回答的用户消息。缺省只看本轮。 */
    turns?: AssistantTurn[];
    status?: AssistantTurnStatus;
    handledProposals: Set<string>;
    proposalFeedback?: Record<string, string>;
    /** Proposals whose 生成 click is still being checked or submitted. */
    runningProposalIds?: ReadonlySet<string>;
    /** 当前会话标识。 */
    sessionId?: string | null;
    /** 业务画布标识，与 Durable 会话 ID 分开传递。 */
    canvasId?: string;
    onLocate: (nodeIds: string[]) => void;
    onLocateRow?: (nodeId: string, rowId: string) => void;
    onUndo: (turnId: string) => void;
    onRunProposal: (proposal: AssistantGenerationProposal, turnId: string) => void;
    onDismissProposal: (proposalId: string) => void;
    onContinue?: () => void;
    onAnswer?: (answer: CreationQuestionAnswer, clientRequestId: string) => Promise<void>;
    onAnswerGroup?: (answers: CreationQuestionAnswer[], message: string, clientRequestId: string) => Promise<void>;
    onCancelQuestions?: (turnId: string, groupId: string) => Promise<void>;
    answerDisabled?: boolean;
    /** 进行中的这一轮：与结束后的轮次共用同一个组件和 key，结束时只更新内容，不重新挂载。 */
    live?: CanvasAssistantLiveTurn;
};

export type CanvasAssistantLiveTurn = {
    running: boolean;
    startedAt?: string;
    notice?: string | null;
    summary?: string;
    awaitingReceipt?: boolean;
    supplements: { text: string; status: "sending" | "accepted" | "unconfirmed"; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; referenceLabels?: AssistantTurn["referenceLabels"] }[];
};

const conflictFieldLabels: Record<string, string> = {
    dialogue: "建议台词", plotDescription: "建议剧情", durationSeconds: "建议时长", seconds: "建议时长（秒）", title: "建议名称", content: "建议内容",
    imageGenerationPrompt: "建议首帧", videoMotionPrompt: "建议视频描述",
    model: "建议模型", size: "建议比例", quality: "建议质量", count: "建议数量", resolution: "建议分辨率",
};

function storyboardPatches(call: AgentToolCall): Array<{ rowId: string } & Record<string, unknown>> {
    if (call.tool !== "canvas.script.row.update" || !Array.isArray(call.args?.patches)) return [];
    return call.args.patches.filter(patch => patch && typeof patch.rowId === "string");
}

function ConflictText({ label, value }: { label: string; value: string }) {
    return (
        <div>
            <span className="canvas-assistant-meta">{label}</span>
            <Typography.Paragraph className="whitespace-pre-wrap break-words" copyable={value ? { text: value } : false}>
                {value || "清空该字段"}
            </Typography.Paragraph>
        </div>
    );
}

const editLabels: Record<string, string> = {
    prepend: "建议在开头添加", append: "建议在末尾添加", before: "建议在原文前插入", after: "建议在原文后插入", replaceAll: "建议全部替换为",
};

function ConflictEdit({ edit }: { edit: unknown }) {
    if (!edit || typeof edit !== "object") return null;
    const { match, text, mode } = edit as Record<string, unknown>;
    if (typeof mode !== "string" || !Object.hasOwn(editLabels, mode) || typeof text !== "string") return null;
    return <>
        {typeof match === "string" && match ? <ConflictText label="匹配的原文" value={match} /> : null}
        {mode === "replaceAll" && !text ? <span>建议删除全部匹配的原文</span> : <ConflictText label={editLabels[mode]} value={text} />}
    </>;
}

/** 助手回复用 Markdown 渲染，只走 react-markdown 的安全默认值，不放开原始 HTML。 */
export const CanvasAssistantReply = memo(function CanvasAssistantReply({ text }: { text: string }) {
    const visible = assistantVisibleReply(text);
    if (!visible) return null;
    return (
        <div className="canvas-assistant-reply">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{visible}</ReactMarkdown>
        </div>
    );
});

export const CanvasAssistantUserMessage = memo(function CanvasAssistantUserMessage({ text, skills = [], selectedIds = [], attachments = [], references, labels, onLocate }: {
    text: string;
    skills?: AssistantSkillSelection[];
    selectedIds?: string[];
    references?: MessageReferences;
    labels?: AssistantTurn["referenceLabels"];
    onLocate?: Props["onLocate"];
    attachments?: AssistantAttachment[];
}) {
    const parts = assistantSkillMessageParts(text, skills);
    if (!parts.length && !selectedIds.length && !attachments.length) return null;
    const snapshots = new Map(labels?.map(label => [label.token, label]));
    const inlineNodes = new Set(Array.from(text.matchAll(/@\[node:([^\]\s]+)\]/g), match => match[1]));
    const selection = selectedReferenceItems(selectedIds.filter(id => !inlineNodes.has(id)), references, { labels: snapshots, onLocate });
    return <div className="canvas-assistant-user" data-foldable={selection.length + attachments.length > 6 || undefined}>
        <CanvasAssistantAttachments attachments={attachments} selection={selection} />
        {parts.length > 0 && <span className="canvas-assistant-user-text">{parts.map((part, index) => part.type === "skill"
            ? <AssistantSkillChip key={`${part.skill.skillId}:${index}`} skill={part.skill} />
            : part.text.split(/(@\[(?:node|asset):[^\]\s]+\])/g).map((value, offset) => <Fragment key={`${index}:${offset}`}>
                {offset % 2 ? canvasReferenceItem(value, references, { label: snapshots.get(value), onLocate }).chip : value}
            </Fragment>))}</span>}
    </div>;
});

// 流式期间面板每帧重渲染一次；历史轮次的属性不变时跳过，避免整段 Markdown 反复解析。
export const CanvasAssistantTurnView = memo(function CanvasAssistantTurnView({ turn, references, turns = [turn], status, handledProposals, proposalFeedback, runningProposalIds, canvasId, onLocate, onLocateRow, onUndo, onRunProposal, onDismissProposal, onContinue, onAnswer, onAnswerGroup, onCancelQuestions, answerDisabled, live }: Props) {
    const config = useEffectiveConfig();
    const summary = assistantChangeSummary(turn.change);
    const localChange = turn.change?.canvasChanges?.length && canvasId ? turn.change.canvasChanges.find(item => item.canvasId === canvasId) : turn.change;
    const changedNodeIds = assistantChangedNodeIds(localChange);
    const createdNodeIds = assistantChangedNodeIds(localChange, true);
    const locateLabel = createdNodeIds.length ? "定位新增节点" : "在画布上查看";
    const changedCanvasCount = new Set(turn.change?.canvasChanges?.map(item => item.canvasId) || []).size;
    const failedActions = assistantUnresolvedFailures(turn.toolCalls);
    const localCalls = (turn.toolCalls ?? []).filter(call => canvasId && call.args?.canvasId === canvasId);
    const conflicts = localCalls.filter((call, index) => call.errorReason === "revision_conflict" && !assistantFailureResolved(localCalls, index)
        && ["canvas.node.update", "canvas.nodes.update", "canvas.node.configure", "canvas.nodes.configure", "canvas.script.row.update"].includes(call.tool));
    const revisedRows = new Map<string, { nodeId: string; rowId: string }>();
    const failedRows = new Map<string, { nodeId: string; rowId: string }>();
    localCalls.forEach((call, index) => {
        const nodeId = call.args?.nodeId;
        if (typeof nodeId !== "string" || call.tool !== "canvas.script.row.update") return;
        if (call.isError && (call.errorReason === "revision_conflict" || assistantFailureResolved(localCalls, index))) return;
        const rows = call.isError ? failedRows : revisedRows;
        for (const patch of storyboardPatches(call)) {
            rows.set(JSON.stringify([nodeId, patch.rowId]), { nodeId, rowId: patch.rowId });
        }
    });
    const undone = Boolean(status?.undone);
    const canContinue = Boolean(turn.error && assistantTurnCanContinue(turn.errorReason, turn.failureSummary?.failureCode));
    // 请求日志按 HTTP 状态和上游错误码归出的原因（密钥、额度、限流等）比通用说法准确，与创作页一致优先显示。
    const failureText = turn.failureSummary ? `${turn.failureSummary.reason}。${turn.failureSummary.action}。`
        : agentAssistantFailureText(turn.errorReason ?? undefined, ASSISTANT_TURN_INCOMPLETE_TEXT);
    // 停止只影响回复；只有这一轮确实发起过生成，才提示生成仍在继续。
    const generationStarted = Boolean(turn.outputs?.length) || (turn.proposals || []).some(proposal => handledProposals.has(proposal.proposalId));
    const answerEchoed = assistantAnswerEchoed(turn, turns);
    const stoppedGenerationNotice = "已提交的生成任务可能仍在处理，可以在任务里查看最终状态。";
    const incompleteLabel = canContinue ? "尚未完成" : "这一轮没有完成";
    const { reply, stageNotes } = canvasReplyContent(turn, live?.running);
    const showReceipt = Boolean(summary && (!reply || turn.error || turn.cancelled || changedCanvasCount > 1 || failedActions.length));
    const processSummary = live?.summary || (!showReceipt && !undone ? summary : null);
    const legacyTools = turn.toolCalls?.length && !turn.contentParts?.some(part => part.type === "tool");
    const processProps: AssistantProcessProps = {
        canvas: true,
        stageNotes,
        receipt: processSummary || live?.notice ? <>
            {processSummary && <p className="assistant-process-foot">{processSummary}</p>}
            {live?.notice && <p className="assistant-process-foot" role="status">{live.notice}</p>}
        </> : undefined,
        outcome: turn.cancelled ? "stopped" : turn.error ? "failed" : undefined,
        parts: legacyTools ? undefined : turn.contentParts,
        tools: legacyTools ? processToolsFromCalls(turn.toolCalls) : undefined,
        plan: turn.plan,
        skillRouting: turn.skillRouting,
        loadedSkills: turn.loadedSkills?.map(skill => skill.skillName || DEFAULT_NAMES.skill),
        resolvedToolCallIds: assistantResolvedFailureIds(turn.toolCalls),
        running: Boolean(live?.running) && !live?.awaitingReceipt,
        syncing: Boolean(live?.awaitingReceipt),
        waitingForAnswer: !turn.error && !turn.cancelled && !undone && Boolean(turn.questions?.some(question => question.status !== "cancelled" && question.status !== "superseded" && !(question.answer || assistantRecordedAnswer(turns, turn.turnId, question.id)))),
        startedAt: live?.startedAt ?? turn.attemptStartedAt ?? turn.createdAt,
        completedAt: turn.completedAt,
    };

    const turnFailure = turn.error ? <span className={canContinue ? undefined : "canvas-assistant-failed"}>{undone ? ASSISTANT_UNDONE_INCOMPLETE_TEXT : failureText}</span> : null;
    const failedRowLinks = onLocateRow && !undone ? [...failedRows].map(([key, { nodeId, rowId }], index) => (
        <Button key={key} size="small" type="text" onClick={() => onLocateRow(nodeId, rowId)}>查看第 {index + 1} 处未完成的分镜</Button>
    )) : [];
    const hasFailedActions = failedActions.length > 0 || failedRows.size > 0;
    const directResult = !live && reply && !turn.error && !turn.cancelled && !hasFailedActions && turn.toolCalls?.length === 1
        && turn.toolCalls[0].toolCallId === `command-${turn.turnId}`;
    const continueAction = onContinue && !undone && (turn.error ? canContinue : hasFailedActions) ? <Button type={summary ? "text" : "default"} size="small" onClick={onContinue}>继续处理</Button> : null;
    const continueHint = continueAction && canContinue ? <span className="canvas-assistant-meta">在输入框里确认或补充要求后发送。</span> : null;
    const resultState = turn.cancelled ? "本轮已停止" : turn.error ? incompleteLabel : hasFailedActions ? "部分操作未完成" : null;
    const undoTitle = changedCanvasCount > 1 ? "已撤销这一轮全部画布改动" : "已撤销画布改动";

    return (
        <div className="canvas-assistant-turn">
            {!answerEchoed && <CanvasAssistantUserMessage text={turn.userText} skills={turn.skills}
                selectedIds={turn.selectedNodeIds} attachments={turn.attachments} references={references} labels={turn.referenceLabels} onLocate={onLocate} />}
            {live ? live.supplements.map((item, index) => <div key={`supplement:${index}`}>
                <CanvasAssistantUserMessage text={item.text} skills={item.skills} attachments={item.attachments} references={references} labels={item.referenceLabels} onLocate={onLocate} />
                <p className="canvas-assistant-meta" role="status" title={item.status === "accepted" ? "已收到补充要求，是否采用请看后续回复" : undefined}>{item.status === "accepted" ? "已收到" : item.status === "sending" ? "正在发送补充要求…" : "未能确认收到补充要求。请查看最新回复后再决定是否发送。"}</p>
            </div>) : turn.supplementInputs?.length ? turn.supplementInputs.map((input, index) => <div key={`supplement:${index}`}>
                <CanvasAssistantUserMessage text={input.message} skills={input.skills} attachments={input.attachments} references={references} labels={input.referenceLabels} onLocate={onLocate} />
            </div>) : (turn.supplements || []).map((text, index) => <CanvasAssistantUserMessage key={`supplement:${index}`} text={text} references={references} onLocate={onLocate} />)}
            {!directResult && <AssistantProcess {...processProps} />}
            {reply && <CanvasAssistantReply text={reply} />}
            {turn.outputs?.length ? <CanvasAssistantOutputs outputs={turn.outputs} /> : null}
            {!turn.error && !turn.cancelled && onAnswer && onAnswerGroup && turn.questions?.length ? <CreationQuestionGroup
                collapseAnswers questions={turn.questions} turnId={turn.turnId}
                answers={turn.questions.map(question => question.answer || assistantRecordedAnswer(turns, turn.turnId, question.id))}
                disabled={Boolean(answerDisabled)} expired={question => undone || question.status === "cancelled" || question.status === "superseded"}
                onAnswer={onAnswer} onAnswerGroup={onAnswerGroup} onCancel={onCancelQuestions ? groupId => onCancelQuestions(turn.turnId, groupId) : undefined}
                cancelDisabled={answerDisabled} hint="回答会保留并继续当前任务；付费生成仍需单独确认。" /> : null}
            {!summary && turn.cancelled ? <p className="canvas-assistant-meta">{generationStarted ? `已停止后续执行。${stoppedGenerationNotice}` : "已停止。"}</p> : null}
            {!summary && turnFailure ? <div className={canContinue ? "canvas-assistant-incomplete" : "canvas-assistant-feedback"} role="status">
                <strong>{incompleteLabel}</strong>
                {turnFailure}
                {continueAction}
                {continueHint}
            </div> : null}

            {!summary && hasFailedActions ? (
                <div className="canvas-assistant-feedback" role="status">
                    {failedActions.map((text) => (
                        <span key={text} className="canvas-assistant-failed">
                            {text}
                        </span>
                    ))}
                    {failedRowLinks}
                    {!turn.error ? continueAction : null}
                </div>
            ) : null}

            {conflicts.map((call, index) => {
                const nodeId = typeof call.args?.nodeId === "string" ? call.args.nodeId : "";
                const targets = Array.isArray(call.args?.nodeIds) ? call.args.nodeIds : nodeId ? [nodeId] : [];
                const patch = call.args?.patch;
                const fields = patch && typeof patch === "object" ? Object.entries(patch) : [];
                const updates = call.tool === "canvas.nodes.update" && Array.isArray(call.args?.updates) ? call.args.updates : [];
                return (
                    <details key={call.toolCallId ?? index} className="canvas-assistant-card">
                        <summary>画布已更新 · 查看助手建议</summary>
                        {targets.length && call.tool !== "canvas.script.row.update" ? <Button type="text" size="small" onClick={() => onLocate(targets)}>查看画布当前稿</Button> : null}
                        {fields.filter(([, value]) => typeof value === "string" || typeof value === "number").map(([key, value]) => (
                            <ConflictText key={key} label={conflictFieldLabels[key] ?? `建议参数 ${key}`} value={String(value)} />
                        ))}
                        {updates.map(({ nodeId, ...draft }, i) => <div key={nodeId}>
                            <Button type="text" size="small" onClick={() => onLocate([nodeId])}>查看第 {i + 1} 个节点</Button>
                            {typeof draft.sourceNodeId === "string" ? <Button type="text" size="small" onClick={() => onLocate([draft.sourceNodeId])}>查看复制来源</Button> : null}
                            <ConflictEdit edit={draft.edit ?? call.args?.edit} />
                            {Object.entries(draft).map(([key, value]) => typeof value === "string" && conflictFieldLabels[key]
                                ? <ConflictText key={key} label={conflictFieldLabels[key]} value={value} /> : null)}
                        </div>)}
                        {storyboardPatches(call).map(({ rowId, ...values }) => (
                            <div key={rowId}>
                                {onLocateRow && nodeId ? <Button type="text" size="small" onClick={() => onLocateRow(nodeId, rowId)}>查看分镜当前稿</Button> : null}
                                {Object.entries(values).map(([key, value]) => <ConflictText key={key} label={conflictFieldLabels[key] ?? "分镜建议"} value={typeof value === "string" ? value : JSON.stringify(value)} />)}
                            </div>
                        ))}
                    </details>
                );
            })}

            {summary || (!live && reply) ? (
                <div className="canvas-assistant-change">
                    {summary && (showReceipt || undone) && <div className="canvas-assistant-change-heading" role="status">
                        <strong>{undone ? undoTitle : summary}</strong>
                        {resultState ? <span className="canvas-assistant-meta">{resultState}</span> : null}
                    </div>}
                    {summary && turnFailure && <div className="canvas-assistant-feedback" role="status">{turnFailure}</div>}
                    {summary && turn.cancelled && generationStarted ? <span className="canvas-assistant-meta">{stoppedGenerationNotice}</span> : null}
                    {summary && !undone && changedCanvasCount > 1 ? <span className="canvas-assistant-meta">撤销会恢复这 {changedCanvasCount} 个画布本轮的全部改动。</span> : null}
                    <div className="canvas-assistant-reply-actions" role="group" aria-label="回复操作">
                        <AssistantCopyButton text={reply} />
                        {summary && !undone && changedNodeIds.length > 0 && <Tooltip title={locateLabel}>
                            <Button type="text" size="small" aria-label={locateLabel} icon={<Crosshair size={15} />} onClick={() => onLocate(createdNodeIds.length ? createdNodeIds : changedNodeIds)} />
                        </Tooltip>}
                        {summary && !undone && <Tooltip title="撤销这一轮">
                            <Button type="text" size="small" aria-label="撤销这一轮" icon={<Undo2 size={15} />} loading={status?.undoing} onClick={() => onUndo(turn.turnId)} />
                        </Tooltip>}
                        {summary && continueAction}
                    </div>
                    {summary && !undone ? (
                        <>
                            {failedRowLinks}
                            {continueHint}
                            {onLocateRow && revisedRows.size > 0 ? (
                                <details>
                                    <summary>查看改过的分镜行</summary>
                                    {[...revisedRows].map(([key, { nodeId, rowId }], index) => <Button key={key} size="small" type="text" onClick={() => onLocateRow(nodeId, rowId)}>定位第 {index + 1} 处改动</Button>)}
                                </details>
                            ) : null}
                            {status?.undoFailure ? <span className="canvas-assistant-meta">{changedCanvasCount > 1 && status.undoFailure === "canvas_changed" ? "其中一个画布后来又改过，这一轮未撤销。" : assistantUndoFailureText(status.undoFailure)}</span> : null}
                        </>
                    ) : null}
                </div>
            ) : null}

            {(turn.proposals || []).map((proposal) => {
                const started = handledProposals.has(proposal.proposalId);
                const skipped = handledProposals.has(dismissedProposalKey(proposal.proposalId));
                const selectedModel = proposal.modelKey || proposal.model;
                const portrait = seedancePortraitModel(selectedModel);
                const profile = seedancePortraitLabel(selectedModel) ? resolveModelChannel(config, selectedModel).modelProfiles?.find((item) => item.model === modelOptionName(selectedModel)) : undefined;
                const priceError = portrait ? portraitGenerationError(config, selectedModel) : "";
                const running = Boolean(runningProposalIds?.has(proposal.proposalId));
                return (
                    <div key={proposal.proposalId} className="canvas-assistant-card">
                        <span style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{assistantProposalText(proposal, portraitPriceLines(profile?.videoPricing), modelChannelLabel(config, selectedModel))}</span>
                        {priceError && !started && !skipped && !undone ? <span className="canvas-assistant-meta" role="status">{priceError}</span> : null}
                        {!skipped && !running && (!undone || started) && proposalFeedback?.[proposal.proposalId] ? <span className="canvas-assistant-meta" role="status" style={{ overflowWrap: "anywhere" }}>{proposalFeedback[proposal.proposalId]}</span> : null}
                        {started ? (
                            <span className="canvas-assistant-meta">已开始生成</span>
                        ) : undone ? (
                            <span className="canvas-assistant-meta">{ASSISTANT_PROPOSAL_UNDONE_TEXT}</span>
                        ) : skipped ? (
                            <span className="canvas-assistant-meta">这次没有生成</span>
                        ) : (
                            <div className="canvas-assistant-card-actions">
                                <Button size="small" type="primary" autoInsertSpace={false} loading={running} disabled={Boolean(priceError)} onClick={() => onRunProposal(proposal, turn.turnId)}>
                                    {assistantProposalActionLabel(proposal)}
                                </Button>
                                <Button size="small" disabled={running} onClick={() => onDismissProposal(proposal.proposalId)}>
                                    先不用
                                </Button>
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
});
