import { expect, test } from "bun:test";

import * as workspaceBootstrap from "../src/components/workspace/workspace-bootstrap-hydrator";
import { localWorkspaceConfig } from "../src/lib/user-session";
import { configWithoutCachedSecrets, createModelChannel, defaultConfig, type AiConfig } from "../src/stores/use-config-store";
import { createModelConfigRepository } from "../src/services/model-config-repository";

test("an unacknowledged config write remains dirty and can be retried", async () => {
    let acknowledge = false;
    const repository = createModelConfigRepository({
        read: async () => ({ config: defaultConfig, revision: 1, health: "ready", source: "builtin+local" }),
        write: async () => ({ saved: acknowledge, revision: acknowledge ? 2 : 1 }),
    });
    await repository.hydrate();
    await repository.commit({ ...defaultConfig, channels: [] });
    expect(repository.getState()).toMatchObject({ status: "error", dirty: true, revision: 1 });
    acknowledge = true;
    await repository.flush();
    expect(repository.getState()).toMatchObject({ status: "saved", dirty: false, revision: 2 });
});

test("a deleted custom channel stays absent after a new repository hydrates", async () => {
    let stored = { ...defaultConfig, channels: [createModelChannel({ id: "custom", apiKey: "dummy", models: ["chat"] })] };
    let revision = 3;
    const dependencies = {
        read: async () => ({ config: structuredClone(stored), revision, health: "ready" as const, source: "builtin+local" as const }),
        write: async (config: AiConfig, expectedRevision: number) => {
            expect(expectedRevision).toBe(revision);
            stored = structuredClone(config);
            return { saved: true, revision: ++revision };
        },
    };
    const repository = createModelConfigRepository(dependencies);
    await repository.hydrate();
    await repository.commit({ ...stored, channels: [] });
    const restarted = createModelConfigRepository(dependencies);
    expect((await restarted.hydrate()).config.channels).toEqual([]);
    expect(restarted.getState().revision).toBe(4);
});

test("local-mode startup restores the local model config after the session", async () => {
    const initialize = (workspaceBootstrap as Record<string, unknown>).initializeWorkspaceState as undefined | ((input: {
        loadWorkspace: () => Promise<{ source: string }>;
        createLocalWorkspace: () => { source: string };
        applySession: (payload: { source: string }) => Promise<void>;
        restoreModelConfig: () => Promise<void>;
    }) => Promise<void>);
    expect(typeof initialize).toBe("function");

    const state = { session: "", videoModels: [] as string[], restoreCalls: 0 };
    await initialize!({
        loadWorkspace: async () => { throw new Error("backend starting"); },
        createLocalWorkspace: () => ({ source: "local" }),
        applySession: async (payload) => {
            state.session = payload.source;
        },
        restoreModelConfig: async () => {
            state.restoreCalls += 1;
            state.videoModels = ["custom::seedance-2.0-fast"];
        },
    });

    expect(state).toEqual({ session: "local", videoModels: ["custom::seedance-2.0-fast"], restoreCalls: 1 });
});

test("local-mode startup still restores the canonical model config when browser session hydration fails", async () => {
    const initialize = (workspaceBootstrap as Record<string, unknown>).initializeWorkspaceState as undefined | ((input: {
        loadWorkspace: () => Promise<{ source: string }>;
        createLocalWorkspace: () => { source: string };
        applySession: (payload: { source: string }) => Promise<void>;
        restoreModelConfig: () => Promise<void>;
    }) => Promise<void>);
    expect(typeof initialize).toBe("function");

    let restoreCalls = 0;
    await expect(initialize!({
        loadWorkspace: async () => ({ source: "backend" }),
        createLocalWorkspace: () => ({ source: "local" }),
        applySession: async () => { throw new Error("corrupt browser snapshot"); },
        restoreModelConfig: async () => { restoreCalls += 1; },
    })).rejects.toThrow("corrupt browser snapshot");

    expect(restoreCalls).toBe(1);
});

test("model config autosave predicate remains independently testable", () => {
    const shouldSave = (workspaceBootstrap as Record<string, unknown>).shouldSaveLocalModelConfig as undefined | ((input: {
        subscriptionReady: boolean;
        modelConfigReady: boolean;
        channelCount: number;
    }) => boolean);
    expect(typeof shouldSave).toBe("function");
    expect(shouldSave!({ subscriptionReady: true, modelConfigReady: true, channelCount: 1 })).toBe(true);
});

