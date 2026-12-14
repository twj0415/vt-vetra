import { getLocalModelConfig, saveLocalModelConfig, type LocalModelConfigPayload } from "@/services/api/workspace";
import { defaultConfig, normalizeConfigSnapshot, type AiConfig } from "@/stores/use-config-store";
import { getErrorMessage } from "@/lib/errors";
import { mergeModelConfig } from "./model-config-merge";

export type ModelConfigPersistenceState = {
    status: "idle" | "hydrating" | "saving" | "saved" | "error";
    revision: number;
    dirty: boolean;
    error: string;
};

type ModelConfigRepositoryDependencies = {
    read: () => Promise<LocalModelConfigPayload>;
    write: (config: AiConfig, expectedRevision: number) => Promise<{ saved: boolean; revision: number }>;
    normalize?: (config: AiConfig) => AiConfig;
};

export function createModelConfigRepository(dependencies: ModelConfigRepositoryDependencies) {
    let state: ModelConfigPersistenceState = { status: "idle", revision: 0, dirty: false, error: "" };
    let hydrated = false;
    let latestConfig: AiConfig | null = null;
    let baseConfig: AiConfig | null = null;
    let generation = 0;
    let drainPromise: Promise<void> | null = null;
    let resolveHydration: (() => void) | null = null;
    const hydrationBarrier = new Promise<void>((resolve) => {
        resolveHydration = resolve;
    });
    const listeners = new Set<(next: ModelConfigPersistenceState) => void>();
    const configListeners = new Set<(config: AiConfig) => void>();
    const normalize = (config: AiConfig) => dependencies.normalize?.(config) ?? config;
    const read = async () => {
        const result = await dependencies.read();
        return { ...result, config: normalize(result.config) };
    };
    const applyConfig = (config: AiConfig) => {
        baseConfig = config;
        latestConfig = config;
        configListeners.forEach(listener => listener(config));
    };

    const publish = (patch: Partial<ModelConfigPersistenceState>) => {
        state = { ...state, ...patch };
        listeners.forEach((listener) => listener(state));
    };

    const hydrate = async () => {
        publish({ status: "hydrating", error: "" });
        try {
            const result = await read();
            baseConfig = result.config;
            state = { status: "idle", revision: result.revision, dirty: Boolean(latestConfig), error: "" };
            return result;
        } catch (error) {
            publish({ status: "error", error: getErrorMessage(error, "读取模型配置失败") });
            throw error;
        } finally {
            hydrated = Boolean(baseConfig);
            resolveHydration?.();
            resolveHydration = null;
            if (hydrated && latestConfig) void scheduleDrain();
        }
    };

    const runDrain = async () => {
        const write = async (config: AiConfig, revision: number) => {
            const result = await dependencies.write(config, revision);
            if (!result.saved || !Number.isSafeInteger(result.revision) || result.revision <= revision) {
                throw new Error("模型配置保存未得到确认，请重试");
            }
            return result;
        };
        while (hydrated && latestConfig && state.dirty) {
            let config = latestConfig;
            let savingGeneration = generation;
            publish({ status: "saving", error: "" });
            try {
                let result;
                try {
                    result = await write(config, state.revision);
                } catch (error) {
                    if (!isRevisionConflict(error)) throw error;
                    const current = await read();
                    // Rebase only edits made since this window read the config.
                    // A conflicting field (including credentials) must never be overwritten silently.
                    config = normalize(mergeModelConfig(baseConfig!, latestConfig!, current.config));
                    savingGeneration = generation;
                    baseConfig = current.config;
                    latestConfig = config;
                    state = { ...state, revision: current.revision };
                    configListeners.forEach(listener => listener(config));
                    result = await write(config, current.revision);
                }
                baseConfig = config;
                state = { status: "saved", revision: result.revision, dirty: generation !== savingGeneration, error: "" };
            } catch (error) {
                publish({ status: "error", dirty: true, error: getErrorMessage(error, "保存模型配置失败") });
                return;
            }
        }
        listeners.forEach((listener) => listener(state));
    };

    const scheduleDrain = (): Promise<void> => {
        if (!hydrated) return hydrationBarrier.then(() => hydrated ? scheduleDrain() : undefined);
        if (!drainPromise) {
            drainPromise = runDrain().finally(() => {
                drainPromise = null;
            });
        }
        return drainPromise;
    };

    const commit = (config: AiConfig) => {
        latestConfig = config;
        generation += 1;
        publish({ dirty: true });
        return scheduleDrain();
    };

    const refresh = async () => {
        if (drainPromise) await drainPromise;
        if (!hydrated || state.dirty) return;
        const current = await read();
        if (state.dirty || drainPromise || current.revision <= state.revision) return;
        state = { status: "saved", revision: current.revision, dirty: false, error: "" };
        applyConfig(current.config);
        listeners.forEach(listener => listener(state));
    };

    return {
        hydrate,
        commit,
        refresh,
        flush: scheduleDrain,
        getState: () => state,
        subscribe: (listener: (next: ModelConfigPersistenceState) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        subscribeConfig: (listener: (config: AiConfig) => void) => {
            configListeners.add(listener);
            return () => configListeners.delete(listener);
        },
    };
}

function isRevisionConflict(error: unknown) {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { status?: number; response?: { status?: number } };
    return candidate.status === 409 || candidate.response?.status === 409;
}



const repository = createModelConfigRepository({
    read: getLocalModelConfig,
    write: saveLocalModelConfig,
    normalize: config => normalizeConfigSnapshot({ config: { ...config, runningHub: { ...defaultConfig.runningHub } } }).config,
});

export const hydrateModelConfig = repository.hydrate;
export const commitModelConfig = repository.commit;
export const flushModelConfig = repository.flush;
export const refreshModelConfig = repository.refresh;
export const subscribeModelConfig = repository.subscribeConfig;
export const getModelConfigPersistenceState = repository.getState;
export const subscribeModelConfigPersistence = repository.subscribe;
