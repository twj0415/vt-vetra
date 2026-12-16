# UI 设计系统

本文件是 `web/` 界面层的唯一设计契约。`AGENTS.md` §6 引用的三层 token、浮层外壳和禁用项以这里为准。

## 1. Token 分层

`web/src/styles/globals.css` 里按三层组织，业务样式只能消费后两层：

| 层 | 前缀 / 位置 | 说明 |
| --- | --- | --- |
| Primitive | `:root` 与 `.dark` 顶部 | 原始数值：`--space-*`、`--fs-*`、`--r-*`、`--stroke-*`、`--motion-*`。不表达语义。 |
| Semantic | `--user-*`、`--workspace-*`、`--elevation-*` | 语义角色：`--user-surface`、`--user-ink`、`--user-ink-muted`、`--user-overlay-bg`、`--elevation-overlay`。 |
| Component | `--modal-*`、`--ant-*`、`--cn-spatial-*` | 单一组件族的收敛值，只在该组件内消费。 |

规则：

- 不写颜色、圆角、阴影、层级字面值；inline style 也写 `var(--token-name)`。
- 语义词优先：要“浮层面板底色”就用 `--modal-surface`，不要用 `--popover` 或 `--card` 碰巧同一色值。
- 同一语义只留一个来源。`--popover` 会被 `.app-product-*` 改写，因此**不能**作为跨路由的浮层底色；跨路由统一用 `--user-overlay-bg` 及其派生 `--modal-*`。

默认工作台参考 LibTV 的中性黑灰层次：背景、面板、输入区、浮层与文字保留原有中性色。导航、设置菜单和模式菜单的选中态采用灰底与高对比文字；Agent 输入焦点不添加彩色光圈，保持细灰边并保留可见的中性键盘焦点。`--user-accent-*` / `--user-focus-ring` 保持中性；`--user-action-*` 主操作复用 `--btn-solid-*` 的黑灰配色，默认、悬停、按下和前景色保持成对，不再单独使用亮蓝主题色。Checkbox/Radio、Switch、模式图标和禁用态保留独立角色，自定义皮肤仍由 `skinCSSVariables()` 映射。

Windows 桌面标题栏使用工作区主题。WebView 的窗口外观经 Tauri `set_workspace_theme` 命令同步。

### 画布编辑器的作用域

画布外观由 `use-canvas-theme-store.ts` 独立保存，基础颜色由 `canvas-theme.ts` 提供。布局与窗口组件 token 集中在 `pages/canvas/canvas-workbench.css` 的 `.canvas-workbench-theme`：`--canvas-chrome-*`、`--canvas-agent-*`、`--canvas-node-*` 等只在显式挂载的编辑器和 Agent 窗口内生效，不改写 `:root` 的工作台语义值。`globals.css` 中已有画布选择器通过带旧值 fallback 的变量消费新 token。

共享 Assistant composer 的 `--user-*` 适配仅在 `.canvas-workbench-theme .canvas-assistant-panel` 中建立，不能放到共享侧栏的全局规则。移动抽屉内容 wrapper 必须显式挂载同一作用域与 `data-canvas-theme`；body 里的普通 AntD 弹层继续使用既有全局主题提供器，不会自动继承局部变量。

独立偏好不等于没有全局联动：`useCanvasThemeScope()` 激活时，`AppProviders` 根据画布主题同步根 `.dark`、`colorScheme`、AntD 与原生窗口；离开画布后回到工作台主题。不要在节点或 Agent 组件内另行切换根主题，也不要把画布主题写入工作台主题 store。

## 2. 浮层（overlay）契约

浮层表面由 `--modal-*` 一族 token 提供，唯一实现在 `globals.css` 的 `.app-overlay` 块：

| Token | 亮色 | 暗色 | 用途 |
| --- | --- | --- | --- |
| `--modal-surface` | `#ffffff` | `#1f1f1f` | 面板底，等于 `--user-overlay-bg` |
| `--modal-surface-header` | 同 `--modal-surface` | 同 `--modal-surface` | 顶栏；靠 hairline 分隔，不再抬色 |
| `--modal-surface-footer` | `#f5f5f5` | `#272727` | 底栏，`--user-ink` 4% 混合，比面板抬一阶 |
| `--modal-surface-raised` | `#f2f2f2` | `#2b2b2b` | 面板内卡片、上传块（6% 混合） |
| `--modal-hairline` | `--user-ink` 12% | 同 | 顶/底分隔线；替代深色下几乎不可见的 `--border` |
| `--modal-scrim` | `rgb(0 0 0 / 0.5)` | 同 | 遮罩，由 `--modal-overlay-opacity` 控制 |
| `--modal-shadow` | `--elevation-overlay` | 同 | 投影。不要用 `--shadow-2xl`，它在暗色下是白色发光 |
| `--modal-radius` | `--r-lg` | 同 | 面板圆角 |
| `--modal-width-compact / standard / wide / full` | 480 / 640 / 920 / 1280 | 同 | 弹窗宽度档位 |
| `--modal-header-h / footer-h / body-pad` | 60px / 64px / `--space-5` | 同 | 三段高度与内距 |
| `--color-field`（Tailwind `bg-field`） | `#ffffff` | `#252525` | 输入类控件的字段底色，等于 `--user-input-bg`。antd `Input`/`Select` 与自研 RAC 控件共用。`bg-background` 用于页面壳（暗色 `#121212`） |

