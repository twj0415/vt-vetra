import { GenerationFailureError, generationErrorMessage } from "@/lib/generation-error";
import { GENERATION_RESULT_FETCH_STAGE, generationTaskPendingDelivery } from "@/lib/generation-delivery-progress";
import { assertUserScope, captureUserScope, isUserScopeAbandonedError, type CapturedUserScope } from "@/lib/user-scope-guard";
import { ApiError, http, type HttpRequestConfig } from "@/services/api/request";
import { captureBackendFetch } from "./backend-fetch";
import { desktopRuntimeSession } from "@/services/desktop/runtime-session";
import { isTauriWorkspaceDocument } from "@/services/desktop/tauri-runtime";
import { consumeTaskTextStream, createTaskTextStreamParser, type TaskTextStreamEvent } from "@/services/api/task-text-stream";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import { publishGenerationDeliveryProgress } from "@/stores/use-generation-delivery-progress";
import { APP_EVENTS } from "@/constants/events";
import { getErrorMessage } from "@/lib/errors";

export type { BackendEnvelope } from "@/services/api/request";

export type TaskStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "text_replay";
export type GenerationTaskLifecycleState =
    | "preparing"
    | "awaiting_confirmation"
    | "submitting"
    | "queued"
    | "upstream_processing"
    | "result_downloading"
    | "materializing"
    | "partial_completed"
    | "completed"
    | "cancelled"
    | "retryable_failure"
    | "permanent_failure"
    | "status_unavailable";
export type ProviderCancelStatus = "requested" | "confirmed" | "uncertain";
export type GenerationTaskResultState = "NOT_AVAILABLE" | "PENDING_MATERIALIZATION" | "MATERIALIZING" | "READY" | "FAILED_RETRYABLE" | "FAILED_PERMANENT";
export type GenerationTaskOutput = {
    removed?: boolean;
    outputIndex: number;
    mediaType: "image" | "video" | "audio";
    providerArtifactRef?: string;
    materializedAssetId?: string;
    resourceId?: string;
    materializationErrorCode?: string;
};

export type GenerationTaskDeliveryProgress = {
    outputIndex: number;
    downloadedBytes: number;
    /** -1 when the remote size is unknown. */
    totalBytes: number;
    bytesPerSecond: number;
    state: "downloading" | "retrying" | "waiting";
};

export type GenerationTask = {
    failureDiagnostics?: import("@/lib/generation-error").GenerationFailureDiagnostics;
    id: string;
    clientOperationId?: string;
    retryOf?: string;
    attemptGroupId?: string;
    projectId?: string;
    type: string;
    status: TaskStatus;
    /** Server-derived lifecycle projection. Durable status/stage remain available for diagnostics. */
    state?: GenerationTaskLifecycleState;
    execution?: {
        phase: "syncing" | "queued" | "running" | "sampling" | "decoding" | "combining";
        ahead?: number;
        step?: number;
        steps?: number;
        startedAt?: string;
    };
    progress?: number;
    stage?: string;
    prompt: string;
    operation?: string;
    provider?: string;
    model?: string;
    providerRequestId?: string;
    canQueryProviderResult?: boolean;
    providerCancelStatus?: ProviderCancelStatus;
    providerCancelError?: string;
    providerCancelAttempts?: number;
    providerCancelRequestedAt?: string;
    providerCancelledAt?: string;
    errorCode?: string;
    /** 写入终态时一次性归类的结构化失败；旧任务没有该字段，回退到 error 文本。 */
    failure?: import("@/lib/generation-error").TaskFailure;
    officialStatus?: "pending" | "processing" | "completed" | "failed" | "cancelled";
    receiptRecorded?: boolean;
    previewUrl?: string;
    previewKind?: "image" | "video";
    previewPosterUrl?: string;
    inputJson?: string;
    resultJson?: string;
    resultState?: GenerationTaskResultState;
    outputs?: GenerationTaskOutput[];
    /** Present only while the backend is fetching a result to local storage. */
    delivery?: { outputs: GenerationTaskDeliveryProgress[] };
    textDraft?: string;
    error?: string;
    attempts: number;
    startedAt?: string;
    /** 用户最近一次主动重试的时间；耗时从这里重新计算，createdAt 仍是首次提交时间。 */
    retriedAt?: string;
    completedAt?: string;
    createdAt: string;
    updatedAt: string;
    clientContext?: {
        source?: string;
        sceneId?: string;
        conversationId?: string;
        messageId?: string;
        nodeId?: string;
        batchIndex?: number;
        batchCount?: number;
        domainProjectId?: string;
        chapterId?: string;
		chapterOperation?: "characters" | "storyboard";
		shotId?: string;
		artifactType?: string;
	};
    created_at?: string;
    updated_at?: string;
};

