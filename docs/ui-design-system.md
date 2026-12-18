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

### 默认工作台色板

创作、作品、任务、资产、技能、日志、设置和助手共用中性灰阶。下表记录默认主题，组件读取对应的语义变量。自定义皮肤通过 `skinCSSVariables()` 和 `getSkinAntOverrides()` 同步 CSS 与 Ant Design。

| 角色 | 浅色 | 深色 | 语义变量 |
| --- | --- | --- | --- |
| 页面 | `#f8f8fa` | `#121212` | `--user-page-bg` |
| 导航 | `#f1f1f3` | `#1a1a1a` | `--user-sidebar-bg`（经典皮肤） |
| 面板 | `#ffffff` | `#1a1a1a` | `--user-surface` |
| 输入框、常规浮层 | `#ffffff` | `#1f1f1f` | `--user-input-bg`、`--user-overlay-bg` |
| 风格中心 | `#ffffff` | `#161616` | `--user-dialog-bg` |
| 边线 | `rgb(25 25 30 / 10%)` | 白色 12% | `--user-border` |
| 正文、次要文字 | `#1d1d21`、`#5e5e67` | `#f7f7f7`、白色 60% | `--user-ink`、`--user-ink-muted` |
| 禁用文字 | `#909099` | 白色 30% | `--user-disabled-foreground` |
| 悬停、选中 | `#eaeaec`、`#e1e1e5` | `#2d2d2d`、`#343434` | `--user-surface-hover`、`--user-selected-bg` |
| 主操作底色、文字 | `#000000`、`#ffffff` | `#ffffff`、`#000000` | `--user-action-bg`、`--user-action-foreground` |

主操作的悬停、按下和前景色由 `--btn-solid-*` 成对提供。导航、设置菜单和筛选项用灰底表达选中。创作首页的互斥模式页签用反色突出当前输入类型。Checkbox/Radio、Switch、危险操作和任务状态各有独立语义。输入焦点保留细边线，键盘焦点用 `--user-focus-ring`。

标准 Ant Design 控件高 36px，紧凑筛选与搜索高 32px，导航项高 36px，小图标操作高 24px，分别读取 `--user-control-height`、`--user-control-height-sm`、`--user-control-height-xs`。默认图标 16px。输入与普通按钮圆角 10px，媒体 12px，卡片 16px。导航项为圆角 8px。Ant Design 的紧凑圆角为 8px。标准按钮与大型控件高 42px。尺寸由 `web/src/lib/app-theme.ts` 和 `web/src/lib/skin-themes.ts` 映射。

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
| `--color-field`（Tailwind `bg-field`） | `#ffffff` | `#1f1f1f` | 输入类控件的字段底色，等于 `--user-input-bg`。antd `Input`/`Select` 与自研 RAC 控件共用。`bg-background` 用于页面壳（暗色 `#121212`） |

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
| 操作行控件高 | 32px，搜索、筛选、工具按钮同高；Ant Design Select 按组件内置控件高度对齐 | `--user-control-height-sm` |
| 搜索框宽度 | 桌面默认 240px，窄屏占满可用宽度 | `--user-search-width` |
| 工具栏下边距 | 16px | `--space-4` |
| 内容滚动 | `flex:1` + `overflow-y:auto`，底部留 8px | — |
| 控件圆角 | 搜索和筛选 10px；图标按钮 8px | `--user-radius-control` / `--r-md` |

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

## 6. 页面和组件复用

画布节点生成或助手执行任务期间，仍可打开对应的模型列表并搜索。选择当前模型时直接收起列表，尝试切换时用轻提示说明何时可切换，并保留原模型和参数。其他空闲节点仍可独立选择模型。

创作页与画布共用视频模式选择器，常态底色、圆角、高度和展开态跟随相邻模型选择器。首尾帧和全能参考素材放在提示词上方。创作页的帧槽为 72px，画布为 54px。模型能力决定可选模式、尾帧和视频原声开关。

