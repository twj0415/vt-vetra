import { creationParameters, defaultModelCapabilityConfig, normalizeVideoValue, sanitizeServerVideoCapability, videoDurationAllowed, videoDurationOptions, videoResolutionRequest, type ModelCapabilityConfig, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { modelProtocolCapability, protocolForModelCatalog, type ModelProtocol, type ModelProtocolDefinition } from "@/lib/model-protocols";
import type { ModelChannel } from "@/stores/use-config-store";
import { defaultAudioCapability } from "@/lib/audio-generation";
import { sanitizeVideoPriceQuote, seedancePortraitModel, type VideoPriceQuote } from "@/lib/seedance-portrait";

export type ChannelModelCatalogOption = { value: string; label?: string };

export type ChannelModelCatalogItem = {
    id: string;
    displayName?: string;
    modelType?: "text" | "image" | "video" | "audio";
    supportedEndpointTypes?: string[];
    defaultParameters?: {
        aspectRatio?: string;
        durationSeconds?: string;
        resolution?: string;
    };
    options?: {
        aspectRatio?: ChannelModelCatalogOption[];
        durationSeconds?: ChannelModelCatalogOption[];
        resolution?: ChannelModelCatalogOption[];
    };
    supportsImages?: boolean;
    minImages?: number;
    maxImages?: number;
    videoCapabilities?: VideoCapabilityConfig;
    videoCapabilitiesVersion?: string;
    videoPricing?: VideoPriceQuote | null;
};

export type CatalogLimits = Pick<ChannelModelCatalogItem, "defaultParameters" | "options" | "supportsImages" | "minImages" | "maxImages">;
type ChannelModelProfile = NonNullable<ModelChannel["modelProfiles"]>[number];

export function sanitizeChannelModelCatalogItem(value: unknown): ChannelModelCatalogItem | null {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const id = stringValue(record.id);
    if (!id) return null;
    const modelType = stringValue(record.modelType).toLowerCase();
    const defaultParameters = objectValue(record.defaultParameters);
    const options = objectValue(record.options);
    const normalizedDefaults = defaultParameters
        ? {
              ...(stringValue(defaultParameters.aspectRatio) ? { aspectRatio: stringValue(defaultParameters.aspectRatio) } : {}),
              ...(stringValue(defaultParameters.durationSeconds) ? { durationSeconds: stringValue(defaultParameters.durationSeconds) } : {}),
              ...(stringValue(defaultParameters.resolution) ? { resolution: stringValue(defaultParameters.resolution) } : {}),
          }
        : undefined;
    const normalizedOptions = options
        ? {
              ...(catalogOptions(options.aspectRatio).length ? { aspectRatio: catalogOptions(options.aspectRatio) } : {}),
              ...(catalogOptions(options.durationSeconds).length ? { durationSeconds: catalogOptions(options.durationSeconds) } : {}),
              ...(catalogOptions(options.resolution).length ? { resolution: catalogOptions(options.resolution) } : {}),
          }
        : undefined;
    return compactCatalogItem({
        id,
        displayName: stringValue(record.displayName),
        ...(record.videoPricing !== undefined || seedancePortraitModel(id) ? { videoPricing: sanitizeVideoPriceQuote(record.videoPricing) } : {}),
        modelType: ["text", "image", "video", "audio"].includes(modelType) ? (modelType as ChannelModelCatalogItem["modelType"]) : undefined,
        supportedEndpointTypes: stringArray(record.supportedEndpointTypes),
        defaultParameters: normalizedDefaults,
        options: normalizedOptions,
        supportsImages: typeof record.supportsImages === "boolean" ? record.supportsImages : undefined,
        minImages: nonNegativeInteger(record.minImages),
        maxImages: nonNegativeInteger(record.maxImages),
        ...catalogVideoFields(record),
    });
}

export function catalogModelMapping(
    item: Pick<ChannelModelCatalogItem, "id" | "modelType" | "supportedEndpointTypes">,
    options: { providerNameFallback?: boolean } = {},
): {
    capability?: ChannelModelProfile["capability"];
    protocol?: ModelProtocol;
    skipGeneration?: boolean;
} {
    const id = item.id.trim().toLowerCase();
    const modelType = String(item.modelType || "")
        .trim()
        .toLowerCase();
    const endpoints = (item.supportedEndpointTypes || []).map((value) => value.trim().toLowerCase()).filter(Boolean);
    if (endpoints.some((endpoint) => endpoint === "audio.transcriptions" || endpoint === "audio-transcriptions" || endpoint === "transcriptions")) {
        return { skipGeneration: true };
    }
    if (options.providerNameFallback && catalogIsTranscriptionName(id) && (!modelType || modelType === "audio")) {
        return { skipGeneration: true };
    }
    if (endpoints.some((endpoint) => endpoint === "audio.speech" || endpoint === "audio-speech")) {
        return { capability: "audio", protocol: "openai-audio" };
    }
    if (modelType === "audio") return { capability: "audio", protocol: "openai-audio" };
    if (options.providerNameFallback && !modelType && catalogIsSpeechOrMusic(id)) {
        return { capability: "audio", protocol: "openai-audio" };
    }
    return {};
}

export function catalogEndpointCapability(item: ChannelModelCatalogItem): ChannelModelProfile["capability"] | undefined {
    const endpoints = (item.supportedEndpointTypes || []).map(value => value.trim().toLowerCase());
    if (endpoints.includes("openai-video") || endpoints.includes("openai-videos") || endpoints.includes("video")) return "video";
    if (endpoints.includes("image-generation") || endpoints.includes("images.generations")) return "image";
    return catalogModelMapping(item).capability;
}

function catalogNameTokens(id: string) {
    return id
        .trim()
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter(Boolean);
}

function catalogHasNameToken(id: string, tokens: string[]) {
    const parts = new Set(catalogNameTokens(id));
    return tokens.some((token) => parts.has(token));
}

function catalogIsTranscriptionName(id: string) {
    return catalogHasNameToken(id, ["asr", "stt", "whisper", "transcription", "transcriptions", "transcribe"]);
}

function catalogIsSpeechOrMusic(id: string) {
    if (catalogIsTranscriptionName(id)) return false;
    return catalogHasNameToken(id, ["speech", "tts", "music"]);
}



export function mergeFetchedChannelModelProfiles(channel: ModelChannel, catalog: ChannelModelCatalogItem[]): ChannelModelProfile[] {
    const existingByModel = new Map((channel.modelProfiles || []).map((profile) => [profile.model, profile]));
    const next: ChannelModelProfile[] = [];
    for (const item of catalog) {
        const existing = existingByModel.get(item.id);
        const mapped = catalogModelMapping(item);
        const inferredProtocol = mapped.protocol || protocolForModelCatalog(item.supportedEndpointTypes);
        const catalogVideo = sanitizeServerVideoCapability(item.videoCapabilities);
        const inferredCapability = mapped.capability || modelProtocolCapability(inferredProtocol) || item.modelType || (catalogVideo ? "video" : undefined);
        if (mapped.skipGeneration) {
            continue;
        }
        if (existing) {
            const protocol = inferredProtocol || existing.protocol;
            const capability = inferredCapability || existing.capability;
            const capabilityChanged = capability !== existing.capability;
            const sourcedVideo = capability === "video" ? catalogVideo : null;
            const keepSourced = existing.videoCapabilitiesVersion !== undefined && !sourcedVideo;
            const patchCapabilityConfig = !keepSourced && !sourcedVideo && hasCatalogCapabilityConfig(item) && (capability === "image" || capability === "video");
            const capabilityConfig = sourcedVideo
                ? { version: 1, video: sourcedVideo }
                : keepSourced
                  ? existing.capabilityConfig
                  : patchCapabilityConfig
                    ? catalogCapabilityConfig(item, protocol || channel.interfaceType, capability, capabilityChanged ? undefined : existing.capabilityConfig, false)
                    : capabilityChanged
                      ? undefined
                      : existing.capabilityConfig;
            next.push({
                ...existing,
                ...(item.videoPricing !== undefined || existing.videoPricing !== undefined || seedancePortraitModel(item.id) ? { videoPricing: sanitizeVideoPriceQuote(item.videoPricing) } : {}),
                ...(item.displayName ? { displayName: item.displayName } : {}),
                capability,
                ...(protocol ? { protocol } : {}),
                ...(patchCapabilityConfig || capabilityChanged || sourcedVideo || keepSourced ? { capabilityConfig } : {}),
                ...(sourcedVideo ? { videoCapabilitiesVersion: item.videoCapabilitiesVersion ?? "" } : {}),
            });
            continue;
        }

        const capability = inferredCapability || modelProtocolCapability(channel.interfaceType);
        const protocol = inferredProtocol || protocolTemplateForNewCatalogModel(capability, channel.interfaceType);
        if (!protocol || !capability) continue;
        const sourcedVideo = capability === "video" ? catalogVideo : null;
        const capabilityConfig = sourcedVideo
            ? { version: 1, video: sourcedVideo }
            : capability === "image" || capability === "video"
              ? catalogCapabilityConfig(item, protocol, capability, undefined, true)
              : undefined;
        next.push({
            model: item.id,
            ...(item.videoPricing !== undefined || seedancePortraitModel(item.id) ? { videoPricing: sanitizeVideoPriceQuote(item.videoPricing) } : {}),
            ...(item.displayName ? { displayName: item.displayName } : {}),
            capability,
            protocol,
            ...(capabilityConfig ? { capabilityConfig } : {}),
            ...(sourcedVideo ? { videoCapabilitiesVersion: item.videoCapabilitiesVersion ?? "" } : {}),
        });
    }
    return next;
}

function protocolTemplateForNewCatalogModel(capability: ChannelModelProfile["capability"] | undefined, channelProtocol: ModelProtocol | undefined): ModelProtocol | undefined {
    if (!capability) return channelProtocol;
    if (modelProtocolCapability(channelProtocol) === capability) return channelProtocol;
    const templates: Record<ChannelModelProfile["capability"], ModelProtocol> = { text: "chat-completion", image: "openai-image", video: "openai-video", audio: "openai-audio" };
    return templates[capability];
}

// Arrays are choices edited as a unit. Compare individual properties in nested
// objects so editing one limit doesn't freeze every other limit on refresh.
function mergeCapabilityEdits(previous: unknown, current: unknown, incoming: unknown): unknown {
    if (current === undefined || JSON.stringify(current) === JSON.stringify(previous)) return incoming;
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming) || !current || typeof current !== "object") return current;
    const old = previous as Record<string, unknown> | undefined;
    const edits = current as Record<string, unknown>;
    const merged = Object.fromEntries(Object.entries(incoming).map(([key, next]) => [key, mergeCapabilityEdits(old?.[key], edits[key], next)]));
    for (const [key, value] of Object.entries(edits)) {
        if (!Object.hasOwn(incoming, key) && JSON.stringify(value) !== JSON.stringify(old?.[key])) merged[key] = value;
    }
    return merged;
}