export type ProviderTaskQueryResult = {
    task: GenerationTask;
    providerStatus: string;
    recovered: boolean;
};

export type TaskTextDelta = {
    id: string;
    taskId: string;
    sequence: number;
    content: string;
    byteCount: number;
    createdAt: string;
    expiresAt: string;
};

export type TaskTextReplay = {
    deltas: TaskTextDelta[];
    textDraft?: string;
    finalText?: string;
    complete: boolean;
    status: TaskStatus;
    stage?: string;
    progress: number;
    error?: string;
};

export type TaskLog = {
    summary?: string;
    id: string;
    taskId: string;
    level: "info" | "warn" | "error";
    stage: string;
    errorCode?: string;
    provenance: "task_state" | "provider_observation" | "background_reconcile" | "manual_refresh" | "backend";
    observedAt?: string;
    createdAt: string;
};

export type CreateTaskInput = {
    projectId?: string;
    type?: string;
    operation?: string;
    prompt: string;
    provider?: string;
    model?: string;
	logicalModelId?: string;
    input?: Record<string, unknown>;
};
export function createGenerationTask(input: CreateTaskInput, config?: HttpRequestConfig) {
    return http.post<GenerationTask>("/tasks", input, config).then((task) => {
        recordDiagnosticEvent({ level: "info", category: "task", message: "任务已创建", taskId: task.id, projectId: task.projectId });
        notifyCanvasTaskCreated(task);
        return task;
    });
}

export type GenerationTaskPageRequest = {
    limit: number;
    projectId?: string;
    activeOnly: boolean;
    cursor?: string;
};

/** A missing receipt never authorizes another paid generation. */
export async function findGenerationTaskByOperation(operationId: string, projectId: string, signal?: AbortSignal): Promise<GenerationTask | undefined> {
    try {
        return await http.get<GenerationTask>(`/tasks/by-operation/${encodeURIComponent(operationId)}`, { params: { projectId }, signal });
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return undefined;
        throw error;
    }
}

type GenerationTaskPage<T> = { tasks: T[]; nextCursor?: string };
type GenerationTaskListOptions = { projectId?: string; activeOnly?: boolean };
type GenerationTaskListDependencies = {
    listBackend?(limit: number, options?: GenerationTaskListOptions, signal?: AbortSignal): Promise<GenerationTask[]>;
    listBackendPage?(request: GenerationTaskPageRequest, signal?: AbortSignal): Promise<GenerationTaskPage<GenerationTask>>;
};

const defaultGenerationTaskListDependencies: GenerationTaskListDependencies = {
    listBackendPage: async (page, signal) => ({
        tasks: await http.get<GenerationTask[]>("/tasks", {
                params: { pageSize: Math.min(page.limit, 100), projectId: page.projectId, activeOnly: page.activeOnly || undefined },
                signal,
            }),
    }),
};

