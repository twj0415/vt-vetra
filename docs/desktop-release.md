# Windows 桌面构建与发布

正式构建面向 Windows x64，生成安装版 `.exe` 和解压即用的免安装 `.zip`。安装版应用内更新继续使用 `.exe` 安装包。免安装版数据保存在 Windows 用户目录，升级时退出应用并将新 ZIP 解压到新目录，再运行其中的 `Vetra.exe`。应用内更新通道持有独立公钥。

## 正式发版顺序

GitHub Release 和服务器提供同一份 EXE、免安装 ZIP、各自的 SHA-256 文件和 Windows 媒体对应源码归档。正式更新地址固定为 `https://vtcode.online/vetra-updates/tauri/desktop-update-tauri.json`，对应服务器目录 `/srv/vetra-updates/tauri/`。旧版 `desktop-update.json` 使用 `1.7.x` 版本号和旧 ZIP 更新格式。已安装旧版的用户先手动安装新通道的 EXE，此后的升级使用新通道，并要求新版本号大于当前安装版本。

1. 更新 `VERSION` 和 `CHANGELOG.md`，提交全部发行源码。从同一个提交构建安装版和免安装版。用已签名候选验证安装、应用内升级和重启。
2. 更新地址与公钥在构建前写入环境变量。正式私钥留在受控发布机，每次更新沿用同一把密钥。对它及解密方式做离线备份，避免已安装客户端失去后续验签能力。
3. 用下面的 `stage` 上传签好的 EXE 和版本清单，再用 `mirror` 补齐便携 ZIP、摘要和对应源码。服务器回读前先核对版本路径和哈希。版本文件一经暂存即保持原字节。
4. 推送指向该候选构建提交的版本标签，在 GitHub 创建 Release 并核对附件。确认服务器与 GitHub 可下载后，再用 `activate` 切换应用内更新清单。用公开 HTTPS 地址核对活动清单、完整下载摘要和 EXE 的 `206` 分段下载响应。

### 维护者命令

以下命令在仓库根目录的 PowerShell 7 运行。`$nodeRuntime`、`$makeNsis`、`$mediaRuntime` 分别指向随包 Node 目录、NSIS 可执行文件和已构建的 `media-runtime` 目录。`VETRA_RELEASE_SIGNING_KEY` 指向本机的正式私钥文件。加密密钥的密码由维护者从本机凭据存储加载到 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，用完后清除。SSH 参数使用下面列出的 `VETRA_SSH_*` 变量和 `VETRA_RELEASE_DIR`。

```powershell
$version = (Get-Content -Raw VERSION).Trim()
$base = 'https://vtcode.online/vetra-updates/tauri'
$env:VETRA_TAURI_UPDATE_FEED = "$base/desktop-update-tauri.json"
$env:VETRA_TAURI_UPDATE_PUBLIC_KEY = (Get-Content -Raw "$($env:VETRA_RELEASE_SIGNING_KEY).pub").Trim()
$env:VETRA_RELEASE_DIR = '/srv/vetra-updates'

$release = .\scripts\build-vetra-tauri-windows.ps1 -NodeRuntime $nodeRuntime -MakeNsis $makeNsis -MediaRuntimeDirectory $mediaRuntime
$feed = .\scripts\prepare-vetra-tauri-update.ps1 -ReleaseDirectory $release -PublicBase $base -SigningKeyPath $env:VETRA_RELEASE_SIGNING_KEY
.\scripts\test-vetra-tauri-installer.ps1 -ReleaseDirectory $release -MakeNsis $makeNsis

cargo build --manifest-path desktop/src-tauri/Cargo.toml --locked --release --no-default-features --features update-integrity --bin vetra-verify-update
$verify = (Resolve-Path 'desktop/src-tauri/target/release/vetra-verify-update.exe').Path
$assets = Join-Path $release 'vetra-windows-media-source.zip'
python scripts/publish-desktop-ssh.py stage --channel tauri --manifest $feed --public-base $base --verifier $verify
python scripts/publish-desktop-ssh.py mirror --channel tauri --version $version --assets-dir $release --source-archive $assets --public-base $base --verifier $verify

$commit = (Get-Content -Raw (Join-Path $release 'payload/vetra-components.json') | ConvertFrom-Json).commit
git tag $version $commit
git push origin "refs/tags/$version"
.\scripts\publish-vetra-github-release.ps1 -ReleaseDirectory $release
python scripts/publish-desktop-ssh.py activate --channel tauri --manifest $feed --public-base $base --verifier $verify
```

