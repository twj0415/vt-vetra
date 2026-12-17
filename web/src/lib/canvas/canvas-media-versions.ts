import { nanoid } from "nanoid";

import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { currentMediaVersion, mediaResultMetadata, mediaVersionOrigin } from "@/lib/canvas/canvas-node-semantics";
import { resetGenerationTaskMetadata } from "@/lib/canvas/canvas-project-generation";
import { CanvasNodeType, type CanvasMediaVersion, type CanvasMediaVersionGeneration, type CanvasMediaVersionMedia, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

export { currentMediaVersion };

/** 每个节点最多保留的版本数；超出时丢弃最早的非当前版本，资源是否回收仍由引用检查决定。 */
export const MEDIA_VERSION_LIMIT = 30;

const MEDIA_KEYS = ["content", "storageKey", "previewContent", "mimeType", "bytes", "durationMs", "hasAudio", "naturalWidth", "naturalHeight", "videoPreview", "imageRotation", "assetId"] as const satisfies readonly (keyof CanvasMediaVersionMedia)[];

const GENERATION_KEYS = ["prompt", "model", "size", "quality", "seconds", "references", "taskId", "taskDurationMs"] as const satisfies readonly (keyof CanvasMediaVersionGeneration)[];

// 已有资源引用时不在历史里重复保存大段 data URL，展示时通过 storageKey 读取。
const INLINE_DATA_URL_LIMIT = 2048;

type MediaVersionSource = CanvasMediaVersion["source"];

/** 只有单个图片、视频、音频节点有版本；批量结果和分层素材各自是独立节点。 */
export function isMediaVersionNode(node: CanvasNodeData | null | undefined): node is CanvasNodeData {
    if (!node) return false;
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) return false;
    return !node.metadata?.isBatchRoot && !node.metadata?.batchRootId;
}

function hasMedia(media: Pick<CanvasNodeMetadata, "content" | "storageKey"> | undefined) {
    return Boolean(media?.storageKey || media?.content);
}

/** blob: 只在本次页面会话有效；超长 data URL 会让画布快照膨胀。 */
function transientMediaUrl(value: string | undefined) {
    return Boolean(value && (value.startsWith("blob:") || (value.startsWith("data:") && value.length > INLINE_DATA_URL_LIMIT)));
}

function snapshotMedia(metadata: CanvasNodeMetadata | undefined): CanvasMediaVersionMedia {
    const media: CanvasMediaVersionMedia = {};
    for (const key of MEDIA_KEYS) {
        const value = metadata?.[key];
        if (value !== undefined && value !== null && value !== "") Object.assign(media, { [key]: value });
    }
    // 有 storageKey 时不把临时地址和大段内联数据写进历史，展示和切换时再按 storageKey 读取。
    if (media.storageKey && transientMediaUrl(media.content)) delete media.content;
    if (media.storageKey && transientMediaUrl(media.previewContent)) delete media.previewContent;
    if (media.videoPreview?.storageKey && transientMediaUrl(media.videoPreview.content)) media.videoPreview = { ...media.videoPreview, content: "" };
    return media;
}

function snapshotGeneration(metadata: CanvasNodeMetadata | undefined): CanvasMediaVersionGeneration | undefined {
    const generation: CanvasMediaVersionGeneration = {};
    for (const key of GENERATION_KEYS) {
        const value = metadata?.[key];
        if (value !== undefined && value !== null && value !== "") Object.assign(generation, { [key]: value });
    }
    // 参考列表只用于展示数量，内联的大图不进历史。
    if (generation.references) generation.references = generation.references.filter((reference) => !transientMediaUrl(reference));
    return Object.keys(generation).length ? generation : undefined;
}

function inferSource(metadata: CanvasNodeMetadata | undefined): MediaVersionSource {
    if (metadata?.resultOrigin === "generated") return "generate";
    if (metadata?.resultOrigin === "upload") return "upload";
    return metadata?.taskId || metadata?.generationType || metadata?.taskDurationMs ? "generate" : "upload";
}

export function listMediaVersions(node: CanvasNodeData | null | undefined): CanvasMediaVersion[] {
    return [...(node?.metadata?.mediaVersions || [])].sort((left, right) => left.number - right.number);
}

/** 有可回看的版本（不只是当前显示的那一个）时才提供版本入口。 */
export function hasMediaVersionHistory(node: CanvasNodeData | null | undefined) {
    if (!isMediaVersionNode(node)) return false;
    const current = currentMediaVersion(node);
    return (node.metadata?.mediaVersions || []).some((version) => version.id !== current?.id);
}

