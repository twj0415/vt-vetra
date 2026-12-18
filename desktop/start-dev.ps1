#Requires -Version 5.1
[CmdletBinding()]
param(
    [guid] $TestSessionId = [guid]::Empty,
    [string] $MediaArchive = $env:VETRA_DESKTOP_DEV_MEDIA_ARCHIVE,
    [switch] $WithMedia,
    [switch] $CheckOnly
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path

function Initialize-DesktopToolEnvironment {
    $localSettingsPath = Join-Path $repo '.local/desktop-dev.psd1'
    $localSettings = @{}
    if (Test-Path -LiteralPath $localSettingsPath -PathType Leaf) {
        # CMD can inherit a module path from PowerShell 7.
        Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1') -Verbose:$false
        $localSettings = Microsoft.PowerShell.Utility\Import-PowerShellDataFile -LiteralPath $localSettingsPath
        foreach ($name in 'BUN_INSTALL', 'GOROOT', 'GOCACHE', 'GOMODCACHE', 'CARGO_HOME', 'RUSTUP_HOME', 'MSYS2_ROOT', 'CC', 'VSCMD_ARG_TGT_ARCH', 'WindowsSdkDir', 'INCLUDE', 'LIB', 'LIBPATH') {
            if ($localSettings.ContainsKey($name)) {
                $value = [Environment]::ExpandEnvironmentVariables($localSettings[$name])
                [Environment]::SetEnvironmentVariable($name, $value, 'Process')
            }
        }
    }

    $pathEntries = [Collections.Generic.List[string]]::new()
    $seenEntries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $savedPaths = @(
        $localSettings.Path
        $env:Path
        [Environment]::GetEnvironmentVariable('Path', 'Machine')
        [Environment]::GetEnvironmentVariable('Path', 'User')
    )
    foreach ($savedPath in $savedPaths) {
        foreach ($entry in ([string]$savedPath -split ';')) {
            $candidate = [Environment]::ExpandEnvironmentVariables($entry.Trim().Trim('"'))
            if ($candidate -and $seenEntries.Add($candidate)) { $pathEntries.Add($candidate) }
        }
    }
    $env:Path = $pathEntries -join ';'
}

function Find-DesktopExecutable([string] $Name, [string[]] $Candidates = @()) {
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Source }

    foreach ($candidate in $Candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
}

function Find-DesktopBun {
    $candidates = @(
        if ($env:BUN_INSTALL) { Join-Path $env:BUN_INSTALL 'bin/bun.exe' }
        Join-Path $HOME '.bun/bin/bun.exe'
        Join-Path $env:LOCALAPPDATA 'Microsoft/WinGet/Links/bun.exe'
    )
    return Find-DesktopExecutable 'bun.exe' $candidates
}

function Initialize-DesktopBuildTools {
    if ($env:VSCMD_ARG_TGT_ARCH -notin @('x64', 'amd64') -or -not $env:WindowsSdkDir) {
        $vswhereCandidates = @(
            if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe' }
            if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'Microsoft Visual Studio/Installer/vswhere.exe' }
        )
        $vswhere = Find-DesktopExecutable 'vswhere.exe' $vswhereCandidates
        if (-not $vswhere) { throw '未在 PATH 或 Visual Studio Installer 目录中找到 vswhere.exe。' }
        $vsInstall = & $vswhere -latest -products '*' -version '[17.1,)' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($LASTEXITCODE -ne 0 -or -not $vsInstall) {
            throw '未找到包含 x64 C++ 编译器的 Visual Studio 2022 17.1 或更新版实例。'
        }

        $vsDevShell = Join-Path $vsInstall 'Common7/Tools/Launch-VsDevShell.ps1'
        if (-not (Test-Path -LiteralPath $vsDevShell -PathType Leaf)) { throw 'Visual Studio 开发环境脚本缺失，请在 Visual Studio Installer 中修复 C++ 工具。' }
        & $vsDevShell -Arch amd64 -HostArch amd64 -SkipAutomaticLocation
    }
    if (-not $env:WindowsSdkDir -or -not (Test-Path -LiteralPath $env:WindowsSdkDir -PathType Container)) {
        throw '未找到 Windows SDK 目录。'
    }
    foreach ($program in 'cl.exe', 'link.exe', 'rc.exe') {
        $programPath = Find-DesktopExecutable $program
        if (-not $programPath) { throw "C++ 开发环境无法运行 $program，请检查 MSVC x64 和 Windows SDK。" }
        Write-Verbose "使用 $programPath"
    }
}

