import { nanoid } from "nanoid";
import { assistantAttachmentFileKind } from "@/lib/assistant-attachment-files";
import localforage from "localforage";
import { parseAssetRecord } from "@/lib/asset-record";
import { decodeNovelText } from "@/lib/canvas/canvas-document";
import { creativeCopy } from "@/constants/creative-copy";
import { readUploadImageSize } from "@/lib/canvas/canvas-file-upload";
import { probeMediaMetadata, type MediaMetadata } from "@/lib/media-metadata";
import { assertUserScope, captureUserScope, type CapturedUserScope } from "@/lib/user-scope-guard";
import { ownedResourceIdFromMediaRef, refreshResource, resourceFileUrl, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { ApiError } from "@/services/api/request";
import { getWorkspaceAsset, putWorkspaceAsset } from "@/services/api/workspace-data";
import { runAssetStoreProjection, useAssetStore, type Asset } from "@/stores/use-asset-store";
import { mergeWorkspaceAssetReceipt } from "@/services/workspace-asset-repository";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AssistantAttachment, AssistantAttachmentPurpose, AssistantSkillSelection } from "@/services/api/agent-assistant";

export const ASSISTANT_ATTACHMENT_PURPOSES: { value: AssistantAttachmentPurpose; label: string }[] = [
    { value: "analysis", label: "仅分析" }, { value: "character", label: "人物参考" }, { value: "scene", label: "场景参考" },
    { value: "style", label: "风格参考" }, { value: "motion", label: "运镜参考" }, { value: "first-frame", label: "首帧" },
    { value: "last-frame", label: "尾帧" }, { value: "rhythm", label: "节奏参考" }, { value: "sound", label: "声音参考" },
];
export function assistantAttachmentPurposes(kind: AssistantAttachment["kind"]) {
    const allowed: Record<AssistantAttachment["kind"], AssistantAttachmentPurpose[]> = {
        image: ["analysis", "character", "scene", "style", "first-frame", "last-frame"],
        video: ["analysis", "character", "scene", "style", "motion", "rhythm"],
        audio: ["analysis", "rhythm", "sound"],
        file: ["analysis"],
    };
    return ASSISTANT_ATTACHMENT_PURPOSES.filter(item => allowed[kind].includes(item.value));
}
export function attachmentRangeError(attachment: AssistantAttachment): string | null {
    if (attachment.start === undefined && attachment.end === undefined) return null;
    const start = attachment.start ?? 0, end = attachment.end;
    if (!Number.isFinite(start) || start < 0 || end === undefined || !Number.isFinite(end) || end <= start) return "请填写有效的起止时间（秒）";
    if (attachment.durationMs && end * 1000 > attachment.durationMs + 50) return "结束时间超过素材时长";
    return null;
}
// 与消息附件预览同一上限：素材记录只存开头一段正文，原文件仍在资源里。
const TEXT_ATTACHMENT_CONTENT_BYTES = 256 * 1024;
async function readTextAttachmentContent(file: File) {
    const text = decodeNovelText(await file.slice(0, TEXT_ATTACHMENT_CONTENT_BYTES).arrayBuffer(), { partial: true });
    return { content: text, truncated: file.size > TEXT_ATTACHMENT_CONTENT_BYTES };
}
export async function uploadAssistantAttachment(file: File, expected = captureUserScope(), identity = nanoid(), onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<AssistantAttachment> {
    const kind = assistantAttachmentFileKind(file);
    if (!kind) throw new Error("不支持此文件格式，请选择支持的媒体或纯文本文件");
    assertUserScope(expected);
    signal?.throwIfAborted();
    const metadata: MediaMetadata | undefined = kind === "file" ? undefined : kind === "image" ? await readUploadImageSize(file) : await probeMediaMetadata(file);
    const text = kind === "file" ? await readTextAttachmentContent(file) : undefined;
    assertUserScope(expected);
    signal?.throwIfAborted();
    const resource = await uploadResourceFile(file, kind, { ...metadata, fileName: file.name, idempotencyKey: `assistant:${identity}`, expectedScope: expected, signal }, onProgress);
    assertUserScope(expected);
    if (!resource.id || resource.status !== "ready") throw new Error("素材文件尚未保存成功，请重试上传");
    const url = resourceFileUrl(resource.id), now = new Date().toISOString();
    const positive = (value?: number) => value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
    const durationMs = positive(resource.durationMs) ?? metadata?.durationMs;
    const asset = parseAssetRecord({ id: identity, kind: kind === "file" ? "text" : kind, title: file.name, coverUrl: kind === "image" ? url : "", category: "material", tags: [], status: "confirmed",
        source: creativeCopy.creationName, createdAt: now, updatedAt: now, ...(text?.truncated ? { note: "原文件超过 256 KB，这里只保存了开头部分。" } : {}),
        data: text ? { content: text.content, storageKey: resourceStorageKey(resource.id), mimeType: resource.mimeType || file.type || "text/plain", bytes: resource.size || file.size } : { ...(kind === "image" ? { dataUrl: url } : { url }), storageKey: resourceStorageKey(resource.id),
            width: metadata?.width ?? positive(resource.width) ?? 0, height: metadata?.height ?? positive(resource.height) ?? 0,
            durationMs, bytes: resource.size || file.size, mimeType: resource.mimeType || file.type },
    });
    await persistAssistantAttachmentAsset(asset, expected, signal);
    return { resourceId: resource.id, assetId: identity, kind, name: file.name, mimeType: resource.mimeType || file.type, bytes: resource.size || file.size,
        ...(kind === "image" ? { width: metadata?.width ?? resource.width, height: metadata?.height ?? resource.height } : {}), durationMs, purpose: "analysis" };
}
async function persistAssistantAttachmentAsset(asset: Asset, expected: CapturedUserScope, signal?: AbortSignal) {
    assertUserScope(expected);
    signal?.throwIfAborted();
    const identity = asset.id;
    const receipt = await putWorkspaceAsset(identity, asset, { expectedScope: expected, signal });
    assertUserScope(expected);
    if (receipt.asset?.id !== identity) throw new Error("素材登记没有完成，请重新读取素材库后再试");
    // This is an accepted canonical write, not a second asset or a new local draft.
    runAssetStoreProjection(() => useAssetStore.setState(state => {
        const live = state.assets.find(item => item.id === identity);
        const saved = live || parseAssetRecord({ ...asset, ...mergeWorkspaceAssetReceipt(asset, asset, receipt.asset),
            createdAt: receipt.asset.createdAt || asset.createdAt, updatedAt: receipt.asset.updatedAt || asset.updatedAt });
        return { assets: live ? state.assets : [...state.assets, saved] };
    }));
}
export async function referenceAssistantImageResource(resourceId: string, name: string, expected = captureUserScope()): Promise<AssistantAttachment> {
    assertUserScope(expected);
    if (!resourceId.trim()) throw new Error("参考图片缺少资源 ID，请重新选择作品");
    // 同一灵感资源使用稳定素材 ID；读取已有记录，避免重复登记或覆盖用户的素材编辑。
    const identity = `inspiration-${resourceId}`;
    let existing: Asset | undefined;
    try {
        existing = parseAssetRecord((await getWorkspaceAsset(identity, undefined, { expectedScope: expected })).asset);
    } catch (error) {
        if (!(error instanceof ApiError) || (error.status !== 404 && error.code !== 404)) throw error;
    }
    assertUserScope(expected);
    if (existing && (existing.kind !== "image" || ownedResourceIdFromMediaRef(existing.data.storageKey, existing.data.dataUrl) !== resourceId)) {
        throw new Error("参考图片的素材关联已变化，请从素材库重新选择");
    }
    const resource = await refreshResource(resourceId, { expectedScope: expected });
    assertUserScope(expected);
    if (resource.id !== resourceId || resource.status !== "ready" || resource.kind !== "image" || !resource.mimeType?.startsWith("image/")) {
        throw new Error("参考图片尚未就绪或已不可用，请重新选择作品");
    }
    if (!existing) {
        const url = resourceFileUrl(resourceId), now = new Date().toISOString();
        const asset = parseAssetRecord({ id: identity, kind: "image", title: name, coverUrl: url, category: "material", tags: [], status: "confirmed",
            source: "灵感作品", createdAt: now, updatedAt: now,
            data: { dataUrl: url, storageKey: resourceStorageKey(resourceId), width: resource.width, height: resource.height, bytes: resource.size, mimeType: resource.mimeType },
        });
        await persistAssistantAttachmentAsset(asset, expected);
    }
    return { resourceId, assetId: identity, kind: "image", name, mimeType: resource.mimeType, bytes: resource.size, width: resource.width, height: resource.height, purpose: "style" };
}
export function attachmentFromCanvasReference(reference: CanvasResourceReference): AssistantAttachment {
    if (!["image", "video", "audio"].includes(reference.kind)) throw new Error("请选择图片、视频或音频素材");
    const resourceId = ownedResourceIdFromMediaRef(reference.storageKey, reference.mediaUrl || reference.previewUrl);
    if (!resourceId) throw new Error("这个素材还没有保存到工作区，请先保存素材");
    return { resourceId, kind: reference.kind as AssistantAttachment["kind"], name: reference.title || reference.label, mimeType: "", bytes: 0,
        ...(reference.resourceMetadata?.width && reference.resourceMetadata?.height ? { width: reference.resourceMetadata.width, height: reference.resourceMetadata.height } : {}),
        purpose: "analysis", ...(reference.assetId ? { assetId: reference.assetId } : { nodeId: reference.nodeId }) };
}
const drafts = localforage.createInstance({ name: "vetra-assistant-input", storeName: "drafts" });
const draftWrites = new Map<string, Promise<unknown>>();
export type CreationInputSettings = { mode: "text" | "image" | "video"; image: { model: string; count: number; options: Record<string, string>; sizeManuallySelected?: boolean }; video: { model: string; count: number; options: Record<string, string> } };
export type PendingCreationGeneration = {
    requestId: string;
    conversationId: string;
    text: string;
    attachments: AssistantAttachment[];
    skills: AssistantSkillSelection[];
    skillMode?: "default" | "disabled" | "explicit";
    kind: "image" | "video";
    phase: "sending" | "preparing" | "submitting" | "reconciling";
    /** True only after the browser has invoked the image/video generation endpoint. */
    requestDispatched?: boolean;
    createdAt: string;
    originTurnId?: string;
    /** Set when this request answers an earlier preparation's question. */
    clarification?: { question: string; answer: string; fromTurnId: string };
    /** Set when the user chose to generate after an earlier preparation replied in text. */
    confirmation?: { fromTurnId: string };
    /** 从输入框发出：准备轮次受理时输入框已清空，生成被拒绝时要把内容放回输入框。 */
    fromInput?: boolean;
    imageSizeManuallySelected?: boolean;
    preferences: { requestId: string; model: string; count: number; options: Record<string, string> };
};
export type AssistantInputDraft = { text: string; attachments: AssistantAttachment[]; skills: AssistantSkillSelection[]; selectedNodeIds?: string[]; skillMode?: "default" | "disabled" | "explicit"; clientRequestId?: string; creation?: CreationInputSettings; pendingGeneration?: PendingCreationGeneration };
export async function readAssistantInputDraft(canvasId: string, expected: CapturedUserScope) {
    const key = `${expected.userScope}:${canvasId}`;
    await draftWrites.get(key)?.catch(() => undefined);
    const draft = await drafts.getItem<AssistantInputDraft>(key); assertUserScope(expected); return draft;
}
export async function saveAssistantInputDraft(canvasId: string, draft: AssistantInputDraft, expected: CapturedUserScope) {
    assertUserScope(expected);
    const key = `${expected.userScope}:${canvasId}`;
    const write = (draftWrites.get(key) || Promise.resolve()).catch(() => undefined).then(async () => {
        assertUserScope(expected); await drafts.setItem(key, draft); assertUserScope(expected);
    });
    draftWrites.set(key, write);
    try { await write; } finally { if (draftWrites.get(key) === write) draftWrites.delete(key); }
}