export function protocolCapabilities(definition: ModelProtocolDefinition | undefined, model: string, protocol = definition?.value) {
    const template = definition?.modelCapabilities && Object.hasOwn(definition.modelCapabilities, model) ? definition.modelCapabilities[model] : undefined;
    if (!template) return defaultModelCapabilityConfig(protocol, model);
    return structuredClone({ ...template, parameters: creationParameters(protocol, template.parameters) });
}

// Only a declared template or an advertised field is a limit. Generic defaults
// such as 15 seconds must remain editable for models without a template.
export function channelCapabilityLimits(profile: ChannelModelProfile, definition?: ModelProtocolDefinition) {
    const { model, capabilityBaseline, catalogLimits, videoCapabilitiesVersion } = profile;
    const template = Object.hasOwn(definition?.modelCapabilities || {}, model) ? definition?.modelCapabilities?.[model] : undefined;
    const video = capabilityBaseline?.video;
    const complete = videoCapabilitiesVersion !== undefined;
    const options = catalogLimits?.options;
    const defaults = catalogLimits?.defaultParameters;
    const imageLimit = catalogLimits?.supportsImages === false ? 0 : catalogLimits?.maxImages;
    const hasImageLimit = complete || imageLimit !== undefined;
    const maxImages = hasImageLimit ? (video || capabilityBaseline?.image)?.references.maxImages ?? imageLimit : undefined;
    return {
        template,
        duration: complete || options?.durationSeconds?.length || defaults?.durationSeconds ? video?.duration : template?.video?.duration,
        resolutions: complete || options?.resolution?.length || defaults?.resolution ? video?.resolutions : template?.video?.resolutions,
        ratios: complete || options?.aspectRatio?.length || defaults?.aspectRatio ? video?.ratios : template?.video?.ratios,
        operations: complete || catalogLimits?.minImages || imageLimit === 0 ? video?.operations : template?.video?.operations,
        maxImages,
        minImages: complete || catalogLimits?.minImages !== undefined ? video?.references.minImages : template?.video?.references.minImages,
        video: complete ? video : template?.video,
    };
}

