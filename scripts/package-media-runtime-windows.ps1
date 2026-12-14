#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Destination,
    [string]$ArchivePath,
    [string]$RuntimeDirectory
)
$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") { throw "Native Windows packaging is required" }
$version = "8.0.1"
$url = "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip"
$sha = "e2aaeaa0fdbc397d4794828086424d4aaa2102cef1fb6874f6ffd29c0b88b673"
if (Test-Path -LiteralPath $Destination) { throw "Refusing to overwrite media runtime: $Destination" }
$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$scratch = Join-Path $tempRoot ("vetra-media-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $scratch | Out-Null
try {
    $stage = Join-Path $scratch "media-runtime"
    New-Item -ItemType Directory -Path $stage | Out-Null
    if ($RuntimeDirectory) {
        if ($ArchivePath) { throw 'Select one Windows media runtime source.' }
        $manifest = Get-Content -Raw -LiteralPath (Join-Path $RuntimeDirectory 'manifest.json') | ConvertFrom-Json
        if ($manifest.version -cne $version -or $manifest.sourceArchive -cne 'vetra-windows-media-source.zip' -or
            $manifest.sourceArchiveSha256 -cnotmatch '^[0-9a-f]{64}$') { throw 'Invalid corresponding-source metadata.' }
        foreach ($name in 'ffmpeg.exe','ffprobe.exe','LICENSE','README.txt') {
            Copy-Item -LiteralPath (Join-Path $RuntimeDirectory $name) -Destination $stage
        }
        $archive = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $RuntimeDirectory).Path) $manifest.sourceArchive
        if ((Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant() -cne $manifest.sourceArchiveSha256 -or
            (Get-FileHash -LiteralPath (Join-Path $stage 'ffmpeg.exe')).Hash.ToLowerInvariant() -cne $manifest.binarySHA256 -or
            (Get-FileHash -LiteralPath (Join-Path $stage 'ffprobe.exe')).Hash.ToLowerInvariant() -cne $manifest.probeSHA256) {
            throw 'Windows media runtime or corresponding source checksum mismatch.'
        }
        $expectedVersion = '8\.0\.1-vetra\b'
    } else {
        if (-not $ArchivePath) {
            $ArchivePath = Join-Path $scratch 'upstream.zip'
            Invoke-WebRequest -Uri $url -OutFile $ArchivePath -UseBasicParsing
        }
        if ((Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $sha) { throw 'FFmpeg archive checksum mismatch' }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($ArchivePath, (Join-Path $scratch 'unpacked'))
        $upstream = Join-Path $scratch 'unpacked/ffmpeg-8.0.1-essentials_build'
        foreach ($name in 'bin/ffmpeg.exe','bin/ffprobe.exe','LICENSE','README.txt') {
            Copy-Item -LiteralPath (Join-Path $upstream $name) -Destination $stage
        }
        $expectedVersion = '8\.0\.1-essentials_build'
    }
    $binary = Join-Path $stage "ffmpeg.exe"
    $info = & $binary -version
    if ($LASTEXITCODE -ne 0 -or $info[0] -notmatch "^ffmpeg version $expectedVersion") { throw "Unexpected FFmpeg runtime" }
    $probe = Join-Path $stage "ffprobe.exe"
    $probeInfo = & $probe -version
    if ($LASTEXITCODE -ne 0 -or $probeInfo[0] -notmatch "^ffprobe version $expectedVersion") { throw "Unexpected FFprobe runtime" }
    # Relocated native conversion works with no globally installed media tools.
    & $binary -nostdin -hide_banner -loglevel error -f lavfi -i "color=c=red:s=64x48:r=5:d=0.4" -threads 2 -c:v libx264 -pix_fmt yuv420p -y (Join-Path $scratch "probe.mp4")
    if ($LASTEXITCODE -ne 0) { throw "Bundled FFmpeg H.264 smoke failed" }
    $facts = & $probe -v error -protocol_whitelist file,pipe -show_entries stream=width,height:format=duration -of json (Join-Path $scratch "probe.mp4")
    if ($LASTEXITCODE -ne 0) { throw "Bundled FFprobe smoke failed" }
    $facts = ($facts -join "`n") | ConvertFrom-Json
    if ($facts.streams[0].width -ne 64 -or $facts.streams[0].height -ne 48 -or [double]$facts.format.duration -le 0) { throw "Bundled FFprobe returned invalid metadata" }
    if (-not $RuntimeDirectory) {
        $manifest = [ordered]@{version=$version; archiveURL=$url; archiveSHA256=$sha; binarySHA256=(Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash.ToLowerInvariant(); probeSHA256=(Get-FileHash -LiteralPath $probe -Algorithm SHA256).Hash.ToLowerInvariant(); license="GPL-3.0-or-later"; source="https://github.com/FFmpeg/FFmpeg/commit/894da5ca7d"}
    }
    $manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $stage "manifest.json") -Encoding UTF8
    New-Item -ItemType Directory -Path (Split-Path -Parent ([IO.Path]::GetFullPath($Destination))) -Force | Out-Null
    Copy-Item -LiteralPath $stage -Destination $Destination -Recurse
    Write-Host "Packaged FFmpeg $version ($((Get-Item -LiteralPath $binary).Length) bytes)"
} finally {
    $resolvedScratch = (Resolve-Path -LiteralPath $scratch).Path
    if ($resolvedScratch -eq $scratch -and (Split-Path -Parent $resolvedScratch) -eq $tempRoot) {
        Remove-Item -LiteralPath $resolvedScratch -Recurse -Force
    }
}
