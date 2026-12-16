import { Select } from "antd";
import { creativeCopy } from "@/constants/creative-copy";
import { skillLoadingOptions, thinkingLevelOptions } from "@/constants/assistant";
import type { AiConfig } from "@/stores/use-config-store";
import { SettingsHelp } from "./settings-help";
import { SettingsSaveStatus, type SettingsSaveState } from "./use-settings-autosave";

type AgentConfig = Pick<AiConfig, "agentThinkingLevel" | "agentSkillLoading">;

const ASSISTANT = creativeCopy.assistantName;

export function AgentSettingsPane({ config, onChange, saveState, onRetry }: {
    config: AgentConfig;
    onChange: <K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) => void;
    saveState?: SettingsSaveState;
    onRetry: () => void;
}) {
    return <section className="settings-section settings-card" aria-label={`${ASSISTANT}配置`}>
        <div className="settings-pane-header">
            <h2>{ASSISTANT}配置</h2>
            <div className="settings-header-actions"><SettingsSaveStatus state={saveState} onRetry={onRetry} /><SettingsHelp label={`${ASSISTANT}配置`}>{`修改后从下一轮生效，进行中的轮次和失败重试保留原配置。${ASSISTANT}模型仍在“默认模型”中设置。`}</SettingsHelp></div>
        </div>
        <div className="model-default-settings">
            <div className="model-default-setting-row">
                <div className="model-default-setting-label"><div>
                    <h3><span id="agent-thinking-label">思考等级</span><SettingsHelp label="思考等级">{`实际支持范围由${ASSISTANT}模型及其协议决定。`}</SettingsHelp></h3>
                </div></div>
                <div className="model-default-setting-control"><Select
                    className="w-full" aria-labelledby="agent-thinking-label"
                    value={config.agentThinkingLevel} onChange={(value) => onChange("agentThinkingLevel", value)}
                    options={thinkingLevelOptions}
                /></div>
            </div>
            <div className="model-default-setting-row">
                <div className="model-default-setting-label"><div>
                    <h3><span id="agent-skill-label">Skill 加载策略</span><SettingsHelp label="Skill 加载策略">自动时先判断是否需要技能，再匹配最少的相关技能；本轮选择优先。</SettingsHelp></h3>
                </div></div>
                <div className="model-default-setting-control"><Select
                    className="w-full" aria-labelledby="agent-skill-label"
                    value={config.agentSkillLoading} onChange={(value) => onChange("agentSkillLoading", value)}
                    options={skillLoadingOptions}
                /></div>
            </div>
        </div>
    </section>;
}