Initialize-DesktopToolEnvironment
$dependencyIssues = [Collections.Generic.List[string]]::new()
$bun = Find-DesktopBun
if (-not $bun) {
    $dependencyIssues.Add('未检测到 Bun')
} else {
    try {
        $bunOutput = & $bun --version 2>&1
        if ($LASTEXITCODE -ne 0) { throw ($bunOutput -join "`n") }
    } catch {
        $dependencyIssues.Add('Bun 无法运行')
        Write-Verbose $_.Exception.Message
    }
}

$nodeCandidates = @(
    if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'nodejs/node.exe' }
    if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs/nodejs/node.exe' }
)
$node = Find-DesktopExecutable 'node.exe' $nodeCandidates
if ($node) {
    try {
        $nodeOutput = & $node --disable-warning=ExperimentalWarning -e "require('node:sqlite')" 2>&1
        if ($LASTEXITCODE -ne 0) { throw ($nodeOutput -join "`n") }
    } catch {
        $dependencyIssues.Add('Node.js 无法加载 SQLite（需要 Node.js 24）')
        Write-Verbose $_.Exception.Message
    }
} else {
    $dependencyIssues.Add('未检测到 Node.js')
}
$goCandidates = @(
    if ($env:GOROOT) { Join-Path $env:GOROOT 'bin/go.exe' }
    if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'Go/bin/go.exe' }
    if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'Go/bin/go.exe' }
    if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs/Go/bin/go.exe' }
)
$go = Find-DesktopExecutable 'go.exe' $goCandidates
if (-not $go) {
    $dependencyIssues.Add('未检测到 Go')
    Write-Verbose '在 PATH、GOROOT 和 Go 常见安装目录中未找到 go.exe。'
}
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
$cargo = Find-DesktopExecutable 'cargo.exe' @(Join-Path $cargoHome 'bin/cargo.exe')
if (-not $cargo) {
    $dependencyIssues.Add('未检测到 Rust 工具链（Cargo）')
    Write-Verbose "在 PATH 和 $(Join-Path $cargoHome 'bin') 中未找到 cargo.exe。"
}
foreach ($tool in @($bun, $node, $go, $cargo)) {
    if ($tool) { Write-Verbose "使用 $tool" }
}
try {
    Initialize-DesktopBuildTools *>&1 | ForEach-Object { Write-Verbose "$_" }
} catch {
    $dependencyIssues.Add('Visual Studio C++ 工具或 Windows SDK 不可用')
    Write-Verbose $_.Exception.Message
}
try {
    & (Join-Path $repo 'scripts/assert-windows-dwarf5-cgo.ps1') *>&1 | ForEach-Object { Write-Verbose "$_" }
} catch {
    $dependencyIssues.Add('UCRT64 GCC 不可用（Go CGO）')
    Write-Verbose $_.Exception.Message
}
if ($dependencyIssues.Count) {
    $summary = "桌面开发环境未就绪。`n- " + ($dependencyIssues -join "`n- ")
    $setupGuide = '配置说明见 docs/desktop-local-development.md 的「准备开发环境」。'
    if (-not $bun) {
        $setupGuide = "安装 Bun`nwinget install --id Oven-sh.Bun --exact --source winget --scope user`n详见 QUICKSTART.md 的「本地开发」。"
    }
    $restartHint = '【重要】安装后重开终端，在项目根目录运行 .\desktop\start-dev.cmd'
    if ([Console]::IsErrorRedirected) {
        [Console]::Error.WriteLine("$summary`n$setupGuide`n$restartHint")
    } else {
        $previousColor = [Console]::ForegroundColor
        try {
            [Console]::ForegroundColor = [ConsoleColor]::Red
            [Console]::Error.WriteLine($summary)
            [Console]::ForegroundColor = $previousColor
            [Console]::Error.WriteLine($setupGuide)
            [Console]::ForegroundColor = [ConsoleColor]::Yellow
            [Console]::Error.WriteLine($restartHint)
        } finally {
            [Console]::ForegroundColor = $previousColor
        }
    }
    exit 1
}

