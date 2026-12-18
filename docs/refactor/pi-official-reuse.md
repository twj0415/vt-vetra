# 官方 Pi SDK 复用矩阵（钉选 1.2.0）

本页记录 vetra 内置助手宿主对官方 Pi 1.2.0 的复用。执行运行时只有 `@earendil-works/pi-durable` 一套：新会话走 Durable，已有 JSONL 会话只保留只读历史，不再在其上执行新回合。在旧会话里发新消息会为该画布新建一条 Durable 会话，并用旧会话最后的 user/assistant 文本作为交接说明开头。实现以本仓库 `agent-host/` 与钉选包内声明、示例、文档为准；`pi.dev` 最新文档可能对应更高版本。

本地钉选版本：`pi-durable`、`pi-coding-agent`、`pi-ai` 与 chord 1.2.0。配套 agent-core、codemode、mcp、tui、telemetry 通过 overrides 同钉 1.2.0，避免上游范围依赖自动选择未经验证的版本。锁文件由 Bun 生成；没有修改官方包或另建模型执行循环。Durable 接入验证见 [持久宿主验收](durable-host-verification-20261008.md)。

从 1.0.4 升到 1.2.0 时已适配破坏性改动：业务工具的结果改用 `output` 字段返回；已有会话的磁盘格式标记仍是 1.0.4，旧会话照常打开。

## 新会话的官方 Durable 路径

- `durable-session-owner.mjs` 使用 `Harness.open`、`openNodeSqliteStorage`、`defineDoc`、`defineExtension`、`defineTool` 与 `watchEvents` 管理会话、提交、工具与持久事件；不在 AgentSession 外再套 Harness。
- 旧 JSONL 会话退役交接：每个画布内的旧会话固定对应一条 Durable 接续会话，身份写入清单，交接完成状态写入官方 SQLite；`handoffSession` 仅首次用官方 `root.reset(handoffNote)` 写入旧文本，再发布当前指针。失败、断线或重启后的旧 ID 重试复用该会话，不重置已有上下文；显式新建仍创建独立会话，切换旧会话仍可只读历史。NDJSON 在首轮开始时发送 `session` 行，让界面及断流恢复立即使用实际会话 ID；未收到此行也不影响服务端幂等。不调用模型生成摘要，也不把旧 JSONL 导入 Durable。
- Go 拥有业务回合、素材归属、权限、付费批准、操作去重与撤销。宿主开始或恢复执行前读取 Go 回合记录；HTTP 客户端离开不自动结算持久执行。
- 每轮工具通过官方 `registry.install` 和 `root.configure` 配置。内置“只读 / 当前画布 / 完全访问”由 Go 持久记录决定，补充消息和恢复不能升权；具体合同见 [Agent 权限与外部工具](agent-access-20261008.md)。
- 画布可在同一批并发执行独立只读工具，业务请求最多并发四个，写操作按版本顺序执行。范围与目标明确的附件导入、分镜组、选区整理、顺序连线、视频时长设置及选区内带引号的正文或提示词替换、追加通过 Durable `root.submit({type:'write'})` 记录指令与回执。宿主在同一业务轮次内复核授权，使用原工具和稳定调用标识执行，沿用 Go 的结算及撤销。其他指令由 Durable `input` 处理。
- 画布的 `beforeRequest` 合并动态系统资料的最新值，缩短历史轮次的大型 `canvas_get` 结果，保留当轮读取原文和官方会话记录。追加要求拦截的批量更新可在核对新要求后用 `canvas_nodes_update_resume` 复用本轮草稿。单次批量创建、更新或配置传 `finishTurn=true` 时，宿主核对实际回执、当前意图和计划状态后才用官方 `control.terminate` 直接交付。
- 媒体短引用保存在会话中，实际发出模型请求前读取已校验的文件并重新核对当前业务归属。技能按官方 pi 的目录与正文分层：系统提示只提供常用技能摘要；输入框选中的技能按固定版本展开到当前用户消息，模型按需用 `skill_load` 读取目录中的技能。已读记录保存在本会话 `loadedSkills` 中，正文可作为历史参考，但只适用于相关任务，不成为永久指令。Go 按当前用户、回合选择、同一会话历史选择或当前常用版本校验读取权限。界面历史只显示用户自己输入的文字。不自动扫描宿主机文件，也不执行包内脚本。
- 以下 SDK 矩阵和 JSONL 所有权规则仅说明已有 JSONL 会话的只读读取，不是新 Durable 会话的数据格式。

