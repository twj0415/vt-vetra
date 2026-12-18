/** 应用内展示用的中文摘要。发布流程继续使用仓库根目录的 CHANGELOG.md。 */
export const appChangelogZh: { version: string; changes: string[] }[] = [
    { version: "v0.1.2", changes: [
        "创作页和画布支持切换文生视频、全能参考和首尾帧模式，新增优云智算 ComfyUI 与 AutoDL 视频协议。",
        "整理画布可按连线排列参考素材和生成结果。助手支持预览 PDF 附件、批量修改节点正文和提示词。",
        "修复助手首次发送消息时的会话错误和部分图片格式识别问题，降低任务中断后重复提交的风险。",
    ] },
    { version: "v1.0.0", changes: ["Vetra 桌面端首次发布。"] },
    { version: "v0.1.1", changes: [
        "重新构建 Windows x64 安装版与免安装便携版，并更新两份 SHA-256 校验文件。",
        "已安装 v0.1.0 的用户可在应用内检查并安装此版本。便携版可下载新版 ZIP 后解压使用。",
    ] },
];
