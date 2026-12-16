import { useEffect, useRef, useState } from "react";
import { Button, Input, Pagination, Select, Spin, Tabs } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { getErrorMessage } from "@/lib/errors";
import { metasoStatuses, metasoTaskTypes, readMetasoAccount, type AccountView, type AccountPage, type MetasoTaskFilters } from "@/services/api/metaso";
import type { ModelChannel } from "@/stores/use-config-store";

export function MetasoAccount({ channel }: { channel: ModelChannel }) {
    const [view, setView] = useState<AccountView>();
    const [page, setPage] = useState(1);
    const [filters, setFilters] = useState<MetasoTaskFilters>({});
    const [taskId, setTaskId] = useState("");
    const [data, setData] = useState<AccountPage>();
    const [error, setError] = useState("");
    const pending = useRef<AbortController | null>(null);
    useEffect(() => () => pending.current?.abort(), [channel.id]);
    const models = channel.modelProfiles?.filter(profile => profile.protocol === "metaso-video").map(profile => profile.model) || [];
    const show = async (next: AccountView, index = 1, filter = filters, id = "") => {
        pending.current?.abort();
        const controller = new AbortController();
        pending.current = controller;
        setView(next);
        setPage(index);
        setFilters(filter);
        setTaskId(id);
        setData(undefined);
        setError("");
        if (next === "usage" && !id) return;
        try {
            const response = await readMetasoAccount(channel, next, index, filter, id, controller.signal);
            if (!controller.signal.aborted) setData(response);
        } catch (cause) {
            if (!controller.signal.aborted) setError(getErrorMessage(cause, "读取秘塔账户失败"));
        }
    };
    return <>
        <Button size="small" onClick={() => void show("balance")}>积分与任务</Button>
        <AppModal title={`${channel.name} · 积分与任务`} open={Boolean(view)} onCancel={() => { pending.current?.abort(); setView(undefined); }} footer={null} width={680}>
            <Tabs activeKey={view} onChange={key => void show(key as AccountView)} items={[
                { key: "balance", label: "余额" }, { key: "prices", label: "公开价格" }, { key: "transactions", label: "流水" }, { key: "tasks", label: "视频任务" }, { key: "usage", label: "用量明细" },
            ]} />
            {view === "tasks" && <div className="flex flex-wrap gap-2">
                <Select aria-label="任务状态" value={filters.status || ""} onChange={status => void show("tasks", 1, { ...filters, status })}
                    options={Object.entries({ "": "全部状态", ...metasoStatuses }).map(([value, label]) => ({ value, label }))} />
                <Select aria-label="任务类型" value={filters.taskType || ""} onChange={taskType => void show("tasks", 1, { ...filters, taskType })}
                    options={Object.entries({ "": "全部类型", ...metasoTaskTypes }).map(([value, label]) => ({ value, label }))} />
                <Select aria-label="任务模型" value={filters.model || ""} onChange={model => void show("tasks", 1, { ...filters, model })}
                    options={[{ value: "", label: "全部模型" }, ...models.map(value => ({ value, label: value }))]} />
                <Input.Search allowClear aria-label="按任务 ID 查询" defaultValue={filters.ids} placeholder="任务 ID，多个用逗号分隔" enterButton="查询" onSearch={ids => void show("tasks", 1, { ...filters, ids })} />
            </div>}
            {view === "usage" && <Input.Search key={taskId} aria-label="秘塔任务 ID" defaultValue={taskId} placeholder="输入秘塔视频任务 ID" enterButton="查询" onSearch={value => void show("usage", 1, filters, value.trim())} />}
            <div className="my-3 max-h-[50vh] overflow-auto text-sm" aria-live="polite">
                {error || (data ? data.rows.length ? data.rows.map((row, index) => <div key={index} className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/10 py-2">
                    {row.map((text, column) => column === 0 && text && (view === "tasks" || view === "transactions")
                        ? <Button key={column} size="small" type="link" onClick={() => void show("usage", 1, filters, text)}>{text}</Button>
                        : <span key={column}>{text}</span>)}
                </div>) : "暂无记录" : (view !== "usage" || taskId) && <Spin size="small" />)}
            </div>
            {view && (data?.total || 0) > 20 && <Pagination size="small" current={page} total={data?.total} pageSize={20} showSizeChanger={false} onChange={value => void show(view, value)} />}
        </AppModal>
    </>;
}
