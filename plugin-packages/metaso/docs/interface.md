# 秘塔接口字段

秘塔渠道地址为 `https://metaso.cn/api/minimax`。MiniMax-H3、HappyWan 和 Seedance 共用「秘塔视频」协议和 `POST /v2/video_generation`，通过 `model` 字段区分。获取模型列表后，按各模型的 `modelCapabilities` 加载参数。更新能力会保留手动调整。账户面板可查积分、流水、实时价格、视频任务与用量。

「秘塔素材 ID」接受同账号的文件 ID，多个用逗号分隔。默认图片，也可写 `image:123,video:456,audio:789`。视频首尾帧可写 `first_frame:123,last_frame:456`，与本地首尾帧合计各限一张。生图只接受图片，提示词中的 `@图片1` 和 `图片1` 会按参考图顺序转换为 `<Picture 1>`。文件按填写顺序追加在同类本地素材之后，由秘塔校验归属、尺寸和时长。视频类接口可选填无查询参数的 HTTPS 回调地址，接收端须响应秘塔的 challenge 握手，客户端仍会轮询结果。

`metaso-video` 按模型加载 `modelCapabilities`。H3 普通任务可选择优先通道、提示词增强、声音、水印和尾帧。`POST /v2/video_regeneration` 支持原任务 ID 或源视频升级，源视频模式将最后一个视频标为 `base_video`，其余素材保留原始角色。按任务 ID 升级需要同账号七天内成功的 768P 任务，时长最多 15 秒。`metaso-h3-ir` 的 `POST /v2/h3_context_ir` 通过视频查询接口返回 `task.content.prompt`。

`metaso-h3-image` 调用 `POST /v2/image_generation` 和 `GET /v2/query/image_generation/{taskId}`。图片尺寸为宽x高，面积 655360 至 20000000 像素，比例 1:3 到 3:1。JPEG、WebP 可设置输出质量。任务使用 Bearer 鉴权和 Idempotency-Key，视频取消使用 `DELETE /v2/video_generation/{taskId}`。

以下字段表对应通用 `minimax-video`。秘塔各模型的完整参数和请求映射见下方 Manifest。

## 入口和生命周期

- 创建：`POST /v2/video_generation`。
- 查询：`GET /v2/query/video_generation/{taskId}`。
- 鉴权：`Authorization: Bearer <apiKey>`。
- 请求：JSON；结果：异步任务，完成后下载并持久化临时 URL。

## 请求字段

| 上游字段 | 类型 | 必填 | 统一来源 | 说明 |
| --- | --- | --- | --- | --- |
| `model` | string | 是 | `request.model` | Hailuo/MiniMax 视频模型 ID。 |
| `content` | block[] | 是 | prompt + inputs | 第一个 block 为 text；媒体 block 依次按 order 输出。 |
| `content[].type` | enum | 是 | media.kind | `text/image_url/video_url/audio_url`。 |
| `content[].text` | string | 文本必填 | `request.prompt` | 不重复发送顶层 prompt。 |
| `content[].image_url.url` | string | 图片 block 必填 | `media.value` | HTTPS URL 或带 MIME 的 Base64 Data URI。 |
| `content[].video_url.url` | string | 视频 block 必填 | `media.value` | 参考视频，支持 HTTPS URL 或 Base64 Data URI。 |
| `content[].audio_url.url` | string | 音频 block 必填 | `media.value` | 参考音频/声音，支持 HTTPS URL 或 Base64 Data URI。 |
| `content[].role` | string | 媒体必填 | `media.role` | `first_frame/last_frame/reference_image/reference_video/reference_audio/reference_voice`。 |
| `images` | media[] | 否 | image content blocks | 图片按显式 role 与 order 映射，不使用数组下标猜测。 |
| `videos` | media[] | 否 | video content blocks | 参考视频按 role 与 order 映射。 |
| `audios` | media[] | 否 | audio content blocks | 参考音频或声音按 role 与 order 映射。 |
| `duration` | integer | 是 | `request.duration` | 4-15 秒。 |
| `resolution` | string | 否 | `request.resolution` | 默认 `768P`；实际枚举按模型 profile。 |
| `ratio` | string | 否 | `request.aspectRatio` | 首尾帧模式为 `adaptive`，其余默认 `16:9`。 |
| `aigc_watermark` | boolean | 否 | `request.watermark` | 是否带 AIGC 水印。 |
| `generate_audio` | boolean | 否 | `request.generateAudio` | 模型支持时生成音频。 |
| `seed` | integer | 否 | `providerOptions.minimax-video.seed` | 随机种子。 |
| `prompt_optimizer` | boolean | 否 | `providerOptions.minimax-video.prompt_optimizer` | 提示词优化开关。 |

## 强校验

- 图片最多 9 张、视频最多 3 个、音频最多 3 个。
- 首帧和尾帧各最多 1 张；尾帧不能脱离首帧。
- 首尾帧模式不能混入 `reference_image/subject_reference/style_reference`。
- duration 超出 4-15 秒直接失败，不静默裁剪。

