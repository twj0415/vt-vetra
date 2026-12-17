// 内置创作助手：页面只与当前 Go 代理通信，助手宿主和模型凭据不进入页面。
// 三个端点的真实路径都在 /api/assistant/* 下；写错路径会让面板永远拿不到回复。
import { ApiError, getTransportFailureKind, http } from "./request";
import { captureBackendFetch } from "./backend-fetch";
import { desktopRuntimeSession } from "@/services/desktop/runtime-session";
import { isTauriWorkspaceDocument } from "@/services/desktop/tauri-runtime";
import { creativeCopy } from "@/constants/creative-copy";
import { normalizePermissionMode, type AssistantPermissionMode, type AssistantSkillMode } from "@/constants/assistant";
import { useConfigStore, type AiConfig } from "@/stores/use-config-store";
import { assertUserScope, captureUserScope, userScopeMatches, type CapturedUserScope } from "@/lib/user-scope-guard";
import { getErrorMessage } from "@/lib/errors";
import type { CanvasBounds } from "@/lib/canvas/canvas-viewport";

const ASSISTANT = creativeCopy.assistantName;

/** 一轮带着错误结束、又没有更具体的原因时的兜底说法；创作页和画布共用，不提画布。 */
export const ASSISTANT_TURN_INCOMPLETE_TEXT = "这一轮没有全部完成，请核对已经完成的内容。";
/** 发送前模型选择还没写入本机配置：两个页面的发送入口共用。 */
export const ASSISTANT_MODEL_UNSAVED_TEXT = `${ASSISTANT}模型还没保存成功，请稍后重试`;

/** 后端给出的不可用原因（穷举，见契约 A1）；未知值一律走兜底文案。 */
export type AssistantUnavailableReason =
    | "model_not_configured"
    | "credential_missing"
    | "model_protocol_unsupported"
    | "model_limits_invalid"
    | "model_tool_parameter_mode_invalid"
    | "model_runtime_init_failed"
    | "host_starting"
    | "host_start_failed"
    | "host_unreachable";

export type AssistantModelInfo = {
    id: string;
    channelId: string;
    channelName: string;
};

export type AssistantBusinessScope = { kind: "canvas" | "creation"; id: string };
type AssistantTarget = string | AssistantBusinessScope;
const scopeBody = (target: AssistantTarget) => typeof target === "string" ? { canvasId: target } : { scope: target };
const scopeQuery = (target: AssistantTarget) => new URLSearchParams(typeof target === "string" ? { canvasId: target } : { scopeKind: target.kind, scopeId: target.id });

export type AgentHostStatus = {
    available: boolean;
    reason?: string;
    model?: AssistantModelInfo;
    url?: string;
    health?: { raw?: string };
};

export type AgentToolCall = {
    toolCallId?: string;
    tool: string;
    args?: Record<string, unknown>;
    isError?: boolean;
    error?: string;
    errorReason?: string;
    replayed?: boolean;
};

/** 一个回合真正落到画布上的改动；没写任何东西时后端给 null。 */
export type AssistantTurnChange = {
    revisionBefore: number;
    revisionAfter: number;
    createdNodeIds: string[];
    updatedNodeIds: string[];
    createdEdgeIds: string[];
    timelineUpdated?: boolean;
    deletedNodeIds?: string[];
    deletedEdgeIds?: string[];
    documentUpdated?: boolean;
    canvasChanges?: AssistantCanvasChange[];
};

export type AssistantCanvasChange = Omit<AssistantTurnChange, "canvasChanges"> & { canvasId: string; operationIds: string[] };

/** 付费生成提议：后端只登记，不生成、不扣费，执行发生在画布既有生成链路。 */
export type AssistantGenerationProposal = {
    proposalId: string;
    kind: "image" | "video";
    nodeIds: string[];
    model: string;
    modelKey: string;
    note?: string;
    source?: { canvasId: string; canvasRevision: number; modelConfigRevision: number };
};

/** failureCode 是请求日志的内部错误分类（如 auth、quota_user、timeout），只用于判断能否继续，不展示。 */
export type AssistantFailureSummary = { reason: string; action: string; failureCode?: string };
export type AssistantGenerationPreferences = { requestId: string; model: string; count: number; options: Record<string, string>; imageSizeManuallySelected?: boolean };
export type GenerationReferenceRole = "edit-target" | "identity" | "style" | "composition" | "first-frame" | "last-frame" | "motion" | "audio";
export type AssistantContextUsage = { sessionId: string; modelId: string; usedTokens: number | null; contextWindow: number; outputReserveTokens: number; estimated: true };
export type AssistantContextSnapshot = { schemaVersion: 1; contextEpoch: string; revision: number; hash: string; workItemId: string; estimatedTokens: number; reserveTokens: number };
/** 较早的对话在这一轮被自动整理（官方压缩生效）。mode 是摘要来源：官方模型摘要，或失败后的确定性摘要。 */
export type AssistantCompactionReport = { status: "compacted"; mode: "model" | "fallback"; excerpted?: number; omitted?: number };
export type AssistantContinuityReceipt = {
    contextUsage?: AssistantContextUsage | null;
    workItemId?: string;
    workState?: "active" | "waiting_user" | "completed" | "cancelled";
    contextSnapshot?: AssistantContextSnapshot;
    compactionReport?: AssistantCompactionReport;
};
export type GenerationContext =
    | { schemaVersion: 1; status: "ready"; operation: "create" | "edit" | "reference"; rawPrompt: string; prompt: string; historyRevision: string; constraints: { turnId: string; text: string }[]; references: { resourceId: string; role: GenerationReferenceRole; attachment: AssistantAttachment }[]; contextSnapshot?: AssistantContextSnapshot }
    | { status: "needs_clarification"; question: string }
    /** 图片 / 视频模式下这句话不是生成要求：只有文字回复，没有发起生成。 */
    | { status: "not_generation"; reply: string };

/** subject 是宿主按白名单字段生成的展示对象（如《第一集剧本》），不含原始工具参数。
 *  thinking 在回合进行时带最近一段 text；历史与结束回执只带位置和 length，全文按轮读取（getAssistantTurnThinking）。 */
export type AssistantContentPart =
    | { type: "text"; id: string; text: string }
    | { type: "thinking"; id: string; text?: string; length?: number }
    | { type: "tool"; id: string; toolCallId: string; toolName: string; subject?: string; /** 宿主按白名单生成的一行结果说明（“找到 3 个技能”）。 */ note?: string; state: "pending" | "running" | "completed" | "failed" | "interrupted" };