if ($CheckOnly) {
    Write-Host '桌面开发工具检查通过。' -ForegroundColor Green
    exit 0
}

$profile = if ($TestSessionId -eq [guid]::Empty) { 'desktop-dev' } else { "desktop-dev-test-$TestSessionId" }
$fixture = Join-Path $repo ".local/$profile"
$sidecar = Join-Path $fixture 'vetra-sidecar.exe'
$nextSidecar = Join-Path $fixture 'vetra-sidecar.next.exe'
$cli = Join-Path $fixture 'cli/vetra.exe'
$nextCli = Join-Path $fixture 'cli/vetra.next.exe'
$tauri = Join-Path $PSScriptRoot 'src-tauri'
$desktopExe = Join-Path $fixture 'vetra-desktop.exe'
$cargoTarget = Join-Path $tauri 'target/dev-host'
$backend = Join-Path $repo 'backend'
$web = Join-Path $repo 'web'
$agentSource = Join-Path $repo 'agent-host'
$agentResources = Join-Path $fixture 'agent-host'
$origin = 'http://127.0.0.1:1420'
$viteEntry = Join-Path $web 'node_modules/vite/bin/vite.js'

if (Get-NetTCPConnection -LocalPort 1420 -State Listen -ErrorAction SilentlyContinue) {
    throw '端口 1420 已被占用，请先关闭占用该端口的进程。'
}
if (-not (Test-Path -LiteralPath $viteEntry -PathType Leaf)) {
    Push-Location $web
    try {
        & $bun install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败。' }
    } finally {
        Pop-Location
    }
    if (-not (Test-Path -LiteralPath $viteEntry -PathType Leaf)) { throw '前端依赖安装后仍未找到 Vite 入口。' }
}

foreach ($directory in @('workspace', 'webview', 'storage-targets', 'cli')) {
    [void][IO.Directory]::CreateDirectory((Join-Path $fixture $directory))
}
Set-Content -LiteralPath (Join-Path $fixture '.vetra-p2-fixture') -Value 'Vetra desktop development'

