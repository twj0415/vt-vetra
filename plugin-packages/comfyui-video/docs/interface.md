# 工作流与响应

宿主从 `/object_info` 核对节点及权重，通过 `/upload/image` 分别上传图片、视频和音频。首尾帧和纯文本使用 FL2VA，全能参考使用 Ref2VA。参考图最多 9 张，参考视频和独立音频各最多 3 段，每类累计最长 15 秒，合计最多 12 个文件。参考视频按 24 fps 读取，模型按生成帧数截取。视频原声先于独立音频编号。提示词可使用 `@图片1`、`@视频1`、`@音频1`。

`POST /prompt` 的响应包含 `prompt_id`。宿主根据该标识查询 `/history/{prompt_id}`，完成后从同一服务的 `/view` 下载 MP4。断线恢复按已有任务标识查询。工作流按 24 fps 向上对齐至 17n+5 帧，5 秒输出约 5.17 秒。

`GET /queue` 按 `prompt_id` 区分排队和执行。前方任务数包含执行中的任务，待执行项按优先级及任务编号排序。执行期间通过同源 `/ws` 接收当前任务的采样步数、解码和合成阶段。百分比仅表示采样进度。代理需支持 WebSocket 升级，连接中断后宿主会重连并继续查询历史。

取消时先用 `GET /api/jobs/{prompt_id}` 核对任务，再对仍在排队或执行的任务调用 `POST /api/jobs/{prompt_id}/cancel`，随后复查。排队任务移除后可能查不到历史，须同时取得明确的取消回执。服务缺少单任务取消接口或结果无法核实时显示「取消待确认」。

<!-- VETRA_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "vetra.plugin/v2",
  "id": "comfyui-video",
  "name": "优云智算 ComfyUI",
  "author": "Vetra",
  "version": "1.0.2",
  "description": "自建算力 · MiniMax H3 INT8 文生视频、全能参考和首尾帧",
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
        "label": "API Key（可选）",
        "required": false
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "comfyui-video",
        "label": "优云智算 ComfyUI",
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
          "minimax-h3-int8": {
            "version": 1,
            "parameters": {
              "steps": {
                "type": "integer",
                "label": "采样步数",
                "min": 1,
                "max": 60,
                "default": 20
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
                "image_to_video",
                "audio_to_video"
              ],
              "defaultOperation": "text_to_video",
              "endFrame": true,
              "lastFrameOnly": true,
              "mixedFrameReferences": false,
              "videoSoundtrack": true,
              "maxReferenceFiles": 12,
              "references": {
                "promptMaxChars": 0,
                "minImages": 0,
                "maxImages": 9,
                "maxImageBytes": 31457280,
                "maxVideos": 3,
                "maxVideoBytes": 104857600,
                "minVideoDurationSeconds": 2,
                "maxVideoDurationSeconds": 15,
                "maxVideoTotalDurationSeconds": 15,
                "maxAudios": 3,
                "maxAudioBytes": 31457280,
                "minAudioDurationSeconds": 2,
                "maxAudioDurationSeconds": 15,
                "maxAudioTotalDurationSeconds": 15
              },
              "duration": {
                "selection": "range",
                "min": 4,
                "max": 15,
                "step": 1,
                "default": 5
              },
              "ratios": [
                "16:9",
                "9:16",
                "1:1",
                "4:3",
                "3:4",
                "21:9"
              ],
              "defaultRatio": "16:9",
              "resolutions": [
                "480p",
                "768p"
              ],
              "defaultResolution": "480p",
              "generateAudio": {
                "supported": true,
                "default": true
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
          "path": "/prompt",
          "fields": {
            "prompt": "request.extra.graph"
          }
        },
        "poll": {
          "method": "GET",
          "path": "/history/{{taskId}}"
        },
        "cancel": {
          "method": "POST",
          "path": "/api/jobs/{{taskId}}/cancel"
        },
        "response": {
          "taskIdPaths": [
            "prompt_id"
          ],
          "statusPaths": [
            "status.status_str"
          ],
          "resultPaths": [
            "outputs"
          ],
          "resultKind": "video",
          "resultEphemeral": true
        }
      }
    ],
    "workflows": [
      {
        "id": "minimax-h3-int8",
        "providerId": "comfyui-video",
        "label": "MiniMax H3 · INT8",
        "capability": "video",
        "defaults": {
          "graph": "minimax-h3-v11",
          "frames": "H3/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
          "references": "H3/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
          "clip": "qwen/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
          "videoVae": "H3/minimax_h3_video_vae_fp16.safetensors",
          "audioVae": "H3/minimax_h3_audio_vae_fp32.safetensors"
        }
      }
    ]
  }
}
```
<!-- VETRA_PLUGIN_MANIFEST_END -->