export type AgentTurnEnd = AssistantContinuityReceipt & {
    createdAt?: string;
    attemptStartedAt?: string;
    referenceLabels?: AssistantReferenceLabel[];
    skillRouting?: AssistantSkillRouting;
    generationPreferences?: AssistantGenerationPreferences;
    generationPreparation?: "image" | "video";
    generationContext?: GenerationContext;
    loadedSkills?: AssistantLoadedSkill[];
    completedAt?: string;
    questions?: CreationQuestion[];
    questionAnswer?: CreationQuestionAnswer;
    questionAnswers?: CreationQuestionAnswer[];
    plan?: CreationPlanStep[];
    generationProposals?: CreationGenerationProposal[];
    type: "turn_end";
    turnId?: string;
    logicalTurnId?: string;
    retryOfTurnId?: string;
    /** 宿主本回合实际使用的会话；旧 JSONL 会话首次发消息会交接给新的 Durable 会话，界面据此更新。 */
    sessionId?: string;
    permissionMode?: AssistantPermissionMode;
    reply: string;
    toolCalls: AgentToolCall[];
    change?: AssistantTurnChange | null;
    proposals?: AssistantGenerationProposal[];
    outputs?: AssistantTurnOutput[];
    error: string | null;
    errorReason?: string | null;
    failureSummary?: AssistantFailureSummary;
    cancelled: boolean;
    supplements?: string[];
    attachments?: AssistantAttachment[];
    skills?: AssistantSkillSelection[];
    supplementInputs?: AssistantSupplementInput[];
    persistence?: string;
    contentParts?: AssistantContentPart[];
    metrics?: { firstTokenMs: number | null; totalMs: number };
};

export type AssistantTurn = AssistantContinuityReceipt & {
    agentConfig?: AssistantAgentConfig;
    skillMode?: AssistantSkillMode;
    skillRouting?: AssistantSkillRouting;
    generationPreferences?: AssistantGenerationPreferences;
    generationPreparation?: "image" | "video";
    generationContext?: GenerationContext;
    loadedSkills?: AssistantLoadedSkill[];
    clientRequestId?: string;
    completedAt?: string;
    plan?: CreationPlanStep[];
    generationProposals?: CreationGenerationProposal[];
    generationClarification?: { question: string; answer: string; fromTurnId?: string };
    /** 用户在文字回复后点了“仍然生成”，指向那条文字回复的准备轮次。 */
    generationConfirmation?: { fromTurnId: string };
    turnId: string;
    logicalTurnId?: string;
    retryOfTurnId?: string;
    questions?: CreationQuestion[];
    questionAnswer?: CreationQuestionAnswer;
    questionAnswers?: CreationQuestionAnswer[];
    permissionMode?: AssistantPermissionMode;
    userText: string;
    selectedNodeIds: string[];
    referenceLabels?: AssistantReferenceLabel[];
    reply: string;
    toolCalls: AgentToolCall[];
    change: AssistantTurnChange | null;
    proposals: AssistantGenerationProposal[];
    outputs?: AssistantTurnOutput[];
    error: string | null;
    errorReason?: string | null;
    failureSummary?: AssistantFailureSummary;
    cancelled: boolean;
    supplements?: string[];
    attachments?: AssistantAttachment[];
    skills?: AssistantSkillSelection[];
    supplementInputs?: AssistantSupplementInput[];
    /** 首次发送时间，用于排序；重试沿用原值。 */
    createdAt: string;
    /** 本次尝试开始的时间（宿主写入）；重试后耗时从这里重新算。旧记录没有这个字段。 */
    attemptStartedAt?: string;
    contentParts?: AssistantContentPart[];
};

/** Trusted render receipts in creation order; task/resource access still uses owned APIs. */
export type AssistantTurnOutput = { taskId: string; kind: "video"; sourceRevision?: number };
export type CreationQuestion = { id: string; question: string; options: Array<{ id: string; label: string; description?: string; recommended?: boolean }>; groupId?: string; workItemId?: string; revision?: number; reason?: string; status?: "waiting_user" | "answered" | "adopted" | "cancelled" | "superseded"; waitingStartedAt?: string; answeredAt?: string; answer?: CreationQuestionAnswer; decision?: { constraintIds: string[]; turnId: string } };
export type CreationQuestionAnswer = { turnId: string; questionId: string; optionId?: string; text: string; workItemId?: string; revision?: number };
export type CreationPlanStep = { id: string; title: string; status: "pending" | "in_progress" | "completed" };
/** A text-mode generation plan shown as a card; it never admits a task by itself. */
export type CreationProposalQuality = "standard" | "high" | "max";
/**
 * 助手建议的生成参数意图；点击“去生成”时按当前模型能力映射，不直接作为模型取值。
 * gif 与帧参数只出现在图片方案里：GIF 是图片的输出格式，宿主会丢弃动图方案的比例。
 */
export type CreationProposalOptions = { aspectRatio?: string; quality?: CreationProposalQuality; seconds?: number; gif?: boolean; frameCount?: number; frameDurationMs?: number };
export type CreationGenerationProposal = { id: string; type: "creation_generation"; kind: "image" | "video"; title: string; prompt: string; options?: CreationProposalOptions };

export type AssistantSessionSummary = {
    sessionId: string;
    title: string;
    updatedAt: string;
    turnCount: number;
};

export type AssistantSessionList = {
    currentSessionId: string | null;
    sessions: AssistantSessionSummary[];
};

export type AssistantHistory = {
    contextUsage?: AssistantContextUsage | null;
    rejectedRequests?: { turnId: string; clientRequestId: string; errorReason: string; completedAt: string }[];
    loadedSkills?: AssistantLoadedSkill[];
    hasMore?: boolean;
    nextBefore?: string | null;
    sessionId: string;
    turns: (AssistantTurn & { undone?: boolean })[];
    active?: { turnId: string; logicalTurnId?: string; retryOfTurnId?: string; clientRequestId?: string; userText: string; selectedNodeIds: string[]; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; skillRouting?: AssistantSkillRouting; loadedSkills?: AssistantLoadedSkill[];
        questionAnswer?: CreationQuestionAnswer; questionAnswers?: CreationQuestionAnswer[];
        referenceLabels?: AssistantReferenceLabel[]; plan?: CreationPlanStep[]; attemptStartedAt?: string;
        references?: AgentChatReference[]; supplements?: string[]; supplementInputs?: AssistantSupplementInput[]; permissionMode?: AssistantPermissionMode; generationPreparation?: "image" | "video"; reply?: string; contentParts?: AssistantContentPart[]; createdAt: string; status: "running" } | null;
};

