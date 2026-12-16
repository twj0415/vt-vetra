/** 应用内展示用的中文摘要。发布流程继续使用仓库根目录的 CHANGELOG.md。 */
export const appChangelogZh: { version: string; changes: string[] }[] = [
    { version: "v1.0.0", changes: ["Vetra 桌面端首次发布。"] },
    { version: "v0.1.1", changes: [
        "重新构建 Windows x64 安装版与免安装便携版，并更新两份 SHA-256 校验文件。",
        "已安装 v0.1.0 的用户可在应用内检查并安装此版本。便携版可下载新版 ZIP 后解压使用。",
    ] },
];
