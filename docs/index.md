# vetra 文档

Vetra 是一个本地优先的通用 AI 创作平台。本页提供使用、开发和维护入口。历史方案与验收见[归档索引](archive/index.md)。

## 先分清这些文档

文档多，不等于待办多。这里同时保存使用说明、技术约定、未来方案、实施记录和验收证据，不能把所有文件都当成未完成任务。

| 类别 | 在哪里 | 用来做什么 | 怎么看完成状态 |
| --- | --- | --- | --- |
| 使用说明 | 本页“开始使用”、创作流程、安装与设置 | 说明当前产品怎么使用 | 是长期维护资料，不按“做完后删除”处理 |
| 技术约定 | 架构、API、数据库、UI、插件文档 | 开发时必须遵守的接口和边界 | 内容描述不等于全部运行验收通过 |
| 方案与后续工作 | 短剧 Agent 方案、交互分批计划、LibTV 本地改造计划 | 决定准备做什么、分几批做 | 看明确的当前状态，不按文件名判断 |
| 实施记录 | refactor 各领域切片、LibTV 的 implementation 文件 | 记录实际改动及其依据 | 已有实现不代表完整产品或真实模型验收完成 |
| 验收与评审证据 | `refactor/` 中的专项验证文件 | 证明某个版本、场景或专项检查的结果 | 只对记录的版本和范围有效 |
| 参考与历史 | [归档索引](archive/index.md) | 查询仍被现行技术文档引用的设计与证据 | 历史安排不自动成为当前需求 |

只想知道项目在做什么，优先读以下三个入口：

1. [功能概览](content/docs/overview/features.mdx)：当前产品有哪些能力。
2. [Agent 架构简版](refactor/agent-foundation-overview.md)：当前底座如何组织。
3. [短剧 Agent 首期方案](refactor/agent-work-modes-plan.md)：短剧框架准备怎么做，哪些尚未实施。

## 已做与未完成

以下按现有文档记录梳理，本次只核对资料，没有重新运行产品测试、浏览器联调或真实模型验收。不同项目各自的 P0/P1/P2 不是同一套编号。