本地素材先按资源归属读取，再由后端转换为 `data:<mime>;base64,...`；创建任务时只传资源引用，不在浏览器任务正文中携带 Base64。已有 HTTPS 链接保持可用。视频 JSON 请求保留宿主的 64 MiB 大小限制，大文件应改用在线地址。第三方中转是否兼容内嵌素材以该渠道的实际响应为准。

## 中转兼容边界

本插件对应 MiniMax `/v2/video_generation` 原生线协议。NewAPI Channel 1、Channel 2 和自定义 OpenAI Videos 中转必须选择各自独立插件；不能只根据模型名包含 `H3` 自动切协议。

## 响应映射

- `task_id` / `data.task_id` 映射为统一任务 ID。
- `status` / `data.status` 映射为 `pending/processing/succeeded/failed/cancelled`。
- `file_id`、`video_url` 及其 `data` 嵌套形式映射为统一视频结果。
- `message` / `base_resp.status_msg` 映射为统一错误消息。
- 完成后的临时媒体地址由宿主立即下载并持久化。

<!-- VETRA_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "vetra.plugin/v2",
  "id": "minimax-hailuo-video-v2",
  "name": "秘塔",
  "version": "2.1.1",
  "author": "vetra Contributors",
  "description": "秘塔视频支持 MiniMax-H3、HappyWan 和 Seedance，另提供 H3 生图、提示词增强和通用 MiniMax V2 视频协议。",
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>",
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "API Key",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "metaso-video",
        "label": "秘塔视频",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://metaso.cn/api/minimax",
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "modelCapabilities": {
          "MiniMax-H3": {
            "version": 1,
            "parameters": {
              "mode": {
                "type": "select",
                "label": "生成方式",
                "choices": {
                  "generation": "生成视频",
                  "regeneration": "原任务升级 2K",
                  "base_video": "源视频升级 2K"
                },
                "default": "generation"
              },
              "source_task_id": {
                "type": "string",
                "label": "原 768P 任务 ID",
                "when": {
                  "mode": [
                    "regeneration"
                  ]
                }
              },
              "file_ids": {
                "type": "string",
                "label": "秘塔素材 ID",
                "when": {
                  "mode": [
                    "generation",
                    "base_video"
                  ]
                }
              },
              "callback_url": {
                "type": "string",
                "label": "回调地址"
              },
              "fast_mode": {
                "type": "boolean",
                "label": "优先通道（单独计价）",
                "default": false,
                "when": {
                  "mode": [
                    "generation"
                  ]
                }
              },
              "context_ir_enabled": {
                "type": "select",
                "label": "提示词增强",
                "choices": {
                  "auto": "跟随控制台",
                  "on": "开启",
                  "off": "关闭"
                },
                "default": "auto",
                "when": {
                  "mode": [
                    "generation"
                  ]
                }
              },
              "generate_tail_frame": {
                "type": "boolean",
                "label": "提取尾帧",
                "default": false,
                "when": {
                  "mode": [
                    "generation"
                  ]
                }
              }
            },
            "video": {
              "references": {
                "promptMaxChars": 0,
                "minImages": 0,
                "maxImages": 9,
                "maxImageBytes": 31457280,
                "minImageWidth": 256,
                "minImageHeight": 256,
                "maxImageWidth": 5760,
                "maxImageHeight": 5760,
                "minImageAspect": 0.4,
                "maxImageAspect": 2.5,
                "maxVideos": 3,
                "maxVideoBytes": 52428800,
                "minVideoDurationSeconds": 2,
                "maxVideoDurationSeconds": 15,
                "maxVideoTotalDurationSeconds": 15,
                "minVideoWidth": 256,
                "minVideoHeight": 256,
                "maxVideoWidth": 5760,
                "maxVideoHeight": 5760,
                "minVideoAspect": 0.4,
                "maxVideoAspect": 2.5,
                "maxAudios": 3,
                "maxAudioBytes": 15728640,
                "minAudioDurationSeconds": 2,
                "maxAudioDurationSeconds": 15,
                "maxAudioTotalDurationSeconds": 15
              },
              "duration": {
                "selection": "range",
                "min": 4,
                "max": 30,
                "step": 1,
                "default": 6
              },
              "maxDurationByResolution": {
                "2K": 15
              },
              "mixedFrameReferences": true,
              "ratios": [
                "16:9",
                "9:16",
                "21:9",
                "4:3",
                "3:4",
                "1:1",
                "adaptive"
              ],
              "defaultRatio": "16:9",
              "resolutions": [
                "480p",
                "512p",
                "768P",
                "1080p",
                "2K"
              ],
              "defaultResolution": "768P",
              "generateAudio": {
                "supported": true,
                "default": true
              },
              "watermark": {
                "supported": true,
                "default": false
              },
              "operations": [
                "text_to_video",
                "image_to_video",
                "reference_to_video"
              ],
              "defaultOperation": "text_to_video"
            }
          },
          "happywan": {
            "version": 1,
            "parameters": {
              "file_ids": {
                "type": "string",
                "label": "秘塔素材 ID"
              },
              "callback_url": {
                "type": "string",
                "label": "回调地址"
              },
              "seed": {
                "type": "integer",
                "min": 0,
                "max": 2147483647,
                "label": "随机种子"
              },
              "generate_tail_frame": {
                "type": "boolean",
                "label": "提取尾帧",
                "default": false
              }
            },
            "video": {
              "references": {
                "promptMaxChars": 0,
                "minImages": 0,
                "maxImages": 50,
                "maxImageBytes": 31457280,
                "minImageWidth": 240,
                "minImageHeight": 240,
                "maxImageWidth": 8000,
                "maxImageHeight": 8000,
                "minImageAspect": 0.125,
                "maxImageAspect": 8,
                "maxVideos": 10,
                "maxVideoBytes": 209715200,
                "minVideoDurationSeconds": 2,
                "maxVideoDurationSeconds": 45,
                "maxVideoTotalDurationSeconds": 45,
                "minVideoWidth": 240,
                "minVideoHeight": 240,
                "maxVideoWidth": 4096,
                "maxVideoHeight": 4096,
                "minVideoAspect": 0.125,
                "maxVideoAspect": 8,
                "maxAudios": 10,
                "maxAudioBytes": 15728640,
                "minAudioDurationSeconds": 2,
                "maxAudioDurationSeconds": 45,
                "maxAudioTotalDurationSeconds": 45
              },
              "duration": {
                "selection": "range",
                "min": 2,
                "max": 45,
                "step": 1,
                "default": 6
              },
              "lastFrameOnly": true,
              "ratios": [
                "16:9",
                "9:16",
                "21:9",
                "4:3",
                "3:4",
                "1:1",
                "adaptive"
              ],
              "defaultRatio": "16:9",
              "resolutions": [
                "480p",
                "720p",
                "1080p"
              ],
              "defaultResolution": "720p",
              "generateAudio": {
                "supported": true,
                "default": true
              },
              "watermark": {
                "supported": true,
                "default": false
              },
              "operations": [
                "text_to_video",
                "image_to_video",
                "reference_to_video",
                "audio_to_video"
              ],
              "defaultOperation": "text_to_video"
            }
          },
          "seedance-2.0-mini": {
            "version": 1,
            "parameters": {
              "file_ids": {
                "type": "string",
                "label": "秘塔素材 ID"
              },
              "callback_url": {
                "type": "string",
                "label": "回调地址"
              },
              "generate_tail_frame": {
                "type": "boolean",
                "label": "提取尾帧",
                "default": false
              }
            },
            "video": {
              "references": {
                "promptMaxChars": 0,
                "minImages": 0,
                "maxImages": 9,
                "maxImageBytes": 31457280,
                "minImageWidth": 300,
                "minImageHeight": 300,
                "maxImageWidth": 5760,
                "maxImageHeight": 5760,
                "minImageAspect": 0.4,
                "maxImageAspect": 2.5,
                "maxVideos": 3,
                "maxVideoBytes": 52428800,
                "minVideoDurationSeconds": 2,
                "maxVideoDurationSeconds": 15,
                "maxVideoTotalDurationSeconds": 15,
                "minVideoWidth": 256,
                "minVideoHeight": 256,
                "maxVideoWidth": 5760,
                "maxVideoHeight": 5760,
                "minVideoAspect": 0.4,
                "maxVideoAspect": 2.5,
                "maxAudios": 3,
                "maxAudioBytes": 15728640,
                "minAudioDurationSeconds": 2,
                "maxAudioDurationSeconds": 15,
                "maxAudioTotalDurationSeconds": 15
              },
              "duration": {
                "selection": "range",
                "min": 4,
                "max": 15,
                "step": 1,
                "default": 6
              },
              "ratios": [
                "16:9",
                "9:16",
                "21:9",
                "4:3",
                "3:4",
                "1:1",
                "adaptive"
              ],
              "defaultRatio": "16:9",
              "resolutions": [
                "480p",
                "720p"
              ],
              "defaultResolution": "720p",
              "generateAudio": {
                "supported": false,
                "default": false
              },
              "watermark": {
                "supported": false,
                "default": false
              },
              "operations": [
                "text_to_video",
                "image_to_video",
                "reference_to_video"
              ],
              "defaultOperation": "text_to_video"
            }
          },
          "seedance-2.0-fast": {
            "version": 1,
            "parameters": {
              "file_ids": {
                "type": "string",
                "label": "秘塔素材 ID"
              },
              "callback_url": {
                "type": "string",
                "label": "回调地址"
              },
              "generate_tail_frame": {
                "type": "boolean",
                "label": "提取尾帧",
                "default": false
              }
            },
            "video": {
              "references": {
                "promptMaxChars": 0,
                "minImages": 0,
                "maxImages": 9,
                "maxImageBytes": 31457280,
                "minImageWidth": 300,
                "minImageHeight": 300,
                "maxImageWidth": 5760,
                "maxImageHeight": 5760,
                "minImageAspect": 0.4,
                "maxImageAspect": 2.5,
                "maxVideos": 3,
                "maxVideoBytes": 52428800,
                "minVideoDurationSeconds": 2,
                "maxVideoDurationSeconds": 15,
                "maxVideoTotalDurationSeconds": 15,
                "minVideoWidth": 256,
                "minVideoHeight": 256,
                "maxVideoWidth": 5760,
                "maxVideoHeight": 5760,
                "minVideoAspect": 0.4,
                "maxVideoAspect": 2.5,
                "maxAudios": 3,
                "maxAudioBytes": 15728640,
                "minAudioDurationSeconds": 2,
                "maxAudioDurationSeconds": 15,
                "maxAudioTotalDurationSeconds": 15
              },
              "duration": {
                "selection": "range",
                "min": 4,
                "max": 15,
                "step": 1,
                "default": 6
              },
              "ratios": [
                "16:9",
                "9:16",
                "21:9",
                "4:3",
                "3:4",
                "1:1",
                "adaptive"
              ],
              "defaultRatio": "16:9",
              "resolutions": [
                "480p",
                "720p"
              ],
              "defaultResolution": "720p",
              "generateAudio": {
                "supported": false,
                "default": false
              },
              "watermark": {
                "supported": false,
                "default": false
              },
              "operations": [
                "text_to_video",
                "image_to_video",
                "reference_to_video"
              ],
              "defaultOperation": "text_to_video"
            }
          },
          "seedance-2.0": {
            "version": 1,
            "parameters": {
              "file_ids": {
                "type": "string",
                "label": "秘塔素材 ID"
              },
              "callback_url": {
                "type": "string",
                "label": "回调地址"
              },
              "generate_tail_frame": {
                "type": "boolean",
                "label": "提取尾帧",
                "default": false
              }
            },
            "video": {
              "references": {
                "promptMaxChars": 0,
                "minImages": 0,
                "maxImages": 9,
                "maxImageBytes": 31457280,
                "minImageWidth": 300,
                "minImageHeight": 300,
                "maxImageWidth": 5760,
                "maxImageHeight": 5760,
                "minImageAspect": 0.4,
                "maxImageAspect": 2.5,
                "maxVideos": 3,
                "maxVideoBytes": 52428800,
                "minVideoDurationSeconds": 2,
                "maxVideoDurationSeconds": 15,
                "maxVideoTotalDurationSeconds": 15,
                "minVideoWidth": 256,
                "minVideoHeight": 256,
                "maxVideoWidth": 5760,
                "maxVideoHeight": 5760,
                "minVideoAspect": 0.4,
                "maxVideoAspect": 2.5,
                "maxAudios": 3,
                "maxAudioBytes": 15728640,
                "minAudioDurationSeconds": 2,
                "maxAudioDurationSeconds": 15,
                "maxAudioTotalDurationSeconds": 15
              },
              "duration": {
                "selection": "range",
                "min": 4,
                "max": 15,
                "step": 1,
                "default": 6
              },
              "ratios": [
                "16:9",
                "9:16",
                "21:9",
                "4:3",
                "3:4",
                "1:1",
                "adaptive"
              ],
              "defaultRatio": "16:9",
              "resolutions": [
                "480p",
                "720p",
                "1080p",
                "4k"
              ],
              "defaultResolution": "720p",
              "generateAudio": {
                "supported": false,
                "default": false
              },
              "watermark": {
                "supported": false,
                "default": false
              },
              "operations": [
                "text_to_video",
                "image_to_video",
                "reference_to_video"
              ],
              "defaultOperation": "text_to_video"
            }
          },
          "seedance-2.5": {
            "version": 1,
            "parameters": {
              "file_ids": {
                "type": "string",
                "label": "秘塔素材 ID"
              },
              "callback_url": {
                "type": "string",
                "label": "回调地址"
              },
              "generate_tail_frame": {
                "type": "boolean",
                "label": "提取尾帧",
                "default": false
              }
            },
            "video": {
              "references": {
                "promptMaxChars": 0,
                "minImages": 0,
                "maxImages": 30,
                "maxImageBytes": 31457280,
                "minImageWidth": 300,
                "minImageHeight": 300,
                "maxImageWidth": 5760,
                "maxImageHeight": 5760,
                "minImageAspect": 0.4,
                "maxImageAspect": 2.5,
                "maxVideos": 10,
                "maxVideoBytes": 52428800,
                "minVideoDurationSeconds": 2,
                "maxVideoDurationSeconds": 15,
                "maxVideoTotalDurationSeconds": 30,
                "minVideoWidth": 256,
                "minVideoHeight": 256,
                "maxVideoWidth": 5760,
                "maxVideoHeight": 5760,
                "minVideoAspect": 0.4,
                "maxVideoAspect": 2.5,
                "maxAudios": 10,
                "maxAudioBytes": 15728640,
                "minAudioDurationSeconds": 2,
                "maxAudioDurationSeconds": 15,
                "maxAudioTotalDurationSeconds": 30
              },
              "duration": {
                "selection": "range",
                "min": 4,
                "max": 30,
                "step": 1,
                "default": 6
              },
              "ratios": [
                "16:9",
                "9:16",
                "21:9",
                "4:3",
                "3:4",
                "1:1",
                "adaptive"
              ],
              "defaultRatio": "16:9",
              "resolutions": [
                "480p",
                "720p",
                "1080p"
              ],
              "defaultResolution": "720p",
              "generateAudio": {
                "supported": false,
                "default": false
              },
              "watermark": {
                "supported": false,
                "default": false
              },
              "operations": [
                "text_to_video",
                "image_to_video",
                "reference_to_video",
                "audio_to_video"
              ],
              "defaultOperation": "text_to_video"
            }
          }
        },
        "create": {
          "method": "POST",
          "path": "/v2/video_generation",
          "contentType": "application/json",
          "headers": {
            "Idempotency-Key": {
              "$ref": "request.extra.idempotencyKey"
            }
          },
          "pathTemplate": {
            "$if": {
              "condition": {
                "$in": [
                  {
                    "$ref": "request.providerOptions.metaso-video.mode"
                  },
                  [
                    "regeneration",
                    "base_video"
                  ]
                ]
              },
              "then": "/v2/video_regeneration",
              "else": "/v2/video_generation"
            }
          },
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "source_task_id": {
              "$ref": "request.providerOptions.metaso-video.source_task_id"
            },
            "callback_url": {
              "$ref": "request.providerOptions.metaso-video.callback_url"
            },
            "content": {
              "$if": {
                "condition": {
                  "$ref": "request.providerOptions.metaso-video.source_task_id"
                },
                "else": {
                  "$concatArrays": [
                    [
                      {
                        "type": "text",
                        "text": {
                          "$ref": "request.prompt"
                        }
                      }
                    ],
                    {
                      "$map": {
                        "from": {
                          "$ref": "request.images"
                        },
                        "as": "media",
                        "in": {
                          "type": "image_url",
                          "image_url": {
                            "url": {
                              "$ref": "media.value"
                            }
                          },
                          "role": {
                            "$coalesce": [
                              {
                                "$ref": "media.role"
                              },
                              "reference_image"
                            ]
                          }
                        }
                      }
                    },
                    {
                      "$map": {
                        "from": {
                          "$ref": "request.audios"
                        },
                        "as": "media",
                        "in": {
                          "type": "audio_url",
                          "audio_url": {
                            "url": {
                              "$ref": "media.value"
                            }
                          },
                          "role": "reference_audio"
                        }
                      }
                    },
                    {
                      "$map": {
                        "from": {
                          "$ref": "request.videos"
                        },
                        "as": "media",
                        "in": {
                          "type": "video_url",
                          "video_url": {
                            "url": {
                              "$ref": "media.value"
                            }
                          },
                          "role": {
                            "$coalesce": [
                              {
                                "$ref": "media.role"
                              },
                              "reference_video"
                            ]
                          }
                        }
                      }
                    }
                  ]
                }
              }
            },
            "resolution": {
              "$if": {
                "condition": {
                  "$in": [
                    {
                      "$ref": "request.providerOptions.metaso-video.mode"
                    },
                    [
                      "regeneration",
                      "base_video"
                    ]
                  ]
                },
                "then": "2K",
                "else": {
                  "$ref": "request.resolution"
                }
              }
            },
            "duration": {
              "$if": {
                "condition": {
                  "$in": [
                    {
                      "$ref": "request.providerOptions.metaso-video.mode"
                    },
                    [
                      "regeneration",
                      "base_video"
                    ]
                  ]
                },
                "else": {
                  "$ref": "request.duration"
                }
              }
            },
            "ratio": {
              "$if": {
                "condition": {
                  "$in": [
                    {
                      "$ref": "request.providerOptions.metaso-video.mode"
                    },
                    [
                      "regeneration",
                      "base_video"
                    ]
                  ]
                },
                "else": {
                  "$ref": "request.aspectRatio"
                }
              }
            },
            "generate_audio": {
              "$if": {
                "condition": {
                  "$and": [
                    {
                      "$eq": [
                        {
                          "$ref": "request.model"
                        },
                        "MiniMax-H3"
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.providerOptions.metaso-video.mode"
                            },
                            "generation"
                          ]
                        },
                        "generation"
                      ]
                    }
                  ]
                },
                "then": {
                  "$ref": "request.generateAudio"
                }
              }
            },
            "fast_mode": {
              "$ref": "request.providerOptions.metaso-video.fast_mode"
            },
            "context_ir_enabled": {
              "$if": {
                "condition": {
                  "$in": [
                    {
                      "$ref": "request.providerOptions.metaso-video.context_ir_enabled"
                    },
                    [
                      "on",
                      "off"
                    ]
                  ]
                },
                "then": {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.metaso-video.context_ir_enabled"
                    },
                    "on"
                  ]
                }
              }
            },
            "aigc_watermark": {
              "$ref": "request.watermark"
            },
            "generate_tail_frame": {
              "$ref": "request.providerOptions.metaso-video.generate_tail_frame"
            },
            "model_parameters": {
              "$if": {
                "condition": {
                  "$eq": [
                    {
                      "$ref": "request.model"
                    },
                    "happywan"
                  ]
                },
                "then": {
                  "generate_audio": {
                    "$ref": "request.generateAudio"
                  },
                  "seed": {
                    "$ref": "request.providerOptions.metaso-video.seed"
                  },
                  "output_format": "mp4"
                }
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/v2/query/video_generation/{{taskId}}",
          "query": {
            "return_result_prompt": "true"
          }
        },
        "cancel": {
          "method": "DELETE",
          "path": "/v2/video_generation/{{taskId}}"
        },
        "response": {
          "taskIdPaths": [
            "task_id",
            "task.id"
          ],
          "statusPaths": [
            "task.status"
          ],
          "messagePaths": [
            "task.error.message",
            "task.error_message",
            "error.message"
          ],
          "videos": {
            "$ref": "response.task.content.url"
          },
          "usage": {
            "$ref": "response.task.usage"
          },
          "textPaths": [
            "task.result_prompt"
          ],
          "resultEphemeral": true
        }
      },
      {
        "id": "metaso-h3-image",
        "label": "秘塔图片",
        "capabilities": [
          "image"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://metaso.cn/api/minimax",
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "modelCapabilities": {
          "MiniMax-H3-Image": {
            "version": 1,
            "parameters": {
              "file_ids": {
                "type": "string",
                "label": "秘塔图片 ID"
              },
              "output_format": {
                "type": "select",
                "label": "输出格式",
                "choices": {
                  "jpeg": "JPEG",
                  "png": "PNG",
                  "webp": "WebP"
                },
                "default": "jpeg"
              },
              "output_compression": {
                "type": "integer",
                "label": "输出质量",
                "min": 0,
                "max": 100,
                "default": 95,
                "when": {
                  "output_format": [
                    "jpeg",
                    "webp"
                  ]
                }
              },
              "enhance_prompt": {
                "type": "boolean",
                "label": "提示词增强",
                "default": true
              }
            },
            "image": {
              "references": {
                "promptMaxChars": 2000,
                "maxImages": 3,
                "maxImageBytes": 31457280,
                "maskSupported": false
              },
              "size": {
                "parameter": "size",
                "values": [
                  "2560x1440",
                  "1024x1024",
                  "2048x2048",
                  "4096x4096",
                  "1376x768",
                  "2720x1536",
                  "5472x3072",
                  "768x1376",
                  "1536x2720",
                  "3072x5472",
                  "1184x896",
                  "2368x1760",
                  "4736x3552",
                  "896x1184",
                  "1760x2368",
                  "3552x4736",
                  "1248x832",
                  "2496x1664",
                  "5024x3360",
                  "832x1248",
                  "1664x2496",
                  "3360x5024",
                  "1568x672",
                  "3136x1344",
                  "6272x2688",
                  "1728x576",
                  "3552x1184",
                  "7104x2368",
                  "576x1728",
                  "1184x3552",
                  "2368x7104"
                ],
                "allowCustom": true,
                "default": "2560x1440",
                "maxPixels": 20000000
              },
              "quality": {
                "supported": false,
                "values": [],
                "default": "auto"
              },
              "transparentBackground": {
                "supported": false,
                "default": false
              },
              "responseFormat": {
                "supported": false
              },
              "outputFormat": {
                "supported": true
              },
              "maxOutputs": 1
            }
          }
        },
        "create": {
          "method": "POST",
          "path": "/v2/image_generation",
          "contentType": "application/json",
          "headers": {
            "Idempotency-Key": {
              "$ref": "request.extra.idempotencyKey"
            }
          },
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "prompt": {
              "$ref": "request.prompt"
            },
            "size": {
              "$ref": "request.aspectRatio"
            },
            "images": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$ref": "request.images"
                  },
                  "as": "media",
                  "in": {
                    "image_url": {
                      "$ref": "media.value"
                    }
                  }
                }
              }
            },
            "output_format": {
              "$ref": "request.providerOptions.metaso-h3-image.output_format"
            },
            "output_compression": {
              "$ref": "request.providerOptions.metaso-h3-image.output_compression"
            },
            "enhance_prompt": {
              "$ref": "request.providerOptions.metaso-h3-image.enhance_prompt"
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/v2/query/image_generation/{{taskId}}"
        },
        "response": {
          "taskIdPaths": [
            "task_id",
            "task.id"
          ],
          "statusPaths": [
            "task.status"
          ],
          "messagePaths": [
            "task.error_message",
            "task.error.message",
            "error.message"
          ],
          "images": {
            "$ref": "response.task.content.url"
          },
          "textPaths": [
            "task.enhanced_prompt"
          ],
          "usage": {
            "seed": {
              "$ref": "response.task.seed"
            },
            "fileId": {
              "$ref": "response.task.content.file_id"
            },
            "filename": {
              "$ref": "response.task.content.filename"
            }
          },
          "resultEphemeral": true
        }
      },
      {
        "id": "metaso-h3-ir",
        "label": "秘塔 H3 提示词增强",
        "capabilities": [
          "text"
        ],
        "scopes": [
          "user.custom-channel",
          "canvas",
          "creation"
        ],
        "baseUrl": "https://metaso.cn/api/minimax",
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "create": {
          "method": "POST",
          "path": "/v2/h3_context_ir",
          "contentType": "application/json",
          "headers": {
            "Idempotency-Key": {
              "$ref": "request.extra.idempotencyKey"
            }
          },
          "body": {
            "model": "MiniMax-H3",
            "callback_url": {
              "$ref": "request.providerOptions.metaso-h3-ir.callback_url"
            },
            "duration": {
              "$ref": "request.duration"
            },
            "ratio": {
              "$ref": "request.aspectRatio"
            },
            "content": {
              "$concatArrays": [
                [
                  {
                    "type": "text",
                    "text": {
                      "$ref": "request.prompt"
                    }
                  }
                ],
                {
                  "$map": {
                    "from": {
                      "$ref": "request.images"
                    },
                    "as": "media",
                    "in": {
                      "type": "image_url",
                      "image_url": {
                        "url": {
                          "$ref": "media.value"
                        }
                      },
                      "role": {
                        "$coalesce": [
                          {
                            "$ref": "media.role"
                          },
                          "reference_image"
                        ]
                      }
                    }
                  }
                },
                {
                  "$map": {
                    "from": {
                      "$ref": "request.videos"
                    },
                    "as": "media",
                    "in": {
                      "type": "video_url",
                      "video_url": {
                        "url": {
                          "$ref": "media.value"
                        }
                      },
                      "role": "reference_video"
                    }
                  }
                },
                {
                  "$map": {
                    "from": {
                      "$ref": "request.audios"
                    },
                    "as": "media",
                    "in": {
                      "type": "audio_url",
                      "audio_url": {
                        "url": {
                          "$ref": "media.value"
                        }
                      },
                      "role": "reference_audio"
                    }
                  }
                }
              ]
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/v2/query/video_generation/{{taskId}}"
        },
        "response": {
          "taskIdPaths": [
            "task_id",
            "task.id"
          ],
          "statusPaths": [
            "task.status"
          ],
          "messagePaths": [
            "task.error.message",
            "error.message"
          ],
          "textPaths": [
            "task.content.prompt"
          ],
          "usage": {
            "$ref": "response.task.usage"
          }
        }
      },
      {
        "id": "minimax-video",
        "label": "MiniMax V2 通用视频",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://api.minimax.io",
        "requiresPublicMediaUrls": false,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "MiniMax/Hailuo 视频模型 ID。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "content[type=text].text",
            "description": "仅写入 text content block，避免与顶层 prompt 重复。"
          },
          {
            "name": "images",
            "type": "media[]",
            "mapping": "content[type=image_url]",
            "description": "保留 first_frame、last_frame、reference_image 等 role。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "mapping": "content[type=video_url]",
            "description": "映射为 reference_video。"
          },
          {
            "name": "audios",
            "type": "media[]",
            "mapping": "content[type=audio_url]",
            "description": "映射为 reference_audio/reference_voice。"
          },
          {
            "name": "duration",
            "type": "integer",
            "required": true,
            "values": [
              "4",
              "5",
              "6",
              "7",
              "8",
              "9",
              "10",
              "11",
              "12",
              "13",
              "14",
              "15"
            ],
            "mapping": "duration",
            "description": "4-15 秒。"
          },
          {
            "name": "resolution",
            "type": "string",
            "mapping": "resolution",
            "description": "如 768P、1080P、2K；按模型能力限制。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "mapping": "ratio",
            "description": "首尾帧模式自动使用 adaptive；其他模式使用用户比例。"
          },
          {
            "name": "watermark",
            "type": "boolean",
            "mapping": "aigc_watermark",
            "description": "AIGC 水印。"
          },
          {
            "name": "generateAudio",
            "type": "boolean",
            "mapping": "generate_audio",
            "description": "模型支持时生成音频。"
          },
          {
            "name": "seed",
            "type": "integer",
            "mapping": "seed",
            "description": "providerOptions.minimax-video.seed。"
          },
          {
            "name": "prompt_optimizer",
            "type": "boolean",
            "mapping": "prompt_optimizer",
            "description": "providerOptions.minimax-video.prompt_optimizer。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$ref": "request.images"
                  }
                },
                9
              ]
            },
            "message": "MiniMax H3 最多支持 9 张图片"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$ref": "request.videos"
                  }
                },
                3
              ]
            },
            "message": "MiniMax H3 最多支持 3 个参考视频"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$ref": "request.audios"
                  }
                },
                3
              ]
            },
            "message": "MiniMax H3 最多支持 3 个参考音频"
          },
          {
            "assert": {
              "$and": [
                {
                  "$gte": [
                    {
                      "$ref": "request.duration"
                    },
                    4
                  ]
                },
                {
                  "$lte": [
                    {
                      "$ref": "request.duration"
                    },
                    15
                  ]
                }
              ]
            },
            "message": "MiniMax H3 duration 必须在 4-15 秒之间"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$filter": {
                      "from": {
                        "$ref": "request.images"
                      },
                      "as": "image",
                      "where": {
                        "$eq": [
                          {
                            "$ref": "image.role"
                          },
                          "first_frame"
                        ]
                      }
                    }
                  }
                },
                1
              ]
            },
            "message": "MiniMax H3 最多只能有一个首帧"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$filter": {
                      "from": {
                        "$ref": "request.images"
                      },
                      "as": "image",
                      "where": {
                        "$eq": [
                          {
                            "$ref": "image.role"
                          },
                          "last_frame"
                        ]
                      }
                    }
                  }
                },
                1
              ]
            },
            "message": "MiniMax H3 最多只能有一个尾帧"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$len": {
                        "$filter": {
                          "from": {
                            "$ref": "request.images"
                          },
                          "as": "image",
                          "where": {
                            "$eq": [
                              {
                                "$ref": "image.role"
                              },
                              "last_frame"
                            ]
                          }
                        }
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$filter": {
                          "from": {
                            "$ref": "request.images"
                          },
                          "as": "image",
                          "where": {
                            "$eq": [
                              {
                                "$ref": "image.role"
                              },
                              "first_frame"
                            ]
                          }
                        }
                      }
                    },
                    1
                  ]
                }
              ]
            },
            "message": "MiniMax H3 使用尾帧时必须同时提供首帧"
          },
          {
            "assert": {
              "$not": {
                "$and": [
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$filter": {
                            "from": {
                              "$ref": "request.images"
                            },
                            "as": "image",
                            "where": {
                              "$in": [
                                {
                                  "$ref": "image.role"
                                },
                                [
                                  "first_frame",
                                  "last_frame"
                                ]
                              ]
                            }
                          }
                        }
                      },
                      0
                    ]
                  },
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$filter": {
                            "from": {
                              "$ref": "request.images"
                            },
                            "as": "image",
                            "where": {
                              "$in": [
                                {
                                  "$ref": "image.role"
                                },
                                [
                                  "reference_image",
                                  "subject_reference",
                                  "style_reference"
                                ]
                              ]
                            }
                          }
                        }
                      },
                      0
                    ]
                  }
                ]
              }
            },
            "message": "MiniMax H3 首尾帧模式不能混入普通角色或风格参考图"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/v2/video_generation",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "content": {
              "$concatArrays": [
                [
                  {
                    "type": "text",
                    "text": {
                      "$ref": "request.prompt"
                    }
                  }
                ],
                {
                  "$map": {
                    "from": {
                      "$sortByOrder": {
                        "$ref": "request.images"
                      }
                    },
                    "as": "media",
                    "in": {
                      "type": "image_url",
                      "image_url": {
                        "url": {
                          "$ref": "media.value"
                        }
                      },
                      "role": {
                        "$coalesce": [
                          {
                            "$ref": "media.role"
                          },
                          "reference_image"
                        ]
                      }
                    }
                  }
                },
                {
                  "$map": {
                    "from": {
                      "$sortByOrder": {
                        "$ref": "request.videos"
                      }
                    },
                    "as": "media",
                    "in": {
                      "type": "video_url",
                      "video_url": {
                        "url": {
                          "$ref": "media.value"
                        }
                      },
                      "role": {
                        "$coalesce": [
                          {
                            "$ref": "media.role"
                          },
                          "reference_video"
                        ]
                      }
                    }
                  }
                },
                {
                  "$map": {
                    "from": {
                      "$sortByOrder": {
                        "$ref": "request.audios"
                      }
                    },
                    "as": "media",
                    "in": {
                      "type": "audio_url",
                      "audio_url": {
                        "url": {
                          "$ref": "media.value"
                        }
                      },
                      "role": {
                        "$coalesce": [
                          {
                            "$ref": "media.role"
                          },
                          "reference_audio"
                        ]
                      }
                    }
                  }
                }
              ]
            },
            "duration": {
              "$ref": "request.duration"
            },
            "resolution": {
              "$coalesce": [
                {
                  "$ref": "request.resolution"
                },
                "768P"
              ]
            },
            "ratio": {
              "$if": {
                "condition": {
                  "$gt": [
                    {
                      "$len": {
                        "$filter": {
                          "from": {
                            "$ref": "request.images"
                          },
                          "as": "image",
                          "where": {
                            "$in": [
                              {
                                "$ref": "image.role"
                              },
                              [
                                "first_frame",
                                "last_frame"
                              ]
                            ]
                          }
                        }
                      }
                    },
                    0
                  ]
                },
                "then": "adaptive",
                "else": {
                  "$coalesce": [
                    {
                      "$ref": "request.aspectRatio"
                    },
                    "16:9"
                  ]
                }
              }
            },
            "aigc_watermark": {
              "$ref": "request.watermark"
            },
            "generate_audio": {
              "$ref": "request.generateAudio"
            },
            "seed": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.minimax-video.seed"
              }
            },
            "prompt_optimizer": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.minimax-video.prompt_optimizer"
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/v2/query/video_generation/{{taskId}}"
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.task.id"
              },
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "response.id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$coalesce": [
              {
                "$ref": "response.task.status"
              },
              {
                "$ref": "response.status"
              },
              "pending"
            ]
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.task.message"
              },
              {
                "$ref": "response.base_resp.status_msg"
              },
              {
                "$ref": "response.message"
              },
              {
                "$ref": "response.error.message"
              }
            ]
          },
          "videos": {
            "$coalesce": [
              {
                "$ref": "response.task.content.url"
              },
              {
                "$ref": "response.content.url"
              },
              {
                "$ref": "response.video_url"
              },
              {
                "$ref": "response.file.url"
              }
            ]
          },
          "errorPaths": [
            "base_resp.status_code",
            "error.code"
          ],
          "resultEphemeral": true
        }
      }
    ]
  }
}
```
<!-- VETRA_PLUGIN_MANIFEST_END -->
