import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { App } from "antd";

import { generationTaskCanReloadResource, generationTaskNodeId } from "@/lib/canvas/canvas-generation-task-sync";
import { canvasNodeFailureExplanation } from "@/lib/canvas/canvas-node-failure";
import { canvasNodeDetailsSource } from "@/lib/canvas/canvas-node-failure-actions";
import { canvasNodeResourceId } from "@/lib/canvas/canvas-resource-id";
import { bindBackendCanvasGenerationResult, CanvasGenerationDurableAckError, CanvasGenerationMaterializationError, CanvasGenerationOutputMissingError } from "@/services/canvas-generation-consumer";
import { captureUserScope, isUserScopeAbandonedError, userScopeMatches } from "@/lib/user-scope-guard";
import { ensureCanvasNodeAsset, retryCanvasAssetSyncAfterRateLimit } from "@/services/project-asset-sync";
import { findGenerationTaskByOperation, listGenerationTasks, queryFailedGenerationProviderTask, queryGenerationTask, subscribeGenerationTasks, type GenerationTask } from "@/services/api/task-center";
import { canRetrieveProviderResult } from "@/lib/generation-task-display";
import { useTaskDetails } from "@/hooks/use-task-details";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { generationFailureMetadata } from "@/lib/generation-error";
import { canvasGenerationTaskNodes, canvasTaskFailureMetadata } from "./canvas-generation-failure";
import { runGenerationConsumer } from "@/services/generation-consumer-lifecycle";
import { consumeCanvasGenerationContinuation } from "./use-canvas-operation-history";
import { getErrorMessage } from "@/lib/errors";
import { QUERY_KEYS } from "@/constants/query-keys";

type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

type UseCanvasGenerationOptions = {
    projectId: string;
    domainProjectId?: string;
    projectLoaded: boolean;
    nodes: CanvasNodeData[];
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
};

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;

export function subscribeCanvasGenerationRecoveryTasks(ids: readonly string[], listener: (task: GenerationTask) => void, subscribe: (ids: readonly string[], listener: (task: GenerationTask) => void) => () => void = subscribeGenerationTasks) {
    return subscribe(Array.from(new Set(ids)), listener);
}

export type CanvasGenerationRecoveryContext = {
    projectId: string;
    controller: AbortController;
    signal: AbortSignal;
    isCurrentProject: () => boolean;
};

export function createCanvasGenerationRecoveryCoordinator() {
    let active:
        | {
              token: symbol;
              controller: AbortController;
          }
        | undefined;
    let transitionTail = Promise.resolve();

    return {
        switchProject(projectId: string, operation: (context: CanvasGenerationRecoveryContext) => Promise<void>) {
            active?.controller.abort();
            const token = Symbol(projectId);
            const controller = new AbortController();
            const previousTail = transitionTail;
            const settled = previousTail.then(async () => {
                if (controller.signal.aborted) throw new DOMException("The operation was aborted", "AbortError");
                await operation({
                    projectId,
                    controller,
                    signal: controller.signal,
                    isCurrentProject: () => active?.token === token && !controller.signal.aborted,
                });
            });
            active = { token, controller };
            transitionTail = settled.then(
                () => undefined,
                () => undefined,
            );
            return settled;
        },
        async abortAndDrain() {
            active?.controller.abort();
            active = undefined;
            await transitionTail;
        },
    };
}