## 常用与空回复边界

技能目录只包含数据库中当前用户的常用技能，最多 50 个、每项说明最多约 300 字、整个目录最多 10000 字符；不把所有已安装技能正文放入系统提示。每次准备请求时刷新目录，读取失败不复用过时目录；`skill_load` 执行时重新校验。用户显式选中的非常用技能仍可按固定版本读取。技能正文只适用于当前相关任务，不覆盖后续用户要求；会话正文和已读记录仍按 Durable 会话隔离。

回合结束时，只有推理、空白或无正文且无实际交付的结果标记为 `model_empty_response`，界面显示“本次未返回内容”；输出达到上限标记为 `model_output_limit`，已有正文保留并显示“回复未完成”，没有正文仍显示“本次未返回内容”。提供手动重试，不新增自动重试。问题卡、作品草稿和成功业务写入属于实际交付，只有技能读取或计划不属于交付。模型请求日志保留 HTTP 状态、终止原因和用量，HTTP 200 不再让空回复或截断显示成功。

## 官方来源

| 来源 | URL / 路径 |
| --- | --- |
| 公开 SDK 文档（可能新于钉选） | https://pi.dev/docs/latest/sdk |
| 公开事件流说明 | https://pi.dev/docs/latest/json |
| 公开设置参考 | https://pi.dev/docs/latest/settings |
| 仓库 | https://github.com/earendil-works/pi |
| 钉选 Durable 文档 | `node_modules/@earendil-works/pi-durable/README.md` |
| 钉选 Durable 类型（`Conversation.reset` / `Harness.root` / `settings.stream`） | `node_modules/@earendil-works/pi-durable/dist/harness/types.d.ts` |
| 钉选 SDK 文档（旧 JSONL 只读路径） | `node_modules/@earendil-works/pi-coding-agent/docs/sdk.md` |
| 钉选事件语义 | `node_modules/@earendil-works/pi-coding-agent/docs/json.md` |
| 钉选设置默认值（旧运行时，仅参考） | `node_modules/@earendil-works/pi-coding-agent/docs/settings.md` |
| 旧 JSONL 示例（只读参考） | `examples/sdk/10-settings.ts`、`11-sessions.ts`、`12-full-control.ts`、`13-session-runtime.ts` |

## 复用矩阵

| 官方能力 | 决定 | 说明 |
| --- | --- | --- |
| `SessionManager` JSONL v3 | 只读 | 旧会话历史与画布轮次（`vetra.canvas.turn` / `.started` custom entry）按官方 JSONL 读取；新回合不再写入。新会话的 transcript 在 Durable SQLite。 |
| `createAgentSession` | 不采用 | 旧 JSONL 会话执行运行时已退役；新会话由 Durable Harness 装配。 |
| `AgentSession.prompt` / `abort` / `subscribe` / `dispose` | 不采用 | 旧运行时的 create / prompt / replace / abort 执行路径已删除。 |
| `AgentSessionRuntime` | 不采用 | 画布级装配与替换由 Durable Harness 负责。 |
| `SettingsManager.inMemory` | 不采用 | 旧运行时设置已删除；Durable 的 `settings.stream` / `retry` / `toolExecution` 在 `durable-session-owner.mjs` 显式钉值。 |
| 全控 `DefaultResourceLoader` | 不采用 | 旧运行时 loader 已删除；Durable 把产品 `SYSTEM_PROMPT` 作为 instructions，工具由 `registry.install` 显式装配，不发现宿主机资源。 |
| `Harness.open` / `openNodeSqliteStorage` / `defineDoc` / `defineExtension` / `defineTool` / `watchEvents` | 采用 | 新会话唯一的执行装配与持久事件来源。 |
| `root.reset(handoff)` | 采用 | 旧会话退役交接：把旧会话文本写成新上下文开头的官方 reset 条目。 |
| `root.submit` / `submission.wait` / `root.abort` | 采用 | 回合提交、终态结算与停止；`whenBusy: "steer"` 用于运行中补充。 |
| pi-coding-agent 技能（`formatSkillsForPrompt` / `/skill:name` 展开） | 照样实现 | Durable 没有技能组件。目录按 `<available_skills>` 的格式写成常驻系统提示段，正文按官方 `<skill name=…>` 块写进用户消息或 `skill_load` 工具结果；目录函数要求本机文件路径，不直接复用。 |
| `thinkingLevel`（根会话） | 采用 | 默认 `low`（约 2048 个思考 token），可用 `VETRA_AGENT_THINKING` 改为 off、minimal、low、medium 或 high；已有对话在下一轮开始时跟上。只对 Anthropic 协议的模型打开思考，思考和回答共用 `VETRA_AGENT_MAX_TOKENS`（默认 16384）。 |
| `GenerationTask.beforeRequest` hook | 采用 | 准备请求前重读 Go 授权、历史素材归属与补充输入，并在实际 HTTP dispatch 前转换已验证的媒体结果。 |
| 工具 `constrainedSampling` / `prepareArguments` | 采用 | 创作草稿工具使用 `json_schema` / `strict: prefer`；模型可见 options 投影为业务实际支持的字段，公开 ops 的字符串 map 不变。官方参数校验前仅移除可选字段的 null 占位，保留省略即沿用默认值的语义；不支持 strict 的渠道按官方能力声明回退。 |
| pi 的字节级空闲超时（undici `bodyTimeout` / `httpIdleTimeoutMs`） | 不采用 | 只按“收到任意字节”重置，SSE 心跳会把它续上；且不在 Durable 路径安装。宿主保留按实际文本/工具进展计时的空闲上限，见 `model-stream-idle.mjs`。 |
| `compaction_*` / `auto_retry_*` | 不映射到面板 | Durable 的压缩与重试在官方任务内部完成；宿主 NDJSON 只发 `text_delta` 与工具 `lifecycle` 行。 |
| 官方 TUI / RPC 实验服务器 | 不采用 | 产品 UI 是 React + Go 代理。 |
| `@earendil-works/pi-web-ui` | 不采用 | 钉选时代的包是过期 Lit + IndexedDB，且会在浏览器里跑 Agent。 |