export async function listGenerationTasks(limit = 30, options?: { projectId?: string; activeOnly?: boolean }, dependencies: GenerationTaskListDependencies = defaultGenerationTaskListDependencies, signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const boundedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(10_000, Math.trunc(limit))) : 30;
    const baseRequest = {
        limit: Math.min(100, boundedLimit),
        ...(options?.projectId ? { projectId: options.projectId } : {}),
        activeOnly: options?.activeOnly === true,
    } satisfies GenerationTaskPageRequest;
    const backendPageReader =
        dependencies.listBackendPage ??
        (async (page: GenerationTaskPageRequest, pageSignal?: AbortSignal) => ({
            tasks:
                (await dependencies.listBackend?.(
                    page.limit,
                    {
                        ...(page.projectId ? { projectId: page.projectId } : {}),
                        activeOnly: page.activeOnly,
                    },
                    pageSignal,
                )) ?? [],
        }));
    const backendTasks = await collectGenerationTaskPages(backendPageReader, baseRequest, boundedLimit, signal);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return backendTasks
        .filter((task) => !options?.projectId || task.projectId === options.projectId)
        .filter((task) => !options?.activeOnly || task.status === "queued" || task.status === "running")
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))
        .slice(0, boundedLimit);
}

async function collectGenerationTaskPages<T>(readPage: (request: GenerationTaskPageRequest, signal?: AbortSignal) => Promise<GenerationTaskPage<T>>, baseRequest: GenerationTaskPageRequest, limit: number, signal?: AbortSignal) {
    const items: T[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const response = await readPage({ ...baseRequest, ...(cursor ? { cursor } : {}) }, signal);
        const page = Array.isArray(response) ? { tasks: response as T[] } : response;
        items.push(...page.tasks);
        if (!page.nextCursor || seenCursors.has(page.nextCursor)) break;
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
    } while (items.length < limit);
    return items.slice(0, limit);
}

export function queryGenerationTask(id: string, options?: { signal?: AbortSignal; expectedScope?: CapturedUserScope }) {
    return http.get<GenerationTask>(`/tasks/${encodeURIComponent(id)}`, { signal: options?.signal, expectedScope: options?.expectedScope });
}

type GenerationTaskSubscriptionDependencies = {
    queryTask(id: string, options?: { signal?: AbortSignal; expectedScope?: CapturedUserScope }): Promise<GenerationTask>;
    waitTask(id: string, options?: { initialTask?: GenerationTask; onTaskUpdate?: (task: GenerationTask) => void; signal?: AbortSignal; expectedScope?: CapturedUserScope }): Promise<GenerationTask>;
    notifyTaskChanged?: (task: GenerationTask) => void;
    intervalMs?: number;
    reconnectIntervalMs?: number;
};

export type GenerationTaskObservation = { taskId: string; state: "syncing" | "live" | "disconnected"; observedAt?: number };

export function generationTaskNeedsObservation(task: GenerationTask) {
    return task.status === "queued" || task.status === "running"
        || generationTaskPendingDelivery(task)
        || task.resultState === "FAILED_RETRYABLE" && task.stage !== "delivery_paused" && task.stage !== "delivery_timed_out"
        || task.providerCancelStatus === "requested" || task.providerCancelStatus === "uncertain";
}

