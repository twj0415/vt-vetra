import { modelCapabilityConfigFor, type GenerationParameter } from "@/lib/model-capabilities";
import { modelOptionName, resolveModelChannel, type AiConfig } from "@/stores/use-config-store";

type Values = Record<string, string | number | boolean>;

export function parameterVisible(field: GenerationParameter, values: Values) {
    return field.enabled !== false && Object.entries(field.when || {}).every(([name, choices]) => choices.includes(String(values[name])));
}

export function generationParameters(config: AiConfig) {
    const fields = modelCapabilityConfigFor(config, config.model).parameters || {};
    const channel = resolveModelChannel(config, config.model);
    const model = modelOptionName(config.model);
    const profile = channel.modelProfiles?.find(p => p.model === model);
    const protocol = profile?.protocol || channel.interfaceType;
    const scope = JSON.stringify([channel.id, model, protocol]);
    let selected: Values = {};
    try {
        const stored = JSON.parse(config.generationParameters || "null");
        if (stored?.scope === scope && stored.values && typeof stored.values === "object") {
            // Keep a stale upgrade choice visible to the submission guard, so it
            // cannot silently turn into a new video when its template disappears.
            selected = Object.fromEntries(Object.entries(stored.values as Values).filter(([name]) =>
                Object.hasOwn(fields, name) || (protocol === "metaso-video" && name === "mode")));
        }
    } catch { /* Ignore incomplete node settings. */ }
    const values: Values = {};
    for (const [name, field] of Object.entries(fields)) {
        if (field.enabled === false) {
            if (protocol === "metaso-video" && name === "mode") values.mode = "generation";
            continue;
        }
        const value = selected[name] ?? field.default;
        if (field.type === "boolean" && typeof value === "boolean") values[name] = value;
        if (field.type === "integer" && typeof value === "number" && Number.isSafeInteger(value) && value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity)) values[name] = value;
        if (field.type === "string" && typeof value === "string" && value.trim()) values[name] = value.trim();
        if (field.type === "select" && typeof value === "string" && Object.hasOwn(field.choices || {}, value)) values[name] = value;
    }
    const options = Object.fromEntries(Object.entries(values).filter(([name]) => parameterVisible(fields[name]!, values)));
    return { fields, scope, selected, values, options, protocol };
}

export function isMetasoVideoUpgrade(config: AiConfig) {
    const { options, protocol } = generationParameters(config);
    return protocol === "metaso-video" && (options.mode === "regeneration" || options.mode === "base_video");
}

export function serializableGenerationParameters(config: AiConfig) {
    if (!config.generationParameters) return undefined;
    const { scope, options, selected } = generationParameters(config);
    const values = Object.fromEntries(Object.entries(options).filter(([key]) => Object.hasOwn(selected, key)));
    if (!Object.keys(values).length) return undefined;
    return JSON.stringify({ scope, values });
}
