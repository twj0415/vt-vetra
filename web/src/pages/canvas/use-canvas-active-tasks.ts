import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

import { listGenerationTasks, type GenerationTask } from "@/services/api/task-center";
import { APP_EVENTS } from "@/constants/events";
import { QUERY_KEYS } from "@/constants/query-keys";

export function shouldEnableCanvasActiveTaskQuery(enabled: boolean, projectId: string) {
    return enabled && Boolean(projectId);
}

export function useCanvasActiveTasks(projectId: string, enabled: boolean) {
    const { data: tasks = [], refetch } = useQuery<GenerationTask[]>({
        queryKey: QUERY_KEYS.canvasActiveTasks(projectId),
        // Agent 的持久化执行仍复用任务队列生命周期，但不应出现在画布的任务面板和面板栏计数里。
        // 保留这页中的全部生成任务，面板支持滚动，数量与实际任务一致。
        queryFn: () => listGenerationTasks(30, { projectId, activeOnly: true }).then((tasks) => tasks.filter((task) => !isRetiredAgentTask(task))),
        enabled: shouldEnableCanvasActiveTaskQuery(enabled, projectId),
        refetchInterval: (current) => (current.state.data?.length ? 2_000 : 10_000),
        refetchOnWindowFocus: true,
    });

    useEffect(() => {
        const handleTaskChanged = (event: Event) => {
            const task = (event as CustomEvent<{ task?: GenerationTask }>).detail?.task;
            if (task?.projectId === projectId) void refetch();
        };
        window.addEventListener(APP_EVENTS.taskCreated, handleTaskChanged);
        window.addEventListener(APP_EVENTS.taskCancelled, handleTaskChanged);
        window.addEventListener(APP_EVENTS.taskUpdated, handleTaskChanged);
        return () => {
            window.removeEventListener(APP_EVENTS.taskCreated, handleTaskChanged);
            window.removeEventListener(APP_EVENTS.taskCancelled, handleTaskChanged);
            window.removeEventListener(APP_EVENTS.taskUpdated, handleTaskChanged);
        };
    }, [projectId, refetch]);

    // React Query 按读取的字段订阅。读取 isFetching 会让整张画布在每次空轮询前后重绘。
    return { tasks };
}

// 旧内置 Agent 已退场；历史库里的 Agent 任务不再属于画布活动任务。
function isRetiredAgentTask(task: GenerationTask) {
    return task.operation?.startsWith("cloud_agent") === true;
}