export async function recoverCanvasGenerationTaskNode(input: {
    projectId: string;
    node: CanvasNodeData;
    completed: GenerationTask;
    continuationOnly: boolean;
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    applyGenerationTaskResult: (nodeId: string, task: GenerationTask) => Promise<void>;
    signal: AbortSignal;
    isCurrentProject?: () => boolean;
    consumeContinuation?: typeof consumeCanvasGenerationContinuation;
}) {
    const isCurrentProject = () => !input.signal.aborted && (input.isCurrentProject?.() ?? true);
    if (!isCurrentProject()) return;
    const consumeContinuation = input.consumeContinuation ?? consumeCanvasGenerationContinuation;
    try {
        if (input.completed.projectId && input.completed.projectId !== input.projectId) throw new Error("生成任务不属于当前画布");
        if (!isCurrentProject()) return;
        if (input.completed.status === "failed" || input.completed.status === "cancelled") {
            throw new Error(input.completed.error || (input.completed.status === "cancelled" ? "任务已取消" : "任务失败"));
        }
        if (!input.continuationOnly) {
            if (!isCurrentProject()) return;
            await input.applyGenerationTaskResult(input.node.id, input.completed);
        }
        if (!isCurrentProject()) return;
        const continuation = input.nodesRef.current.find((item) => item.id === input.node.id)?.metadata?.agentGenerationContinuation ?? input.node.metadata?.agentGenerationContinuation;
        if (continuation?.status === "pending" && continuation.taskId === input.completed.id) {
            await consumeContinuation(
                input.completed,
                continuation,
                (nextContinuation) => {
                    if (!isCurrentProject()) return;
                    input.setNodes((current) =>
                        current.map((item) =>
                            item.id === input.node.id
                                ? {
                                      ...item,
                                      metadata: {
                                          ...item.metadata,
                                          agentGenerationContinuation: nextContinuation,
                                          ...(nextContinuation.effectKey
                                              ? {
                                                    generationEffectKeys: Array.from(new Set([...(item.metadata?.generationEffectKeys || []), nextContinuation.effectKey])),
                                                }
                                              : {}),
                                      },
                                  }
                                : item,
                        ),
                    );
                },
                { projectId: input.projectId, nodeId: input.node.id, nodesRef: input.nodesRef, setNodes: input.setNodes },
                input.signal,
            );
        }
    } catch (error) {
        if (!isCurrentProject() || (error instanceof Error && error.name === "AbortError")) return;
        const failure = canvasTaskFailureMetadata(input.completed, input.nodesRef.current.find((item) => item.id === input.node.id)?.metadata || input.node.metadata, error);
        input.setNodes((current) =>
            current.map((item) =>
                item.id === input.node.id
                    ? {
                          ...item,
                          metadata: {
                              ...item.metadata,
                              status: input.continuationOnly ? item.metadata?.status : NODE_STATUS_ERROR,
                              ...(input.continuationOnly ? {} : failure),
                              ...(item.metadata?.agentGenerationContinuation?.status === "pending"
                                  ? {
                                        agentGenerationContinuation: { ...item.metadata.agentGenerationContinuation, status: "failed" as const },
                                    }
                                  : {}),
                          },
                      }
                    : item,
            ),
        );
    }
}

