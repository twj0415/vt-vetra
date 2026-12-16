import { Alert, App, Button, Checkbox, Select, Tag, Tabs } from "antd";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";

import { CollectionCount, CollectionPage, CollectionSearch } from "@/components/layout/collection-page";
import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { PaginationBar, TableSurface } from "@/components/layout/workspace-page";
import { WorkspaceErrorState, WorkspaceLoadingState, WorkspaceState } from "@/components/layout/workspace-state";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { AppDialog } from "@/components/ui/product/app-modal";
import { deleteRequestLog, deleteRequestLogs, getRequestLog, listRequestLogs, type RequestLog } from "@/services/api/request-logs";
import { creativeCopy } from "@/constants/creative-copy";
import { getErrorMessage } from "@/lib/errors";
import { MEDIA_KIND_LABELS } from "@/constants/labels";

const statusLabel: Record<string, string> = { succeeded: "成功", failed: "失败", cancelled: "已中断", pending: "处理中", running: "处理中", unknown: "结果未知" };
const capabilityLabel: Record<string, string> = MEDIA_KIND_LABELS;
const originLabel: Record<string, string> = { canvas: "画布", creation: "创作", project: "作品", test: "测试" };
const sourceLabel: Record<string, string> = { "assistant-runtime": `${creativeCopy.assistantName}对话`, "backend-task": "生成任务" };
const statusColor: Record<string, string> = { succeeded: "success", failed: "error", running: "processing", pending: "processing", unknown: "warning", cancelled: "default" };

const capabilityOptions = [{ value: "", label: "全部类型" }, ...Object.entries(capabilityLabel).map(([value, label]) => ({ value, label }))];
const originOptions = [{ value: "", label: "全部来源" }, ...Object.entries(originLabel).map(([value, label]) => ({ value, label }))];

function endTimeLabel(item: RequestLog) {
    if (item.status === "running" || item.status === "pending") return "尚未结束";
    const start = Date.parse(item.startedAt || item.createdAt);
    return Number.isFinite(start) ? timeLabel(new Date(start + item.durationMs).toISOString()) : "时间未知";
}

function timeLabel(value?: string) {
    if (!value) return "时间未知";
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : "时间未知";
}

function durationLabel(value: number) {
    if (value < 1000) return `${Math.max(0, value)} 毫秒`;
    return `${(value / 1000).toFixed(1)} 秒`;
}

function Payload({ value, emptyText }: { value?: string; emptyText: string }) {
    return <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-active p-4 font-mono text-xs leading-5 text-foreground/80">{value?.trim() || emptyText}</pre>;
}

