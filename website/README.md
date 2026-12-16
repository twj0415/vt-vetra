# Vetra 官网与交互演示

官网使用 React、TypeScript 和 Vite 构建。首页包含产品介绍和可展开的交互演示。顶栏提供演示、GitHub 和中转入口。

本版本的 Vetra 自有内容仅限个人自用，禁止商用。演示素材按各自许可使用。[项目首页](../README.md) · [项目许可](../LICENSE) · [素材说明](public/demo-assets/CREDITS.md)

## 运行

在 CMD 中从仓库根目录执行以下命令。

```cmd
cd web
bun install --frozen-lockfile
cd ../website
bun install --frozen-lockfile
bun run dev
```

启动后，在演示的「作品」中打开「麦田风景海报」，可以查看参考图、创作简报和海报文案节点。[本地首页](http://localhost:3100/) · [创作演示](http://localhost:3100/demo/)

在 `website/` 运行 `bun run build` 构建，运行 `bun run preview` 预览。开发和预览共用 3100 端口，不能同时启动。

## 目录

- `src/react-site.tsx`、`src/react-site.css`：创作预览展示页和展开演示。
- `src/demo/`：创作首页、作品列表、基础画布、示例数据与内存交互。
- `src/content/portfolio.json`：HTML 元信息。
- `public/`：当前官网使用的品牌资源。
- `dist/`：构建产物，含首页和 `demo/index.html`，不提交。

首页通过 iframe 打开 `/demo/`。两个 HTML 入口分别构建，演示页面拥有独立的样式和状态。

## 演示边界

默认进入创作首页，不选中会话、不预填聊天记录。支持输入、预设回复、新建对话、重命名、折叠菜单和复制回复。

点击侧栏“作品”进入项目列表，提供「未完成的想法」示例，支持搜索、打开项目以及新建空白画布。基础画布支持拖动节点、平移视口、滚轮及工具栏缩放、适合屏幕、网格吸附、编辑节点名称、修改文字、添加文字节点和返回作品列表。文字节点选中后有铅笔入口，也支持双击编辑。返回列表后重新打开项目，本次修改的文字、节点位置和视口继续保留。

演示数据只存在当前页面的内存里，刷新后重置；首页预览与展开窗口分别维护自己的实例。任务、资产、技能、导入、回收站、文件夹、设置、参考素材、模型选择和生成等未接入的操作保留外观。演示不调用业务 API、模型服务或桌面运行时，不读写本地产品工作区。

官网与产品共用工作区外壳、侧栏展示组件、标题栏、模式标签、输入面板结构、编辑区样式、欢迎轮播、输入提示、灵感作品工具栏与空态，以及产品 CSS；导航名称与图标来自 `web/src/constants/navigation.ts`，首页欢迎文案与输入提示来自 `web/src/constants/creative-copy.ts`。产品侧栏的查询和路由仍留在产品容器，演示只提供内存状态和静态模型选项。不导入真实业务页面、API 客户端、持久化状态或桌面运行时。Vite 构建边界只允许明确列出的展示模块。

作品列表共用 `CollectionPage`、`CollectionToolbar`、`CollectionGrid` 和 `LibraryCardShell`。画布共用 `InfiniteCanvasSurface`、`CanvasTopBarSurface`、`CanvasZoomControlsSurface`、`NodeExternalHeader` 和文字展示样式。产品容器负责注入真实主题和业务回调，官网容器负责注入示例数据与内存回调；共享组件改动会同时影响两边的展示和基础手势。项目业务状态、节点生成、连线、小地图、任务、撤销重做及持久化未接入本轮演示。

修改上述共用源码时，本地官网通过 Vite 热更新同步；已部署的静态站点需要重新构建并部署才会更新。产品新增业务功能不会自动接入演示，仍需明确配置交互边界。

## 官网维护者部署

将 `dist/` 整体部署到静态站点根目录，保留 `/demo/` 的目录入口。部署后不需要产品源码或后端。开发和构建依赖同仓 `web/src/` 中的共享展示源码。