| 事项 | 已有记录支持的状态 | 仍缺什么 / 去哪里看 |
| --- | --- | --- |
| Agent 通用底座 | 统一工作区和专业插件/技能已有接入记录 | 完整应用交互、恢复矩阵与真实模型验收未完整完成，见[落地与验收](refactor/agent-foundation-rollout.md) |
| 短剧 Agent 首期 | 方案已写；该方案的首期业务代码尚未实施 | 把“读取材料、写/改单集、确认保存、重读续做”接入现有底座，见[首期方案](refactor/agent-work-modes-plan.md)；不代表仓库没有既有助手能力 |
| 创作 Agent 交互优化 | 第一批代码及本批定向验收有完成记录 | 第二批连续协作、第三批效率体验未启动；历史全局类型检查阻塞不在本次复判，见[分批表](refactor/creation-agent-interaction-plan.md#批次总览) |
| 分层 PSD | 当前 302.AI 协议、本地图层整理及导出已有接入说明 | Base64 真实上游联调、上游质量、Photoshop 兼容与低配设备验收未完成，见[当前接入](refactor/qwen-image-layered-psd-plan.md) |
| Windows 安装与升级 | 有 Tauri 安装器测试和更新验签工具 | 正式验收使用同一签名候选，覆盖真实历史安装包和已有工作区，见[构建与安装验收](desktop-release.md#构建与安装验收) |

本表是导航，不另建一套任务清单。具体批次仍在对应方案中维护；历史测试数量、版本回执和旧待办保留原记录，不相互覆盖。

## 开始使用

- [项目首页](../README.md) · [快速开始](../QUICKSTART.md) · [Quick start](../QUICKSTART.en.md)
- [桌面安装](desktop-install.md)
- [功能概览](content/docs/overview/features.mdx)
- [创作流程与文档入口](creation-workflow.md)
- [模型服务配置](content/docs/backend/desktop-account.mdx)
- [存储设置与目录迁移](storage-settings.md)

## 架构与数据

- [本地优先架构](local-first-architecture.md)
- [本地工作区数据源](local-workspace-data-sources.md)
- [模型配置持久化](local-model-config-persistence.md)
- [后端数据库](content/docs/backend/backend-database.mdx)
- [代码地图](content/docs/backend/code-map.mdx)
- [UI 设计系统](ui-design-system.md)涵盖全站配色、控件尺寸、页面复用、画布与风格中心的交互规范。

## 开发与接口

- [项目待办](todo.md)：集中收集后续事项，按编号逐项实施与验收。
- [桌面端本地开发](desktop-local-development.md)
- [后端本地开发](content/docs/backend/local-development.mdx)
- [HTTP API](content/docs/backend/http-api.mdx)
- [视频提示词长度](content/docs/backend/video-prompt-limits.mdx)
- [视频模型与参考素材合同](content/docs/backend/video-model-contracts.mdx)
- [Seedance 任务约束](content/docs/backend/seedance-task-constraints.mdx)
- [任务运行时稳定性](content/docs/backend/task-runtime-stability.mdx)
- [生成失败归类](content/docs/backend/generation-errors.mdx)
- [环境检查](content/docs/backend/environment-check.mdx)
- [分层 PSD 接入](refactor/qwen-image-layered-psd-plan.md)
- [分镜业务操作](content/docs/backend/storyboard-operations.mdx)：分镜数据与可调用操作的合同。

## 助手与插件

- [官方 Pi SDK 复用矩阵](refactor/pi-official-reuse.md)
- [画布连续写入与长流程恢复方案](refactor/canvas-write-continuity-plan.md)：版本冲突、事务自锁、逐步执行和中断恢复的统一修复路线；方案待实施。
- [创作与画布连续上下文方案](refactor/conversation-context-plan.md)：故障依据、统一合同和验收场景；已部分接入，完整路线与验收尚未完成。
- [助手规则与上下文底座设计](refactor/context-policy-foundation-design.md)：规则台账、统一编译、压缩边界、发送门禁和分批验收；设计建议，尚未实施。
- [通用上下文底座落地规格](refactor/context-foundation-implementation-spec.md)：细化工作状态、约束来源、执行快照、恢复、出站证据及开发验收合同；待实施。
- [创作与画布 Agent 架构：快速看懂](refactor/agent-foundation-overview.md)
- [统一工作区、专业插件与 Agent 底座设计](refactor/agent-foundation-design.md)
- [Agent 底座分阶段落地与验收](refactor/agent-foundation-rollout.md)
- [专业能力与现有功能拆分清单](refactor/agent-capability-decomposition.md)
- [插件系统](content/docs/plugins/plugin-system.mdx)
- [插件开发指南](../web/src/pages/plugins/plugin-development-guide.md)
- [插件界面扩展](content/docs/plugins/plugin-surfaces.mdx)
- [AI 审美批改插件](content/docs/plugins/ai-art-critique.mdx)

## 发布与维护

- [桌面端发布](desktop-release.md)
- [桌面自动更新](content/docs/backend/desktop-updater.mdx)
- [剪辑导出语义计划](refactor/editing.md)
- [生成结果第一段入库](refactor/media-ingest.md)
- [历史方案、审查与设计资料](archive/index.md)

## 项目治理

- [贡献指南](../CONTRIBUTING.md)
- [安全策略](../SECURITY.md)
- [项目许可](../LICENSE)
- [第三方声明](../THIRD_PARTY_NOTICES.md)

## 重构目录：逐份查用途

`refactor/` 中的 Markdown 不等于同等数量的待办。下表只解释各文件职责；完成程度以本页状态摘要和原文件的明确记录为准。无需从头全部阅读。

### 当前架构与方案

| 文件 | 干什么用 | 阅读定位 |
| --- | --- | --- |
| [agent-foundation-overview.md](refactor/agent-foundation-overview.md) | 用简版解释 Agent、工作区、技能和画布的关系 | 快速了解现状 |
| [pi-official-reuse.md](refactor/pi-official-reuse.md) | 对照官方 Pi SDK、版本和实际接入，防止另建执行循环 | 开发依据 |
| [agent-foundation-design.md](refactor/agent-foundation-design.md) | 展开底座的上下文、能力、成果、恢复和迁移设计 | 详细设计，不是全部完成证明 |
| [agent-foundation-rollout.md](refactor/agent-foundation-rollout.md) | 记录底座分阶段落地、已有验证和剩余验收 | 判断底座进度 |
| [agent-capability-decomposition.md](refactor/agent-capability-decomposition.md) | 划分插件、Skill、节点、工具和业务操作各自负责什么 | 能力边界 |
| [agent-work-modes-plan.md](refactor/agent-work-modes-plan.md) | 先接短剧框架和单集写作，再决定后续制作能力 | 尚未实施的首期方案 |
| [conversation-context-plan.md](refactor/conversation-context-plan.md) | 统一聊天、媒体和画布的对象、约束、快照与恢复 | 部分接入，完整路线与验收尚未完成 |
| [context-policy-foundation-design.md](refactor/context-policy-foundation-design.md) | 保留整套产品规则，统一装配、预算、发送门禁和证据 | 设计建议，尚未实施 |
| [context-foundation-implementation-spec.md](refactor/context-foundation-implementation-spec.md) | 细化通用上下文的字段归属、执行快照、状态恢复和分层验收 | 待实施的落地规格 |
| [creation-agent-interaction-plan.md](refactor/creation-agent-interaction-plan.md) | 分批改进发送、等待、确认、作品展示和继续创作 | 第一批有记录，第二、三批未启动 |
| [qwen-image-layered-psd-plan.md](refactor/qwen-image-layered-psd-plan.md) | 说明当前 302.AI 分层图片协议、本地图层整理和 PSD 导出 | 有接入，真实上游与兼容性待验 |

### 领域实现与专题记录

这些文件用于定位某个模块的改动与合同，不另作一套待办。查具体功能时再读对应行。

| 文件 | 干什么用 |
| --- | --- |
| [asset-ui-writes.md](refactor/asset-ui-writes.md) | 素材界面写操作的分层与数据边界 |
| [assistant-host-lifecycle.md](refactor/assistant-host-lifecycle.md) | 助手宿主启动、运行和退出的生命周期拆分 |
| [assistant-turns.md](refactor/assistant-turns.md) | 助手业务轮次、状态和持久化拆分 |
| [canvas-ui.md](refactor/canvas-ui.md) | 画布页面、组件和交互职责拆分 |
| [conversations.md](refactor/conversations.md) | 创作对话提交、接纳与恢复的事实来源 |
| [creation.md](refactor/creation.md) | 创作执行领域的合同与实现拆分 |
| [creation-modes-implementation.md](refactor/creation-modes-implementation.md) | 文本、图片、视频输入方式的改造记录；不是短剧、设计工作模式 |
| [database.md](refactor/database.md) | 本地数据库及迁移职责拆分 |
| [editing.md](refactor/editing.md) | 剪辑语义计划、执行器和导出的约定 |
| [media-ingest.md](refactor/media-ingest.md) | 生成结果如何进入本地素材库 |
| [model-catalog-domain.md](refactor/model-catalog-domain.md) | 模型目录、能力与渠道配置的领域边界 |
| [operations.md](refactor/operations.md) | 产品业务操作的统一入口与分层 |
| [performance.md](refactor/performance.md) | CPU 与数据性能基线；不能代替大图页面性能验收 |
| [plugins.md](refactor/plugins.md) | 协议插件领域的拆分与合同 |
| [projects.md](refactor/projects.md) | 项目领域、数据和服务职责拆分 |
| [transcription.md](refactor/transcription.md) | 时间线字幕转写的合同与流程 |
| [workspace.md](refactor/workspace.md) | 本地工作区配置和身份职责拆分 |
| [external-video-protocols.md](refactor/external-video-protocols.md) | 外部视频接口格式及插件选择研究 |
| [local-media-protocol-audit.md](refactor/local-media-protocol-audit.md) | 审查本地媒体传输、HTTPS 和 Base64 等协议约束 |

### 专项证据与旧批次

保留用于追溯，不因为文件还在就把对应工作重新列为未完成。涉及当前版本时，需要另外确认适用性。

| 文件 | 干什么用 |
| --- | --- |
| [agent-access-20261008.md](refactor/agent-access-20261008.md) | Agent 权限和业务工具访问边界的专题记录 |
| [agent-local-render-verification-20261008.md](refactor/agent-local-render-verification-20261008.md) | Agent 本地剪辑预览的专项验收 |
| [agent-media-harness-integration.md](refactor/agent-media-harness-integration.md) | 媒体与剪辑接入测试夹具的验证范围 |
| [canvas-metadata-review-verification.md](refactor/canvas-metadata-review-verification.md) | 画布参考素材元数据的复核记录 |
| [canvas-submission-customer-scenarios.md](refactor/canvas-submission-customer-scenarios.md) | 画布提交和恢复需要覆盖的用户场景 |
| [canvas-submission-review-verification.md](refactor/canvas-submission-review-verification.md) | 画布提交链和恢复行为的评审验证 |
| [durable-host-verification-20261008.md](refactor/durable-host-verification-20261008.md) | Durable 正式宿主的专项验收 |
| [native-part-store-verification-20261008.md](refactor/native-part-store-verification-20261008.md) | 原生音视频引用和官方 parts 存储的专项验收 |

## 其他目录怎么处理

| 位置 | 是什么 | 整理原则 |
| --- | --- | --- |
| `docs/content/docs/` | 功能、API、数据库、模型和插件专题说明 | 作为现行使用与开发资料维护，入口已列在本页 |
| [docs/archive/](archive/index.md) | 现行方案引用的历史审查与实施记录 | 随引用关系维护 |
| 根目录治理文件 | README、QUICKSTART、AGENTS、CONTRIBUTING、CHANGELOG、SECURITY、行为准则和许可声明 | 分别负责入门、协作、变更、安全及许可；不是项目待办 |
| 源码旁的 README、插件 `docs/interface.md` | 模块使用说明、插件安装方式及供应商协议参数 | 随对应模块维护，不逐份升级成项目计划 |
| 提示词、运行合同、发布门禁读取的 Markdown | 可能参与实际运行或验收 | 不能当作普通说明随意移动、删除；先查代码和脚本引用 |