新服务器的 Nginx 精确匹配正式活动清单，返回 `application/json` 和 `Cache-Control: no-store`。版本目录可长缓存并应支持字节范围请求。禁止访问 `.incoming`、`.publish.lock` 和 `latest-backups`。配置变更先备份并运行 `nginx -t`，再重载。

## 构建与安装验收

维护者构建和验收 Windows x64 安装包时，需要 PowerShell 7、Rust MSVC、Go、Bun、UCRT64 GCC、NSIS 和钉选的 Node 运行时。安装器通过随包程序的 `--check-webview-runtime` 入口调用 WebView2 加载器，在写入程序与安装登记之前确认运行库可用。若机器缺少可加载的 WebView2，先安装 Microsoft Edge WebView2 Runtime，再重试 Vetra 安装；残留注册信息不会单独作为通过依据。

Windows 构建和桌面开发启动按 [desktop-protocols.json](../plugin-packages/desktop-protocols.json) 生成 14 个协议包，并检查每个包声明的协议 ID。安装包和便携包使用同一份协议清单。渠道设置中，秘塔视频、Agnes 图片、优云智算 ComfyUI 和 AutoDL 显示「导入」，其余 10 个显示「内置」。这四个带「导入」标签的协议也随安装包提供。

打包脚本会预检 UCRT64 GCC，并用 DWARF 5 编译、链接一个测试程序。请通过 MSYS2 安装完整的 `mingw-w64-ucrt-x86_64-gcc` 和 `mingw-w64-ucrt-x86_64-binutils`。MSYS2 安装在自定义目录时设置 `MSYS2_ROOT`，使用独立编译器时将 `CC` 指向其完整的 `gcc.exe` 路径。若预检报告 `cc1.exe` 或 `as.exe` 无法启动，用同一套 MSYS2 软件包修复工具链及运行库后重试。

```powershell
.\scripts\build-vetra-tauri-windows.ps1 -NodeRuntime .local/cache/node-runtime/node-v24.15.0-win-x64 -MakeNsis <makensis路径>
.\scripts\test-vetra-tauri-installer.ps1 -ReleaseDirectory <候选目录> -MakeNsis <makensis路径>
```

构建脚本返回 `desktop/src-tauri/target/releases/<版本>-<构建标识>/` 下的候选目录，内含安装包 `.exe`、便携 ZIP、两个附件各自的 SHA-256 文件、`payload/vetra-components.json` 和 `payload/vetra-dependencies.json`。ZIP 根目录可直接运行 `Vetra.exe`，安装包和便携 ZIP 都从同一经过清单校验的 payload 生成。依赖清单记录 Windows Rust 运行依赖、两个 Go 程序的实际构建依赖、助手锁文件及随包 Node 和媒体工具版本。上游 Node 运行时目录需包含 `LICENSE`。构建提交只表示当前 HEAD。正式候选从提交后的源码构建。同一源码目录的构建顺序执行。

### 桌面夹具与随包运行时验证

准备前端冻结依赖、Rust MSVC、Go 及支持 CGO 的 GCC，并在 `web/` 执行 `bun install --frozen-lockfile`。夹具离线构建 Rust 代码。首次使用时，先在 `desktop/src-tauri/` 执行 `cargo fetch --locked` 准备依赖缓存。回到仓库根目录，在 PowerShell 7 中运行以下命令。

```powershell
.\desktop\build-workspace-fixture.ps1
node web/scripts/tauri-workspace-smoke.mjs
```

夹具先构建实际 React 界面，再构建启用隔离入口的 Tauri 主程序。冒烟脚本编译并启动 Go 后端，使用实际 WebView2 核对会话、资源和恢复路径。需要媒体编辑夹具时使用 `-MediaAcceptance`，对应专项目录和参数以脚本为准。

验证随包助手、插件、CLI 与媒体运行时，将 `VETRA_TEST_DESKTOP_PAYLOAD` 指向已构建候选的 `payload`，再运行以下命令。

