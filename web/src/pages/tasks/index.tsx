import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { CollectionCount, CollectionFilterButton, CollectionFilterField, CollectionIconButton, CollectionPage, CollectionSearch, FilterChips } from "@/components/layout/collection-page";
import { Alert, App, Button, Form, Input, Select, Typography } from "antd";
import { Bug, Layers, Plus, RefreshCw, ScrollText } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { MediaPreview } from "@/components/media-preview";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { AppDialog, AppModal } from "@/components/ui/product/app-modal";
import { PaginationBar } from "@/components/layout/workspace-page";
import { WorkspaceErrorState, WorkspaceLoadingState, WorkspaceState } from "@/components/layout/workspace-state";
import { GenerationTaskFailureNotice } from "@/components/generation/generation-failure-notice";
import { seedanceTaskRetryWarning } from "@/lib/seedance-channel-warning";
import { portraitTaskRetryError } from "@/lib/seedance-portrait";
import { generationTaskRetryBlockReason } from "@/lib/generation-task-error";
import { canRetrieveProviderResult, formatTaskKind, generationTaskNeedsDeliveryRecovery, generationTaskStageLabel, generationTaskStatusLabel, operationOptions } from "@/lib/generation-task-display";
import { buildVideoOperationPrompt } from "@/lib/prompts";
import { backendProviderConfig, logicalModelIDForConfig } from "@/services/api/generation-task";

