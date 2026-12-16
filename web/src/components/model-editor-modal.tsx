import { Tabs } from "antd";
import { AppDialog } from "@/components/ui/product/app-modal";
import type { ReactNode } from "react";
import "./model-editor-modal.css";

export function ModelEditorModal({
    title,
    subtitle,
    open,
    onClose,
    footer,
    activeKey,
    onTabChange,
    items,
    busy = false,
    admin = false,
    children,
}: {
    title: string;
    subtitle?: string;
    open: boolean;
    onClose: () => void;
    footer: ReactNode;
    activeKey?: string;
    onTabChange?: (key: string) => void;
    items?: Array<{ key: string; label: string; children: ReactNode }>;
    busy?: boolean;
    admin?: boolean;
    children?: ReactNode | ((tabs: ReactNode) => ReactNode);
}) {
    const tabs = items?.length ? <Tabs activeKey={activeKey} onChange={onTabChange} animated={false} items={items.map((item) => ({ ...item, forceRender: true, children: <div className={`model-editor-panel${item.key === "protocol" ? " model-editor-protocol-panel" : ""}`}>{item.children}</div> }))} /> : null;
    const content = typeof children === "function" ? children(tabs) : children || tabs;

    return (
        <AppDialog
            open={open}
            size="wide"
            busy={busy}
            maskClosable={false}
            onClose={onClose}
            rootClassName={admin ? "admin-modal-root" : undefined}
            className={`model-editor-modal${activeKey === "protocol" ? " is-protocol-tab" : activeKey === "capabilities" ? " is-capability-tab" : ""}`}
            title={title}
            subtitle={subtitle}
            footer={footer}
        >
            {content}
        </AppDialog>
    );
}