两侧必须同时成立：

1. Ant Design 侧：`web/src/lib/app-theme.ts` 的 `Modal` 组件 token 保留原有主题配置，标题区和底栏背景透明。原生确认框与 `modal.confirm` 沿用该外观，不套用内容弹窗皮肤。
2. CSS 侧：`.app-overlay` 补边框、`overflow: hidden`、投影与顶/底栏表面。它**只改颜色与溢出**，不改内距，避免影响依赖自带外壳的弹窗。

`colorBgMask` 同样指向 `--modal-scrim`，弹窗与抽屉共用一套遮罩黑度。

## 3. 弹窗组件

| 场景 | 组件 | 位置 |
| --- | --- | --- |
| 通用弹窗（含自带外壳、`flush`） | `AppModal` | `components/ui/product/app-modal/app-modal.tsx` |
| 需要统一顶栏/底栏的三段式弹窗 | `AppDialog` | `components/ui/product/app-modal/app-dialog.tsx` |
| 命令式确认（`modal.confirm` 的统一入口） | `appConfirm` | `components/ui/product/app-modal/app-confirm.ts` |
| 侧栏 | `AppDrawer` | `components/ui/product/app-drawer/app-drawer.tsx` |

`AppModal` 默认挂 `rootClassName="app-overlay"`（与调用方传入的类名合并），因此只要用 `AppModal`，面板色、hairline、投影就自动一致，业务弹窗不再自写 `background`。

`appConfirm(modal, options)` 包住 `App.useApp().modal.confirm`，默认居中，保留原有确认框外观和 Promise/关闭语义，不挂 `.app-overlay`。需要声明式状态管理的删除确认框直接使用 AntD `Modal`，同样不接入内容弹窗皮肤；内容弹窗继续使用 `AppModal` / `AppDialog`。

`AppDialog` 在其上提供结构壳，业务只写内容：

```tsx
<AppDialog
    open={open}
    size="standard"          // compact 480 | standard 640 | wide 920 | full 1280
    title="导入技能"
    subtitle="可选说明"
    extra={<Button>标题右侧操作</Button>}   // 关闭按钮之前
    busy={saving}            // 忙碌时禁用 Esc、遮罩与关闭按钮
    maskClosable={false}     // 缺省跟随 busy；需要"遮罩点了也不关"时显式传
    onClose={close}
    footer={<>
        <span className="app-dialog-footer-note">左侧说明</span>
        <Button onClick={close}>取消</Button>
        <Button type="primary" loading={saving} onClick={submit}>确定</Button>
    </>}
    className="xxx-modal"    // 语义类名；外壳面板样式不需要它
>
    {children}
</AppDialog>
```

三个逃生口，只在既有版式无法用档位表达时使用：

| 属性 | 用途 |
| --- | --- |
| `width` | 显式宽度（数字或 `"82vw"`）。技能库用 `1040`；模型服务使用 `standard`（640），模型配置使用 `wide`（920），基本信息中的协议列表与详情左右排列，仅列表滚动。 |
| `rootClassName` | 需要挂到浮层根节点（如 admin 的 `.admin-modal-root`）。 |
| `modalRender` | 保留既有入场动效（更新日志用）。 |
| `bodyClassName` | 内容要满幅时传 `"!p-0"` 压掉外壳内距，内部自补。 |

三段表面由 `--modal-header-h` / `--modal-surface-header` / `--modal-surface-footer` / `--modal-hairline` 决定；内容区是唯一滚动容器（`overscroll-behavior: contain`）。底栏左侧说明文字用 `.app-dialog-footer-note`，它负责把主操作推到右侧。

## 4. 禁用项

