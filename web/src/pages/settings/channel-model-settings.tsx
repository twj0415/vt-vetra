import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, InputNumber, Popconfirm, Segmented, Select, Switch } from "antd";
import { audioSpeechProfile, defaultAudioCapability, type AudioCapabilityConfig } from "@/lib/audio-generation";
import { ReferenceMediaTransportFields } from "./reference-media-transport-fields";
import { ChevronRight, FlaskConical, RefreshCw, RotateCcw } from "lucide-react";
import { ModelLogo } from "@/components/model-logo";
import { inferModelLogoIcon } from "@/lib/model-logo-inference";

import { ModelEditorModal } from "@/components/model-editor-modal";
import { ModelProtocolBrowser } from "@/components/model-protocol-browser";
import { testChannelModelConnection } from "@/lib/model-connection-test";
import { seedancePortraitLabel } from "@/lib/seedance-portrait";
import { CapabilityGroup, ModelCapabilityEditor } from "@/components/model-capability-editor";
import { creationParameters, defaultModelCapabilityConfig, imageLayerDecompositionEnabled } from "@/lib/model-capabilities";
import { defaultProtocolForCapability, defaultProtocolForModel, inferProtocolCapabilityFromModel, modelProtocolCapability, modelProtocolDefinition, type ModelProtocol, type ModelProtocolDefinition, type ProtocolCapability } from "@/lib/model-protocols";
import { fetchPluginProviderCatalog } from "@/services/api/plugin-catalog";
import { fetchChannelModels } from "@/services/api/image-models";
import { changeModelProtocol, channelCapabilityLimits, constrainChannelCapabilities, protocolCapabilities, refreshModelCapabilities, type ChannelModelCatalogItem } from "@/lib/channel-model-catalog";
import { metasoVideoUpgrades } from "@/lib/model-service-presets";
import { GenerationParameterFields } from "@/components/generation-parameter-fields";
import { modelOptionName, type ModelChannel } from "@/stores/use-config-store";
import { currentModelConnectionReceipt, useModelConnectionTests } from "@/stores/use-model-connection-tests";
import { getErrorMessage } from "@/lib/errors";
import { MEDIA_KIND_LABELS, type MediaKind } from "@/constants/labels";

type ModelProfile = NonNullable<ModelChannel["modelProfiles"]>[number];