import { createGenerationTask, formatTaskLog, listGenerationTasks, listTaskLogs, queryFailedGenerationProviderTask, queryGenerationTask, recoverGenerationTaskDelivery, retryGenerationTask, type CreateTaskInput, type GenerationTask, type TaskLog } from "@/services/api/task-center";
import { ownedResourceIdFromMediaRef, resourceFileUrl, resourceIdFromStorageKey } from "@/services/api/resources";
import { syncGenerationTaskToCanvasStore } from "@/lib/canvas/canvas-generation-task-sync";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { resolveModelRequestConfig, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { listProjects, type ProjectSummary } from "@/services/api/projects";
import { TaskGroupHeader, type TaskGroup } from "./task-group-header";
import { TaskListRow } from "./task-list-row";
import { isTaskActive, isTaskAttention, isTaskComplete, isTaskFailed, providerCancelStatusLabel, taskRetryBlocked } from "@/lib/generation-task-state";
import { formatModelName, getTaskCanvasContext, taskMediaKind } from "./task-shared";
import { localTaskHistoryFromProjects } from "@/lib/local-task-history";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { createTaskDiscoveryRequestGate, discoverBackendTasks, mergeTaskHistory } from "./task-discovery";
import { getErrorMessage } from "@/lib/errors";
import { DEFAULT_NAMES } from "@/constants/default-names";
import { ROUTES, settingsPath } from "@/constants/routes";

type TaskKindFilter = "all" | "text" | "image" | "video" | "audio";
type TaskStatusFilter = "all" | "failed" | "active" | "succeeded";

function taskGroupPreferenceKey(): string {
    return `task-center-group.${useUserStore.getState().user?.id ?? "anon"}`;
}

function readTaskPreference(key: string, fallback: string): string {
    try {
        return window.localStorage.getItem(key) ?? fallback;
    } catch (error) {
        console.warn("读取任务中心偏好失败", error);
        return fallback;
    }
}

function writeTaskPreference(key: string, value: string): void {
    try {
        window.localStorage.setItem(key, value);
    } catch (error) {
        console.warn("保存任务中心偏好失败", error);
    }
}

function taskStatusFilter(value: string | null): TaskStatusFilter {
    return value === "failed" || value === "active" || value === "succeeded" ? value : "all";
}

export default function TasksPage() {
    const { message, modal } = App.useApp();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const projects = useCanvasStore((state) => state.projects);
    const shortDramaEnabled = useUserStore((state) => state.features.shortDramaEnabled);
    const capabilities = workspaceCapabilities();
    const localMode = capabilities.local;
    const [form] = Form.useForm<CreateTaskInput & { operation: string }>();
    const groupPreferenceKey = taskGroupPreferenceKey();
    const [domainProjects, setDomainProjects] = useState<ProjectSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [actingId, setActingId] = useState("");
    const [createOpen, setCreateOpen] = useState(false);
    const [creating, setCreating] = useState(false);
    const statusFilter = taskStatusFilter(searchParams.get("status"));
    const setStatusFilter = (value: TaskStatusFilter) => {
        const next = new URLSearchParams(searchParams);
        next.set("status", value);
        setSearchParams(next, { replace: true });
    };
    const [keyword, setKeyword] = useState("");
    // 画布任务面板的「全部任务」带着 ?projectId= 进来，按该画布预先筛选。
    const [projectFilter, setProjectFilter] = useState(() => searchParams.get("projectId")?.trim() || "all");
    const [kindFilter, setKindFilter] = useState<TaskKindFilter>("all");
    const [modelFilter, setModelFilter] = useState("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [groupEnabled, setGroupEnabled] = useState<boolean>(() => readTaskPreference(groupPreferenceKey, "0") === "1");
    const [retryingGroup, setRetryingGroup] = useState("");
    const [detailTask, setDetailTask] = useState<GenerationTask | null>(null);
    const detailRequestRef = useRef(0);
    useEffect(() => () => { detailRequestRef.current += 1; }, []);
    const [detailLoading, setDetailLoading] = useState(false);
    const [taskLogs, setTaskLogs] = useState<TaskLog[]>([]);
    const [logsLoading, setLogsLoading] = useState(false);
    const [detailIncomplete, setDetailIncomplete] = useState(false);
    const [mediaPreview, setMediaPreview] = useState<{ url: string; kind: "image" | "video"; title: string } | null>(null);
    const [tasks, setTasks] = useState<GenerationTask[]>([]);
    const [tasksIncomplete, setTasksIncomplete] = useState(false);
    const refreshTasksRef = useRef<(showLoading?: boolean) => void>(() => {});
    const backendTasksRef = useRef<GenerationTask[]>([]);
    const syncedCanvasTaskIdsRef = useRef(new Set<string>());
    const tasksRef = useRef<GenerationTask[]>([]);
    const taskLoadGateRef = useRef(createTaskDiscoveryRequestGate());
    const canvasById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
    const domainProjectNameById = useMemo(() => new Map(domainProjects.map((item) => [item.project.id, item.project.name])), [domainProjects]);
    const projectOptions = useMemo(() => projects.map((project) => {
        const projectName = project.projectId ? domainProjectNameById.get(project.projectId) : "";
        return { label: projectName ? `${project.title || DEFAULT_NAMES.canvas} · ${projectName}` : project.title || DEFAULT_NAMES.canvas, value: project.id };
    }), [domainProjectNameById, projects]);
    const modelOptions = useMemo(() => Array.from(new Set(tasks.map((task) => formatModelName(effectiveConfig, task)).filter(Boolean))).sort((left, right) => left.localeCompare(right, "zh-CN")), [effectiveConfig, tasks]);
    const filteredTasks = useMemo(() => tasks.filter((task) => {
        if (statusFilter === "all") return true;
        if (statusFilter === "active") return isTaskActive(task);
        if (statusFilter === "failed") return isTaskAttention(task);
        if (statusFilter === "succeeded") return isTaskComplete(task);
        return false;
    }).filter((task) => {
        if (projectFilter !== "all" && task.projectId !== projectFilter) return false;
        if (kindFilter !== "all" && taskMediaKind(task) !== kindFilter) return false;
        if (modelFilter !== "all" && formatModelName(effectiveConfig, task) !== modelFilter) return false;
        const query = keyword.trim().toLowerCase();
        const context = getTaskCanvasContext(task, canvasById, domainProjectNameById);
        return !query || `${task.prompt} ${task.model || ""} ${formatTaskKind(task)} ${context.canvasName} ${context.projectName}`.toLowerCase().includes(query);
    }), [canvasById, domainProjectNameById, effectiveConfig, keyword, kindFilter, modelFilter, projectFilter, statusFilter, tasks]);
    const visibleTasks = useMemo(() => filteredTasks.slice((page - 1) * pageSize, page * pageSize), [filteredTasks, page, pageSize]);
    const extraFilterCount = [projectFilter, kindFilter, modelFilter].filter((value) => value !== "all").length;
    const filtersActive = Boolean(keyword.trim() || extraFilterCount || statusFilter !== "all");
    const taskStats = useMemo(() => {
        let active = 0;
        let succeeded = 0;
        let failed = 0;
        for (const task of tasks) {
            if (isTaskAttention(task)) failed += 1;
            else if (isTaskActive(task)) active += 1;
            else if (isTaskComplete(task)) succeeded += 1;
        }
        return { total: tasks.length, active, succeeded, failed };
    }, [tasks]);
    // 分组只改变当前页任务的呈现方式：分组标题里的数量和批量重试都对应屏幕上可见的行，分页仍以过滤后的完整集合为准。
    const groupingActive = groupEnabled;
    const visibleTaskGroups = useMemo(
        () => (groupingActive ? groupTasksByCanvas(visibleTasks, canvasById, domainProjectNameById) : []),
        [canvasById, domainProjectNameById, groupingActive, visibleTasks],
    );

    const changeGroupEnabled = (enabled: boolean) => {
        setGroupEnabled(enabled);
        writeTaskPreference(groupPreferenceKey, enabled ? "1" : "0");
    };

    const retryGroupTasks = async (key: string, items: GenerationTask[]) => {
        const retryable = items.filter((task) => isTaskFailed(task) && !taskRetryBlocked(task));
        if (!retryable.length) return;
        setRetryingGroup(key);
        try {
            for (const task of retryable) {
                await runAction(task.id);
            }
        } finally {
            setRetryingGroup("");
        }
    };

    const renderTaskRow = (task: GenerationTask) => (
        <TaskListRow
            key={task.id}
            task={task}
            canvasById={canvasById}
            projectNameById={domainProjectNameById}
            effectiveConfig={effectiveConfig}
            actingId={actingId}
            onOpen={() => void openTaskDetail(task)}
            onRetry={() => void runAction(task.id)}
            onRecoverDelivery={() => void recoverDelivery(task)}
            onPreview={() => task.previewUrl && setMediaPreview({ url: task.previewUrl, kind: task.previewKind === "video" ? "video" : "image", title: task.prompt || formatTaskKind(task) })}
        />
    );

    useEffect(() => {
        if (localMode) {
            setDomainProjects([]);
            return;
        }
        if (!shortDramaEnabled) {
            setDomainProjects([]);
            return;
        }
        let cancelled = false;
        void listProjects()
            .then((result) => {
                if (!cancelled) setDomainProjects(result.projects);
            })
            .catch((error) => {
                if (cancelled) return;
                // 领域项目只是任务页的辅助筛选数据；读取失败不能阻断任务列表，但必须清空旧快照并留下可检索的诊断。
                setDomainProjects([]);
                console.warn("加载任务关联作品失败，已禁用本次作品筛选", error);
            });
        return () => {
            cancelled = true;
        };
    }, [localMode, shortDramaEnabled]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filteredTasks.length / pageSize));
        if (page > maxPage) setPage(maxPage);
    }, [filteredTasks.length, page, pageSize]);

    const syncCompletedCanvasTasks = useCallback(async (items: GenerationTask[]) => {
        const pendingTaskIds = new Set(
            useCanvasStore
                .getState()
                .projects.flatMap((project) => project.nodes)
                .filter((node) => node.metadata?.taskId && (node.metadata.status !== "success" || !node.metadata.content))
                .map((node) => node.metadata!.taskId!),
        );
        const candidates = items.filter((task) => task.status === "succeeded" && pendingTaskIds.has(task.id) && task.projectId && task.type.startsWith("canvas_") && !syncedCanvasTaskIdsRef.current.has(task.id));
        await Promise.all(
            candidates.map(async (task) => {
                syncedCanvasTaskIdsRef.current.add(task.id);
                try {
                    const detail = task.resultJson ? task : await queryGenerationTask(task.id);
                    await syncGenerationTaskToCanvasStore(detail);
                } catch {
                    syncedCanvasTaskIdsRef.current.delete(task.id);
                }
            }),
        );
    }, []);

    const loadTasks = useCallback(async (signal: AbortSignal, showLoading: boolean) => {
        const request = taskLoadGateRef.current.begin();
        if (showLoading) setLoading(true);
        try {
            const result = await discoverBackendTasks((limit, options) => listGenerationTasks(limit, options, undefined, signal), backendTasksRef.current);
            // A write can invalidate this read while it is in flight.
            if (signal.aborted || !taskLoadGateRef.current.isCurrent(request)) return;
            backendTasksRef.current = result.tasks;
            const next = mergeTaskHistory(localMode ? localTaskHistoryFromProjects(useCanvasStore.getState().projects) : [], result.tasks);
            setTasks(next);
            setTasksIncomplete(result.incomplete);
            if (!result.incomplete) void syncCompletedCanvasTasks(result.tasks);
            return next;
        } catch (error) {
            if (signal.aborted || !taskLoadGateRef.current.isCurrent(request)) return;
            setTasksIncomplete(true);
            if (showLoading) message.error(getErrorMessage(error, "任务加载失败"));
            return undefined;
        } finally {
            if (!signal.aborted && taskLoadGateRef.current.isCurrent(request)) setLoading(false);
        }
    }, [localMode, message, syncCompletedCanvasTasks]);

    const openTaskDetail = useCallback(
        async (task: GenerationTask) => {
            const request = ++detailRequestRef.current;
            setDetailTask(task);
            setTaskLogs([]);
            setDetailIncomplete(false);
            if (task.id.startsWith("local:")) {
                setDetailLoading(false);
                setLogsLoading(false);
                return;
            }
            setDetailLoading(true);
            setLogsLoading(true);
            try {
                const [detail, logs] = await Promise.allSettled([queryGenerationTask(task.id), listTaskLogs(task.id)]);
                if (request !== detailRequestRef.current) return;
                if (detail.status === "fulfilled") setDetailTask(detail.value);
                if (logs.status === "fulfilled") setTaskLogs(logs.value);
                setDetailIncomplete(detail.status === "rejected" || logs.status === "rejected");
            } finally {
                if (request === detailRequestRef.current) {
                    setDetailLoading(false);
                    setLogsLoading(false);
                }
            }
        },
        [],
    );

    useEffect(() => {
        tasksRef.current = tasks;
    }, [tasks]);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let timer = 0;
        let running = false;
        let queuedRefresh: { showLoading: boolean } | undefined;
        const poll = async (showLoading = false) => {
            if (signal.aborted) return;
            if (running) {
                queuedRefresh = { showLoading: showLoading || Boolean(queuedRefresh?.showLoading) };
                return;
            }
            window.clearTimeout(timer);
            running = true;
            const next = await loadTasks(signal, showLoading);
            running = false;
            if (signal.aborted) return;
            if (queuedRefresh) {
                const queued = queuedRefresh;
                queuedRefresh = undefined;
                void poll(queued.showLoading);
                return;
            }
            const items = next || tasksRef.current;
            const hasActiveTasks = items.some(isTaskActive);
            timer = window.setTimeout(() => void poll(false), document.hidden ? 60_000 : hasActiveTasks ? 10_000 : 60_000);
        };
        const handleVisibility = () => {
            if (!document.hidden) void poll();
        };
        refreshTasksRef.current = (showLoading) => { void poll(showLoading); };
        void poll(true);
        document.addEventListener("visibilitychange", handleVisibility);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", handleVisibility);
        };
    }, [loadTasks]);

    const runAction = async (id: string) => {
        if (localMode) {
            message.info("本地历史记录不能在任务中心重试，请回到对应画布重新生成");
            return;
        }
        const currentTask = tasksRef.current.find((task) => task.id === id);
        const currentBlockReason = currentTask && generationTaskRetryBlockReason(currentTask);
        if (currentBlockReason) {
            message.warning(currentBlockReason);
            return;
        }
        setActingId(id);
        try {
            // List summaries intentionally omit inputJson. Read the sanitized
            // detail before any paid retry rather than treating absent input as consent.
            const detail = await queryGenerationTask(id);
            const blockReason = generationTaskRetryBlockReason(detail);
            if (blockReason) {
                message.warning(blockReason);
                return;
            }
            const portraitError = portraitTaskRetryError(detail.inputJson, detail.model);
            if (portraitError) throw new Error(portraitError);
            const warning = seedanceTaskRetryWarning(detail.inputJson, detail.model);
            if (warning && !(await new Promise<boolean>((resolve) => {
                modal.confirm({ ...warning, centered: true, onOk: () => resolve(true), onCancel: () => resolve(false), afterClose: () => resolve(false) });
            }))) return;
            const next = await retryGenerationTask(id);
            taskLoadGateRef.current.begin();
            setTasks((items) => items.map((item) => (item.id === id ? next : item)));
            setDetailTask((current) => (current?.id === id ? { ...current, ...next } : current));
            refreshTasksRef.current();
            setStatusFilter("active");
            setPage(1);
            message.success("任务已重新入队");
        } catch (error) {
            message.error(getErrorMessage(error, "操作失败"));
        } finally {
            setActingId("");
        }
    };

    const recoverDelivery = async (task: GenerationTask) => {
        if (localMode || !generationTaskNeedsDeliveryRecovery(task)) return;
        setActingId(task.id);
        try {
            const next = await recoverGenerationTaskDelivery(task.id);
            taskLoadGateRef.current.begin();
            backendTasksRef.current = backendTasksRef.current.map((item) => item.id === task.id ? { ...item, ...next } : item);
            setTasks((items) => items.map((item) => item.id === task.id ? { ...item, ...next } : item));
            setDetailTask((current) => current?.id === task.id ? { ...current, ...next } : current);
            message.success(next.resultState === "READY" ? "作品已保存到素材库" : "已继续保存作品");
            refreshTasksRef.current();
        } catch (error) {
            message.error(getErrorMessage(error, "恢复作品保存失败，请稍后重试"));
        } finally {
            setActingId("");
        }
    };

    const queryProviderTask = async (task: GenerationTask) => {
        const request = detailRequestRef.current;
        setActingId(task.id);
        try {
            const result = await queryFailedGenerationProviderTask(task.id);
            taskLoadGateRef.current.begin();
            backendTasksRef.current = backendTasksRef.current.map((item) => item.id === task.id ? { ...item, ...result.task } : item);
            setTasks((items) => items.map((item) => (item.id === task.id ? { ...item, ...result.task } : item)));
            if (request === detailRequestRef.current) setDetailTask(result.task);
            refreshTasksRef.current();
            if (!result.recovered) {
                const logs = await listTaskLogs(task.id);
                if (request === detailRequestRef.current) {
                    setTaskLogs(logs);
                    message.info(result.task.stage === "provider_failed" ? "原任务已确认失败，详情可在日志中查看" : "原任务仍在处理中，请稍后再取回结果");
                }
                return;
            }
            await syncGenerationTaskToCanvasStore(result.task);
            const logs = await listTaskLogs(task.id).catch(() => undefined);
            if (logs && request === detailRequestRef.current) setTaskLogs(logs);
            if (request === detailRequestRef.current) message.success("原任务作品已取回");
        } catch (error) {
            if (request === detailRequestRef.current) message.error(getErrorMessage(error, "查询上游任务失败"));
        } finally {
            setActingId("");
        }
    };

    const submitTask = async () => {
        if (localMode) {
            setCreateOpen(false);
            navigate(ROUTES.create);
            return;
        }
        const values = await form.validateFields();
        setCreating(true);
        try {
            {
                const videoModel = values.model?.trim() || effectiveConfig.videoModel || effectiveConfig.model;
                if (values.operation !== "compare_versions" && !isAiConfigReady(effectiveConfig, videoModel)) {
                    message.error("请先在设置里配置可用的视频模型、Base URL 和 API Key");
                    return;
                }
                const requestConfig = resolveModelRequestConfig(effectiveConfig, videoModel);
                const task = await createGenerationTask({
                    projectId: values.projectId,
                    type: `video_${values.operation}`,
                    operation: values.operation,
                    prompt: values.prompt,
                    provider: values.operation === "compare_versions" ? "internal-agent" : "openai-compatible",
                    model: values.operation === "compare_versions" ? "version-router" : requestConfig.model,
					...(values.operation !== "compare_versions" && logicalModelIDForConfig(requestConfig) ? { logicalModelId: logicalModelIDForConfig(requestConfig) } : {}),
                    input: {
                        source: "tasks-page",
                        mode: values.operation === "compare_versions" ? "workflow" : "video",
                        prompt: buildVideoOperationPrompt(values.operation, values.prompt, operationOptions.find((item) => item.value === values.operation)?.label || "其他视频操作"),
                        config: values.operation === "compare_versions" ? undefined : backendProviderConfig(requestConfig),
                        metadata: { videoEditOperation: values.operation },
                    },
                });
                taskLoadGateRef.current.begin();
                setTasks((items) => [task, ...items]);
                refreshTasksRef.current();
            }
            setStatusFilter("active");
            setPage(1);
            setCreateOpen(false);
            form.resetFields();
            message.success("任务已创建");
        } catch (error) {
            message.error(getErrorMessage(error, "任务创建失败"));
        } finally {
            setCreating(false);
        }
    };

    const startTask = () => localMode ? navigate(ROUTES.create) : setCreateOpen(true);
    const clearExtraFilters = () => {
        setProjectFilter("all");
        setKindFilter("all");
        setModelFilter("all");
        setPage(1);
    };
    const resetFilters = () => {
        clearExtraFilters();
        setKeyword("");
        setStatusFilter("all");
    };
    const startTaskLabel = localMode ? "开始创作" : "新建任务";

    return (
        <>
            <CollectionPage
                className="task-library-page"
                title="创作历史"
                meta={<CollectionCount value={taskStats.total} unit="个任务" />}
                actions={
                    <>
                        <Button icon={<ScrollText className="size-3.5" />} onClick={() => navigate(ROUTES.logs)}>请求日志</Button>
                        {tasks.length > 0 ? <Button type="primary" icon={<Plus className="size-3.5" />} onClick={startTask}>{startTaskLabel}</Button> : null}
                    </>
                }
                toolbar={
                    <CollectionToolbar
                        label="任务筛选"
                        active={filtersActive}
                        onReset={resetFilters}
                        trailing={<CollectionIconButton icon={<Layers className="size-4" aria-hidden="true" />} label="按画布分组" active={groupEnabled} pressed={groupEnabled} onClick={() => changeGroupEnabled(!groupEnabled)} />}
                    >
                        <FilterChips<TaskStatusFilter>
                            label="任务状态"
                            value={statusFilter}
                            onChange={(value) => { setStatusFilter(value); setPage(1); }}
                            options={[
                                { value: "all", label: "全部", count: taskStats.total },
                                { value: "active", label: "运行中", count: taskStats.active },
                                { value: "succeeded", label: "已完成", count: taskStats.succeeded },
                                { value: "failed", label: "失败/取消", count: taskStats.failed },
                            ]}
                        />
                        <CollectionFilterButton
                            count={extraFilterCount}
                            onClear={clearExtraFilters}
                        >
                            <CollectionFilterField label="画布">
                                <Select aria-label="画布" value={projectFilter} onChange={(value) => { setProjectFilter(value); setPage(1); }} options={[{ label: "全部画布", value: "all" }, ...projectOptions]} />
                            </CollectionFilterField>
                            <CollectionFilterField label="类型">
                                <Select aria-label="任务类型" value={kindFilter} onChange={(value) => { setKindFilter(value as TaskKindFilter); setPage(1); }} options={[{ label: "全部类型", value: "all" }, { label: "文本", value: "text" }, { label: "图片", value: "image" }, { label: "视频", value: "video" }, { label: "音频", value: "audio" }]} />
                            </CollectionFilterField>
                            <CollectionFilterField label="模型">
                                <Select aria-label="模型" value={modelFilter} onChange={(value) => { setModelFilter(value); setPage(1); }} options={[{ label: "全部模型", value: "all" }, ...modelOptions.map((model) => ({ label: model, value: model }))]} />
                            </CollectionFilterField>
                        </CollectionFilterButton>
                        <CollectionSearch value={keyword} onChange={(value) => { setKeyword(value); setPage(1); }} placeholder="搜索任务、模型或画布" label="搜索任务" />
                    </CollectionToolbar>
                }
                footer={<PaginationBar current={page} pageSize={pageSize} total={filteredTasks.length} pageSizeOptions={[20, 50, 100]} onChange={(nextPage, nextPageSize) => { setPage(nextPageSize !== pageSize ? 1 : nextPage); setPageSize(nextPageSize); }} />}
            >
                <div className="collection-content task-collection-content">
                    {tasksIncomplete && visibleTasks.length > 0 ? <Alert type="warning" showIcon title="任务状态未完整同步" description="部分任务查询失败。当前显示的任务数量与状态可能不完整。" action={<Button size="small" onClick={() => refreshTasksRef.current()}>重新加载</Button>} /> : null}
                    {loading && !tasks.length ? <WorkspaceLoadingState label="正在加载任务" layout="list" /> : null}
                    {!loading || tasks.length ? (
                        visibleTasks.length ? (
                            groupingActive ? (
                                <div className="task-group-list">
                                    {visibleTaskGroups.map((group) => (
                                        <section key={group.key} className="task-group">
                                            <TaskGroupHeader group={group} retrying={retryingGroup === group.key} onRetryFailed={() => void retryGroupTasks(group.key, group.tasks)} />
                                            <div className="task-record-list">
                                                {group.tasks.map(renderTaskRow)}
                                            </div>
                                        </section>
                                    ))}
                                </div>
                            ) : (
                                <div className="task-record-list">{visibleTasks.map(renderTaskRow)}</div>
                            )
                        ) : filtersActive ? (
                            <WorkspaceState compact title="没有符合条件的任务" description="调整或清除筛选条件后再查看。" action={<Button onClick={resetFilters}>重置所有筛选</Button>} />
                        ) : tasksIncomplete ? (
                            <WorkspaceErrorState compact title="暂时无法确认任务状态" description="任务查询失败，暂时没有可显示的记录。" onRetry={() => refreshTasksRef.current(true)} />
                        ) : (
                            <WorkspaceState
                                compact
                                title="还没有任务"
                                description="新提交的生成会在这里显示状态和实时进度。"
                                action={<Button className="library-primary-action" type="primary" icon={<Plus className="size-3.5" />} onClick={startTask}>{startTaskLabel}</Button>}
                            />
                        )
                    ) : null}
                </div>
            </CollectionPage>
            <AppDialog title="新建异步生成任务" open={createOpen} busy={creating} onClose={() => setCreateOpen(false)}
                footer={<>
                    <Button disabled={creating} onClick={() => setCreateOpen(false)}>取消</Button>
                    <Button type="primary" loading={creating} onClick={submitTask}>创建任务</Button>
                </>}
            >
                <Form form={form} layout="vertical" initialValues={{ operation: "text_to_video" }}>
                    <Form.Item name="operation" label="任务类型" rules={[{ required: true, message: "请选择任务类型" }]}>
                        <Select options={operationOptions} />
                    </Form.Item>
                    <Form.Item name="prompt" label="创作指令" rules={[{ required: true, message: "请输入创作指令" }]}>
                        <Input.TextArea rows={5} placeholder="描述短剧、MV、TVC 或要执行的视频编辑操作" />
                    </Form.Item>
                    <Form.Item name="projectId" label="绑定画布">
                        <Select allowClear showSearch optionFilterProp="label" options={projectOptions} placeholder={projectOptions.length ? "可选，选择要绑定的画布" : "暂无本地画布"} />
                    </Form.Item>
                    <Form.Item name="model" label="目标模型">
                        <Input placeholder="可选，例如 seedance、kling、wan、nano-banana" />
                    </Form.Item>
                </Form>
            </AppDialog>
            <AppDrawer className="library-drawer" title="任务详情" open={Boolean(detailTask)} onClose={() => { detailRequestRef.current += 1; setDetailTask(null); }} size="large">
                {detailTask ? (
                    <div className="space-y-5">
                        {detailIncomplete ? <Alert type="warning" showIcon title="部分详情或日志读取失败" description="保留已读取的记录，当前状态可能未更新。请关闭详情后重新打开重试。" /> : null}
                        <div className="task-detail-facts grid text-sm sm:grid-cols-2">
                            <InfoItem label="状态" value={generationTaskStatusLabel(detailTask)} />
                            <InfoItem label="当前阶段" value={generationTaskStageLabel(detailTask)} />
                            <InfoItem label="画布名称" value={getTaskCanvasContext(detailTask, canvasById, domainProjectNameById).canvasName} />
                            <InfoItem label="任务类型" value={formatTaskKind(detailTask)} />
                            <InfoItem label="模型" value={formatModelName(effectiveConfig, detailTask)} />
                            <InfoItem label="尝试次数" value={`第 ${detailTask.attempts || 1} 次`} />
                            {detailTask.providerRequestId && <InfoItem label="上游任务 ID" value={detailTask.providerRequestId} wrap />}
                            <InfoItem label="创建时间" value={formatDate(detailTask.createdAt)} />
                            <InfoItem label="开始时间" value={formatDate(detailTask.startedAt)} />
                            <InfoItem label="完成时间" value={formatDate(detailTask.completedAt)} />
                            <InfoItem label="耗时" value={formatTaskDuration(detailTask)} />
                            {detailTask.providerCancelStatus ? <InfoItem label="上游取消" value={providerCancelStatusLabel(detailTask)} /> : null}
                            {detailTask.providerCancelRequestedAt ? <InfoItem label="请求取消时间" value={formatDate(detailTask.providerCancelRequestedAt)} /> : null}
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                            {generationTaskNeedsDeliveryRecovery(detailTask) ? <Button type="primary" icon={<RefreshCw className="size-4" />} loading={actingId === detailTask.id} onClick={() => void recoverDelivery(detailTask)}>重新保存作品</Button> : null}
                            {canRetrieveProviderResult(detailTask) ? <Button icon={<RefreshCw className="size-4" />} loading={actingId === detailTask.id} onClick={() => void queryProviderTask(detailTask)}>重新获取结果</Button> : null}
                            {isTaskFailed(detailTask) ? <Button icon={<Bug className="size-4" />} onClick={() => navigate(settingsPath("diagnostics", { taskId: detailTask.id, projectId: detailTask.projectId }))}>导出诊断包</Button> : null}
                        </div>
                        {detailTask.error || isTaskFailed(detailTask) ? (
                            <GenerationTaskFailureNotice task={detailTask} />
                        ) : null}
                        <TaskResultMedia value={detailTask.resultJson} taskType={detailTask.type} />
                        <DetailBlock title="提示词" value={detailLoading ? "详情加载中..." : detailTask.prompt || "无"} tall />
                        <TaskParameters inputJson={detailLoading ? undefined : detailTask.inputJson} />
                        <DetailBlock title="结果" value={detailLoading ? "详情加载中..." : formatTaskJson(detailTask.resultJson)} />
                        <details>
                            <summary className="cursor-pointer text-sm">查看详细日志</summary>
                            <div className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-[var(--user-radius-control)] bg-[var(--user-surface-muted)] p-3 text-xs text-[var(--user-ink)]">
                                {logsLoading ? "日志加载中..." : taskLogs.length ? taskLogs.map((log) => `[${new Date(log.createdAt).toLocaleString()}] ${log.level.toUpperCase()} ${formatTaskLog(log)}`).join("\n\n") : detailIncomplete ? "日志未完整读取" : "暂无日志"}
                            </div>
                        </details>
                    </div>
                ) : null}
            </AppDrawer>
            <AppModal
                title={<span className="block truncate pr-8">{mediaPreview?.title || "生成结果预览"}</span>}
                open={Boolean(mediaPreview)}
                onCancel={() => setMediaPreview(null)}
                footer={null}
                width="min(1040px, calc(100vw - 32px))"
                className="task-media-preview-modal"
            >
                {mediaPreview ? (
                    <MediaPreview
                        src={mediaPreview.url}
                        kind={mediaPreview.kind}
                        alt={mediaPreview.title}
                        controls={mediaPreview.kind === "video"}
                        className="max-h-[76vh] w-full bg-black object-contain"
                        fallbackClassName="task-media-preview-unavailable"
                    />
                ) : null}
            </AppModal>
        </>
    );
}

