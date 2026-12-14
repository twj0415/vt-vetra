import { App, Button, Input, Spin, Tooltip } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowDown, Check, CircleAlert, LoaderCircle, Pencil, RefreshCw, Sparkles, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { AssistantComposer } from "@/components/assistant/assistant-composer";
import { CreationChatHeader } from "@/components/creation/creation-chat-header";
import { AssistantStatusBanner } from "@/components/assistant/assistant-status-banner";
import { ASSISTANT_ATTACHMENT_LIMIT, assistantAttachmentFileAccept } from "@/lib/assistant-attachment-files";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { CreationFileDropZone } from "./creation-file-drop-zone";
import { creationUploadTypes } from "./creation-upload";
import { AIMessageMarkdown } from "@/components/ai/ai-message-markdown";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { AppDialog } from "@/components/ui/product/app-modal";
import { useAssistantSession } from "./use-assistant-session";
import { creationConversationsApi, type CreationConversationRecord } from "@/services/api/creation-conversations";
import { AgentChatNotAdmittedError, type AssistantGenerationPreferences, type AssistantTurn, type CreationQuestion, type CreationQuestionAnswer } from "@/services/api/agent-assistant";
import { CreationQuestionCard } from "@/components/assistant/assistant-question-card";
import { useAssistantHostStatus } from "@/hooks/use-assistant-host-status";
import { ASSISTANT_MODEL_CHANGED_TEXT } from "../canvas/assistant-readiness";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { explainGenerationError } from "@/lib/generation-error";
import { useUserStore } from "@/stores/use-user-store";
import { creativeCopy } from "@/constants/creative-copy";
import { modelOptionName, resolveModelChannel, useEffectiveConfig } from "@/stores/use-config-store";
import { promptOptimizerPlugin, PROMPT_OPTIMIZER_PLUGIN_ID } from "@/lib/plugins/builtin/prompt-optimizer";
import { createPluginHostContext } from "@/services/plugin-host";
import { usePluginStore } from "@/stores/use-plugin-store";
import { AssistantMessageAttachments } from "@/components/assistant/assistant-message-attachments";
import { CreationMessageView } from "./creation-workspace";
import type { CreationMessage } from "./creation-types";
import { useCreationInput } from "./use-creation-input";
import { CreationInspirationGallery } from "./creation-inspiration-gallery";
import { useCreationInspiration } from "./use-creation-inspiration";
import type { PendingCreationGeneration } from "@/services/assistant-attachments";
import { creationChatApi, type CreationDraftDetail } from "@/services/api/creation-chat";
import { followCreationRequest } from "@/services/api/creation-request-events";
import { ApiError } from "@/services/api/request";
import { CreationGenerationRecord, type CreationBatchProgress } from "./creation-generation-record";
import { CreationModeTabs, CreationMediaControls, defaultCreationSettings } from "./creation-mode-controls";
import { creationGenerationConfig, creationGenerationPreferences, creationParameterSummary } from "./creation-generation-config";
import { modelChannelLabel } from "@/lib/model-picker-options";
import { buildCreationGeneration, buildCreationGenerationTemplate, inheritedReferenceNote, preparedCreationGeneration, submitCreationGeneration } from "@/services/creation-generation";
import { creationConfirmationRejected } from "@/services/creation-confirmation";
import { assistantCompactionNote } from "../canvas/canvas-assistant-copy";
import { CreationQuestionGroup } from "@/components/assistant/assistant-question-group";
import { CreationGenerationProposals } from "./creation-generation-proposal";
import { applyImageProposalOptions, applyVideoProposalOptions, proposalOptionLabels, proposalOptionsFeedback } from "./creation-proposal-options";
import { CreationTurnProcess, creationTurnGeneration } from "./creation-turn-process";
import { assistantAnswerEchoed, assistantRecordedAnswer } from "@/lib/assistant-question-answers";
import { CreationReplyActions } from "./creation-reply-actions";
import { CreationFailure } from "./creation-failure";
import { CreationRecovery } from "./creation-progress";
import { createClientId } from "@/lib/client-id";
import { AssistantModelPicker } from "@/components/assistant/assistant-model-picker";
import { CreationSkillLibrary } from "./creation-skill-library";
import { CreationQuickSettings } from "./creation-quick-settings";
import { CreationWelcome } from "./creation-welcome";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { CreationInputAttachments } from "./creation-input-attachments";
import { resolveCreationPreparation } from "./creation-preparation-state";
import { AssistantMessageContent } from "@/components/assistant/assistant-message-content";
import { useCreationReferences } from "./use-creation-references";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { displayCreationChatText, preservesCreationMentionTokens, validateCreationChatMentions } from "./creation-chat-references";
import { CreationUserMessage } from "./creation-user-message";
import { CreationCopyButton } from "./creation-reply-actions";
import { AssetPickerModal } from "@/components/canvas/asset-picker-modal";
import { resourceIdFromStorageKey, getResource } from "@/services/api/resources";
import { assertUserScope } from "@/lib/user-scope-guard";
import { creationCanvasHandoffPath } from "@/lib/canvas/canvas-asset-handoff";
import { loadCreationConversations, loadLocalCreationConversationDrafts, type StoredCreationConversation } from "@/services/creation-conversation-store";
import "../canvas/canvas-assistant-sidebar.css";
import "./creation-chat.css";
import { getErrorMessage } from "@/lib/errors";

function conversationTimestamp(value: string) {
    const timestamp = new Date(value).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
}
import { ROUTES, settingsPath } from "@/constants/routes";
import { QUERY_KEYS } from "@/constants/query-keys";

const isTurnOrigin = (turn: AssistantTurn, origin?: string) => Boolean(origin && (turn.turnId === origin || turn.logicalTurnId === origin));
// 计时起点：重试沿用首次 createdAt 排序，耗时要从这次尝试开始算。
const turnStartedAt = (turn: AssistantTurn) => turn.attemptStartedAt || turn.createdAt;
// Go submits a ready preparation itself; only a missing run (404) lets the UI submit.
const readGenerationReceipt = (conversationId: string, requestId: string) => creationChatApi.receipt(conversationId, requestId).catch((cause: unknown) => {
    if (cause instanceof ApiError && cause.status === 404) return undefined;
    throw cause;
});
// Local validation failed before the UI sent anything, so nothing was admitted.
class CreationSubmissionRejected extends Error {}
const submissionRejected = (cause: unknown) => cause instanceof CreationSubmissionRejected || creationConfirmationRejected(cause);
const pendingGenerationMatchesTurn = (pending: PendingCreationGeneration, turn: AssistantTurn) => turn.clientRequestId === `context:${pending.requestId}`;
// 状态点的可读名称：圆点本身只有颜色，读屏和悬停都要靠这段文案。
const historyStatusLabel: Record<string, string> = { running: "正在执行", completed: "已完成", uncertain: "结果待核对", failed: "生成失败" };

