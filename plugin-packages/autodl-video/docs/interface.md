# 请求与响应

连接测试读取 `GET /health` 和 `GET /v1/capabilities`。生成时使用 `POST /v1/videos`，每个提交尝试使用独立的 `Idempotency-Key`。网关启用鉴权时，创建、查询和下载均使用 Bearer 密钥。每次请求生成一个视频，时长为 5 到 15 秒的整数。

文生视频使用 `t2va`。首尾帧根据实际绑定的图片使用 `i2va`、`l2va` 或 `fl2va`。全能参考使用 `ref2va`，至少需要一张图片或一段视频，可附加音频。最多 9 张图、3 段视频、3 段音频，合计最多 12 个文件。素材按类型和上传顺序编号。`@音频1` 指向第一段独立音频，网关将启用的视频原声排在独立音频之前。

使用响应中的 `id` 查询 `GET /v1/videos/{id}`。`queued`、`processing`、`running` 等待后续查询，`failed`、`cancelled` 返回错误。`completed` 时从同一渠道的 `/v1/videos/{id}/content` 下载 MP4。已有任务 ID 的恢复操作直接查询原任务。

[网关作者的接口说明](https://github.com/jialinhe52-boop/YiJian-Manhua-MiniMax-H3/blob/30faddd866b269c5fcbf6e3d755b3742b7082a3b/docs/API.md)

<!-- VETRA_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "vetra.plugin/v2",
  "id": "autodl-video",
  "name": "AutoDL",
  "author": "Vetra",
  "version": "1.0.0",
  "description": "MiniMax H3 Manhua Cloud 1.3 · 文生视频、首尾帧和全能参考",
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
        "label": "H3 API Key（可选）",
        "required": false
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "autodl-video",
        "label": "AutoDL",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "user.custom-channel",
          "creation",
          "canvas"
        ],
        "auth": {
          "type": "none"
        },
        "mediaTransport": {
          "image": "inline",
          "video": "inline",
          "audio": "inline"
        },
        "modelCapabilities": {
          "minimax-h3-cloud": {
            "version": 1,
            "parameters": {
              "accepted_terms": {
                "type": "boolean",
                "label": "我已阅读并同意 MiniMax H3 使用条款",
                "default": false
              },
              "prompt_mode": {
                "type": "select",
                "label": "提示词模式",
                "choices": {
                  "jimeng": "即梦",
                  "structured": "结构化",
                  "raw": "原文"
                },
                "default": "jimeng"
              },
              "style": {
                "type": "string",
                "label": "视觉风格",
                "default": "manhua"
              },
              "seed": {
                "type": "integer",
                "label": "随机种子（-1 随机）",
                "min": -1,
                "max": 2147483647,
                "default": -1
              }
            },
            "video": {
              "operations": [
                "text_to_video",
                "reference_to_video",
                "image_to_video"
              ],
              "defaultOperation": "text_to_video",
              "endFrame": true,
              "lastFrameOnly": true,
              "mixedFrameReferences": false,
              "videoSoundtrack": true,
              "maxReferenceFiles": 12,
              "references": {
                "promptMaxChars": 16000,
                "minImages": 0,
                "maxImages": 9,
                "maxImageBytes": 26214400,
                "maxVideos": 3,
                "maxVideoBytes": 262144000,
                "maxAudios": 3,
                "maxAudioBytes": 104857600
              },
              "duration": {
                "selection": "range",
                "min": 5,
                "max": 15,
                "step": 1,
                "default": 5
              },
              "ratios": [
                "9:16",
                "16:9",
                "1:1",
                "3:4",
                "4:3"
              ],
              "defaultRatio": "9:16",
              "resolutions": [
                "480p",
                "608p",
                "736p"
              ],
              "defaultResolution": "480p",
              "generateAudio": {
                "supported": false,
                "default": false
              },
              "watermark": {
                "supported": false,
                "default": false
              }
            }
          }
        },
        "create": {
          "method": "POST",
          "path": "/v1/videos",
          "contentType": "application/json",
          "headers": {
            "Idempotency-Key": {
              "$ref": "request.extra.idempotencyKey"
            }
          },
          "body": {
            "prompt": {
              "$ref": "request.prompt"
            },
            "duration": {
              "$ref": "request.duration"
            },
            "aspect_ratio": {
              "$ref": "request.aspectRatio"
            },
            "preset": {
              "$ref": "request.extra.preset"
            },
            "generation_mode": {
              "$ref": "request.extra.generation_mode"
            },
            "accepted_terms": {
              "$ref": "request.providerOptions.autodl-video.accepted_terms"
            },
            "prompt_mode": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.autodl-video.prompt_mode"
              }
            },
            "style": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.autodl-video.style"
              }
            },
            "seed": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.autodl-video.seed"
              }
            },
            "first_frame": {
              "$omitEmpty": {
                "$ref": "request.extra.first_frame"
              }
            },
            "last_frame": {
              "$omitEmpty": {
                "$ref": "request.extra.last_frame"
              }
            },
            "reference_images": {
              "$omitEmpty": {
                "$ref": "request.extra.reference_images"
              }
            },
            "reference_videos": {
              "$omitEmpty": {
                "$ref": "request.extra.reference_videos"
              }
            },
            "reference_audios": {
              "$omitEmpty": {
                "$ref": "request.extra.reference_audios"
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/v1/videos/{{taskId}}"
        },
        "cancel": {
          "method": "DELETE",
          "path": "/v1/videos/{{taskId}}"
        },
        "result": {
          "method": "GET",
          "path": "/v1/videos/{{taskId}}/content",
          "headers": {
            "Accept": "video/mp4"
          }
        },
        "response": {
          "taskIdPaths": [
            "id"
          ],
          "statusPaths": [
            "status"
          ],
          "messagePaths": [
            "error"
          ],
          "resultKind": "video",
          "resultEphemeral": true
        }
      }
    ]
  }
}
```
<!-- VETRA_PLUGIN_MANIFEST_END -->