```cmd
node web/scripts/tauri-workspace-smoke.mjs --verify-packaged-runtime
```

### 源码与第三方许可

发布前，从实际安装器确认根目录的 `LICENSE`、`NOTICE`、`THIRD_PARTY_NOTICES.md`，以及 `third-party-licenses/` 和 `media-runtime/` 中的许可文件。公开源码保留相同提交的锁文件、上游署名和构建说明。官网部署时保留构建产物中的许可和图片来源文件。[第三方许可说明](../THIRD_PARTY_NOTICES.md)

Windows 本机 FFmpeg 与前端 `@ffmpeg/core` 的 WASM 构建分别核对。每套发布字节都需要可取得的对应源码，范围含适用的构建脚本、修改和链接库。将经核验的源码获取方式与二进制发布在同一发行页。`media-runtime/manifest.json` 里的 FFmpeg 提交号用于追踪版本，核验时还要对照实际编译配置和所含组件。

公开 Windows 发行使用 `-MediaRuntimeDirectory` 指定已归档对应源码的本机运行时。`media-runtime` 的同级目录保留 `vetra-windows-media-source.zip`。原生运行时的源代码、编码依赖和编译命令随源码归档提供。先按归档 README 用 `scripts/build-windows-media-source.sh` 编译，再运行 `.\scripts\stage-windows-media-source.ps1 -BuildDirectory $mediaBuild -SourceArchive $mediaSourceZip` 生成 `media-runtime`。桌面构建脚本验证所用 EXE 和源码归档的 SHA-256，并把源码归档放在候选目录。前端 WASM 对应源码使用上游 `v12.15` 标签。 [FFmpeg.wasm 构建说明](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v12.15)

Tauri 更新清单为 `desktop-update-tauri.json`。构建前将 `VETRA_TAURI_UPDATE_FEED` 和 `VETRA_TAURI_UPDATE_PUBLIC_KEY` 成对设置为独立的 HTTPS 更新地址和新通道公钥。公钥输入是 Tauri CLI 生成的 `.pub` 文件文本。构建记录这两项配置。生成签名时传入对应私钥文件，脚本核对同源 URL，并用与桌面端相同的 Rust 验签逻辑检查完整安装包、签名中的文件名和公钥。按发行方策略启用 Windows 代码签名时，先完成 Authenticode，再加 `-RequireAuthenticode` 生成更新签名。

```powershell
.\scripts\prepare-vetra-tauri-update.ps1 -ReleaseDirectory <候选目录> -PublicBase <Tauri发行HTTPS基址> -SigningKeyPath <Tauri私钥文件>
```

`-AcceptanceOnly` 生成 `desktop-update-tauri.acceptance.json`，用于使用隔离密钥验证。为未配置更新的本地候选生成验签夹具时，另传 `-AcceptancePublicKeyPath <验收公钥文件>`。正式验收在一次性 Windows 环境使用相同签名候选，验证全新安装、真实历史安装包覆盖、旧工作区继承、设置页更新以及重启后的启动确认。验证下载断线、有数据未保存、签名拒绝、进程排空失败和安装中断。核对日志、组件摘要、更新回执和修复安装结果。正式发布依据同一候选的验收结果。

静默更新安装完成后，如果 Windows 未能重新启动应用，安装器返回 `4` 并写入 `relaunch` 日志。安装登记已完成，用户可从已安装的快捷方式重新启动。启动探针通过后才会生成更新确认记录。用安装器测试的 `-RelaunchOnly` 模式可以单独复验自动启动和错误回执。

安装器测试的 `-WebViewPreflightOnly` 模式使用独立注册表项验证缺失、空值和零版本时返回 `3`，并核对程序目录、安装登记和工作区。交互提示仍在未安装 WebView2 的 Windows 验收环境确认。

### HTTPS 暂存与激活

