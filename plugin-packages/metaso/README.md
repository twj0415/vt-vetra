# 秘塔

在「设置 → 模型配置」选择「秘塔」，基础地址填写 `https://metaso.cn/api/minimax`。视频选「秘塔视频」`metaso-video`，图片选「秘塔图片」`metaso-h3-image`。原本使用通用 MiniMax 视频协议的秘塔渠道可点击「切换到秘塔视频」。每个渠道的模型都可以在「能力与参数」中更新或恢复默认值。

视频支持 MiniMax-H3、happywan、seedance-2.0-mini、seedance-2.0-fast、seedance-2.0 和 seedance-2.5。图片使用 MiniMax-H3-Image，最多三张参考图，可在提示词中写 `<Picture 1>`。H3 超过 15 秒整条视频计费翻倍，2K 最长 15 秒。

## 通用 MiniMax V2 视频协议 `minimax-video`

- `resolution` 直接来自统一分辨率，不再遗漏。
- 比例写入上游实际使用的 `ratio`；首尾帧模式强制 `adaptive`。
- `watermark` 映射为 `aigc_watermark`。
- `generateAudio` 映射为 `generate_audio`。
- prompt 只放入 text block，不再同时发送顶层 prompt。
- 首帧、尾帧和 reference image 依据 role 转换，不按 `0/1` 猜测。
- 本地参考素材支持由后端转换为 Base64 Data URI，不再强制填写公网链接；仍可使用 HTTPS 素材地址。

完整字段见 [docs/interface.md](docs/interface.md)。