function TaskResultMedia({ value, taskType }: { value?: string; taskType: string }) {
    const result = parseTaskInput(value);
    const tailFrame = asRecord(result?.tailFrame);
    const resourceId = resourceIdFromStorageKey(String(tailFrame.storageKey || ""));
    const frameUrl = resourceId ? resourceFileUrl(resourceId) : String(tailFrame.dataUrl || tailFrame.url || "");
    const { fileId, seed } = asRecord(result?.usage);
    const urls = resultMediaUrls(value);
    if (!urls.length) return null;
    return (
        <div>
            <Typography.Text strong>生成结果</Typography.Text>
            <div className="mt-2 grid max-h-[360px] grid-cols-2 gap-2 overflow-auto rounded-lg bg-stone-950 p-2 md:grid-cols-3">
                {urls.map((url, index) => {
                    const isVideo = isVideoResult(url, taskType);
                    return (
                        <MediaPreview
                            key={`${url}-${index}`}
                            src={url}
                            kind={isVideo ? "video" : "image"}
                            alt={`生成结果 ${index + 1}`}
                            controls={isVideo}
                            className={isVideo ? "task-result-media is-video" : "task-result-media"}
                            fallbackClassName={isVideo ? "task-result-media is-video" : "task-result-media"}
                        />
                    );
                })}
            </div>
            {frameUrl && <div className="mt-2 max-w-52">
                <Typography.Text strong>视频尾帧</Typography.Text>
                <MediaPreview src={frameUrl} kind="image" alt="视频尾帧" className="task-result-media" />
            </div>}
            {typeof result?.tailFrameError === "string" && <p>{result.tailFrameError}</p>}
            {typeof result?.resultPrompt === "string" && <DetailBlock title="最终提示词" value={result.resultPrompt} tall />}
            {Boolean(fileId) && <Typography.Text copyable={{ text: String(fileId) }}>秘塔文件 ID {String(fileId)}</Typography.Text>}
            {typeof seed === "number" && <div><Typography.Text copyable={{ text: String(seed) }}>随机种子 {seed}</Typography.Text></div>}
        </div>
    );
}