## 宿主内部分工

| 模块 | 责任 |
| --- | --- |
| `durable-session-owner.mjs` | 官方 Durable 会话装配、按画布预约队列、提交/恢复/停止、原子指针、官方 SQLite 持久事件。 |
| `session-owner.mjs` | 旧 JSONL 会话只读历史、`current.json` 指针读取，以及旧会话 → Durable 的交接说明提取。 |
| `operation-bridge.mjs` | 已鉴权 `/api/ops`、scope 注入、`customTools`。 |
| `server.mjs` | 本机 HTTP、鉴权、预算 fetch 包装、NDJSON、SIGTERM/SIGINT 释放会话。 |

## 会话所有权

- 预约按 `canvasId`：`createSession` / `handoffSession` / `activateSession` / `ensureSession` / `submit` 共享一条队列；不同画布并行。
- `submit` 在同一把锁里恢复或新建 active，并把 `busy` 交给官方 generation；忙碌会话的 `createSession` 在发布指针前拒绝（409 `session_busy`）。
- 候选先 `prepareSession`（写清单、开 Harness），指针 `current.*.tmp` + `rename` 成功后才写入 Map；指针失败则关闭候选 Harness、保留旧活动会话。
- `ensureSession` 只把缺失指针（`ENOENT`）当成可回退：没有会话就新建。EISDIR、损坏 JSON、SDK 装配失败原样抛出。
- 交接 `handoffSession` 先 `root.reset(handoffNote)` 再发布指针；reset 失败则关闭候选 Harness，不安装。
- 进程 `SIGTERM`/`SIGINT` 先把 store 标为关闭，排空该画布预约队列，再 `disposeAll`（关闭官方 Harness）。关闭后新的预约直接失败。`SIGKILL` 仍无法拦截，中断回执语义不变。

## 仍由本产品持有

- 画布 scope、operationId、用户确认后的生成、单轮/总预算、中断回执、按画布身份。
- React 只消费 `/api/assistant/*` 流，不在浏览器建 Agent 或 SessionManager。

## 已验证（钉选 1.2.0，本地替身，无付费模型）

