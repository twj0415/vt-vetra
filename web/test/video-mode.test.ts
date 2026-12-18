import { expect, test } from "bun:test";
import manifest from "../../plugin-packages/comfyui-video/manifest.json";
import autoDL from "../../plugin-packages/autodl-video/manifest.json";
import { activeVideoMode, availableVideoModes, videoBindings, videoModeIssue, videoModeLabel, type VideoSelection } from "@/lib/video-mode";
import { createModelChannel, defaultConfig, generationConfigIssue } from "@/stores/use-config-store";
import { modelCatalogRequestURL, serviceConnectionError, serviceModelProfile } from "@/lib/model-service-presets";
import { changeModelProtocol } from "@/lib/channel-model-catalog";
import { type ModelProtocolDefinition } from "@/lib/model-protocols";
import { buildVideoGenerationMetadata } from "@/lib/canvas/canvas-project-generation";
import { buildCreationGeneration, creationVideoIntent } from "@/services/creation-generation";
import { creationAttachmentLimit, insertCreationMaterial } from "@/pages/create/creation-upload";
import type { CreationInputSettings } from "@/services/assistant-attachments";
import { type CanvasNodeData } from "@/types/canvas";
import type { AssistantAttachment } from "@/services/api/agent-assistant";

const provider = manifest.contributes.providers[0];
const definition = { value: provider.id, capability: "video", authType: provider.auth.type, modelCapabilities: provider.modelCapabilities } as ModelProtocolDefinition;
const id = manifest.contributes.workflows[0].id;
const channel = createModelChannel({ id: "instance", baseUrl: "https://example.com/comfy" });
const manualProfile = serviceModelProfile(channel, { id }, [definition], "video");
const profile = changeModelProtocol(manualProfile, "video", definition);
const video = profile.capabilityConfig!.video!;
const model = `${channel.id}::${id}`;
const config = { ...defaultConfig, model, videoModel: model, channels: [{ ...channel, models: [id], modelProfiles: [profile] }], size: "16:9", vquality: "480p", videoSeconds: "5" };
const pair = { imageCount: 2, videoCount: 0, audioCount: 0 };
const attachments: AssistantAttachment[] = ["a", "b"].map(assetId => ({ assetId, resourceId: `file-${assetId}`, name: assetId, kind: "image", bytes: 120, mimeType: "image/png", purpose: "scene" }));

test("先传尾帧再粘贴首帧，替换和交换均保留正确的图片角色", () => {
    const settings: CreationInputSettings = { mode: "video", image: { model: "", count: 1, options: {} }, video: { model, count: 1, options: { videoIntent: JSON.stringify({ videoMode: "image_to_video" }) } } };
    const tail = insertCreationMaterial([], settings, attachments[0], { role: "last", model });
    const intent = (result: typeof tail) => JSON.parse(creationVideoIntent({ ...config, videoIntent: result.creation?.video.options.videoIntent }, result.attachments)!);
    expect(intent(tail).videoEndFrameNodeId).toBe("a");
    const frames = insertCreationMaterial(tail.attachments, tail.creation, attachments[1]);
    expect(intent(frames)).toMatchObject({ videoStartFrameNodeId: "b", videoEndFrameNodeId: "a" });
    const swapped = insertCreationMaterial(frames.attachments, frames.creation, attachments[1], { role: "last", replaceId: "a", model });
    expect(swapped.attachments.length).toBe(2);
    expect(intent(swapped)).toMatchObject({ videoStartFrameNodeId: "a", videoEndFrameNodeId: "b" });
    const replacement = { ...attachments[0], assetId: "c", resourceId: "file-c" };
    const replaced = insertCreationMaterial(swapped.attachments, swapped.creation, replacement, { role: "last", replaceId: "b", model });
    expect(replaced.attachments.map(item => item.assetId)).toEqual(["a", "c"]);
    expect(intent(replaced)).toMatchObject({ videoStartFrameNodeId: "a", videoEndFrameNodeId: "c" });
});

test("ComfyUI H3 is configurable on a third-party channel using the installed protocol", () => {
    const configured = config.channels[0]!;
    expect(manualProfile.protocol).toBeUndefined();
    expect(serviceConnectionError(configured, { protocols: [definition] })).toBe("");
    expect(serviceModelProfile(configured, { id }, [definition])).toMatchObject({ protocol: provider.id, authType: "none" });
    expect(modelCatalogRequestURL(configured)).toBe("https://example.com/comfy/object_info");
    expect(modelCatalogRequestURL({ ...channel, interfaceType: provider.id })).toBe("https://example.com/comfy/object_info");
    expect(modelCatalogRequestURL(channel)).toBe("https://example.com/comfy/v1/models");
    expect(generationConfigIssue(config, model)).toBeUndefined();
    expect(availableVideoModes(video).map(mode => videoModeLabel(mode, video))).toEqual(["文生视频", "全能参考", "首尾帧"]);
    expect(creationAttachmentLimit("video", profile.capabilityConfig)).toBe(12);
    expect(videoModeIssue(video, "reference_to_video", { imageCount: 9, videoCount: 3, audioCount: 1 })).toContain("12");
    expect(videoModeIssue(video, "text_to_video", pair)).toContain("移除");
    expect(videoBindings(video, { imageCount: 0, videoCount: 0, audioCount: 1 }, [], {}).videoEditOperation).toBe("audio_to_video");
});