function Build-Desktop([string[]] $Components) {
    if ($Components -contains 'Go') {
        Push-Location $backend
        try {
            & $go build -ldflags "-X main.desktopDevOrigin=$origin" -o $nextSidecar ./cmd/desktop-sidecar
            if ($LASTEXITCODE -ne 0) { throw 'Go 桌面后端构建失败。' }
            & $go build -o $nextCli ./cmd/vetra
            if ($LASTEXITCODE -ne 0) { throw 'Vetra MCP 命令行工具构建失败。' }
        } finally {
            Pop-Location
        }
    }
    if ($Components -contains 'Rust') {
        $config = Get-Content -LiteralPath (Join-Path $tauri 'tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        $config.build.frontendDist = 'ui'
        $config.identifier = 'dev.vetra.desktop'
        $config.app.security.capabilities = @(
            foreach ($capability in $config.app.security.capabilities) {
                if ($capability -eq 'main') {
                    $capability = [pscustomobject]@{ identifier = 'workspace-dev-main'; windows = @('main'); permissions = @('allow-runtime-status') }
                }
                $capability | Add-Member -MemberType NoteProperty -Name remote -Value ([pscustomobject]@{ urls = @("$origin/*") }) -Force
                $capability
            }
        )
        $previousConfig = $env:TAURI_CONFIG
        $previousDebug = $env:CARGO_PROFILE_DEV_DEBUG
        Push-Location $tauri
        try {
            $env:TAURI_CONFIG = $config | ConvertTo-Json -Compress -Depth 20
            $env:CARGO_PROFILE_DEV_DEBUG = '0'
            & $cargo build --locked --features workspace-dev --target-dir $cargoTarget --bin vetra-desktop
            if ($LASTEXITCODE -ne 0) { throw 'Tauri 桌面开发版构建失败。' }
        } finally {
            $env:TAURI_CONFIG = $previousConfig
            $env:CARGO_PROFILE_DEV_DEBUG = $previousDebug
            Pop-Location
        }
    }
}

function Install-DesktopExecutable([string] $Source, [string] $Destination) {
    if (Test-Path -LiteralPath $Destination -PathType Leaf) {
        [IO.File]::Replace($Source, $Destination, [System.Management.Automation.Language.NullString]::Value)
    } else {
        [IO.File]::Move($Source, $Destination)
    }
}

function Use-DesktopBuild([string[]] $Components) {
    if ($Components -contains 'Go') {
        Install-DesktopExecutable $nextCli $cli
        Install-DesktopExecutable $nextSidecar $sidecar
    }
    if ($Components -contains 'Rust') {
        Copy-Item -LiteralPath (Join-Path $cargoTarget 'debug/vetra-desktop.exe') -Destination $desktopExe -Force
    }
}

function Prepare-DesktopAssistant {
    Write-Host '正在准备内置助手开发运行时。'
    Push-Location $agentSource
    try {
        & $bun install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw '内置助手依赖安装失败。' }
    } finally {
        Pop-Location
    }

    # Use the normal sidecar resource layout while loading the live checkout.
    $agentRuntime = Join-Path $agentResources 'runtime'
    [void][IO.Directory]::CreateDirectory($agentRuntime)
    $agentNode = Join-Path $agentRuntime 'node.exe'
    Copy-Item -LiteralPath $node -Destination $agentNode -Force
    $entry = [uri]::new((Join-Path $agentSource 'server.mjs')).AbsoluteUri
    $importURL = ConvertTo-Json -InputObject $entry -Compress
    [IO.File]::WriteAllText((Join-Path $agentResources 'server.mjs'), "import $importURL;", [Text.UTF8Encoding]::new($false))
}

$watchers = [Collections.Generic.List[IO.FileSystemWatcher]]::new()
$watchPrefix = "vetra-desktop-$PID-"
function Watch-DesktopSource([string] $Directory, [string] $Component, [string[]] $Filters, [switch] $Recursive) {
    # Windows PowerShell 5.1 supports one filter per watcher.
    foreach ($filter in $Filters) {
        $watcher = [IO.FileSystemWatcher]::new($Directory, $filter)
        $watchers.Add($watcher)
        $watcher.IncludeSubdirectories = $Recursive
        $watcher.NotifyFilter = [IO.NotifyFilters]'FileName, DirectoryName, LastWrite'
        foreach ($eventName in 'Changed', 'Created', 'Deleted', 'Renamed', 'Error') {
            $source = "$watchPrefix$($watchers.Count)-$eventName"
            $null = Register-ObjectEvent -InputObject $watcher -EventName $eventName -SourceIdentifier $source -MessageData $Component
        }
        $watcher.EnableRaisingEvents = $true
    }
}

$viteOutput = Join-Path $fixture 'vite.stdout.log'
$viteErrors = Join-Path $fixture 'vite.stderr.log'
function Get-ViteExitMessage([int] $ExitCode) {
    $diagnostic = Get-Content -LiteralPath $viteErrors -Tail 15 | Out-String
    return "Vite 已退出（$ExitCode）。日志见 $viteErrors" + [Environment]::NewLine + $diagnostic.Trim()
}

$vite = $null
$desktop = $null
$sessionLock = $null
$desktopLog = Join-Path $fixture 'desktop.log'
# Allow time for the editor save gate, followed by the sidecar drain and reap.
$desktopCloseTimeoutMs = 45000
function Start-Desktop {
    $process = Start-Process -FilePath $desktopExe -WorkingDirectory $fixture -PassThru -WindowStyle Normal -RedirectStandardError $desktopLog -ArgumentList ('--fixture-root "' + $fixture + '"')
    # Keep the handle open so Windows PowerShell can read ExitCode after exit.
    [void]$process.Handle
    return $process
}