| 场景 | 共用实现与排版约定 |
| --- | --- |
| 创作与助手 | 复用对话消息区、输入、引用、模型选择与发送控件。创作页执行完成时在流程标题左侧显示大脑图标，本轮切换状态时保留用户的展开或收起选择。一组追问全部回答后默认折叠成摘要，展开可查看问题与回答。回看历史时保留阅读位置，输入区上方显示纯图标按钮。Agent 执行时显示跳动的三点，执行结束后显示向下箭头。点击可回到最新消息并继续跟随。启用减少动态效果时显示静态三点并直接定位。创作首页输入区最大宽度 880px，最小高度 152px，圆角 20px。标题 20px，模式栏高 38px。灵感作品使用紧凑筛选和媒体封面。助手侧栏按可用宽度收紧操作行。 |
| 画布助手执行过程 | 默认用一行显示状态和用时，点击展开计划步骤、公开进度、工具记录与改动摘要。详情用缩进和间距分组，随对话滚动。执行结束时自动收起，计划全部完成时显示勾号和步骤数。状态与步骤使用 12px 常规字，时间与工具记录使用 11px。正文使用 14px 字号、24px 行高，与过程区间隔 12px。 |
| 作品 | `WorkspaceEntryCard` 的封面与新建入口共用 16∶9 比例。标题、时间放在封面下方。鼠标悬停和键盘聚焦都能发现卡片操作。 |
| 资产 | 媒体预览占据卡片主体。标题与日期左对齐，铅笔可直接改名，详情侧栏使用 `AppDrawer`。 |
| 任务、日志 | 列表使用 `WorkspaceLoadingState` 的列表布局。任务行展示纯文本摘要，状态点与状态文字共用同一语义色。 |
| 技能 | 图标 36px，标题最多两行，说明最多三行且固定三行高度。网格按可用宽度调整列数。 |
| 设置 | 使用集合页的固定标题和分类栏，滚动限于内容区。表单行共用设置卡片的间距，说明与控件标签分别提供给读屏工具。 |

## 7. 画布与风格中心

- 远程排队任务使用「排队中」和已等待时长，有队列位置时显示前方任务数。执行后从首次观测到执行的时间计时。采样阶段显示步数与采样百分比，解码、合成和同步阶段只展示对应状态。画布任务面板优先显示执行中的任务，随后按队列位置列出等待项。
- 默认深色画布底色 `#1a1a1a`，网格 `#474747`，节点和工具面板 `#1f1f1f`，生成面板外框 `#232323`。生成面板圆角 24px，节点沿用各节点类型的既有尺寸与圆角。媒体按实际比例展示，空图片、视频和音频使用同一占位结构，按当前权限和节点能力展示上传、输入提示词等入口。
- 常规布局的「添加节点」位于左栏，复用 `CanvasCreateMenu`。「版本」下用分隔线隔开「快捷键」，点击或按 `?` 向右展开帮助，`Esc` 关闭。
- 左下角使用单条 38px 工具栏，鼠标操作下图标按钮为 28px，触屏下为 32px。默认依次为移动／抓手、查看全部节点、整理画布、缩放百分比、画布设置。放大和缩小收进百分比菜单。画布设置按外观、显示、操作分组，集中控制背景、节点连线、小地图和网格对齐。连线和网格对齐的说明放在设置项旁的问号图标上，支持悬停和键盘聚焦。节点标题提供铅笔入口，键盘焦点、连接点、拖动和缩放边界由画布组件维护。
- 「整理画布」按连线从左向右排布，连续生成的节点尽量水平居中对齐，多个分支根据可用画布的宽高比换行。整组移动时按成员对外连线确定组框位置。整理沿用当前视口，点击「查看全部节点」时才适配全图。
- 生成面板默认宽 668px，按左右可用空间收缩。使用 `CanvasNodePanelOverlay` 测量实际高度，优先放在节点下方，空间不足时尝试上方，再限制到可见区域。提示词、引用和参数在中间区域滚动，保留模型与提交操作。放大编辑默认 800×600px，可调整大小，受视口约束。
- 风格中心使用 `AppDialog` 和 `--user-dialog-bg`，局部 `--modal-radius` 为 `--r-4xl`（24px）。分类和搜索保留在顶部，预览网格独立滚动。选择封面或标题只更改暂选项，底部「应用到作品」提交，取消或关闭放弃暂选。作品关联状态决定入口和保存位置。

## 8. 界面验收

调整主题或共享控件时检查深浅主题、皮肤切换、桌面和窄屏下的焦点、禁用、空态、加载、长内容与滚动。画布额外检查低倍率、两侧面板、长提示词、菜单层级和风格中心取消与确认。浏览器夹具覆盖组件交互，桌面端窗口和实际生成流程按各自环境记录验证结果。


