import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { App } from "antd";

import { NODE_DEFAULT_SIZE } from "@/constants/canvas-nodes";
import { FOLDER_COLLAPSED_HEIGHT, FOLDER_COLLAPSED_WIDTH, FRAME_COLLAPSED_HEIGHT, FRAME_COLLAPSED_WIDTH, getFrameChildIds, isCanvasFolderNode, isFrameNode } from "@/lib/canvas/canvas-frame";
import { buildCanvasMediaDownloadFileName, canDownloadCanvasNodeMedia } from "@/lib/canvas/canvas-media-download";
import { ownedResourceIdFromMediaRef } from "@/services/api/resources";
import { downloadOwnedOrBrowserMedia, downloadOwnedOrBrowserMediaBatch, reportOwnedMediaSave } from "@/services/desktop-media-save";
import { writeCanvasNodePrompt } from "@/lib/canvas/canvas-node-prompt";
import { compileCharacterReferencePrompt } from "@/lib/canvas/canvas-character-reference";
import { canSaveCanvasNodeAsset, isManualCanvasCharacterCard } from "@/lib/canvas/canvas-node-semantics";
import { applyBatchPrimaryImage, applyNodeConfigPatch } from "@/lib/canvas/canvas-project-domain";
import { resetGenerationTaskMetadata } from "@/lib/canvas/canvas-project-generation";
import { CONTENT_MODERATION_ERROR_CODE, isContentModerationError } from "@/lib/generation-error";
import { ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import type { AssetCategory } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasFolderStyle, type CanvasFolderTheme, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "@/types/canvas";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import { createOwnedCanvasUploadGuard, persistOwnedCanvasUploadNode } from "./canvas-upload-ownership";
import { QUERY_KEYS } from "@/constants/query-keys";
import { getErrorMessage } from "@/lib/errors";

type UseCanvasNodeEditorOptions = {
    canvasId: string;
    canvasTitle: string;
    domainProjectId?: string;
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setToolbarNodeId: Dispatch<SetStateAction<string | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
};

export function useCanvasNodeEditor({
    canvasId,
    canvasTitle,
    domainProjectId,
    nodesRef,
    setNodes,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setDialogNodeId,
    setToolbarNodeId,
    setHoveredNodeId,
}: UseCanvasNodeEditorOptions) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const canvasIdRef = useRef(canvasId);
    canvasIdRef.current = canvasId;
    const { lifetime, mountedRef } = useCanvasOwnerLifetime(canvasId);
    const [collapsingBatchIds, setCollapsingBatchIds] = useState<Set<string>>(new Set());
    const [openingBatchIds, setOpeningBatchIds] = useState<Set<string>>(new Set());
    const [savingSelection, setSavingSelection] = useState(false);
    const batchMotionTimers = useRef(new Map<string, number>());
    useEffect(() => () => {
        batchMotionTimers.current.forEach((timer) => window.clearTimeout(timer));
    }, []);

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position) => {
        setNodes((current) => {
            let changed = false;
            const next = current.map((node) => {
                if (node.id !== nodeId || node.metadata?.locked) return node;
                const nextPosition = position || node.position;
                if (node.width === width && node.height === height && node.position.x === nextPosition.x && node.position.y === nextPosition.y) return node;
                changed = true;
                // 打上「用户手动定过尺寸」标记：图片按真实比例自动适配时要避让它，
                // 否则每次图片重新加载都会把用户拉过的尺寸改回去。
                const resized = { ...node, width, height, position: nextPosition, metadata: { ...node.metadata, manualSize: true } };
                if (!isFrameNode(node) || node.metadata?.frame?.collapsed) return resized;
                return { ...resized, metadata: { ...resized.metadata, frame: { ...node.metadata?.frame, collapsed: false, expandedWidth: width, expandedHeight: height } } };
            });
            return changed ? next : current;
        });
    }, [setNodes]);

    const toggleFrameCollapsed = useCallback((nodeId: string) => {
        const frame = nodesRef.current.find((node) => node.id === nodeId && isFrameNode(node));
        if (!frame) return;
        const collapsed = Boolean(frame.metadata?.frame?.collapsed);
        const childIds = getFrameChildIds(nodeId, nodesRef.current);
        setNodes((current) =>
            current.map((node) => {
                if (node.id !== nodeId) return node;
                const frameState = node.metadata?.frame;
                const folder = isCanvasFolderNode(node);
                const expandedWidth = collapsed ? frameState?.expandedWidth || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].width : node.width;
                const expandedHeight = collapsed ? frameState?.expandedHeight || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].height : node.height;
                return {
                    ...node,
                    width: collapsed ? expandedWidth : folder ? FOLDER_COLLAPSED_WIDTH : FRAME_COLLAPSED_WIDTH,
                    height: collapsed ? expandedHeight : folder ? FOLDER_COLLAPSED_HEIGHT : FRAME_COLLAPSED_HEIGHT,
                    metadata: { ...node.metadata, frame: { ...frameState, collapsed: !collapsed, expandedWidth, expandedHeight } },
                };
            }),
        );
        setSelectedNodeIds(new Set([nodeId]));
        setSelectedConnectionId(null);
        setDialogNodeId((current) => (current && childIds.has(current) ? null : current));
        setToolbarNodeId(null);
        setHoveredNodeId(null);
    }, [nodesRef, setDialogNodeId, setHoveredNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, setToolbarNodeId]);

    const handleNodeTitleChange = useCallback((nodeId: string, title: string) => {
        setNodes((current) => current.map((node) => {
            if (node.id !== nodeId) return node;
            if (!isManualCanvasCharacterCard(node)) return { ...node, title };
            return { ...node, title, metadata: { ...node.metadata, content: compileCharacterReferencePrompt(title, node.metadata?.characterDefinition || {}) } };
        }));
    }, [setNodes]);

    const handleFolderStyleChange = useCallback((nodeId: string, style: CanvasFolderStyle) => {
        setNodes((current) => current.map((node) => {
            if (node.id !== nodeId || !isCanvasFolderNode(node)) return node;
            const folder = node.metadata!.folder!;
            return { ...node, metadata: { ...node.metadata, folder: { ...folder, style, createdAt: folder.createdAt || new Date().toISOString() } } };
        }));
    }, [setNodes]);

    const handleFolderThemeChange = useCallback((nodeId: string, theme: CanvasFolderTheme) => {
        setNodes((current) => current.map((node) => {
            if (node.id !== nodeId || !isCanvasFolderNode(node)) return node;
            const folder = node.metadata!.folder!;
            return { ...node, metadata: { ...node.metadata, folder: { ...folder, theme, themeCover: undefined, createdAt: folder.createdAt || new Date().toISOString() } } };
        }));
    }, [setNodes]);

    const toggleNodeFreeResize = useCallback((nodeId: string) => {
        setNodes((current) =>
            current.map((node) => {
                if (node.id !== nodeId) return node;
                const freeResize = !node.metadata?.freeResize;
                if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                const height = node.width / ratio;
                return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
            }),
        );
    }, [setNodes]);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes(current => current.map(node => {
            if (node.id !== nodeId) return node;
            const metadata = { ...node.metadata, content, richText: undefined };
            // 助手创建的文档可能把同一份原文同时写入 prompt 和 content。
            if (node.type === CanvasNodeType.Markdown && metadata.prompt !== undefined && metadata.prompt === node.metadata?.content) {
                metadata.prompt = content;
            }
            return { ...node, metadata };
        }));
    }, [setNodes]);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        const root = nodesRef.current.find((node) => node.id === nodeId);
        if (!root?.metadata?.isBatchRoot) return;
        const isExpanded = Boolean(root.metadata.imageBatchExpanded);
        window.clearTimeout(batchMotionTimers.current.get(nodeId));
        const updateMotionState = isExpanded ? setCollapsingBatchIds : setOpeningBatchIds;
        const clearMotionState = isExpanded ? setOpeningBatchIds : setCollapsingBatchIds;
        clearMotionState((current) => {
            const next = new Set(current);
            next.delete(nodeId);
            return next;
        });
        updateMotionState((current) => new Set(current).add(nodeId));
        batchMotionTimers.current.set(nodeId, window.setTimeout(() => {
            batchMotionTimers.current.delete(nodeId);
            updateMotionState((current) => {
                const next = new Set(current);
                next.delete(nodeId);
                return next;
            });
        }, isExpanded ? 320 : 445 + (root.metadata.batchChildIds?.length || 1) * 24));
        setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, imageBatchExpanded: !node.metadata?.imageBatchExpanded } } : node)));
    }, [nodesRef, setNodes]);

    const setBatchPrimary = useCallback((child: CanvasNodeData) => {
        const rootId = child.metadata?.batchRootId;
        if (!rootId || !child.metadata?.content) return;
        setNodes((current) =>
            current.map((node) =>
                node.id === rootId
                    ? applyBatchPrimaryImage(node, child)
                    : node,
            ),
        );
    }, [setNodes]);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        setNodes((current) => current.map((node) => {
            if (node.id !== nodeId) return node;
            const previousPrompt = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
            const promptChanged = prompt !== previousPrompt;
            const moderationFailure = node.metadata?.generationErrorCode === CONTENT_MODERATION_ERROR_CODE || isContentModerationError(node.metadata?.errorDetails);
            const metadata = moderationFailure && promptChanged
                ? resetGenerationTaskMetadata(node.metadata, node.metadata?.content ? "success" : "idle")
                : node.metadata;
            return writeCanvasNodePrompt(node, prompt, {
                metadata,
                clearPromptTemplate: promptChanged && Boolean(metadata?.promptTemplateOperation),
            });
        }));
    }, [setNodes]);

    const persistOwnedEditorNode = useCallback(async (node: CanvasNodeData, category?: AssetCategory) => {
        const guard = createOwnedCanvasUploadGuard({
            lifetime,
            canvasId,
            getLiveCanvasId: () => canvasIdRef.current,
            mounted: () => mountedRef.current,
        });
        const result = await persistOwnedCanvasUploadNode({
            owner: guard.owner,
            expectedScope: guard.expectedScope,
            getLiveCanvasId: () => canvasIdRef.current,
            getLiveLifetime: () => lifetime.current(),
            mounted: () => mountedRef.current,
            canvasId,
            domainProjectId,
            node,
            signal: guard.signal,
            source: "canvas-manual",
            category,
        }, {
            ensureCanvasNodeAsset,
            setNodes,
            invalidateProject: domainProjectId
                ? async (projectId) => { await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.project(projectId) }); }
                : undefined,
        });
        return { guard, result };
    }, [canvasId, domainProjectId, lifetime, mountedRef, queryClient, setNodes]);

    const handleConfigNodeChange = useCallback((nodeId: string, patch: Partial<CanvasNodeMetadata>) => {
        setNodes((current) => {
            const next = current.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch) : node));
            // 生成入口读取 nodesRef；同步写入，避免刚修改工作流比例就立即生成时仍提交旧值。
            nodesRef.current = next;
            return next;
        });
        if (!patch.assetCategory) return;
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node || !canSaveCanvasNodeAsset(node)) return;
        const updatedNode = applyNodeConfigPatch(node, patch);
        void persistOwnedEditorNode(updatedNode, patch.assetCategory).then(({ guard, result }) => {
            if (!guard.alive()) return;
            if (result.applied) {
                if (!result.confirmed) message.warning("文件目前只在这台设备上");
                return;
            }
            if (result.error === undefined) return;
            message.error(getErrorMessage(result.error, "资产分类更新失败"));
        });
    }, [message, nodesRef, persistOwnedEditorNode, setNodes]);

    const downloadNodeImage = useCallback((node: CanvasNodeData) => {
        if ((node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) || !node.metadata?.content) return;
        void reportOwnedMediaSave(message, downloadOwnedOrBrowserMedia({
            fileName: buildCanvasMediaDownloadFileName(canvasTitle, node),
            resourceId: ownedResourceIdFromMediaRef(node.metadata?.storageKey, node.metadata?.content),
            browserUrl: node.metadata.content,
        }));
    }, [canvasTitle, message]);

    /** 框选批量下载：每个媒体节点一个独立文件，同一批共用一个时间戳。 */
    const downloadNodesMedia = useCallback(async (nodes: CanvasNodeData[]) => {
        const targets = nodes.filter(canDownloadCanvasNodeMedia);
        if (!targets.length) {
            message.warning("所选节点里没有可下载的图片、视频或音频");
            return;
        }
        const now = new Date();
        const key = "canvas-batch-download";
        try {
            const result = await downloadOwnedOrBrowserMediaBatch(targets.map((node) => ({
                fileName: buildCanvasMediaDownloadFileName(canvasTitle, node, now),
                resourceId: ownedResourceIdFromMediaRef(node.metadata?.storageKey, node.metadata?.content),
                browserUrl: node.metadata?.content,
            })));
            if (result.status === "cancelled") return;
            const notes = [result.failed.length ? `${result.failed.length} 个失败` : "", result.skipped ? `${result.skipped} 个还没保存到本机，已跳过` : ""].filter(Boolean).join("，");
            if (!result.saved) message.error({ key, content: notes ? `没有保存任何文件：${notes}` : "没有保存任何文件" });
            else if (notes) message.warning({ key, content: `已保存 ${result.saved} 个文件，${notes}` });
            else message.success({ key, content: `已保存 ${result.saved} 个文件` });
        } catch (error) {
            message.error({ key, content: getErrorMessage(error, "批量保存没有完成，请再试一次") });
        }
    }, [canvasTitle, message]);

    const saveNodeAsset = useCallback(async (node: CanvasNodeData) => {
        if (!canSaveCanvasNodeAsset(node)) return message.error("当前节点没有可保存的内容");
        const { guard, result } = await persistOwnedEditorNode(node);
        if (!guard.alive()) return;
        if (result.applied) {
            if (!result.confirmed) message.warning("文件目前只在这台设备上");
            else message.success(result.linkedToProject ? "已加入作品资产" : "已加入我的素材");
            return;
        }
        if (result.error === undefined) return;
        message.error(getErrorMessage(result.error, "素材保存失败"));
    }, [message, persistOwnedEditorNode]);

    const saveSelectionAssets = useCallback(async (selection: CanvasNodeData[]) => {
        if (savingSelection) return;
        const targets = selection.filter(canSaveCanvasNodeAsset);
        if (!targets.length) return;
        setSavingSelection(true);
        let saved = 0;
        let local = 0;
        try {
            for (const target of targets) {
                const node = nodesRef.current.find((item) => item.id === target.id);
                if (!node || node.metadata?.content !== target.metadata?.content || node.metadata?.storageKey !== target.metadata?.storageKey || !canSaveCanvasNodeAsset(node)) continue;
                const { guard, result } = await persistOwnedEditorNode(node);
                if (!guard.alive()) return;
                if (result.applied && result.confirmed) saved++;
                else if (result.applied) local++;
            }
            const failed = targets.length - saved - local;
            const notes = [`已保存 ${saved} 项`, local && `${local} 项仅保存在本机`, failed && `${failed} 项未保存`,
                targets.length < selection.length && `跳过 ${selection.length - targets.length} 项无可保存内容的节点`].filter(Boolean);
            message.open({ type: failed || local ? "warning" : "success", content: notes.join("，") });
        } finally {
            if (mountedRef.current) setSavingSelection(false);
        }
    }, [message, mountedRef, nodesRef, persistOwnedEditorNode, savingSelection]);

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, [setNodes]);

    return {
        collapsingBatchIds,
        downloadNodeImage,
        downloadNodesMedia,
        handleConfigNodeChange,
        handleFolderStyleChange,
        handleFolderThemeChange,
        handleFontSizeChange,
        handleNodeContentChange,
        handleNodePromptChange,
        handleNodeResize,
        handleNodeTitleChange,
        openingBatchIds,
        saveNodeAsset,
        saveSelectionAssets,
        savingSelection,
        setBatchPrimary,
        toggleBatchExpanded,
        toggleFrameCollapsed,
        toggleNodeFreeResize,
    };
}