- 不新增全局 `.ant-modal-*`、`.dark .ant-switch-*`、`.ant-checkbox-*`、Segmented 状态补丁。
- 不写 `.ant-modal-content`：antd 6 起内容外壳是 `.ant-modal-container`，该选择器已失效（仓库历史规则已清理）。
- 不为单个弹窗覆盖 `background` / `border-radius` / `box-shadow`；确需偏离时改 `--modal-*` token 并在此登记。
- 不在业务弹窗里复制 `padding: 0` 的 `styles`，用 `AppModal flush`。
- 主操作、普通选中、Checkbox/Radio、Switch 是不同颜色角色；`type="primary"` 只表示当前主要命令，持久切换用 `aria-pressed`。
- 尊重 `prefers-reduced-motion`，键盘导航保留 `:focus-visible`。

## 5. 集合型页面骨架

作品、日志、资产、技能、插件这类"列表 + 浏览控件"的页面，统一用 `CollectionPage`，不再各自拼装页头与工具栏：

```tsx
<CollectionPage
    title="技能库"                                                        // 只有一级标题
    meta={<CollectionCount value={total} unit="个技能" />}
    actions={<><Button>导入</Button><Button type="primary">新建</Button></>}  // 与控件同一行，靠右
    toolbar={<CollectionToolbar active={filtersActive} onReset={resetFilters} label="技能筛选">
        <FilterChips label="分类" value={tag} options={options} onChange={setTag} />   // 类型筛选在最左
        <CollectionSearch value={search} onChange={setSearch} placeholder="搜索技能" /> // 搜索在筛选右侧
    </CollectionToolbar>}                                                 // 搜索与筛选，靠左
    footer={<PaginationBar … />}
>
    内容（卡片网格 / 表格 / 空态）
</CollectionPage>
```

组件在 `web/src/components/layout/collection-page.tsx`，几何在 `web/src/styles/collection-page.css`。

页面的纵向结构固定为四条：标题行、操作行固定不动；内容区占满剩余高度并自己滚动；有分页时分页贴底常驻。

### 5.1 分工

| 区域 | 只放什么 | 不放什么 |
| --- | --- | --- |
| 标题行 | 标题、计数 | 任何按钮和控件 |
| 操作行左侧 `toolbar` | 顺序固定：`FilterChips`（类型筛选在最左）→ `Select`（≤3 个）→ 搜索 → 图标按钮 → 重置 | 新建类主操作 |
| 操作行右侧 `actions` | 新建、导入、回收站、刷新（≤1 个 `primary`） | 搜索、筛选、排序 |
| 内容 `children` | 卡片网格、表格、空态、加载态 | 页头、宽度、内距、固定高度 |
| 分页 `footer` | `PaginationBar` | 其它按钮 |

### 5.2 尺寸

| 项 | 值 | token |
| --- | --- | --- |
| 标题行高 | 56px（标题单行） | — |
| 标题 | 20px / 600 / 行高 28 / `-0.01em` | `--fs-title` |
| 左基线 | 56px（右侧浮动“收起/展开”按钮让位，标题与内容同一条线） | — |
| 右侧内距 | 20px；≤720px 12px | `--space-5` / `--space-3` |
| 内容宽 | 跟随窗口，不再设 `max-width` 居中 | — |
| 操作行控件高 | 38px，唯一来源 `--user-control-height`（搜索、chips、图标按钮、按钮、下拉统一；antd `controlHeight` 36 在此被覆盖） | `--user-control-height` |
| 工具栏下边距 | 16px | `--space-4` |
| 内容滚动 | `flex:1` + `overflow-y:auto`，底部留 8px | — |
| 控件圆角 | 12px | `--user-radius-control` |

### 5.3 控件映射

| 场景 | 唯一实现 | 已废弃的写法 |
| --- | --- | --- |
| 分类 / 状态筛选（≤6 项、需要计数） | `FilterChips`（`aria-pressed`） | `assets-kind-tabs`、`vetra-skills-categories`、`TaskStatusFilterBar` |
| 多值筛选 | `Select`（≤3 个） | 原生 `<select>` |
| 搜索 | `CollectionSearch` | `app-list-search`、裸 `Input`、页头里的 `ExpandableSearch` |
| 图标按钮 | `CollectionIconButton`，提示用 `Tooltip` | 原生 `title`、`.assets-header-compact-button` |
| 空态 / 加载 / 错误 | `WorkspaceState` | 列表页里的 `EmptyState` |

### 5.4 禁止项

- 页面 CSS 不再声明内容 `width` / `padding` 或页头 `font-size`；这些只在 `collection-page.css` 里改一次。
- 标题行只保留一级标题，不加说明段落，也不放按钮。
- 图标按钮的文字提示用 `Tooltip`，不要用原生 `title` 属性。
- 集合页不再提供列表/网格双视图；媒体型页面固定网格。
- 不新增第二种工具栏形态（带底色的卡片、双行 chips、页头内搜索）。
- 不再往 `globals.css` 末尾追加"final lock"层；遗留层按页面逐个迁移后删除。


