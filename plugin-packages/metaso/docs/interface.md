# 秘塔视频接口字段

秘塔渠道地址为 `https://metaso.cn/api/minimax`。MiniMax-H3、HappyWan 和 Seedance 共用 `metaso-video`，通过 `model` 字段区分。每个模型的生成规格、素材限制和可选参数由 `modelCapabilities` 声明。

## 创建与查询

- 以 Bearer API Key 调用 `POST /v2/video_generation` 创建视频任务，以 `GET /v2/query/video_generation/{taskId}` 查询状态与结果。
- `content` 包含提示词和带角色的图片、视频或音频。可使用素材 URL、本地素材或同账号的秘塔素材 ID。多个素材 ID 用逗号分隔，也可写为 `image:123,video:456,audio:789` 或 `first_frame:123,last_frame:456`。
- H3 可以提取尾帧。`POST /v2/video_regeneration` 支持按原任务 ID 或源视频升级至 2K。按任务 ID 升级需要同账号七天内成功的 768P 任务，时长最多 15 秒。
- 视频任务可通过 `DELETE /v2/video_generation/{taskId}` 取消。可选回调地址须使用公网 HTTPS，宿主仍会查询结果。

## 响应映射

创建结果通过 `task_id` 或 `task.id` 返回任务 ID。查询响应通过 `task.status` 返回状态，成功时从 `task.content.url` 返回临时视频地址，由宿主下载保存。查询结果还可返回 `task.result_prompt` 和 `task.usage`。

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
  "description": "秘塔视频支持 MiniMax-H3、HappyWan 和 Seedance。",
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
      }
    ]
  }
}
```
<!-- VETRA_PLUGIN_MANIFEST_END -->