export function createGenerationTaskSubscriptionService(dependencies: GenerationTaskSubscriptionDependencies) {
    type Entry = {
        listeners: Set<(task: GenerationTask) => void>;
        observers: Set<(state: GenerationTaskObservation) => void>;
        controller: AbortController;
        scope: CapturedUserScope;
        state?: GenerationTaskObservation;
        failures?: number;
        latest?: GenerationTask;
        observation?: Promise<void>;
    };
    const entries = new Map<string, Entry>();
    const report = (entry: Entry, state: GenerationTaskObservation) => {
        entry.state = state;
        for (const listener of entry.observers) listener(state);
    };
    const publish = (entry: Entry, task: GenerationTask) => {
        assertUserScope(entry.scope);
        if (entry.controller.signal.aborted) return;
        if (entry.latest && Date.parse(task.updatedAt) < Date.parse(entry.latest.updatedAt)) return;
        entry.failures = 0;
        report(entry, { taskId: task.id, state: "live", observedAt: Date.now() });
        if (JSON.stringify(entry.latest) === JSON.stringify(task)) return;
        entry.latest = task;
        for (const listener of entry.listeners) listener(task);
        // Auxiliary broadcast failures must never prevent direct subscribers
        // from receiving a durable task update.
        try {
            if (dependencies.notifyTaskChanged) dependencies.notifyTaskChanged(task);
            else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
                window.dispatchEvent(new CustomEvent(APP_EVENTS.taskUpdated, { detail: { task } }));
            }
        } catch (error) {
            console.warn("生成任务的辅助通知失败，本地订阅者已正常更新", { taskId: task.id, error });
        }
    };
    const observe = (id: string, entry: Entry) => {
        if (entry.observation) return entry.observation;
        const options = { signal: entry.controller.signal, expectedScope: entry.scope };
        report(entry, { taskId: id, state: "syncing", observedAt: entry.state?.observedAt });
        const observation = (async () => {
            while (!options.signal.aborted) {
            try {
            assertUserScope(entry.scope);
            const initial = await dependencies.queryTask(id, options);
            publish(entry, initial);
            if (initial.status === "queued" || initial.status === "running") {
                try {
                    const terminal = await dependencies.waitTask(id, { ...options, initialTask: initial, onTaskUpdate: (task) => publish(entry, task) });
                    publish(entry, terminal);
                } catch (error) {
                    // The existing waiter rejects failed/cancelled tasks after publishing their receipt.
                    if (!entry.latest || entry.latest.status === "queued" || entry.latest.status === "running") throw error;
                }
            }
            while (entry.latest && generationTaskNeedsObservation(entry.latest)) {
                await delay(dependencies.intervalMs ?? (entry.latest.providerCancelStatus === "uncertain" ? 15000 : entry.latest.resultState === "FAILED_RETRYABLE" ? 5000 : 2000), options.signal);
                publish(entry, await dependencies.queryTask(id, options));
            }
            return;
            } catch (error) {
                if (options.signal.aborted || isUserScopeAbandonedError(error)) return;
                report(entry, { taskId: id, state: "disconnected", observedAt: entry.state?.observedAt });
                if (error instanceof ApiError && [400, 401, 403, 404, 410, 422].includes(error.status ?? 0)) return;
                entry.failures = (entry.failures ?? 0) + 1;
                // Reconnect observation only; never submit another generation.
                await delay(dependencies.reconnectIntervalMs ?? Math.min(1000 * 2 ** Math.min(entry.failures - 1, 4), 15000), options.signal);
            }
            }
        })().catch((error) => {
            if (!options.signal.aborted && !isUserScopeAbandonedError(error)) report(entry, { taskId: id, state: "disconnected", observedAt: entry.state?.observedAt });
        }).finally(() => { if (entry.observation === observation) entry.observation = undefined; });
        entry.observation = observation;
        return observation;
    };
    return {
        subscribe(ids: readonly string[], listener: (task: GenerationTask) => void, observer?: (state: GenerationTaskObservation) => void) {
            const uniqueIds = [...new Set(ids)];
            const scope = captureUserScope();
            const subscribed = new Map<string, Entry>();
            for (const id of uniqueIds) {
                const key = JSON.stringify([scope, id]);
                const entry = entries.get(key) ?? { listeners: new Set<(task: GenerationTask) => void>(), observers: new Set<(state: GenerationTaskObservation) => void>(), controller: new AbortController(), scope };
                entries.set(key, entry);
                subscribed.set(key, entry);
                entry.listeners.add(listener);
                if (observer) { entry.observers.add(observer); if (entry.state) observer(entry.state); }
                if (entry.latest) listener(entry.latest);
                void observe(id, entry);
            }
            return () => {
                for (const [key, entry] of subscribed) {
                    entry.listeners.delete(listener);
                    if (observer) entry.observers.delete(observer);
                    // React remounts in the same turn reuse the existing observation.
                    queueMicrotask(() => {
                        if (!entry.listeners.size && entries.get(key) === entry) { entry.controller.abort(); entries.delete(key); }
                    });
                }
            };
        },
    };
}

