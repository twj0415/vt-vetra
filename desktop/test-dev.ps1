#Requires -Version 7.0
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$id = [guid]::NewGuid()
$fixture = Join-Path $repo ".local/desktop-dev-test-$id"
$compilerLog = Join-Path $fixture 'launcher.stderr.log'
$desktopLog = Join-Path $fixture 'desktop.log'
$desktopExe = Join-Path $fixture 'vetra-desktop.exe'
$sidecarExe = Join-Path $fixture 'vetra-sidecar.exe'
$goProbe = Join-Path $repo "backend/cmd/desktop-sidecar/zz_dev_smoke_$($id.ToString('N')).go"
$rustSource = Join-Path $repo 'desktop/src-tauri/src/main.rs'
$launcher = $null
[void][IO.Directory]::CreateDirectory($fixture)
$workspace = Join-Path $fixture 'workspace'
[void][IO.Directory]::CreateDirectory($workspace)
@{
    schemaVersion = 1
    revision = 1
    config = @{
        textModel = 'fixture::fixture-model'
        channels = @(@{
            id = 'fixture'
            enabled = $true
            apiKey = 'fixture-key'
            baseUrl = 'https://example.invalid/v1'
            modelProfiles = @(@{ model = 'fixture-model'; capability = 'text'; protocol = 'chat-completion' })
        })
    }
} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $workspace 'local-model-config.json') -Encoding utf8NoBOM

function Get-DevProcess([string] $Executable) {
    Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($Executable)) -ErrorAction SilentlyContinue |
        Where-Object Path -eq $Executable | Select-Object -First 1
}

function Wait-ForCondition([string] $Label, [scriptblock] $Condition, [int] $Seconds = 60) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        if (& $Condition) { return }
        if ($launcher.HasExited) { throw "启动命令在「$Label」前退出，退出码 $($launcher.ExitCode)。日志目录 $fixture" }
        Start-Sleep -Milliseconds 250
    } until ([DateTime]::UtcNow -ge $deadline)
    throw "等待「$Label」超时。日志目录 $fixture"
}

function Test-DesktopReady {
    if (-not (Test-Path -LiteralPath $desktopLog)) { return $false }
    $status = Get-Content -LiteralPath $desktopLog -Raw
    return $status -match 'desktop_dev backend_ready' -and $status -match 'desktop_start stage=window_created' -and
        $status -match 'desktop_dev assistant_ready'
}

function Test-DesktopMedia {
    $mediaRuntime = Join-Path $fixture 'media-runtime'
    $video = Join-Path $fixture 'media-probe.mp4'
    & (Join-Path $mediaRuntime 'ffmpeg.exe') -nostdin -hide_banner -loglevel error -f lavfi -i 'color=c=red:s=64x48:r=5:d=0.4' -threads 2 -c:v libx264 -pix_fmt yuv420p -y $video
    if ($LASTEXITCODE -ne 0) { throw '开发版 FFmpeg 转码失败。' }
    $output = & (Join-Path $mediaRuntime 'ffprobe.exe') -v error -protocol_whitelist file,pipe -show_entries stream=codec_name,width,height -of json $video
    if ($LASTEXITCODE -ne 0) { throw '开发版 FFprobe 探测失败。' }
    $stream = ($output | Out-String | ConvertFrom-Json).streams[0]
    if ($stream.codec_name -ne 'h264' -or $stream.width -ne 64 -or $stream.height -ne 48) {
        throw '开发版媒体工具返回的编码或尺寸不符合预期。'
    }
}

try {
    $launch = @{
        FilePath = Join-Path $env:SystemRoot 'System32/cmd.exe'
        WorkingDirectory = $repo
        WindowStyle = 'Hidden'
        PassThru = $true
        ArgumentList = @('/d', '/c', 'desktop\start-dev.cmd', '-TestSessionId', $id.ToString(), '-WithMedia')
        RedirectStandardOutput = Join-Path $fixture 'launcher.stdout.log'
        RedirectStandardError = $compilerLog
    }
    $launcher = Start-Process @launch
    Wait-ForCondition '首次启动' { Test-DesktopReady } -Seconds 900
    $desktop = Get-DevProcess $desktopExe
    $sidecar = Get-DevProcess $sidecarExe
    $vitePid = (Get-NetTCPConnection -LocalPort 1420 -State Listen | Select-Object -First 1).OwningProcess
    if (-not $desktop -or -not $sidecar -or -not $vitePid) { throw "开发进程未全部启动。日志目录 $fixture" }
    Write-Host 'CMD 入口已启动桌面、Go 后端、Vite 和内置助手。'
    Test-DesktopMedia
    Write-Host '开发版已通过 H.264 转码和媒体探测。'

    [IO.File]::WriteAllText($goProbe, 'package')
    Wait-ForCondition 'Go 编译失败提示' {
        Select-String -LiteralPath $compilerLog -SimpleMatch (Split-Path $goProbe -Leaf) -Quiet
    }
    if ((Get-DevProcess $desktopExe).Id -ne $desktop.Id -or (Get-DevProcess $sidecarExe).Id -ne $sidecar.Id) {
        throw '编译失败时原桌面或 Go 后端已退出。'
    }

    [IO.File]::WriteAllText($goProbe, "package main$([Environment]::NewLine)")
    Wait-ForCondition 'Go 编译恢复并重启' {
        $next = Get-DevProcess $desktopExe
        $next -and $next.Id -ne $desktop.Id -and (Test-DesktopReady)
    }
    if ((Get-DevProcess $sidecarExe).Id -eq $sidecar.Id) { throw 'Go 源码变更后后端未重启。' }
    $desktop = Get-DevProcess $desktopExe
    Write-Host 'Go 编译失败时保留原窗口，修复后自动重启。'

    [IO.File]::SetLastWriteTimeUtc($rustSource, [DateTime]::UtcNow)
    Wait-ForCondition 'Rust 文件变更并重启' {
        $next = Get-DevProcess $desktopExe
        $next -and $next.Id -ne $desktop.Id -and (Test-DesktopReady)
    }
    if ((Get-NetTCPConnection -LocalPort 1420 -State Listen | Select-Object -First 1).OwningProcess -ne $vitePid) {
        throw '桌面重启期间 Vite 进程发生变化。'
    }
    Write-Host 'Rust 文件变更后窗口已重启，期间 Vite 保持运行。'

    $desktop = Get-DevProcess $desktopExe
    if (-not $desktop.CloseMainWindow() -or -not $launcher.WaitForExit(50000) -or $launcher.ExitCode -ne 0) {
        throw "原生关窗后启动命令未正常退出。日志目录 $fixture"
    }
    if ((Get-DevProcess $sidecarExe) -or (Get-NetTCPConnection -LocalPort 1420 -State Listen -ErrorAction SilentlyContinue)) {
        throw '关闭桌面后 Go 后端或 Vite 仍在运行。'
    }
    Write-Host '关窗后 Go 后端和 Vite 一起退出。'
} finally {
    if ($launcher -and -not $launcher.HasExited) {
        $desktop = Get-DevProcess $desktopExe
        if ($desktop) { [void]$desktop.CloseMainWindow() }
        if (-not $launcher.WaitForExit(50000)) {
            $launcher.Kill($true)
            [void]$launcher.WaitForExit(5000)
        }
    }
    if ($launcher) { $launcher.Dispose() }
    if (Test-Path -LiteralPath $goProbe) { Remove-Item -LiteralPath $goProbe }
}
