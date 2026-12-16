import { expect, test } from "bun:test";
import { changeModelProtocol, channelCapabilityLimits, constrainChannelCapabilities, refreshModelCapabilities } from "../src/lib/channel-model-catalog";
import { metasoVideoUpgrades, serviceModelProfile } from "../src/lib/model-service-presets";
import { creationAttachmentLimit } from "../src/pages/create/creation-upload";
import { generationParameters } from "../src/lib/generation-parameters";
import { creationGenerationConfig, creationGenerationPreferences, creationOptionsForModelSwitch, creationParameterSummary } from "../src/pages/create/creation-generation-config";
import { buildCreationGenerationTemplate } from "../src/services/creation-generation";
import { resolveAudioSpeechSettings } from "../src/lib/audio-generation";
import { normalizeVideoValue, videoDurationOptions } from "../src/lib/model-capabilities";
import { createModelChannel, defaultConfig } from "../src/stores/use-config-store";
import { backendProviderConfig, prepareBackendGenerationTask } from "../src/services/api/generation-task";
import type { ModelProtocolDefinition } from "../src/lib/model-protocols";
import manifest from "../../plugin-packages/metaso/manifest.json";

const providers = manifest.contributes.providers.map(provider => ({ value: provider.id, capability: provider.capabilities[0], modelCapabilities: provider.modelCapabilities })) as unknown as ModelProtocolDefinition[];
const provider = providers.find(p => p.value === "metaso-video")!;
const model = "MiniMax-H3";
const site = createModelChannel({ id: "site", models: [model], baseUrl: "https://metaso.cn/api/minimax" });
const profile = serviceModelProfile(site, { id: model }, providers);

test("upgrades only supported legacy video models on the official Metaso channel", () => {
    const legacy = { ...profile, protocol: "minimax-video", displayName: "自定义名称", defaultOptions: { old: true } };
    const channel = { ...site, interfaceType: "minimax-video", models: [model, "other", "MiniMax-H3-Image"], modelProfiles: [legacy] };
    expect(metasoVideoUpgrades({ ...channel, baseUrl: "https://another.example" }, providers)).toEqual([]);
    expect(metasoVideoUpgrades(channel, [{ ...provider, enabled: false }])).toEqual([]);
    const upgrades = metasoVideoUpgrades(channel, providers);
    expect(upgrades.map(item => item.model)).toEqual([model]);
    expect(upgrades[0]).toMatchObject({ protocol: "metaso-video", displayName: "自定义名称" });
    expect(upgrades[0].capabilityConfig?.video?.duration.max).toBe(30);
    expect(upgrades[0].defaultOptions).toBeUndefined();
    expect(metasoVideoUpgrades({ ...channel, modelProfiles: upgrades }, providers)).toEqual([]);
    expect(legacy.protocol).toBe("minimax-video");
});

test("ID-only refresh reuses site limits while accepting new plugin defaults", () => {
    const current = refreshModelCapabilities(profile, provider, { id: model, maxImages: 5 });
    current.capabilityConfig!.video!.duration.default = 25;
    const newer = structuredClone(provider);
    newer.modelCapabilities![model].video!.duration.max = 20;
    const updated = refreshModelCapabilities(current, newer, { id: model });
    expect(updated.capabilityConfig!.video!.references.maxImages).toBe(5);
    expect(updated.capabilityConfig!.video!.duration).toMatchObject({ max: 20, default: 20 });
});

test("video attachment budgets follow the selected model", () => {
    const capability = (id: string) => serviceModelProfile(site, { id }, providers).capabilityConfig;
    expect(creationAttachmentLimit("video", capability("happywan"))).toBe(70);
    expect(creationAttachmentLimit("video", capability("seedance-2.5"))).toBe(50);
    expect(creationAttachmentLimit("text", capability("happywan"))).toBe(16);
});

test("a fresh creation uses channel defaults and a specific task can override them", () => {
    const edited = structuredClone(profile);
    const video = edited.capabilityConfig!.video!;
    video.duration.default = 12;
    video.defaultResolution = "768P";
    video.defaultRatio = "9:16";
    const config = { ...defaultConfig, channels: [{ ...site, modelProfiles: [edited] }], videoModel: `site::${model}`, videoSeconds: "5", size: "16:9", vquality: "480p" };
    expect(creationGenerationConfig(config, "video")).toMatchObject({ videoSeconds: "12", size: "9:16", vquality: "768P" });
    expect(creationGenerationConfig(config, "video", { videoSeconds: "8" }).videoSeconds).toBe("8");
});