// UI 会话凭据只保存在内存里：刷新页面即重新签发，不写入 localStorage。
let uiSession: { token: string; expiresAt: number; scope: CapturedUserScope; runtime?: AbortSignal } | null = null;
let uiSessionPending: { promise: Promise<string>; scope: CapturedUserScope; runtime?: AbortSignal } | null = null;
let uiSessionGeneration = 0;

/**
 * 服务端失败原因只用于分支，展示给用户的永远是用户语。
 * 这些 reason 由后端给出（见 handler/agent_proxy.go 与 agent_host_lifecycle.go）。
 */
export function agentAssistantFailureText(reason: string | undefined, fallback = `${ASSISTANT}暂时不可用，请稍后再试。`) {
    switch (reason) {
        // 写法：一句发生了什么，一句结果或下一步；不出现上下文、校验、Schema、轮次这类实现用语。
        // 涉及生成时必须说清有没有开始生成。技术细节留给日志和排查信息。
        case "context_source_changed":
        case "context_required_source_missing":
        case "context_projection_invalid":
            return "对话记录有变化，这一轮已停下。请重新读取对话后再继续，原有记录都还在。";
        case "context_projection_too_large":
        case "context_window_exceeded":
            return "这次要处理的内容太多，已停下。请减少素材，或把任务拆小后再发。";
        // 本轮内容不多，是之前的对话太长：减少本轮素材没有用。
        case "context_history_exceeded":
            return "历史对话超出当前模型的上下文上限，这一轮已停下。请核对已完成的操作，再切换到上下文更长的模型或新建对话继续。";
        case "context_compaction_failed":
            return "整理较早的对话时出错，这一轮没有完成。再发一次会换一种方式整理，已有内容都会保留。";
        case "revision_conflict":
            return "画布内容已变化，请核对最新内容后继续。";
        case "node_locked":
            return "目标节点已锁定，解锁后可继续修改。";
        case "node_kind_mismatch":
            return "所选节点类型与操作不匹配，请检查选区。";
        case "canvas_read_node_missing":
            return "在当前画布找不到目标节点，请重新选择。";
        case "canvas_receipt_missing":
            return "未能确认全部操作结果，请核对画布。";
        case "context_constraint_conflict":
            return "前面的几条要求互相冲突，请说明要保留哪一条后再继续。";
        case "creation_waiting_user":
        case "creation_question_dependency_pending":
            return "还有问题需要你回答，请先完成上面的问题卡。";
        case "context_project_rules_changed":
            return "作品规则在这一轮里改过，已停下。请按新规则重新发送。";
        case "context_sensitive_material":
            return "内容里可能有密钥或敏感链接，已跳过这部分。密钥请在设置里管理。";
        case "model_tool_parameter_mode_invalid":
            return "这个文本模型的「工具参数模式」设置无效，请在模型设置里重新保存。";
        case "model_limits_invalid":
            return "模型的上下文窗口或输出上限配置无效，请在设置中重新保存该文本模型的相关设置。";
        // 下面这组都发生在开始生成之前：每句都写明“还没开始生成”，让用户知道不会扣费。
        case "generation_context_strict_unavailable":
            return "本机的模型调用设置没有生效，还没开始生成。请在模型设置里重新保存「工具参数模式」后重试。";
        case "generation_context_strict_unsupported":
            return "当前文本模型不支持严格调用方式，还没开始生成。请在模型设置里把「工具参数模式」改为兼容模式。";
        case "generation_context_schema_unsupported":
            return "模型渠道不接受这次的参数格式，还没开始生成。请在模型设置里把「工具参数模式」改为兼容模式后重试。";
        case "generation_context_missing":
            return "模型没有返回生成参数，还没开始生成。请重试；多次失败请换一个文本模型。";
        case "bad_request":
        case "invalid_argument":
            return "这条消息或引用的素材有问题，请检查后重新发送。";
        case "generation_context_raw_prompt_changed":
            return "模型多次改写了你的原文，还没开始生成。请重试，或换一个文本模型。";
        case "generation_context_invalid":
        case "generation_context_invalid_reference":
        case "generation_context_incompatible_reference":
        case "generation_context_ambiguous_reference":
        case "generation_context_invalid_operation":
        case "generation_context_invalid_constraints":
            return "没能整理出可用的生成参数，还没开始生成。请调整描述或参考素材后重试。";
        case "generation_context_changed":
            return "对话内容已更新，这次的生成参数已失效，还没开始生成。请重新发送。";
        case "generation_context_conflict":
            return "整理出的生成参数与本次请求不一致，还没开始生成。请重新发送。";
        case "generation_context_too_large":
            return "要生成的内容太多，还没开始生成。请缩短描述或减少参考素材。";
        case "invalid_media_target":
        case "media_not_referenced":
        case "media_reference_unreadable":
        case "assistant_reference_invalid":
            return "引用素材无法使用，请移除后从作品或素材库重新引用。";
        case "scope_denied":
            return "这段对话不能使用所引用的内容，请检查引用的素材后重试。";
        case "asset_not_found":
        case "resource_not_found":
        case "media_not_found":
        case "resource_missing":
        case "asset_foreign":
        case "resource_foreign":
            return "引用的素材已不存在或无法访问，请重新选择素材。";
        case "resource_not_ready":
        case "output_not_ready":
            return "引用素材尚未保存完成，请等待保存完成后重新发送。";
        case "media_probe_failed":
        case "media_ffmpeg_unavailable":
            return "参考素材读取失败，请检查本机媒体工具或重新选择素材。";
        case "media_image_invalid":
            return "参考图片无法解码，请重新选择完整的图片。";
        case "attachment_read_failed":
        case "media_read_failed":
        case "media_processing_failed":
            return "参考素材读取失败，请重新选择素材后再发送。";
        case "desktop_token_required":
            return "桌面连接已失效，请重新打开应用后再发送，输入已保留。";
        case "skill_instruction_too_large":
            return "所选技能正文过大，请减少所选技能或将部分内容移到参考文件后重试。";
        case "body_too_large":
        case "http_413":
            return "本次消息内容过大，请缩短消息或减少附件后重试。";
        case "assistant_context_too_large":
            return "这次要处理的内容太多，消息没有发出。请减少引用的素材或缩短消息后再发。";
        // 下面几类会在创作页和画布上出现：只说结果和保留了什么，下一步由各页面的按钮表达。
        case "turn_timeout":
            return "模型响应太久，这一轮没有完成。已经完成的内容会保留。";
        case "turn_interrupted":
            return "这一轮中断了。已经完成的内容会保留，请核对后再继续。";
        case "turn_unconfirmed":
            return "这条消息未确认送达，可以放回输入框重新发送。";
        case "turn_request_budget_exhausted":
        case "turn_tool_step_budget_exhausted":
            return "这一轮步骤太多，已自动停下。已经完成的内容会保留，可以发新消息接着做。";
        case "request_budget_exhausted":
            return `${ASSISTANT}的总调用次数已用完，已经完成的内容会保留。请检查${ASSISTANT}设置。`;
        case "request_budget_storage_unavailable":
        case "durable_budget_storage_unavailable":
            return `${ASSISTANT}无法保存运行记录，已停下。请检查磁盘空间后重启应用。`;
        case "model_output_stalled":
            return "模型中途停止响应，这一轮没有完成。已经完成的内容会保留，请核对后再继续。";
        case "model_empty_response":
            return "本次未返回内容";
        case "model_output_limit":
            return "回复未完成";
        case "model_error":
        case "provider_error":
            return "模型没有完成回复。已经完成的内容会保留。";
        case "model_request_failed":
            return "模型暂时没有响应。已经完成的内容会保留。";
        // 安全策略拦截不是服务故障，原样重发通常还会被拦。
        case "model_content_filtered":
            return "内容被模型服务的安全策略拦截，这一轮没有完成。请调整描述或素材后再发送。";
        case "no_model":
            return "这一轮使用的模型已不可用，请检查模型设置后再发送。";
        case "faulted":
            return "这一轮执行时出错，已停下。已经完成的内容会保留。";
        case "turn_preparation_failed":
            return "这一轮在发给模型之前出错，已停下。已经完成的内容会保留，请重新读取对话后再试。";
        case "supplement_preparation_failed":
            return "补充要求没能处理，这一轮已停下。已经完成的内容会保留。";
        case "native_history_unavailable":
            return "之前用过的素材已不可用，请在新对话里重新添加这份素材后再试。";
        // 助手宿主调用本机服务（应用后台）出错：不是消息、素材、授权或对话记录的问题。
        // Go 的通用原因（internal、unavailable 等）不在这里映射，调用方的兜底文案更具体（例如「消息尚未发送」）。
        case "ops_unreachable":
            return "本机服务暂时没有响应，这一轮已停下。已经完成的内容会保留，请稍后重试。";
        case "ops_timeout":
            return "本机服务响应超时，这一轮已停下。已经完成的内容会保留，请稍后重试。";
        case "ops_failed":
            return "本机服务处理失败，这一轮已停下。已经完成的内容会保留，请稍后重试。";
        case "host_timeout":
            return `${ASSISTANT}没有及时回应，处理结果还没确认。请稍后重新读取对话，不要重复发送。`;
        case "model_runtime_init_failed":
            return `${ASSISTANT}的模型没有初始化成功，请重启应用后再试。`;
        case "model_not_configured":
            return "还没有可用的文本模型，请先在设置里配置模型。";
        case "model_protocol_unsupported":
            return `当前模型不支持${ASSISTANT}，请在设置里更换模型。`;
        case "host_unreachable":
        case "host_unhealthy":
        case "host_token_missing":
        case "host_command_missing":
        case "host_start_failed":
        // 宿主在运行但还没拿到业务能力清单；下一次请求会自动重试发现，所以同样提示稍后再试。
        case "operations_unavailable":
            return `${ASSISTANT}还没准备好，请稍后再试。`;
        case "unauthenticated":
        case "forbidden":
            return `当前页面的${ASSISTANT}授权已失效，请重新打开当前页面后再发送。`;
        case "read_only_client":
            return "当前连接仅支持查看，请切换到可编辑的应用连接后再发送。";
        case "session_busy":
            return "上一条消息还在处理中，请等它结束。";
        case "session_not_current":
            return "你已经换到别的对话了，请重新发送这条消息。";
        case "session_not_running":
        case "turn_not_open":
            return "这一轮已经结束，请查看最新结果后发送新消息。";
        case "creation_question_expired":
            return "这个问题已经结束，请直接发送新的创作要求。";
        case "retry_turn_invalid":
            return "这条记录现在不能重试，请重新读取最新状态。";
        case "retry_turn_superseded":
            return "这条记录已经重试过，请查看最新结果后再操作。";
        case "retry_input_unavailable":
            return "这条记录缺少当时补充的内容，无法按原要求重试。";
        case "question_answer_conflict":
        case "submission_request_conflict":
        case "turn_id_conflict":
            return "这条消息之前已用不同内容发送过，请核对最新记录后再继续。";
        case "turn_not_found":
        case "turn_identity_required":
            return "这段对话的记录无法使用，输入已保留。请重新打开对话。";
        case "turn_file_corrupt":
        case "turn_store_unavailable":
            return "这段对话的记录读不出来，输入已保留。请检查本机数据后重试。";
        case "invalid_creation_answer":
            return "回答内容无效，请重新选择或填写。";
        default:
            return fallback;
    }
}