function trimVersions(versions: CanvasMediaVersion[], keepId: string) {
    if (versions.length <= MEDIA_VERSION_LIMIT) return versions;
    const sorted = [...versions].sort((left, right) => left.number - right.number);
    const removed = new Set(sorted.filter((version) => version.id !== keepId).slice(0, versions.length - MEDIA_VERSION_LIMIT).map((version) => version.id));
    return versions.filter((version) => !removed.has(version.id));
}

/** 把节点当前媒体登记为版本并设为当前；同一资源只登记一次。 */
export function ensureCurrentMediaVersion(node: CanvasNodeData, options: { source?: MediaVersionSource; now?: string } = {}): CanvasNodeData {
    if (!isMediaVersionNode(node) || !hasMedia(node.metadata)) return node;
    const versions = node.metadata?.mediaVersions || [];
    const existing = currentMediaVersion(node);
    if (existing) {
        // 素材绑定、尺寸探测等会在登记之后补到节点上，同一资源再次登记时刷新快照。
        const media = { ...existing.media, ...snapshotMedia(node.metadata) };
        const sameMedia = MEDIA_KEYS.every((key) => (typeof media[key] === "object" ? JSON.stringify(media[key]) === JSON.stringify(existing.media[key]) : media[key] === existing.media[key]));
        if (sameMedia && existing.id === node.metadata?.currentMediaVersionId) return node;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                mediaVersions: sameMedia ? versions : versions.map((version) => (version.id === existing.id ? { ...version, media } : version)),
                currentMediaVersionId: existing.id,
            },
        };
    }
    const version: CanvasMediaVersion = {
        id: nanoid(),
        number: versions.reduce((max, item) => Math.max(max, item.number), 0) + 1,
        createdAt: options.now || node.metadata?.taskCompletedAt || new Date().toISOString(),
        source: options.source || inferSource(node.metadata),
        media: snapshotMedia(node.metadata),
        generation: snapshotGeneration(node.metadata),
    };
    return { ...node, metadata: { ...node.metadata, mediaVersions: trimVersions([...versions, version], version.id), currentMediaVersionId: version.id } };
}

/** 原位替换媒体前调用：保证旧媒体已进入历史，返回需要带进新状态的版本字段。 */
export function mediaVersionFieldsBeforeReplace(node: CanvasNodeData | null | undefined): Pick<CanvasNodeMetadata, "mediaVersions" | "currentMediaVersionId"> {
    if (!node || !isMediaVersionNode(node) || !hasMedia(node.metadata)) return {};
    const recorded = ensureCurrentMediaVersion(node);
    return { mediaVersions: recorded.metadata?.mediaVersions, currentMediaVersionId: recorded.metadata?.currentMediaVersionId };
}

/** 原位生成的结果提交后登记为当前版本；只处理已有历史的节点，失败和生成中的不登记。 */
export function recordCommittedMediaVersion(node: CanvasNodeData): CanvasNodeData {
    const status = node.metadata?.status;
    if (!node.metadata?.mediaVersions?.length || status === "loading" || status === "error") return node;
    return ensureCurrentMediaVersion(node, { source: "generate" });
}

/** 上传替换：旧媒体先入历史，新媒体作为当前版本；媒体类型变化时旧历史不再有意义。 */
export function recordReplacedMediaVersion(previous: CanvasNodeData | undefined, next: CanvasNodeData): CanvasNodeData {
    if (!previous || previous.type !== next.type || !hasMedia(previous.metadata)) {
        return { ...next, metadata: { ...next.metadata, mediaVersions: undefined, currentMediaVersionId: undefined } };
    }
    const carried = { ...next, metadata: { ...next.metadata, ...mediaVersionFieldsBeforeReplace(previous) } };
    return ensureCurrentMediaVersion(carried, { source: "upload" });
}

export type MediaVersionBlock = "locked" | "loading";

export function mediaVersionBlock(node: CanvasNodeData | null | undefined): MediaVersionBlock | null {
    if (node?.metadata?.locked) return "locked";
    if (node?.metadata?.status === "loading" || node?.metadata?.fileUpload === "uploading") return "loading";
    return null;
}

export const MEDIA_VERSION_BLOCK_REASON: Record<MediaVersionBlock, string> = {
    locked: "节点已锁定，解锁后才能切换或删除版本",
    loading: "节点正在生成或上传，完成后才能切换版本",
};