export default function CreatePage() {
    const composerAnchor = useRef<HTMLDivElement>(null);
    const { message } = App.useApp();
    const config = useEffectiveConfig();
    const showInspiration = useCreationPreferencesStore((state) => state.preferences.showInspiration !== false);
    const showContextUsage = useCreationPreferencesStore((state) => state.preferences.showContextUsage !== false);
    const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
    // 作品卡回报的整组进度，按生成记录 id 保存；执行流程只读这份汇总，不再自己轮询任务。
    const [batchProgress, setBatchProgress] = useState<Record<string, CreationBatchProgress>>({});
    const reportBatchProgress = useCallback((runId: string, progress: CreationBatchProgress) => {
        setBatchProgress(current => JSON.stringify(current[runId]) === JSON.stringify(progress) ? current : { ...current, [runId]: progress });
    }, []);
    useEffect(() => { if (!feedback || feedback.error) return; const timer = setTimeout(() => setFeedback(null), 3500); return () => clearTimeout(timer); }, [feedback]);
    const navigate = useNavigate();
    const [search, setSearch] = useSearchParams();
    const accountId = useUserStore(state => state.user?.id || "");
    const queryClient = useQueryClient();
    const [records, setRecords] = useState<CreationConversationRecord[]>([]);
    const [listError, setListError] = useState("");
    // 列表至少成功读回过一次：深链进入时用它区分"还在读取"和"确实没有这个对话"。
    const [listLoaded, setListLoaded] = useState(false);
    // 写入开始到结束之间发出的列表请求可能带着写入前的数据回来；用计数识别并丢弃，下一次轮询再对账。
    const listWrites = useRef(0);
    const trackListWrite = async <T,>(write: () => Promise<T>) => { listWrites.current += 1; try { return await write(); } finally { listWrites.current += 1; } };
    const [historyOpen, setHistoryOpen] = useState(false);
    const [creating, setCreating] = useState(false);
    const starting = useRef(false);
    const pendingFirstSend = useRef<{ id: string; model: string } | null>(null);
    // 生成卡首次出现时的 key：提交中用请求 ID，读回 run 后沿用，避免卡片重挂、图片重新加载。
    const runKeys = useRef(new Map<string, string>());
    const [edit, setEdit] = useState<{ record: CreationConversationRecord; title: string; location: "header" | "history" } | null>(null);
    const [renameError, setRenameError] = useState(""), [renameBusy, setRenameBusy] = useState(false);
    const renameInFlight = useRef(false);
    const [deleting, setDeleting] = useState<CreationConversationRecord | null>(null);
    const [deleteError, setDeleteError] = useState(""), [deleteBusy, setDeleteBusy] = useState(false);
    const deleteInFlight = useRef(false);
    const [archiveBusy, setArchiveBusy] = useState(""), [archiveError, setArchiveError] = useState("");
    const [historyTab, setHistoryTab] = useState<"active" | "archived">("active");
    const viewedKey = useRef("");
    useEffect(() => { setEdit(null); setDeleting(null); setDeleteError(""); setDeleteBusy(false); setArchiveBusy(""); setArchiveError(""); viewedKey.current = ""; }, [accountId]);
    const { status: host, busy: hostBusy, refresh: checkHost, notice: hostNotice, selectedModel, modelBlocked } = useAssistantHostStatus();
    // 连接层故障时历史、技能、灵感多半因同一原因失败：只保留助手状态提示，恢复后再自动重读。
    const hostDown = Boolean(host && !host.available && (host.reason === "host_unreachable" || host.reason === "host_start_failed"));
    const hostNoticeText = useRef<string | undefined>(undefined);
    hostNoticeText.current = hostNotice?.text;
    const [drafts, setDrafts] = useState<CreationDraftDetail[]>([]);
    const generationSlots = useRef(new Map<string, PendingCreationGeneration>());
    const [mediaSending, setMediaSending] = useState(false);
    const mediaSubmitting = useRef(false);
    const [textPreparing, setTextPreparing] = useState(false);
    const textPreparingSend = useRef(false);
    const [hasMoreDrafts, setHasMoreDrafts] = useState(false), [loadingDrafts, setLoadingDrafts] = useState(false);
    const draftBefore = useRef<string | undefined>(undefined);
    const [libraryOpen, setLibraryOpen] = useState(false);
    const [awayFromBottom, setAwayFromBottom] = useState(false);
    // 新建对话后先在本地记下 id，与 setRecords 同一批提交：react-router 把 setSearch 放进 startTransition，
    // 比普通状态晚一次提交；只靠 URL 时中间会画出一帧“首页布局 + 消息消失 + 输入框复原”，这就是进入对话前的闪烁。
    // URL 跟上（或改选其他对话）后清掉，之后仍以 URL 为准。
    const [enteringId, setEnteringId] = useState("");
    const searchConversation = search.get("conversation") || "";
    const selectedId = searchConversation || enteringId;
    useEffect(() => { if (enteringId && searchConversation) setEnteringId(""); }, [enteringId, searchConversation]);
    const selected = records.find(record => record.id === selectedId);
    const [localHistory, setLocalHistory] = useState<StoredCreationConversation[]>([]);
    const selectedLocal = localHistory.find(record => record.id === selectedId);
    const [legacySource, setLegacySource] = useState<"local" | "server">("local");
    const selectedRef = useRef(selectedId); selectedRef.current = selectedId;
    const libraryConversation = useRef("");
    const scope = useMemo(() => selected?.runtimeKind === "durable" ? { kind: "creation" as const, id: selected.id } : null, [selected?.id, selected?.runtimeKind]);
    // 进入对话时模式标签先完整露出 1 秒，再收到输入框后面；之后靠悬停或键盘焦点升起（见 creation-chat.css）。
    // 用 layout effect 在首帧前挂上标记，进入时直接是露出状态，不先藏再升。
    const [modeIntro, setModeIntro] = useState(false);
    const introConversation = scope?.id || "";
    useLayoutEffect(() => {
        setModeIntro(Boolean(introConversation));
        if (!introConversation) return;
        const timer = window.setTimeout(() => setModeIntro(false), 1000);
        return () => window.clearTimeout(timer);
    }, [introConversation]);
    const chat = useAssistantSession(scope);
    const [retryingTurn, setRetryingTurn] = useState("");
    const textRetryPending = useRef(false);
    const input = useCreationInput(selectedId || "new", accountId);
    const pendingTurn = chat.pendingTurn;
    const modeSettings = input.creation || defaultCreationSettings(config);
    const mode = modeSettings.mode;
    const textMode = mode === "text";
    const pluginStoreHydrated = usePluginStore(state => state.hydrated);
    const promptOptimizerUserConfigured = usePluginStore(state => state.pluginStates[PROMPT_OPTIMIZER_PLUGIN_ID]?.userConfigured);
    const ensurePlugin = usePluginStore(state => state.ensurePlugin);
    useEffect(() => {
        if (pluginStoreHydrated) ensurePlugin(promptOptimizerPlugin.manifest, true);
    }, [ensurePlugin, pluginStoreHydrated, promptOptimizerUserConfigured]);
    const promptOptimizerInstallation = usePluginStore(state => state.installations.find(item => item.manifest.id === PROMPT_OPTIMIZER_PLUGIN_ID));
    const promptOptimizerEnabled = usePluginStore(state => state.pluginStates[PROMPT_OPTIMIZER_PLUGIN_ID]?.effectiveEnabled ?? Boolean(state.installations.find(item => item.manifest.id === PROMPT_OPTIMIZER_PLUGIN_ID)?.enabled));
    const promptOptimizerProvider = useMemo(() => {
        if (!promptOptimizerEnabled || !promptOptimizerInstallation || !promptOptimizerPlugin.createPromptOptimizer) return null;
        try { return promptOptimizerPlugin.createPromptOptimizer(createPluginHostContext(promptOptimizerPlugin, promptOptimizerInstallation, config)); }
        catch { return null; }
    }, [config, promptOptimizerEnabled, promptOptimizerInstallation]);
    const [promptUndo, setPromptUndo] = useState<{ before: string; optimized: string } | null>(null);
    const [promptOptimizing, setPromptOptimizing] = useState(false);
    const promptOptimizationController = useRef<AbortController | null>(null);
    const promptOptimizationInFlight = useRef(false);
    useEffect(() => () => promptOptimizationController.current?.abort(), []);
    const uploadModel = textMode ? undefined : modeSettings[mode].model;
    const uploadCapability = useMemo(() => uploadModel ? modelCapabilityConfigFor(config, uploadModel) : undefined, [config, uploadModel]);
    const uploadTypes = useMemo(() => creationUploadTypes(mode, uploadCapability), [mode, uploadCapability]);
    const placeholderSuggestions = useMemo(() => {
        if (mode === "image") return [...creativeCopy.imageSuggestions, ...(uploadTypes.length ? creativeCopy.imageReferenceSuggestions : [])];
        if (mode === "video") return [...creativeCopy.videoSuggestions, ...(uploadTypes.length ? creativeCopy.videoReferenceSuggestions : [])];
        return creativeCopy.textSuggestions;
    }, [mode, uploadTypes.length]);
    // 刚从首页带着首条消息创建的对话没有历史可读，读取期间不置灰输入区，避免进入对话时闪一下。
    const firstSendLoading = Boolean(scope && pendingFirstSend.current?.id === scope.id);
    const uploadDisabled = !input.ready || creating || (textMode && ((chat.loading && !firstSendLoading) || chat.supplementBusy));
    const personalAssets = usePersonalAssetLibrary();
    const references = useCreationReferences(input, accountId, selectedId, chat.turns, drafts, personalAssets);
    useEffect(() => { if (promptUndo && input.text !== promptUndo.optimized) setPromptUndo(null); }, [input.text, promptUndo]);
    useEffect(() => {
        promptOptimizationController.current?.abort();
        promptOptimizationController.current = null;
        promptOptimizationInFlight.current = false;
        setPromptOptimizing(false);
        setPromptUndo(null);
    }, [mode, selectedId]);
    const changeCreationPrompt = (value: string) => { setPromptUndo(null); references.onChange(value); };
    const optimizeCreationPrompt = async () => {
        if (promptOptimizationInFlight.current || !promptOptimizerProvider || (mode !== "image" && mode !== "video") || !input.text.trim()) return;
        promptOptimizationInFlight.current = true;
        const original = input.text;
        const controller = new AbortController();
        promptOptimizationController.current = controller;
        setPromptOptimizing(true);
        try {
            const targetModel = modeSettings[mode].model;
            const targetProtocol = resolveModelChannel(config, targetModel).modelProfiles?.find(profile => profile.model === modelOptionName(targetModel))?.protocol;
            const result = await promptOptimizerProvider.optimize({
                prompt: original,
                mode: "refine",
                generationMode: mode,
                targetModel,
                targetProtocol,
                optimizerModel: config.textModel,
            }, { signal: controller.signal });
            if (controller.signal.aborted || selectedRef.current !== selectedId) return;
            if (input.text !== original) { message.info("输入内容已变化，优化结果未应用"); return; }
            if (!preservesCreationMentionTokens(original, result.optimizedPrompt)) { message.error("优化结果改动了素材或技能引用，未应用"); return; }
            if (result.optimizedPrompt === original) { message.info("提示词无需调整"); return; }
            setPromptUndo({ before: original, optimized: result.optimizedPrompt });
            references.onChange(result.optimizedPrompt);
        } catch (cause) {
            if (!controller.signal.aborted) message.error(getErrorMessage(cause, "提示词优化失败，请重试"));
        } finally {
            if (promptOptimizationController.current === controller) {
                promptOptimizationController.current = null;
                promptOptimizationInFlight.current = false;
                setPromptOptimizing(false);
            }
        }
    };
    const inspiration = useCreationInspiration(input, modeSettings, config, selectedId, uploadDisabled || mediaSending || chat.busy || Boolean(input.pendingGeneration), () => {
        composerAnchor.current?.scrollIntoView({ block: "center", behavior: "instant" });
        references.referenceInputRef.current?.focus();
    }, async () => {
        const expected = captureUserScope();
        const record = await trackListWrite(() => creationConversationsApi.create());
        if (!userScopeMatches(expected) || selectedRef.current) throw new Error("对话状态已变化，请重新选择作品");
        if (record.runtimeKind !== "durable") throw new Error("创作会话尚未就绪，请重试");
        await input.transferTo(record.id);
        if (!userScopeMatches(expected) || selectedRef.current) throw new Error("对话状态已变化，请重新选择作品");
        // 同首条消息：记录与进入中的 id 一起提交，避免 URL 晚一拍造成的中间帧。
        setRecords(value => [record, ...value]);
        setEnteringId(record.id);
        setSearch({ conversation: record.id });
        setHistoryOpen(false);
        setEdit(null);
        follow.current = true;
        setAwayFromBottom(false);
        await new Promise<void>(resolve => requestAnimationFrame(() => {
            composerAnchor.current?.scrollIntoView({ block: "center", behavior: "instant" });
            references.referenceInputRef.current?.focus();
            resolve();
        }));
    });
    const inputFocused = useRef(false);
    useEffect(() => {
        if (inputFocused.current || uploadDisabled || (selectedId && !scope) || !references.referenceInputRef.current) return;
        const frame = requestAnimationFrame(() => {
            inputFocused.current = true;
            references.referenceInputRef.current?.focus();
        });
        return () => cancelAnimationFrame(frame);
    }, [uploadDisabled, selectedId, scope, references.referenceInputRef]);
    const bottom = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null), follow = useRef(true);
    // 用户展开 / 收起处理过程时钉住被点的标题，折叠动画期间的高度变化不触发跟随到底部。
    const pinned = useRef<{ element: HTMLElement; top: number; until: number } | null>(null);
    const pinDisclosure = (event: { target: EventTarget }) => {
        const head = event.target instanceof Element ? event.target.closest<HTMLElement>(".assistant-process-head") : null;
        if (head) pinned.current = { element: head, top: head.getBoundingClientRect().top, until: performance.now() + 500 };
    };
    const syncFollow = (element: HTMLElement) => {
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
        setAwayFromBottom(!follow.current);
    };
    const jumpToLatest = () => {
        follow.current = true; setAwayFromBottom(false);
        if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    };
    useLayoutEffect(() => { if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [chat.turns.at(-1)?.turnId, input.text, input.attachments, selectedId, input.submission?.requestId, chat.pendingTurn?.clientRequestId]);
    const report = (cause: unknown) => {
        const text = getErrorMessage(cause, "操作未完成，请重试");
        // 输入卡片顶部已显示同一句助手状态，不在操作提示里重复。
        if (text === hostNoticeText.current) return;
        setFeedback({ text, error: true });
    };
    useEffect(() => {
        if (!scope || !input.ready || chat.loading) return;
        const requestId = input.requestId();
        const accepted = chat.turns.find(turn => turn.clientRequestId === requestId || (turn.generationPreparation && turn.clientRequestId === `context:${requestId}`));
        if (accepted) void input.clearSubmitted({ requestId, text: accepted.userText, attachments: accepted.attachments || [], skills: accepted.skills || [], skillMode: accepted.skillMode }, true).catch(report);
    }, [scope, input.ready, input.text, input.attachments, chat.loading, chat.turns]);
    useEffect(() => { setFeedback(null); }, [selectedId, accountId]);
    const acceptDrafts = (result: CreationDraftDetail[], pending?: PendingCreationGeneration) => {
        if (pending && result.length === 1) generationSlots.current.set(result[0].run.id, pending);
        if (draftBefore.current === undefined) { draftBefore.current = result[0]?.run.id || ""; setHasMoreDrafts(result.length === 100); }
        setDrafts(previous => [...previous.filter(item => !result.some(current => current.run.id === item.run.id)), ...result].sort((a, b) => conversationTimestamp(a.run.createdAt) - conversationTimestamp(b.run.createdAt) || a.run.id.localeCompare(b.run.id)));
    };
    // A refused submission may still own a run: Go admits the same request identity
    // on settlement and from its recovery loop. Resolving fences the identity and
    // returns that run if one was admitted. A failed fence is not reported over the
    // original error; Go's recovery stays bounded by its window and failure cap.
    const acceptAdmittedAfterRefusal = async (pending: PendingCreationGeneration) => {
        const expected = captureUserScope();
        const resolved = await creationChatApi.resolve(pending.conversationId, pending.requestId).catch(() => undefined);
        if (resolved?.run.status !== "submitted" || !userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return false;
        acceptDrafts([resolved], pending);
        await input.clearSubmitted(pending);
        await input.markPendingGeneration(undefined);
        return true;
    };
    const submitPendingGeneration = async (pending: NonNullable<typeof input.pendingGeneration>, prepared?: Pick<AssistantTurn, "turnId" | "generationContext">, onDispatched?: () => void) => {
        if (!scope || scope.id !== pending.conversationId) return;
        const expected = captureUserScope();
        const preferences: AssistantGenerationPreferences = pending.preferences;
        const resolved = prepared?.generationContext?.status === "ready" ? preparedCreationGeneration(prepared.generationContext, pending.text) : null;
        if (!resolved) throw new Error("生成准备尚未完成，请等待会话恢复后重试");
        const live = creationGenerationConfig(structuredClone(config), pending.kind, preferences.options, preferences.model);
        const submitting = { ...pending, phase: "submitting" as const, originTurnId: pending.originTurnId || prepared?.turnId };
        await input.markPendingGeneration(submitting);
        if (!userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return;
        // Reuse Go's receipt instead of racing a second submission. Requests Go
        // cannot submit (browser channel, no template) fall through.
        const existing = await readGenerationReceipt(pending.conversationId, pending.requestId);
        // 准备轮次可能沿用对话里更早的素材；被拒绝时要点名，否则错误里的“参考图片 1”在输入框里找不到。
        const inherited = inheritedReferenceNote(resolved.attachments, pending.attachments);
        const refused = (cause: unknown, fallback: string) => {
            const message = getErrorMessage(cause, fallback);
            return new CreationSubmissionRejected(inherited ? `${message}${/[。！？.!?]$/.test(message) ? "" : "。"}${inherited}` : message);
        };
        const result = existing && existing.run.status !== "draft" ? existing : await (async () => {
            const command = await buildCreationGeneration(pending.conversationId, pending.kind, resolved.prompt, preferences.count, live, resolved.attachments, resolved.intent)
                .catch((cause: unknown) => { throw refused(cause, "生成参数无效，请调整后重新发送"); });
            const submission = submitCreationGeneration(pending.conversationId, pending.requestId, command.draft, command.request, submitting.originTurnId)
                .catch((cause: unknown) => { throw inherited && creationConfirmationRejected(cause) ? refused(cause, "生成请求未被接纳，请调整后重新发送") : cause; });
            onDispatched?.();
            await input.markPendingGeneration({ ...submitting, requestDispatched: true });
            return submission;
        })();
        if (!userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return;
        acceptDrafts([result], submitting);
        await input.clearSubmitted(pending);
        await input.markPendingGeneration(undefined);
        // 生成可能在几十秒后才提交完成：用户这时在上翻阅读就不抢滚动。
        if (follow.current) jumpToLatest();
    };
    const preparePendingGeneration = async (pending: NonNullable<typeof input.pendingGeneration>, onDispatched?: () => void) => {
        const expected = captureUserScope();
        const preferences: AssistantGenerationPreferences = pending.preferences;
        const live = creationGenerationConfig(structuredClone(config), pending.kind, preferences.options, preferences.model);
        const preparing = { ...pending, phase: "preparing" as const };
        await input.markPendingGeneration(preparing);
        const generationTemplate = await buildCreationGenerationTemplate(pending.conversationId, pending.kind, pending.text, live);
        const prepared = await chat.send(pending.text, {
            generationTemplate,
            ...(pending.clarification ? { generationClarification: { question: pending.clarification.question, answer: pending.clarification.answer, fromTurnId: pending.clarification.fromTurnId } } : {}),
            ...(pending.confirmation ? { generationConfirmation: { fromTurnId: pending.confirmation.fromTurnId } } : {}),
            attachments: pending.attachments,
            skills: pending.skills,
            skillMode: pending.skillMode,
            clientRequestId: `context:${pending.requestId}`,
            permissionMode: "read-only",
            generationPreparation: pending.kind,
            generationPreferences: preferences,
        }, () => {
            if (userScopeMatches(expected) && selectedRef.current === pending.conversationId) {
                void input.clearSubmitted(pending, true).catch(report);
            }
        });
        if (!userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return;
        // The stream was lost before settlement: keep the request preparing.
        // Recovery reads the settled turn (or Go's receipt) and finishes it.
        if (!prepared) return;
        const preparation = resolveCreationPreparation(`context:${pending.requestId}`, [prepared]);
        if (preparation.state === "failed") {
            if (prepared.cancelled && !prepared.error) throw new Error("已停止，本次没有生成。");
            throw new Error(preparation.message || "生成要求尚未确认，请等待会话恢复后重新发送");
        }
        if (preparation.state === "waiting") throw new Error("生成要求尚未确认，请等待会话恢复后重试");
        if (preparation.state === "settled") {
            // A question or a text reply is rendered on the preparation turn itself; nothing is generated.
            await input.markPendingGeneration(undefined);
            await input.releaseSettledRequest(pending.requestId);
            return;
        }
        await submitPendingGeneration(preparing, preparation.turn, onDispatched);
    };
    const loadMoreDrafts = async () => {
        if (!scope || !draftBefore.current || loadingDrafts) return;
        const expected = captureUserScope(); setLoadingDrafts(true);
        try { const result = await creationChatApi.list(scope.id, undefined, draftBefore.current); if (userScopeMatches(expected) && selectedRef.current === scope.id) { acceptDrafts(result); draftBefore.current = result[0]?.run.id || ""; setHasMoreDrafts(result.length === 100); } }
        catch (cause) { if (userScopeMatches(expected) && selectedRef.current === scope.id) report(cause); }
        finally { if (userScopeMatches(expected) && selectedRef.current === scope.id) setLoadingDrafts(false); }
    };
    useEffect(() => { setDrafts([]); generationSlots.current.clear(); runKeys.current.clear(); draftBefore.current = undefined; setHasMoreDrafts(false); setLoadingDrafts(false); setLegacySource("local"); }, [scope, selectedId, accountId]);
    useEffect(() => { if (!scope) return; const controller = new AbortController(); const expected = captureUserScope(); void creationChatApi.list(scope.id, controller.signal).then(result => { if (userScopeMatches(expected) && !controller.signal.aborted && selectedRef.current === scope.id) acceptDrafts(result); }).catch(cause => { if (!controller.signal.aborted) report(cause); }); return () => controller.abort(); }, [scope, chat.busy, chat.draftVersion]);
    const allAttachments = chat.turns.flatMap(turn => [...turn.attachments || [], ...turn.supplementInputs?.flatMap(item => item.attachments || []) || []]);
    const pendingGeneration = input.pendingGeneration;
    const pendingGenerationInTurn = Boolean(pendingGeneration && chat.turns.some(turn => pendingGenerationMatchesTurn(pendingGeneration, turn)));
    // Go 自动提交的 run 可能先经草稿列表读回，此时还没有登记槽位；按来源轮次认出它，避免占位卡和真实结果卡同时出现。
    const pendingGenerationTurn = pendingGeneration && chat.turns.find(turn => pendingGenerationMatchesTurn(pendingGeneration, turn));
    const hasPendingReceipt = Boolean(pendingGeneration && drafts.some(detail => generationSlots.current.get(detail.run.id)?.requestId === pendingGeneration.requestId
        || (pendingGenerationTurn && isTurnOrigin(pendingGenerationTurn, detail.run.originTurnId))));
    const sendBusy = creating || textPreparing || mediaSending || Boolean(pendingTurn) || Boolean(input.submission) || (textMode && chat.connection === "sending") || (!textMode && Boolean(pendingGeneration && !pendingGenerationInTurn && !hasPendingReceipt));
    const sendDisabled = inspiration.busy || mediaSending || (!chat.busy && modelBlocked)
        || (!textMode && Boolean(input.pendingGeneration || chat.loading || chat.busy || chat.error || hostNotice));
    // 文字等待受理、图片 / 视频准备期间都只锁发送按钮：输入框和模式保持可用，可以先写下一条，
    // 等待期间新输入的内容由 clearSubmitted / restoreUnsent 保住。只有新对话创建、内容正在搬过去时才锁输入。
    const inputDisabled = uploadDisabled || inspiration.busy || creating;
    const promptOptimizerDisabled = !promptOptimizerProvider || promptOptimizing || !input.text.trim() || inputDisabled;
    const promptOptimizerDisabledReason = promptOptimizing
        ? "正在优化提示词"
        : !input.text.trim()
            ? "输入提示词后可优化"
            : inputDisabled
                ? "当前输入暂不可编辑"
                : !promptOptimizerProvider
                    ? "提示词优化暂不可用"
                    : "优化提示词";
    const addFiles = (files: File[]) => {
        if (inputDisabled) return;
        const notice = input.addFiles(files, uploadTypes);
        if (notice) void message.warning({ key: "creation-file-feedback", content: notice, duration: 4 });
    };
    // 点击发送后立刻显示的用户消息：先来自输入框的待确认内容，再来自会话的待受理请求，受理后由正式轮次接替。
    const inputSubmission = input.submission;
    const submissionTurn: AssistantTurn | null = inputSubmission ? { turnId: `request:${inputSubmission.requestId}`, clientRequestId: textMode ? inputSubmission.requestId : `context:${inputSubmission.requestId}`, userText: inputSubmission.text, attachments: inputSubmission.attachments, skills: inputSubmission.skills, skillMode: inputSubmission.skillMode,
        selectedNodeIds: [], reply: "", toolCalls: [], change: null, proposals: [], error: null, cancelled: false, createdAt: inputSubmission.createdAt } : null;
    const optimisticSource = pendingTurn
        ? { ...pendingTurn, createdAt: submissionTurn && submissionTurn.clientRequestId === pendingTurn.clientRequestId ? submissionTurn.createdAt : pendingTurn.createdAt } : submissionTurn;
    const optimisticTurn = optimisticSource && !chat.turns.some(turn => turn.clientRequestId === optimisticSource.clientRequestId) ? optimisticSource : null;
    // 乐观消息与受理后的轮次共用请求 ID 作 key，受理或跳页重读时不重新挂载气泡。
    // 重试在同一逻辑轮次上换新请求 ID，所以重试轮次仍按逻辑 ID，避免整条消息重挂。
    const turnArticleKey = (turn: AssistantTurn) => turn.clientRequestId && !turn.retryOfTurnId
        ? `request:${turn.clientRequestId}` : turn.logicalTurnId || turn.turnId;
    const timeline = [
        ...[
            ...chat.turns.map((turn, index) => ({ type: "text" as const, turn, index, createdAt: turn.createdAt, optimistic: false })),
            // 会话读取中时来源轮次可能还没回来：先不单独渲染，避免卡片随后移进轮次时重新挂载。
            ...drafts.filter(detail => !chat.turns.some(turn => isTurnOrigin(turn, detail.run.originTurnId)) && !(chat.loading && detail.run.originTurnId)).map(detail => ({ type: "media" as const, detail, createdAt: detail.run.createdAt })),
        ].sort((a, b) => conversationTimestamp(a.createdAt) - conversationTimestamp(b.createdAt)),
        // 待受理的消息总在最后，不受浏览器与后端时钟差影响。
        ...(optimisticTurn ? [{ type: "text" as const, turn: optimisticTurn, index: chat.turns.length, createdAt: optimisticTurn.createdAt, optimistic: true }] : []),
    ];
    const load = async () => {
        const expected = captureUserScope();
        try { await loadCreationConversations(); const writes = listWrites.current; const result = await creationConversationsApi.list(); const cached = await loadLocalCreationConversationDrafts(); if (!userScopeMatches(expected)) return; if (listWrites.current === writes) setRecords(result.conversations.filter(record => !record.deleted)); setLocalHistory(cached || []); setListError(""); setListLoaded(true); }
        catch (cause) { if (userScopeMatches(expected)) { setListError(getErrorMessage(cause, "历史读取失败")); const cached = await loadLocalCreationConversationDrafts().catch(() => null); if (userScopeMatches(expected)) setLocalHistory(cached || []); } }
    };
    // 轮询只刷新会话列表，不重复导入浏览器里的旧数据。
    const refreshList = async () => {
        const expected = captureUserScope();
        try {
            const writes = listWrites.current;
            const result = await creationConversationsApi.list();
            if (!userScopeMatches(expected) || listWrites.current !== writes) return;
            setRecords(result.conversations.filter(record => !record.deleted));
            setListError("");
            setListLoaded(true);
        } catch { /* 轮询失败保留上一次结果，交互式刷新仍会报错。 */ }
    };
    useEffect(() => { pendingFirstSend.current = null; setRecords([]); setListLoaded(false); setLocalHistory([]); setEdit(null); setLibraryOpen(false); setHistoryTab("active"); void load(); }, [accountId]);
    // 状态接口重新答复即说明本机后端已可达：把连接故障期间失败的读取各重读一次。
    const wasHostDown = useRef(false);
    useEffect(() => {
        if (hostDown) { wasHostDown.current = true; return; }
        if (!host || !wasHostDown.current) return;
        wasHostDown.current = false;
        if (listError) void load();
        if (references.error) void references.load();
    }, [hostDown, host]);
    useEffect(() => { wasHostDown.current = false; }, [accountId]);
    // 列表状态来自任务终态，任务结束不会推进会话行，所以按可见性轮询刷新：抽屉打开时，
    // 或当前对话还有回复、生成在进行时。后者让用户眼前完成的结果立即被下面的已查看逻辑清掉，
    // 不会在离开后留下绿点和侧栏角标。
    const selectedBusy = Boolean(scope) && (chat.busy || mediaSending || Boolean(pendingGeneration));
    const listLive = historyOpen || selectedBusy || (Boolean(scope) && selected?.status === "running");
    useEffect(() => {
        if (!listLive) return;
        void refreshList();
        const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refreshList(); }, 10_000);
        return () => window.clearInterval(timer);
    }, [listLive, accountId]);
    // 回复结算或生成回执到手的那一刻再对一次账：会话可能刚转为生成中，需要据此继续轮询。
    const wasSelectedBusy = useRef(false);
    useEffect(() => {
        if (wasSelectedBusy.current && !selectedBusy) void refreshList();
        wasSelectedBusy.current = selectedBusy;
    }, [selectedBusy]);
    // 选中即视为已看过该会话的结果，状态点随之清空；用 lastActiveAt 去重，避免轮询产生写循环。
    useEffect(() => {
        const record = records.find(item => item.id === selectedId);
        if (!record || !record.status || record.status === "idle" || record.status === "running") return;
        const key = `${record.id}:${record.lastActiveAt || ""}`;
        if (viewedKey.current === key) return;
        viewedKey.current = key;
        const expected = captureUserScope();
        void trackListWrite(() => creationConversationsApi.markViewed(record.id)).then(saved => {
            if (!userScopeMatches(expected)) return;
            setRecords(value => value.map(item => item.id === saved.id ? saved : item));
            // 侧栏角标和这里的状态点同源，看过之后立即让它重算，不必等一分钟轮询。
            void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.creationConversationSummary(accountId) });
        }).catch(() => { if (userScopeMatches(expected)) viewedKey.current = ""; });
    }, [selectedId, records]);
    useEffect(() => {
        const thread = bottom.current?.parentElement;
        if (!thread) return;
        const observer = new ResizeObserver(() => {
            const element = scroll.current, pin = pinned.current;
            if (!element) return;
            if (pin && pin.element.isConnected && performance.now() < pin.until) {
                element.scrollTop += pin.element.getBoundingClientRect().top - pin.top;
                // 展开不产生 scroll 事件：按新高度重算是否仍在底部，避免下一段输出又把页面拉走。
                syncFollow(element);
                return;
            }
            pinned.current = null;
            if (follow.current) element.scrollTop = element.scrollHeight;
        });
        observer.observe(thread);
        if (scroll.current) observer.observe(scroll.current);
        return () => observer.disconnect();
    }, []);
    const select = async (id: string) => { if (starting.current) return; await input.flush(); pendingFirstSend.current = null; setEnteringId(""); setSearch({ conversation: id }); setHistoryOpen(false); setEdit(null); follow.current = true; };
    const create = async () => {
        if (starting.current) return;
        try { await input.flush(); pendingFirstSend.current = null; setEnteringId(""); setSearch({}); setHistoryOpen(false); setEdit(null); follow.current = true; setAwayFromBottom(false); }
        catch (cause) { report(cause); }
    };
    // One media send path: a fresh request and an answered clarification both
    // prepare under their own request identity, then Go or the UI submits.
    const dispatchMediaGeneration = async (pending: NonNullable<typeof input.pendingGeneration>) => {
        if (!scope) return;
        const expected = captureUserScope();
        mediaSubmitting.current = true; setMediaSending(true);
        let dispatched = false;
        try {
            await input.markPendingGeneration(pending);
            if (!userScopeMatches(expected) || selectedRef.current !== scope.id) return;
            await preparePendingGeneration(pending, () => { dispatched = true; });
        } catch (cause) {
            if (!userScopeMatches(expected) || selectedRef.current !== scope.id) return;
            if (dispatched && !submissionRejected(cause)) { await input.markPendingGeneration({ ...pending, phase: "reconciling", requestDispatched: true }); return; }
            if (dispatched && await acceptAdmittedAfterRefusal(pending)) return;
            await input.markPendingGeneration(undefined);
            if (pending.fromInput) {
                await input.restoreSubmission(pending.requestId).catch(report);
                await input.restoreUnsent(pending).catch(report);
            }
            if (submissionRejected(cause)) {
                await input.releaseSettledRequest(pending.requestId);
            }
            report(cause);
        } finally { mediaSubmitting.current = false; setMediaSending(false); }
    };
    const send = async () => {
        if (textPreparingSend.current || mediaSubmitting.current || (!textMode && input.pendingGeneration)) return;
        if (!textMode && (chat.loading || chat.busy || chat.error)) return;
        // 首条消息随新对话带过来的待确认内容：已经离开输入框，直接按它发送。
        const carried = input.submission;
        if (!chat.busy && modelBlocked) return;
        if (carried && (chat.busy || pendingTurn)) return;
        if (!input.ready || input.uploads.length || starting.current || (!carried && !input.text.trim() && !input.attachments.length)) return;
        setFeedback(null);
        try {
            validateCreationChatMentions(carried?.text ?? input.text, carried?.attachments ?? input.attachments, carried?.skills ?? input.skills);
        } catch (cause) { report(cause); return; }
        if (!scope) {
            if (selectedId) return;
            starting.current = true; setCreating(true);
            const expected = captureUserScope();
            const firstSubmission = carried ?? input.beginSubmit();
            try {
                const record = await trackListWrite(() => creationConversationsApi.create());
                if (!userScopeMatches(expected) || selectedRef.current) return;
                if (record.runtimeKind !== "durable") throw new Error("创作会话尚未就绪，请重试");
                await input.transferTo(record.id);
                if (!userScopeMatches(expected) || selectedRef.current) return;
                pendingFirstSend.current = { id: record.id, model: selectedModel };
                // 记录、进入中的 id、解锁在同一批提交，布局和首条消息一起切到对话页；URL 随后跟上。
                setRecords(value => [record, ...value]); setEnteringId(record.id); starting.current = false; setCreating(false);
                setSearch({ conversation: record.id }); follow.current = true;
            } catch (cause) {
                if (!userScopeMatches(expected)) return;
                if (firstSubmission) await input.restoreSubmission(firstSubmission.requestId).catch(() => undefined);
                report(cause);
            }
            finally { if (starting.current) { starting.current = false; setCreating(false); } }
            return;
        }
        pendingFirstSend.current = null;
        const expected = captureUserScope();
        if (!textMode) {
            const submission = carried ?? input.beginSubmit();
            const text = submission?.text ?? input.text, attachments = submission?.attachments ?? input.attachments, skills = submission?.skills ?? input.skills;
            const requestId = submission?.requestId ?? input.requestId(), skillMode = submission?.skillMode ?? input.skillMode;
            const kind = mode, state = modeSettings[kind];
            const live = creationGenerationConfig(structuredClone(config), kind, state.options, state.model);
            const count = kind === "image" ? state.count : 1;
            const preferences = creationGenerationPreferences(requestId, live, count, kind, kind === "image" && modeSettings.image.sizeManuallySelected === true);
            await dispatchMediaGeneration({ requestId, conversationId: scope.id, text, attachments, skills, skillMode, kind,
                phase: "sending" as const, createdAt: new Date().toISOString(), preferences, fromInput: true,
                ...(kind === "image" ? { imageSizeManuallySelected: preferences.imageSizeManuallySelected === true } : {}) });
            return;
        }
        // 新消息点击后立即离开输入框并显示为气泡；草稿保留到受理为止，被拒绝时放回输入框。
        // 补充要求沿用原流程：确认收到后才清空输入框。
        const supplementing = chat.busy;
        const submission = supplementing ? null : carried ?? input.beginSubmit();
        const text = submission?.text ?? input.text, attachments = submission?.attachments ?? input.attachments, skills = submission?.skills ?? input.skills;
        const skillMode = submission?.skillMode ?? input.skillMode, requestId = submission?.requestId ?? input.requestId();
        const rejected = () => { if (submission && userScopeMatches(expected) && selectedRef.current === scope.id) void input.restoreSubmission(submission.requestId).catch(report); };
        let supplementAttempted = false;
        try {
            textPreparingSend.current = true; setTextPreparing(true);
            try { await input.flush(); }
            finally { textPreparingSend.current = false; setTextPreparing(false); }
            if (!userScopeMatches(expected) || selectedRef.current !== scope.id) return;
            jumpToLatest();
            const request = { attachments, skills, skillMode, clientRequestId: requestId, imageModelId: modeSettings.image.model, videoModelId: modeSettings.video.model };
            const admitted = () => { if (userScopeMatches(expected) && selectedRef.current === scope.id) {
                void input.clearSubmitted({ requestId, text, attachments, skills: request.skills, skillMode: request.skillMode }, !supplementAttempted).catch(report);
            } };
            if (supplementing) { supplementAttempted = true; await chat.supplement(text, request, admitted); return; }
            await chat.send(text, request, admitted, undefined, rejected);
            if (userScopeMatches(expected) && selected?.document?.title === "新对话" && text.trim()) { const saved = await trackListWrite(() => creationConversationsApi.rename(selected.id, selected.revision, (displayCreationChatText(text.replace(/@\[skill:[^\]]+\]/g, ""), attachments, skills).replace(/\s+/g, " ").trim() || text.trim()).slice(0, 32))); if (userScopeMatches(expected)) setRecords(value => value.map(record => record.id === saved.id ? saved : record)); }
        } catch (cause) {
            if (!userScopeMatches(expected) || selectedRef.current !== scope.id) return;
            // 抛错只来自未受理的请求；已受理后 clearSubmitted 已换掉请求标识，这里不会误放回。
            if (submission) await input.restoreSubmission(submission.requestId).catch(report);
            if (!supplementAttempted && cause instanceof AgentChatNotAdmittedError && cause.reason === "turn_id_conflict" && cause.conflictingTurn?.state === "settled") {
                try {
                    await input.releaseSettledRequest(requestId);
                    await chat.refresh();
                    if (!userScopeMatches(expected) || selectedRef.current !== scope.id) return;
                    setFeedback({ text: "上一次请求已结束，当前内容尚未发送。文字和素材已保留，请核对后再次发送。", error: true });
                } catch (recoveryError) { if (userScopeMatches(expected) && selectedRef.current === scope.id) report(recoveryError); }
            } else if (!supplementAttempted) report(cause);
        }
    };
    useEffect(() => {
        const pending = pendingFirstSend.current;
        if (!scope || pending?.id !== scope.id || !input.ready || chat.loading || chat.busy) return;
        // 创建对话和读取历史期间，其他窗口可能更改了模型。恢复草稿，等用户确认后再发。
        if (modelBlocked || pending.model !== selectedModel) {
            pendingFirstSend.current = null;
            if (input.submission) void input.restoreSubmission(input.submission.requestId).catch(report);
            if (!modelBlocked) report(new Error(ASSISTANT_MODEL_CHANGED_TEXT));
            return;
        }
        // 对话没读回来时首条消息先放回输入框；读取恢复后仍按原流程自动发送。
        if (chat.error) { if (input.submission) void input.restoreSubmission(input.submission.requestId).catch(report); return; }
        pendingFirstSend.current = null;
        void send();
    }, [scope?.id, input.ready, chat.loading, chat.busy, chat.error, textMode, input.submission?.requestId, modelBlocked, selectedModel]);
    const settings = () => navigate(ROUTES.settings);
    // Reconcile when the session changes (history, connection, busy). Go submits
    // a prepared request itself, so only a receipt we still wait on needs a
    // slow fallback read; preparation progress arrives through history.
    useEffect(() => {
        const pending = input.pendingGeneration;
        if (!input.ready || !pending || !scope || pending.conversationId !== scope.id) return;
        if (!mediaSubmitting.current) void reconcileGeneration();
    }, [input.ready, input.pendingGeneration?.requestId, input.pendingGeneration?.phase, selectedId, chat.loading, chat.busy, chat.connection, chat.turns]);
    // The stream outlives renders; its events must reconcile with the latest session state.
    const latestReconcile = useRef<() => Promise<void>>(async () => {});
    // While a receipt is outstanding, follow the request's event stream; Go
    // pushes the run as soon as it is submitted or fenced.
    useEffect(() => {
        const pending = input.pendingGeneration;
        if (!input.ready || !pending || !scope || pending.conversationId !== scope.id) return;
        if (pending.phase !== "submitting" && pending.phase !== "reconciling" && pending.phase !== "preparing") return;
        const controller = new AbortController(), expected = captureUserScope();
        void followCreationRequest(pending.conversationId, pending.requestId, event => {
            if (!userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return;
            if (event.state === "submitted" || event.state === "cancelled") void latestReconcile.current();
        }, controller.signal);
        return () => controller.abort();
    }, [input.ready, input.pendingGeneration?.requestId, input.pendingGeneration?.phase, scope?.id]);
    const reconcileGeneration = async () => {
        const pending = input.pendingGeneration; if (!pending || mediaSubmitting.current) return;
        if (!scope || scope.id !== pending.conversationId || chat.loading) return;
        mediaSubmitting.current = true; setMediaSending(true); const expected = captureUserScope();
        let dispatched = false;
        try {
            if (pending.phase === "sending" || pending.phase === "preparing") {
                const preparation = resolveCreationPreparation(`context:${pending.requestId}`, chat.turns);
                if (preparation.state === "ready") {
                    await submitPendingGeneration(pending, preparation.turn, () => { dispatched = true; });
                    return;
                }
                if (preparation.state === "settled") {
                    await input.markPendingGeneration(undefined);
                    await input.releaseSettledRequest(pending.requestId);
                    return;
                }
                if (preparation.state === "failed") {
                    await input.markPendingGeneration(undefined);
                    setFeedback({ text: preparation.error ? "生成要求未能准备完成，可从对话中的原消息重新生成。" : preparation.message, error: preparation.error });
                    return;
                }
                if (chat.busy || chat.connection === "recovering") return;
                await preparePendingGeneration(pending, () => { dispatched = true; });
                return;
            }
            if (pending.phase === "submitting") {
                let receipt: CreationDraftDetail;
                try {
                    receipt = await creationChatApi.receipt(pending.conversationId, pending.requestId);
                } catch (cause) {
                    if (!(cause instanceof ApiError) || cause.status !== 404) return;
                    const preparation = resolveCreationPreparation(`context:${pending.requestId}`, chat.turns);
                    if (preparation.state !== "ready") return;
                    await submitPendingGeneration(pending, preparation.turn, () => { dispatched = true; });
                    return;
                }
                if (!userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return;
                if (receipt.run.status === "submitted") {
                    acceptDrafts([receipt], pending); await input.clearSubmitted(pending); await input.markPendingGeneration(undefined); return;
                }
                if (receipt.run.status === "draft") {
                    const preparation = resolveCreationPreparation(`context:${pending.requestId}`, chat.turns);
                    if (preparation.state !== "ready") return;
                    await submitPendingGeneration(pending, preparation.turn, () => { dispatched = true; });
                    return;
                }
                await input.markPendingGeneration(undefined);
                await input.releaseSettledRequest(pending.requestId);
                setFeedback({ text: "原请求已结束，没有创建生成任务，可从原消息重新生成。", error: false });
                return;
            }

            const result = await creationChatApi.resolve(pending.conversationId, pending.requestId);
            if (!userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return;
            if (result.run.status !== "submitted") {
                await input.markPendingGeneration(undefined); await input.releaseSettledRequest(pending.requestId);
                setFeedback({ text: "原请求未创建生成任务，可从已发送消息调整后重新生成。", error: false }); return;
            }
            acceptDrafts([result], pending); await input.clearSubmitted(pending); await input.markPendingGeneration(undefined);
        } catch (cause) {
            if (!dispatched || !userScopeMatches(expected) || selectedRef.current !== pending.conversationId) return;
            if (!submissionRejected(cause)) { await input.markPendingGeneration({ ...pending, phase: "reconciling", requestDispatched: true }); return; }
            // Report a refusal once instead of resubmitting on every refresh.
            if (await acceptAdmittedAfterRefusal(pending)) return;
            await input.markPendingGeneration(undefined);
            if (pending.fromInput) await input.restoreUnsent(pending).catch(report);
            report(cause);
        }
        finally { mediaSubmitting.current = false; setMediaSending(false); }
    };
    latestReconcile.current = reconcileGeneration;
    const remove = async () => {
        if (!deleting || deleteInFlight.current) return;
        const record = deleting, expected = captureUserScope();
        deleteInFlight.current = true; setDeleteBusy(true); setDeleteError("");
        try {
            const deleted = await trackListWrite(() => creationConversationsApi.remove(record.id, record.revision));
            if (!userScopeMatches(expected)) return;
            setLocalHistory(value => value.filter(item => item.id !== record.id));
            setRecords(value => value.filter(item => item.id !== record.id));
            if (record.id === selectedRef.current) { setEnteringId(""); setSearch({}); }
            setDeleting(null);
            if (!deleted.purgedAt) void message.warning({ content: "本机文件会在下次启动时清理", duration: 5 });
        } catch (cause) { if (userScopeMatches(expected)) setDeleteError(getErrorMessage(cause, "删除没有完成，请重试")); }
        finally { deleteInFlight.current = false; if (userScopeMatches(expected)) setDeleteBusy(false); }
    };
    const beginRename = (record: CreationConversationRecord, location: "header" | "history") => {
        if (renameInFlight.current) return;
        setRenameError(""); setEdit({ record, title: record.document?.title || "", location });
    };
    const rename = async () => {
        if (!edit || renameInFlight.current) return;
        const title = edit.title.trim();
        if (!title) { setRenameError("请输入对话标题"); return; }
        if (title === edit.record.document?.title) { setEdit(null); return; }
        const expected = captureUserScope();
        renameInFlight.current = true; setRenameBusy(true); setRenameError("");
        try {
            const saved = await trackListWrite(() => creationConversationsApi.rename(edit.record.id, edit.record.revision, title));
            if (!userScopeMatches(expected)) return;
            setRecords(value => value.map(record => record.id === saved.id ? saved : record));
            setEdit(current => current?.record.id === edit.record.id && current.location === edit.location ? null : current);
        } catch (cause) {
            if (userScopeMatches(expected)) setRenameError(getErrorMessage(cause, "标题保存失败，请重试"));
        } finally { renameInFlight.current = false; setRenameBusy(false); }
    };
    const toggleArchive = async (record: CreationConversationRecord) => {
        if (archiveBusy) return;
        const expected = captureUserScope();
        setArchiveBusy(record.id); setArchiveError("");
        try {
            const saved = await trackListWrite(() => record.archivedAt ? creationConversationsApi.unarchive(record.id) : creationConversationsApi.archive(record.id));
            if (!userScopeMatches(expected)) return;
            setRecords(value => value.map(item => item.id === saved.id ? saved : item));
        } catch (cause) {
            // 抽屉带遮罩，页面底部的提示条会被挡住，所以归档失败写在抽屉里。
            if (userScopeMatches(expected)) setArchiveError(getErrorMessage(cause, "归档没有完成，请重试"));
        } finally { if (userScopeMatches(expected)) setArchiveBusy(""); }
    };
    // 与后端归档检查同口径：已发出、尚未结束的轮次或生成任务都不允许归档。
    const archiveBlocked = (record: CreationConversationRecord) => !record.archivedAt && (record.status === "running" || (record.id === selectedId && selectedBusy));
    // 不按状态切组：沿用后端按活动时间倒序排好的顺序，状态只用行首圆点表达。
    const activeRecords = records.filter(record => !record.archivedAt);
    const archivedRecords = records.filter(record => record.archivedAt);
    // 只存在于浏览器缓存、尚未同步到服务端的旧草稿；它们属于“对话”页签，计数和空状态都要算上。
    const localOnly = localHistory.filter(local => !records.some(record => record.id === local.id));
    const historyTabs = [{ key: "active", label: "对话", count: activeRecords.length + localOnly.length }, { key: "archived", label: "已归档", count: archivedRecords.length }] as const;
    // 后端在查看后把状态清成 idle，所以这里只需照 status 显示，不再单独判断 unread。
    const historyStatus = (record: CreationConversationRecord) => {
        if (record.archivedAt) return "";
        if (record.status === "running" || record.status === "completed" || record.status === "uncertain" || record.status === "failed") return record.status;
        return "";
    };
    const historyRow = (record: CreationConversationRecord) => {
        const editing = edit?.location === "history" && edit.record.id === record.id;
        const mark = historyStatus(record);
        const title = record.document?.title || "未命名对话";
        return <div key={record.id} className={`creation-chat-history-row${record.id === selectedId ? " is-selected" : ""}`}>
            {editing ? titleEditor() : <>
                <span className="creation-chat-history-status" data-status={mark || undefined} role={mark ? "img" : undefined} aria-label={mark ? historyStatusLabel[mark] : undefined} title={mark ? historyStatusLabel[mark] : undefined} aria-hidden={mark ? undefined : true}>
                    {mark === "running" ? <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                </span>
                <button type="button" className="creation-chat-history-title" title={title} aria-pressed={record.id === selectedId} onClick={() => void select(record.id).catch(report)}>{title}</button>
                <div className="creation-chat-history-actions">
                    {record.runtimeKind === "durable" ? <Tooltip title="重命名对话"><Button type="text" size="small" aria-label="重命名对话" disabled={renameBusy} icon={<Pencil size={14} aria-hidden />} onClick={() => beginRename(record, "history")} /></Tooltip> : null}
                    <Tooltip title={record.archivedAt ? "取消归档" : archiveBlocked(record) ? "对话仍在执行，结束后才能归档" : "归档对话"}><Button type="text" size="small" aria-label={record.archivedAt ? "取消归档" : "归档对话"} loading={archiveBusy === record.id} disabled={archiveBlocked(record) || (Boolean(archiveBusy) && archiveBusy !== record.id)} icon={record.archivedAt ? <ArchiveRestore size={14} aria-hidden /> : <Archive size={14} aria-hidden />} onClick={() => void toggleArchive(record)} /></Tooltip>
                    {/* 删除只对已归档会话开放：先归档再删除，避免在列表里误删。 */}
                    {record.archivedAt ? <Tooltip title="删除对话"><Button type="text" danger size="small" aria-label="删除对话" disabled={renameBusy || (record.id === selectedId && chat.busy)} icon={<Trash2 size={14} aria-hidden />} onClick={() => { setDeleting(record); setDeleteError(""); }} /></Tooltip> : null}
                </div>
            </>}
        </div>;
    };
    const titleEditor = () => <form className="creation-title-editor" aria-label="编辑对话标题" onSubmit={event => { event.preventDefault(); void rename(); }}>
        <div className="creation-title-editor-controls">
            <Input autoFocus aria-label="对话标题" aria-invalid={Boolean(renameError)} aria-describedby={renameError ? "creation-rename-error" : undefined} value={edit?.title || ""} maxLength={80} readOnly={renameBusy} status={renameError ? "error" : undefined} onFocus={event => event.currentTarget.select()} onChange={event => { setRenameError(""); setEdit(value => value ? { ...value, title: event.target.value } : value); }} onKeyDown={event => {
                if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
                if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!renameInFlight.current) setEdit(null); }
            }} />
            <Tooltip title="保存标题（Enter）"><Button type="text" size="small" htmlType="submit" aria-label="保存对话标题" loading={renameBusy} icon={<Check size={14} aria-hidden />} /></Tooltip>
            <Tooltip title="取消编辑（Esc）"><Button type="text" size="small" aria-label="取消编辑标题" disabled={renameBusy} icon={<X size={14} aria-hidden />} onClick={() => setEdit(null)} /></Tooltip>
        </div>
        {renameError ? <span id="creation-rename-error" className="creation-chat-error" role="alert">{renameError}</span> : null}
    </form>;
    const legacy = selected?.runtimeKind !== "durable" ? (legacySource === "server" ? selected?.document?.messages : selectedLocal?.messages || selected?.document?.messages) || [] : [];
    const continueCreation: import("./creation-result").CreationContinue = (attachment, intent) => {
        if (!input.ready) { setFeedback({ text: "输入正在恢复，请稍后重试", error: false }); return; }
        if (input.attachments.length >= 16 && !input.attachments.some(item => item.resourceId === attachment.resourceId)) { setFeedback({ text: "每条消息最多添加 16 个附件", error: true }); return; }
        input.setAttachments(value => {
            if (value.some(item => item.resourceId === attachment.resourceId)) return value;
            // 从结果继续修改的附件都叫"生成图片"：同名时按添加顺序编号，输入区和模型都能区分是哪一张。
            const same = value.filter(item => item.name === attachment.name || new RegExp(`^${attachment.name} \\d+$`).test(item.name)).length;
            return [...value, same ? { ...attachment, name: `${attachment.name} ${same + 1}` } : attachment];
        });
        const nextMode = intent === "video" || attachment.kind === "video" ? "video" : "image";
        // 从某一张继续修改通常只要一个新版本：不沿用上一轮的多张数量。
        input.setCreation({ ...modeSettings, mode: nextMode, ...(nextMode === "image" ? { image: { ...modeSettings.image, count: 1 } } : {}) });
        if (!input.text.trim()) input.setText(intent === "video" ? "以这张图片为参考生成视频，" : "请修改这个作品，");
        jumpToLatest();
        requestAnimationFrame(() => { references.referenceInputRef.current?.focus(); });
        setFeedback(null);
    };
    const visibleReply = (turn: AssistantTurn) => {
        const running = chat.busy && chat.connection !== "sending" && chat.activeTurnId === turn.turnId;
        // Structured question and generation turns are delivered by their cards.
        const generationTurn = drafts.some(detail => isTurnOrigin(turn, detail.run.originTurnId)) || turn.toolCalls.some(call => call.isError === false && call.tool.replace(/[._]/g, "") === "creationdraftupsert");
        const preparationQuestion = turn.generationPreparation && turn.generationContext?.status === "needs_clarification";
        return !running && !turn.error && !turn.cancelled && (generationTurn || turn.generationPreparation && turn.generationContext?.status === "ready" || preparationQuestion || turn.questions?.length) ? "" : turn.reply;
    };
    // A media preparation that needs clarification asks through the same card
    // as text turns. The answer re-prepares the original request under a new
    // request identity; the original text stays the prompt.
    const pendingClarificationOf = (turn: AssistantTurn) => turn.generationClarification?.fromTurnId;
    const preparationClarification = (turn: AssistantTurn): CreationQuestion | undefined => turn.generationPreparation && turn.generationContext?.status === "needs_clarification" && !turn.error && !turn.cancelled
        ? { id: `preparation:${turn.turnId}`, question: turn.generationContext.question, options: [] } : undefined;
    const answerPreparation = async (turn: AssistantTurn, answer: CreationQuestionAnswer) => {
        if (!scope || !turn.generationPreparation || turn.generationContext?.status !== "needs_clarification") return;
        const preferences = turn.generationPreferences;
        if (!preferences) throw new Error("原生成参数未保存，请重新填写后发送");
        if (chat.busy || chat.loading || mediaSubmitting.current || input.pendingGeneration) throw new Error("请等待当前任务结束后再回答");
        const requestId = createClientId();
        await dispatchMediaGeneration({ requestId, conversationId: scope.id, text: turn.userText, attachments: turn.attachments || [], skills: turn.skills || [], skillMode: turn.skillMode,
            kind: turn.generationPreparation, phase: "sending", createdAt: new Date().toISOString(),
            preferences: { ...preferences, requestId }, clarification: { question: turn.generationContext.question, answer: answer.text, fromTurnId: turn.turnId } });
    };
    // 图片 / 视频模式下被当成对话回复的消息，用户仍可按原文和原参数生成；
    // 新请求带上确认标记，宿主不再把它当成对话。
    const notGeneratedReply = (turn: AssistantTurn) => Boolean(turn.generationPreparation && turn.generationContext?.status === "not_generation" && !turn.error && !turn.cancelled);
    // “回答并生成”和“仍然生成”都按这一轮保存的参数直接提交，没有第二次确认，所以把将用的模型和参数写在按钮旁。
    const preparationParameters = (turn: AssistantTurn) => {
        const kind = turn.generationPreparation, preferences = turn.generationPreferences;
        if (!kind || !preferences?.model) return "";
        return [modelChannelLabel(config, preferences.model), creationParameterSummary(config, kind, preferences.model, preferences.options || {}, preferences.count)].filter(Boolean).join(" · ");
    };
    const confirmPreparation = async (turn: AssistantTurn) => {
        if (!scope || !turn.generationPreparation || !notGeneratedReply(turn)) return;
        const preferences = turn.generationPreferences;
        if (!preferences) throw new Error("原生成参数未保存，请重新填写后发送");
        if (chat.busy || chat.loading || mediaSubmitting.current || input.pendingGeneration) throw new Error("请等待当前任务结束后再生成");
        const requestId = createClientId();
        await dispatchMediaGeneration({ requestId, conversationId: scope.id, text: turn.userText, attachments: turn.attachments || [], skills: turn.skills || [], skillMode: turn.skillMode,
            kind: turn.generationPreparation, phase: "sending", createdAt: new Date().toISOString(),
            preferences: { ...preferences, requestId }, confirmation: { fromTurnId: turn.turnId } });
    };
    // 宿主没有记录的消息不能按原轮次重试：把原文和素材放回输入框，作为新消息重新发送。
    const restoreUnconfirmed = (turn: AssistantTurn) => {
        if (!input.ready) return;
        const text = turn.userText || "";
        input.setText(input.text.trim() ? `${text}\n${input.text}` : text);
        input.setAttachments(value => [...(turn.attachments || []).filter(item => !value.some(existing => existing.resourceId === item.resourceId)), ...value].slice(0, ASSISTANT_ATTACHMENT_LIMIT));
        if (turn.skills?.length && !input.skills.length) input.setSkills(turn.skills);
        jumpToLatest();
        requestAnimationFrame(() => references.referenceInputRef.current?.focus());
    };
    const retryText = async (turn: AssistantTurn) => {
        if (!scope || textRetryPending.current || chat.busy || chat.loading || mediaSubmitting.current || turn.generationPreparation && input.pendingGeneration) return;
        textRetryPending.current = true; setRetryingTurn(turn.turnId);
        if (turn.generationPreparation) { mediaSubmitting.current = true; setMediaSending(true); }
        const expected = captureUserScope(), conversationId = scope.id;
        try {
            await chat.refresh();
            if (!userScopeMatches(expected) || selectedRef.current !== conversationId) return;
            const original = turn.userText;
            const attachments = [...turn.attachments || [], ...turn.supplementInputs?.flatMap(item => item.attachments || []) || []];
            const skills = [...turn.skills || [], ...turn.supplementInputs?.flatMap(item => item.skills || []) || []];
            const prepared = await chat.send(original, { retryOfTurnId: turn.turnId, agentConfig: turn.agentConfig, skillMode: turn.skillMode, clientRequestId: createClientId(), attachments: [...new Map(attachments.map(item => [item.resourceId, item])).values()], skills: [...new Map(skills.map(item => [item.skillId, item])).values()], permissionMode: turn.permissionMode, generationPreparation: turn.generationPreparation });
            if (!userScopeMatches(expected) || selectedRef.current !== conversationId) return;
            if (prepared?.generationPreparation && !prepared.error && !prepared.cancelled && prepared.generationContext) {
                if (prepared.generationContext.status !== "ready") return;
                const preferences = prepared.generationPreferences || turn.generationPreferences;
                if (!preferences) throw new Error("原生成参数未保存，无法按原参数重试，请重新填写后发送");
                // The retry keeps the original request identity and Go submits it on
                // settlement; a second UI submission would conflict with that run.
                const existing = await readGenerationReceipt(conversationId, preferences.requestId);
                if (!userScopeMatches(expected) || selectedRef.current !== conversationId) return;
                if (existing?.run.status === "submitted") acceptDrafts([existing]);
                else {
                    const live = creationGenerationConfig(structuredClone(config), prepared.generationPreparation, preferences.options, preferences.model);
                    const resolved = preparedCreationGeneration(prepared.generationContext, original);
                    const command = await buildCreationGeneration(conversationId, prepared.generationPreparation, resolved.prompt, preferences.count, live, resolved.attachments, resolved.intent);
                    if (!userScopeMatches(expected) || selectedRef.current !== conversationId) return;
                    const retryPending: PendingCreationGeneration = { requestId: preferences.requestId, conversationId, text: original, attachments: turn.attachments || [], skills: turn.skills || [], skillMode: turn.skillMode, kind: prepared.generationPreparation, phase: "submitting", createdAt: new Date().toISOString(), originTurnId: prepared.turnId, preferences,
                        ...(prepared.generationPreparation === "image" ? { imageSizeManuallySelected: preferences.imageSizeManuallySelected === true } : {}) };
                    await input.markPendingGeneration(retryPending);
                    let result: CreationDraftDetail | undefined;
                    try {
                        const submission = submitCreationGeneration(conversationId, preferences.requestId, command.draft, command.request, prepared.turnId);
                        await input.markPendingGeneration({ ...retryPending, requestDispatched: true });
                        result = await submission;
                    }
                    catch (cause) {
                        if (!creationConfirmationRejected(cause) || !userScopeMatches(expected) || selectedRef.current !== conversationId) throw cause;
                        if (!await acceptAdmittedAfterRefusal(retryPending)) { await input.markPendingGeneration(undefined); throw cause; }
                    }
                    if (!userScopeMatches(expected) || selectedRef.current !== conversationId) return;
                    if (result) acceptDrafts([result]);
                    await input.markPendingGeneration(undefined);
                }
            }
            if (userScopeMatches(expected) && selectedRef.current === conversationId && follow.current) jumpToLatest();
        } catch (cause) { if (userScopeMatches(expected) && selectedRef.current === conversationId) report(cause); }
        finally {
            textRetryPending.current = false;
            if (turn.generationPreparation) { mediaSubmitting.current = false; setMediaSending(false); }
            if (userScopeMatches(expected) && selectedRef.current === conversationId) setRetryingTurn("");
        }
    };
    const showUserMessage = (turn: AssistantTurn) => !assistantAnswerEchoed(turn, chat.turns);
    const draftCard = (detail?: CreationDraftDetail, preparing?: PendingCreationGeneration, suppressPrompt = false) => {
        const pending = preparing || (detail && generationSlots.current.get(detail.run.id));
        const origin = chat.turns.find(turn => detail ? isTurnOrigin(turn, detail.run.originTurnId) : pending && pendingGenerationMatchesTurn(pending, turn));
        const first = !origin || !detail || drafts.find(item => isTurnOrigin(origin, item.run.originTurnId) && item.submissions.some(submission => submission.taskId))?.run.id === detail.run.id;
        const identity = detail ? runKeys.current.get(detail.run.id) || pending?.requestId || detail.run.id : pending!.requestId;
        if (detail && !runKeys.current.has(detail.run.id)) runKeys.current.set(detail.run.id, identity);
        const record = detail ? { detail, pending } : { pending: pending! };
        const recovering = Boolean(origin && chat.connection === "recovering" && chat.activeTurnId === origin.turnId);
        return <CreationGenerationRecord key={identity} {...record} underProcess={Boolean(origin?.generationPreparation)} onProgress={reportBatchProgress} recovering={recovering} recoveryMessage={recovering ? chat.error : undefined} recoveryRecordId={origin?.turnId} completedAt={origin?.completedAt} requestStartedAt={origin?.generationPreparation ? turnStartedAt(origin) : undefined} showCopy={first} showPrompt={!suppressPrompt && !origin} timeSource={origin?.generationPreparation || !detail ? "task" : undefined} onRecovered={value => acceptDrafts([value])} onContinue={continueCreation} onReuse={count => { if (!detail) return; void (async () => {
            const state = detail.run.state;
            const expected = captureUserScope(), conversationId = selectedId;
            const attachments = await Promise.all((state.references || []).map(async resourceId => {
                const known = allAttachments.find(item => item.resourceId === resourceId); if (known) return known;
                const resource = await getResource(resourceId);
                if (resource.status !== "ready" || !["image", "video", "audio"].includes(resource.kind)) throw new Error("原参考素材暂不可用，请重新选择");
                return { resourceId, kind: resource.kind as "image" | "video" | "audio", name: resourceId, mimeType: resource.mimeType, bytes: resource.size, purpose: "analysis" as const, durationMs: resource.durationMs };
            }));
            if (!userScopeMatches(expected) || selectedRef.current !== conversationId) return;
            input.setCreation({ ...modeSettings, mode: state.kind, [state.kind]: { model: state.model || "", count: count || state.count, options: state.options || {} } });
            input.setText(state.prompt);
            input.setAttachments(attachments);
            jumpToLatest();
        })().catch(report); }} />;
    };
    const loadEarlierMessages = () => {
        follow.current = false;
        const element = scroll.current;
        const anchor = element && Array.from(element.querySelectorAll<HTMLElement>(".creation-chat-turn")).find(turn => turn.getBoundingClientRect().bottom >= element.getBoundingClientRect().top);
        const previousTop = anchor?.getBoundingClientRect().top;
        const conversationId = selectedId, expected = captureUserScope();
        void chat.loadMore().then(loaded => {
            if (loaded) requestAnimationFrame(() => {
                // Measure the surviving message so browser scroll anchoring is not applied twice.
                if (element && anchor?.isConnected && previousTop !== undefined && selectedRef.current === conversationId && userScopeMatches(expected)) element.scrollTop += anchor.getBoundingClientRect().top - previousTop;
            });
        }).catch(cause => { if (selectedRef.current === conversationId && userScopeMatches(expected)) report(cause); });
    };
    return <CreationFileDropZone className={`creation-chat${!selectedId ? " is-home" : ""}`}
        disabled={inputDisabled || Boolean(selectedId && !scope) || libraryOpen || historyOpen || references.open || Boolean(deleting)}
        fileTypes={uploadTypes} remaining={Math.max(0, ASSISTANT_ATTACHMENT_LIMIT - input.attachments.length - input.uploads.length)} onFiles={addFiles}>
        <CreationChatHeader title={selected?.document?.title || "新对话"}
            editor={edit?.location === "header" && edit.record.id === selectedId ? titleEditor() : undefined}
            onRename={selected?.runtimeKind === "durable" ? () => beginRename(selected, "header") : undefined}
            renameDisabled={renameBusy} onHistory={() => setHistoryOpen(true)} onNew={() => void create()}
            creating={creating} settings={<CreationQuickSettings />} />
        <div className="creation-chat-scroll thin-scrollbar" ref={scroll} onClickCapture={pinDisclosure} onKeyDownCapture={event => { if (event.key === "Enter" || event.key === " ") pinDisclosure(event); }} onScroll={() => { if (scroll.current) syncFollow(scroll.current); }}>
            <div className="creation-chat-thread">
                {!selectedId ? <div className="creation-chat-welcome"><CreationWelcome items={creativeCopy.creationWelcomes} paused={Boolean(input.text.trim() || input.attachments.length || input.skills.length)} />{listError && !hostDown ? <p role="alert">{listError}<Button type="link" onClick={() => void load()}>重新读取历史</Button></p> : null}</div> : null}
                {/* 深链进入时列表还没读回或读取失败，输入区不会出现：这里必须给出状态，不能留白屏。 */}
                {selectedId && !scope && !selected && !selectedLocal ? listError
                    ? <div className="creation-chat-notice" role="alert">{listError}<Button size="small" icon={<RefreshCw size={13} />} onClick={() => void load()}>重新读取</Button></div>
                    : !listLoaded ? <Spin aria-label="正在读取对话" />
                    : <div className="creation-chat-notice" role="status">没有找到这个对话，可能已被删除。<Button size="small" onClick={() => void create()}>新建对话</Button></div> : null}
                {/* 已有内容时重读只在后台进行，不把整段对话换成加载圈。 */}
                {chat.loading && !timeline.length ? <Spin aria-label="正在读取对话" /> : null}
                {hasMoreDrafts ? <Button size="small" loading={loadingDrafts} onClick={() => { follow.current = false; void loadMoreDrafts(); }}>加载更早的生成记录</Button> : null}
                {chat.hasMore ? <Button size="small" loading={chat.loadingMore} onClick={loadEarlierMessages}>加载更早的消息</Button> : null}
                {selected && scope && !chat.loading && !chat.busy && !optimisticTurn && !chat.turns.length && !drafts.some(item => item.submissions.some(submission => submission.taskId)) ? <div className="creation-chat-empty"><span className="creation-chat-empty-icon"><Sparkles size={24} aria-hidden /></span><h2>{creativeCopy.creationEmptyTitle}</h2><p>{creativeCopy.creationEmptyDescription}</p></div> : null}
                {timeline.map(item => {
                    if (item.type === "media") return draftCard(item.detail);
                    const { turn, index, optimistic } = item;
                    const pendingMedia = pendingGeneration && pendingGenerationMatchesTurn(pendingGeneration, turn) && !hasPendingReceipt;
                    // 媒体意图确认前不创建占位卡，避免请求刚发出时先闪出错误类型的卡片。
                    const understanding = Boolean(turn.generationPreparation && !turn.generationContext && !turn.error && !turn.cancelled && !turn.completedAt);
                    // 结论已经是"不生成"或"需要澄清"时，待生成状态要等异步回调才清掉，这期间也不能出占位。
                    const pendingSlots = Boolean(pendingMedia && !understanding && turn.generationContext?.status !== "not_generation" && turn.generationContext?.status !== "needs_clarification");
                    const turnRecovering = !optimistic && chat.connection === "recovering" && chat.activeTurnId === turn.turnId;
                    // 待受理的消息与受理后的轮次显示同一个"正在处理"状态，受理时界面不跳变。
                    const textRunning = optimistic ? chat.connection !== "recovering" : chat.busy && chat.connection !== "sending" && chat.activeTurnId === turn.turnId && !turn.completedAt && !turn.error && !turn.cancelled;
                    const preparationReady = Boolean(turn.generationPreparation && turn.generationContext?.status === "ready" && !turn.error && !turn.cancelled && !textRunning);
                    // 准备好了却没有生成记录（通常是提交被拒绝）：刷新后也要留下说明，不能只剩用户消息。
                    // 草稿列表读全之前不下结论，避免旧轮次的结果还没读回时误报。
                    const generationNotStarted = preparationReady && !optimistic && !pendingSlots && draftBefore.current !== undefined && !hasMoreDrafts
                        && !drafts.some(detail => isTurnOrigin(turn, detail.run.originTurnId) && detail.run.status !== "cancelled");
                    const explanation = turn.error && !turn.failureSummary ? explainGenerationError(turn.error) : undefined;
                    const responseFailure = turn.errorReason === "model_empty_response" || turn.errorReason === "model_output_limit";
                    // 正文被工具切成多段时，逐段和整轮 reply 比较永远对不上；按整轮是否隐藏来判断。
                    const hideReply = Boolean(turn.reply.trim()) && !visibleReply(turn);
                    const lastTextPartId = turn.contentParts?.filter(part => part.type === "text" && part.text.trim()).at(-1)?.id;
                    const failure = turn.errorReason === "turn_unconfirmed" && !turn.cancelled
                        ? { title: "这条消息未确认送达", message: "宿主没有记录这条消息。可以放回输入框后重新发送。" }
                        : turn.error && !turn.cancelled && responseFailure
                        ? { title: turn.reply.trim() ? "回复未完成" : "本次未返回内容", message: undefined }
                        : turn.error && !turn.cancelled && turn.failureSummary
                        ? { title: turn.failureSummary.reason, message: turn.failureSummary.action }
                        : explanation
                            ? { title: turn.generationPreparation ? "生成准备失败" : turn.reply.trim() ? "回复未完成" : "处理失败", message: explanation.reason }
                            : undefined;
                    const compactionNote = assistantCompactionNote(turn.compactionReport);
                    // 三种模式共用一个执行流程；生成模式在最后接上提交和生成两步（规则见 assistant-process-model）。
                    const generation = creationTurnGeneration(turn, drafts.filter(detail => isTurnOrigin(turn, detail.run.originTurnId)), batchProgress, { submitting: pendingSlots, notStarted: generationNotStarted });
                    const process = !turnRecovering ? <CreationTurnProcess turn={turn} activities={chat.activities} running={textRunning && (optimistic || chat.connection === "connected" || chat.connection === "observing")}
                        syncing={chat.connection === "recovering" && (optimistic || chat.activeTurnId === turn.turnId)} startedAt={turnStartedAt(turn)} generation={generation}
                        waitingForAnswer={!turn.cancelled && !turn.error && Boolean(turn.questions?.some(question => question.status !== "cancelled" && question.status !== "superseded" && !(question.answer || assistantRecordedAnswer(chat.turns, turn.turnId, question.id))))} /> : null;
                    return <article className="creation-chat-turn" key={turnArticleKey(turn)}>
                    {compactionNote ? <p className="creation-chat-hint" role="note">{compactionNote}</p> : null}
                    {showUserMessage(turn) ? <div className="creation-chat-user-group">
                        <AssistantMessageAttachments attachments={turn.attachments || []} />
                        <CreationUserMessage text={turn.userText || ""} attachments={turn.attachments} skills={turn.skills} />
                        {turn.userText?.trim() ? <div className="creation-user-message-footer"><CreationCopyButton text={turn.userText} label="复制提示词" /></div> : null}
                    </div> : null}
                    {turn.generationPreparation && process ? <div className="creation-chat-answer creation-generation-process"><div className="creation-chat-answer-content">{process}</div></div> : null}
                    {!preparationReady ? <div className="creation-chat-answer" aria-label={`${creativeCopy.assistantName}回复`}><div className="creation-chat-answer-content">
                        {!failure && turnRecovering && !pendingSlots ? <CreationRecovery recordId={turn.turnId} message={chat.error} startedAt={turnStartedAt(turn)} /> : null}
                        {!turn.generationPreparation ? process : null}
                        {textRunning && chat.lifecycleNotice?.turnId === turn.turnId ? <p className="creation-chat-hint" role="status">{chat.lifecycleNotice.text}</p> : null}
                        <AssistantMessageContent preserveTextIdentity parts={turn.contentParts} reply={visibleReply(turn)} renderText={(text, id) => hideReply ? null : <AIMessageMarkdown isStreaming={textRunning && !turnRecovering && (turn.contentParts === undefined || id === lastTextPartId)}>{text}</AIMessageMarkdown>} />
                        {turn.cancelled ? <p className="creation-chat-hint">{drafts.some(detail => isTurnOrigin(turn, detail.run.originTurnId) && detail.submissions.some(submission => submission.taskId)) ? "已停止。已经提交的生成会继续，可以在下方查看。" : "已停止。"}</p> : null}{failure ? <CreationFailure compact recordId={turn.turnId} title={failure.title} message={failure.message} error={turn.error || undefined} failureSummary={turn.failureSummary} busy={retryingTurn === turn.turnId} disabled={chat.busy || chat.loading || mediaSending || Boolean(retryingTurn)} retryLabel={turn.errorReason === "turn_unconfirmed" ? "放回输入框" : undefined} onRetry={() => turn.errorReason === "turn_unconfirmed" ? restoreUnconfirmed(turn) : void retryText(turn)} /> : null}
                    </div></div> : null}
                    {(turn.supplementInputs || turn.supplements?.map(message => ({ message, attachments: [], skills: [], requestId: undefined })))?.map((item, supplementIndex) => {
                        return <div className="creation-chat-supplement" key={item.requestId || supplementIndex} aria-label="用户补充"><AssistantMessageAttachments attachments={item.attachments || []} />{item.message.trim() ? <><CreationUserMessage text={item.message} attachments={item.attachments} skills={item.skills} supplement /><div className="creation-user-message-footer"><CreationCopyButton text={item.message} label="复制提示词" /></div></> : null}<p className="creation-chat-ack" title="已收到补充要求，是否采用请看后续回复"><Check size={12} aria-hidden />已收到</p></div>;
                    })}
                    {(() => {
                        const question = preparationClarification(turn);
                        if (!question) return null;
                        const answered = chat.turns.find(item => item.generationPreparation && pendingClarificationOf(item) === turn.turnId);
                        const answer = answered?.generationClarification ? { turnId: turn.turnId, questionId: question.id, text: answered.generationClarification.answer } : undefined;
                        // 用户没回答就继续发了别的消息，这个问题随之结束；之后再答会按过时的上下文重新准备。
                        const expired = !answer && chat.turns.slice(index + 1).length > 0;
                        // 回答后直接按原参数重新准备并提交生成，中间没有第二次确认，说明和按钮必须如实写出。
                        // 回答只作为判断参考素材和修改对象的资料，不会写进提示词（agent-host/server.mjs）。
                        const parameters = preparationParameters(turn);
                        return <CreationQuestionCard question={question} turnId={turn.turnId} answer={answer} disabled={chat.busy || chat.loading || mediaSending || !input.ready || Boolean(input.pendingGeneration)} expired={expired} onAnswer={answer => answerPreparation(turn, answer)}
                            hint={parameters ? `回答后直接开始生成：${parameters}，按所选渠道计费。` : "回答后会按原参数直接开始生成，按所选渠道计费。"}
                            note="回答只用来判断参考素材和修改对象，不会改动原提示词；要改画面内容请重新发送。"
                            submitLabel={turn.generationPreparation === "video" ? "回答并生成视频" : "回答并生成图片"} />;
                    })()}
                    {notGeneratedReply(turn) ? (() => {
                        const label = turn.generationPreparation === "video" ? "视频" : "图片";
                        const parameters = preparationParameters(turn);
                        const confirmed = chat.turns.some(item => item.generationConfirmation?.fromTurnId === turn.turnId);
                        // 点击后直接按原参数生成，没有第二次确认，计费说明必须写在按钮旁边。
                        return <div className="creation-chat-not-generated">
                            <span className="creation-chat-hint">{confirmed ? `已改为按原消息生成${label}，进度见下方` : `这条消息没有生成${label}。仍要生成会按原参数提交${parameters ? `（${parameters}）` : ""}，并按所选渠道计费。`}</span>
                            {confirmed ? null : <Button size="small" disabled={chat.busy || chat.loading || mediaSending || !input.ready || Boolean(input.pendingGeneration)} onClick={() => void confirmPreparation(turn).catch(report)}>仍然生成{label}</Button>}
                        </div>;
                    })() : null}
                    {!turn.cancelled && !turn.error && turn.questions?.length ? <CreationQuestionGroup questions={turn.questions} turnId={turn.turnId} answers={turn.questions.map(question => question.answer || assistantRecordedAnswer(chat.turns, turn.turnId, question.id))} disabled={chat.busy || chat.loading || !input.ready} expired={question => question.status === "cancelled" || question.status === "superseded"} onAnswer={async (answer, clientRequestId) => {
                        await chat.send(answer.text, { questionAnswer: answer, clientRequestId });
                    }} onAnswerGroup={async (answers, message, clientRequestId) => {
                        await chat.send(message, { questionAnswers: answers, clientRequestId });
                    }} onCancel={groupId => chat.cancelQuestions(turn.turnId, groupId)} cancelDisabled={chat.busy || chat.loading} /> : null}
                    {!turn.cancelled && turn.generationProposals?.length ? <CreationGenerationProposals proposals={turn.generationProposals} disabled={!input.ready || sendBusy} onUse={proposal => {
                        const kind = proposal.kind, state = modeSettings[kind];
                        const live = creationGenerationConfig(config, kind, state.options, state.model);
                        const capability = modelCapabilityConfigFor(live, state.model);
                        // 图片方案没有建议参数时也要对齐 GIF 开关：静态方案会关掉此前打开的动图。
                        const applied = kind === "image" ? capability.image && applyImageProposalOptions(capability.image, { ...state.options, size: live.size, quality: live.quality }, proposal.options) : proposal.options && capability.video && applyVideoProposalOptions(capability.video, proposal.options);
                        const skippedAll = proposal.options && !applied ? { options: {}, applied: [], skipped: proposalOptionLabels(proposal.options) } : undefined;
                        input.setCreation({ ...modeSettings, mode: kind, [kind]: { ...state, options: { ...state.options, ...applied?.options }, ...(kind === "image" && applied?.applied.includes("size") ? { sizeManuallySelected: true } : {}) } }); input.setText(proposal.prompt); input.setAttachments(turn.attachments || []);
                        const notice = proposalOptionsFeedback(applied || skippedAll || { options: {}, applied: [], skipped: [] });
                        setFeedback(notice ? { text: notice, error: false } : null); jumpToLatest();
                        requestAnimationFrame(() => references.referenceInputRef.current?.focus());
                    }} /> : null}
                    {[
                        ...drafts.filter(detail => isTurnOrigin(turn, detail.run.originTurnId)).map(detail => ({ detail, pending: undefined })),
                        ...(pendingSlots && pendingGeneration ? [{ detail: undefined, pending: pendingGeneration }] : []),
                    ].map(item => draftCard(item.detail, item.pending, Boolean(turn.generationPreparation)))}
                    {!textRunning && !turnRecovering && !preparationReady && !pendingSlots && !drafts.some(detail => isTurnOrigin(turn, detail.run.originTurnId) && detail.submissions.some(submission => submission.taskId)) ? <CreationReplyActions text={visibleReply(turn)} createdAt={turnStartedAt(turn)} completedAt={turn.completedAt} onCreate={turn.cancelled || turn.error || turn.generationProposals?.length ? undefined : (kind, prompt) => { input.setCreation({ ...modeSettings, mode: kind }); input.setText(prompt); input.setAttachments(turn.attachments || []); setFeedback(null); jumpToLatest(); }} /> : null}
                </article>; })}
                {selectedLocal ? <div role="status" className="creation-chat-hint">输入草稿仍保留。{selectedLocal.conflictRemote ? <>工作区中另有一个版本，两个版本均保留。<Button size="small" type="text" aria-pressed={legacySource === "local"} onClick={() => setLegacySource("local")}>草稿版本</Button><Button size="small" type="text" aria-pressed={legacySource === "server"} onClick={() => setLegacySource("server")}>工作区版本</Button></> : null}</div> : null}
                {legacy.map(item => <CreationMessageView key={item.id} item={item as unknown as CreationMessage} shotNumber={0} onEditUserMessage={() => void create()} onRetryFailure={() => void create()} onCreateVariant={() => void create()} onContinueCanvas={ids => { const path = creationCanvasHandoffPath(ids || []); if (path) navigate(path); }} openingCanvas={false} />)}
                {legacy.length ? <p className="creation-chat-hint">这是原有创作记录。新建对话即可使用{creativeCopy.creationName}。</p> : null}
                {/* A not-yet-admitted request has no turn to carry its status, so it is the only global notice. */}
                {pendingTurn && chat.connection === "recovering" && !chat.turns.some(turn => turn.clientRequestId === pendingTurn.clientRequestId) ? <div className="creation-chat-notice" role="status">{chat.error || "正在确认请求是否已受理，请稍候。"}<Button size="small" icon={<RefreshCw size={13} />} onClick={() => void chat.refresh().catch(report)}>重新读取</Button></div> : null}
                {chat.error && !hostNotice && chat.connection !== "recovering" ? <div className="creation-chat-notice" role="alert">{chat.error}<Button size="small" icon={<RefreshCw size={13} />} onClick={() => void chat.refresh().catch(report)}>重新读取</Button></div> : null}
                <div ref={bottom} />
            </div>
        </div>
        {!selectedId || scope ? <div ref={composerAnchor} className={`creation-chat-input${modeIntro ? " is-mode-intro" : ""}`}>
            {chat.supplementError ? <p className="creation-chat-error" role="alert">{chat.supplementError}</p> : null}
            {awayFromBottom ? <Button className="creation-chat-jump" size="small" icon={<ArrowDown size={13} />} onClick={jumpToLatest}>回到最新</Button> : null}
            {/* 模式标签与参考 / 技能 / 输入框同一个锁定条件。 */}
            <div className={`creation-composer-header${feedback ? " has-feedback" : ""}`}>
                <CreationModeTabs value={mode} disabled={inputDisabled} onChange={mode => input.setCreation({ ...modeSettings, mode })} onActivate={() => references.referenceInputRef.current?.focus()} />
                {feedback ? <div className={`creation-chat-feedback${feedback.error ? " is-error" : ""}`}>
                    {feedback.error ? <CircleAlert size={16} aria-hidden /> : null}
                    <span role={feedback.error ? "alert" : "status"} className={feedback.error ? "creation-chat-error" : "creation-chat-hint"}>{feedback.text}</span>
                    <Button type="text" size="small" aria-label="关闭操作提示" icon={<X size={13} aria-hidden />} onClick={() => setFeedback(null)} />
                </div> : null}
            </div>
            <AssistantComposer layout="chat"
                contextUsage={chat.contextUsage} showContextUsage={showContextUsage}
                showSendTooltip={false}
                actionLabel={!textMode ? mode === "image" ? "生成图片" : "生成视频" : undefined}
                placeholder={textMode ? creativeCopy.textPlaceholder : mode === "image" ? creativeCopy.imagePlaceholder : creativeCopy.videoPlaceholder}
                placeholderSuggestions={placeholderSuggestions}
                sendBusy={sendBusy} stopBusy={chat.stopping} stopDisabled={chat.connection === "sending"} stopLabel="停止回复" singleAction
                modelContent={tools => textMode ? <div className="creation-media-toolbar">{tools}<AssistantModelPicker busy={sendBusy || chat.loading} popupClassName="creation-popup-surface" /></div> : <CreationMediaControls key={mode} config={config} settings={modeSettings} onChange={input.setCreation} onMissingConfig={settings} tools={tools} disabled={inputDisabled} />}
                includeAssetLibrary={false} combineMaterialSources materialLabel="参考" onOpenReferences={() => { references.close(); libraryConversation.current = selectedId; setLibraryOpen(true); }} referenceLabel="资产库" referenceSectionLabel="已添加素材"
                referenceInputRef={references.referenceInputRef} mentionMenuLayout="composer" mentionMenuClassName="creation-popup-surface" mentionExcludeKinds={["skill"]} mentionQuickActions skillsLabel="打开技能库" skillsText="技能" skillsOpen={references.open} onOpenSkills={() => references.setOpen(true)}
                slashReferences={references.slashReferences} onSelectSlashReference={references.selectSlashReference} onSlashMenuOpen={() => void references.load()} slashLoading={references.loading} slashLoadError={references.error}
                mentionSearchPlaceholder="搜索本对话附件和生成作品" mentionEmptyText="本对话还没有可引用的附件或生成作品"
                value={input.text} onChange={changeCreationPrompt} inputOverlayContent={mode !== "text" ? <div className="canvas-assistant-input-overlay">
                    <Tooltip title={promptOptimizerDisabled ? promptOptimizerDisabledReason : "优化提示词"} placement="right">
                        <Button type="text" className={`creation-prompt-icon creation-prompt-optimize creation-prompt-optimize-${mode}${promptOptimizerDisabled ? " is-disabled" : ""}${promptOptimizing ? " is-optimizing" : ""}`} aria-label="优化提示词" aria-disabled={promptOptimizerDisabled} aria-busy={promptOptimizing} onClick={() => { if (!promptOptimizerDisabled) void optimizeCreationPrompt(); }} icon={<Sparkles size={14} aria-hidden />} />
                    </Tooltip>
                    {promptUndo && promptUndo.optimized === input.text ? <Tooltip title="撤回优化" placement="right"><span>
                        <Button type="text" className="creation-prompt-icon creation-prompt-undo" aria-label="撤回优化" disabled={promptOptimizing || inputDisabled} onClick={() => { const previous = promptUndo.before; setPromptUndo(null); references.onChange(previous); }} icon={<Undo2 size={14} aria-hidden />} />
                    </span></Tooltip> : null}
                </div> : null} onSend={() => void send()} onStop={() => { if (!mediaSubmitting.current) void chat.stop().catch(report); }} streaming={chat.busy && !mediaSending}
                disabled={inputDisabled} sendDisabled={sendDisabled} inputBusy={input.uploads.length > 0 || inspiration.busy} references={references.references} onSelectReference={references.onSelectReference} selectedCount={0} selectionAttached={false} onDetachSelection={() => {}} hasAttachments={input.attachments.length > 0} onFiles={addFiles}
                fileAccept={assistantAttachmentFileAccept(uploadTypes)} fileUploadDisabled={!uploadTypes.length}
                headerContent={hostNotice ? <AssistantStatusBanner notice={hostNotice} busy={hostBusy} onAction={() => {
                    if (hostNotice.action === "model-settings") { navigate(settingsPath("channels")); return; }
                    void checkHost(host?.reason !== "host_busy").then(status => { if (status?.available) return chat.refresh(); }).catch(report);
                }} /> : undefined} inputContent={<>
                <CreationInputAttachments key={`${accountId}:${selectedId || "new"}`} input={input} disabled={inputDisabled} />
                {input.error ? <p className="creation-chat-file-feedback" role="status">{input.error}{input.saveFailed ? <Button type="text" size="small" onClick={() => void input.flush().catch(report)}>重新保存输入</Button> : null}</p> : null}
                {references.selectionError ? <p className="creation-chat-error" role="alert">{references.selectionError}</p> : null}
            </>} />
        </div> : null}
        {!selectedId && showInspiration ? <CreationInspirationGallery key={accountId} connectionLost={hostDown} creation={modeSettings} disabled={uploadDisabled || inspiration.busy || mediaSending || chat.busy || input.uploads.length > 0 || Boolean(input.pendingGeneration)} hasDraft={Boolean(input.text.trim() || input.attachments.length || input.skills.length)} onUse={inspiration.apply} /> : null}
        <AppDrawer className="creation-chat-history-drawer" classNames={{ body: "creation-chat-history-scroll" }} open={historyOpen} focusable={{ trap: !deleting }} keyboard={!edit && !deleting} onClose={() => { setHistoryOpen(false); setArchiveError(""); if (edit?.location === "history") setEdit(null); }} title="历史对话" size={360}><div className="creation-chat-history">
            {/* 页签按 WAI-ARIA tabs 模式：只有当前页签可 Tab 聚焦，方向键与 Home/End 切换并移动焦点。 */}
            <div className="creation-chat-history-tabs" role="tablist" aria-label="历史对话范围" onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "active" : event.key === "End" ? "archived" : historyTab === "active" ? "archived" : "active";
                setHistoryTab(next);
                event.currentTarget.querySelector<HTMLElement>(`#creation-history-tab-${next}`)?.focus();
            }}>
                {historyTabs.map(tab => <button key={tab.key} id={`creation-history-tab-${tab.key}`} type="button" role="tab" aria-selected={historyTab === tab.key} aria-controls="creation-history-panel" tabIndex={historyTab === tab.key ? 0 : -1} onClick={() => setHistoryTab(tab.key)}>{tab.label}<span>{tab.count}</span></button>)}
            </div>
            {listError ? <div className="creation-chat-history-alert" role="alert"><span>{listError}</span><Button type="text" size="small" onClick={() => void load()}>重新读取</Button></div> : null}
            {archiveError ? <div className="creation-chat-history-alert" role="alert"><span>{archiveError}</span><Button type="text" size="small" aria-label="关闭归档提示" icon={<X size={13} aria-hidden />} onClick={() => setArchiveError("")} /></div> : null}
            <div id="creation-history-panel" className="creation-chat-history-panel" role="tabpanel" aria-labelledby={`creation-history-tab-${historyTab}`}>{historyTab === "active" ? <>
                {localOnly.length ? <div className="creation-chat-history-group">
                    {localOnly.map(local => <div className={`creation-chat-history-row${local.id === selectedId ? " is-selected" : ""}`} key={local.id}><span className="creation-chat-history-status" aria-hidden /><button type="button" className="creation-chat-history-title" title={String(local.title || "本地创作草稿")} aria-pressed={local.id === selectedId} onClick={() => void select(local.id).catch(report)}>{String(local.title || "本地创作草稿")}</button></div>)}
                </div> : null}
                <div className="creation-chat-history-group">{activeRecords.map(historyRow)}</div>
                {!activeRecords.length && !localOnly.length && !listError ? <p className="creation-chat-history-empty">还没有对话，直接在输入框里开始创作。</p> : null}
            </> : <div className="creation-chat-history-group">
                {archivedRecords.map(historyRow)}
                {!archivedRecords.length ? <p className="creation-chat-history-empty">还没有归档的对话。</p> : null}
            </div>}</div>
        </div></AppDrawer>
        <AppDialog open={Boolean(deleting)} title="删除对话" size="compact" busy={deleteBusy} onClose={() => { if (!deleteInFlight.current) setDeleting(null); }} footer={<>
            <Button onClick={() => { if (!deleteInFlight.current) setDeleting(null); }} disabled={deleteBusy}>取消</Button>
            <Button type="primary" danger disabled={Boolean(deleting?.id === selectedId && chat.busy)} loading={deleteBusy} onClick={() => void remove()}>删除对话</Button>
        </>}>
            <p>删除后会从本机移除这段对话的聊天记录、思考过程和附图，无法恢复。已生成的作品、素材和任务会保留。</p>
            <p>正在运行的回复或生成任务需先停止或完成。</p>
            {deleteError ? <p role="alert" className="creation-chat-error">{deleteError}</p> : null}
        </AppDialog>
        <CreationSkillLibrary open={references.open} onClose={references.close} onAfterClose={() => references.referenceInputRef.current?.focus()} />
        <AssetPickerModal open={libraryOpen} onClose={() => setLibraryOpen(false)} onInsert={async (payloads, expected) => {
            assertUserScope(expected);
            if (libraryConversation.current !== selectedRef.current) throw new Error("对话已切换，请重新选择素材");
            const next = payloads.map(payload => {
                if (payload.kind === "character" || !payload.assetId) throw new Error("请选择已保存的图片、视频、音频或文件");
                const key = payload.kind === "text" ? payload.content : payload.storageKey;
                const resourceId = resourceIdFromStorageKey(key);
                if (!resourceId) throw new Error("素材文件尚未保存到工作区，请先从电脑导入");
                return { resourceId, assetId: payload.assetId, kind: payload.kind === "text" ? "file" as const : payload.kind, name: payload.title, mimeType: payload.kind === "text" ? "text/plain" : payload.mimeType || `${payload.kind}/*`, bytes: payload.kind === "text" ? 0 : payload.bytes || 0, purpose: "analysis" as const };
            });
            if (next.length + input.attachments.length > 16) throw new Error("每条消息最多添加 16 个附件");
            input.setAttachments(value => [...value, ...next.filter(item => !value.some(existing => existing.resourceId === item.resourceId))]);
        }} />
    </CreationFileDropZone>;
}
