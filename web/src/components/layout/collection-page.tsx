import { Button, Input, Popover, Tooltip } from "antd";
import { Search, SlidersHorizontal } from "lucide-react";
import { Children, cloneElement, isValidElement, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { CollectionResetButton, CollectionToolbar, type CollectionToolbarProps } from "./collection-toolbar";
import { PageHeader, WorkspacePage } from "./workspace-page";

/**
 * 集合型页面的唯一骨架：标题行 → 操作行（固定）→ 内容（滚动）→ 分页（固定）。
 *
 * 规则（与 docs/ui-design-system.md §5 对应）：
 * - 标题行只放标题和计数。
 * - 操作行放全部控件和动作：左边搜索/筛选，右边页面动作（新建、导入、回收站、刷新）。
 * - 页面不再自己写内容宽度、内距和页头字号。
 * - 有分页时中间内容滚动、分页贴底；没有分页时内容自己滚到底。
 * - 需要竖排筛选栏时，把 <CollectionAside> 作为直接子元素放进来；骨架把它摆在内容左边，两边各自滚动。
 * - toolbar 是 CollectionToolbar 时，它的 trailing（排序、分组）和“重置”挪到右侧动作区，排在页面动作前面；
 *   桌面上位置不变，窄屏时视图按钮和页面动作共用一行。
 */
export function CollectionPage({
    title,
    meta,
    actions,
    leading,
    toolbar,
    footer,
    children,
    className,
    grid = true,
}: {
    title: string;
    meta?: ReactNode;
    actions?: ReactNode;
    leading?: ReactNode;
    toolbar?: ReactNode;
    footer?: ReactNode;
    children: ReactNode;
    className?: string;
    grid?: boolean;
}) {
    const items = Children.toArray(children);
    const aside = items.find(isCollectionAside);
    const collectionToolbar = isCollectionToolbar(toolbar) ? toolbar : null;
    const reset = collectionToolbar?.props.active && collectionToolbar.props.onReset ? <CollectionResetButton onReset={collectionToolbar.props.onReset} /> : null;
    const trailing = collectionToolbar?.props.trailing;
    const hasViewActions = Boolean(reset || trailing);
    return (
        <WorkspacePage grid={grid} scroll={false} className={cn("app-collection-page", className)}>
            <div className="collection-page-header">
                <PageHeader title={title} meta={meta} leading={leading} />
            </div>
            <div className="collection-page-toolbar">
                {collectionToolbar ? cloneElement(collectionToolbar, { trailing: undefined, onReset: undefined }) : toolbar}
                {hasViewActions || actions ? (
                    <div className="collection-page-actions">
                        {hasViewActions ? <div className="collection-page-view-actions">{reset}{trailing}</div> : null}
                        {actions ? <div className="collection-page-primary-actions">{actions}</div> : null}
                    </div>
                ) : null}
            </div>
            {aside ? (
                <div className="collection-page-body has-aside">
                    <div className="collection-page-aside">{aside}</div>
                    <div className="collection-page-main">{items.filter((child) => child !== aside)}</div>
                </div>
            ) : (
                <div className="collection-page-body">{children}</div>
            )}
            {footer ? <div className="collection-page-footer">{footer}</div> : null}
        </WorkspacePage>
    );
}

// 用 Symbol.for 做插槽标记：热更新后函数引用会变，标记不会。
const COLLECTION_ASIDE_SLOT = Symbol.for("vetra.collection-page.aside");

/** 集合页左侧的竖排筛选栏，只能作为 CollectionPage 的直接子元素使用。 */
export function CollectionAside({ children }: { children: ReactNode }) {
    return <>{children}</>;
}
CollectionAside.slot = COLLECTION_ASIDE_SLOT;

function isCollectionAside(child: ReturnType<typeof Children.toArray>[number]) {
    return isValidElement(child) && (child.type as { slot?: symbol }).slot === COLLECTION_ASIDE_SLOT;
}

function isCollectionToolbar(node: ReactNode): node is ReactElement<CollectionToolbarProps> {
    return isValidElement(node) && (node.type as { slot?: symbol }).slot === CollectionToolbar.slot;
}

/** 页头里的计数徽标，例如“128 个技能”。 */
export function CollectionCount({ value, unit }: { value: number | string; unit: string }) {
    return <span className="collection-count">{value} {unit}</span>;
}

/** 工具栏内唯一的搜索控件。尺寸由骨架决定，调用方不要再用 className 改尺寸。 */
export function CollectionSearch({
    value,
    onChange,
    placeholder,
    label,
    readOnly = false,
}: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    label?: string;
    readOnly?: boolean;
}) {
    return (
        <Input
            allowClear={!readOnly}
            readOnly={readOnly}
            className="collection-search"
            prefix={<Search className="size-4" aria-hidden="true" />}
            value={value}
            placeholder={placeholder}
            aria-label={label ?? placeholder}
            onChange={(event) => onChange(event.target.value)}
        />
    );
}

