import {
    CanvasNodeType,
    type CanvasMediaNodeRole,
    type CanvasMediaResultOrigin,
    type CanvasMediaVersion,
    type CanvasNodeData,
    type CanvasNodeMetadata,
} from "@/types/canvas";
import { normalizeVideoBoolean } from "@/lib/video-generation-options";

export function isCanvasCharacterCard(node: CanvasNodeData | null | undefined): boolean {
    return node?.metadata?.workflowKind === "character" && (node.type === CanvasNodeType.Text || Boolean(node.metadata.characterAssetId));
}

export function isManualCanvasCharacterCard(node: CanvasNodeData | null | undefined): boolean {
    return isCanvasCharacterCard(node) && !node?.metadata?.characterAssetId;
}

function normalizeAudioSetting(metadata: CanvasNodeMetadata): CanvasNodeMetadata {
    const generateAudio = normalizeVideoBoolean(metadata.generateAudio);
    return metadata.generateAudio === generateAudio ? metadata : { ...metadata, generateAudio };
}

export function isCanvasMediaNode(node: CanvasNodeData | null | undefined): boolean {
    return node?.type === CanvasNodeType.Image || node?.type === CanvasNodeType.Video || node?.type === CanvasNodeType.Audio;
}

export function canSaveCanvasNodeAsset(node: CanvasNodeData) {
    if (isCanvasCharacterCard(node)) return false;
    const content = node.metadata?.content?.trim();
    if (node.type === CanvasNodeType.Text || node.type === CanvasNodeType.Markdown) return Boolean(content);
    return isCanvasMediaNode(node) && Boolean(content || node.metadata?.storageKey?.trim());
}

function hasMediaResource(node: CanvasNodeData): boolean {
    return Boolean(node.metadata?.content || node.metadata?.storageKey || node.metadata?.previewContent || node.metadata?.fileUpload);
}

/** Reads explicit semantics first and falls back to legacy persisted data. */
export function canvasMediaNodeRole(node: CanvasNodeData | null | undefined): CanvasMediaNodeRole | null {
    if (!node || !isCanvasMediaNode(node)) return null;
    return node.metadata?.nodeRole || (hasMediaResource(node) ? "result" : "generator");
}

export function isCanvasMediaResultNode(node: CanvasNodeData | null | undefined): boolean {
    return canvasMediaNodeRole(node) === "result" || Boolean(node && isCanvasMediaNode(node) && hasMediaResource(node));
}

export function mediaGeneratorMetadata(metadata: CanvasNodeMetadata = {}): CanvasNodeMetadata {
    return { ...normalizeAudioSetting(metadata), nodeRole: "generator", resultOrigin: undefined };
}

export function mediaResultMetadata(origin: CanvasMediaResultOrigin, metadata: CanvasNodeMetadata = {}): CanvasNodeMetadata {
    return { ...normalizeAudioSetting(metadata), nodeRole: "result", resultOrigin: origin };
}

function isDerivedMediaResult(node: CanvasNodeData): boolean {
    const metadata = node.metadata;
    return Boolean(
        metadata?.audioExtractSourceNodeId
        || metadata?.videoTrimSourceNodeId
        || metadata?.videoCropSourceNodeId
        || metadata?.videoSegmentSourceNodeId
        || metadata?.videoAudioSourceNodeId
        || metadata?.videoFrameSourceNodeId
        || metadata?.videoRetakeSourceNodeId
        || metadata?.videoMergeSourceNodeIds?.length,
    );
}

function mediaIdentity(media: Pick<CanvasNodeMetadata, "content" | "storageKey"> | undefined) {
    return media?.storageKey || media?.content || "";
}