export async function getAgentHostStatus(signal?: AbortSignal): Promise<AgentHostStatus> {
    // 状态检查可能等待本地子进程启动，不能沿用普通 API 的 4 秒超时。
    const data = await http.get<AgentHostStatus>("/assistant/status", { signal, timeout: 40_000 });
    return data;
}

/** UI 会话头由页面内存里的凭据提供；助手的每条路由都走同一套认证。 */
async function uiSessionConfig(callerSignal?: AbortSignal) {
    const scope = captureUserScope();
    const { signal } = captureBackendFetch(callerSignal);
    const token = await ensureAgentUiSession();
    signal?.throwIfAborted();
    assertUserScope(scope);
    return { headers: { "X-vetra-Ui-Session": token }, signal, expectedScope: scope };
}

/** 重新拉起助手运行环境。失败必须抛出，界面才不会把「没启动」显示成「已就绪」。 */
export async function restartAgentHost(signal?: AbortSignal): Promise<void> {
    await http.post<{ restarted: boolean }>("/assistant/host/restart", {}, { ...await uiSessionConfig(signal), timeout: 40_000 });
}

/** 读取失败必须与空历史区分，由界面保留原内容并提供重新读取。 */
export async function listAssistantSessions(canvasId: string): Promise<AssistantSessionList> {
    return http.get<AssistantSessionList>(`/assistant/sessions?canvasId=${encodeURIComponent(canvasId)}`, await uiSessionConfig());
}

export async function createAssistantSession(canvasId: AssistantTarget): Promise<string | null> {
    const data = await http.post<{ sessionId: string }>("/assistant/sessions", scopeBody(canvasId), await uiSessionConfig());
    if (!data?.sessionId) throw new Error("没能新建对话，请重试");
    return data.sessionId;
}