const generationTaskSubscriptionService = createGenerationTaskSubscriptionService({
    queryTask: (id, options) => queryGenerationTask(id, options),
    waitTask: (id, options) => waitForGenerationTask(id, options),
});

export function subscribeGenerationTasks(ids: readonly string[], listener: (task: GenerationTask) => void, observer?: (state: GenerationTaskObservation) => void) {
    return generationTaskSubscriptionService.subscribe(ids, listener, observer);
}

export function appendTaskTextDelta(id: string, content: string) {
    return http.post<TaskTextDelta>(`/tasks/${encodeURIComponent(id)}/text-deltas`, { content });
}

export function completeTextReplayTask(id: string, text: string) {
    return http.post<GenerationTask>(`/tasks/${encodeURIComponent(id)}/text-replay-complete`, { text });
}

export function queryTaskTextReplay(id: string, after = 0) {
    return http.get<TaskTextReplay>(`/tasks/${encodeURIComponent(id)}/text-deltas`, { params: { after } });
}

export function retryGenerationTask(id: string, options?: { signal?: AbortSignal; expectedScope?: CapturedUserScope }) {
    return http.post<GenerationTask>(`/tasks/${encodeURIComponent(id)}/retry`, undefined, options);
}

export function recoverGenerationTaskDelivery(id: string, options?: { signal?: AbortSignal; expectedScope?: CapturedUserScope }) {
    return http.post<GenerationTask>(`/tasks/${encodeURIComponent(id)}/recover-delivery`, undefined, { ...options, expectedScope: options?.expectedScope ?? captureUserScope() });
}

export function cancelGenerationTask(id: string, expectedScope = captureUserScope()) {
    return http.post<GenerationTask>(`/tasks/${encodeURIComponent(id)}/cancel`, undefined, { expectedScope }).then((task) => {
        window.dispatchEvent(new CustomEvent(APP_EVENTS.taskCancelled, { detail: { task } }));
        return task;
    });
}

export function queryFailedGenerationProviderTask(id: string, expectedScope = captureUserScope(), signal?: AbortSignal) {
    return http.post<ProviderTaskQueryResult>(`/tasks/${encodeURIComponent(id)}/query-provider`, undefined, { expectedScope, signal, timeout: 10 * 60_000 });
}

export function refreshGenerationTaskStatus(id: string, options?: { signal?: AbortSignal }) {
    return http.get<GenerationTask>(`/tasks/${encodeURIComponent(id)}`, { signal: options?.signal });
}

export function deleteGenerationTask(id: string) {
    return http.delete<void>(`/tasks/${encodeURIComponent(id)}`);
}

export async function listTaskLogs(id: string, options?: { signal?: AbortSignal }) {
    const raw = await http.get<Array<{ summary?: unknown; level?: unknown; message?: unknown; payload?: unknown; createdAt?: unknown }>>(`/tasks/${encodeURIComponent(id)}/logs`, { signal: options?.signal });
    return raw.map((log, index) => projectBackendSafeTaskLog(id, log, index));
}

export function formatTaskLog(log: TaskLog) {
    if (log.summary) return log.summary;
    return [`stage=${log.stage}`, ...(log.errorCode ? [`error=${log.errorCode}`] : []), `provenance=${log.provenance}`, ...(log.observedAt ? [`observedAt=${log.observedAt}`] : [])].join(" ");
}