export type CapabilityLimits = ReturnType<typeof channelCapabilityLimits>;

function restrictDuration(video: VideoCapabilityConfig, limit: VideoCapabilityConfig["duration"]) {
    const requested = video.duration;
    if (requested.selection === "range" && limit.selection === "range") {
        const min = Math.max(requested.min || 1, limit.min || 1);
        const max = Math.min(requested.max || min, limit.max || 3600);
        const step = limit.step || 1;
        const aligned = (requested.step || 1) % step === 0 && (min - (limit.min || 1)) % step === 0 && (min - (requested.min || 1)) % (requested.step || 1) === 0;
        if (limit.continuous || (!requested.continuous && aligned)) {
            video.duration = min <= max ? { ...requested, min, max } : { ...limit };
            if (video.duration.continuous) {
                video.duration.fractionalMin = Math.max(video.duration.fractionalMin ?? min, limit.fractionalMin ?? min);
            }
            return;
        }
    }
    const allowed = { ...video, duration: limit };
    const values = videoDurationOptions(allowed).filter(seconds => videoDurationAllowed(video, seconds));
    if (values.length === 0) {
        video.duration = structuredClone(limit);
        return;
    }
    const defaultValue = values.includes(requested.default) ? requested.default : values[0];
    if (requested.selection === "range" && limit.selection === "range" && values.length > 1) {
        video.duration = { selection: "range", min: values[0], max: values.at(-1), step: values[1] - values[0], default: defaultValue };
        return;
    }
    video.duration = { selection: "enum", values, default: defaultValue };
}