export async function activateAssistantSession(canvasId: string, sessionId: string): Promise<string | null> {
    const data = await http.post<{ sessionId: string }>("/assistant/sessions/activate", { canvasId, sessionId }, await uiSessionConfig());
    if (!data?.sessionId) throw new Error("没能切换对话，请重试");
    return data.sessionId;
}

export async function getAssistantHistory(canvasId: AssistantTarget, sessionId?: string, signal?: AbortSignal, beforeTurnId?: string): Promise<AssistantHistory> {
    const query = scopeQuery(canvasId);
    if (sessionId) query.set("sessionId", sessionId);
    if (beforeTurnId) query.set("beforeTurnId", beforeTurnId);
    // 宿主读历史要回放会话记录，可能超过普通 API 的 4 秒超时。
    const data = await http.get<AssistantHistory>(`/assistant/history?${query.toString()}`, { ...await uiSessionConfig(signal), timeout: 30_000 });
    if (!data || !Array.isArray(data.turns)) throw new Error("没能读取对话，请重试");
    return { sessionId: data.sessionId || sessionId || "", contextUsage: data.contextUsage, rejectedRequests: data.rejectedRequests, loadedSkills: data.loadedSkills, hasMore: data.hasMore, nextBefore: data.nextBefore, active: data.active, turns: data.turns.map((turn) => ({
        ...turn,
        error: turn.error ? agentAssistantFailureText(turn.errorReason ?? undefined, ASSISTANT_TURN_INCOMPLETE_TEXT) : null,
    })) };
}

/** 一轮的思考全文，id 与 contentParts 里的 thinking 位置一一对应；超出上限时 truncated 为 true。 */
export type AssistantTurnThinking = { parts: { id: string; text: string }[]; truncated?: boolean };

/** 展开过程区时才读取；思考保存在本机对话文件里，历史接口只带位置，避免每次读历史都带上全文。 */
export async function getAssistantTurnThinking(target: AssistantTarget, sessionId: string, turnId: string, signal?: AbortSignal): Promise<AssistantTurnThinking> {
    const runtimeKey = typeof target === "string" ? target : target.kind === "creation" ? `creation:${target.id}` : target.id;
    const conversationId = `${runtimeKey}@${sessionId}`;
    const data = await http.get<AssistantTurnThinking>(`/assistant/turns/${encodeURIComponent(conversationId)}/${encodeURIComponent(turnId)}/thinking`, { ...await uiSessionConfig(signal), timeout: 30_000 });
    if (!data || !Array.isArray(data.parts)) throw new Error("没能读取思考内容，请重试");
    return { parts: data.parts.filter(part => typeof part?.id === "string" && typeof part.text === "string"), truncated: data.truncated === true };
}

/** 撤销失败的机器可读原因，映射到卡片里的一句话。 */
export type AssistantUndoFailure = "canvas_changed" | "already_undone" | "no_change" | "unknown";

export type AssistantUndoResult = { ok: true; revision: number } | { ok: false; failure: AssistantUndoFailure };

/**
 * 撤销一整回合的改动。后端以新修订号回滚，不倒退历史；
 * 409 的三种原因必须区分，否则用户看不出「能不能再试」。
 */
export async function undoAssistantTurn(turnId: string, canvasId: string): Promise<AssistantUndoResult> {
    try {
        const data = await http.post<{ revision: number }>(`/assistant/turns/${encodeURIComponent(turnId)}/undo`, { canvasId }, await uiSessionConfig());
        return { ok: true, revision: data?.revision ?? 0 };
    } catch (error) {
        return { ok: false, failure: assistantUndoFailure(error) };
    }
}

/** 已撤销的一轮不再开始生成；这是后端给出的唯一判定，界面隐藏按钮只是提示。 */
export const ASSISTANT_PROPOSAL_UNDONE_TEXT = "这一轮已撤销，不会生成。";

/**
 * 开始生成前由后端确认生成建议所属的一轮仍然有效。
 * 返回 null 表示可以继续；否则返回给用户看的一句话，不会提交任何生成。
 */
export async function confirmAssistantProposalRunnable(turnId: string, proposalId: string, canvasId: string): Promise<string | null> {
    try {
        await http.post<{ runnable: boolean }>(`/assistant/turns/${encodeURIComponent(turnId)}/proposals/${encodeURIComponent(proposalId)}/run`, { canvasId }, await uiSessionConfig());
        return null;
    } catch (error) {
        const reason = error instanceof ApiError ? error.reason : undefined;
        if (reason === "turn_undone") return ASSISTANT_PROPOSAL_UNDONE_TEXT;
        if (reason === "turn_not_found") return `找不到这一轮对话，未提交生成。请让${ASSISTANT}重新提出方案。`;
        return "无法确认这项生成是否还能进行，未提交生成。请检查连接后重试。";
    }
}

export function assistantUndoFailure(error: unknown): AssistantUndoFailure {
    const reason = error instanceof ApiError ? error.reason : undefined;
    switch (reason) {
        case "canvas_changed_since_turn":
            return "canvas_changed";
        case "turn_already_undone":
            return "already_undone";
        case "turn_has_no_change":
            return "no_change";
        default:
            return "unknown";
    }
}

export async function ensureAgentUiSession(): Promise<string> {
    const scope = captureUserScope();
    const runtime = isTauriWorkspaceDocument() ? desktopRuntimeSession.capture().signal : undefined;
    if (uiSession && uiSession.runtime === runtime && userScopeMatches(uiSession.scope, scope) && Date.now() + 30_000 < uiSession.expiresAt) return uiSession.token;
    if (uiSessionPending && uiSessionPending.runtime === runtime && userScopeMatches(uiSessionPending.scope, scope)) return uiSessionPending.promise;
    const generation = ++uiSessionGeneration;
    const promise = issueAgentUiSession(scope, generation, runtime);
    uiSessionPending = { promise, scope, runtime };
    try {
        return await promise;
    } finally {
        if (uiSessionPending?.promise === promise) uiSessionPending = null;
    }
}

