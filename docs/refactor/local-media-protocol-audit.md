# 本地素材传输协议审查

本报告针对当前工作区的本地素材、Base64、文件上传和在线地址约束。它是代码审查记录，不是全部供应商或模型的生产验收结论。

## 范围与证据

- 全量读取 85 个插件包的 86 个 Provider：图片 23、视频 30、文本 30、音频 3。
- 对照根目录和桌面开发程序旁的 85 份打包插件：Provider 定义均与对应源码一致，没有发现额外或缺失的包。本次没有读取运行中进程的内存注册表，不据此声称所有插件已启用。
- 补查插件包之外的 3 个 RunningHub 专用宿主协议：图片、视频、音频。
- 阅读通用水合、任务前置校验、声明式请求组装、multipart、全文本消息、全参视频上传和 RunningHub 工作流上传链路。
- 对关键问题对照供应商官方文档；未获得可靠原始合同的项明确标为待核对。
- 本轮仅新增本审查报告，未修改协议开关、运行配置或供应商请求；前一轮 MiniMax 修复保持现状。未发起任何付费生成。

## 主要结论

1. **存在确定的过度拦截。** xAI 图生视频及万相首帧图片官方接受 Base64，当前插件却统一要求在线地址。万相同一接口的参考音频仍要求 URL，不能把一个图片结论推广到全部素材。
2. **现有上传能力也被本地模式主动禁用。** RunningHub 专用宿主实现了 multipart 上传，但在任务入口和上传入口均显式拒绝本地工作区；不是供应商只能读取公网素材。
3. **未拦截不代表适配正确。** 20 个图片/视频协议使用同一套通用 JSON 模板，将素材放入 images/videos/audios。Runway 与 Luma 已能从官方文档确认其所需字段不同；其他通用模板不应当作已验收的本地素材支持。
4. **有相反的错误放行。** Luma 当前文档明确要求自有 CDN 图片 URL，当前插件却允许 Data URI，并且没有构造 keyframes。
5. **声明与执行存在多源不一致。** NewAPI Channel 1 的 manifest 写 true，但后端提前返回非 URL 强制策略；两款 Ark 视频插件的 manifest 写 false，而生成器仍写 true。只改生成后的文件会留下再生成后的回退风险。
6. **部分文本协议还有内容块问题。** 普通声明式 create 复用 OpenAI 图片块时，Claude、Gemini、Ollama 等原生接口需要专用转换。Agent 请求存在另一条转换路径，不能把那条路径的能力直接等同于普通生成 create。

## 当前声明强制在线素材的 11 个入口

下表描述当前代码，不等于确认供应商确有此限制。普通参考素材情况下，除 Channel 1 被后端提前覆盖外，其余 10 个会触发通用 URL 前置校验。图片编辑遮罩有另一个策略例外，具体工作流还可能先进入专用执行器。

| 协议 ID | 代码表现与判断 |
| --- | --- |
| [agnes-video](../../plugin-packages/agnes-video-25/manifest.json) | 所有参考素材被前置拦截；已查资料不足以确认本 profile 的内嵌合同 |
| [agnes-video-v20](../../plugin-packages/agnes-video-v20/manifest.json) | 所有参考素材被前置拦截；需供应商原始合同确认，不能据同品牌推断 |
| [autodl-comfyui](../../plugin-packages/autodl-comfyui/manifest.json) | 前置强制 HTTPS；工作流媒体类型需逐工作流确认 |
| [autodl-comfyui-audio](../../plugin-packages/autodl-comfyui/manifest.json) | 参考音频前置强制 HTTPS；需工作流原始合同确认 |
| [dashscope-wan-video](../../plugin-packages/dashscope-wan-video/manifest.json) | 已确认首帧 img_url 支持 Base64，却被统一拦截；audio_url 仍要求公网地址，应按素材类型拆分 |
| [dashscope-wanx-image](../../plugin-packages/dashscope-wanx-image/manifest.json) | 旧 text2image/image-synthesis profile；不能套用新 Wan 图像接口的 Base64 结论；REST ref_image 与当前 ref_img 映射也需纠正 |
| [newapi-channel-1](../../plugin-packages/newapi-media-task-v1/manifest.json) | manifest 为 true，但 media_policy.go 提前返回 false；实际不走该 URL 拦截，存在声明与执行矛盾 |
| [newapi-channel-2](../../plugin-packages/newapi-video-generations-v1/manifest.json) | 前置强制 HTTPS；/v1/video/generations 包装需按实际网关合同确认 |
| [novita-video](../../plugin-packages/novita-video/manifest.json) | 当前 /v3/video/create + image_url；官方另有 /v3/async/img2video + image_file(Base64)，不能只改开关冒充该接口 |
| [rolldek-wan-video](../../plugin-packages/rolldek-wan-video/manifest.json) | 前置强制 HTTPS；尚未获得可核实的对应官方内嵌/上传合同 |
| [xai-video](../../plugin-packages/xai-video/manifest.json) | 已确认官方图生视频支持 Data URI，但插件 requiresPublicMediaUrls=true 导致本地图片提前被拦截 |

