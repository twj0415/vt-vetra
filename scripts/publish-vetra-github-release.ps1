#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $ReleaseDirectory,
    [string] $Repository = 'twj0415/vt-vetra',
    [string] $MediaSourceArchive,
    [switch] $DownloadOnly
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$release = (Resolve-Path -LiteralPath $ReleaseDirectory).Path
$components = Get-Content -Raw -LiteralPath (Join-Path $release 'payload/vetra-components.json') | ConvertFrom-Json
$version = [string]$components.version
if ($version -cnotmatch '^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$' -or
    $components.format -ne 1 -or $components.platform -cne 'windows-amd64') {
    throw 'Expected a Windows x64 release candidate with a component manifest.'
}

$filename = "vetra-$version-windows-amd64-tauri-setup.exe"
$installer = Join-Path $release $filename
$portable = Join-Path $release "vetra-$version-windows-amd64-portable.zip"
$assets = @($installer, "$installer.sha256", $portable, "$portable.sha256")
$media = Get-Content -Raw -LiteralPath (Join-Path $release 'payload/media-runtime/manifest.json') | ConvertFrom-Json
if (-not $MediaSourceArchive -and $media.sourceArchive) {
    $MediaSourceArchive = Join-Path $release $media.sourceArchive
}
if ($MediaSourceArchive) {
    $source = Get-Item -LiteralPath $MediaSourceArchive
    if ($source.PSIsContainer -or $source.Name -cne 'vetra-windows-media-source.zip' -or
        (Get-FileHash -LiteralPath $source.FullName).Hash.ToLowerInvariant() -cne $media.sourceArchiveSha256) {
        throw 'Corresponding-source archive does not match the media runtime manifest.'
    }
    $assets += $source.FullName
}
foreach ($assetPath in $assets) {
    if (-not (Test-Path -LiteralPath $assetPath -PathType Leaf)) { throw "Missing release asset: $assetPath" }
}

$installerHash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
$portableHash = (Get-FileHash -LiteralPath $portable -Algorithm SHA256).Hash.ToLowerInvariant()
if ((Get-Content -Raw -LiteralPath "$installer.sha256").Trim() -cne "$installerHash  $filename" -or
    (Get-Content -Raw -LiteralPath "$portable.sha256").Trim() -cne "$portableHash  $([IO.Path]::GetFileName($portable))") {
    throw 'A release asset does not match its SHA-256 file.'
}

if ($components.update) {
    $feedPath = Join-Path $release 'desktop-update-tauri.json'
    $signaturePath = "$installer.sig"
    if (-not (Test-Path -LiteralPath $feedPath -PathType Leaf) -or -not (Test-Path -LiteralPath $signaturePath -PathType Leaf)) {
        throw 'The configured update channel requires its signed feed and installer signature.'
    }
    $feed = Get-Content -Raw -LiteralPath $feedPath | ConvertFrom-Json
    if ($version -cne "v$($feed.version)") { throw 'The signed update manifest version differs from the candidate.' }
    $updateAsset = $feed.platforms.'windows-x86_64'
    $previousKey = $env:VETRA_TAURI_UPDATE_PUBLIC_KEY
    Push-Location (Join-Path $repo 'desktop/src-tauri')
    try {
        $env:VETRA_TAURI_UPDATE_PUBLIC_KEY = $components.update.publicKey
        $result = & cargo run --quiet --locked --release --no-default-features --features update-integrity --bin vetra-verify-update -- $installer $signaturePath
        if ($LASTEXITCODE -ne 0) { throw 'Installer signature verification failed.' }
    } finally {
        $env:VETRA_TAURI_UPDATE_PUBLIC_KEY = $previousKey
        Pop-Location
    }
    $verified = $result | ConvertFrom-Json
    if ($verified.sha256 -cne $updateAsset.sha256 -or $verified.size -ne $updateAsset.size -or $verified.signature -cne $updateAsset.signature) {
        throw 'Installer differs from the formal update manifest.'
    }
} elseif (-not $DownloadOnly -or (Test-Path -LiteralPath (Join-Path $release 'desktop-update-tauri.json')) -or
    (Test-Path -LiteralPath "$installer.sig")) {
    throw 'A candidate without an update channel requires -DownloadOnly and must have no update metadata.'
}

$commit = & gh api "repos/$Repository/commits/$version" --jq '.sha'
if ($LASTEXITCODE -ne 0 -or $commit -cnotmatch '^[a-f0-9]{40}$' -or $commit -cne $components.commit) {
    throw 'The published version ref does not match the candidate source commit.'
}
$changelog = Get-Content -Raw -LiteralPath (Join-Path $repo 'CHANGELOG.md')
$heading = [regex]::Escape($version)
$section = [regex]::Match($changelog, "(?ms)^## $heading\r?\n(.*?)(?=^## |\z)")
if (-not $section.Success -or [string]::IsNullOrWhiteSpace($section.Groups[1].Value)) {
    throw "CHANGELOG.md is missing release notes for $version."
}

$temporary = [IO.Directory]::CreateTempSubdirectory('vetra-github-release-').FullName
$notes = Join-Path $temporary 'release-notes.md'
try {
    Set-Content -LiteralPath $notes -Value $section.Groups[1].Value.Trim() -Encoding utf8NoBOM
    if ($MediaSourceArchive) {
        Add-Content -LiteralPath $notes -Value @'

Windows FFmpeg 及编码依赖的对应源码和构建脚本见附件 `vetra-windows-media-source.zip`。
[FFmpeg.wasm 0.12.10 源码与构建脚本](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v12.15)
'@ -Encoding utf8NoBOM
    }
    & gh release create $version @assets --repo $Repository --verify-tag --title $version --notes-file $notes --latest
    if ($LASTEXITCODE -ne 0) { throw 'GitHub Release publication failed.' }
} finally {
    [IO.File]::Delete($notes)
    [IO.Directory]::Delete($temporary)
}