function Wait-DesktopReady([Diagnostics.Process] $Process) {
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        if ($vite.HasExited) { throw (Get-ViteExitMessage $vite.ExitCode) }
        if ($Process.HasExited) { throw "桌面窗口启动失败（$($Process.ExitCode)）。日志见 $desktopLog" }
        $startup = Get-Content -LiteralPath $desktopLog -Raw
        if ($startup -match 'desktop_dev backend_failed=(\S+)') { throw "桌面后端启动失败（$($Matches[1])）。日志见 $desktopLog" }
        if ($startup -match 'desktop_dev backend_ready' -and $startup -match 'desktop_start stage=window_created') { return }
        Start-Sleep -Milliseconds 200
    } until ([DateTime]::UtcNow -ge $deadline)
    throw "等待桌面工作区就绪超时。日志见 $desktopLog"
}

try {
    try {
        $sessionLock = [IO.File]::Open((Join-Path $fixture '.session.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    } catch [IO.IOException] {
        throw "无法锁定开发工作区，请检查是否已有开发会话。$($_.Exception.Message)"
    }
    Write-Host '正在准备官方协议插件。'
    & (Join-Path $repo 'scripts/package-official-plugins-windows.ps1') -PluginRoot (Join-Path $repo 'plugin-packages') -Destination (Join-Path $fixture 'plugin-packages')
    Prepare-DesktopAssistant
    $mediaRuntime = Join-Path $fixture 'media-runtime'
    if (($WithMedia -or $MediaArchive) -and -not (Test-Path -LiteralPath $mediaRuntime -PathType Container)) {
        Write-Host '正在准备桌面视频处理工具。'
        & (Join-Path $repo 'scripts/package-media-runtime-windows.ps1') -Destination $mediaRuntime -ArchivePath $MediaArchive
    }
    $missingMedia = @('ffmpeg.exe', 'ffprobe.exe' | Where-Object {
        -not (Test-Path -LiteralPath (Join-Path $mediaRuntime $_) -PathType Leaf)
    })
    if ($missingMedia.Count -and ($WithMedia -or $MediaArchive)) {
        throw "桌面视频处理工具缺失。请移走不完整的目录后重试。目录 $mediaRuntime"
    }
    if ($missingMedia.Count) {
        Write-Warning '开发工作区未准备随包媒体工具。如需验证视频转码，请使用 -WithMedia 或 -MediaArchive 启动。'
    }
    Watch-DesktopSource $backend Go @('go.mod', 'go.sum')
    Watch-DesktopSource (Join-Path $backend 'cmd') Go @('*.go') -Recursive
    Watch-DesktopSource (Join-Path $backend 'internal') Go @('*') -Recursive
    $contract = Join-Path $backend 'contracts/desktop'
    Watch-DesktopSource $contract Go,Rust @('control.schema.json')
    Watch-DesktopSource $contract Go @('*.go')
    Watch-DesktopSource (Join-Path $contract 'rust') Rust @('Cargo.toml', 'Cargo.lock')
    Watch-DesktopSource (Join-Path $contract 'rust/src') Rust @('*') -Recursive
    Watch-DesktopSource $tauri Rust @('build.rs', 'Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'tauri*.json')
    foreach ($directory in 'src', 'capabilities', 'icons', 'ui') {
        Watch-DesktopSource (Join-Path $tauri $directory) Rust @('*') -Recursive
    }
    Build-Desktop @('Go', 'Rust')
    Use-DesktopBuild @('Go', 'Rust')

    $viteLaunch = @{
        FilePath = $node
        WorkingDirectory = $web
        ArgumentList = @(('"' + $viteEntry + '"'), '--host', '127.0.0.1', '--port', '1420', '--strictPort')
        WindowStyle = 'Hidden'
        PassThru = $true
        RedirectStandardOutput = $viteOutput
        RedirectStandardError = $viteErrors
    }
    $vite = Start-Process @viteLaunch
    [void]$vite.Handle
    # A cold Vite start can spend time optimizing dependencies and serving its first module.
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    do {
        if ($vite.HasExited) { throw (Get-ViteExitMessage $vite.ExitCode) }
        try {
            $status = (Invoke-WebRequest -Uri "$origin/@vite/client" -TimeoutSec 10 -UseBasicParsing).StatusCode
            $ready = $status -eq 200
            $lastProbeResult = "HTTP $status"
        } catch {
            $ready = $false
            $lastProbeResult = $_.Exception.Message
        }
        if (-not $ready) { Start-Sleep -Milliseconds 250 }
    } until ($ready -or [DateTime]::UtcNow -ge $deadline)
    if ($vite.HasExited) { throw (Get-ViteExitMessage $vite.ExitCode) }
    if (-not $ready) { throw "等待 Vite 就绪超时。最后一次探测：$lastProbeResult。日志见 $viteOutput 和 $viteErrors" }

    $desktop = Start-Desktop
    Wait-DesktopReady $desktop
    Write-Host 'Vetra 桌面开发会话已启动。前端保存后热更新，Go 或 Rust 保存后重新构建桌面窗口。'
    Write-Host '关闭桌面窗口，或在当前终端按 Ctrl+C 结束开发会话。'
    $pending = [Collections.Generic.HashSet[string]]::new()
    $retryComponents = @()
    $rebuildAfter = [DateTime]::MinValue
    while (-not $desktop.HasExited -and -not $vite.HasExited) {
        foreach ($event in @(Get-Event | Where-Object SourceIdentifier -like "$watchPrefix*")) {
            Remove-Event -EventIdentifier $event.EventIdentifier
            if ($event.SourceIdentifier -notlike '*-Error' -and $event.SourceEventArgs.Name -like '*_test.go') { continue }
            foreach ($component in $event.MessageData) { [void]$pending.Add($component) }
            $rebuildAfter = [DateTime]::UtcNow.AddMilliseconds(650)
        }
        if ($pending.Count -eq 0 -or [DateTime]::UtcNow -lt $rebuildAfter) {
            Start-Sleep -Milliseconds 200
            continue
        }
        $components = @(@($pending) + $retryComponents | Sort-Object -Unique)
        $pending.Clear()
        $retryComponents = @()
        Write-Host "检测到 $($components -join ' 和 ') 源文件变化，正在重新构建。"
        try {
            Build-Desktop $components
        } catch {
            Write-Host "$($_.Exception.Message) 当前桌面继续运行，下一次保存会重试。" -ForegroundColor Yellow
            $retryComponents = @($components)
            continue
        }
        if ($desktop.HasExited -or $vite.HasExited) { break }
        if (-not $desktop.CloseMainWindow() -or -not $desktop.WaitForExit($desktopCloseTimeoutMs)) {
            Write-Host '桌面窗口尚未完成退出。处理窗口中的提示后，可保存源码再次触发重启。' -ForegroundColor Yellow
            $retryComponents = @($components)
            continue
        }
        if ($desktop.ExitCode -ne 0) { throw "桌面窗口退出异常（$($desktop.ExitCode)）。日志见 $desktopLog" }
        $desktop.Dispose()
        $desktop = $null
        Use-DesktopBuild $components
        $desktop = Start-Desktop
        Wait-DesktopReady $desktop
        Write-Host '桌面窗口已自动重启。'
    }
    if ($desktop.HasExited -and $desktop.ExitCode -ne 0) { throw "桌面窗口异常退出（$($desktop.ExitCode)）。日志见 $desktopLog" }
    if ($vite.HasExited) { throw (Get-ViteExitMessage $vite.ExitCode) }
} finally {
    foreach ($watcher in $watchers) { $watcher.Dispose() }
    Get-EventSubscriber | Where-Object SourceIdentifier -like "$watchPrefix*" | Unregister-Event
    Get-Event | Where-Object SourceIdentifier -like "$watchPrefix*" | Remove-Event
    foreach ($child in @($desktop, $vite)) {
        if ($null -eq $child) { continue }
        try {
            if (-not $child.HasExited) {
                $closed = $child -eq $desktop -and $child.CloseMainWindow() -and $child.WaitForExit($desktopCloseTimeoutMs)
                if (-not $closed -and -not $child.HasExited) {
                    & "$env:SystemRoot\System32\taskkill.exe" /PID $child.Id /T /F | Out-Null
                    [void]$child.WaitForExit(5000)
                }
            }
        } finally {
            $child.Dispose()
        }
    }
    if ($null -ne $sessionLock) { $sessionLock.Dispose() }
}