/** 当前显示的媒体对应的版本；节点媒体被其他路径改写后不再认旧指针。 */
export function currentMediaVersion(node: CanvasNodeData | null | undefined): CanvasMediaVersion | undefined {
    const versions = node?.metadata?.mediaVersions;
    if (!versions?.length) return undefined;
    const identity = mediaIdentity(node?.metadata);
    if (!identity) return undefined;
    const pointed = versions.find((version) => version.id === node?.metadata?.currentMediaVersionId);
    if (pointed && mediaIdentity(pointed.media) === identity) return pointed;
    return versions.find((version) => mediaIdentity(version.media) === identity);
}

export function mediaVersionOrigin(version: CanvasMediaVersion): CanvasMediaResultOrigin {
    return version.source === "generate" ? "generated" : "upload";
}

export function canvasMediaNodeOrigin(node: CanvasNodeData | null | undefined): CanvasMediaResultOrigin | null {
    if (!node || (canvasMediaNodeRole(node) !== "result" && !hasMediaResource(node))) return null;
    const origin = node.metadata?.resultOrigin;
    // 旧画布切换版本后可能仍带着上一个版本的来源。任务和上传期间显示的可能还是旧媒体。
    if ((origin === "upload" || origin === "generated") && !node.metadata?.taskId && !node.metadata?.fileUpload && node.metadata?.status !== "loading") {
        const version = currentMediaVersion(node);
        if (version) return mediaVersionOrigin(version);
    }
    if (origin) return origin;
    if (isDerivedMediaResult(node)) return "derived";
    if (node.metadata?.importSource) return "imported";
    if (node.metadata?.taskId) return "generated";
    if (node.metadata?.assetId) return "library";
    if (node.metadata?.fileUpload) return "upload";
    return "unknown";
}

export function canvasMediaNodeSemanticLabel(node: CanvasNodeData | null | undefined): string | null {
    const role = canvasMediaNodeRole(node);
    if (!role) return null;
    if (role === "generator") return "生成节点";
    const origin = canvasMediaNodeOrigin(node);
    if (origin === "upload") return "已上传";
    if (origin === "library") return "素材库";
    if (origin === "generated") return "AI 生成";
    if (origin === "derived") return "处理结果";
    if (origin === "imported") return "已导入";
    return "结果";
}

export function canOpenCanvasNodePromptPanel(node: CanvasNodeData | null | undefined): boolean {
    if (!node || isCanvasCharacterCard(node)) return false;
    if (isCanvasMediaNode(node)) {
        return canvasMediaNodeRole(node) === "generator"
            || (canvasMediaNodeOrigin(node) === "generated" && Boolean((node.metadata?.composerContent || node.metadata?.prompt)?.trim()));
    }
    return node.type !== CanvasNodeType.Script
        && node.type !== CanvasNodeType.Markdown
        && node.type !== CanvasNodeType.Frame
        && node.type !== CanvasNodeType.BatchTable
        && node.type !== CanvasNodeType.Drawing
        && node.type !== CanvasNodeType.Panorama
        && node.type !== "art-critique";
}

/** Adds durable semantics to legacy media nodes without mutating the loaded snapshot. */
export function normalizeCanvasMediaNodeSemantics(node: CanvasNodeData): CanvasNodeData {
    if (!isCanvasMediaNode(node)) return node;
    const metadata = normalizeAudioSetting(node.metadata || {});
    const nodeRole = canvasMediaNodeRole(node);
    const resultOrigin = canvasMediaNodeOrigin(node);
    if (metadata === node.metadata && metadata.nodeRole === nodeRole && metadata.resultOrigin === resultOrigin) return node;
    return {
        ...node,
        metadata: {
            ...metadata,
            nodeRole: nodeRole || undefined,
            resultOrigin: resultOrigin || undefined,
        },
    };
}

export function normalizeCanvasMediaNodeSemanticsList(nodes: CanvasNodeData[]): CanvasNodeData[] {
    let changed = false;
    const normalized = nodes.map((node) => {
        const next = normalizeCanvasMediaNodeSemantics(node);
        changed ||= next !== node;
        return next;
    });
    return changed ? normalized : nodes;
}