test("channel refresh keeps user edits and updates untouched fields independently", () => {
    const edited = structuredClone(profile);
    edited.capabilityConfig!.video!.references.maxImages = 4;
    edited.capabilityConfig!.parameters!.generate_tail_frame.enabled = false;
    const updated = refreshModelCapabilities(edited, provider, { id: model, maxImages: 5, options: { resolution: [{ value: "768P" }] } });
    expect(updated.capabilityConfig!.video!.resolutions).toEqual(["768P"]);
    expect(updated.capabilityConfig!.video!.references.maxImages).toBe(4);
    expect(updated.capabilityConfig!.parameters!.generate_tail_frame.enabled).toBe(false);
    expect(updated.capabilityBaseline!.video!.references.maxImages).toBe(5);
    const idOnly = refreshModelCapabilities(updated, provider, { id: model });
    expect(idOnly.capabilityConfig!.video!.resolutions).toEqual(["768P"]);
    expect(idOnly.capabilityConfig!.video!.references.maxImages).toBe(4);
    expect(idOnly.capabilityBaseline!.video!.references.maxImages).toBe(5);
    const restored = changeModelProtocol(idOnly, "video", provider);
    expect(restored.capabilityConfig!.video!.references.maxImages).toBe(5);
    expect(restored.capabilityConfig!.video!.resolutions).toEqual(["768P"]);
    expect(restored.capabilityConfig!.parameters!.generate_tail_frame.enabled).not.toBe(false);
    expect(refreshModelCapabilities(updated, provider, undefined, true).capabilityConfig!.video!.references.maxImages).toBe(9);
    expect(profile.capabilityConfig!.video!.references.maxImages).toBe(9);
});

test("creation preferences preserve the selected upgrade mode without carrying hidden options", async () => {
    const config = { ...defaultConfig, channels: [{ ...site, modelProfiles: [profile] }], model: `site::${model}`, videoSeconds: "6", size: "16:9", vquality: "768P" };
    const scope = generationParameters(config).scope;
    const selected = { ...config, generationParameters: JSON.stringify({ scope, values: { mode: "base_video", fast_mode: true, source_task_id: "old" } }) };
    const preferences = creationGenerationPreferences("test", selected, 1, "video");
    const live = creationGenerationConfig(config, "video", preferences.options, preferences.model);
    expect(JSON.parse(live.generationParameters!).values).toEqual({ mode: "base_video" });
    expect(creationParameterSummary(config, "video", preferences.model, preferences.options, 1)).toContain("2K");
    const template = await buildCreationGenerationTemplate("conversation", "video", "夕阳", live);
    expect(template.input.metadata).toEqual({ source: "creation-chat", conversationId: "conversation", providerOptions: { "metaso-video": { mode: "base_video" } } });
    await expect(prepareBackendGenerationTask({ mode: "video", prompt: "夕阳", config: live })).rejects.toThrow("源视频");
});

test("audio fields honor channel voice, format, speed and instruction settings", () => {
    const limits = { voices: ["nova"], formats: ["wav"], speedMin: 0.8, speedMax: 1.2, instructions: false };
    expect(resolveAudioSpeechSettings("tts-1", { audioVoice: "alloy", audioFormat: "mp3", audioSpeed: "1.5", audioInstructions: "慢读" }, limits))
        .toMatchObject({ audioVoice: "nova", audioFormat: "wav", audioSpeed: "1.2", audioInstructions: "" });
});

