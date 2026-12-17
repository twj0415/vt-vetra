import { App, Button } from "antd";
import { ArrowLeft, HardDrive, Plug, Settings2, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { CollectionPage, FilterChips } from "@/components/layout/collection-page";
import { ChannelSettingsPane, channelValidationError, focusInvalidChannelField, isChannelReady } from "./channel-settings-pane";
import { ModelDefaultGrid } from "./model-default-grid";
import { AgentSettingsPane } from "./agent-settings-pane";
import { CreationSettingsPane } from "./creation-settings-pane";
import DiagnosticsPanel from "./diagnostics-panel";
import { StorageSettingsPane } from "./storage-settings-pane";
import { ReferenceStoragePane } from "./reference-storage-pane";
import { getDesktopStorageBinding } from "@/services/desktop-runtime";
import { EmptyState } from "@/components/ui/product/empty-state";
import { AgentClientsSettingsPane } from "@/pages/agents";
import { flushModelConfig, getModelConfigPersistenceState } from "@/services/model-config-repository";
import { getErrorMessage } from "@/lib/errors";
import { PRODUCT_NAME } from "@/constants/brand";
import { DEFAULT_NAMES } from "@/constants/default-names";
import { isSettingsSection, type SettingsSection } from "@/constants/routes";
import { SettingsSaveStatus, useSettingsAutosave } from "./use-settings-autosave";

type ConfigSectionKey = SettingsSection;

export default function SettingsPage() {
    return <div className="settings-app">
        <SettingsContent />
    </div>;
}

function SettingsContent() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedSection = searchParams.get("section");
    const customChannelsEnabled = useUserStore((state) => state.features.customChannelsEnabled);
    const activeTab = requestedSection === "models" || requestedSection === "agent" || requestedSection === "diagnostics" ? "basic" : isSettingsSection(requestedSection) ? requestedSection : "basic";
    const autosave = useSettingsAutosave();
    const [finishing, setFinishing] = useState(false);
    // 分节切换走 chips，页面不再用 Tabs。已访问过的分节保持挂载（等价原 destroyOnHidden={false}），
    // 未访问过的首次进入才挂载，避免一进设置页就把模型、存储、MCP 三个重面板全挂上去。
    const [visitedSections, setVisitedSections] = useState<ConfigSectionKey[]>(() => [activeTab]);
    useEffect(() => {
        setVisitedSections((current) => current.includes(activeTab) ? current : [...current, activeTab]);
    }, [activeTab]);
    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const shouldPromptContinue = searchParams.get("continue") === "1";
    const requestedChannelId = searchParams.get("channelId") || undefined;
    const userChannels = config.channels.filter((channel) => channel.scope !== "system");
    const nativeStorage = Boolean(getDesktopStorageBinding());

    const selectSection = (section: ConfigSectionKey) => {
        const next = new URLSearchParams(searchParams);
        next.set("section", section);
        setSearchParams(next, { replace: true });
    };

    const selectSettingsTab = (section: ConfigSectionKey) => {
        const next = new URLSearchParams(searchParams);
        next.set("section", section);
        next.delete("panel");
        next.delete("taskId");
        next.delete("projectId");
        setSearchParams(next, { replace: true });
    };

    const finishConfig = async () => {
        if (finishing) return;
        const targetChannel = requestedChannelId ? userChannels.find(channel => channel.id === requestedChannelId) : undefined;
        const invalidChannel = customChannelsEnabled ? (targetChannel ? [targetChannel] : userChannels).find(channel => channelValidationError(channel)) : undefined;
        if (invalidChannel) {
            selectSection("channels");
            message.warning(`${invalidChannel.name || DEFAULT_NAMES.channel}：${channelValidationError(invalidChannel)}`);
            focusInvalidChannelField(invalidChannel);
            return;
        }
        if (!effectiveConfig.channels.some(isChannelReady)) {
            selectSection("channels");
            message.error(customChannelsEnabled ? (shouldPromptContinue ? "请先完成至少一个渠道的 Base URL、API Key 和模型配置" : "当前没有可用渠道，请先完成连接信息和模型配置") : "当前没有可用的系统模型，请联系管理员配置系统渠道");
            return;
        }
        setFinishing(true);
        try {
            await flushModelConfig();
            const saved = getModelConfigPersistenceState();
            if (saved.dirty || saved.status === "error") throw new Error(saved.error || "模型配置尚未保存，请重试");
            navigate(-1);
        } catch (error) {
            message.error(getErrorMessage(error, "保存失败，请重试"));
        } finally {
            setFinishing(false);
        }
    };

    const panes = [
        {
            key: "basic",
            label: "基础设置",
            icon: <SlidersHorizontal aria-hidden className="size-4" />,
            children: <div className="settings-pane">
                <div className="settings-card-stack">
                    <section className="settings-section settings-card" aria-label="默认模型配置">
                        <div className="settings-pane-header"><h2>默认模型</h2><SettingsSaveStatus state={autosave.states.models} onRetry={autosave.retry} />{!effectiveConfig.models.length ? <Button type="link" size="small" onClick={() => selectSection("channels")}>添加渠道</Button> : null}</div>
                        <ModelDefaultGrid config={effectiveConfig} onChange={(key, model) => {
                            if (config[key] !== model) autosave.change("models", "默认模型", () => updateConfig(key, model));
                        }} />
                    </section>
                    <AgentSettingsPane config={config} saveState={autosave.states.assistant} onRetry={autosave.retry} onChange={(key, value) => {
                        if (config[key] === value) return;
                        autosave.change("assistant", key === "agentThinkingLevel" ? "思考等级" : "Skill 加载策略", () => {
                            if (key === "agentThinkingLevel") updateConfig("agentThinkingLevel", value as typeof config.agentThinkingLevel);
                            else updateConfig("agentSkillLoading", value as typeof config.agentSkillLoading);
                        });
                    }} />
                    <CreationSettingsPane />
                </div>
            </div>,
        },
        {
            key: "channels",
            label: "模型配置",
            icon: <Settings2 aria-hidden className="size-4" />,
            children: <div className="settings-pane settings-models-pane">
                <div className="settings-card-stack">
                    <section className="settings-section settings-card settings-models-card" aria-label="模型渠道配置">
                        <ChannelSettingsPane requestedChannelId={requestedChannelId} onOpenModels={() => selectSettingsTab("basic")} />
                    </section>
                </div>
            </div>,
        },
        {
            key: "storage",
            label: "存储设置",
            icon: <HardDrive aria-hidden className="size-4" />,
            children: <div className="settings-pane">
                {nativeStorage ? <div className="storage-settings-sections">
                    <StorageSettingsPane />
                    <ReferenceStoragePane />
                </div> : <EmptyState icon={HardDrive} title="在桌面版中管理存储" description={`请打开 ${PRODUCT_NAME} 桌面版，管理本地目录和参考素材对象存储。`} />}
            </div>,
        },
        {
            key: "mcp",
            label: `${PRODUCT_NAME} MCP`,
            icon: <Plug aria-hidden className="size-4" />,
            children: <div className="settings-pane">
                <AgentClientsSettingsPane active={activeTab === "mcp"} />
            </div>,
        },
    ];

    return (
        <>
            <CollectionPage
                className="settings-page settings-hub app-workspace-page app-user-workspace"
                title="设置"
                actions={shouldPromptContinue ? <>
                    <Button disabled={finishing} icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)}>返回创作</Button>
                    <Button type="primary" loading={finishing} onClick={() => void finishConfig()}>保存并返回</Button>
                </> : undefined}
                toolbar={(
                    <FilterChips
                        mode="tabs"
                        label="设置分类"
                        value={activeTab}
                        options={panes.map((pane) => ({ value: pane.key as ConfigSectionKey, label: pane.label, icon: pane.icon }))}
                        onChange={(value) => selectSettingsTab(value)}
                    />
                )}
            >
                {panes.map((pane) => visitedSections.includes(pane.key as ConfigSectionKey) ? (
                    <div key={pane.key} role="tabpanel" aria-label={pane.label} className={pane.key === "channels" ? "settings-models-view" : undefined} hidden={pane.key !== activeTab}>{pane.children}</div>
                ) : null)}
            </CollectionPage>
            <DiagnosticsPanel
                open={requestedSection === "diagnostics" && searchParams.get("panel") !== "0"}
                onClose={() => selectSettingsTab("basic")}
                taskId={searchParams.get("taskId") || undefined}
                projectId={searchParams.get("projectId") || undefined}
            />
        </>
    );
}
