import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { App } from "antd";
import copyToClipboard from "copy-to-clipboard";
import { nanoid } from "nanoid";

import { NODE_DEFAULT_SIZE } from "@/constants/canvas-nodes";
import { FOLDER_COLLAPSED_HEIGHT, FOLDER_COLLAPSED_WIDTH, applyFrameDrop, fitFrameToChildren, getFrameChildIds, getFrameChildren, isCanvasGroup, isFrameNode, isNodeHiddenByCollapsedFrame, withFrameParent } from "@/lib/canvas/canvas-frame";
import { applyCanvasArrangement, layoutCanvasAuto, layoutCanvasNodes, layoutCanvasSelection, nextCanvasVersionLabel, spreadCanvasNodes, type CanvasArrangementMode, type CanvasArrangementSpacing } from "@/lib/canvas/canvas-layout";
import { getCanvasNodesBounds, type CanvasBounds } from "@/lib/canvas/canvas-viewport";
import { applyCanvasConnectionPromptSync } from "@/lib/canvas/canvas-resource-references";
import { createCanvasNode, isHiddenBatchChild, removeCanvasNodes } from "@/lib/canvas/canvas-project-domain";
import { isolateCopiedNodeMetadata, nextCopiedNodeTitle } from "@/lib/canvas/canvas-node-copy";
import { withoutRetiredDirectorNodes } from "@/lib/canvas/retired-canvas-nodes";
import { preferredMediaGeneratorMetadata } from "@/lib/canvas/canvas-generation-config";
import { CANVAS_NODE_GAP, findVisibleNodePosition } from "@/lib/canvas/canvas-generation-layout";
import { requestCanvasNodeTextEdit } from "@/lib/canvas/canvas-text-edit-intent";
import { canOpenCanvasNodePromptPanel } from "@/lib/canvas/canvas-node-semantics";
import { disconnectStoryboardEdge } from "@/lib/canvas/canvas-storyboard-materializer";
import { getCanvasNodeCreationDisabledReason } from "@/lib/canvas/canvas-feature-availability";
import { CanvasNodeType, type CanvasConnection, type CanvasFolderStyle, type CanvasFolderTheme, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeTypeId, type ContextMenuState, type Position } from "@/types/canvas";
import { cloneCanvasDrawing } from "@/lib/canvas/canvas-drawing-storage";
import type { CanvasDrawingEngine } from "@/lib/canvas/canvas-drawing-engine";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { workflowProviderPluginEnabled } from "@/lib/plugins/builtin/workflows";
import { usePluginStore } from "@/stores/use-plugin-store";
import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { cancelGenerationTask } from "@/services/api/task-center";
import { canvasTaskConfirmation } from "./canvas-task-confirmation";
import { subscribeUserScope } from "@/lib/user-scope";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { STORAGE_KEYS } from "@/constants/storage-keys";

type CanvasClipboard = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

const CANVAS_NODES_CLIPBOARD_PREFIX = "vetra-nodes:";
const CANVAS_NODES_JSON_CLIPBOARD_PREFIX = "vetra-nodes-json:";

type UseCanvasNodeOperationsOptions = {
    projectId: string;
    getCanvasView?: () => CanvasBounds;
    revealNewNodes?: (nodes: CanvasNodeData[]) => void;
    fitArrangement?: (nodes: CanvasNodeData[]) => void;
    defaultDrawingEngine: CanvasDrawingEngine;
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    selectedNodeIdsRef: { current: Set<string> };
    getCanvasCenter: () => Position;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    onNodesDeleted: (removedIds: Set<string>, nextNodes: CanvasNodeData[], removedNodes: CanvasNodeData[]) => void;
};

