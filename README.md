<p align="center"><img src="assets/readme/vt-wordmark.svg" width="640" alt="Vetra"></p>

<p align="center"><strong>本地优先的通用 AI 创作平台</strong></p>

<p align="center">
  <a href="QUICKSTART.md">快速开始</a> ·
  简体中文 · <a href="README.en.md">English</a>
</p>

用对话构思，用节点和连线组织素材与生成结果。新建画布、导入素材和保存作品无需账号或 API Key。

## 产品一览

### 统一创作

在「创作」中切换文本、图片和视频，选择模型和参考素材。已入库的生成结果可添加到画布。

![Vetra 创作页的视频模式，输入框里有《最后一单》的参考图和镜头提示词](assets/readme/create.jpg)

### 无限画布

用节点和连线组织文本、图片和视频。选中生成节点可编辑提示词和参数，保存后可从「作品」继续编辑。

![Vetra 画布中《最后一单》的剧本连到三镜分镜，每镜各有一张首帧和一个待生成的视频节点](assets/readme/canvas.jpg)

短剧示例《最后一单》把剧本拆为三个镜头，每镜将首帧连到视频节点。第二镜的提示词是「固定特写。浅色信封沿深蓝门缝缓慢滑出」。在节点面板中选择图生视频模型，再设置画幅和时长。[查看节点提示词面板](assets/readme/canvas-prompt-panel.jpg)

### 任务与资产

在「任务」跟踪进度并查看请求日志，在「资产」管理和复用导入或生成的素材。

![Vetra 个人资产库中的《最后一单》三张首帧](assets/readme/assets.jpg)

以上为 Windows 桌面端截图。三张 AI 首帧已导入工作区，视频节点待生成。

### 助手与扩展

给画布助手附加选中的节点或素材。在「技能」中创建或导入可复用的技能。通过模型渠道和协议插件接入供应商接口。[功能清单](docs/content/docs/overview/features.mdx)

## 快速开始

从源码启动 Vetra 后，在「作品」点击「开始创作」，拖入一张图片，按 `Ctrl+S`，确认顶部显示「已保存在本地」。[启动、保存与首次生成](QUICKSTART.md)

作品和素材默认保存在本机。外部模型供应商会收到本次请求的提示词和参考素材，费用以供应商规则为准。

## 从源码开发

Vetra 使用 Tauri 桌面壳、React 界面、Go 本地服务和 SQLite 工作区。

安装 Bun 和 Windows 开发工具链后，在 CMD 中从仓库根目录运行 `.\desktop\start-dev.cmd`。[本地开发快速开始](QUICKSTART.md#本地开发) · [工具链与隔离工作区](docs/desktop-local-development.md) · [文档索引](docs/index.md)

## 贡献与许可

欢迎报告问题和贡献代码。[Issue](https://github.com/twj0415/vt-vetra/issues/new/choose) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)

Vetra 自研代码和沿用的 MIT 代码可以使用、修改、分发和商用。复制这些代码的全部或实质性部分时，须随副本保留原版权声明和 MIT 许可文本。请保留完整的 `LICENSE`，其中包含 `Vetra contributors`、`basketikun` 和 `ddcat and Open AI Canvas contributors` 的版权声明。[MIT 许可证](LICENSE)

发布源码时，可以把 `LICENSE` 放在仓库或源码压缩包根目录。发布安装包或其他二进制时，可以把它放在随包提供的许可文件目录中。按 MIT 许可，在软件界面或官网上额外署名是自愿的。

完整再分发 Vetra 时，建议一并保留 `NOTICE` 和 `THIRD_PARTY_NOTICES.md`。随包分发的第三方组件和素材须遵循各自的许可，并保留其要求的声明。[上游来源（NOTICE）](NOTICE) · [第三方许可](THIRD_PARTY_NOTICES.md)