async function issueAgentUiSession(scope: CapturedUserScope, generation: number, runtime?: AbortSignal): Promise<string> {
    let data: { token?: string; expiresAt?: string };
    try {
        data = await http.post<{ token: string; expiresAt: string }>("/assistant/ui-session", {}, { expectedScope: scope, signal: runtime });
    } catch (error) {
        const status = error instanceof ApiError ? error.status : undefined;
        const transport = getTransportFailureKind(error);
        const fallback = transport === "timeout" ? `连接${ASSISTANT}超时，消息尚未发送，请稍后重试。`
            : transport === "network" ? `无法连接本地${ASSISTANT}，消息尚未发送，请检查应用连接。`
            : status === 403 ? agentAssistantFailureText("forbidden") : `暂时无法建立${ASSISTANT}连接，消息尚未发送，请稍后重试。`;
        const reason = error instanceof ApiError ? status === 403 && error.reason === "invalid_argument" ? "forbidden" : error.reason : undefined;
        throw new Error(agentAssistantFailureText(reason, fallback), { cause: error });
    }
    if (!data?.token) throw new Error(`${ASSISTANT}连接信息不完整，消息尚未发送，请重新打开当前页面。`);
    runtime?.throwIfAborted();
    assertUserScope(scope);
    if (generation !== uiSessionGeneration) throw new Error("当前页面会话已更新，请重新发送");
    // Invalid/missing expiry is never cached; the server remains the authority on validity.
    const expiresAt = Date.parse(data.expiresAt ?? "");
    uiSession = Number.isFinite(expiresAt) ? { token: data.token, expiresAt, scope, runtime } : null;
    return data.token;
}

export function resetAgentUiSession() {
    uiSession = null;
    uiSessionPending = null;
    uiSessionGeneration += 1;
}

export type AgentLifecycleEvent = {
    type: "lifecycle";
    canvasProgress?: AssistantTurnChange;
    toolCallId?: string;
    phase: "compaction" | "compaction_end" | "retry" | "retry_end" | "tool" | "tool_end";
    toolName?: string;
    reason?: string;
    aborted?: boolean;
    willRetry?: boolean;
    attempt?: number;
    maxAttempts?: number;
    success?: boolean;
};

export type StreamHandlers = {
    onContextUsage?: (usage: AssistantContextUsage | null) => void;
    onAdmitted?: (turnId?: string) => void;
    onQuestionsAccepted?: () => void;
    onPlan?: (steps: CreationPlanStep[]) => void;
    onSession?: (sessionId: string, turnId?: string) => void;
    onDelta?: (delta: string) => void;
    onContent?: (parts: AssistantContentPart[]) => void;
    onTurnEnd?: (end: AgentTurnEnd) => void;
    onLifecycle?: (event: AgentLifecycleEvent) => void;
};

/**
 * 流式结束但本次回合没有结算事件时的用户可见错误。
 *
 * 宿主对每一次对话都恰好发一条 `turn_end`；收到它才算这一回合真的结束。
 * 把「流断了」当成正常结束会让面板停在一段半截回复上，必须显式失败。
 */
export const AGENT_STREAM_INCOMPLETE_MESSAGE = "回复连接已中断，正在核对这条消息的处理结果，请勿重复发送";

export class AgentObserverInterruptedError extends Error {
    constructor(readonly reason?: string) {
        super(AGENT_STREAM_INCOMPLETE_MESSAGE);
        this.name = "AgentObserverInterruptedError";
    }
}

/**
 * 界面明确引用、且后端会再校验归属的额外资源。
 * 内置助手默认能读当前画布与画布关联的素材/任务；额外画布只读，素材只读。
 */
export type AgentChatReference = {
    kind: "asset" | "canvas";
    id: string;
};

export type AssistantAttachmentPurpose = "analysis" | "character" | "scene" | "style" | "motion" | "first-frame" | "last-frame" | "rhythm" | "sound";
export type AssistantAttachment = {
    resourceId: string;
    kind: "image" | "video" | "audio" | "file";
    name: string;
    mimeType: string;
    bytes: number;
    width?: number;
    height?: number;
    purpose: AssistantAttachmentPurpose;
    start?: number;
    end?: number;
    durationMs?: number;
    nodeId?: string;
    assetId?: string;
};
/** Only persisted resource descriptors cross HTTP; never copy local preview/File data. */
function attachmentRequestValue({ resourceId, kind, name, mimeType, bytes, width, height, purpose, start, end, durationMs, nodeId, assetId }: AssistantAttachment): AssistantAttachment {
    return { resourceId, kind, name, mimeType, bytes, width, height, purpose, start, end, durationMs, nodeId, assetId };
}
/** skillName/version 是后端在选定时记下的显示名；缺失表示技能已不可识别，界面不得退回显示标识。 */
export type AssistantSkillSelection = { skillId: string; versionId: string; contentHash: string; skillName?: string; version?: string };
/** 宿主实际读取过的技能版本；选中或发送不等于已加载。 */
export type AssistantLoadedSkill = AssistantSkillSelection & { source: "selected" | "tool"; turnId: string };
export type AssistantSkillRouting = {
    policyVersion: string;
    mode: "auto" | "manual" | "disabled" | "explicit";
    selected: AssistantSkillSelection[];
    matches: Array<{ pin: AssistantSkillSelection; skillName?: string; reason: string; status: "matched" | "loaded" | "unavailable"; error?: string }>;
    stages: Array<{ phase: string; pin: AssistantSkillSelection; skillName?: string; version?: string; status: "completed" | "blocked";
        summary: string; evidence: "assistant-report"; inputFrom?: string; output?: { kind: "reply"; ref: string; artifactType: string } }>;
    changes: Array<{ requestId: string; mode: "auto" | "manual" | "disabled" | "explicit"; selected: AssistantSkillSelection[] }>;
};
export type AssistantReferenceLabel = { token: string; title: string; kind: string; memberCount?: number };
export type AssistantSupplementInput = { skillMode?: AssistantSkillMode; requestId?: string; message: string; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; referenceLabels?: AssistantReferenceLabel[] };