function restrictChoices(values: string[], supported: string[]) {
    const choices = values.filter(value => supported.includes(value));
    return choices.length ? choices : [...supported];
}

// Apply the same bounds when refreshing a catalog and editing a channel. The
// saved baseline is independent from the editable copy, including nested maps.
export function constrainChannelCapabilities(config: ModelCapabilityConfig, limits: CapabilityLimits) {
    const selected = structuredClone(config);
    const image = selected.image;
    if (image) image.references.maxImages = Math.min(image.references.maxImages, limits.maxImages ?? Infinity, limits.template?.image?.references.maxImages ?? Infinity);
    const video = selected.video;
    if (!video) return selected;
    if (limits.duration) restrictDuration(video, limits.duration);
    if (limits.ratios) video.ratios = restrictChoices(video.ratios, limits.ratios);
    if (limits.operations) video.operations = restrictChoices(video.operations, limits.operations);
    if (limits.resolutions) {
        const supported = { ...video, resolutions: limits.resolutions };
        const canonical = video.resolutions.map(value => videoResolutionRequest(supported, value) || value);
        video.resolutions = restrictChoices([...new Set(canonical)], limits.resolutions);
        video.defaultResolution = videoResolutionRequest(video, video.defaultResolution) || video.defaultResolution;
        if (video.maxDurationByResolution) {
            const durations: Record<string, number> = {};
            for (const [name, seconds] of Object.entries(video.maxDurationByResolution)) {
                const resolution = videoResolutionRequest(supported, name) || name;
                durations[resolution] = Math.min(durations[resolution] ?? seconds, seconds);
            }
            video.maxDurationByResolution = durations;
        }
    }
    if (limits.minImages !== undefined) {
        video.references.minImages = Math.max(video.references.minImages, limits.minImages);
        video.references.maxImages = Math.max(video.references.maxImages, limits.minImages);
    }
    if (limits.maxImages !== undefined) video.references.maxImages = Math.min(video.references.maxImages, limits.maxImages);
    const bound = limits.video;
    if (bound) {
        for (const key of ["maxImages", "maxVideos", "maxAudios"] as const) {
            video.references[key] = Math.min(video.references[key], bound.references[key]);
        }
        for (const key of ["generateAudio", "watermark"] as const) {
            if (!bound[key].supported) video[key] = { supported: false, default: false };
        }
        for (const [resolution, max] of Object.entries(bound.maxDurationByResolution || {})) {
            video.maxDurationByResolution ??= {};
            video.maxDurationByResolution[resolution] = Math.min(video.maxDurationByResolution[resolution] || max, max);
        }
    }
    video.references.minImages = Math.min(video.references.minImages, video.references.maxImages);
    if (!video.resolutions.includes(video.defaultResolution)) video.defaultResolution = video.resolutions[0] || "";
    if (!video.ratios.includes(video.defaultRatio)) video.defaultRatio = video.ratios[0] || "";
    if (!video.operations.includes(video.defaultOperation)) video.defaultOperation = video.operations[0] || "";
    if (video.duration.selection === "enum" && !video.duration.values?.includes(video.duration.default)) video.duration.default = video.duration.values?.[0] ?? 1;
    video.duration.default = Number(normalizeVideoValue(video, { seconds: String(video.duration.default) }).seconds);
    return selected;
}