function resultMediaUrls(value?: string) {
    if (!value) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        parsed = value;
    }
    const urls: string[] = [];
    const visit = (item: unknown, key = "") => {
        if (key === "tailFrame" || key === "resultPrompt") return;
        if (typeof item === "string") {
            const isInlineMedia = /^(data:image\/|data:video\/)/.test(item);
            const isMediaPath = /\.(png|jpe?g|webp|gif|avif|mp4|webm|mov)(?:$|\?)/i.test(item);
            const isNamedMediaUrl = (/^(https?:|blob:)/.test(item) || Boolean(ownedResourceIdFromMediaRef(undefined, item))) && /(url|image|video|result|output|media)/i.test(key);
            if ((isInlineMedia || isMediaPath || isNamedMediaUrl) && !urls.includes(item)) urls.push(item);
            return;
        }
        if (Array.isArray(item)) return item.forEach((value) => visit(value, key));
        if (item && typeof item === "object") Object.entries(item).forEach(([field, value]) => visit(value, field));
    };
    visit(parsed);
    return urls.slice(0, 12);
}

function isVideoResult(value: string, taskType: string) {
    return value.startsWith("data:video/") || /\.(mp4|webm|mov)(?:$|\?)/i.test(value) || taskType.includes("video");
}

function groupTasksByCanvas(tasks: GenerationTask[], canvasById: Map<string, { title: string; projectId?: string }>, projectNameById: Map<string, string>): TaskGroup[] {
    const groups: TaskGroup[] = [];
    const byKey = new Map<string, TaskGroup>();
    for (const task of tasks) {
        const context = getTaskCanvasContext(task, canvasById, projectNameById);
        const key = `${context.projectName}\u0000${context.canvasName}`;
        let group = byKey.get(key);
        if (!group) {
            group = { key, title: context.canvasName, projectName: context.projectName, tasks: [] };
            byKey.set(key, group);
            groups.push(group);
        }
        group.tasks.push(task);
    }
    return groups;
}

