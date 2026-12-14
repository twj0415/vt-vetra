# Vetra 本地桌面开发与验收

桌面入口为 `desktop/src-tauri`。Rust 管理窗口、原生文件操作、更新和 Go sidecar 生命周期；React 通过统一桌面适配层调用，业务 API、SQLite、资源、任务和助手继续由 Go 管理。当前桌面验收平台为 Windows x64。

## 数据与运行边界

正式桌面应用的名称为 Vetra，Tauri 标识为 `app.vetra.desktop`。Rust 将配置根交给 Go，Go 解析实际工作区位置，并把该位置交给助手宿主。前端通过桌面桥拿到 UI 会话，通过浏览器密钥存储读写浏览器端的凭据。助手的新会话由 Durable 执行，旧 JSONL 会话可读历史，发送新消息会开启带交接记录的 Durable 会话。

| 用途 | Windows 默认位置或覆盖来源 | 管理方 |
| --- | --- | --- |
| 安装文件及随包助手 | `%LOCALAPPDATA%\Programs\vetra`，覆盖安装沿用 HKCU 卸载项登记的 `InstallLocation`。`agent-host/runtime/node.exe` 随安装包提供 | 安装器安装、修复和卸载 |
| 配置根与工作区位置 | `%APPDATA%\vetra`，Go 读取此处的 `storage-location.json`，工作区默认就在配置根，可在应用设置中迁移 | Go 校验、迁移及记录位置 |
| 数据库、设置和媒体 | 实际工作区中的 `vetra.db`、`.settings-key` 和 `resources/` | Go 管理持久化及资源引用 |
| 插件 | 实际工作区中的 `plugin-packages/`，注册表存于 SQLite。`plugin_registry.json` 供旧工作区导入 | Go 管理包和注册表 |
| 助手 | 实际工作区中的 `sessions/`、`workspace/`、`pi-agent/`。Go 通过 `VETRA_AGENT_DATA_DIR` 传入工作区位置 | Go 启动宿主，宿主管理会话与历史 |
| 本机客户端发现 | Windows 用户目录中的 `.vetra/runtime/`，按工作区定位。CLI 可通过 `VETRA_DATA_DIR` 选择工作区 | Go 更新发现记录 |
| WebView | `%LOCALAPPDATA%\app.vetra.desktop\webview`，包含 IndexedDB 浏览器数据和密钥 | Tauri 指定 profile，前端管理浏览器端数据 |
| 媒体分段下载 | 实际工作区中的 `cache/artifact-downloads/` | Go 任务交付管理临时文件 |
| 更新工件及日志 | `%LOCALAPPDATA%\app.vetra.desktop\updates`，含 `update.log` | Rust 管理更新、工件和日志 |
| 安装日志与回滚 | 安装器日志位于 `%LOCALAPPDATA%\vetra\Installer`。回滚备份在安装目录旁的 `.vetra-rollback-*` | 安装器留存，Rust 枚举和恢复有效备份 |
| 本地开发 | `desktop/start-dev.cmd` 使用 `.local/desktop-dev/` 下的 `workspace/`、`webview/` 和 `storage-targets/` | 开发者按测试需要清理 |

安装和应用卸载保留工作区与 WebView profile。覆盖安装验收应同时检查旧数据与设置、资源读取、插件、快捷方式以及回滚备份。

测试使用构建时启用的 `workspace-fixture`，在 `desktop/src-tauri/target` 下创建隔离工作区和 profile。正式版不接收夹具的目录覆盖参数。不要通过启动正式版代替隔离验收。

窗口专用夹具使用 `desktop/build-window-fixture.ps1` 和 `tauri.window-fixture.conf.json`，使用独立的应用标识。

## 启动桌面开发版

### 准备开发环境

在 Windows x64 上首次配置以下工具。

