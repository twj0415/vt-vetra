# Vetra 本地桌面版快速开始

简体中文 · [English](QUICKSTART.en.md) · [项目首页](README.md)

## 首次打开

桌面版需要 **Windows x64** 和 **Microsoft Edge WebView2 Runtime**。打开发布页，在 **Assets** 中选择一个文件。[下载 Windows 版](https://github.com/twj0415/vt-vetra/releases/latest)

- **安装版**（文件名以 `tauri-setup.exe` 结尾）支持应用内更新。运行安装程序后，从开始菜单打开 Vetra。
- **便携版**（文件名以 `portable.zip` 结尾）完整解压后即可运行根目录的 `Vetra.exe`。更新时下载新版压缩包。

同名的 `.sha256` 文件可用于核对下载内容。各发行版适用随包许可。本仓库当前版本的自有内容仅限个人自用，禁止商用。[项目许可](LICENSE) · [安装与升级](docs/desktop-install.md)

也可以从源码启动桌面版，或在官网演示中体验基础对话和画布操作。演示数据在刷新后重置。[本地开发](#本地开发) · [演示运行说明](website/README.md#运行)

## 保存第一张画布

以下操作无需账号或 API Key。

1. 在侧栏「作品」点击「开始创作」，打开新画布。
2. 从文件资源管理器将一张图片拖入画布。[示例参考图](website/public/demo-assets/wheat-field-with-cypresses.jpg)
3. 图片加载后按 `Ctrl+S`，点击顶部的保存状态图标，确认画布已保存在本地。若提示保存未完成，先按提示处理。
4. 退出并重开 Vetra，从「作品」打开刚才的画布，确认图片仍可查看。

## 首次生成一张图片

供应商会收到请求中的提示词和参考素材，提交前请确认价格和使用限制。

1. 在「设置 → 模型配置」添加渠道，填写 Base URL 和 API Key。添加文本模型和图片模型，选择供应商支持的协议，再点击「保存渠道」。例如，使用兼容接口时，可为文本模型选 `OpenAI Chat Completions`，为图片模型选 `OpenAI Images`。[模型配置说明](docs/content/docs/backend/desktop-account.mdx)
2. 在「设置 → 基础设置 → 默认模型」将可用的文本模型设为「助手模型」。未指定助手模型时，Vetra 使用「默认文本模型」准备生成请求。
3. 打开「创作 → 图片」，选择已配置的图片模型，输入「一张以深绿与麦黄色为主的风景海报」，将输出设为一张，点击「生成图片」。若助手询问细节，按提示补充后继续。
4. 从「任务」查看进度，在「创作」查看结果。生成失败时，从失败卡片的「查看详情」打开任务日志。出现「提交结果待确认」时，先核对原任务再重试。

## 数据位置与备份

在「设置 → 存储设置」查看工作区位置。保存并退出 Vetra 后，复制整个工作区。若需保留 WebView 草稿，同时备份 WebView 数据目录。[数据位置与备份说明](docs/desktop-install.md#数据保留)

## 本地开发

首次从源码启动需要 WebView2、Node.js 24、Bun、Go 1.25 或更新版、Rust MSVC 工具链、x64 MSVC 和 Windows SDK，以及兼容 UCRT 的 GCC 和 binutils。以下命令都在 CMD 中运行。[准备开发环境](docs/desktop-local-development.md#准备开发环境)

### 安装 Bun

如果还没安装 Bun，在普通 CMD 中运行以下命令。

```cmd
winget install --id Oven-sh.Bun --exact --source winget --scope user
```

没有 WinGet 时，按 Bun 官方说明安装。[Bun 官方安装说明](https://bun.com/docs/installation)

安装或更新工具后，关闭当前 CMD 窗口并重新打开。运行 `bun --version`，确认 Bun 已安装。

### 启动桌面开发版

在 CMD 中切换到项目根目录，运行以下命令。

```cmd
.\desktop\start-dev.cmd -CheckOnly -Verbose
.\desktop\start-dev.cmd
```

第一条命令检查开发工具。通过后运行第二条，脚本会生成官方协议插件并打开 Vetra。需要视频转码时，在第二条命令末尾加上 `-WithMedia`，准备 FFmpeg 和 FFprobe。[桌面开发说明](docs/desktop-local-development.md#启动桌面开发版)

[工具链与本地验证](docs/desktop-local-development.md) · [构建与发布](docs/desktop-release.md)
