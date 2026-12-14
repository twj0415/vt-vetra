import { Cascader, type CascaderProps } from "antd";
import { useMemo, useState, type ReactNode } from "react";
import type { ChannelModelOptionGroup } from "@/lib/model-picker-options";
import { ModelLogo } from "@/components/model-logo";
import { ModelHealthBadge, ModelRecentHealthTrack, useModelCallHealth } from "@/components/model-call-health";
import "./model-select.css";

type TreeOption = {
    value: string;
    label: ReactNode;
    displayTitle: string;
    searchLabel: string;
    model?: string;
    icon?: string;
    children?: TreeOption[];
};

type Props = Pick<CascaderProps<TreeOption>, "className" | "size" | "variant" | "disabled" | "placeholder" | "placement" | "onOpenChange"> & {
    "aria-label": string;
    "data-model-picker-id"?: string;
    groups: ChannelModelOptionGroup[];
    value?: string;
    popupClassName?: string;
    onChange: (value: string) => void;
};

export function ChannelModelSelect({ groups, value, onChange, popupClassName = "", onOpenChange, ...props }: Props) {
    const [open, setOpen] = useState(false);
    const health = useModelCallHealth(open);
    const options = useMemo<TreeOption[]>(() => groups.map(group => {
        const groupHealth = group.channelId ? health.forChannel(group.channelId) : undefined;
        return {
            value: group.key, displayTitle: group.label, searchLabel: group.label, icon: group.icon,
            label: <span className="channel-model-select-row">
                <span className="channel-model-select-logo"><ModelLogo icon={group.icon} size={11} /></span>
                <span className="channel-model-select-name">{group.label}</span>
                {health.loaded && group.channelId ? <ModelRecentHealthTrack health={groupHealth} /> : null}
            </span>,
            children: group.options.map(option => ({
                value: option.value, model: option.value, displayTitle: option.title, searchLabel: option.searchLabel, icon: option.icon,
                label: <span className="channel-model-select-row">
                    <span className="channel-model-select-logo"><ModelLogo icon={option.icon} size={11} /></span>
                    <span className="channel-model-select-name">{option.modelName}</span>
                    {health.loaded && option.channelId && option.upstreamModel ? <ModelHealthBadge health={health.forModel(option.channelId, option.upstreamModel)} /> : null}
                </span>,
            })),
        };
    }), [groups, health]);
    const selectedGroup = options.find(group => group.children?.some(option => option.model === value));
    const selectedLeaf = selectedGroup?.children?.find(option => option.model === value);
    const selectedGroupValue = selectedGroup?.value;
    const path = useMemo(() => selectedGroupValue ? [selectedGroupValue, value!] : [], [selectedGroupValue, value]);
    return <Cascader<TreeOption>
        {...props}
        multiple={false}
        value={path}
        options={options}
        allowClear={false}
        expandTrigger="click"
        classNames={{ popup: { root: `channel-model-select-popup ${popupClassName}` } }}
        popupRender={menus => menus}
        // 选中值的读屏区只朗读字符串；返回 JSX 时会改读内部路径键（含 __RC_CASCADER_SPLIT__ 和渠道前缀）。
        // 所以显示文字保持纯文本，Logo 放进 prefix。
        prefix={selectedLeaf ? <ModelLogo icon={selectedLeaf.icon} size={14} /> : undefined}
        displayRender={(_, selected) => selected?.at(-1)?.displayTitle ?? ""}
        showSearch={{
            matchInputWidth: false,
            filter: (query, path) => path.some(option => option.searchLabel.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
            render: (_, path) => path.at(-1)?.displayTitle,
        }}
        notFoundContent="没有匹配的渠道或模型"
        onOpenChange={next => {
            setOpen(next);
            onOpenChange?.(next);
        }}
        onChange={(_, selected) => {
            const leaf = selected.at(-1);
            if (leaf?.model !== undefined) onChange(leaf.model);
        }}
    />;
}