export function projectBackendSafeTaskLog(taskId: string, raw: { summary?: unknown; level?: unknown; message?: unknown; payload?: unknown; createdAt?: unknown }, index: number): TaskLog {
    const text = [raw.message, raw.payload].filter((value): value is string => typeof value === "string").join(" ");
    const stage = safeTaskLogStage(text) || "backend_event";
    const errorCode = safeTaskLogErrorCode(text);
    const createdAt = typeof raw.createdAt === "string" && Number.isFinite(Date.parse(raw.createdAt)) ? raw.createdAt : "1970-01-01T00:00:00.000Z";
    return {
        id: `safe:${taskId}:${index}`,
        ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}),
        taskId,
        level: raw.level === "error" ? "error" : raw.level === "warn" ? "warn" : "info",
        stage,
        ...(errorCode ? { errorCode } : {}),
        provenance: "backend",
        createdAt,
    };
}

function safeTaskLogStage(value: unknown) {
    if (typeof value !== "string") return undefined;
    const match = value.match(/(?:^|[^a-z0-9_])(queued|submitting|submitted|generating|submission_unknown|processing|completed|succeeded|failed|cancelled)(?:$|[^a-z0-9_])/i);
    return match?.[1]?.toLowerCase();
}

const SAFE_TASK_LOG_ERROR_CODES = new Set(["provider_query_failed", "provider_submission_unknown", "provider_reference_invalid"]);

function safeTaskLogErrorCode(value: unknown) {
    if (typeof value !== "string") return undefined;
    for (const match of value.matchAll(/(?:model|provider)_[a-z0-9_]{2,80}/gi)) {
        const errorCode = match[0].toLowerCase();
        if (SAFE_TASK_LOG_ERROR_CODES.has(errorCode)) return errorCode;
    }
    return undefined;
}

export type WaitForGenerationTaskOptions = {
    signal?: AbortSignal;
    intervalMs?: number;
    timeoutMs?: number;
    initialTask?: GenerationTask;
    onTaskUpdate?: (task: GenerationTask) => void;
    onTextDelta?: (text: string) => void;
    useTextEvents?: boolean;
    expectedScope?: CapturedUserScope;
};

export function shouldUseTaskTextEvents(options?: Pick<WaitForGenerationTaskOptions, "onTextDelta" | "useTextEvents">) {
    return Boolean(options?.onTextDelta || options?.useTextEvents);
}

export async function waitForGenerationTask(id: string, options?: WaitForGenerationTaskOptions) {
    if (shouldUseTaskTextEvents(options)) return waitForGenerationTaskTextEvents(id, options || {});
    const startedAt = Date.now();
    const intervalMs = options?.intervalMs || 2000;
    let lastTask = options?.initialTask;
    let lastQueryError: unknown;
    let consecutiveFailures = 0;
    // Only the progress this waiter published is cleared on exit, so a second
    // waiter for the same task keeps its own view.
    let publishedDelivery = false;
    try {
        while (Date.now() - startedAt < (options?.timeoutMs || taskWaitTimeoutMs(lastTask))) {
            if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            let task: GenerationTask;
            try {
                task = await queryGenerationTask(id, { signal: options?.signal, expectedScope: options?.expectedScope });
                if (options?.expectedScope) assertUserScope(options.expectedScope);
                lastTask = task;
                lastQueryError = undefined;
                consecutiveFailures = 0;
                options?.onTaskUpdate?.(task);
            } catch (error) {
                if (isUserScopeAbandonedError(error)) throw error;
                lastQueryError = error;
                consecutiveFailures += 1;
                // 连续失败说明查询通道已不可用，继续轮询只会空转到整体超时；
                // 保留少量容忍度（约 10 秒）以跳过瞬时抖动后直接报错，便于用户尽早处理。
                if (consecutiveFailures >= 5) {
                    throw error instanceof Error ? error : new Error(String(error));
                }
                await delay(intervalMs, options?.signal);
                continue;
            }
            if (task.status === "queued" || task.status === "running") {
                const progress = task.delivery?.outputs[0];
                if (progress) {
                    publishGenerationDeliveryProgress(id, progress);
                    publishedDelivery = true;
                } else if (publishedDelivery) {
                    publishGenerationDeliveryProgress(id, undefined);
                    publishedDelivery = false;
                }
            }
            if (task.status === "succeeded") {
                return task;
            }
            if (task.status === "failed" || task.status === "cancelled") {
                // 后端已保存结构化失败时直接携带它，接住的一方不再解析文本。
                if (task.status === "failed" && task.failure) throw new GenerationFailureError(task.failure, task.error);
                throw new Error(task.error ? generationErrorMessage(task.error) : `任务${task.status === "cancelled" ? "已取消" : "失败"}`);
            }
            const retrieving = Boolean(task.delivery) || task.stage === GENERATION_RESULT_FETCH_STAGE;
            await delay(retrieving ? Math.min(intervalMs, 500) : intervalMs, options?.signal);
        }
    } catch (error) {
        if (options?.signal?.aborted) {
            // Abort 只停止当前页面的状态监听，不能把已发起的上游任务改成取消状态。
            throw new DOMException("Aborted", "AbortError");
        }
        throw error;
    } finally {
        if (publishedDelivery) publishGenerationDeliveryProgress(id, undefined);
    }
    throw new Error(`任务状态同步失败：${getErrorMessage(lastQueryError, "任务执行超时，请稍后重试")}`);
}