export type FilterChipOption<T extends string> = { value: T; label: string; count?: number; icon?: ReactNode };

/**
 * 分类/状态筛选的唯一实现，替代 assets-kind-tabs、vetra-skills-categories 和原生 select。
 * mode="tabs" 时同一外观用作分区页签（role=tablist，左右方向键切换），设置页用它切换分区。
 */
export function FilterChips<T extends string>({
    value,
    options,
    onChange,
    label,
    className,
    mode = "filter",
}: {
    value: T;
    options: readonly FilterChipOption<T>[];
    onChange: (value: T) => void;
    label: string;
    className?: string;
    mode?: "filter" | "tabs";
}) {
    const tabs = mode === "tabs";
    const moveTab = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!options.length || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
        // 从当前有焦点的页签起算；焦点不在页签上时才从选中项起算。
        const focused = tabs.indexOf(event.target as HTMLElement);
        const current = focused >= 0 ? focused : Math.max(0, options.findIndex((option) => option.value === value));
        const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (current + (event.key === "ArrowLeft" ? -1 : 1) + options.length) % options.length;
        onChange(options[next].value);
        tabs[next]?.focus();
    };
    return (
        <div className={cn("collection-chips", className)} role={tabs ? "tablist" : "group"} aria-label={label} onKeyDown={tabs ? moveTab : undefined}>
            {options.map((option) => {
                const active = option.value === value;
                return (
                    <button
                        key={option.value}
                        type="button"
                        role={tabs ? "tab" : undefined}
                        aria-selected={tabs ? active : undefined}
                        aria-pressed={tabs ? undefined : active}
                        tabIndex={tabs && !active ? -1 : undefined}
                        className={active ? "is-active" : undefined}
                        onClick={() => onChange(option.value)}
                    >
                        {option.icon ? <span className="collection-chip-icon" aria-hidden="true">{option.icon}</span> : null}
                        <span>{option.label}</span>
                        {typeof option.count === "number" ? <span className="collection-chip-count">{option.count}</span> : null}
                    </button>
                );
            })}
        </div>
    );
}

/**
 * 图标按钮：文字提示统一走 Tooltip，不用原生 title。
 */
export function CollectionIconButton({
    icon,
    label,
    active = false,
    pressed,
    onClick,
}: {
    icon: ReactNode;
    label: string;
    active?: boolean;
    pressed?: boolean;
    onClick: () => void;
}) {
    return (
        <Tooltip title={label}>
            <button
                type="button"
                className={cn("collection-icon-button", active && "is-active")}
                aria-label={label}
                aria-pressed={pressed}
                onClick={onClick}
            >
                {icon}
            </button>
        </Tooltip>
    );
}

/**
 * 次要筛选的收纳按钮：操作行一行放不下的下拉筛选收进弹层，按钮上显示已生效的筛选数。
 * 弹层里用 CollectionFilterField 竖排“标签 + 控件”。
 */
export function CollectionFilterButton({ count = 0, onClear, label = "筛选", children }: { count?: number; onClear?: () => void; label?: string; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            trigger="click"
            placement="bottomLeft"
            arrow={false}
            open={open}
            onOpenChange={setOpen}
            classNames={{ root: "collection-filter-popover" }}
            content={(
                <div className="collection-filter-panel" role="group" aria-label={label}>
                    {children}
                    {count > 0 && onClear ? (
                        <div className="collection-filter-panel-footer">
                            <Button type="link" size="small" onClick={onClear}>清除这些筛选</Button>
                        </div>
                    ) : null}
                </div>
            )}
        >
            <Button className={cn("collection-filter-button", count > 0 && "is-active")} icon={<SlidersHorizontal className="size-4" aria-hidden="true" />} aria-expanded={open}>
                {label}
                {count > 0 ? <span className="collection-chip-count">{count}</span> : null}
            </Button>
        </Popover>
    );
}

/** 筛选弹层里的一项：上方标签，下方控件。 */
export function CollectionFilterField({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="collection-filter-field">
            <span className="collection-filter-field-label">{label}</span>
            {children}
        </div>
    );
}