test("same model and protocol on different sites keep limits and per-task options separate", async () => {
    const other = structuredClone(profile);
    other.capabilityConfig!.video!.duration.max = 8;
    const channels = [{ ...site, id: "other", modelProfiles: [other] }, { ...site, modelProfiles: [profile] }];
    const config = { ...defaultConfig, channels, model: `site::${model}`, videoSeconds: "30", vquality: "768P", size: "16:9" };
    const scope = generationParameters(config).scope;
    const selected = { ...config, generationParameters: JSON.stringify({ scope, values: { generate_tail_frame: true, fast_mode: true, context_ir_enabled: "on", seed: 0, file_ids: "123", callback_url: "https://example.org/notify" } }) };
    expect(backendProviderConfig(config, "video").capabilityConfig?.video?.duration.max).toBe(30);
    const request = await prepareBackendGenerationTask({ config: selected, prompt: "静止", mode: "video" });
    expect(request.input?.metadata?.providerOptions).toEqual({ "metaso-video": { mode: "generation", generate_tail_frame: true, context_ir_enabled: "off" } });
    expect(JSON.parse(backendProviderConfig(selected, "video").generationParameters!).values).toEqual({ generate_tail_frame: true });
    expect(generationParameters(selected).options.seed).toBeUndefined();
    const switched = { ...selected, model: `other::${model}` };
    expect(generationParameters(switched).options.generate_tail_frame).toBe(false);
    expect(backendProviderConfig(switched, "video").capabilityConfig?.video?.duration.max).toBe(8);
    await expect(prepareBackendGenerationTask({ config: { ...selected, vquality: "2K" }, prompt: "静止", mode: "video" })).rejects.toThrow("时长");
});

test("unlisted models inherit compatible media protocols without another model's extensions", async () => {
    const id = "MiniMax-H4";
    const fresh = serviceModelProfile(site, { id }, providers);
    expect(fresh).toMatchObject({ protocol: "metaso-video", capability: "video" });
    expect(fresh.capabilityConfig?.parameters).toBeUndefined();
    const draft = structuredClone(fresh.capabilityConfig!);
    draft.video!.duration.max = 60;
    draft.video!.resolutions = ["4K"];
    const manual = { ...fresh, capabilityConfig: constrainChannelCapabilities(draft, channelCapabilityLimits(fresh, provider)) };
    const updated = refreshModelCapabilities(manual, provider, { id });
    expect(updated.capabilityConfig!.video).toMatchObject({ duration: { max: 60 }, defaultResolution: "4K" });
    const config = { ...defaultConfig, channels: [{ ...site, models: [id], modelProfiles: [updated] }], model: `site::${id}`, videoSeconds: "60", vquality: "4K" };
    const request = await prepareBackendGenerationTask({ config, mode: "video", prompt: "静止", metadata: { providerOptions: { "metaso-video": { fast_mode: true } } } });
    expect(request.input?.metadata?.providerOptions).toBeUndefined();
    expect(request.input?.config).toMatchObject({ model: id, interfaceType: "metaso-video", videoSeconds: "60", vquality: "4K" });
    const other = { ...site, baseUrl: "https://third.example", interfaceType: provider.value };
    expect(serviceModelProfile(other, { id: "opaque" }, providers)).toMatchObject({ protocol: provider.value, capability: "video" });
    expect(serviceModelProfile({ ...other, interfaceType: undefined }, { id }, providers).protocol).toBeUndefined();
    expect(serviceModelProfile(site, { id: "future-image" }, providers).capabilityConfig?.image?.quality.supported).toBe(false);
    expect(serviceModelProfile({ ...site, interfaceType: provider.value }, { id: "opaque" }, providers, "image")).toMatchObject({ protocol: "metaso-h3-image", capability: "image" });
    const stale = JSON.stringify({ scope: generationParameters(config).scope, values: { mode: "regeneration", source_task_id: "123" } });
    await expect(prepareBackendGenerationTask({ config: { ...config, generationParameters: stale }, mode: "video", prompt: "升级" })).rejects.toThrow("升级方式已停用");
});

test("an ID-only listing preserves the limits received before choosing a protocol", () => {
    const id = "future-model";
    const channel = { ...site, baseUrl: "https://third.example", models: [id] };
    const pending = serviceModelProfile(channel, { id, options: { durationSeconds: [{ value: "6" }, { value: "18" }] } }, providers);
    expect(pending.capability).toBe("video");
    expect(pending.protocol).toBeUndefined();
    const saved = serviceModelProfile({ ...channel, modelProfiles: [pending], interfaceType: provider.value }, { id }, providers);
    expect(saved.capabilityConfig?.video?.duration).toEqual({ selection: "enum", default: 6, values: [6, 18] });
    expect(saved.capabilityConfig?.parameters).toBeUndefined();
});