test("migrated or recovered model config is durably written after hydration", () => {
    const shouldPersist = (workspaceBootstrap as Record<string, unknown>).shouldPersistHydratedModelConfig as undefined | ((health: string) => boolean);
    expect(typeof shouldPersist).toBe("function");
    expect(shouldPersist!("migrated")).toBe(true);
    expect(shouldPersist!("recovered")).toBe(true);
    expect(shouldPersist!("ready")).toBe(false);
    expect(shouldPersist!("default")).toBe(false);
});

test("local config restores saved channels without filtering their scope or API paths", () => {
    const config = localWorkspaceConfig({
        ...defaultConfig,
        channels: [
            createModelChannel({ id: "system", scope: "system", baseUrl: "/api/ai/system/platform", apiKey: "system", models: ["managed"] }),
            createModelChannel({ id: "direct", scope: "user", baseUrl: "https://example.test/v1", apiKey: "local-key", models: ["local-model"] }),
            createModelChannel({ id: "metaso", name: "秘塔", scope: "user", baseUrl: "https://metaso.cn/api/minimax", apiKey: "metaso-key", models: ["MiniMax-H3"], modelProfiles: [{ model: "MiniMax-H3", capability: "video", protocol: "minimax-video" }] }),
        ],
        model: "direct::local-model",
        videoModel: "metaso::MiniMax-H3",
    });
    expect(config.channels.map((channel) => channel.id)).toEqual(["system", "direct", "metaso"]);
    expect(config.channels[1]?.apiKey).toBe("local-key");
    expect(config.channels[2]).toMatchObject({ name: "秘塔", baseUrl: "https://metaso.cn/api/minimax", apiKey: "metaso-key", models: ["MiniMax-H3"] });
    expect(config.videoModel).toBe("metaso::MiniMax-H3");
});

test("local config disables legacy RunningHub settings and system catalog refresh", async () => {
    const config = localWorkspaceConfig({
        ...defaultConfig,
        runningHub: { ...defaultConfig.runningHub, enabled: true, apiKey: "legacy-cloud-key", workflowId: "workflow-1" },
    });
    expect(config.runningHub.enabled).toBe(false);
    expect(config.runningHub.apiKey).toBe("");
    expect(config.runningHub.workflowId).toBe("");
});

test("model config repository serializes rapid edits and persists the latest snapshot", async () => {
    const writes: string[] = [];
    let releaseFirstWrite: (() => void) | undefined;
    const firstWrite = new Promise<void>((resolve) => { releaseFirstWrite = resolve; });
    const repository = createModelConfigRepository({
        read: async () => ({ config: defaultConfig, revision: 4, health: "ready", source: "builtin+local" }),
        write: async (config, expectedRevision) => {
            writes.push(`${expectedRevision}:${config.imageModel}`);
            if (writes.length === 1) await firstWrite;
            return { saved: true, revision: expectedRevision + 1 };
        },
    });
    await repository.hydrate();
    const first = repository.commit({ ...defaultConfig, imageModel: "first" });
    const second = repository.commit({ ...defaultConfig, imageModel: "latest" });
    releaseFirstWrite?.();
    await Promise.all([first, second]);

    expect(writes).toEqual(["4:first", "5:latest"]);
    expect(repository.getState()).toMatchObject({ status: "saved", revision: 6, dirty: false });
});

test("model config repository keeps failed edits dirty and retries them on flush", async () => {
    let attempts = 0;
    const repository = createModelConfigRepository({
        read: async () => ({ config: defaultConfig, revision: 1, health: "ready", source: "builtin+local" }),
        write: async (_config, expectedRevision) => {
            attempts += 1;
            if (attempts === 1) throw new Error("disk unavailable");
            return { saved: true, revision: expectedRevision + 1 };
        },
    });
    await repository.hydrate();
    await repository.commit({ ...defaultConfig, textModel: "custom::gpt-5.6-sol" });
    expect(repository.getState()).toMatchObject({ status: "error", dirty: true });
    expect((await repository.hydrate()).config.textModel).toBe("custom::gpt-5.6-sol");
    expect(repository.getState()).toMatchObject({ status: "error", dirty: true, revision: 1 });
    await repository.flush();
    expect(attempts).toBe(2);
    expect(repository.getState()).toMatchObject({ status: "saved", dirty: false, revision: 2 });
});

