import { prepareBackendGenerationTask } from "./api/generation-task";
import { creationChatApi, type CreationDraft, type CreationGenerationIntent } from "./api/creation-chat";
import type { AssistantAttachment, AssistantGenerationTemplate, GenerationContext, GenerationReferenceRole } from "./api/agent-assistant";
import type { AiConfig } from "@/stores/use-config-store";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { creationVideoSelection, videoBindings, type VideoSelection } from "@/lib/video-mode";
import { isMetasoVideoUpgrade } from "@/lib/generation-parameters";
import { generationContextOptions } from "@/lib/generation-context-options";
import { MEDIA_KIND_LABELS } from "@/constants/labels";

const referencePurposes: Record<GenerationReferenceRole, AssistantAttachment["purpose"]> = {
    "edit-target": "analysis", identity: "character", style: "style", composition: "scene",
    "first-frame": "first-frame", "last-frame": "last-frame", motion: "motion", audio: "sound",
};

// Freeze the displayed frame order before preparation can reorder attachments.
export function creationVideoIntent(config: AiConfig, attachments: AssistantAttachment[]): string | undefined {
    if (isMetasoVideoUpgrade(config)) return undefined;
    const profile = modelCapabilityConfigFor(config, config.model).video;
    if (!profile) return undefined;
    const selection = creationVideoSelection(config.videoIntent);
    const images = attachments.filter(item => item.kind === "image");
    const videos = attachments.filter(item => item.kind === "video");
    const audioCount = attachments.filter(item => item.kind === "audio").length;
    // With no current media, an automatic request may inherit earlier references from chat.
    if (!selection.videoMode && !images.length && !videos.length && !audioCount) return undefined;
    const bindings = videoBindings(profile, { imageCount: images.length, videoCount: videos.length, audioCount },
        images.map(item => item.assetId || item.resourceId), selection);
    const intent: VideoSelection = {
        videoMode: bindings.videoMode,
        videoStartFrameNodeId: bindings.videoStartFrameNodeId,
        videoEndFrameNodeId: bindings.videoEndFrameNodeId,
    };
    if (profile.videoSoundtrack && bindings.videoMode === "reference_to_video") {
        const muted = selection.videoMutedInputs?.filter(id => videos.some(v => (v.assetId || v.resourceId) === id));
        if (muted?.length) intent.videoMutedInputs = muted;
    }
    return JSON.stringify(intent);
}

function validateCreationIntent(operation: CreationGenerationIntent["operation"], references: CreationGenerationIntent["references"], attachments: AssistantAttachment[]) {
    if (references.length > 70 || references.length !== attachments.length
        || references.some((item, index) => item.resourceId !== attachments[index]?.resourceId)) throw new Error("生成意图与参考素材顺序不一致，请重新发送");
    const targets = references.filter(item => item.role === "edit-target").length;
    if (!["create", "edit", "reference"].includes(operation)
        || (operation === "create" && references.length !== 0)
        || (operation === "edit" && targets !== 1)
        || (operation === "reference" && (references.length === 0 || targets !== 0))) throw new Error("会话修改对象未通过校验，请重新发送");
    const seen = new Set<string>();
    const mapped = references.map((reference, index) => {
        const attachment = attachments[index];
        const purpose = referencePurposes[reference.role];
        const kind = reference.role === "audio" ? "audio" : reference.role === "motion" ? "video" : "image";
        if (!purpose || !reference.resourceId || seen.has(reference.resourceId) || attachment.kind !== kind) throw new Error("会话参考素材无效，请重新发送");
        seen.add(reference.resourceId);
        return { ...attachment, purpose };
    });
    if (references.some(item => item.role === "first-frame" || item.role === "last-frame") && operation !== "reference") throw new Error("首尾帧必须作为视频参考提交");
    if (references.filter(item => item.role === "first-frame").length > 1 || references.filter(item => item.role === "last-frame").length > 1) throw new Error("首帧和尾帧各只能选择一张图片");
    return mapped;
}

