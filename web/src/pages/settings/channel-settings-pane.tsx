import { Alert, App, Button, Form, Popconfirm } from "antd";
import { Pencil, Plus, RefreshCw, Trash2, Workflow } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { validateChannelHeaders } from "@/components/channel-headers-editor";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { mergeFetchedChannelModelProfiles, refreshModelCapabilities } from "@/lib/channel-model-catalog";
import { fetchPluginProviderCatalog } from "@/services/api/plugin-catalog";
import type { ModelProtocolDefinition } from "@/lib/model-protocols";
import { seedancePortraitModel } from "@/lib/seedance-portrait";
import { fetchChannelModels, type ChannelModelFetchResult } from "@/services/api/image";
import { channelHasGenerationCredential, filterModelsByCapability, modelOptionsFromChannels, useConfigStore, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { ChannelModelSettings } from "./channel-model-settings";
import { ModelServiceEditor } from "./model-service-editor";
import "./settings-channels.css";
import { currentModelConnectionReceipt, useModelConnectionTests } from "@/stores/use-model-connection-tests";
import { ModelLogo } from "@/components/model-logo";
import { MODEL_SERVICE_PRESETS, channelAllowsEmptyAPIKey, serviceModelProfile, servicePresetFor } from "@/lib/model-service-presets";
import { commitModelConfig, flushModelConfig, getModelConfigPersistenceState, subscribeModelConfigPersistence, type ModelConfigPersistenceState } from "@/services/model-config-repository";
import { createChannelCatalogRequests } from "@/services/channel-catalog-requests";
import { getTransportFailureKind } from "@/services/api/request";
import { recordChannelDelete, recordChannelDeleteConfirmOpen } from "./model-settings-diagnostics";
import { getErrorMessage } from "@/lib/errors";
import { DEFAULT_NAMES } from "@/constants/default-names";
import { mergeModelChannel } from "@/services/model-config-merge";

type ChannelSettingsPaneProps = {
    requestedChannelId?: string;
    onOpenModels?: () => void;
    onOpenRunningHub?: () => void;
};

export function ChannelSettingsPane({ onOpenModels, onOpenRunningHub, requestedChannelId }: ChannelSettingsPaneProps) {
    const { message } = App.useApp();
    const config = useConfigStore((state) => state.config);
    const replaceConfig = useConfigStore((state) => state.replaceConfig);
    const persistence = useSyncExternalStore(subscribeModelConfigPersistence, getModelConfigPersistenceState, getModelConfigPersistenceState);
    const [loadingChannelIds, setLoadingChannelIds] = useState<string[]>([]);
    const [serviceEditor, setServiceEditor] = useState<ModelChannel | null | undefined>(undefined);
    const [serviceEditorTab, setServiceEditorTab] = useState<"connection" | "models">("connection");
    const requests = useRef(createChannelCatalogRequests());
    const deleting = useRef(new Set<string>());
    const [deleteFailures, setDeleteFailures] = useState<Record<string, string>>({});
    // 左栏选中项：默认跟随第一个渠道，渠道被删除后自动回落到可用的第一个。
    const [pickedChannelId, setPickedChannelId] = useState(requestedChannelId || "");
    useEffect(() => { if (requestedChannelId) setPickedChannelId(requestedChannelId); }, [requestedChannelId]);
    useEffect(() => () => requests.current.cancelAll(), []);
    const cancelCatalog = (id: string) => {
        requests.current.cancel(id);
        setLoadingChannelIds((items) => items.filter((item) => item !== id));
    };

    const userChannels = config.channels.filter((channel) => channel.scope !== "system");
    const activeChannel = userChannels.find((channel) => channel.id === pickedChannelId) || userChannels[0];
    const runningHubReady = Boolean(config.runningHub.enabled && config.runningHub.baseUrl.trim() && config.runningHub.apiKey.trim() && config.runningHub.workflowId.trim());

    const updateChannels = (channels: ModelChannel[], baseConfig = config) => {
        replaceConfig(withChannels(baseConfig, channels));
    };

    const retrySave = async () => {
        await flushModelConfig();
        const saved = getModelConfigPersistenceState();
        if (saved.status === "saved" && !saved.dirty) message.success("渠道配置已保存");
        else message.error(saved.error || "渠道配置未保存，请重试");
    };

    const addChannel = () => {
        setServiceEditorTab("connection");
        setServiceEditor(null);
    };

    const openServiceEditor = (channel: ModelChannel, tab: "connection" | "models") => {
        cancelCatalog(channel.id);
        setServiceEditorTab(tab);
        setServiceEditor(channel);
    };

    const saveService = async (channel: ModelChannel) => {
        cancelCatalog(channel.id);
        const latest = useConfigStore.getState().config;
        const current = latest.channels.find(item => item.id === channel.id);
        const merged = mergeModelChannel(serviceEditor || undefined, channel, current);
        if (!merged) throw new Error("此渠道已不存在，请重新添加");
        const channels = latest.channels.some((item) => item.id === channel.id)
            ? latest.channels.map((item) => item.id === channel.id ? merged : item)
            : [...latest.channels, merged];
        updateChannels(channels, latest);
        await flushModelConfig();
        const saved = getModelConfigPersistenceState();
        if (saved.status !== "saved" || saved.dirty) throw new Error(saved.error || "渠道尚未保存，请重试");
        setPickedChannelId(channel.id);
        message.success("渠道已保存，可在基础设置选择默认模型");
    };

    const deleteChannel = async (id: string) => {
        if (deleting.current.has(id)) return;
        const latest = useConfigStore.getState().config;
        const channel = latest.channels.find((item) => item.id === id);
        if (channel?.scope === "system") {
            message.warning("系统渠道由管理员维护");
            return;
        }
        deleting.current.add(id);
        cancelCatalog(id);
        const next = withChannels(latest, latest.channels.filter((item) => item.id !== id));
        replaceConfig(next);
        try {
            await commitModelConfig(next);
            await flushModelConfig();
            const saved = getModelConfigPersistenceState();
            if (saved.status === "error" || saved.dirty) throw new Error(saved.error || "删除尚未保存");
            setDeleteFailures((items) => { const next = { ...items }; delete next[id]; return next; });
            recordChannelDelete({ scope: channel?.scope, before: latest.channels.length, after: next.channels.length });
            message.success("渠道已删除并保存");
        } catch (error) {
            const detail = getErrorMessage(error, "保存失败");
            setDeleteFailures((items) => ({ ...items, [id]: `${channel?.name || "渠道"}删除尚未保存：${detail}。请重试，重新加载可能恢复原渠道。` }));
        } finally {
            deleting.current.delete(id);
        }
    };

    const setChannelLoading = (id: string, loading: boolean) => {
        setLoadingChannelIds((items) => (loading ? Array.from(new Set([...items, id])) : items.filter((item) => item !== id)));
    };

    const refreshChannelModels = async (channel: ModelChannel) => {
        const connectionError = channelConnectionError(channel);
        if (connectionError) {
            message.error(`${channel.name || "当前渠道"}：${connectionError}`);
            return;
        }
        setChannelLoading(channel.id, true);
        const request = requests.current.start(channel.id);
        try {
            const [result, protocols] = await Promise.all([fetchChannelModels(channel, true, request.signal), fetchPluginProviderCatalog("user.custom-channel")]);
            if (!requests.current.current(channel.id, request)) return;
            if (!result.models.length) {
                message.warning(`${channel.name || "当前渠道"}未返回模型，已保留现有手工模型`);
                return;
            }
            const latestConfig = useConfigStore.getState().config;
            const latestChannel = latestConfig.channels.find((item) => item.id === channel.id);
            if (!latestChannel) return;
            if (channelConnectionSignature(latestChannel) !== channelConnectionSignature(channel)) {
                return;
            }
            updateChannels(
                latestConfig.channels.map((item) => (item.id === channel.id ? applyFetchedChannelModelCatalog(item, result, protocols) : item)),
                latestConfig,
            );
            await flushModelConfig();
            const saved = getModelConfigPersistenceState();
            if (saved.status === "error" || saved.dirty) throw new Error(saved.error || "模型列表尚未保存，请重试");
            message.success(`${latestChannel.name || "当前渠道"}已选模型规格已更新并保存`);
        } catch (error) {
            if (requests.current.current(channel.id, request)) message.error(channelModelFetchErrorMessage(error));
        } finally {
            if (requests.current.current(channel.id, request)) setChannelLoading(channel.id, false);
            requests.current.finish(channel.id, request);
        }
    };

    return (
        <Form layout="vertical" requiredMark={false}>
            {persistence.status === "error" && persistence.dirty && <Alert type="error" showIcon title={`渠道配置未保存：${persistence.error}`} action={<Button onClick={() => void retrySave()}>重试保存</Button>} />}
            {Object.entries(deleteFailures).map(([id, detail]) => <Alert key={id} type="error" showIcon title={detail} action={<Button onClick={() => void deleteChannel(id)}>重试删除</Button>} />)}
            {onOpenRunningHub ? (
                <section className="settings-section mb-3">
                    <div className="mb-3">
                        <h3 className="text-sm font-semibold">个人工作流渠道</h3>
                        <p className="mt-1 text-xs text-foreground/55">RunningHub 使用独立的云端工作流参数与执行通道。</p>
                    </div>
                    <div className="grid gap-2 lg:grid-cols-2">
                        {onOpenRunningHub ? (
                            <WorkflowChannelEntry
                                icon={<Workflow className="size-4" />}
                                title="RunningHub"
                                description="云端工作流和 RunningHub App"
                                status={runningHubReady ? `${config.runningHub.workflows.length} 个工作流已配置` : config.runningHub.enabled ? "待完成连接和工作流配置" : "未启用"}
                                ready={runningHubReady}
                                onOpen={onOpenRunningHub}
                            />
                        ) : null}
                    </div>
                </section>
            ) : null}
            {userChannels.length ? (
                <>
                <div className="settings-pane-header">
                    <h2>模型渠道</h2>
                    {onOpenModels ? <Button type="link" size="small" onClick={onOpenModels}>设置默认模型</Button> : null}
                </div>
                <div className="settings-channel-layout">
                    <aside className="settings-channel-master" aria-label="模型渠道">
                        <div className="settings-channel-master-head">
                            <Button type="text" icon={<Plus aria-hidden className="size-4" />} onClick={addChannel}>添加渠道</Button>
                        </div>
                        <ul className="settings-channel-master-list">
                            {userChannels.map((channel) => {
                                const active = channel.id === activeChannel?.id;
                                return (
                                    <li key={channel.id}>
                                        <button
                                            type="button"
                                            className={`settings-channel-master-item${active ? " is-active" : ""}`}
                                            aria-current={active ? "true" : undefined}
                                            onClick={() => setPickedChannelId(channel.id)}
                                        >
                                            <ModelLogo icon={MODEL_SERVICE_PRESETS.find((preset) => preset.id === servicePresetFor(channel))?.icon} size={18} />
                                            <span className="settings-channel-master-text">
                                                <span className="settings-channel-master-name">{channel.name || DEFAULT_NAMES.channel}</span>
                                            </span>
                                            <span className="settings-channel-master-count" aria-label={`${channel.models.length} 个模型`}>{channel.models.length}</span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </aside>
                    <div className="settings-channel-detail">
                <div className="settings-channel-list">
                    {activeChannel ? [activeChannel].map((channel) => {
                        return (
                            <section key={channel.id} aria-labelledby={`channel-${channel.id}-title`}>
                                <div className="settings-channel-detail-head">
                                    <div className="settings-channel-detail-info">
                                        <h3 id={`channel-${channel.id}-title`} className="settings-channel-detail-name">
                                            {channel.name || DEFAULT_NAMES.channel}
                                        </h3>
                                        <ChannelStatus channel={channel} persistence={persistence} />
                                    </div>
                                    <div className="settings-channel-detail-actions">
                                    <Button
                                        size="small"
                                        icon={<RefreshCw className="size-3.5" />}
                                        loading={loadingChannelIds.includes(channel.id)}
                                        onClick={() => void refreshChannelModels(channel)}
                                    >
                                        刷新已选模型规格
                                    </Button>
                                    <Button
                                        size="small"
                                        icon={<Pencil className="size-3.5" />}
                                        onClick={() => openServiceEditor(channel, "connection")}
                                    >
                                        编辑渠道
                                    </Button>
                                    <Button size="small" onClick={() => openServiceEditor(channel, "models")}>管理模型</Button>
                                    <Popconfirm classNames={{ root: "model-channel-delete-confirm" }} title="删除个人模型渠道？" description="该渠道关联的模型选择会同时移除。" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onOpenChange={recordChannelDeleteConfirmOpen} onConfirm={() => deleteChannel(channel.id)}>
                                        <Button
                                            title="删除渠道"
                                            className="size-10 p-0 sm:size-8"
                                            aria-label={`删除渠道 ${channel.name || DEFAULT_NAMES.channel}`}
                                            size="small"
                                            type="text"
                                            danger
                                            icon={<Trash2 className="size-3.5" />}
                                        />
                                    </Popconfirm>
                                    </div>
                                </div>
                                <ChannelModelSettings
                                    channel={channel}
                                    onChange={(profiles) => {
                                        // 只改 store；持久化仍由 workspace-bootstrap-hydrator 的自动保存负责。
                                        const latest = useConfigStore.getState().config;
                                        updateChannels(latest.channels.map((item) => item.id === channel.id ? { ...item, modelProfiles: profiles } : item), latest);
                                    }}
                                />
                            </section>
                        );
                    }) : null}
                </div>
                    </div>
                </div>
                </>
            ) : (
                <WorkspaceState
                    icon="settings"
                    compact
                    title="添加你的第一个模型渠道"
                    action={
                        <Button icon={<Plus className="size-4" />} onClick={addChannel}>
                            添加渠道
                        </Button>
                    }
                />
            )}
            {serviceEditor !== undefined && <ModelServiceEditor initial={serviceEditor || undefined} initialTab={serviceEditorTab} onClose={() => setServiceEditor(undefined)} onSave={saveService} />}
        </Form>
    );
}

export function applyFetchedChannelModelCatalog(channel: ModelChannel, result: ChannelModelFetchResult, protocols?: ModelProtocolDefinition[]): ModelChannel {
    const profiles = protocols ? result.catalog.map(item => serviceModelProfile(channel, item, protocols)) : mergeFetchedChannelModelProfiles(channel, result.catalog);
    const existing = new Map((channel.modelProfiles || []).map((profile) => [profile.model, profile]));
    // Refresh updates the catalog without silently enabling new models or removing manual ones.
    return {
        ...channel,
        models: channel.models,
        modelProfiles: profiles.map((profile) => {
            const previous = existing.get(profile.model);
            if (!previous?.protocol || (protocols && profile.protocol && previous.protocol !== profile.protocol)) return profile;
            const provider = protocols?.find(p => p.value === previous.protocol);
            const item = result.catalog.find(entry => entry.id === profile.model);
            const updated = provider ? refreshModelCapabilities(previous, provider, item) : previous;
            return seedancePortraitModel(profile.model) ? { ...updated, videoPricing: item?.videoPricing ?? null } : updated;
        }).concat((channel.modelProfiles || []).filter((profile) => !profiles.some((item) => item.model === profile.model))
            .map((profile) => seedancePortraitModel(profile.model) ? { ...profile, videoPricing: null } : profile)),
    };
}

function WorkflowChannelEntry({ icon, title, description, status, ready, onOpen }: { icon: ReactNode; title: string; description: string; status: string; ready: boolean; onOpen?: () => void }) {
    return (
        <div className="settings-channel flex min-w-0 items-center justify-between gap-3 p-3">
            <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-0.5 shrink-0 text-[var(--workspace-accent)]" aria-hidden="true">
                    {icon}
                </span>
                <div className="min-w-0">
                    <h4 className="text-sm font-semibold">{title}</h4>
                    <p className="mt-0.5 truncate text-xs text-foreground/55">{description}</p>
                    <span className={`settings-channel-status mt-1.5 ${ready ? "is-ready" : "is-warning"}`}>
                        <i aria-hidden="true" />
                        {status}
                    </span>
                </div>
            </div>
            <Button size="small" onClick={onOpen} disabled={!onOpen}>
                配置
            </Button>
        </div>
    );
}

export function channelValidationError(channel: ModelChannel) {
    return channelConnectionError(channel) || validateChannelHeaders(channel.headers) || (!channel.models.length ? "请添加至少一个模型" : "");
}

export function isChannelReady(channel: ModelChannel) {
    return !channelValidationError(channel);
}

export function focusInvalidChannelField(channel: ModelChannel) {
    const baseUrlError = channelConnectionError({ ...channel, apiKey: "valid", secretKey: "valid" });
    const field = baseUrlError ? "base-url" : !channelHasGenerationCredential(channel) && !channelAllowsEmptyAPIKey(channel) ? "api-key" : requiresSecretKey(channel) && !channel.secretKey?.trim() ? "secret-key" : "models";
    requestAnimationFrame(() => {
        const element = document.getElementById(`channel-${channel.id}-${field}`);
        element?.scrollIntoView({ behavior: "smooth", block: "center" });
        element?.focus({ preventScroll: true });
    });
}

function ChannelStatus({ channel, persistence }: { channel: ModelChannel; persistence: ModelConfigPersistenceState }) {
    const receipts = useModelConnectionTests((state) => state.receipts);
    const tested = channel.models.map((model) => currentModelConnectionReceipt(receipts, channel, model));
    const passed = tested.filter((result) => result?.success).length;
    const failed = tested.filter((result) => result && !result.success).length;
    const error = channelValidationError(channel);
    const label = modelConfigChannelStatusLabel(channel, persistence);
    const testLabel = failed ? `${failed} 个模型测试失败` : passed ? `${passed}/${channel.models.length} 个模型测试通过` : label;
    if (!error && !failed && persistence.status !== "saving" && persistence.status !== "error") return null;
    return (
        <span className={`settings-channel-status settings-channel-feedback${error || failed || persistence.status === "error" ? " is-warning" : ""}`} role="status">
            <i aria-hidden="true" />
            {error || (persistence.status === "saving" || persistence.status === "error" ? label : testLabel)}
        </span>
    );
}

export function modelConfigChannelStatusLabel(channel: ModelChannel, persistence: ModelConfigPersistenceState) {

    if (!channelHasGenerationCredential(channel) && !channelAllowsEmptyAPIKey(channel)) return "待配置";
    if (persistence.status === "saving") return "保存中";
    if (persistence.status === "error") return "保存失败";
    if (persistence.status === "saved") return "已保存 · 尚未测试";
    return "尚未测试";
}

export function withChannels(config: AiConfig, channels: ModelChannel[]): AiConfig {
    const models = modelOptionsFromChannels(channels);
    const imageModels = filterModelsByCapability(models, "image", channels);
    const videoModels = filterModelsByCapability(models, "video", channels);
    const textModels = filterModelsByCapability(models, "text", channels);
    const audioModels = filterModelsByCapability(models, "audio", channels);
    return {
        ...config,
        channels,
        models,
        model: normalizeDefaultModel(config.model, models),
        assistantModel: config.channels.some((channel) => !channels.some((item) => item.id === channel.id) && config.assistantModel?.startsWith(`${channel.id}::`)) ? "" : config.assistantModel,
        baseUrl: channels[0]?.baseUrl || config.baseUrl,
        apiKey: channels[0]?.apiKey || config.apiKey,
        apiFormat: channels[0]?.apiFormat || config.apiFormat,
        imageModels,
        videoModels,
        textModels,
        audioModels,
        imageModel: normalizeDefaultModel(config.imageModel, imageModels),
        videoModel: normalizeDefaultModel(config.videoModel, videoModels),
        textModel: normalizeDefaultModel(config.textModel, textModels),
        audioModel: normalizeDefaultModel(config.audioModel, audioModels),
    };
}

function normalizeDefaultModel(value: string, options: string[]) {
    return options.includes(value) ? value : options[0] || "";
}

function channelModelFetchErrorMessage(error: unknown) {
    if (getTransportFailureKind(error) === "timeout") return "读取模型目录超时，请检查地址和网络后重试";
    return getErrorMessage(error, "读取模型失败");
}

function channelConnectionError(channel: ModelChannel) {
    const baseUrl = channel.baseUrl.trim();
    if (!baseUrl) return "请填写 Base URL";
    try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "Base URL 只支持 HTTP 或 HTTPS";
    } catch {
        return "Base URL 格式不正确";
    }
    if (!channelHasGenerationCredential(channel) && !channelAllowsEmptyAPIKey(channel)) return "请填写 API Key / Access Key";
    if (requiresSecretKey(channel) && !channel.secretKey?.trim()) return "当前协议需要填写 Secret Key";
    return "";
}

function channelConnectionSignature(channel: ModelChannel) {
    return [channel.baseUrl.trim(), channel.referenceAssetOrigin?.trim() || "", channel.apiKey.trim(), channel.secretKey?.trim() || "", channel.apiFormat, JSON.stringify(channel.headers || [])].join("\n");
}

function requiresSecretKey(channel: ModelChannel) {
    return channel.modelProfiles?.some((item) => item.protocol?.startsWith("volcengine-jimeng-")) === true;
}
