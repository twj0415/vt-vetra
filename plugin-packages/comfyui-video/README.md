# 优云智算 ComfyUI

添加渠道时选择「第三方模型服务」，填写 ComfyUI 根地址并保留代理前缀。在「模型管理」手动添加视频模型 `minimax-h3-int8`，将请求协议设为「优云智算 ComfyUI」后保存。使用带 Bearer 鉴权的 HTTPS 代理时，在渠道中填写 API Key。通过 SSH 隧道连接时，可留空密钥，并在本机后端用 `CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS` 精确放行隧道主机。

内置工作流适配 Time-AI H3 v11.0 的 INT8 权重。建议先选 16:9、480p、5 秒和 20 步。创作和画布都可选择文生视频、全能参考、首尾帧。生成会使用实例的 GPU 时间，上传素材和成品会保留在实例的输入和输出目录。
