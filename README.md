<p align="center">
  <img src="assets/readme/vt-wordmark.svg" width="960" alt="Vetra">
</p>

<p align="center">
  <strong>本地优先的通用 AI 创作平台</strong><br>
  在对话中构思，在无限画布上连接文字、图片和视频，把作品保存在本机。
</p>

<p align="center">
  <a href="https://github.com/twj0415/vt-vetra/releases/latest"><strong>下载 Windows 版</strong></a> ·
  <a href="QUICKSTART.md">快速开始</a> ·
  <a href="docs/index.md">项目文档</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <strong>仅限个人自用，禁止商用</strong> · <a href="#使用许可">许可范围</a>
</p>

![《最后一单》的画布，左侧是剧本和分镜，中间是三张首帧，右侧是相连的视频节点](assets/readme/canvas.jpg)

<p align="center">
  《最后一单》分镜示例 · 已导入三张首帧，视频待生成 · <a href="assets/readme/canvas-prompt-panel.jpg">查看第二镜的提示词</a>
</p>

## 快速开始

在 Windows x64 上，新建画布、导入素材和保存作品都无需账号或 API Key。

1. **打开 Vetra**。运行安装程序，或完整解压便携版后打开 `Vetra.exe`。[下载与安装](QUICKSTART.md#首次打开)
2. **保存画布**。在「作品」中点击「开始创作」，拖入图片后按 `Ctrl+S`。点击顶栏的保存图标查看状态。
3. **生成图片**。配置好助手模型和图片模型后，在「创作 → 图片」输入提示词。[模型配置与首次生成](QUICKSTART.md#首次生成一张图片)

作品和素材默认保存在本机。调用外部模型时，供应商会收到请求中的提示词和参考素材，并按其规则计费。[数据位置与备份](QUICKSTART.md#数据位置与备份)

## 产品一览

| 主要功能 | 可以做什么 |
| --- | --- |
| **创作** | 在同一段对话中切换文本、图片和视频，附上参考素材，选择生成模型。 |
| **画布** | 用节点和连线组织素材，编辑提示词和参数，保存后从「作品」继续编辑。 |
| **助手** | 选中画布节点或附上素材，让助手结合上下文整理思路、修改提示词。 |
| **任务** | 跟踪生成进度，查看失败原因和请求日志。 |
| **资产** | 管理导入的素材和生成结果，将已入库的内容添加到画布。 |
| **扩展** | 创建或导入常用技能，通过模型渠道和协议插件接入不同供应商。 |

<p align="center">
  <a href="assets/readme/create.jpg"><img src="assets/readme/create.jpg" width="49%" alt="创作页的视频模式，输入框中有参考图和镜头提示词"></a>
  <a href="assets/readme/assets.jpg"><img src="assets/readme/assets.jpg" width="49%" alt="个人资产库中可复用的三张首帧"></a>
</p>

[完整功能清单](docs/content/docs/overview/features.mdx) · [模型配置](docs/content/docs/backend/desktop-account.mdx) · [插件系统](docs/content/docs/plugins/plugin-system.mdx)

## 从源码开发

Vetra 使用 Tauri 桌面壳、React 界面、Go 本地服务和 SQLite 工作区。准备好 Windows 开发工具链后，在仓库根目录打开 CMD，先检查环境，通过后再启动。

```cmd
.\desktop\start-dev.cmd -CheckOnly -Verbose
.\desktop\start-dev.cmd
```

[准备开发环境](QUICKSTART.md#本地开发) · [工具链与隔离工作区](docs/desktop-local-development.md) · [贡献指南](CONTRIBUTING.md) · [反馈问题](https://github.com/twj0415/vt-vetra/issues/new/choose) · [报告安全漏洞](SECURITY.md)

## 使用许可

**当前版本的 Vetra 自有内容仅限个人自用，禁止商用。** 你可以在自己的设备上运行、复制和修改。禁止转售、对外分发、提供托管服务，或用于企业业务和付费项目。[完整许可条款](LICENSE)

下载的发行版适用随包许可。此前已按 MIT 授权的内容（包括 `v0.1.0` 和 `v0.1.1` 中的相应代码）继续适用 MIT。上游代码、第三方组件和素材按各自的许可使用。[上游来源](NOTICE) · [第三方许可](THIRD_PARTY_NOTICES.md)