test("model config repository refreshes revision after conflict and retries the local edit", async () => {
    const expectedRevisions: number[] = [];
    let reads = 0;
    const repository = createModelConfigRepository({
        read: async () => {
            reads += 1;
            return { config: defaultConfig, revision: reads === 1 ? 2 : 7, health: "ready", source: "builtin+local" };
        },
        write: async (_config, expectedRevision) => {
            expectedRevisions.push(expectedRevision);
            if (expectedRevision === 2) throw Object.assign(new Error("conflict"), { status: 409 });
            return { saved: true, revision: 8 };
        },
    });
    await repository.hydrate();
    await repository.commit({ ...defaultConfig, videoModel: "custom::seedance-new" });

    expect(expectedRevisions).toEqual([2, 7]);
    expect(repository.getState()).toMatchObject({ status: "saved", revision: 8, dirty: false });
});

test("concurrent windows preserve a newly saved key when changing unrelated settings", async () => {
    const channel = createModelChannel({ id: "vetra", models: ["gpt-image-2.6"] });
    let stored = { ...defaultConfig, channels: [channel] };
    let revision = 1;
    const dependencies = {
        read: async () => ({ config: structuredClone(stored), revision, health: "ready" as const, source: "local" as const }),
        write: async (config: AiConfig, expectedRevision: number) => {
            if (expectedRevision !== revision) throw Object.assign(new Error("conflict"), { status: 409 });
            stored = structuredClone(config);
            return { saved: true, revision: ++revision };
        },
    };
    const primary = createModelConfigRepository(dependencies);
    const canvas = createModelConfigRepository(dependencies);
    const primarySnapshot = (await primary.hydrate()).config;
    const canvasSnapshot = (await canvas.hydrate()).config;
    await primary.commit({ ...primarySnapshot, channels: [{ ...channel, apiKey: "configured" }] });
    await canvas.commit({ ...canvasSnapshot, channels: [{ ...channel, name: "Renamed" }], canvasImageCount: "2" });
    expect(stored.channels[0]).toMatchObject({ apiKey: "configured", name: "Renamed" });
    expect(stored.canvasImageCount).toBe("2");
    expect(canvas.getState()).toMatchObject({ status: "saved", dirty: false, revision: 3 });

    let refreshed: AiConfig | undefined;
    primary.subscribeConfig(config => { refreshed = config; });
    await primary.refresh();
    expect(refreshed?.channels[0]).toMatchObject({ apiKey: "configured", name: "Renamed" });
    expect(primary.getState()).toMatchObject({ revision: 3, dirty: false });
});

test("conflicting edits to the same channel credential keep the saved value", async () => {
    const channel = createModelChannel({ id: "vetra", apiKey: "old", models: ["image"] });
    const initial = { ...defaultConfig, channels: [channel] };
    const remote = { ...initial, channels: [{ ...channel, apiKey: "new" }] };
    let reads = 0;
    let writes = 0;
    const repository = createModelConfigRepository({
        read: async () => ({ config: reads++ === 0 ? initial : remote, revision: reads, health: "ready", source: "local" }),
        write: async () => { writes++; throw Object.assign(new Error("conflict"), { status: 409 }); },
    });
    await repository.hydrate();
    await repository.commit({ ...initial, channels: [{ ...channel, apiKey: "" }] });
    expect(writes).toBe(1);
    expect(repository.getState()).toMatchObject({ status: "error", dirty: true });
});



test("a fresh repository settles early saves without overwriting stored channel keys", async () => {
    const stored = { ...defaultConfig, channels: [createModelChannel({ id: "custom", apiKey: "fixture-key" })] };
    const writes: AiConfig[] = [];
    const repository = createModelConfigRepository({
        read: async () => ({ config: stored, revision: 3, health: "ready", source: "local" }),
        write: async (config, revision) => {
            writes.push(config);
            return { saved: true, revision: revision + 1 };
        },
    });
    await repository.commit(configWithoutCachedSecrets(stored));
    await repository.flush();
    expect(repository.getState()).toMatchObject({ status: "error", dirty: true });
    const { config } = await repository.hydrate();
    expect(writes).toHaveLength(0);
    await repository.commit({ ...config, canvasImageCount: "2" });
    expect(writes).toHaveLength(1);
    expect(writes[0].channels[0].apiKey).toBe("fixture-key");
    expect(repository.getState()).toMatchObject({ status: "saved", revision: 4, dirty: false });
});

test("model config repository does not save browser state before canonical hydration", async () => {
    let writes = 0;
    const repository = createModelConfigRepository({
        read: async () => ({ config: defaultConfig, revision: 0, health: "default", source: "builtin+local" }),
        write: async (_config, expectedRevision) => {
            writes += 1;
            return { saved: true, revision: expectedRevision + 1 };
        },
    });
    const pending = repository.commit({ ...defaultConfig, audioModel: "local-cache" });
    await Promise.resolve();
    expect(writes).toBe(0);
    await repository.hydrate();
    await pending;
    expect(writes).toBe(1);
});
