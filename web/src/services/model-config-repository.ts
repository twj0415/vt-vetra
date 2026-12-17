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
    let latestConfig: AiConfig | null = null;
    let baseConfig: AiConfig | null = null;
    let generation = 0;
    let drainPromise: Promise<void> | null = null;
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

    const hydrate = async (): Promise<LocalModelConfigPayload> => {
        // A replacement store needs the pending edits and their original revision for retry.
        if (drainPromise) await drainPromise;
        if (baseConfig && state.dirty && latestConfig) {
            return { config: latestConfig, revision: state.revision, health: "ready", source: "local" };
        }
        publish({ status: "hydrating", error: "" });
        try {
            const result = await read();
            baseConfig = result.config;
            // Only a brand-new workspace can adopt settings queued before startup.
            if (result.health === "default" && state.dirty && latestConfig) {
                publish({ revision: result.revision, status: "idle", error: "" });
                await scheduleDrain();
                return { ...result, config: latestConfig, revision: state.revision };
            }
            latestConfig = null;
            publish({ status: "idle", revision: result.revision, dirty: false, error: "" });
            return result;
        } catch (error) {
            publish({ status: "error", error: getErrorMessage(error, "读取模型配置失败") });
            throw error;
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
        while (baseConfig && latestConfig && state.dirty) {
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
        if (!baseConfig || !state.dirty) return Promise.resolve();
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
        if (!baseConfig) {
            publish({ status: "error", dirty: true, error: state.error || "模型配置尚未加载，请重新加载工作区后再保存" });
            return Promise.resolve();
        }
        publish({ dirty: true });
        return scheduleDrain();
    };

    const refresh = async () => {
        if (drainPromise) await drainPromise;
        if (!baseConfig || state.dirty) return;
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