部署账号通过原有 `VETRA_SSH_HOST`、`VETRA_SSH_USER`、`VETRA_SSH_PORT`、`VETRA_SSH_KEY_FILE`、`VETRA_SSH_KNOWN_HOSTS_FILE` 和 `VETRA_RELEASE_DIR` 连接固定 SSH 服务器。服务端在发布根下预先配置可写的 `tauri-acceptance` 和 `tauri` 子目录及其对应的 HTTPS 路由。验收候选的构建地址为 `<验收 HTTPS 基址>/desktop-update-tauri.acceptance.json`，基址以 `/tauri-acceptance` 结尾；正式候选使用以 `/tauri` 结尾的基址及 `desktop-update-tauri.json`。发布时使用对应通道公钥设置 `VETRA_TAURI_UPDATE_PUBLIC_KEY`。

| 发布根下的路径 | 内容及访问方式 |
| --- | --- |
| `tauri/desktop-update-tauri.json` | 正式通道的活动清单，通过正式 HTTPS 路由读取 |
| `tauri-acceptance/desktop-update-tauri.acceptance.json` | 验收通道的活动清单，通过验收 HTTPS 路由读取 |
| `<通道>/vX.Y.Z/` | 不可变版本文件，含该版本清单和签名的 Windows 安装包。HTTPS 下载路径与该层级一致 |
| `<通道>/latest-backups/<version>-<sha256>.json` | 激活时归档的上一个活动清单 |
| `<通道>/.incoming/<上传标识>`、`<通道>/.publish.lock` | SSH 暂存文件及发布锁，仅供发布进程使用 |

`VETRA_RELEASE_DIR` 来自部署配置，须为服务端绝对路径。部署侧应将两个 HTTPS 通道映射到各自目录，将暂存区、锁文件及清单备份排除在公共路由之外。若有反代或 CDN，激活后用实际 HTTPS 地址核对活动清单字节与版本安装包摘要。

在仓库根目录构建验签工具，再把签好的候选暂存到验收通道。`$release` 为构建脚本返回的目录，`$base` 为验收 HTTPS 基址。

```powershell
cargo build --manifest-path desktop/src-tauri/Cargo.toml --locked --release --no-default-features --features update-integrity --bin vetra-verify-update
$verify = 'desktop/src-tauri/target/release/vetra-verify-update.exe'
$feed = Join-Path $release 'desktop-update-tauri.acceptance.json'
py -3 scripts/publish-desktop-ssh.py stage --channel tauri-acceptance --manifest $feed --verifier $verify --public-base $base
py -3 scripts/publish-desktop-ssh.py activate --channel tauri-acceptance --manifest $feed --verifier $verify --public-base $base
```

`stage` 核对通道、构建公钥及完整安装包签名后上传不可变版本文件，并通过 HTTPS 比对大小、摘要和清单字节。`activate` 复核签名和远端版本文件，再比对旧清单摘要并原子替换活动清单。已发布的版本文件保留，相同版本的不同文件会被拒绝。验收通道可先投放较早的测试版本，再激活较新的候选，以已安装客户端完成设置页更新和重启验证。正式通道按同一流程独立暂存，激活遵循发布授权与阶段验收门禁。

### GitHub 下载安装包

安装版 `.exe`、便携版 `.zip` 和两份 SHA-256 校验文件一起上传到对应版本 Release 的 **Assets**。GitHub 会按版本标签额外生成源码归档。若配置 HTTPS 更新服务器，服务器需要安装版 `.exe` 和已签名更新清单。便携 ZIP 可另外同步用于国内直接下载，应用内更新当前只支持安装版。 [仓库 Releases](https://github.com/twj0415/vt-vetra/releases)

正式候选完成验收和暂存后，确认远程版本标签指向构建提交，且 `CHANGELOG.md` 包含该版本说明。使用已登录且有 Release 发布权限的 GitHub CLI，在仓库根目录运行：

```powershell
.\scripts\publish-vetra-github-release.ps1 -ReleaseDirectory $release
```

脚本重新验证两个附件的 SHA-256 和版本提交，并对配置了更新通道的候选重新验证安装包签名。仅发布手动下载时可使用未配置更新通道的候选，并传入 `-DownloadOnly`。配置更新通道的版本在核对公开下载摘要后，按上一节激活应用内更新。

### 工作区归档恢复

关闭桌面应用后，使用随包 CLI 的 `workspace-transfer restore` 准备已有的工作区归档，再运行 `Vetra.exe --restore-workspace-transfer` 导入。在隔离工作区中核对导入结果、资源和重启后的数据。