// Switching adapters discards adapter-specific edits. The channel's advertised
// limits still belong to this model when its media type stays the same.
export function changeModelProtocol(current: ChannelModelProfile, capability: ChannelModelProfile["capability"], definition?: ModelProtocolDefinition, item?: ChannelModelCatalogItem) {
    const profile = { ...current, capability, protocol: definition?.value, authType: definition?.authType };
    delete profile.defaultOptions;
    delete profile.capabilityConfig;
    if (current.capability !== capability) {
        delete profile.catalogLimits;
        delete profile.videoCapabilitiesVersion;
    }
    if (profile.videoCapabilitiesVersion === undefined) delete profile.capabilityBaseline;
    return refreshModelCapabilities(profile, definition, item);
}

export function refreshModelCapabilities(profile: ChannelModelProfile, definition?: ModelProtocolDefinition, item?: ChannelModelCatalogItem, reset = false): ChannelModelProfile {
    const { model, protocol, capability } = profile;
    if (definition && definition.value !== protocol) return profile;
    if (!protocol && !item?.videoCapabilities && !(item && hasCatalogCapabilityConfig(item))) return profile;
    const defaults = protocolCapabilities(definition, model, protocol);
    const template: ModelCapabilityConfig = { version: 1, [capability]: defaults[capability], parameters: defaults.parameters };
    if (capability === "audio" && !template.audio) template.audio = defaultAudioCapability(model);
    const catalog = !reset && item?.id === model ? item : undefined;
    const video = capability === "video" && sanitizeServerVideoCapability(catalog?.videoCapabilities);
    // Reapply only the advertised fields when a later listing contains just IDs.
    // A saved copy of the whole profile would also pin unrelated plugin defaults.
    let catalogLimits = reset || video ? undefined : profile.catalogLimits;
    if (!video && catalog && hasCatalogCapabilityConfig(catalog) && (capability === "image" || capability === "video")) {
        const { defaultParameters, options, supportsImages, minImages, maxImages } = catalog;
        catalogLimits = { defaultParameters, options, supportsImages, minImages, maxImages };
    }
    let baseline = template;
    if (video) baseline = { ...template, video: { ...template.video, ...video, references: { ...template.video?.references, ...video.references } } };
    else if (catalogLimits && (capability === "image" || capability === "video")) {
        const omitResolution = !definition?.modelCapabilities?.[model] && (!profile.capabilityConfig || profile.capabilityBaseline?.video?.resolutions.length === 0);
        baseline = catalogCapabilityConfig({ id: model, ...catalogLimits }, protocol, capability, template, omitResolution);
    } else if (!reset && profile.videoCapabilitiesVersion !== undefined) {
        const saved = profile.capabilityBaseline?.[capability] || profile.capabilityConfig?.[capability];
        if (saved) baseline = { ...template, [capability]: { ...template[capability], ...saved } };
    }
    if (baseline !== template && Object.hasOwn(definition?.modelCapabilities || {}, model)) {
        baseline = constrainChannelCapabilities(baseline, channelCapabilityLimits({ model, capability }, definition));
    }
    const refreshed = {
        ...profile, capabilityBaseline: baseline, catalogLimits,
        videoCapabilitiesVersion: reset || catalogLimits ? undefined : video ? catalog?.videoCapabilitiesVersion ?? "" : profile.videoCapabilitiesVersion,
    };
    const previous = profile.capabilityBaseline || defaultModelCapabilityConfig(protocol, model);
    const merged = reset ? baseline : mergeCapabilityEdits(previous, profile.capabilityConfig, baseline) as ModelCapabilityConfig;
    const config = constrainChannelCapabilities(merged, channelCapabilityLimits(refreshed, definition));
    if (template.parameters) {
        const parameters = config.parameters;
        config.parameters = Object.fromEntries(Object.entries(template.parameters).map(([name, field]) => {
            const custom = parameters?.[name];
            return [name, { ...field, enabled: custom?.enabled ?? field.enabled, default: custom?.default ?? field.default }];
        }));
    } else delete config.parameters;
    return { ...refreshed, capabilityConfig: config };
}