test("AutoDL uses the third-party video profile with explicit H3 terms and mixed references", async () => {
    const plugin = autoDL.contributes.providers[0];
    const protocol = { value: plugin.id, capability: "video", authType: plugin.auth.type, modelCapabilities: plugin.modelCapabilities } as ModelProtocolDefinition;
    const name = "minimax-h3-cloud";
    const profile = changeModelProtocol({ model: name, capability: "video" }, "video", protocol);
    const gateway = { ...channel, models: [name], modelProfiles: [profile] };
    const video = profile.capabilityConfig!.video!;
    expect(availableVideoModes(video).map(mode => videoModeLabel(mode, video))).toEqual(["文生视频", "全能参考", "首尾帧"]);
    expect(serviceConnectionError(gateway, { protocols: [protocol] })).toBe("");
    expect(videoModeIssue(video, "reference_to_video", { imageCount: 0, videoCount: 0, audioCount: 1 })).toContain("图片或视频");
    const key = `${channel.id}::${name}`;
    const settings = { ...config, model: key, videoModel: key, channels: [gateway] };
    await expect(buildCreationGeneration("chat", "video", "湖面", 1, settings, [])).rejects.toThrow("使用条款");
    const scope = JSON.stringify([channel.id, name, plugin.id]);
    const accepted = { ...settings, generationParameters: JSON.stringify({ scope, values: { accepted_terms: true } }) };
    const { request } = await buildCreationGeneration("chat", "video", "湖面", 1, accepted, attachments);
    expect(request.input?.metadata).toMatchObject({ videoEditOperation: "reference_to_video", providerOptions: { "autodl-video": { accepted_terms: true, prompt_mode: "jimeng" } } });
    expect(request.input?.config).toMatchObject({ interfaceType: "autodl-video", model: name });
    const canvas = buildVideoGenerationMetadata({ metadata: { videoMode: "image_to_video", videoEndFrameNodeId: "a" } } as CanvasNodeData, {
        referenceImages: [{ id: "a", name: "a", dataUrl: "", type: "image/png" }], referenceVideos: [], referenceAudios: [],
    }, accepted);
    expect(canvas).toMatchObject({ videoEditOperation: "image_to_video", videoEndFrameNodeId: "a" });
});

test("creation and canvas submit the same two images as references or reversed keyframes", async () => {
    const selections: VideoSelection[] = [{}, { videoMode: "reference_to_video" }, { videoMode: "image_to_video", videoStartFrameNodeId: "b", videoEndFrameNodeId: "a" }];
    for (const selection of selections) {
        const videoIntent = creationVideoIntent({ ...config, videoIntent: JSON.stringify(selection) }, attachments);
        const { draft, request } = await buildCreationGeneration("chat", "video", "湖面", 1, { ...config, videoIntent }, attachments);
        const canvas = buildVideoGenerationMetadata({ metadata: selection } as CanvasNodeData, {
            referenceImages: attachments.map(item => ({ id: item.assetId!, name: item.name, dataUrl: "", type: item.mimeType })), referenceVideos: [], referenceAudios: [],
        }, config);
        expect(draft.options.videoIntent).toBe(videoIntent);
        expect(request.operation).toBe(selection.videoMode ?? "reference_to_video");
        expect(canvas.videoEditOperation).toBe(request.operation);
        expect(canvas.videoStartFrameNodeId).toBe(selection.videoStartFrameNodeId);
        expect(canvas.videoEndFrameNodeId).toBe(selection.videoEndFrameNodeId);
        expect(request.input?.metadata).toMatchObject({ videoMode: request.operation, ...selection });
    }
});

test("manual intent survives removal, rejects stale frames and follows the selected provider", () => {
    const single = { ...pair, imageCount: 1 };
    const frames = { videoMode: "image_to_video" as const, videoStartFrameNodeId: "a", videoEndFrameNodeId: "b" };
    expect(activeVideoMode(video, single, frames)).toBe("image_to_video");
    expect(() => videoBindings(video, single, ["b"], frames)).toThrow("首帧");
    expect(videoBindings(video, single, ["b"], { videoMode: "reference_to_video" }).videoStartFrameNodeId).toBeUndefined();
    const limited = { ...video, operations: ["image_to_video"], endFrame: false };
    expect(availableVideoModes(limited)).toEqual(["image_to_video"]);
    expect(videoModeLabel("image_to_video", limited)).toBe("首帧生成");
    expect(() => videoBindings(limited, pair, ["a", "b"], frames)).toThrow("上限");
    expect(() => videoBindings(limited, single, ["a"], { videoMode: "reference_to_video" })).toThrow("不支持");
});