## 全量协议清单

true/false 是 manifest 的 requiresPublicMediaUrls；未声明在此字段上等同默认 false，但 full-video 有专门的 KeepLocal 与上传策略。表中“可进入 Data URI”仅表示代码数据流存在，不保证所选模型接受，也不保证整体请求字段正确。

### 图片协议（23）

| 协议 ID | 强制在线声明 | 当前本地素材路径与问题 |
| --- | --- | --- |
| [adobe-firefly](../../plugin-packages/adobe-firefly/manifest.json) | false | 通用 JSON 模板；未实现专用素材上传或资源 ID 映射，待核对 |
| [agnes-image](../../plugin-packages/agnes-image/manifest.json) | false | 明确优先使用 media.dataUrl，再使用 media.url；代码可组装内嵌图片 |
| [baidu-qianfan-image](../../plugin-packages/baidu-qianfan-image/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [bfl-flux](../../plugin-packages/bfl-flux/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [dashscope-qwen-image](../../plugin-packages/dashscope-qwen-image/manifest.json) | false | 明确将本地 Data URI 映射到 input.messages[].content[].image |
| [dashscope-wanx-image](../../plugin-packages/dashscope-wanx-image/manifest.json) | true | 旧 text2image/image-synthesis profile；不能套用新 Wan 图像接口的 Base64 结论；REST ref_image 与当前 ref_img 映射也需纠正 |
| [fal-queue-image](../../plugin-packages/fal-queue-image/manifest.json) | false | 允许 Data URI 进入默认 input，但实际字段和大小限制依具体模型 schema；无通用自动上传 |
| [gemini-image](../../plugin-packages/google-gemini-image/manifest.json) | false | 明确转 inlineData.mimeType/data；存在专用本地图片转换 |
| [ideogram-image](../../plugin-packages/ideogram-image/manifest.json) | false | 声明 multipart 文件，宿主读取素材字节后上传；无需手填公网地址 |
| [kling-image](../../plugin-packages/kling-image/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [minimax-image](../../plugin-packages/minimax-image/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [openai-image](../../plugin-packages/openai-images/manifest.json) | false | 有内容类型条件分支和 multipart 编辑文件映射；本地素材走文件字节 |
| [recraft-image](../../plugin-packages/recraft-image/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [replicate-prediction-image](../../plugin-packages/replicate-prediction-image/manifest.json) | false | 默认 input 接收 Data URI；用户自定义完整 input 时需确保字段引用本地素材，不能假定自动填对 |
| [runway-image](../../plugin-packages/runway-image/manifest.json) | false | 通用 images 模板；官方支持 Data URI，但仍需改为该 endpoint 的专用字段 |
| [stability-image](../../plugin-packages/stability-image/manifest.json) | false | 声明 multipart 文件，宿主读取素材字节；不依赖公网 URL |
| [tencent-hunyuan-image](../../plugin-packages/tencent-hunyuan-image/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [vertex-imagen](../../plugin-packages/vertex-imagen/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [volcengine-ark-agent-plan-image](../../plugin-packages/volcengine-ark-agent-plan-seedream/manifest.json) | false | image 字段接受本地 Data URI 映射；未发现统一 URL 拦截 |
| [volcengine-ark-image](../../plugin-packages/volcengine-ark-seedream/manifest.json) | false | image 字段接受本地 Data URI 映射；未发现统一 URL 拦截 |
| [volcengine-jimeng-image](../../plugin-packages/volcengine-jimeng-image/manifest.json) | false | 本地图片专门拆为 binary_data_base64；外链单独放 image_urls |
| [grok-image](../../plugin-packages/xai-grok-images/manifest.json) | false | image.url 接收 media.value；未发现统一 URL 拦截 |
| [zhipu-cogview](../../plugin-packages/zhipu-cogview/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |

### 视频协议（30）

| 协议 ID | 强制在线声明 | 当前本地素材路径与问题 |
| --- | --- | --- |
| [agnes-video](../../plugin-packages/agnes-video-25/manifest.json) | true | 所有参考素材被前置拦截；已查资料不足以确认本 profile 的内嵌合同 |
| [agnes-video-v20](../../plugin-packages/agnes-video-v20/manifest.json) | true | 所有参考素材被前置拦截；需供应商原始合同确认，不能据同品牌推断 |
| [autodl-comfyui](../../plugin-packages/autodl-comfyui/manifest.json) | true | 前置强制 HTTPS；工作流媒体类型需逐工作流确认 |
| [baidu-video](../../plugin-packages/baidu-video/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [dashscope-wan-video](../../plugin-packages/dashscope-wan-video/manifest.json) | true | 已确认首帧 img_url 支持 Base64，却被统一拦截；audio_url 仍要求公网地址，应按素材类型拆分 |
| [fal-queue-video](../../plugin-packages/fal-queue-video/manifest.json) | false | 允许 Data URI 进入默认 input，但实际字段和大小限制依具体模型 schema；无通用自动上传 |
| [full-video](../../plugin-packages/full-video/manifest.json) | 未声明 | 保留本地资源引用，经宿主分片上传 /v1/media/uploads 后再创建任务；已有上传流程 |
| [gemini-veo](../../plugin-packages/google-gemini-veo/manifest.json) | false | 存在 Data URI 拆分，但 predictLongRunning 模板使用 image.inlineData；需核对所选 Veo API 版本，不标为已验证可用 |
| [kling-video](../../plugin-packages/kling-video/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [luma-dream-machine](../../plugin-packages/luma-dream-machine/manifest.json) | false | 错误放行本地 Data URI：官方当前文档明确要求 CDN 图片 URL，并使用 keyframes；当前为通用 images 模板 |
| [minimax-video](../../plugin-packages/metaso/manifest.json) | false | 已在前一轮改为 2.0.1，解除强制 URL；已测本地图片→Data URI→content[]，秘塔实际兼容待用户生成验证 |
| [newapi-channel-1](../../plugin-packages/newapi-media-task-v1/manifest.json) | true | manifest 为 true，但 media_policy.go 提前返回 false；实际不走该 URL 拦截，存在声明与执行矛盾 |
| [newapi-channel-2](../../plugin-packages/newapi-video-generations-v1/manifest.json) | true | 前置强制 HTTPS；/v1/video/generations 包装需按实际网关合同确认 |
| [novita-video](../../plugin-packages/novita-video/manifest.json) | true | 当前 /v3/video/create + image_url；官方另有 /v3/async/img2video + image_file(Base64)，不能只改开关冒充该接口 |
| [newapi](../../plugin-packages/openai-videos/manifest.json) | false | OpenAI Videos profile 使用 multipart input_reference；无需公网 URL，仍取决于网关实现 |
| [pika-via-fal](../../plugin-packages/pika-via-fal/manifest.json) | false | 经 fal 模型 schema；默认 input 接收 Data URI，未实现所有模型的专用字段/上传流程 |
| [pixverse-video](../../plugin-packages/pixverse-video/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [replicate-prediction-video](../../plugin-packages/replicate-prediction-video/manifest.json) | false | 默认 input 接收 Data URI；具体模型 input schema 和大小限制待逐模型确认 |
| [rolldek-wan-video](../../plugin-packages/rolldek-wan-video/manifest.json) | true | 前置强制 HTTPS；尚未获得可核实的对应官方内嵌/上传合同 |
| [runninghub-workflow](../../plugin-packages/runninghub-workflow/manifest.json) | false | 这是独立声明式入口，默认地址还是本机 8188，body 为通用 input；不能与 3 个 RunningHub 专用宿主入口混为一谈 |
| [runway-video](../../plugin-packages/runway-video/manifest.json) | false | 通用 prompt/images/aspect_ratio 模板；官方需要 promptText/promptImage/ratio 等字段；放行 Base64 仍会有参数问题 |
| [seedance-videos-compatible](../../plugin-packages/seedance-videos-compatible/manifest.json) | false | 自定义网关通用 JSON 包装，字段和内嵌能力由该网关决定 |
| [tencent-hunyuan-video](../../plugin-packages/tencent-hunyuan-video/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [vertex-veo](../../plugin-packages/vertex-veo/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [vidu-video](../../plugin-packages/vidu-video/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |
| [volcengine-ark-agent-plan-video](../../plugin-packages/volcengine-ark-agent-plan-seedance/manifest.json) | false | 宿主提前采用 PreferHTTPS，失败后可读本地 Data URI；manifest=false，但生成器仍写 true |
| [volcengine-ark-video](../../plugin-packages/volcengine-ark-seedance/manifest.json) | false | 宿主提前采用 PreferHTTPS，失败后可读本地 Data URI；manifest=false，但生成器仍写 true |
| [volcengine-jimeng-video](../../plugin-packages/volcengine-jimeng-video/manifest.json) | false | image_urls 直接使用 media.value；未见本地 Base64 专用字段转换，须核对 req_key 对应合同 |
| [xai-video](../../plugin-packages/xai-video/manifest.json) | true | 已确认官方图生视频支持 Data URI，但插件 requiresPublicMediaUrls=true 导致本地图片提前被拦截 |
| [zhipu-cogvideox](../../plugin-packages/zhipu-cogvideox/manifest.json) | false | 通用 images/videos/audios JSON 模板；无供应商专用本地转换或上传，需按实际 endpoint/model 核对 |

### 文本协议（30）

| 协议 ID | 强制在线声明 | 当前本地素材路径与问题 |
| --- | --- | --- |
| [claude-api](../../plugin-packages/anthropic-messages/manifest.json) | false | 无 URL 拦截；普通声明式 create 直接转发 OpenAI 形状的消息，未转 Claude source；Agent 专用路径另有转换，不能混淆 |
| [atlascloud-chat](../../plugin-packages/atlascloud-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [aws-bedrock-converse](../../plugin-packages/aws-bedrock-converse/manifest.json) | false | 通用 messages/input 模板；缺少 Converse 媒体 source.bytes 等专用映射 |
| [aws-bedrock-invoke-model](../../plugin-packages/aws-bedrock-invoke-model/manifest.json) | false | 通用 messages/input 模板；InvokeModel 必须按所选模型组织原生 body |
| [azure-openai](../../plugin-packages/azure-openai/manifest.json) | false | OpenAI 形状消息直传；本地图片可进入 Data URI 消息，但仍要求所选模型支持视觉 |
| [baichuan-chat](../../plugin-packages/baichuan-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [cohere-chat-v2](../../plugin-packages/cohere-chat-v2/manifest.json) | false | 消息直传；应核对所选模型的多模态内容块和限制，不等于全部支持图片 |
| [dashscope-qwen-native](../../plugin-packages/dashscope-qwen-native/manifest.json) | false | 当前原生 text-generation endpoint + 通用 messages/input，不等于 Qwen VL 多模态协议 |
| [deepseek-chat](../../plugin-packages/deepseek-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [fireworks-chat](../../plugin-packages/fireworks-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [gemini-generate-content](../../plugin-packages/google-gemini-generate-content/manifest.json) | false | 无 URL 拦截；普通 create 把 message.content 整体塞到 parts[].text，未对图片生成 inlineData；Agent 专用路径另算 |
| [groq-chat](../../plugin-packages/groq-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [kimi-chat](../../plugin-packages/kimi-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [litellm-proxy-chat](../../plugin-packages/litellm-proxy-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [localai-chat](../../plugin-packages/localai-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [minimax-text-native](../../plugin-packages/minimax-text-native/manifest.json) | false | 通用 messages/input；需按具体原生文本模型能力确认附件，不据 false 判断可看图 |
| [mistral-chat](../../plugin-packages/mistral-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [newapi-chat](../../plugin-packages/newapi-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [nvidia-nim-chat](../../plugin-packages/nvidia-nim-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [ollama-chat](../../plugin-packages/ollama-chat/manifest.json) | false | /api/chat 原生接口转发 OpenAI message.content 图片块；未生成官方要求的 message.images[] 原始 Base64 |
| [chat-completion](../../plugin-packages/openai-chat-completions/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [openai-response](../../plugin-packages/openai-responses/manifest.json) | false | 无 URL 拦截；普通 create 直接复用 request.messages，图片块仍是 image_url 形状；应与专用 Agent 的 input_image 转换分开核查 |
| [openrouter-chat](../../plugin-packages/openrouter-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [siliconflow-chat](../../plugin-packages/siliconflow-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [together-chat](../../plugin-packages/together-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [vertex-gemini](../../plugin-packages/vertex-gemini/manifest.json) | false | 原生 generateContent endpoint 却使用通用 messages/input；没有 contents.parts 的图片转换 |
| [vllm-chat](../../plugin-packages/vllm-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [xai-grok-chat](../../plugin-packages/xai-grok-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [yi-chat](../../plugin-packages/yi-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |
| [zhipu-glm-chat](../../plugin-packages/zhipu-glm-chat/manifest.json) | false | OpenAI 形状 messages 直传；本地图片可进入 Data URI 消息，实际视觉/音视频能力取决于所选模型与渠道 |

### 音频协议（3）

| 协议 ID | 强制在线声明 | 当前本地素材路径与问题 |
| --- | --- | --- |
| [async-audio](../../plugin-packages/async-audio/manifest.json) | false | 当前仅映射文本合成；未消费参考音频，不等于支持音色参考 |
| [autodl-comfyui-audio](../../plugin-packages/autodl-comfyui/manifest.json) | true | 参考音频前置强制 HTTPS；需工作流原始合同确认 |
| [openai-audio](../../plugin-packages/openai-audio/manifest.json) | false | 当前仅映射 speech 文本合成，不消费参考音频；转录/克隆不能据此判定 |

### 插件包之外的 RunningHub 专用宿主入口（3）

| 协议 ID | 当前执行路径 | 判断 |
| --- | --- | --- |
| runninghub-workflow-image | 专用工作流客户端，具备文件上传 | 本地模式在入口与上传函数均被主动禁止 |
| runninghub-workflow-video | 同上 | 同上 |
| runninghub-workflow-audio | 同上 | 同上 |

这 3 个 ID 不包含在上述 86 个插件 Provider 中；runninghub-workflow 则是另一个独立的声明式 Provider。

## 关键代码证据

- [媒体策略](../../backend/internal/generation/media_policy.go)：full-video 保留本地引用；Ark PreferHTTPS；Channel 1 提前覆盖；其他协议读取插件 RequiresPublicMediaURLs。
- [前置校验](../../backend/internal/generation/media_preflight.go)：本地 resource 引用在 RequireURL 时直接产生 reference_media_requires_url，尚未请求上游。
- [素材水合](../../backend/internal/generation/media.go)：按资源归属 Lookup/Open，必要时转为 Data URI；RequireURL 时拒绝本地素材，没有通用自动上传步骤。
- [协议执行与 multipart](../../backend/internal/generation/protocol.go)：ProtocolRequestFromInput、ProtocolRequestBody、ProtocolMediaBytes；JSON 直接序列化、multipart 读取字节。
- [声明式默认消息](../../backend/internal/protocol/manifest.go)：manifestRequestValues 为普通请求生成 image_url/video_url/audio_url 块；不是所有原生接口的格式。
- [Agent 图片占位转换](../../backend/internal/protocol/placeholders.go)：仅针对对应已结构化的 Agent 请求转换 Claude source、Gemini inlineData；不能证明普通 create 同样正确。
- [全参视频上传](../../backend/internal/generation/fullvideo_upload.go)：直接读取本地资源，向所选服务 /v1/media/uploads 分片上传，并核对上传回执。
- [RunningHub 客户端](../../backend/internal/provider/workflow/client.go)：runRunningHub 与 UploadMedia 显式拒绝 LocalWorkspace；其后已有 multipart 上传实现。
- [插件生成器](../../plugin-packages/generate-catalog.mjs)：standardFields/standard 产生通用媒体模板，并保留多处 URL 强制声明。

## 官方文档核对

- [xAI 图生视频](https://docs.x.ai/developers/model-capabilities/video/image-to-video)：支持公网 URL、Base64 Data URI、Files API 引用。与当前 URL-only 声明冲突。
- [万相首帧视频 2.1–2.6](https://www.alibabacloud.com/help/en/model-studio/legacy-image-to-video-api-reference)：img_url 接受 URL 或 Base64；audio_url 的输入说明为公网地址。需要按素材类型和模型操作区分。
- [Runway 素材输入](https://docs.dev.runwayml.com/assets/inputs/)：支持 Data URI、URL 和临时上传，但尺寸限制不同；[入门请求](https://docs.dev.runwayml.com/guides/using-the-api/) 使用 promptImage/promptText 等专用字段。当前通用 images 模板不足。
- [Luma 视频生成](https://docs.lumalabs.ai/docs/video-generation)：图片输入要求自有 CDN URL，示例使用 keyframes.frame0/frame1。当前放行 Data URI 与通用 images 模板均不符合该文档。
- [Novita 图生视频](https://novita.ai/docs/api-reference/model-apis-img2video)：另一个明确支持 Base64 的 profile 是 /v3/async/img2video 与 image_file；当前插件的 /v3/video/create + image_url 不能视为同一个接口。已查文档不足以验证当前 profile。
- [旧版万相文生图](https://help.aliyun.com/zh/model-studio/text-to-image-api-reference)：HTTP 示例为 input.ref_image；SDK 的 ref_img 参数与直接 HTTP body 不是同一层。本报告未找到其接受 Base64 的明确说明。
- [Claude 图片输入](https://platform.claude.com/docs/en/build-with-claude/vision)：图片内容块使用 type=image 与 source.type=base64/url；不能直接复用 OpenAI image_url 块。
- [Ollama 视觉](https://docs.ollama.com/capabilities/vision)：原生 /api/chat 的 message.images[] 传 Base64；不同于 OpenAI 风格 content 数组。
- [RunningHub 官方上传说明](https://www.runninghub.cn/runninghub-api-doc-en/api-425761099)：提供文件上传和返回 fileName 的流程，本地程序应通过上传适配处理。

Agnes 两个视频 profile、AutoDL 的各工作流、RollDek 和 NewAPI Channel 2 尚未取得足以锁定当前 endpoint/model 的官方内嵌素材合同。不能根据其他客户端示例或同品牌的其他接口直接放开全部素材。

## 验证与限制

已运行以下本地专项测试，3 个 package 均通过：

```powershell
cd backend
go test ./internal/protocol ./internal/generation ./internal/provider/workflow -run 'TestOfficial|TestMediaTransport|TestMiniMax|TestLocalWorkspaceRejectsMediaUpload' -count=1
```

验证覆盖现有插件包的装载与合同、自带官方 fixture、素材前置规则、MiniMax 本地图片组装及 RunningHub 当前拒绝本地上传的行为。测试通过只能证明代码符合现有测试，不能代替供应商最新 schema 或实际生成验收。未运行应用 UI、付费生成或所有模型组合。

## 修复建议顺序

1. 优先修复明确的图片过度拦截：xAI、万相首帧；为万相参考音频保留独立约束，避免统一 false。
2. 重新核对 RunningHub 本地禁用的设计理由，将本地资源归属读取接入已有上传端口；不移除归属校验或上游安全限制。
3. 为 Runway、Luma 等已确认字段不符的协议改为专用模板。Luma 的 URL-only 要配合可配置上传能力或明确限制，不能塞 Base64 蒙混通过。
4. 将粗粒度布尔策略改成按素材类型、模型/操作描述的传输能力，支持 Data URI、原始 Base64、multipart、供应商上传后的 ID/URL。
5. 同步 manifest、生成器和实际打包产物。逐模型合同样例必须断言真实字段，不能只断言存在通用 images 数组。

