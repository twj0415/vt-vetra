import { http } from "@/services/api/request";

export type RequestLog = {
    id: string;
    taskId?: string;
    capability: string;
    origin?: string;
    source?: string;
    turnId?: string;
    sessionId?: string;
    operation?: string;
    requestKind?: string;
    apiFormat?: string;
    method?: string;
    path?: string;
    model?: string;
    channelId?: string;
    status: string;
    statusCode?: number;
    durationMs: number;
    providerStatus?: string;
    providerRequestId?: string;
    requestId?: string;
    errorCode?: string;
    providerErrorCode?: string;
    providerErrorMessage?: string;
    errorReason?: string;
    errorAction?: string;
    error?: string;
    upstreamUrl?: string;
    requestContentType?: string;
    requestBody?: string;
    responseBody?: string;
    startedAt: string;
    createdAt: string;
};

export type RequestLogPage = { items: RequestLog[]; total: number; page: number; pageSize: number };

export type RequestLogFilters = { capability?: string; origin?: string };

export function listRequestLogs(page = 1, pageSize = 50, q = "", signal?: AbortSignal, filters: RequestLogFilters = {}) {
    return http.get<RequestLogPage>("/request-logs", { params: { page, pageSize, q: q || undefined, capability: filters.capability || undefined, origin: filters.origin || undefined }, signal });
}

export function getRequestLog(id: string, signal?: AbortSignal) {
    return http.get<RequestLog>(`/request-logs/${encodeURIComponent(id)}`, { signal });
}

export function deleteRequestLog(id: string) {
    return http.delete<{ deleted: boolean }>(`/request-logs/${encodeURIComponent(id)}`);
}

export function deleteRequestLogs(ids: string[]) {
    return http.post<{ deleted: number }>("/request-logs/batch-delete", { ids });
}

/** 最近生成请求的最终结果，绑定任务的按任务终态计；recentResults 从旧到新，最多 10 项，true 为成功。 */
export type ModelCallHealth = {
    channelId: string;
    model?: string;
    recentResults: boolean[];
    sampleCount24h: number;
    successCount24h: number;
    lastCalledAt?: string;
    lastFailureCode?: string;
};

export type ModelCallHealthReport = { models: ModelCallHealth[]; channels: ModelCallHealth[]; computedAt: string };

export function getModelCallHealth(signal?: AbortSignal) {
    return http.get<ModelCallHealthReport>("/model-call-health", { signal });
}