function hasCatalogCapabilityConfig(item: ChannelModelCatalogItem) {
    return Boolean(item.defaultParameters || item.options || item.supportsImages !== undefined || item.minImages !== undefined || item.maxImages !== undefined);
}

function catalogCapabilityConfig(item: ChannelModelCatalogItem, protocol: ModelProtocol | undefined, capability: "image" | "video", existing: ModelCapabilityConfig | undefined, isNew: boolean): ModelCapabilityConfig {
    const fallback = defaultModelCapabilityConfig(protocol, item.id);
    const existingProfile = capability === "image" ? existing?.image : existing?.video;
    const config = structuredClone(existingProfile ? existing! : fallback);
    if (capability === "image") {
        if (item.supportsImages === false) config.image!.references.maxImages = 0;
        else if (item.maxImages !== undefined) config.image!.references.maxImages = item.maxImages;
        return config;
    }

    const video = config.video!;
    if (isNew) {
        video.resolutions = [];
        video.defaultResolution = "";
    }
    const durations = uniqueNumbers(optionValues(item.options?.durationSeconds));
    const defaultDuration = positiveNumber(item.defaultParameters?.durationSeconds);
    if (durations.length) {
        video.duration = { selection: "enum", values: durations, default: durations.includes(defaultDuration) ? defaultDuration : durations[0]! };
    } else if (defaultDuration > 0) {
        video.duration = { selection: "enum", values: [defaultDuration], default: defaultDuration };
    }
    const ratios = optionValues(item.options?.aspectRatio);
    const defaultRatio = item.defaultParameters?.aspectRatio?.trim() || "";
    if (ratios.length) {
        video.ratios = ratios;
        video.defaultRatio = ratios.includes(defaultRatio) ? defaultRatio : ratios[0]!;
    } else if (defaultRatio) {
        video.ratios = [defaultRatio];
        video.defaultRatio = defaultRatio;
    }

    // A catalog-backed video may only emit resolution_name when the provider
    // explicitly advertises compatible values. An empty list means omit it.
    const resolutions = optionValues(item.options?.resolution);
    const defaultResolution = item.defaultParameters?.resolution?.trim() || "";
    if (resolutions.length || defaultResolution) {
        video.resolutions = resolutions.length ? resolutions : [defaultResolution];
        video.defaultResolution = video.resolutions.includes(defaultResolution) ? defaultResolution : video.resolutions[0] || "";
    }

    if (item.supportsImages === false || item.maxImages === 0) {
        video.references.minImages = 0;
        video.references.maxImages = 0;
        video.operations = video.operations.filter((operation) => operation !== "image_to_video");
        if (!video.operations.length) video.operations = ["text_to_video"];
        video.defaultOperation = video.operations.includes(video.defaultOperation) ? video.defaultOperation : video.operations[0]!;
    } else {
        if (item.maxImages !== undefined) video.references.maxImages = item.maxImages;
        if (item.minImages !== undefined) video.references.minImages = item.minImages;
        if (video.references.minImages > 0) {
            video.references.maxImages = Math.max(video.references.minImages, video.references.maxImages);
            video.operations = video.operations.filter((operation) => operation !== "text_to_video");
            if (!video.operations.includes("image_to_video")) video.operations.unshift("image_to_video");
            video.defaultOperation = "image_to_video";
        }
    }
    return config;
}