- `session-owner.test.mjs`：旧 JSONL v3 历史（用户消息、vetra 轮次）仍可读取；`handoffNote` 只取最近 20 条、总长截断到约 8000 字符；`readHandoffNote` 含旧会话文本，找不到会话时返回空说明。
- `session-identity.test.mjs`：同一 toolCallId 在两条会话不撞 operationId；旧 JSONL 会话仍能按 id 找回。
- `session-lifecycle-host.test.mjs`：真实宿主 HTTP 新建/并发替换、忙碌 409、指针目录失败、SIGTERM 释放；旧 JSONL 会话发新消息会新建 Durable 会话，模型请求带上交接说明，后续回合走新会话（本地替身模型）。
- `durable-session-owner-cases.mjs`：官方 Durable SQLite 崩溃/重放/steering/stop/history；`handoffSession` 用 `root.reset` 写入交接说明，模型请求带上旧会话文本。
- `durable-request-budget.test.mjs`：总预算跨真实宿主崩溃与文件系统故障。
- `host-runtime-probe.test.mjs`：预算耗尽、素材参数、引用画布读取。
- `system-prompt.test.mjs`：媒体策略与产品 system prompt 约束。
- React：`lifecycle` 与 `agent_end` 都不结算回合；压缩/重试文案不出现内部事件名。

2026-10-11 退役验证：`bun install --frozen-lockfile` 通过；完整 `agent-host` suite 119 项通过、0 失败（约 220 秒）。真实媒体/steer 探针仍为本机替身、没有付费模型调用。

## 宿主扩展装配

`createDurableSessionStore` 接受可选 `extensions(entry)`；当前只安装产品技能扩展 `createDurableSkillExtension`（按 Go 记录的 skill pins 展开正文）。Durable 的 instructions 直接使用 `system-prompt.mjs` 的 `SYSTEM_PROMPT`，工具由 `registry.install` 显式装配；媒体转换在宿主 HTTP dispatch 执行，同一会话只保留官方执行循环。

## 本地补丁候选的工具与模型修复

以下为本地候选实现，正式发布与原生验收状态以对应版本回执为准。

- 创作草稿参数约束通过官方 `defineTool` 装配传给模型；当前通用 OpenAI 兼容渠道沿用 Pi 的默认能力（strict 关闭），不会仅凭兼容 URL 强行声明支持。只有官方适配器确认支持时才启用 strict，字段投影与本地参数校验始终保留。不执行未完整结束的工具调用，不用已有 JSON 片段补成成功，也不新增模型重试循环。官方 `unanswered` 没有 answer 指针时从 `settled.detail` 分类参数停滞和模型空闲超时，分别保留 `model_output_stalled` / `turn_timeout`，预算失败与用户停止优先。该约束不能保证第三方渠道遵守协议，渠道报错仍如实失败。
- `creation-tool-sampling-cases.mjs` 使用本地 HTTP 替身及官方 Durable SQLite，覆盖真实请求 strict schema、不支持 strict 的能力回退、null 默认值、未知 options 拒绝、参数流失败/缺少结束标记时零写入及历史重开；不调用付费模型。

- `canvas_get` 的模型读取采用有界分页，完整字段读取和 revision 校验见 [`canvas-read-view.md`](../../agent-host/canvas-read-view.md)。Go 原始画布内容与授权校验不变。
- 新轮次通过官方 Durable 根 Agent 的 `configure` 同步宿主选定模型；未完成轮次按活动轮次中固定的模型恢复。原模型不可用时拒绝调度，不切换模型或假称完成。
- 内置 `canvas_search` 的可选 `projectId` 表示项目过滤条件，省略时搜索本账号全部画布；宿主转为现有公开操作的 `canvasId` 项目过滤字段，且不注入当前画布 ID。公开 MCP/CLI 参数保持原样。`project_canvas_search` 的 `canvasId` 仍表示用于确定项目的真实画布。
- 搜索回归覆盖内置工具实际 HTTP 参数、同账号未归项目的两张画布、显式项目过滤、跨账号隔离和原有 scope/CAS。测试路径为 `agent-host/operation-bridge-search.test.mjs` 与 `backend/internal/app/operations_workspace_canvas_search_test.go`；替身测试不能代替原生助手验收。

## 限制

- 未接官方 web-ui / TUI / 实验服务器。
- 旧 JSONL 会话只读：不自动迁入 Durable；发新消息时以交接说明开一条新 Durable 会话，旧文件保留。
- 压缩与自动重试依赖官方内部路径，其内部事件名不映射到面板。
- 官方 `SessionManager` 在出现 assistant 消息前延迟落 jsonl；宿主读取历史时只认已落盘的会话文件。
- Go 媒体操作、时间线修改、事务内本地渲染接入见 `agent-media-harness-integration.md`；没有改付费生成协议或默认主模型。