export type AssistantAgentConfig = Pick<AiConfig, "agentThinkingLevel" | "agentSkillLoading">;
export type AssistantGenerationTemplate = { type: string; operation: string; provider?: string; model: string; logicalModelId?: string; input: Record<string, unknown> };
export type AgentChatRequest = {
    agentConfig?: AssistantAgentConfig;
    skillMode?: AssistantSkillMode;
    generationPreferences?: AssistantGenerationPreferences;
    /** Credential-free request without references; Go completes and submits it after preparation. */
    generationTemplate?: AssistantGenerationTemplate;
    /** An earlier preparation's question and the user's answer; the prompt stays the original request. */
    generationClarification?: { question: string; answer: string; fromTurnId?: string };
    /** The user chose to generate after an earlier preparation answered this message in text. */
    generationConfirmation?: { fromTurnId: string };
    generationPreparation?: "image" | "video";
    questionAnswer?: CreationQuestionAnswer;
    /** 一组问题逐个回答完后一次提交；message 为按顺序汇总的回答。 */
    questionAnswers?: CreationQuestionAnswer[];
    clientRequestId?: string;
    retryOfTurnId?: string;
    permissionMode?: AssistantPermissionMode;
    signal?: AbortSignal;
    selectedNodeIds?: string[];
    canvasView?: CanvasBounds;
    /** 当前消息里 @ 引用到的资源；后端逐项校验归属，任何一项非法都整轮拒绝。 */
    references?: AgentChatReference[];
    /** 只发当前会话；后端发现它已不是该画布的当前会话会整回合拒绝。 */
    sessionId?: string;
    attachments?: AssistantAttachment[];
    skills?: AssistantSkillSelection[];
    /** 当前选中的图片模型 ID，用于创作助手获取能力配置 */
    imageModelId?: string;
    /** 当前选中的视频模型 ID，用于创作助手获取能力配置 */
    videoModelId?: string;
};

/** 已收到回合终态的业务失败，不等同于断流后的「执行结果未知」。 */
export class AgentTurnFailedError extends Error {
    constructor(readonly reason?: string | null) {
        super(agentAssistantFailureText(reason ?? undefined, "这一回合没有完成，请再试一次"));
        this.name = "AgentTurnFailedError";
    }
}

/** The chat was not sent, or Go explicitly rejected it before beginning a turn. */
export class AgentChatNotAdmittedError extends Error {
    constructor(message: string, options?: { reason?: string; status?: number; cause?: unknown; conflictingTurn?: { turnId: string; state: "open" | "settled" } }) {
        super(message, options?.cause === undefined ? undefined : { cause: options.cause });
        this.name = "AgentChatNotAdmittedError";
        this.reason = options?.reason;
        this.status = options?.status;
        this.conflictingTurn = options?.conflictingTurn;
    }
    readonly reason?: string;
    readonly status?: number;
    readonly conflictingTurn?: { turnId: string; state: "open" | "settled" };
}

// NDJSON 对话是一次写入。断流后由调用方查历史，不重发本请求。
export async function streamAgentChat(
    canvasId: AssistantTarget,
    message: string,
    handlers: StreamHandlers,
    request: AgentChatRequest = {},
): Promise<void> {
    const { signal, selectedNodeIds = [], references = [], sessionId, attachments = [], skills = [] } = request;
    const preferences = request.agentConfig || useConfigStore.getState().config;
    const agentConfig: AssistantAgentConfig = { agentThinkingLevel: preferences.agentThinkingLevel, agentSkillLoading: preferences.agentSkillLoading };
    const scope = captureUserScope();
    let stream: ReturnType<typeof captureBackendFetch>;
    let token: string;
    try {
        stream = captureBackendFetch(signal);
        token = await ensureAgentUiSession();
        stream.signal?.throwIfAborted();
        assertUserScope(scope);
    } catch (error) {
        throw new AgentChatNotAdmittedError(getErrorMessage(error, "消息未发送，请重试"), { cause: error });
    }
    signal?.throwIfAborted();
    const body: Record<string, unknown> = { ...scopeBody(canvasId), message, selectedNodeIds, agentConfig, skillMode: request.skillMode || (skills.length ? "explicit" : "default"), permissionMode: normalizePermissionMode(request.permissionMode) };
    if (request.canvasView) body.canvasView = request.canvasView;
    if (request.clientRequestId) body.clientRequestId = request.clientRequestId;
    if (request.retryOfTurnId) body.retryOfTurnId = request.retryOfTurnId;
    if (request.generationPreparation) body.generationPreparation = request.generationPreparation;
    if (request.generationPreferences) body.generationPreferences = request.generationPreferences;
    if (request.generationTemplate) body.generationTemplate = request.generationTemplate;
    if (request.generationClarification) body.generationClarification = request.generationClarification;
    if (request.generationConfirmation) body.generationConfirmation = request.generationConfirmation;
    if (references.length) body.references = references;
    if (sessionId) body.sessionId = sessionId;
    if (request.questionAnswer) body.questionAnswer = request.questionAnswer;
    if (request.questionAnswers?.length) body.questionAnswers = request.questionAnswers;
    if (attachments.length) body.attachments = attachments.map(attachmentRequestValue);
    if (skills.length) body.skills = skills.map(({ skillId, versionId, contentHash }) => ({ skillId, versionId, contentHash }));
    // 注入当前选中的模型 ID，让后端能解析能力配置并传递给助手
    if (request.imageModelId) body.imageModelId = request.imageModelId;
    if (request.videoModelId) body.videoModelId = request.videoModelId;
    const onStreamFailure = (error: unknown): never => {
        if (stream.signal?.aborted && !signal?.aborted) throw new AgentObserverInterruptedError("desktop_runtime_changed");
        throw error;
    };
    const response = await stream.fetch("/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-vetra-Ui-Session": token },
        body: JSON.stringify(body),
    }).catch(onStreamFailure);
    if (response.headers.get("X-vetra-Turn-Admission") === "admitted") handlers.onAdmitted?.(response.headers.get("X-vetra-Turn-Id") || undefined);
    if (!response.ok || !response.body) {
        const text = await response.text().catch(() => "");
        stream.signal?.throwIfAborted();
        let reason = `http_${response.status}`;
        let conflictingTurn: AgentChatNotAdmittedError["conflictingTurn"];
        try {
            const failure = JSON.parse(text);
            reason = failure?.reason || reason;
            const receipt = failure?.details?.conflictingTurn;
            if (reason === "turn_id_conflict" && typeof receipt?.turnId === "string" && /^[a-f0-9]{64}$/.test(receipt.turnId) && ["open", "settled"].includes(receipt.state)) conflictingTurn = { turnId: receipt.turnId, state: receipt.state };
        } catch { /* 非 JSON */ }
        if (response.status === 403 && uiSession?.token === token) resetAgentUiSession();
        const message = agentAssistantFailureText(reason);
        if (response.headers.get("X-vetra-Turn-Admission") === "rejected") {
            throw new AgentChatNotAdmittedError(message, { reason, status: response.status, conflictingTurn });
        }
        throw new Error(message);
    }
    const result = await readAgentTurnStream(response.body, handlers, stream.signal).catch(onStreamFailure);
    if (!result.settled) throw new AgentObserverInterruptedError(result.observerReason);
    if (result.turnEnd && !result.turnEnd.cancelled && result.turnEnd.error) {
        // 上游错误可能包含请求细节，控制台同样不记录原文。
        console.error("创作助手回合失败", { canvasId });
        throw new AgentTurnFailedError(result.turnEnd.errorReason);
    }
}