export default function LogsPage() {
    const { message } = App.useApp();
    const [items, setItems] = useState<RequestLog[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [search] = useSearchParams();
    const recordQuery = search.get("q") || "";
    const [keyword, setKeyword] = useState(recordQuery);
    const [debouncedKeyword, setDebouncedKeyword] = useState(recordQuery);
    useEffect(() => { setKeyword(recordQuery); setDebouncedKeyword(recordQuery); setPage(1); setSelectedIds([]); }, [recordQuery]);
    const [capability, setCapability] = useState("");
    const [origin, setOrigin] = useState("");
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [selectedId, setSelectedId] = useState("");
    const [detail, setDetail] = useState<RequestLog | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [detailError, setDetailError] = useState(false);
    const [detailRetry, setDetailRetry] = useState(0);
    const [deletingId, setDeletingId] = useState("");
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [pendingDeleteIds, setPendingDeleteIds] = useState<string[]>([]);
    const [reload, setReload] = useState(0);
    const requestSequence = useRef(0);
    const deletePending = useRef(false);
    const busy = loading || Boolean(deletingId) || keyword !== debouncedKeyword;

    const load = useCallback(async (signal?: AbortSignal) => {
        const sequence = ++requestSequence.current;
        setLoading(true);
        setLoadError(false);
        setSelectedIds([]);
        try {
            const result = await listRequestLogs(page, pageSize, debouncedKeyword.trim(), signal, { capability, origin });
            if (!signal?.aborted && sequence === requestSequence.current) {
                setItems(result.items);
                setTotal(result.total);
                const lastPage = Math.max(1, Math.ceil(result.total / pageSize));
                if (page > lastPage) setPage(lastPage);
            }
        } catch {
            if (!signal?.aborted && sequence === requestSequence.current) setLoadError(true);
        } finally {
            if (!signal?.aborted && sequence === requestSequence.current) setLoading(false);
        }
    }, [page, pageSize, debouncedKeyword, capability, origin]);

    useEffect(() => {
        if (keyword === debouncedKeyword) return;
        const timer = window.setTimeout(() => { setPage(1); setDebouncedKeyword(keyword); }, 250);
        return () => window.clearTimeout(timer);
    }, [keyword, debouncedKeyword]);

    useEffect(() => {
        const controller = new AbortController();
        void load(controller.signal);
        return () => controller.abort();
    }, [load, reload]);

    useEffect(() => {
        if (!selectedId) { setDetail(null); return; }
        const controller = new AbortController();
        setDetailLoading(true);
        setDetailError(false);
        void getRequestLog(selectedId, controller.signal)
            .then((value) => { if (!controller.signal.aborted) setDetail(value); })
            .catch(() => { if (!controller.signal.aborted) { setDetail(null); setDetailError(true); } })
            .finally(() => { if (!controller.signal.aborted) setDetailLoading(false); });
        return () => controller.abort();
    }, [detailRetry, selectedId]);

    const removeLogs = async (ids: string[]) => {
        if (deletePending.current || !ids.length) return;
        deletePending.current = true;
        setDeletingId(ids.length === 1 ? ids[0] : "batch");
        try {
            if (ids.length === 1) await deleteRequestLog(ids[0]);
            else await deleteRequestLogs(ids);
            requestSequence.current += 1;
            setItems((current) => current.filter((item) => !ids.includes(item.id)));
            setTotal((current) => Math.max(0, current - ids.length));
            setSelectedIds([]);
            if (ids.includes(selectedId)) setSelectedId("");
            setReload((value) => value + 1);
            void message.success({ key: "request-log-delete", content: `已删除 ${ids.length} 条请求日志` });
        } catch (error) {
            void message.error({ key: "request-log-delete", content: getErrorMessage(error, "删除请求日志失败，请重试。") });
        } finally {
            deletePending.current = false;
            setDeletingId("");
            setPendingDeleteIds([]);
        }
    };

    const activeFilters = Boolean(keyword || capability || origin);
    const resetFilters = () => { requestSequence.current += 1; setSelectedIds([]); setPage(1); setKeyword(""); setCapability(""); setOrigin(""); };

    return (
        <>
            <CollectionPage
                className="request-logs-page"
                title="模型请求日志"
                meta={<CollectionCount value={total} unit="条请求" />}
                actions={<Button icon={<RefreshCw className="size-4" />} loading={loading} disabled={Boolean(deletingId)} onClick={() => setReload((value) => value + 1)}>刷新</Button>}
                toolbar={(
                    <CollectionToolbar label="日志筛选" active={activeFilters} onReset={resetFilters}>
                        <Select aria-label="请求类型" className="w-32" value={capability} disabled={Boolean(deletingId)} options={capabilityOptions} onChange={(value) => { requestSequence.current += 1; setSelectedIds([]); setPage(1); setCapability(value); }} />
                        <Select aria-label="请求来源" className="w-32" value={origin} disabled={Boolean(deletingId)} options={originOptions} onChange={(value) => { requestSequence.current += 1; setSelectedIds([]); setPage(1); setOrigin(value); }} />
                        <CollectionSearch value={keyword} onChange={(value) => { setSelectedIds([]); setKeyword(value); }} placeholder="搜索编号、模型、接口或错误" />
                    </CollectionToolbar>
                )}
                footer={<div aria-busy={busy} inert={busy}><PaginationBar alwaysShow current={page} pageSize={pageSize} total={total} itemLabel="条" pageSizeOptions={[20, 50, 100]} onChange={(nextPage, nextPageSize) => { setSelectedIds([]); setPage(nextPageSize !== pageSize ? 1 : nextPage); setPageSize(nextPageSize); }} /></div>}
            >
                {selectedIds.length ? (
                    <div className="collection-selection-bar" role="group" aria-label="批量操作">
                        <span className="text-xs text-foreground/65" aria-live="polite">已选 {selectedIds.length} 条（本页）</span>
                        <Button danger size="small" disabled={busy} loading={deletingId === "batch"} onClick={() => setPendingDeleteIds([...selectedIds])}>批量删除</Button>
                        <Button type="text" size="small" disabled={busy} onClick={() => setSelectedIds([])}>取消选择</Button>
                    </div>
                ) : null}
                {loadError ? <WorkspaceErrorState title="请求日志加载失败" description="请检查连接后重试。" onRetry={() => void load()} /> : loading && !items.length ? <WorkspaceLoadingState layout="list" label="正在加载请求日志" /> : items.length ? (
                    <TableSurface className="mt-0">
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[850px] border-collapse text-left text-xs">
                                <thead className="bg-surface-active text-foreground/55"><tr><th scope="col" className="w-10 px-4 py-3"><Checkbox aria-label="全选本页" checked={items.length > 0 && selectedIds.length === items.length} indeterminate={selectedIds.length > 0 && selectedIds.length < items.length} disabled={busy} onChange={(event) => setSelectedIds(event.target.checked ? items.map((item) => item.id) : [])} /></th>{["类型", "模型", "来源", "接口", "HTTP 状态", "结果", "开始时间", "耗时", "操作"].map((label) => <th key={label} scope="col" className="whitespace-nowrap px-4 py-3 font-medium">{label}</th>)}</tr></thead>
                                <tbody className="divide-y divide-border/50">
                                    {items.map((item) => <tr key={item.id} className="cursor-pointer transition-colors hover:bg-surface-active/70" onClick={() => setSelectedId(item.id)}>
                                        <td className="px-4 py-3" onClick={(event) => event.stopPropagation()}><Checkbox aria-label={`选择请求 ${item.id}`} checked={selectedIds.includes(item.id)} disabled={busy} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /></td>
                                        <td className="whitespace-nowrap px-4 py-3 text-foreground/80">{capabilityLabel[item.capability] || "模型"}</td>
                                        <td className="px-4 py-3"><button type="button" className="text-left font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" onClick={() => setSelectedId(item.id)}>{item.model || "未知模型"}</button></td>
                                        <td className="whitespace-nowrap px-4 py-3"><div className="text-foreground/80">{originLabel[item.origin || ""] || "未记录"}</div><div className="mt-1 text-foreground/50">{sourceLabel[item.source || ""] || "—"}</div></td>
                                        <td className="max-w-[250px] truncate px-4 py-3 font-mono text-foreground/60">{item.method || "请求"} {item.path || ""}</td>
                                        <td className="px-4 py-3 text-foreground/70">{item.statusCode ? `HTTP ${item.statusCode}` : "—"}</td>
                                        <td className="px-4 py-3"><Tag color={statusColor[item.status] || "default"} className="m-0">{statusLabel[item.status] || item.status}</Tag></td>
                                        <td className="whitespace-nowrap px-4 py-3 text-foreground/55">{timeLabel(item.createdAt)}</td>
                                        <td className="whitespace-nowrap px-4 py-3 text-foreground/55">{durationLabel(item.durationMs)}</td>
                                        <td className="whitespace-nowrap px-4 py-3" onClick={(event) => event.stopPropagation()}>
                                            <div className="flex items-center gap-2">
                                                <Button type="link" size="small" className="h-auto p-0" onClick={() => setSelectedId(item.id)}>查看详情</Button>
                                                <Button type="link" danger size="small" disabled={busy} loading={deletingId === item.id} className="h-auto p-0" onClick={() => setPendingDeleteIds([item.id])}>删除</Button>
                                            </div>
                                        </td>
                                    </tr>)}
                                </tbody>
                            </table>
                        </div>
                    </TableSurface>
                ) : <WorkspaceState compact title={debouncedKeyword || capability || origin ? "没有匹配的请求" : "暂无模型请求记录"} description={debouncedKeyword || capability || origin ? "调整关键词、类型或来源后重试。" : "文本对话、图片、视频或音频的模型请求会显示在这里。"} />}
            </CollectionPage>

            <AppDialog title={pendingDeleteIds.length === 1 ? "删除这条请求日志？" : `删除选中的 ${pendingDeleteIds.length} 条请求日志？`} open={pendingDeleteIds.length > 0} size="compact" busy={Boolean(deletingId)} maskClosable={false} onClose={() => { if (!deletePending.current) setPendingDeleteIds([]); }} footer={<>
                <Button disabled={Boolean(deletingId)} onClick={() => { if (!deletePending.current) setPendingDeleteIds([]); }}>取消</Button>
                <Button type="primary" danger loading={Boolean(deletingId)} onClick={() => void removeLogs(pendingDeleteIds)}>删除</Button>
            </>}>
                <p>删除后无法恢复，生成任务和作品不受影响。</p>
            </AppDialog>
            <AppDrawer title="请求日志详情" placement="right" size={720} open={Boolean(selectedId)} onClose={() => setSelectedId("")}>
                {detailLoading ? <WorkspaceLoadingState rows={2} label="正在读取请求详情" /> : detailError ? <WorkspaceErrorState compact title="请求详情读取失败" description="记录暂时无法读取，请关闭后重试。" onRetry={() => setDetailRetry((value) => value + 1)} /> : detail ? <div className="space-y-4">
                    <section className="rounded-lg border border-border/60 bg-surface-active p-4">
                        <div className="mb-3 flex items-center justify-between gap-3"><div><p className="text-[10px] font-semibold uppercase tracking-wider text-foreground/45">REQUEST OVERVIEW</p><h2 className="mt-1 text-sm font-semibold">请求概览</h2></div><Tag color={statusColor[detail.status] || "default"}>{statusLabel[detail.status] || detail.status}</Tag></div>
                        <dl className="grid grid-cols-1 gap-x-5 gap-y-3 border-t border-border/50 pt-3 sm:grid-cols-2">
                            <Info label="请求类型" value={capabilityLabel[detail.capability] || detail.capability} />
                            <Info label="来源" value={originLabel[detail.origin || ""] || "未记录"} />
                            <Info label="调用方式" value={sourceLabel[detail.source || ""] || detail.source || "未记录"} />
                            <Info label="请求阶段" value={detail.requestKind || detail.operation || "模型请求"} />
                            <Info label="模型 / 协议" value={`${detail.model || "未知模型"} · ${detail.apiFormat || "未知协议"}`} />
                            <Info label="模型渠道" value={detail.channelId || "未记录"} mono />
                            <Info label="HTTP 状态" value={detail.statusCode ? String(detail.statusCode) : "无响应"} />
                            <Info label="耗时" value={durationLabel(detail.durationMs)} />
                            <Info label="开始时间" value={timeLabel(detail.startedAt || detail.createdAt)} />
                            <Info label="结束时间" value={endTimeLabel(detail)} />
                            <Info label="请求 ID" value={detail.requestId || "未记录"} mono />
                            <Info label="对话回合 ID" value={detail.turnId || "未关联"} mono />
                            <Info label="会话 ID" value={detail.sessionId || "未关联"} mono />
                            <Info label="供应商任务 ID" value={detail.providerRequestId || "未记录"} mono />
                            <Info label="生成任务 ID" value={detail.taskId || "未关联"} mono />
                            <Info label="请求地址" value={`${detail.method || ""} ${detail.path || ""}`} mono />
                            <Info label="上游地址" value={detail.upstreamUrl || "未记录"} mono />
                        </dl>
                        {detail.error || detail.errorCode || detail.status === "failed" || detail.status === "unknown" || detail.status === "cancelled" ? <Alert className="mt-4" type={detail.status === "unknown" || detail.status === "cancelled" ? "warning" : "error"} showIcon
                            message={`${detail.errorReason || detail.error || "模型请求失败"}${detail.statusCode ? `（HTTP ${detail.statusCode}）` : ""}`}
                            description={<div className="space-y-2 break-words">
                                <p>上游：{detail.providerErrorMessage || (detail.statusCode ? "未记录可展示的上游错误详情" : "未收到上游错误响应")}</p>
                                {detail.errorAction ? <p>建议：{detail.errorAction}</p> : null}
                                {detail.providerErrorCode ? <p className="text-xs">上游错误码：<code>{detail.providerErrorCode}</code></p> : null}
                            </div>} /> : null}
                    </section>
                    <section className="rounded-lg border border-border/60 bg-surface p-4">
                        <div className="mb-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-foreground/45">SANITIZED PAYLOAD</p><h2 className="mt-1 text-sm font-semibold">请求与响应报文</h2></div>
                        <Tabs size="small" items={[
                            { key: "request", label: "请求", children: <Payload value={detail.requestBody} emptyText="没有保存请求报文。" /> },
                            { key: "response", label: "响应", children: <Payload value={detail.responseBody} emptyText="没有保存响应报文。" /> },
                        ]} />
                        <p className="mt-2 text-[11px] leading-5 text-foreground/45">密钥和内嵌图片、视频等媒体内容已隐藏；此处用于排查参数与错误信息。</p>
                    </section>
                </div> : null}
            </AppDrawer>
        </>
    );
}

function Info({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
    return <div className="min-w-0"><dt className="text-[11px] text-foreground/50">{label}</dt><dd className={`mt-0.5 break-all text-xs text-foreground/85 ${mono ? "font-mono" : ""}`}>{value}</dd></div>;
}