export function ChannelModelSettings({ channel, onChange, draft = false, catalog }: { channel: ModelChannel; onChange: (profiles: ModelProfile[]) => void; draft?: boolean; catalog?: ChannelModelCatalogItem[] }) {
    const { message } = App.useApp();
    const [testingModel, setTestingModel] = useState("");
    const [refreshing, setRefreshing] = useState(false);
    const refreshRequest = useRef<AbortController | undefined>(undefined);
    const [editorTab, setEditorTab] = useState("protocol");
    const [protocolLoading, setProtocolLoading] = useState(true);
    const [protocolError, setProtocolError] = useState("");
    const [activeModel, setActiveModel] = useState<string | null>(null);
    useEffect(() => () => { refreshRequest.current?.abort(); }, [channel.id, channel.baseUrl, channel.modelProfiles, activeModel]);
    const [availableProtocols, setAvailableProtocols] = useState<ModelProtocolDefinition[]>([]);
    const { receipts, record } = useModelConnectionTests();
    const testResult = activeModel ? currentModelConnectionReceipt(receipts, channel, activeModel) : undefined;

    useEffect(() => {
        let active = true;
        void fetchPluginProviderCatalog("user.custom-channel").then((items) => { if (active) setAvailableProtocols(items); })
            .catch((error) => { if (active) setProtocolError(getErrorMessage(error, "协议目录读取失败")); })
            .finally(() => { if (active) setProtocolLoading(false); });
        return () => { active = false; };
    }, []);

    if (!channel.models.length) return (
        <p className="channel-model-empty">暂无模型，请编辑渠道，在模型管理中获取列表或手动添加。</p>
    );

    const updateProfile = (model: string, patch: Partial<ModelProfile>) => {
        const defaultProtocol = inferProtocolCapabilityFromModel(model) === "video" ? channel.interfaceType : defaultProtocolForModel(model, availableProtocols);
        const defaultCap = modelProtocolCapability(defaultProtocol, availableProtocols) || inferProtocolCapabilityFromModel(model);
        const current = channel.modelProfiles?.find((item) => item.model === model) || {
            model,
            capability: defaultCap,
            protocol: defaultProtocol,
            capabilityConfig: defaultModelCapabilityConfig(defaultProtocol, model),
        };
        let nextProfile: ModelProfile = { ...current, ...patch, model };
        // 绑定编辑时继承的渠道协议，避免保存时重新推断协议并覆盖本次参数修改。
        if (!("protocol" in patch) && !nextProfile.protocol && model === activeModel && activeProtocol) {
            nextProfile.protocol = activeProtocol;
            nextProfile.authType = definition?.authType;
        }
        if ("protocol" in patch) {
            const definition = modelProtocolDefinition(nextProfile.protocol, availableProtocols);
            if (nextProfile.protocol === current.protocol && nextProfile.capability === current.capability && current.capabilityConfig) return;
            const item = catalog?.find(entry => entry.id === model);
            nextProfile = changeModelProtocol(current, nextProfile.capability, definition, item);
        }
        const next = [...(channel.modelProfiles || []).filter((item) => item.model !== model), nextProfile];
        onChange(next);
    };

    const testModel = async (model: string, capability: ModelProfile["capability"], protocol: ModelProtocol) => {
        setTestingModel(model);
        try {
            const detail = await testChannelModelConnection(channel, model, capability, protocol);
            record(channel, model, { success: true, detail });
            message.success("模型测试通过");
        } catch (error) {
            const detail = getErrorMessage(error, "模型测试失败");
            record(channel, model, { success: false, detail });
            message.error("模型测试失败，请查看测试结果");
        } finally {
            setTestingModel("");
        }
    };

    const activeModelProfile = activeModel ? channel.modelProfiles?.find((item) => item.model === activeModel) : undefined;
    const inferredProtocol = activeModel ? (inferProtocolCapabilityFromModel(activeModel) === "video" ? channel.interfaceType || "" : defaultProtocolForModel(activeModel, availableProtocols)) : "";
    const activeCapability = activeModelProfile?.capability || modelProtocolCapability(inferredProtocol, availableProtocols) || (activeModel ? inferProtocolCapabilityFromModel(activeModel) : "text");
    const inheritedProtocol = modelProtocolCapability(channel.interfaceType, availableProtocols) === activeCapability ? channel.interfaceType : undefined;
    const activeProtocol = activeModelProfile ? activeModelProfile.protocol || inheritedProtocol || "" : inferredProtocol;
    const definition = modelProtocolDefinition(activeProtocol, availableProtocols);
    const activeConfig = activeModelProfile?.capabilityConfig?.[activeCapability] ? activeModelProfile.capabilityConfig : protocolCapabilities(definition, activeModel || "", activeProtocol);
    const parameters = creationParameters(activeProtocol, activeConfig.parameters);
    const limits = channelCapabilityLimits(activeModelProfile || { model: activeModel || "", capability: activeCapability }, definition);
    const hasCatalog = activeModelProfile?.videoCapabilitiesVersion !== undefined || Boolean(activeModelProfile?.catalogLimits);
    const refresh = async (reset: boolean) => {
        if (!activeModel || !activeProtocol) return;
        const controller = new AbortController();
        refreshRequest.current = controller;
        setRefreshing(true);
        try {
            const [protocols, result] = await Promise.all([
                fetchPluginProviderCatalog("user.custom-channel"),
                reset ? undefined : fetchChannelModels(channel, true, controller.signal),
            ]);
            if (controller.signal.aborted) return;
            const provider = modelProtocolDefinition(activeProtocol, protocols);
            if (!provider) throw new Error("当前协议不可用，请检查插件");
            const item = result?.catalog.find(entry => entry.id === activeModel);
            const profile = { ...activeModelProfile, model: activeModel, protocol: activeProtocol, capability: activeCapability };
            const next = reset ? changeModelProtocol(profile, activeCapability, provider) : refreshModelCapabilities(profile, provider, item);
            setAvailableProtocols(protocols);
            updateProfile(activeModel, { capabilityConfig: next.capabilityConfig, capabilityBaseline: next.capabilityBaseline, catalogLimits: next.catalogLimits, videoCapabilitiesVersion: next.videoCapabilitiesVersion, ...(reset ? { defaultOptions: undefined } : {}) });
            message.success(reset ? "已恢复默认能力" : "已更新模型能力");
        } catch (error) {
            if (!controller.signal.aborted) message.error(getErrorMessage(error, "更新模型能力失败"));
        } finally {
            if (refreshRequest.current === controller) setRefreshing(false);
        }
    };
    const layerDecomposition = activeCapability === "image" && imageLayerDecompositionEnabled(activeModelProfile?.capabilityConfig, activeProtocol);
    const models = channel.models.map((rawModel) => {
        const model = modelOptionName(rawModel);
        const profile = channel.modelProfiles?.find((item) => item.model === model);
        const protocol = profile ? profile.protocol || channel.interfaceType || "" : (inferProtocolCapabilityFromModel(model) === "video" ? channel.interfaceType || "" : defaultProtocolForModel(model, availableProtocols));
        const capability = profile?.capability || modelProtocolCapability(protocol, availableProtocols) || inferProtocolCapabilityFromModel(model);
        return { model, capability, displayName: seedancePortraitLabel(model) || profile?.displayName?.trim() || model };
    });
    const groups = (["text", "image", "video", "audio"] as const)
        .map((capability) => ({ capability, models: models.filter((item) => item.capability === capability) }))
        .filter((group) => group.models.length);
    const upgrades = metasoVideoUpgrades(channel, availableProtocols);
    const legacyModels = upgrades.map(item => item.model);
    const extraSettings = activeModel && <>
        {parameters && Object.keys(parameters).length > 0 && <CapabilityGroup title="高级参数" description="开关控制生成时可用的选项，按钮设置默认值。">
            <GenerationParameterFields parameters={parameters} onEdit={parameters => updateProfile(activeModel, { capabilityConfig: { ...activeConfig, parameters } })} />
        </CapabilityGroup>}
        {channel.scope !== "system" && activeCapability !== "text" && activeProtocol !== "full-video" && <CapabilityGroup title="素材传输">
            <ReferenceMediaTransportFields capability={activeCapability} value={activeModelProfile?.referenceMediaTransport} onChange={referenceMediaTransport => updateProfile(activeModel, { referenceMediaTransport })} />
        </CapabilityGroup>}
    </>;

    return (
        <div className="channel-model-settings">
            {legacyModels.length > 0 && <Popconfirm
                title="切换到秘塔视频？"
                description={`仅更新本渠道的 ${legacyModels.join("、")}，按秘塔模板重置这些模型的协议参数。`}
                okText="切换协议"
                onConfirm={() => {
                    const remaining = (channel.modelProfiles || []).filter(item => !legacyModels.includes(item.model));
                    onChange([...remaining, ...upgrades]);
                }}>
                <Button size="small">切换到秘塔视频</Button>
            </Popconfirm>}
            {groups.map(({ capability, models: groupModels }) => (
                <section key={capability} className="channel-model-group" aria-label={`${capabilityLabel(capability)}模型`}>
                    <div className="channel-model-group-heading">
                        <h4>{capabilityLabel(capability)}</h4>
                        <span aria-label={`${groupModels.length} 个模型`}>{groupModels.length}</span>
                    </div>
                    <ul className="channel-model-list" aria-label={`${capabilityLabel(capability)}模型列表`}>
                        {groupModels.map(({ model, displayName }) => (
                            <li key={model}>
                                <button type="button" className="channel-model-row" aria-label={`配置 ${displayName}`} onClick={() => { setEditorTab("protocol"); setActiveModel(model); }}>
                                    <span className="channel-model-logo" aria-hidden><ModelLogo icon={channel.modelProfiles?.find((profile) => profile.model === model)?.icon || inferModelLogoIcon(model)} size={16} /></span>
                                    <span className="channel-model-name" title={displayName === model ? model : `${displayName} (${model})`}>
                                        {displayName}
                                    </span>
                                    <span className="channel-model-action">配置<ChevronRight aria-hidden className="size-3.5" /></span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            ))}
            <ModelEditorModal
                open={Boolean(activeModel)}
                busy={Boolean(testingModel) || refreshing}
                title="编辑模型使用配置"
                subtitle={activeModel || ""}
                activeKey={editorTab}
                onTabChange={setEditorTab}
                onClose={() => setActiveModel(null)}
                footer={
                    <div className="model-editor-footer">
                        <span className="text-xs text-foreground/50">{draft ? "协议、能力和参数更改需在渠道弹窗中保存" : "更改将自动保存到本地工作区"}</span>
                        <div className="model-editor-footer-actions">
                            <Popconfirm title="生成一次测试结果？" description="会向当前服务商提交真实生成任务，费用由服务商收取。结果可在任务中心查看。" okText="开始生成" cancelText="取消" onConfirm={() => { if (activeModel && activeProtocol) void testModel(activeModel, activeCapability, activeProtocol); }}>
                            <Button
                                icon={<FlaskConical className="size-4" />}
                                loading={Boolean(testingModel)}
                                disabled={layerDecomposition || !activeProtocol || protocolLoading || Boolean(protocolError)}
                            >
                                生成测试
                            </Button>
                            </Popconfirm>
                            <Button disabled={Boolean(testingModel)} onClick={() => setActiveModel(null)}>完成</Button>
                        </div>
                    </div>
                }
                items={activeModel ? [
                    {
                        key: "protocol",
                        label: "基本信息",
                        children: <div className="channel-model-protocol-layout" inert={Boolean(testingModel)}>
                            {!testingModel && testResult && <Alert type={testResult.success ? "success" : "error"} title={testResult.detail} showIcon />}
                            <section className="channel-model-capability-field">
                                <div className="text-xs font-medium">模型能力</div>
                                <Segmented<ProtocolCapability>
                                    block
                                    options={[{ label: "文本", value: "text" }, { label: "图片", value: "image" }, { label: "视频", value: "video" }, { label: "音频", value: "audio" }]}
                                    value={activeCapability}
                                    onChange={(nextCapability) => {
                                        const nextProtocol = availableProtocols.find((item) => item.value === activeProtocol && item.capability === nextCapability && item.enabled !== false)?.value || (nextCapability === "video" ? undefined : defaultProtocolForCapability(nextCapability, availableProtocols));
                                        updateProfile(activeModel, {
                                            protocol: nextProtocol,
                                            capability: nextCapability,
                                        });
                                    }}
                                />
                            </section>
                            <section className="channel-model-protocol-field">
                                <div className="text-xs font-medium">请求协议</div>
                                <ModelProtocolBrowser
                                    loading={protocolLoading}
                                    error={protocolError}
                                    capability={activeCapability}
                                    value={activeProtocol}
                                    protocols={availableProtocols}
                                    onChange={(protocol) => updateProfile(activeModel, { protocol })}
                                />
                            </section>
                        </div>,
                    },
                    {
                        key: "capabilities",
                        label: "能力与参数",
                        children: <div className="model-capability-settings" key={`${channel.id}-${activeModel}-${activeProtocol}`} inert={Boolean(testingModel) || refreshing}>
                            {activeProtocol && <div className="model-capability-actions">
                                <span>{hasCatalog ? "渠道规格" : limits.template ? "插件预设" : "基础配置"} · 仅对 {channel.name} 生效</span>
                                <Button type="text" icon={<RefreshCw size={14} />} loading={refreshing} onClick={() => void refresh(false)}>更新模型能力</Button>
                                <Popconfirm title="清除该模型的手动调整？" description={hasCatalog ? "将按已获取的渠道规格恢复默认值。" : undefined} okText="恢复" cancelText="取消" onConfirm={() => refresh(true)}>
                                    <Button type="text" icon={<RotateCcw size={14} />}>恢复默认</Button>
                                </Popconfirm>
                            </div>}
                            {layerDecomposition && <Alert type="info" title="图片拆层需要源图，当前无源图生成测试不适用。配置可保存，专用拆层测试入口尚未接入。" showIcon />}
                            {activeCapability === "text" || activeCapability === "image" || activeCapability === "video" ? (
                                <ModelCapabilityEditor
                                    capability={activeCapability}
                                    model={activeModel}
                                    value={activeConfig}
                                    limits={limits}
                                    protocol={activeProtocol}
                                    onChange={(capabilityConfig) => updateProfile(activeModel, { capabilityConfig: { ...constrainChannelCapabilities(capabilityConfig, limits), parameters } })}
                                >
                                    {extraSettings}
                                </ModelCapabilityEditor>
                            ) : <>
                                <AudioLimits model={activeModel} value={activeConfig.audio || defaultAudioCapability(activeModel)} onChange={audio => updateProfile(activeModel, { capabilityConfig: { version: 1, audio, parameters: activeConfig.parameters } })} />
                                {extraSettings}
                            </>}
                        </div>,
                    },
                ] : []}
            />
        </div>
    );
}

function AudioLimits({ model, value, onChange }: { model: string; value: AudioCapabilityConfig; onChange: (limits: AudioCapabilityConfig) => void }) {
    const profile = audioSpeechProfile(model);
    return <div className="space-y-3 text-sm">
        {profile.showVoice && <label className="block">可用音色
            <Select className="w-full" mode="tags" options={profile.voices} value={value.voices} onChange={voices => { if (voices.length) onChange({ ...value, voices }); }} />
        </label>}
        <label className="block">输出格式
            <Select className="w-full" mode="multiple" options={profile.formats} value={value.formats} onChange={formats => { if (formats.length) onChange({ ...value, formats }); }} />
        </label>
        {profile.showSpeed && <div className="flex items-center gap-2">语速范围
            <InputNumber aria-label="最慢语速" step={0.05} min={profile.speedMin} max={value.speedMax} value={value.speedMin} onChange={speedMin => { if (speedMin) onChange({ ...value, speedMin }); }} /> 至
            <InputNumber aria-label="最快语速" step={0.05} min={value.speedMin} max={profile.speedMax} value={value.speedMax} onChange={speedMax => { if (speedMax) onChange({ ...value, speedMax }); }} />
        </div>}
        {profile.showInstructions && <label>语音指令 <Switch size="small" checked={value.instructions} onChange={instructions => onChange({ ...value, instructions })} /></label>}
    </div>;
}

function capabilityLabel(value: ModelProfile["capability"]) {
    return MEDIA_KIND_LABELS[value as MediaKind] ?? "待配置";
}