export function useCanvasGeneration({ projectId, domainProjectId, projectLoaded, nodes, nodesRef, setNodes }: UseCanvasGenerationOptions) {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());
    const recoveringTaskIdsRef = useRef(new Set<string>());
    const autoSavedTaskIdsRef = useRef(new Set<string>());
    const consumerControllerRef = useRef(new AbortController());
    const projectIdRef = useRef(projectId);
    projectIdRef.current = projectId;
    const recoveryCoordinatorRef = useRef<ReturnType<typeof createCanvasGenerationRecoveryCoordinator> | null>(null);
    if (!recoveryCoordinatorRef.current) recoveryCoordinatorRef.current = createCanvasGenerationRecoveryCoordinator();
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    const [taskDetail, setTaskDetail] = useState<GenerationTask | null>(null);
    const [retrievingTaskId, setRetrievingTaskId] = useState<string | null>(null);
    const retrievalRef = useRef<object | null>(null);
    const taskDetailQuery = useTaskDetails(taskDetail?.id, projectId);
    const localMode = workspaceCapabilities().local;

    useEffect(() => setTaskDetail(null), [projectId]);

    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController()) => {
        const previous = generationRequestsRef.current.get(targetNodeId);
        if (previous?.controller !== controller) previous?.controller.abort();
        generationRequestsRef.current.set(targetNodeId, { targetNodeId, originNodeId, runningNodeId: runningId, controller });
        return controller;
    }, []);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController) => {
        const request = generationRequestsRef.current.get(targetNodeId);
        if (request?.controller === controller) generationRequestsRef.current.delete(targetNodeId);
    }, []);

    const bindGenerationTask = useCallback(
        (targetNodeId: string, task: GenerationTask) => {
            if (projectIdRef.current !== projectId) return;
            const current = task.type === "canvas_image" || nodesRef.current.some((node) => node.id === targetNodeId)
                ? nodesRef.current
                : useCanvasStore.getState().openProject(projectId)?.nodes ?? nodesRef.current;
            const next = canvasGenerationTaskNodes(current, targetNodeId, task);
            if (next === current) return;
            // 成功终态可能在同一轮到达；消费结果前就要让保存器看见 taskId。
            useCanvasStore.getState().updateProject(projectId, { nodes: next });
            nodesRef.current = next;
            setNodes(next);
        },
        [nodesRef, projectId, setNodes],
    );

    const saveGeneratedAsset = useCallback(
        async (node: CanvasNodeData, taskId: string, signal?: AbortSignal) => {
            const result = await retryCanvasAssetSyncAfterRateLimit(() => ensureCanvasNodeAsset({ canvasId: projectId, domainProjectId, node, source: "canvas-generation", taskId, signal }), { signal });
            setNodes((current) => current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, assetId: result.assetId } } : item)));
            if (domainProjectId) await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.project(domainProjectId) });
        },
        [domainProjectId, projectId, queryClient, setNodes],
    );

    const applyGenerationTaskResult = useCallback(
        async (nodeId: string, task: GenerationTask) => {
            const capturedScope = captureUserScope();
            const capturedCanvasId = projectId;
            const controller = consumerControllerRef.current;
            const isCurrentCanvas = () => projectIdRef.current === capturedCanvasId && !controller.signal.aborted && userScopeMatches(capturedScope);
            if (!isCurrentCanvas()) throw new DOMException("The canvas operation was abandoned", "AbortError");
            if (task.status !== "succeeded") {
                if (generationTaskCanReloadResource(task) && isCurrentCanvas()) {
                    setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, resourceReloadAvailable: true } } : node)));
                }
                throw new Error(task.error || (task.status === "cancelled" ? "任务已取消" : "任务失败"));
            }
            try {
                await bindBackendCanvasGenerationResult({
                    canvasId: capturedCanvasId,
                    nodeId,
                    task,
                    outputIndex: nodesRef.current.find((node) => node.id === nodeId)?.metadata?.taskOutputIndex ?? 0,
                    signal: controller.signal,
                    isCurrent: isCurrentCanvas,
                    nodesRef,
                    setNodes,
                });
                if (!isCurrentCanvas()) throw new DOMException("The canvas operation was abandoned", "AbortError");
            } catch (error) {
                if (error instanceof Error && error.name === "AbortError") throw error;
                if (isUserScopeAbandonedError(error)) throw error;
                throw error instanceof CanvasGenerationDurableAckError || error instanceof CanvasGenerationMaterializationError || error instanceof CanvasGenerationOutputMissingError ? error : new CanvasGenerationDurableAckError(error);
            }
        },
        [nodesRef, projectId, setNodes],
    );

    const retrieveTaskResult = useCallback(async (task: GenerationTask) => {
        if (retrievalRef.current) return;
        const retrieval = {};
        retrievalRef.current = retrieval;
        const signal = consumerControllerRef.current.signal;
        const expectedScope = captureUserScope();
        const isCurrent = () => !signal.aborted && projectIdRef.current === projectId && userScopeMatches(expectedScope);
        setRetrievingTaskId(task.id);
        try {
            const result = await queryFailedGenerationProviderTask(task.id, expectedScope, signal);
            if (!isCurrent()) return;
            await queryClient.cancelQueries({ queryKey: QUERY_KEYS.taskDetails(projectId, task.id) });
            if (!isCurrent()) return;
            queryClient.setQueryData(QUERY_KEYS.taskDetails(projectId, task.id), (current: { task: GenerationTask; logs: unknown[] } | undefined) => ({ task: result.task, logs: current?.logs ?? [] }));
            const targets = nodesRef.current.filter((item) => item.metadata?.taskId === task.id);
            for (const node of targets) bindGenerationTask(node.id, result.task);
            if (result.recovered) {
                if (!targets.length) message.info("原任务作品已取回，请在生成历史中查看");
                let bindingError: unknown;
                for (const node of targets) {
                    if (!isCurrent()) return;
                    if (nodesRef.current.find((item) => item.id === node.id)?.metadata?.taskId !== task.id) continue;
                    try {
                        await applyGenerationTaskResult(node.id, result.task);
                    } catch (error) {
                        if (!isCurrent()) return;
                        const failure = canvasTaskFailureMetadata(result.task, node.metadata, error);
                        setNodes((current) => current.map((item) => item.id === node.id && item.metadata?.taskId === task.id ? { ...item, metadata: { ...item.metadata, ...failure, status: NODE_STATUS_ERROR } } : item));
                        bindingError ??= error;
                    }
                }
                if (bindingError && isCurrent()) message.error(getErrorMessage(bindingError, "原任务作品已取回，部分结果未放回画布"));
            } else {
                message.info(result.task.stage === "provider_failed" ? "原任务已确认失败，详情可在日志中查看" : "原任务仍在处理中，请稍后再取回结果");
            }
            void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.taskDetails(projectId, task.id) });
        } catch (error) {
            if (isCurrent()) message.error(getErrorMessage(error, "暂时无法取回结果，请稍后再试"));
        } finally {
            if (retrievalRef.current === retrieval) {
                retrievalRef.current = null;
                setRetrievingTaskId(null);
            }
        }
    }, [applyGenerationTaskResult, bindGenerationTask, message, nodesRef, projectId, queryClient, setNodes]);

    const openNodeTaskDetails = useCallback(async (node: CanvasNodeData) => {
        const source = canvasNodeDetailsSource(node);
        if (!source) return;
        if (source.kind === "failure") {
            const explanation = canvasNodeFailureExplanation(node);
            const title = node.metadata?.generationSubmissionState === "rejected" ? `上次提交失败 · ${explanation.short}` : explanation.short;
            modal.error({ title, content: explanation.message, centered: true, okText: "知道了" });
            return;
        }
        if (source.kind === "task") {
            setTaskDetail({
                id: source.taskId,
                type: node.metadata?.taskType || "",
                status: (node.metadata?.taskStatus as GenerationTask["status"]) || "running",
                stage: node.metadata?.taskStage,
                progress: node.metadata?.taskProgress,
                prompt: node.metadata?.prompt || "",
                attempts: 1,
                createdAt: node.metadata?.taskCreatedAt || new Date().toISOString(),
                updatedAt: node.metadata?.taskUpdatedAt || new Date().toISOString(),
            });
            return;
        }
        const { operationId } = source;
        const signal = consumerControllerRef.current.signal;
        const expectedScope = captureUserScope();
        const isCurrent = () => !signal.aborted && projectIdRef.current === projectId && userScopeMatches(expectedScope);
        try {
            const task = await findGenerationTaskByOperation(operationId, projectId, signal);
            if (!isCurrent()) return;
            const current = nodesRef.current.find(item => item.id === node.id);
            if (current?.metadata?.taskClientOperationId !== operationId || current.metadata.taskId || current.metadata.generationSubmissionState === "rejected") return;
            if (!task || generationTaskNodeId(task) !== node.id) {
                message.info("尚未查到原任务，请稍后查询。");
                return;
            }
            bindGenerationTask(node.id, task);
            setTaskDetail(task);
            if (task.status === "succeeded") await applyGenerationTaskResult(node.id, task);
        } catch (error) {
            if (isCurrent()) message.error(getErrorMessage(error, "暂时无法查询原任务"));
        }
    }, [applyGenerationTaskResult, bindGenerationTask, message, modal, nodesRef, projectId]);

    const retrieveNodeProviderResult = useCallback(async (node: CanvasNodeData) => {
        const taskId = node.metadata?.taskId;
        if (!taskId || retrievalRef.current) return;
        const signal = consumerControllerRef.current.signal;
        const expectedScope = captureUserScope();
        try {
            const task = await queryGenerationTask(taskId, { signal, expectedScope });
            if (signal.aborted || projectIdRef.current !== projectId || !userScopeMatches(expectedScope) || nodesRef.current.find(item => item.id === node.id)?.metadata?.taskId !== taskId) return;
            bindGenerationTask(node.id, task);
            if (canRetrieveProviderResult(task)) await retrieveTaskResult(task);
            else if (task.status === "succeeded") await applyGenerationTaskResult(node.id, task);
            else setTaskDetail(task);
        } catch (error) {
            if (!signal.aborted && userScopeMatches(expectedScope)) message.error(getErrorMessage(error, "暂时无法取回结果"));
        }
    }, [applyGenerationTaskResult, bindGenerationTask, message, nodesRef, projectId, retrieveTaskResult]);

    const observeSubscribedGenerationTask = useCallback(
        (taskId: string, signal: AbortSignal, onUpdate?: (task: GenerationTask) => void) =>
            new Promise<GenerationTask>((resolve, reject) => {
                let unsubscribe: (() => void) | undefined;
                let settled = false;
                const cleanup = () => {
                    signal.removeEventListener("abort", onAbort);
                    unsubscribe?.();
                };
                const onAbort = () => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(new DOMException("Aborted", "AbortError"));
                };
                const onTask = (task: GenerationTask) => {
                    if (settled) return;
                    onUpdate?.(task);
                    if (task.status !== "succeeded" && task.status !== "failed" && task.status !== "cancelled") return;
                    settled = true;
                    cleanup();
                    resolve(task);
                };
                if (signal.aborted) return onAbort();
                signal.addEventListener("abort", onAbort, { once: true });
                unsubscribe = subscribeCanvasGenerationRecoveryTasks([taskId], onTask);
                if (settled) unsubscribe();
            }),
        [],
    );

    const recoverInterruptedGenerationTasks = useCallback(
        async (startedProjectId: string, signal: AbortSignal, isCurrentProject: () => boolean) => {
            if (!isCurrentProject()) return;
            const recoveryNodes = nodesRef.current.filter((node) => {
                if (node.metadata?.generationErrorCode === "result_target_unavailable") return false;
                const pendingAgentContinuation = node.metadata?.agentGenerationContinuation?.status === "pending";
                const aggregateBatchRoot = node.metadata?.isBatchRoot && node.metadata.batchChildIds?.length && !node.metadata.taskId;
                if (aggregateBatchRoot && !pendingAgentContinuation) return false;
                return pendingAgentContinuation || ["submitting", "unknown"].includes(node.metadata?.generationSubmissionState || "") || node.metadata?.status === NODE_STATUS_LOADING || node.metadata?.errorDetails === "页面刷新后生成已中断，请重新生成。" || Boolean(node.metadata?.taskId && (node.metadata.status !== NODE_STATUS_SUCCESS || (node.metadata.taskStatus === "succeeded" && !node.metadata.content && !node.metadata.storageKey)));
            });
            const needsDiscovery = recoveryNodes.some((node) => !node.metadata?.taskId && !node.metadata?.agentGenerationContinuation?.taskId);
            const projectTasks = needsDiscovery && !localMode
                ? (
                      await listGenerationTasks(100, { projectId: startedProjectId }, undefined, signal).catch((error) => {
                          if (!isCurrentProject()) throw error;
                          return [];
                      })
                  ).filter((task) => task.projectId === startedProjectId && task.type.startsWith("canvas_"))
                : [];
            if (!isCurrentProject()) return;
            await Promise.all(
                recoveryNodes.map(async (node) => {
                    let discoveredTask = projectTasks.find((task) => generationTaskNodeId(task) === node.id);
                    if (!node.metadata?.taskId && node.metadata?.taskClientOperationId) {
                        try {
                            discoveredTask = await findGenerationTaskByOperation(node.metadata.taskClientOperationId, startedProjectId, signal);
                            if (discoveredTask && generationTaskNodeId(discoveredTask) !== node.id) discoveredTask = undefined;
                        } catch {
                            // A failed lookup cannot prove that the paid submission was rejected.
                        }
                    }
                    const taskId = node.metadata?.taskId || node.metadata?.agentGenerationContinuation?.taskId || discoveredTask?.id;
                    if (!taskId) {
                        if (!isCurrentProject()) return;
                        setNodes((current) =>
                            isCurrentProject() ? current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, ...(item.metadata?.taskClientOperationId ? { generationSubmissionState: "unknown" as const, taskStage: "提交结果待确认", errorDetails: "尚未查到上次提交的任务，请稍后重新打开画布查询，暂勿重新生成" } : { errorDetails: "页面刷新后找不到对应任务，请重新生成。" }) } } : item)) : current,
                        );
                        return;
                    }
                    if (recoveringTaskIdsRef.current.has(taskId)) return;
                    recoveringTaskIdsRef.current.add(taskId);
                    const continuationOnly = !node.metadata?.taskId && node.metadata?.agentGenerationContinuation?.taskId === taskId && !discoveredTask;
                    try {
                        const completed = await observeSubscribedGenerationTask(taskId, signal, (task) => {
                            if (isCurrentProject() && !continuationOnly) bindGenerationTask(node.id, task);
                        });
                        if (!isCurrentProject()) return;
                        await recoverCanvasGenerationTaskNode({
                            projectId: startedProjectId,
                            node,
                            completed,
                            continuationOnly,
                            nodesRef,
                            setNodes,
                            applyGenerationTaskResult,
                            signal,
                            isCurrentProject,
                        });
                    } catch (error) {
                        if (!isCurrentProject() || (error instanceof Error && error.name === "AbortError")) return;
                        const currentMetadata = nodesRef.current.find((item) => item.id === node.id)?.metadata || node.metadata;
                        const failure = generationFailureMetadata(error, currentMetadata?.prompt || "", currentMetadata?.references || []);
                        if (failure.failedInputFingerprint && currentMetadata?.failedInputFingerprint) {
                            failure.failedInputFingerprint = currentMetadata.failedInputFingerprint;
                            failure.failedPromptFingerprint = currentMetadata.failedPromptFingerprint;
                        }
                        setNodes((current) =>
                            isCurrentProject()
                                ? current.map((item) =>
                                      item.id === node.id
                                          ? {
                                                ...item,
                                                metadata: {
                                                    ...item.metadata,
                                                    status: continuationOnly ? item.metadata?.status : NODE_STATUS_ERROR,
                                                    ...(continuationOnly ? {} : failure),
                                                    ...(item.metadata?.agentGenerationContinuation?.status === "pending"
                                                        ? {
                                                              agentGenerationContinuation: { ...item.metadata.agentGenerationContinuation, status: "failed" as const },
                                                          }
                                                        : {}),
                                                },
                                            }
                                          : item,
                                  )
                                : current,
                        );
                    } finally {
                        recoveringTaskIdsRef.current.delete(taskId);
                    }
                }),
            );
            if (!isCurrentProject()) return;
            setNodes((current) =>
                isCurrentProject()
                    ? current.map((node) => {
                          if (!node.metadata?.isBatchRoot || !node.metadata.batchChildIds?.length || node.metadata.taskId) return node;
                          const children = node.metadata.batchChildIds.map((id) => current.find((item) => item.id === id)).filter(Boolean) as CanvasNodeData[];
                          const primary = children.find((item) => item.id === node.metadata?.primaryImageId && item.metadata?.content) || children.find((item) => item.metadata?.content);
                          const loading = children.some((item) => item.metadata?.status === NODE_STATUS_LOADING);
                          const failed = children.find((item) => item.metadata?.status === NODE_STATUS_ERROR);
                          const nextMetadata: NonNullable<CanvasNodeData["metadata"]> = {
                              ...node.metadata,
                              ...(primary
                                  ? {
                                        content: primary.metadata?.content,
                                        storageKey: primary.metadata?.storageKey,
                                        mimeType: primary.metadata?.mimeType,
                                        bytes: primary.metadata?.bytes,
                                        naturalWidth: primary.metadata?.naturalWidth,
                                        naturalHeight: primary.metadata?.naturalHeight,
                                        primaryImageId: primary.id,
                                    }
                                  : {
                                        content: undefined,
                                        storageKey: undefined,
                                        mimeType: undefined,
                                        bytes: undefined,
                                        naturalWidth: undefined,
                                        naturalHeight: undefined,
                                        primaryImageId: undefined,
                                    }),
                              status: primary ? NODE_STATUS_SUCCESS : loading ? NODE_STATUS_LOADING : NODE_STATUS_ERROR,
                              errorDetails: primary ? undefined : failed?.metadata?.errorDetails || "全部图片生成失败",
                          };
                          const nextNode: CanvasNodeData = { ...node, metadata: nextMetadata };
                          const primaryResourceId = primary ? canvasNodeResourceId(primary) : "";
                          const rootResourceId = canvasNodeResourceId(nextNode);
                          if (primary?.metadata?.assetId && primaryResourceId && rootResourceId && primaryResourceId === rootResourceId) {
                              nextMetadata.assetId = primary.metadata.assetId;
                          } else {
                              delete nextMetadata.assetId;
                          }
                          return nextNode;
                      })
                    : current,
            );
        },
        [applyGenerationTaskResult, bindGenerationTask, localMode, nodesRef, observeSubscribedGenerationTask, setNodes],
    );

    useEffect(() => {
        const coordinator = recoveryCoordinatorRef.current!;
        if (!projectLoaded) {
            void coordinator.abortAndDrain();
            return;
        }
        void coordinator
            .switchProject(projectId, async (context) => {
                recoveringTaskIdsRef.current.clear();
                consumerControllerRef.current = context.controller;
                await runGenerationConsumer(context.signal, async (signal) => recoverInterruptedGenerationTasks(context.projectId, signal, () => !signal.aborted && context.isCurrentProject()));
            })
            .catch((error) => {
                if (!(error instanceof Error && error.name === "AbortError")) throw error;
            });
        return () => {
            void coordinator.abortAndDrain();
        };
    }, [projectId, projectLoaded, recoverInterruptedGenerationTasks]);

    // 本地任务同样持久化在任务表中，优先由上面的任务恢复流程按 taskId 对账。
    // 这里只把没有持久任务身份的孤立 loading 快照标记为中断，避免覆盖已完成任务。
    useEffect(() => {
        if (!projectLoaded || !localMode) return;
        setNodes((current) => {
            let changed = false;
            const next = current.map((node) => {
                const metadata = node.metadata;
                if (!metadata || metadata.status !== NODE_STATUS_LOADING || metadata.content || metadata.taskId || metadata.taskClientOperationId || metadata.agentGenerationContinuation?.status === "pending" || generationRequestsRef.current.has(node.id)) return node;
                changed = true;
                return {
                    ...node,
                    metadata: {
                        ...metadata,
                        status: NODE_STATUS_ERROR,
                        taskStatus: "failed" as const,
                        taskStage: undefined,
                        taskUpdatedAt: new Date().toISOString(),
                        errorDetails: "页面刷新后本地生成已中断，请重新生成。",
                    },
                };
            });
            return changed ? next : current;
        });
    }, [localMode, projectLoaded, setNodes]);

    useEffect(
        () => () => {
            void recoveryCoordinatorRef.current?.abortAndDrain();
            consumerControllerRef.current.abort();
            generationRequestsRef.current.forEach((request) => request.controller.abort());
            generationRequestsRef.current.clear();
        },
        [projectId],
    );

    useEffect(() => {
        if (!projectLoaded || localMode) return;
        nodes.forEach((node) => {
            const taskId = node.metadata?.taskId;
            if (!taskId || !node.metadata?.content || node.metadata.status !== NODE_STATUS_SUCCESS || (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio)) return;
            const saveKey = `${taskId}:${node.id}:${domainProjectId || "personal"}`;
            if (autoSavedTaskIdsRef.current.has(saveKey)) return;
            autoSavedTaskIdsRef.current.add(saveKey);
            void runGenerationConsumer(consumerControllerRef.current.signal, async (signal) => {
                await saveGeneratedAsset(node, taskId, signal);
            }).catch((error) => {
                autoSavedTaskIdsRef.current.delete(saveKey);
                if (error instanceof Error && error.name === "AbortError") return;
                message.warning({
                    key: `canvas-asset-sync:${projectId}`,
                    content: `生成结果已保留，但作品资产同步失败：${getErrorMessage(error, "同步失败")}`,
                    duration: 4,
                });
            });
        });
    }, [domainProjectId, localMode, message, nodes, projectId, projectLoaded, saveGeneratedAsset]);

    return {
        applyGenerationTaskResult,
        bindGenerationTask,
        finishGenerationRequest,
        openNodeTaskDetails,
        retrieveTaskResult,
        retrieveNodeProviderResult,
        retrievingTaskId,
        runningNodeId,
        setRunningNodeId,
        setTaskDetail,
        startGenerationRequest,
        taskDetail: taskDetail ? taskDetailQuery.data?.task ?? taskDetail : null,
        taskDetailLoading: taskDetailQuery.isLoading,
        taskDetailError: taskDetailQuery.isError,
        taskDetailLogs: taskDetailQuery.data?.logs ?? [],
    };
}