async function waitForGenerationTaskTextEvents(id: string, options: WaitForGenerationTaskOptions) {
    const desktop = isTauriWorkspaceDocument();
    const intervalMs = options.intervalMs || 1000;
    const timeout = AbortSignal.timeout(options.timeoutMs || taskWaitTimeoutMs(options.initialTask));
    const lifetime = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let lastTask = options.initialTask;
    let lastEventId = 0;
    let fullText = lastTask?.textDraft || "";
    let replayedText = "";
    let lastStreamError: unknown;
    const ensureCurrentScope = () => {
        lifetime.throwIfAborted();
        if (options.expectedScope) assertUserScope(options.expectedScope);
    };
    while (!lifetime.aborted) {
        if (desktop) await desktopRuntimeSession.waitUntilReady(lifetime);
        ensureCurrentScope();
        const stream = captureBackendFetch(lifetime);
        const signal = stream.signal;
        let terminalReceived = false;
        try {
            if (!lastTask) {
                lastTask = await queryGenerationTask(id, { signal, expectedScope: options.expectedScope });
                signal?.throwIfAborted();
                ensureCurrentScope();
                fullText = lastTask.textDraft || "";
                options.onTaskUpdate?.(lastTask);
            }
            const cursor = lastEventId > 0 ? `?after=${encodeURIComponent(String(lastEventId))}` : "";
            const path = `/tasks/${encodeURIComponent(id)}/text-events`;
            const response = await stream.fetch(`${path}${cursor}`, {
                headers: { Accept: "text/event-stream" },
                credentials: "include",
            });
            if (!response.ok) throw new TaskTextStreamFatalError(await taskTextStreamHTTPError(response));
            if (!(response.headers.get("content-type") || "").toLowerCase().includes("text/event-stream")) {
                throw new TaskTextStreamFatalError("任务文本流接口未返回事件流，请检查后端地址和反向代理配置");
            }
            if (!response.body) throw new Error("任务文本流不可用");
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const parser = createTaskTextStreamParser();
            const onEvent = (event: TaskTextStreamEvent) => {
                signal?.throwIfAborted();
                ensureCurrentScope();
                const payload = asTaskTextStreamRecord(event.data);
                if (event.event === "delta") {
                    const sequence = numberValue(payload.sequence) || event.id || 0;
                    if (!Number.isSafeInteger(sequence) || sequence <= lastEventId) return;
                    const content = typeof payload.content === "string" ? payload.content : "";
                    lastEventId = sequence;
                    if (!content) return;
                    replayedText += content;
                    // A saved draft can already include the prefix replayed from cursor zero.
                    if (fullText.startsWith(replayedText)) return;
                    fullText = replayedText;
                    options.onTextDelta?.(fullText);
                    if (lastTask) {
                        lastTask = { ...lastTask, textDraft: fullText };
                        options.onTaskUpdate?.(lastTask);
                    }
                    return;
                }
                if (event.event === "progress") {
                    if (!lastTask) return;
                    lastTask = {
                        ...lastTask,
                        ...(isTaskStatus(payload.status) ? { status: payload.status } : {}),
                        ...(typeof payload.stage === "string" ? { stage: payload.stage } : {}),
                        ...(numberValue(payload.progress) !== undefined ? { progress: numberValue(payload.progress) } : {}),
                    };
                    options.onTaskUpdate?.(lastTask);
                    return;
                }
                if (event.event === "terminal") {
                    terminalReceived = true;
                    const persisted = payload.finalText ?? payload.textDraft;
                    if (typeof persisted === "string" && persisted !== fullText) {
                        fullText = persisted;
                        options.onTextDelta?.(fullText);
                    }
                    return;
                }
                if (event.event === "error") throw new Error(typeof payload.message === "string" ? payload.message : "任务文本流不可用");
            };
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    signal?.throwIfAborted();
                    ensureCurrentScope();
                    if (done) break;
                    consumeTaskTextStream(parser, decoder.decode(value, { stream: true }), onEvent);
                }
                consumeTaskTextStream(parser, decoder.decode(), onEvent, true);
            } finally {
                await reader.cancel().catch(() => undefined);
                reader.releaseLock();
            }
            if (terminalReceived) {
                const completed = await queryGenerationTask(id, { signal, expectedScope: options.expectedScope });
                signal?.throwIfAborted();
                ensureCurrentScope();
                options.onTaskUpdate?.(completed);
                if (completed.status === "succeeded") return completed;
                if (completed.status === "failed" || completed.status === "cancelled") {
                    throw new TaskTextStreamFatalError(completed.error ? generationErrorMessage(completed.error) : `任务${completed.status === "cancelled" ? "已取消" : "失败"}`);
                }
            }
            lastStreamError = new Error("任务文本流连接提前结束");
        } catch (error) {
            if (lifetime.aborted) break;
            if (isUserScopeAbandonedError(error)) throw error;
            if (desktop && signal?.aborted) continue;
            if (error instanceof TaskTextStreamFatalError) throw error;
            lastStreamError = error;
        }
        await delay(intervalMs, lifetime).catch((error) => { if (!lifetime.aborted) throw error; });
    }
    options.signal?.throwIfAborted();
    throw new Error(`任务文本流同步失败：${getErrorMessage(lastStreamError, "任务执行超时，请稍后重试")}`);
}

function asTaskTextStreamRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function numberValue(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isTaskStatus(value: unknown): value is TaskStatus {
    return value === "queued" || value === "running" || value === "succeeded" || value === "failed" || value === "cancelled" || value === "text_replay";
}

class TaskTextStreamFatalError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TaskTextStreamFatalError";
    }
}

async function taskTextStreamHTTPError(response: Response) {
    try {
        const payload = await response.json() as { msg?: unknown };
        if (typeof payload.msg === "string" && payload.msg.trim()) return payload.msg;
    } catch {
        // SSE 错误响应可能是空正文或网关 HTML，只返回状态码，避免泄露正文。
    }
    return `任务文本流请求失败（HTTP ${response.status}）`;
}

function taskWaitTimeoutMs(task?: GenerationTask) {
    const type = task?.type || "";
    if (type.includes("storyboard")) return 13 * 60 * 1000;
    if (type.includes("video")) return 32 * 60 * 1000;
    if (type.includes("image")) return 10 * 60 * 1000;
    if (type.includes("text") || type.includes("audio")) return 12 * 60 * 1000;
    return 10 * 60 * 1000;
}

function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
        const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
        const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
        signal?.addEventListener("abort", abort, { once: true });
    });
}

function notifyCanvasTaskCreated(task: GenerationTask) {
    if (typeof window === "undefined" || !task.projectId) return;
    window.dispatchEvent(new CustomEvent(APP_EVENTS.taskCreated, { detail: { task } }));
}