export function preparedCreationGeneration(context: GenerationContext, originalPrompt?: string) {
    if (context.status === "needs_clarification") throw new Error(context.question);
    if (context.status !== "ready") throw new Error("这条消息没有作为生成要求处理，未发起生成");
    if (originalPrompt !== undefined && context.rawPrompt !== originalPrompt.replace(/@\[skill:[^\]]+\]/g, "")) throw new Error("生成准备与当前输入不一致，请重新发送");
    const prompt = context.prompt;
    if (!prompt.trim()) throw new Error("会话生成要求无效，请重新发送");
    const intent: CreationGenerationIntent = { operation: context.operation, references: context.references.map(({ resourceId, role }) => ({ resourceId, role })) };
    const attachments = validateCreationIntent(intent.operation, intent.references, context.references.map(item => item.attachment));
    const counts = { image: 0, video: 0, audio: 0, file: 0 };
    const names = { ...MEDIA_KIND_LABELS, file: "文档" };
    const labels: Record<GenerationReferenceRole, string> = { "edit-target": "修改对象，保留未要求修改的内容", identity: "主体一致性参考", style: "风格参考", composition: "构图参考", "first-frame": "首帧", "last-frame": "尾帧", motion: "动作参考", audio: "声音参考" };
    const instructions = context.references.map(item => `${names[item.attachment.kind]}${++counts[item.attachment.kind]}：${labels[item.role]}`);
    return { prompt: [prompt.trim(), ...instructions].join("\n"), attachments, intent };
}

/** 生成用到、但不在本条消息里的参考素材（准备轮次从对话历史沿用的）。生成被拒绝时用这句话点名。 */
export function inheritedReferenceNote(used: AssistantAttachment[], sent: AssistantAttachment[]) {
    const own = new Set(sent.map(item => item.resourceId));
    const inherited = used.filter(item => !own.has(item.resourceId));
    if (!inherited.length) return "";
    const names = inherited.slice(0, 3).map(item => `「${item.name?.trim() || "未命名素材"}」`).join("、");
    return `本次还沿用了对话中之前的素材${names}${inherited.length > 3 ? `等 ${inherited.length} 个` : ""}作为参考，${inherited.length > 1 ? "它们" : "它"}不在输入框里。`;
}

// 创作页每个批次项只生成一张（后端 creation/chat.go 强制 count=1），固定批量模型每次必出 N 张，
// 两者无法同时满足；提交前直接说明，而不是让后端报“每次固定生成 N 张”。
function assertCreationImageModel(kind: "image" | "video", capability: ReturnType<typeof modelCapabilityConfigFor>) {
    const fixedOutputs = kind === "image" ? capability.image?.fixedOutputs || 0 : 0;
    if (fixedOutputs > 0) throw new Error(`该模型每次固定生成 ${fixedOutputs} 张，创作页暂不支持，请在画布中使用或换一个模型`);
}