test("site-specific 2K limits follow resolution aliases through refresh", () => {
    const video = structuredClone(profile.capabilityConfig!.video!);
    video.resolutions = ["768P", "1440p"];
    video.maxDurationByResolution = { "1440p": 10 };
    const refreshed = refreshModelCapabilities(profile, provider, { id: model, videoCapabilities: video });
    const config = refreshed.capabilityConfig!.video!;
    expect(config.resolutions).toEqual(["768P", "2K"]);
    expect(videoDurationOptions(config, "2K").at(-1)).toBe(10);
    expect(videoDurationOptions(config, "768P").at(-1)).toBe(30);
});

test("a newly advertised 18 second cap wins over older edits and is scoped to the channel", async () => {
    const edited = structuredClone(profile);
    const video = structuredClone(profile.capabilityConfig!.video!);
    edited.capabilityConfig!.video!.duration.max = 25;
    edited.capabilityConfig!.video!.duration.default = 22;
    edited.capabilityConfig!.video!.resolutions = ["768P", "1080p"];
    video.duration.max = 18;
    video.resolutions = ["768P", "2K"];
    video.generateAudio = { supported: false, default: false };
    const refreshed = refreshModelCapabilities(edited, provider, { id: model, videoCapabilities: video });
    const other = refreshModelCapabilities(refreshed, provider, { id: model });
    expect(other.capabilityConfig?.video).toMatchObject({ duration: { max: 18, default: 18 }, resolutions: ["768P"], generateAudio: { supported: false } });
    const config = { ...defaultConfig, channels: [{ ...site, modelProfiles: [profile] }, { ...site, id: "other", modelProfiles: [other] }] };
    const from = `site::${model}`, to = `other::${model}`;
    expect(creationOptionsForModelSwitch(config, "video", { videoSeconds: "12" }, from, to).videoSeconds).toBe("12");
    expect(creationOptionsForModelSwitch(config, "video", { videoSeconds: "25" }, from, to).videoSeconds).toBe("18");
    expect(creationGenerationConfig(config, "video", { videoGenerateAudio: "true" }, to).videoGenerateAudio).toBe("false");
    expect(changeModelProtocol(other, "video", provider).capabilityConfig?.video?.duration.max).toBe(18);
    expect(creationGenerationConfig(config, "video", { videoSeconds: "30" }, from).videoSeconds).toBe("30");
    await expect(prepareBackendGenerationTask({ mode: "video", prompt: "静止", config: { ...config, model: to, videoSeconds: "19" } })).rejects.toThrow("时长");
});

test("legacy image controls cannot re-enable enhancement or attach hidden inputs", async () => {
    const id = "MiniMax-H3-Image";
    const image = serviceModelProfile(site, { id }, providers);
    image.capabilityConfig = structuredClone(providers.find(item => item.value === image.protocol)!.modelCapabilities![id]);
    const config = { ...defaultConfig, channels: [{ ...site, models: [id], modelProfiles: [image] }], model: `site::${id}` };
    const { fields, scope } = generationParameters(config);
    expect(Object.keys(fields)).toEqual(["output_format"]);
    const generationParametersValue = JSON.stringify({ scope, values: { file_ids: "123", output_format: "png", enhance_prompt: true } });
    const request = await prepareBackendGenerationTask({ config: { ...config, generationParameters: generationParametersValue }, mode: "image", prompt: "夕阳" });
    expect(request.input?.metadata?.providerOptions).toEqual({ "metaso-h3-image": { output_format: "png", enhance_prompt: false } });
});

test("Metaso templates apply only to listed models and selected protocol", () => {
    expect(profile.protocol).toBe("metaso-video");
    expect(serviceModelProfile(site, { id: "MiniMax-H3-Image" }, providers).protocol).toBe("metaso-h3-image");
    expect(serviceModelProfile({ ...site, baseUrl: "https://another.example" }, { id: model }, providers).protocol).toBeUndefined();
    const video = profile.capabilityConfig!.video!;
    expect(videoDurationOptions(video, "1440").at(-1)).toBe(15);
    expect(normalizeVideoValue(video, { resolution: "2k", seconds: "30" }).seconds).toBe("15");
    expect(normalizeVideoValue(video, { resolution: "768", seconds: "30" }).resolution).toBe("768P");
});