function formatDate(value?: string) {
    if (!value) return "-";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
}

function formatTaskDuration(task: GenerationTask) {
    if (!task.createdAt) return "-";
    const start = new Date(task.startedAt || task.createdAt).getTime();
    const end = task.completedAt ? new Date(task.completedAt).getTime() : task.status === "queued" || task.status === "running" ? Date.now() : Number.NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "-";
    const totalSeconds = Math.max(0, Math.floor((end - start) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return minutes ? `${minutes}分 ${seconds}秒` : `${seconds}秒`;
}

function InfoItem({ label, value, wrap = false }: { label: string; value: string; wrap?: boolean }) {
    return (
        <div className="task-detail-fact min-w-0 px-3 py-2.5">
            <Typography.Text type="secondary" className="block text-xs">
                {label}
            </Typography.Text>
            <Typography.Text className={`block text-sm ${wrap ? "whitespace-pre-wrap break-words" : "truncate"}`} title={value}>
                {value}
            </Typography.Text>
        </div>
    );
}

function DetailBlock({ title, value, tall = false }: { title: string; value: string; tall?: boolean }) {
    return (
        <div>
            <Typography.Text strong>{title}</Typography.Text>
            <pre className={`mt-2 overflow-auto rounded-md bg-slate-950 p-3 text-xs leading-5 text-slate-100 ${tall ? "h-40 whitespace-pre-wrap break-words" : "max-h-60"}`}>{value}</pre>
        </div>
    );
}

function TaskParameters({ inputJson }: { inputJson?: string }) {
    const fields = taskParameterFields(inputJson);
    return (
        <div>
            <Typography.Text strong>参数</Typography.Text>
            {fields.length ? (
                <div className="task-detail-facts mt-2 grid text-sm sm:grid-cols-2">
                    {fields.map((field) => <InfoItem key={field.label} label={field.label} value={field.value} wrap />)}
                </div>
            ) : (
                <div className="mt-2 rounded-md bg-foreground/[.04] px-3 py-3 text-sm text-foreground/50">暂无参数记录</div>
            )}
        </div>
    );
}

function taskParameterFields(inputJson?: string) {
    const input = parseTaskInput(inputJson);
    if (!input) return [];
    const config = asRecord(input.config);
    const fields: Array<{ label: string; value: string }> = [];
    const add = (label: string, value: unknown) => {
        const text = formatParameterValue(value);
        if (text) fields.push({ label, value: text });
    };

    add("模式", input.mode);
    add("尺寸 / 比例", config.size);
    add("分辨率", config.vquality || config.quality);
    add("时长", config.videoSeconds === undefined ? undefined : `${config.videoSeconds} 秒`);
    add("生成数量", config.count);
    add("生成声音", booleanParameter(config.videoGenerateAudio));
    add("水印", booleanParameter(config.videoWatermark));
    add("音色", config.audioVoice);
    add("音频格式", config.audioFormat);
    add("音频速度", config.audioSpeed);

    add("参考图片", formatReferenceList(input.referenceImages, "图片"));
    add("参考视频", formatReferenceList(input.referenceVideos, "视频"));
    add("参考音频", formatReferenceList(input.referenceAudios, "音频"));
    add("遮罩图片", formatReferenceList(input.mask ? [input.mask] : [], "遮罩"));
    return fields;
}

function parseTaskInput(value?: string): Record<string, unknown> | null {
    if (!value) return null;
    try {
        const parsed: unknown = JSON.parse(value);
        return asRecord(parsed);
    } catch {
        return null;
    }
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function formatParameterValue(value: unknown) {
    if (value === undefined || value === null || value === "") return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return "";
}

function booleanParameter(value: unknown) {
    if (value === true || value === "true") return "是";
    if (value === false || value === "false") return "否";
    return undefined;
}

function formatReferenceList(value: unknown, kind: string) {
    if (!Array.isArray(value) || !value.length) return "无";
    return value.map((item, index) => {
        const reference = asRecord(item);
        const name = typeof reference.name === "string" && reference.name.trim() && !/^https?:|^data:|^blob:/i.test(reference.name) ? reference.name.trim() : `${kind}${index + 1}`;
        const dimensions = typeof reference.width === "number" && typeof reference.height === "number" ? `${reference.width}×${reference.height}` : "";
        const duration = typeof reference.durationMs === "number" && reference.durationMs > 0 ? `${Math.round(reference.durationMs / 100) / 10}s` : "";
        const details = [dimensions, duration].filter(Boolean).join("，");
        return details ? `${name}（${details}）` : name;
    }).join("、");
}

function formatTaskJson(value?: string) {
    if (!value) return "无";
    try {
        return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
        return value;
    }
}