/**
 * 逐行解析 NDJSON 回合流。
 *
 * 三处必须显式处理，否则会把截断当成成功：
 * 1. 流结束时先 flush 解码器，再处理没有换行符结尾的最后一行；
 * 2. 任何一行 JSON 损坏都按协议破损处理，不能 continue 吞掉；
 * 3. 必须见到 `turn_end` 才认为本次回合已结算。
 */
async function readAgentTurnStream(
    body: ReadableStream<Uint8Array>,
    handlers: StreamHandlers,
    signal?: AbortSignal,
): Promise<{ settled: boolean; turnEnd: AgentTurnEnd | null; malformedLine: string | null; observerReason?: string }> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let settled = false;
    let turnEnd: AgentTurnEnd | null = null;
    let malformedLine: string | null = null;
    let observerReason: string | undefined;

    const handleLine = (line: string) => {
        signal?.throwIfAborted();
        const trimmed = line.trim();
        if (!trimmed) return;
        let payload: Record<string, unknown>;
        try {
            payload = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
            malformedLine = trimmed.slice(0, 200);
            return;
        }
        if (payload.type === "session" && typeof payload.sessionId === "string" && payload.sessionId) {
            handlers.onSession?.(payload.sessionId, typeof payload.turnId === "string" ? payload.turnId : undefined);
            return;
        }
        if (payload.type === "text_delta" && typeof payload.delta === "string") {
            handlers.onDelta?.(payload.delta);
            return;
        }
        if (payload.type === "context_usage") {
            handlers.onContextUsage?.(payload.usage as AssistantContextUsage | null);
            return;
        }
        if (payload.type === "assistant_content" && Array.isArray(payload.parts)) {
            handlers.onContent?.(payload.parts as AssistantContentPart[]);
            return;
        }
        if (payload.type === "creation_plan" && Array.isArray(payload.steps)) {
            handlers.onPlan?.(payload.steps as CreationPlanStep[]);
            return;
        }
        if (payload.type === "questions_accepted") {
            handlers.onQuestionsAccepted?.();
            return;
        }
        if (payload.type === "lifecycle") {
            handlers.onLifecycle?.(payload as unknown as AgentLifecycleEvent);
            return;
        }
        if (payload.type === "agent_end") {
            return;
        }
        if (payload.type === "observer_error") {
            observerReason = typeof payload.reason === "string" ? payload.reason : "interrupted";
            return;
        }
        if (payload.type === "turn_end") {
            settled = true;
            turnEnd = payload as unknown as AgentTurnEnd;
            handlers.onTurnEnd?.(turnEnd);
        }
    };

    try {
        for (;;) {
            const { value, done } = await reader.read();
            signal?.throwIfAborted();
            if (done) {
                buffer += decoder.decode();
                if (buffer.trim()) handleLine(buffer);
                buffer = "";
                break;
            }
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) handleLine(line);
        }
    } finally {
        void reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
    if (malformedLine !== null) throw new Error(AGENT_STREAM_INCOMPLETE_MESSAGE);
    if (signal?.aborted && !settled) throw new DOMException("请求已取消", "AbortError");
    return { settled, turnEnd, malformedLine, observerReason };
}

export async function cancelAssistantQuestions(target: AssistantTarget, sessionId: string, turnId: string, groupId: string): Promise<string[]> {
    const fallback = "取消追问失败，请重试。";
    try {
        const response = await http.post<{ questionIds: string[] }>("/assistant/questions/cancel", { ...scopeBody(target), sessionId, turnId, groupId }, await uiSessionConfig());
        return response.questionIds;
    } catch (cause) {
        if (cause instanceof ApiError) throw new Error(agentAssistantFailureText(cause.reason, fallback), { cause });
        throw cause;
    }
}

/**
 * 请求停止当前画布正在进行的回合。
 *
 * 停止失败必须如实抛出：只 await fetch 会把 404/5xx 当成「已停止」，
 * 让界面显示与真实运行状态不一致。
 */
export async function cancelAgentChat(canvasId: AssistantTarget): Promise<void> {
    const stream = captureBackendFetch();
    const config = await uiSessionConfig();
    const response = await stream.fetch("/assistant/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...config.headers },
        body: JSON.stringify(scopeBody(canvasId)),
    });
    const text = await response.text().catch(() => "");
    stream.signal?.throwIfAborted();
    let payload: { code?: number; reason?: string } | null = null;
    try { payload = JSON.parse(text) as { code?: number; reason?: string }; } catch { payload = null; }
    if (response.status === 403 && uiSession?.token === config.headers["X-vetra-Ui-Session"]) resetAgentUiSession();
    const businessFailed = payload !== null && typeof payload.code === "number" && payload.code !== 0;
    if (!response.ok || businessFailed) {
        throw new Error(agentAssistantFailureText(payload?.reason, "停止失败，请再试一次"));
    }
}

/** 补充已有回合，新增素材仍由后端校验授权，不创建新生成请求。 */
export async function steerAgentChat(canvasId: AssistantTarget, sessionId: string, message: string, input: Pick<AgentChatRequest, "attachments" | "references" | "skills" | "skillMode" | "clientRequestId"> = {}): Promise<void> {
    const stream = captureBackendFetch();
    const config = await uiSessionConfig();
    const response = await stream.fetch("/assistant/steer", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...config.headers },
        body: JSON.stringify({ ...scopeBody(canvasId), sessionId, message, skillMode: input.skillMode || (input.skills?.length ? "explicit" : "default"), ...(input.clientRequestId ? { requestId: input.clientRequestId } : {}), ...(input.references?.length ? { references: input.references } : {}), ...(input.attachments?.length ? { attachments: input.attachments.map(attachmentRequestValue) } : {}), ...(input.skills?.length ? { skills: input.skills.map(({ skillId, versionId, contentHash }) => ({ skillId, versionId, contentHash })) } : {}) }),
    });
    let payload: { code?: number; reason?: string; data?: { accepted?: boolean } } | null = null;
    try { payload = await response.json(); } catch { payload = null; }
    stream.signal?.throwIfAborted();
    if (response.status === 403 && uiSession?.token === config.headers["X-vetra-Ui-Session"]) resetAgentUiSession();
    if (!response.ok || payload?.code !== 0 || payload?.data?.accepted !== true) {
        throw new Error(agentAssistantFailureText(payload?.reason, `未能确认${ASSISTANT}收到补充要求，原任务仍会保留。请查看最新回复后再决定是否发送。`));
    }
}