function adoptedGeometry(node: CanvasNodeData, media: CanvasMediaVersionMedia) {
    const keepSize = node.type === CanvasNodeType.Audio || node.metadata?.freeResize || node.metadata?.locked;
    const width = media.naturalWidth;
    const height = media.naturalHeight;
    if (keepSize || !width || !height) return { width: node.width, height: node.height, position: node.position };
    // 没手动定过尺寸的图片节点，画布加载图片后会校正成 fitNodeSize(原图尺寸)（canvas-node-content 的 fitToImage）；
    // 直接算到同一结果，切换后不再跳一次尺寸，也不多出一步撤销。
    // 手动定过尺寸的节点保持最长边、按版本比例换算。两种情况都以中心为准，横竖图切换时节点不跳位。
    const longest = Math.max(node.width, node.height);
    const next = node.type === CanvasNodeType.Image && !node.metadata?.manualSize
        ? fitNodeSize(width, height)
        : width >= height ? { width: longest, height: Math.round((longest * height) / width) } : { width: Math.round((longest * width) / height), height: longest };
    return { ...next, position: { x: node.position.x + (node.width - next.width) / 2, y: node.position.y + (node.height - next.height) / 2 } };
}

function versionMetadata(previous: CanvasNodeMetadata | undefined, version: CanvasMediaVersion, media: CanvasMediaVersionMedia) {
    // 旧任务绑定会让任务同步把节点重新标成失败或生成中，切换后解除绑定。
    const metadata = mediaResultMetadata(mediaVersionOrigin(version), resetGenerationTaskMetadata(previous, "success"));
    for (const key of MEDIA_KEYS) Object.assign(metadata, { [key]: media[key] });
    return metadata;
}

/** 切换到指定版本：换媒体和来源，保留提示词和下一次生成参数。 */
export function adoptMediaVersion(node: CanvasNodeData, versionId: string, resolved: Partial<CanvasMediaVersionMedia> = {}): CanvasNodeData | null {
    const version = node.metadata?.mediaVersions?.find((item) => item.id === versionId);
    if (!version || !hasMedia(version.media)) return null;
    const media = { ...version.media, ...resolved };
    const metadata = versionMetadata(ensureCurrentMediaVersion(node).metadata, version, media);
    metadata.currentMediaVersionId = version.id;
    return { ...node, ...adoptedGeometry(node, media), metadata };
}

/** 删除非当前版本；当前版本不能删除。 */
export function removeMediaVersion(node: CanvasNodeData, versionId: string): CanvasNodeData | null {
    const versions = node.metadata?.mediaVersions || [];
    if (!versions.some((version) => version.id === versionId) || currentMediaVersion(node)?.id === versionId) return null;
    return { ...node, metadata: { ...node.metadata, mediaVersions: versions.filter((version) => version.id !== versionId) } };
}

/** 把某个版本取出为独立节点，放在原节点右侧，不带版本历史和任务绑定。 */
export function createNodeFromMediaVersion(node: CanvasNodeData, versionId: string, resolved: Partial<CanvasMediaVersionMedia> = {}, id = nanoid()): CanvasNodeData | null {
    const version = node.metadata?.mediaVersions?.find((item) => item.id === versionId);
    if (!version || !hasMedia(version.media)) return null;
    const media = { ...version.media, ...resolved };
    const metadata = versionMetadata(node.metadata, version, media);
    delete metadata.mediaVersions;
    delete metadata.currentMediaVersionId;
    delete metadata.generationEffectKeys;
    delete metadata.versionOfNodeId;
    delete metadata.versionLabel;
    delete metadata.versionPrimary;
    delete metadata.locked;
    // 同一资源可能被多个节点引用，取出的节点需要重新登记自己的项目素材。
    delete metadata.assetId;
    metadata.prompt = version.generation?.prompt ?? metadata.prompt;
    metadata.composerContent = version.generation?.prompt ?? metadata.composerContent;
    metadata.copiedFromNodeId = node.id;
    const geometry = adoptedGeometry({ ...node, metadata: { ...node.metadata, locked: false, freeResize: false } }, media);
    return {
        ...node,
        id,
        parentId: undefined,
        title: `${node.title.replace(/ · V\d+$/, "")} · V${version.number}`,
        width: geometry.width,
        height: geometry.height,
        position: { x: node.position.x + node.width + 48, y: node.position.y },
        metadata,
    };
}