function compactCatalogItem(item: ChannelModelCatalogItem): ChannelModelCatalogItem {
    const defaultParameters = item.defaultParameters && Object.values(item.defaultParameters).some(Boolean) ? item.defaultParameters : undefined;
    const options = item.options && Object.values(item.options).some((values) => values?.length) ? item.options : undefined;
    return {
        id: item.id,
        ...(item.videoPricing !== undefined || seedancePortraitModel(item.id) ? { videoPricing: sanitizeVideoPriceQuote(item.videoPricing) } : {}),
        ...(item.displayName ? { displayName: item.displayName } : {}),
        ...(item.modelType ? { modelType: item.modelType } : {}),
        ...(item.supportedEndpointTypes?.length ? { supportedEndpointTypes: item.supportedEndpointTypes } : {}),
        ...(defaultParameters ? { defaultParameters } : {}),
        ...(options ? { options } : {}),
        ...(item.supportsImages !== undefined ? { supportsImages: item.supportsImages } : {}),
        ...(item.minImages !== undefined ? { minImages: item.minImages } : {}),
        ...(item.maxImages !== undefined ? { maxImages: item.maxImages } : {}),
        ...(item.videoCapabilities ? { videoCapabilities: item.videoCapabilities, videoCapabilitiesVersion: item.videoCapabilitiesVersion ?? "" } : {}),
    };
}

function catalogVideoFields(record: Record<string, unknown>): Pick<ChannelModelCatalogItem, "videoCapabilities" | "videoCapabilitiesVersion"> {
    const video = sanitizeServerVideoCapability(record.videoCapabilities);
    if (!video) return {};
    return {
        videoCapabilities: video,
        videoCapabilitiesVersion: typeof record.videoCapabilitiesVersion === "string" ? record.videoCapabilitiesVersion.trim() : "",
    };
}

function objectValue(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringValue(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function stringArray(value: unknown) {
    return Array.isArray(value) ? Array.from(new Set(value.map(stringValue).filter(Boolean))) : [];
}

function catalogOptions(value: unknown): ChannelModelCatalogOption[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const options: ChannelModelCatalogOption[] = [];
    for (const raw of value) {
        const record = objectValue(raw);
        const optionValue = stringValue(record?.value);
        if (!optionValue || seen.has(optionValue)) continue;
        seen.add(optionValue);
        const label = stringValue(record?.label);
        options.push({ value: optionValue, ...(label ? { label } : {}) });
    }
    return options;
}

function optionValues(options: ChannelModelCatalogOption[] | undefined) {
    return Array.from(new Set((options || []).map((option) => option.value.trim()).filter(Boolean)));
}

function positiveNumber(value: unknown) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function uniqueNumbers(values: string[]) {
    return Array.from(new Set(values.map(positiveNumber).filter((value) => value > 0)));
}

function nonNegativeInteger(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}