export async function buildCreationGeneration(conversationId: string, kind: "image" | "video", prompt: string, count: number, config: AiConfig, attachments: AssistantAttachment[], intent?: CreationGenerationIntent) {
    if (!prompt.trim()) throw new Error("请填写生成描述");
    if (intent) {
        attachments = validateCreationIntent(intent.operation, intent.references, attachments);
        if ((kind === "video" && intent.operation === "edit") || (kind === "image" && intent.references.some(item => item.role === "first-frame" || item.role === "last-frame"))) throw new Error("当前创作类型不支持该参考用途");
    }
    if (!config.model) throw new Error("请先选择生成模型");
    const capability = modelCapabilityConfigFor(config, config.model);
    if (!capability[kind]) throw new Error("所选模型不支持当前创作类型，请重新选择");
    assertCreationImageModel(kind, capability);
    if (kind === "image" && capability.image) {
        const refs = capability.image.references;
        if (attachments.some(item => item.kind !== "image")) throw new Error("图片模式只支持参考图片，请移除其他素材或切换模式");
        if (attachments.length > refs.maxImages) throw new Error(`该图片模型最多支持 ${refs.maxImages} 张参考图`);
        if (attachments.some(item => item.bytes > refs.maxImageBytes)) throw new Error("参考图片超过当前模型的大小限制");
        if ([...prompt].length > refs.promptMaxChars) throw new Error(`该模型的描述不能超过 ${refs.promptMaxChars} 个字符`);
    }
    if (attachments.some(item => item.kind === "file")) throw new Error("文档不能直接参与媒体生成，请移除文档，或切换文本模式进行分析");
    if (attachments.some(item => item.start !== undefined || item.end !== undefined)) throw new Error("当前生成入口尚不支持片段参考，请选择完整素材");
    const refs = (kind: AssistantAttachment["kind"]) => attachments.filter(item => item.kind === kind).map(item => ({ id: item.assetId || item.resourceId, name: item.name, type: item.mimeType, storageKey: `resource:${item.resourceId}`, dataUrl: "", url: "", bytes: item.bytes, durationMs: item.durationMs }));
    const frame = (purpose: AssistantAttachment["purpose"]) => attachments.find(item => item.purpose === purpose);
    const start = frame("first-frame"), end = frame("last-frame");
    const images = refs("image"), videos = refs("video"), audios = refs("audio");
    const selection = creationVideoSelection(kind === "video" ? config.videoIntent : undefined);
    const bindings = kind === "video" && capability.video && !isMetasoVideoUpgrade(config) ? videoBindings(capability.video,
        { imageCount: images.length, videoCount: videos.length, audioCount: audios.length }, images.map(image => image.id), {
            ...selection,
            videoStartFrameNodeId: selection.videoStartFrameNodeId ?? (start && (start.assetId || start.resourceId)),
            videoEndFrameNodeId: selection.videoEndFrameNodeId ?? (end && (end.assetId || end.resourceId)),
        }) : undefined;
    const request = await prepareBackendGenerationTask({ mode: kind, prompt: prompt.trim(), config, metadata: {
        source: "creation-chat", conversationId, ...(intent ? { generationIntent: intent } : {}), ...bindings,
        ...(bindings && selection.videoMutedInputs?.length ? { videoMutedInputs: selection.videoMutedInputs.filter(id => videos.some(v => v.id === id)) } : {}),
    }, referenceImages: images, referenceVideos: videos, referenceAudios: audios });
    const requestConfig = request.input?.config as Record<string, unknown> | undefined;
    if (!requestConfig || typeof requestConfig !== "object" || Array.isArray(requestConfig)) throw new Error("生成请求参数无效，请重新选择模型");
    // 草稿与最终请求共用规范化后的值，避免 auto 等被协议省略的参数触发后端冲突。
    const effectiveOptions = generationContextOptions(requestConfig);
    const draft: CreationDraft = { id: "", expectedRevision: 0, conversationId, kind, prompt: prompt.trim(), model: config.model, count, options: effectiveOptions, references: attachments.map(item => item.resourceId), ...(intent ? { intent } : {}) };
    return { draft, request };
}

// The request as sent today, minus references and credentials. Go fills in the
// prepared references and submits it, so preparation finishing after the page
// closes still produces the generation.
export async function buildCreationGenerationTemplate(conversationId: string, kind: "image" | "video", prompt: string, config: AiConfig): Promise<AssistantGenerationTemplate> {
    if (!config.model) throw new Error("请先选择生成模型");
    const capability = modelCapabilityConfigFor(config, config.model);
    if (!capability[kind]) throw new Error("所选模型不支持当前创作类型，请重新选择");
    assertCreationImageModel(kind, capability);
    const request = await prepareBackendGenerationTask({ mode: kind, prompt: prompt.trim(), config, metadata: { source: "creation-chat", conversationId } }, true);
    const input = structuredClone(request.input || {}) as Record<string, unknown>;
    const requestConfig = input.config as Record<string, unknown> | undefined;
    if (requestConfig) for (const key of ["apiKey", "secretKey", "headers", "baseUrl"]) delete requestConfig[key];
    return { type: request.type || `canvas_${kind}`, operation: request.operation || kind, ...(request.provider ? { provider: request.provider } : {}), model: request.model || config.model,
        ...(request.logicalModelId ? { logicalModelId: request.logicalModelId } : {}), input };
}

export const submitCreationGeneration = creationChatApi.generate;