export function useCanvasNodeOperations({
    projectId,
    getCanvasView,
    revealNewNodes,
    fitArrangement,
    defaultDrawingEngine,
    nodesRef,
    connectionsRef,
    selectedNodeIdsRef,
    getCanvasCenter,
    setNodes,
    setConnections,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setContextMenu,
    setDialogNodeId,
    onNodesDeleted,
}: UseCanvasNodeOperationsOptions) {
    const { message, modal } = App.useApp();
    const deletionContext = useRef({ projectId });
    if (deletionContext.current.projectId !== projectId) deletionContext.current = { projectId };
    const mounted = useRef(true);
    const deleteConfirmation = useRef<{ destroy?: () => void } | null>(null);
    useLayoutEffect(() => {
        mounted.current = true;
        const dismiss = () => {
            const pending = deleteConfirmation.current;
            deleteConfirmation.current = null;
            pending?.destroy?.();
        };
        const unsubscribe = subscribeUserScope(dismiss);
        return () => {
            mounted.current = false;
            unsubscribe();
            dismiss();
        };
    }, [projectId]);
    const effectiveConfig = useEffectiveConfig();
    const runtimeStatuses = usePluginStore((state) => state.runtimeStatuses);
    const clipboardRef = useRef<CanvasClipboard | null>(null);
    const preferCopiedNodesRef = useRef(false);
    const markerWritePendingRef = useRef(false);
    const markerWriteSequenceRef = useRef(0);
    const internalMarkerWriteRef = useRef(false);
    const [hasCopiedNodes, setHasCopiedNodes] = useState(false);

    const releaseCopiedNodesPastePriority = useCallback(() => {
        if (internalMarkerWriteRef.current) return;
        markerWriteSequenceRef.current += 1;
        markerWritePendingRef.current = false;
        preferCopiedNodesRef.current = false;
    }, []);

    const shouldPreferCopiedNodes = useCallback(() => markerWritePendingRef.current || preferCopiedNodesRef.current, []);

    useEffect(() => {
        window.addEventListener("copy", releaseCopiedNodesPastePriority);
        window.addEventListener("cut", releaseCopiedNodesPastePriority);
        window.addEventListener("blur", releaseCopiedNodesPastePriority);
        return () => {
            window.removeEventListener("copy", releaseCopiedNodesPastePriority);
            window.removeEventListener("cut", releaseCopiedNodesPastePriority);
            window.removeEventListener("blur", releaseCopiedNodesPastePriority);
        };
    }, [releaseCopiedNodesPastePriority]);

    const commitNodes = useCallback((nextNodes: CanvasNodeData[]) => {
        nodesRef.current = nextNodes;
        setNodes(nextNodes);
    }, [nodesRef, setNodes]);

    const commitConnections = useCallback((nextConnections: CanvasConnection[]) => {
        connectionsRef.current = nextConnections;
        setConnections(nextConnections);
    }, [connectionsRef, setConnections]);

    const cloneDrawingForNode = useCallback((source: CanvasNodeData, target: CanvasNodeData, failureMessage: string) => {
        const sourceDrawingId = source.metadata?.drawingId;
        const targetDrawingId = target.metadata?.drawingId;
        if (!projectId || !sourceDrawingId || !targetDrawingId) return;
        void cloneCanvasDrawing(projectId, sourceDrawingId, targetDrawingId).then((saved) => {
            if (!saved) {
                if (source.metadata?.drawingShapeCount) message.warning("原绘图内容未在本机找到，已创建空白副本");
                return;
            }
            // 克隆落盘后提升修订号，确保已经挂载的新卡片重新读取派生预览。
            commitNodes(nodesRef.current.map((node) => node.id === target.id ? {
                ...node,
                metadata: {
                    ...node.metadata,
                    drawingEngine: saved.engine,
                    drawingRevision: saved.revision,
                    drawingUpdatedAt: saved.updatedAt,
                    drawingShapeCount: saved.shapeCount,
                    drawingPageCount: saved.pageCount,
                },
            } : node));
        }).catch(() => message.error(failureMessage));
    }, [commitNodes, message, nodesRef, projectId]);

    const selectNodes = useCallback((ids: Set<string>) => {
        selectedNodeIdsRef.current = ids;
        setSelectedNodeIds(ids);
        setSelectedConnectionId(null);
    }, [selectedNodeIdsRef, setSelectedConnectionId, setSelectedNodeIds]);

    const placeNode = useCallback((node: CanvasNodeData, position?: Position) => {
        if (!position) node.position = findVisibleNodePosition(nodesRef.current, node.position, node, getCanvasView?.());
        commitNodes([...nodesRef.current, node]);
        selectNodes(new Set([node.id]));
        revealNewNodes?.([node]);
    }, [commitNodes, getCanvasView, nodesRef, revealNewNodes, selectNodes]);

    const addCharacterNode = useCallback((title: string, metadata: CanvasNodeMetadata, position?: Position) => {
        const center = position || getCanvasCenter();
        const node = createCanvasNode(CanvasNodeType.Text, center, metadata);
        node.title = title;
        node.width = 320;
        node.height = 260;
        node.position = { x: center.x - node.width / 2, y: center.y - node.height / 2 };
        placeNode(node, position);
        setDialogNodeId(null);
    }, [getCanvasCenter, placeNode, setDialogNodeId]);

    const createNode = useCallback((type: CanvasNodeTypeId, position?: Position, workflowProvider?: "runninghub") => {
        const disabledReason = getCanvasNodeCreationDisabledReason(type);
        if (disabledReason) {
            message.info(disabledReason);
            return;
        }
        const selectedWorkflowProvider = type === CanvasNodeType.Config
            ? workflowProvider || (workflowProviderPluginEnabled(runtimeStatuses, "runninghub") ? "runninghub" : undefined)
            : undefined;
        if (selectedWorkflowProvider && !workflowProviderPluginEnabled(runtimeStatuses, selectedWorkflowProvider)) {
            message.error("RunningHub 工作流插件未启用");
            return;
        }
        const workflowTitle = type === CanvasNodeType.Config && selectedWorkflowProvider === "runninghub" ? "RunningHub 工作流" : undefined;
        const metadata: CanvasNodeMetadata | undefined = type === CanvasNodeType.Drawing
            ? { drawingEngine: defaultDrawingEngine }
            : type === CanvasNodeType.Config
                ? { generationMode: "image", workflowProvider: selectedWorkflowProvider || "model" }
                : type === CanvasNodeType.Image || type === CanvasNodeType.Video || type === CanvasNodeType.Audio
                    ? preferredMediaGeneratorMetadata(effectiveConfig, type === CanvasNodeType.Image ? "image" : type === CanvasNodeType.Video ? "video" : "audio")
                : undefined;
        const node = createCanvasNode(type, position || getCanvasCenter(), metadata);
        if (type === CanvasNodeType.Text) {
            const nextNumber = nodesRef.current.filter((item) => item.type === CanvasNodeType.Text).length + 1;
            node.title = `文本节点 ${nextNumber}`;
        }
        if (type === CanvasNodeType.Image || type === CanvasNodeType.Video || type === CanvasNodeType.Audio) {
            const nextNumber = nodesRef.current.filter((item) => item.type === type).length + 1;
            const label = type === CanvasNodeType.Image ? "图片节点" : type === CanvasNodeType.Video ? "视频节点" : "音频节点";
            node.title = `${label} ${nextNumber}`;
        }
        if (type === CanvasNodeType.MediaConversion) node.title = "智能剪辑";
        if (workflowTitle) node.title = workflowTitle;
        if (type === CanvasNodeType.Text) requestCanvasNodeTextEdit(node.id);
        placeNode(node, position);
        if (type === CanvasNodeType.Markdown) {
            setDialogNodeId(null);
            return;
        }
        if (type !== CanvasNodeType.Text && type !== CanvasNodeType.BatchTable && type !== CanvasNodeType.Frame && type !== CanvasNodeType.Drawing && type !== CanvasNodeType.MediaConversion) setDialogNodeId(node.id);
    }, [defaultDrawingEngine, effectiveConfig, getCanvasCenter, message, nodesRef, placeNode, runtimeStatuses, setDialogNodeId]);

    const createFolder = useCallback((position?: Position, linked?: { id: string; projectId: string; title: string; style: CanvasFolderStyle; theme: CanvasFolderTheme; createdAt: string }) => {
        const center = position || getCanvasCenter();
        const folder = createCanvasNode(CanvasNodeType.Frame, center, {
            frame: {
                collapsed: true,
                expandedWidth: NODE_DEFAULT_SIZE[CanvasNodeType.Frame].width,
                expandedHeight: NODE_DEFAULT_SIZE[CanvasNodeType.Frame].height,
            },
            folder: {
                style: linked?.style || "glass",
                theme: linked?.theme || "aurora",
                createdAt: linked?.createdAt || new Date().toISOString(),
                assetFolderId: linked?.id,
                projectId: linked?.projectId,
            },
        });
        folder.title = linked?.title || "我的文件";
        folder.width = FOLDER_COLLAPSED_WIDTH;
        folder.height = FOLDER_COLLAPSED_HEIGHT;
        folder.position = { x: center.x - folder.width / 2, y: center.y - folder.height / 2 };
        placeNode(folder, position);
    }, [getCanvasCenter, placeNode]);

    const arrangeSelectedNodes = useCallback((mode: CanvasArrangementMode, spacing: CanvasArrangementSpacing = "standard") => {
        const current = nodesRef.current;
        const ids = selectedNodeIdsRef.current;
        const group = ids.size === 1 ? current.find((node) => ids.has(node.id) && isCanvasGroup(node)) : undefined;
        const selected = current.filter((node) => {
            if (group) return node.parentId === group.id && !isHiddenBatchChild(node, current);
            return ids.has(node.id) && !(node.parentId && ids.has(node.parentId)) && !isNodeHiddenByCollapsedFrame(node, current) && !isHiddenBatchChild(node, current);
        });
        if (selected.length < 2) return message.info("请至少选择两个可排列节点");
        const targets = new Set(selected.map((node) => node.id));
        const parents = new Set(selected.map((node) => node.parentId));
        if (current.some((node) => node.metadata?.locked && (targets.has(node.id) || parents.has(node.id) || (node.parentId && targets.has(node.parentId))))) {
            return message.info("请先解锁需要排列的节点或分组");
        }
        const positions = layoutCanvasSelection(selected, connectionsRef.current, mode, spacing, group);
        commitNodes(applyCanvasArrangement(current, positions, group));
    }, [commitNodes, connectionsRef, message, nodesRef, selectedNodeIdsRef]);

    const autoArrangeCanvasNodes = useCallback((scope: "all" | "selection" | string[] = selectedNodeIdsRef.current.size ? "selection" : "all") => {
        const currentNodes = nodesRef.current;
        const selectedIds = Array.isArray(scope) ? new Set(scope) : selectedNodeIdsRef.current;
        const locked = new Set<string>();
        for (const node of currentNodes) {
            if (!node.metadata?.locked) continue;
            locked.add(node.id);
            if (node.parentId) locked.add(node.parentId);
        }
        const roots = scope === "all" ? [] : currentNodes.filter(node => selectedIds.has(node.id) && !(node.parentId && selectedIds.has(node.parentId)));
        const group = roots.length === 1 && isCanvasGroup(roots[0]) && !roots[0].metadata?.frame?.collapsed ? roots[0] : undefined;
        const candidates = currentNodes.filter((node) => {
            if (locked.has(node.id) || (node.parentId && locked.has(node.parentId)) || isHiddenBatchChild(node, currentNodes)) return false;
            if (group) return node.parentId === group.id && (!Array.isArray(scope) || selectedIds.has(node.id));
            if (scope === "all") return !node.parentId;
            if (node.parentId && (selectedIds.has(node.parentId) || isNodeHiddenByCollapsedFrame(node, currentNodes))) return false;
            return selectedIds.has(node.id);
        });
        if (candidates.length < 2) {
            message.info("当前范围至少需要两个可整理节点");
            return;
        }

        const positions = layoutCanvasAuto(candidates, connectionsRef.current, { view: getCanvasView?.(), group, allNodes: currentNodes });
        commitNodes(applyCanvasArrangement(currentNodes, positions, group));
    }, [commitNodes, connectionsRef, getCanvasView, message, nodesRef, selectedNodeIdsRef]);

    const spreadSelectedNodes = useCallback(() => {
        const currentNodes = nodesRef.current;
        const selected = currentNodes.filter((node) => selectedNodeIdsRef.current.has(node.id) && !node.metadata?.locked && !isFrameNode(node) && !isHiddenBatchChild(node, currentNodes));
        if (selected.length < 2) {
            message.info("请至少选择两个可整理节点");
            return;
        }
        const positions = spreadCanvasNodes(selected);
        if (!positions.size) return;
        commitNodes(applyCanvasArrangement(currentNodes, positions));
    }, [commitNodes, message, nodesRef, selectedNodeIdsRef]);

    const createGroup = useCallback(() => {
        const current = nodesRef.current;
        const ids = selectedNodeIdsRef.current;
        const members = current.filter((node) => ids.has(node.id));
        if (members.length < 2 || members.some((node) => isFrameNode(node) || node.parentId || node.metadata?.locked)) {
            return message.info("请选择至少两个未锁定且未分组的节点");
        }
        const frame = createCanvasNode(CanvasNodeType.Frame, members[0].position);
        const titles = new Set(current.filter(isFrameNode).map((node) => node.title));
        let number = 1;
        while (titles.has(`分组 ${number}`)) number++;
        frame.title = `分组 ${number}`;
        const group = fitFrameToChildren(frame, members);
        commitNodes([...current.map((node) => ids.has(node.id) ? withFrameParent(node, group) : node), group]);
        selectNodes(new Set([group.id]));
        setDialogNodeId(null);
        fitArrangement?.([group]);
    }, [commitNodes, fitArrangement, message, nodesRef, selectNodes, selectedNodeIdsRef, setDialogNodeId]);

    const detachSelectedNodes = useCallback(() => {
        const current = nodesRef.current;
        const ids = selectedNodeIdsRef.current;
        const groups = new Set(current.filter((node) => isCanvasGroup(node) && !node.metadata?.locked).map((node) => node.id));
        const members = current.filter((node) => ids.has(node.id) && node.parentId && groups.has(node.parentId) && !node.metadata?.locked);
        commitNodes(applyFrameDrop(current, new Set(members.map((node) => node.id)), null));
    }, [commitNodes, nodesRef, selectedNodeIdsRef]);

    const changeGroupBackground = useCallback((id: string, background: NonNullable<CanvasNodeMetadata["frame"]>["background"]) => {
        setNodes((current) => current.map((node) => {
            if (node.id !== id || !isCanvasGroup(node) || node.metadata?.locked) return node;
            const frame = node.metadata?.frame ?? { collapsed: false, expandedWidth: node.width, expandedHeight: node.height };
            return { ...node, metadata: { ...node.metadata, frame: { ...frame, background } } };
        }));
    }, [setNodes]);

    const fitGroup = useCallback((group: CanvasNodeData) => {
        const current = nodesRef.current;
        const fitted = fitFrameToChildren(group, getFrameChildren(group.id, current));
        commitNodes(current.map((node) => node.id === fitted.id ? fitted : node));
        fitArrangement?.([fitted]);
    }, [commitNodes, fitArrangement, nodesRef]);

    const createMediaGroup = useCallback((kind: "storyboard" | "reference_set") => {
        const current = nodesRef.current;
        const storyboard = kind === "storyboard";
        const members = current.filter((node) => selectedNodeIdsRef.current.has(node.id));
        const valid = members.every((node) => !node.parentId && !node.metadata?.locked && node.metadata?.content &&
            (node.type === CanvasNodeType.Image || (!storyboard && node.type === CanvasNodeType.Video)));
        if (members.length < 2 || !valid) {
            message.warning(storyboard ? "请至少选择两张未锁定且未分组的图片" : "请至少选择两个未锁定且未分组的图片或视频节点");
            return;
        }
        const positions = layoutCanvasNodes(members, "grid");
        const orderedIds = [...positions.keys()];
        const frame = createCanvasNode(CanvasNodeType.Frame, members[0].position, {
            workflowKind: kind,
            workflowTitle: storyboard ? "分镜组" : "引用组",
            ...(!storyboard && { referenceAssetNodeIds: orderedIds }),
        });
        frame.title = storyboard ? `分镜组 · ${members.length} 镜` : `引用组 · ${members.length} 项`;
        const indexById = new Map(orderedIds.map((id, index) => [id, index]));
        const grouped = current.map((node) => {
            const index = indexById.get(node.id);
            if (index === undefined) return node;
            const member = withFrameParent(node, frame);
            if (!storyboard) return member;
            const metadata: CanvasNodeMetadata = { ...member.metadata, workflowKind: member.metadata?.workflowKind || "shot", shotIndex: member.metadata?.shotIndex || index + 1 };
            return { ...member, metadata };
        });
        const next = applyCanvasArrangement([...grouped, frame], positions, frame, "create");
        commitNodes(next);
        selectNodes(new Set([frame.id]));
        setDialogNodeId(null);
        fitArrangement?.(next.filter((node) => node.id === frame.id));
    }, [commitNodes, fitArrangement, message, nodesRef, selectNodes, selectedNodeIdsRef, setDialogNodeId]);

    const createStoryboardGroup = useCallback(() => createMediaGroup("storyboard"), [createMediaGroup]);
    const createReferenceGroup = useCallback(() => createMediaGroup("reference_set"), [createMediaGroup]);

    const toggleNodeLocked = useCallback((nodeId: string) => {
        const target = nodesRef.current.find((node) => node.id === nodeId);
        if (!target) return;
        const locked = !target.metadata?.locked;
        commitNodes(nodesRef.current.map((node) => node.id === nodeId ? { ...node, metadata: { ...node.metadata, locked } } : node));
    }, [commitNodes, message, nodesRef]);

    const removeNodes = useCallback((ids: Set<string>) => {
        if (!ids.size) return;
        const previousNodes = nodesRef.current;
        const previousConnections = connectionsRef.current;
        const result = removeCanvasNodes(previousNodes, ids);
        const removedNodes = previousNodes.filter((node) => result.removedIds.has(node.id));
        const nextConnections = previousConnections.filter((connection) => !result.removedIds.has(connection.fromNodeId) && !result.removedIds.has(connection.toNodeId));
        const nextNodes = applyCanvasConnectionPromptSync(previousNodes, previousConnections, result.nodes, nextConnections);
        commitNodes(nextNodes);
        commitConnections(nextConnections);
        selectNodes(new Set());
        onNodesDeleted(result.removedIds, nextNodes, removedNodes);
    }, [commitConnections, commitNodes, connectionsRef, nodesRef, onNodesDeleted, selectNodes]);

    const deleteNodes = useCallback((ids: Set<string>) => {
        if (!ids.size || deleteConfirmation.current || !mounted.current) return;
        const requestedIds = new Set(ids);
        const removedIds = removeCanvasNodes(nodesRef.current, requestedIds).removedIds;
        const removedNodes = nodesRef.current.filter((node) => removedIds.has(node.id));
        const activeBatchItems = removedNodes.flatMap((node) => node.metadata?.generationBatches?.flatMap((batch) =>
            batch.items.filter((item) => ["waiting", "submitting", "queued", "running"].includes(item.status))) || []);
        if (!removedNodes.some((node) => isCanvasNodeGenerating(node)) && !activeBatchItems.length) {
            removeNodes(requestedIds);
            return;
        }
        const context = deletionContext.current;
        const expectedScope = captureUserScope();
        const pending: { destroy?: () => void } = {};
        deleteConfirmation.current = pending;
        const isCurrent = () => mounted.current && deletionContext.current === context && userScopeMatches(expectedScope);
        const confirmation = modal.confirm({
            ...canvasTaskConfirmation,
            title: "删除正在生成的节点？",
            content: "任务已提交后可能产生费用。",
            okText: "确认删除",
            cancelText: "取消",
            afterClose: () => { if (deleteConfirmation.current === pending) deleteConfirmation.current = null; },
            onOk: async () => {
                if (deleteConfirmation.current !== pending || !isCurrent()) return;
                const currentRemovedIds = removeCanvasNodes(nodesRef.current, requestedIds).removedIds;
                const currentRemovedNodes = nodesRef.current.filter((node) => currentRemovedIds.has(node.id));
                const taskIds = new Set([
                    ...currentRemovedNodes.filter((node) => isCanvasNodeGenerating(node)).map((node) => node.metadata?.taskId),
                    ...currentRemovedNodes.flatMap((node) => node.metadata?.generationBatches?.flatMap((batch) =>
                        batch.items.filter((item) => ["submitting", "queued", "running"].includes(item.status)).map((item) => item.taskId)) || []),
                ].filter((id): id is string => Boolean(id)));
                // Start cancellation before removing nodes; failures must not block deletion.
                const cancellations = [...taskIds].map((id) => cancelGenerationTask(id));
                removeNodes(requestedIds);
                const results = await Promise.allSettled(cancellations);
                if (isCurrent() && results.some((result) => result.status === "rejected")) {
                    message.warning("节点已删除，未能取消的任务将继续运行。");
                }
            },
        });
        pending.destroy = confirmation.destroy;
    }, [message, modal, nodesRef, removeNodes]);

    const deleteGroup = useCallback((group: CanvasNodeData) => {
        const members = getFrameChildIds(group.id, nodesRef.current);
        const context = deletionContext.current;
        const scope = captureUserScope();
        modal.confirm({
            ...canvasTaskConfirmation,
            title: `删除「${group.title}」及组内 ${members.size} 个节点？`,
            okText: "删除分组及内容", cancelText: "取消", okButtonProps: { danger: true },
            onOk: () => {
                if (!mounted.current || deletionContext.current !== context || !userScopeMatches(scope)) return;
                const frame = nodesRef.current.find((node) => node.id === group.id);
                const current = getFrameChildren(group.id, nodesRef.current);
                if (!isCanvasGroup(frame) || frame?.metadata?.locked || current.length !== members.size || current.some((node) => node.metadata?.locked || !members.has(node.id))) {
                    message.warning("分组已变化，请重新选择");
                    return;
                }
                deleteNodes(new Set([group.id, ...members]));
            },
        });
    }, [deleteNodes, message, modal, nodesRef]);

    const deleteConnection = useCallback((connectionId: string) => {
        const previousNodes = nodesRef.current;
        const previousConnections = connectionsRef.current;
        const edge = previousConnections.find(item => item.id === connectionId);
        if (!edge) return;
        const { nodes, connections: nextConnections } = disconnectStoryboardEdge(previousNodes, previousConnections.filter(item => item.id !== connectionId), edge);
        const nextNodes = applyCanvasConnectionPromptSync(previousNodes, previousConnections, nodes, nextConnections);
        if (nextNodes !== previousNodes) commitNodes(nextNodes);
        commitConnections(nextConnections);
        setSelectedConnectionId((current) => current === connectionId ? null : current);
        setContextMenu((current) => current?.type === "connection" && current.connectionId === connectionId ? null : current);
    }, [commitConnections, commitNodes, connectionsRef, nodesRef, setContextMenu, setSelectedConnectionId]);

    const duplicateNode = useCallback((nodeId: string, duplicateMode: "variant" | "copy" = "variant") => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;
        const sources = isFrameNode(source) ? [source, ...getFrameChildren(source.id, nodesRef.current)] : [source];
        const idMap = new Map(sources.map((node, index) => [node.id, `${node.type}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`]));
        const versionRootId = duplicateMode === "variant" && !isFrameNode(source) ? source.metadata?.versionOfNodeId || source.id : undefined;
        const versionLabel = versionRootId ? nextCanvasVersionLabel(versionRootId, nodesRef.current) : undefined;
        const copyTitle = duplicateMode === "copy" ? nextCopiedNodeTitle(source.title, nodesRef.current.map((node) => node.title)) : undefined;
        const parent = source.parentId ? nodesRef.current.find(node => node.id === source.parentId && isFrameNode(node) && !node.metadata?.locked && !node.metadata?.frame?.collapsed) : undefined;
        const obstacles = parent ? nodesRef.current.filter(node => node.id !== parent.id) : nodesRef.current;
        const origin = findVisibleNodePosition(obstacles, { x: source.position.x + source.width + CANVAS_NODE_GAP, y: source.position.y }, source, getCanvasView?.());
        const copiedNodes = sources.map((node) => {
            const metadata = isolateCopiedNodeMetadata(node, idMap);
            if (node.type === CanvasNodeType.Drawing) {
                metadata.drawingId = `${idMap.get(node.id)}-document`;
                metadata.drawingRevision = 0;
                metadata.drawingUpdatedAt = undefined;
                metadata.drawingShapeCount = 0;
                metadata.drawingPageCount = 1;
            }
            if (node.id === source.id && versionRootId) {
                metadata.versionOfNodeId = versionRootId;
                metadata.versionLabel = versionLabel;
                metadata.versionPrimary = false;
            }
            return {
                ...node,
                id: idMap.get(node.id)!,
                title: node.id === source.id ? copyTitle || `${node.title.replace(/ · [A-Z]$/, "")} · ${versionLabel || "副本"}` : node.title,
                position: { x: origin.x + node.position.x - source.position.x, y: origin.y + node.position.y - source.position.y },
                parentId: node.parentId ? idMap.get(node.parentId) || parent?.id : undefined,
                metadata,
            };
        });
        const copiedIds = new Set(sources.map((node) => node.id));
        const copiedConnections = connectionsRef.current
            .filter((connection) => copiedIds.has(connection.fromNodeId) && copiedIds.has(connection.toNodeId))
            .map((connection) => ({ ...connection, id: nanoid(), fromNodeId: idMap.get(connection.fromNodeId)!, toNodeId: idMap.get(connection.toNodeId)! }));
        if (!isFrameNode(source)) {
            connectionsRef.current.filter((connection) => connection.toNodeId === source.id && !copiedIds.has(connection.fromNodeId)).forEach((connection) => copiedConnections.push({ ...connection, id: nanoid(), toNodeId: idMap.get(source.id)! }));
        }
        const id = idMap.get(source.id)!;
        const nextNodes = [
            ...nodesRef.current.map((node) => node.id === source.id && versionRootId && !node.metadata?.versionLabel ? { ...node, title: `${node.title} · A`, metadata: { ...node.metadata, versionOfNodeId: versionRootId, versionLabel: "A", versionPrimary: true, generationResultPlacement: "replace-node" as const } } : node),
            ...copiedNodes,
        ];
        if (parent) {
            const parentIndex = nextNodes.indexOf(parent);
            nextNodes[parentIndex] = fitFrameToChildren(parent, getFrameChildren(parent.id, nextNodes), true);
        }
        commitNodes(nextNodes);
        commitConnections([...connectionsRef.current, ...copiedConnections]);
        selectNodes(new Set([id]));
        revealNewNodes?.([copiedNodes[0]]);
        const sourceByTargetId = new Map(sources.map((sourceNode) => [idMap.get(sourceNode.id), sourceNode]));
        copiedNodes.filter((node) => node.type === CanvasNodeType.Drawing).forEach((targetNode) => {
            const sourceNode = sourceByTargetId.get(targetNode.id);
            if (sourceNode) cloneDrawingForNode(sourceNode, targetNode, "绘图副本保存失败，请重新复制");
        });
        setDialogNodeId(canOpenCanvasNodePromptPanel(copiedNodes.find((node) => node.id === id)) ? id : null);
    }, [cloneDrawingForNode, commitConnections, commitNodes, connectionsRef, getCanvasView, nodesRef, revealNewNodes, selectNodes, setDialogNodeId]);

    const setPrimaryVersion = useCallback((nodeId: string) => {
        const target = nodesRef.current.find((node) => node.id === nodeId);
        if (!target) return;
        const rootId = target.metadata?.versionOfNodeId || target.id;
        commitNodes(nodesRef.current.map((node) => (node.metadata?.versionOfNodeId || node.id) === rootId ? { ...node, metadata: { ...node.metadata, versionPrimary: node.id === nodeId } } : node));
    }, [commitNodes, message, nodesRef]);

    const collectNodesForCopy = useCallback((targetIds: Set<string>): CanvasClipboard => {
        const copyIds = new Set(targetIds);
        nodesRef.current.forEach((node) => {
            if (targetIds.has(node.id) && isFrameNode(node)) getFrameChildIds(node.id, nodesRef.current).forEach((childId) => copyIds.add(childId));
        });
        const copiedNodes = nodesRef.current
            .filter((node) => copyIds.has(node.id))
            .map((node) => ({ ...node, position: { ...node.position }, metadata: node.metadata ? { ...node.metadata, frame: node.metadata.frame ? { ...node.metadata.frame } : undefined } : undefined }));
        const copiedConnections = connectionsRef.current.filter((connection) => copyIds.has(connection.fromNodeId) && copyIds.has(connection.toNodeId)).map((connection) => ({ ...connection }));
        return { nodes: copiedNodes, connections: copiedConnections };
    }, [connectionsRef, nodesRef]);

    const copyNodesToClipboard = useCallback((targetIds: Set<string>) => {
        const clipboard = collectNodesForCopy(targetIds);
        if (!clipboard.nodes.length) return;
        clipboardRef.current = clipboard;
        try {
            sessionStorage.setItem(STORAGE_KEYS.canvasNodesClipboard, JSON.stringify(clipboardRef.current));
        } catch {
            // 大型媒体节点可能超过浏览器存储配额，当前页面内仍可正常粘贴。
        }
        setHasCopiedNodes(true);
        // 写入完成前或写入失败时优先内部节点，避免快速粘贴读到系统残留图片。
        const marker = `${CANVAS_NODES_CLIPBOARD_PREFIX}${Date.now()}:${clipboard.nodes.length}`;
        const sequence = markerWriteSequenceRef.current + 1;
        markerWriteSequenceRef.current = sequence;
        markerWritePendingRef.current = true;
        preferCopiedNodesRef.current = true;
        try {
            internalMarkerWriteRef.current = true;
            copyToClipboard(marker, { format: "text/plain" });
            internalMarkerWriteRef.current = false;
            if (markerWriteSequenceRef.current !== sequence) return;
            markerWritePendingRef.current = false;
            preferCopiedNodesRef.current = true;
        } catch {
            internalMarkerWriteRef.current = false;
            if (markerWriteSequenceRef.current !== sequence) return;
            markerWritePendingRef.current = false;
            preferCopiedNodesRef.current = true;
        }
    }, [collectNodesForCopy]);

    const copySelectedNodes = useCallback(() => {
        copyNodesToClipboard(new Set(selectedNodeIdsRef.current));
    }, [copyNodesToClipboard, selectedNodeIdsRef]);

    const insertCopies = useCallback((clipboard: CanvasClipboard | null, position?: Position, duplicate = false) => {
        if (!clipboard?.nodes.length) return false;
        const center = position || getCanvasCenter();
        const bounds = getCanvasNodesBounds(clipboard.nodes)!;
        const size = { width: bounds.right - bounds.left, height: bounds.bottom - bounds.top };
        const preferred = duplicate ? { x: bounds.right + CANVAS_NODE_GAP, y: bounds.top } : { x: center.x - size.width / 2, y: center.y - size.height / 2 };
        const origin = findVisibleNodePosition(nodesRef.current, preferred, size, getCanvasView?.());
        const dx = origin.x - bounds.left;
        const dy = origin.y - bounds.top;
        const idMap = new Map(clipboard.nodes.map((node, index) => [node.id, `${node.type}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`]));
        const copiedSourceIds = new Set(clipboard.nodes.map((node) => node.id));
        const reservedTitles = new Set(nodesRef.current.map((node) => node.title));
        const nextNodes = clipboard.nodes.map((node) => {
            const metadata = isolateCopiedNodeMetadata(node, idMap);
            const title = nextCopiedNodeTitle(node.title, reservedTitles);
            reservedTitles.add(title);
            if (node.type === CanvasNodeType.Drawing && metadata) {
                metadata.drawingId = `${idMap.get(node.id)}-document`;
                metadata.drawingRevision = 0;
                metadata.drawingUpdatedAt = undefined;
                metadata.drawingShapeCount = 0;
                metadata.drawingPageCount = 1;
            }
            return {
                ...node,
                id: idMap.get(node.id)!,
                title,
                position: { x: node.position.x + dx, y: node.position.y + dy },
                parentId: node.parentId ? idMap.get(node.parentId) : undefined,
                metadata,
            };
        });
        // 1) 剪贴板内部连线；2) 仍保留到画布上未复制参考节点的入边（只复制结果节点时常见）。
        const nextConnections = clipboard.connections.flatMap((connection, index) => {
            const fromNodeId = idMap.get(connection.fromNodeId);
            const toNodeId = idMap.get(connection.toNodeId);
            return fromNodeId && toNodeId ? [{ ...connection, id: `conn-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`, fromNodeId, toNodeId }] : [];
        });
        connectionsRef.current.forEach((connection) => {
            if (!copiedSourceIds.has(connection.toNodeId) || copiedSourceIds.has(connection.fromNodeId)) return;
            const toNodeId = idMap.get(connection.toNodeId);
            if (!toNodeId) return;
            // 参考节点仍在画布上时，粘贴结果应重新挂上同一入边。
            if (!nodesRef.current.some((node) => node.id === connection.fromNodeId)) return;
            nextConnections.push({ ...connection, id: nanoid(), toNodeId });
        });
        commitNodes([...nodesRef.current, ...nextNodes]);
        commitConnections([...connectionsRef.current, ...nextConnections]);
        const sourceByTargetId = new Map(clipboard.nodes.map((sourceNode) => [idMap.get(sourceNode.id), sourceNode]));
        nextNodes.filter((node) => node.type === CanvasNodeType.Drawing).forEach((targetNode) => {
            const sourceNode = sourceByTargetId.get(targetNode.id);
            if (sourceNode) cloneDrawingForNode(sourceNode, targetNode, "绘图副本保存失败，请重新粘贴");
        });
        const topLevelIds = new Set(nextNodes.filter((node) => !node.parentId).map((node) => node.id));
        selectNodes(topLevelIds);
        revealNewNodes?.(nextNodes.filter((node) => topLevelIds.has(node.id)));
        setContextMenu(null);
        const primaryNode = nextNodes.find((node) => !node.parentId);
        setDialogNodeId(!duplicate && canOpenCanvasNodePromptPanel(primaryNode) ? primaryNode!.id : null);
        return true;
    }, [cloneDrawingForNode, commitConnections, commitNodes, connectionsRef, getCanvasCenter, getCanvasView, nodesRef, revealNewNodes, selectNodes, setContextMenu, setDialogNodeId]);

    const pasteCopiedNodes = useCallback((position?: Position) => insertCopies(clipboardRef.current, position), [insertCopies]);

    const duplicateSelection = useCallback(() => {
        const clipboard = collectNodesForCopy(selectedNodeIdsRef.current);
        insertCopies(clipboard, undefined, true);
    }, [collectNodesForCopy, insertCopies, selectedNodeIdsRef]);

    const ungroup = useCallback((id: string) => {
        const frame = nodesRef.current.find((node) => node.id === id);
        if (!frame || !isCanvasGroup(frame) || frame.metadata?.locked) return;
        const members = getFrameChildren(id, nodesRef.current);
        removeNodes(new Set([id]));
        selectNodes(new Set(members.map((node) => node.id)));
        fitArrangement?.(members);
    }, [fitArrangement, nodesRef, removeNodes, selectNodes]);

    const restoreCopiedNodesFromText = useCallback((value: string) => {
        const isMarker = value.startsWith(CANVAS_NODES_CLIPBOARD_PREFIX);
        const isLegacyJSON = value.startsWith(CANVAS_NODES_JSON_CLIPBOARD_PREFIX);
        if (!isMarker && !isLegacyJSON) return false;
        try {
            const serialized = isLegacyJSON ? value.slice(CANVAS_NODES_JSON_CLIPBOARD_PREFIX.length) : sessionStorage.getItem(STORAGE_KEYS.canvasNodesClipboard);
            if (!serialized) return false;
            const parsed = JSON.parse(serialized) as Partial<CanvasClipboard>;
            if (!parsed.nodes?.length) return false;
            const graph = withoutRetiredDirectorNodes(parsed.nodes, parsed.connections || []);
            if (!graph.nodes.length) return false;
            clipboardRef.current = graph;
            setHasCopiedNodes(true);
            preferCopiedNodesRef.current = true;
            markerWritePendingRef.current = false;
            return true;
        } catch {
            return false;
        }
    }, []);

    return {
        addCharacterNode,
        createGroup,
        changeGroupBackground,
        deleteGroup,
        fitGroup,
        detachSelectedNodes,
        duplicateSelection,
        ungroup,
        autoArrangeCanvasNodes,
        arrangeSelectedNodes,
        spreadSelectedNodes,
        copyNodesToClipboard,
        copySelectedNodes,
        createFolder,
        createNode,
        createReferenceGroup,
        createStoryboardGroup,
        deleteConnection,
        deleteNodes,
        duplicateNode,
        hasCopiedNodes,
        pasteCopiedNodes,
        restoreCopiedNodesFromText,
        releaseCopiedNodesPastePriority,
        setPrimaryVersion,
        shouldPreferCopiedNodes,
        toggleNodeLocked,
    };
}