| 工具 | 安装要求 |
| --- | --- |
| WebView2 | 安装 Microsoft Edge WebView2 Runtime。[下载](https://developer.microsoft.com/microsoft-edge/webview2/#download-section) |
| Node.js | 安装 Node.js 24，确认 `node --version`。[下载](https://nodejs.org/en/download) |
| Go | 安装 Go 1.25 或更新版，确认 `go version`。[下载](https://go.dev/dl/) |
| Rust | 用 rustup 安装 MSVC 工具链，确认 `cargo --version`。项目版本由 `desktop/src-tauri/rust-toolchain.toml` 固定。[安装说明](https://rustup.rs/) |
| Visual Studio | 安装 Visual Studio 2022 17.1 或更新版的「使用 C++ 的桌面开发」工作负载，包含 x64 编译器和 Windows SDK。[Build Tools 下载](https://visualstudio.microsoft.com/downloads/#build-tools-for-visual-studio) |
| MSYS2 | 安装 MSYS2，打开其 UCRT64 终端，执行下方命令安装 Go CGO 所需的 GCC 和 binutils。[安装说明](https://www.msys2.org/) |
| Bun | 运行下方的 WinGet 命令安装。没有 WinGet 时，按官方说明安装。[Bun 安装说明](https://bun.com/docs/installation) |

使用 WinGet 时，可在 CMD 中按缺项运行以下命令。

```cmd
winget install --id GoLang.Go --exact --source winget
winget install --id Rustlang.Rustup --exact --source winget
winget install --id MSYS2.MSYS2 --exact --source winget
```

安装 MSYS2 后，在 MSYS2 UCRT64 终端补齐编译器和链接器。

```bash
pacman -S --needed mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-binutils
```

可在 CMD 中单独安装 Bun。

```cmd
winget install --id Oven-sh.Bun --exact --source winget --scope user
```

**工具安装或更新完成后，请关闭当前终端并重新打开，让 PATH 生效。** 用 `bun --version` 检查 Bun。Bun 装在自定义目录时，可设置 `BUN_INSTALL` 指向包含 `bin\bun.exe` 的安装根目录。

#### 自定义安装和便携工具

启动器会合并当前会话和 Windows 保存的用户、系统 PATH，使用 Visual Studio Installer 的登记定位 MSVC。MSYS2 装在其他目录时，可设置 `MSYS2_ROOT` 为安装根目录。已有 `MSYSTEM_PREFIX` 时，可用它指定 UCRT64 目录。独立安装的 x64 MinGW-w64 GCC 可通过 `CC` 指定 `gcc.exe` 的绝对路径。检查会确认它使用 UCRT、同目录的 `ld.exe` 为 binutils 2.37 或更新版，并尝试链接一个测试程序。若 GCC 在含中文等非 ASCII 字符的安装路径下无法链接，将 GCC 放到只含 ASCII 字符的目录并更新 `CC`。

便携工具可以在仓库内被 Git 忽略的 `.local/desktop-dev.psd1` 中指定。配置只对启动进程及其子进程生效。按实际目录填写所需的项。配置中含中文等非 ASCII 字符时，保存为带 BOM 的 UTF-8，以便 Windows PowerShell 5.1 读取。

```powershell
@{
    Path = @('D:\tools\node', 'D:\tools\go\bin', 'D:\tools\cargo\bin')
    GOROOT = 'D:\tools\go'
    CARGO_HOME = 'D:\tools\cargo'
    RUSTUP_HOME = 'D:\tools\rustup'
    CC = 'D:\tools\mingw64\bin\gcc.exe'
}
```

使用便携 MSVC 和 Windows SDK 时，在 `Path` 中加入 x64 MSVC 和 SDK 的 `bin` 目录，并提供 `VSCMD_ARG_TGT_ARCH = 'x64'`、`WindowsSdkDir`、`INCLUDE` 和 `LIB`。已有 x64 Visual Studio 开发环境可直接继承。

### 从仓库根目录运行

安装 Bun 和其他开发工具后，重新打开 CMD。在仓库根目录运行以下命令。

```cmd
.\desktop\start-dev.cmd -CheckOnly -Verbose
.\desktop\start-dev.cmd
```

启动器在构建前初始化 Visual Studio x64 环境并检查 CGO，默认检查系统盘的 `msys64\ucrt64\bin`。

工具缺失或不可用时，脚本用红色列出对应工具，用黄色提示安装后关闭并重新打开 CMD。只检查工具并查看检测详情可运行 `.\desktop\start-dev.cmd -CheckOnly -Verbose`。

脚本准备依赖，在开发目录内生成官方协议插件，并打开原生窗口。Vite 使用 `127.0.0.1:1420`，前端保存后热更新，Go 或 Rust 源码保存后会重新构建。关闭桌面窗口或按 `Ctrl+C` 结束会话。

需要随包 FFmpeg 和 FFprobe 时，用 `.\desktop\start-dev.cmd -WithMedia` 下载并校验媒体工具，或用 `-MediaArchive "归档完整路径"` 指定已有的 FFmpeg 8.0.1 归档。普通启动会复用此开发工作区已经准备好的媒体工具。

## 桌面构建与验证

隔离工作区冒烟和随包运行时检查见[桌面夹具与随包运行时验证](desktop-release.md#桌面夹具与随包运行时验证)。发行包的构建、签名和安装验收见[桌面构建与发布](desktop-release.md)。

## 前端与后端联调

前端统一通过 `services/api/request.ts` 的 `http` 发出业务请求。Tauri 通过私有桥提供 Go sidecar 的动态地址、宿主能力和会话凭据。原生窗口使用 hash 路由。字幕转写和外部客户端的调试方法见[本地开发专题](content/docs/backend/local-development.mdx)。

## 必须复核的路径

创建画布、保存、退出重开；原生另存为与取消；资源播放与 Range；助手、插件及 CLI 发现；关闭与后台任务排空。已有工作区归档的恢复方式见[工作区归档恢复](desktop-release.md#工作区归档恢复)。健康检查仅验证入口，功能验收以上述操作为准。
