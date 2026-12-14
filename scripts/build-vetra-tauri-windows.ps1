#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $NodeRuntime,
    [string] $MediaArchive,
    [string] $MediaRuntimeDirectory,
    [string] $MakeNsis = 'makensis',
    [string] $Version,
    [switch] $PayloadOnly
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'This build requires native Windows x64.'
}
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tauri = Join-Path $repo 'desktop/src-tauri'
$target = Join-Path $tauri 'target'
$pluginRoot = Join-Path $repo 'plugin-packages'
$plugins = & (Join-Path $PSScriptRoot 'resolve-official-plugin-archives.ps1') -PluginRoot $pluginRoot
$NodeRuntime = (Resolve-Path -LiteralPath $NodeRuntime).Path
if ($MediaArchive) { $MediaArchive = (Resolve-Path -LiteralPath $MediaArchive).Path }
if ($MediaRuntimeDirectory) {
    if ($MediaArchive) { throw 'Select one Windows media runtime source.' }
    $MediaRuntimeDirectory = (Resolve-Path -LiteralPath $MediaRuntimeDirectory).Path
}
$repoVersion = ([IO.File]::ReadAllText((Join-Path $repo 'VERSION'))).Trim()
if (-not $Version) { $Version = $repoVersion }
if ($Version -notmatch '^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$') { throw 'Expected a stable v-prefixed version.' }
$updateSettings = $null
if ($null -ne $env:VETRA_TAURI_UPDATE_FEED -or $null -ne $env:VETRA_TAURI_UPDATE_PUBLIC_KEY) {
    $endpoint = $null
    if (-not [uri]::TryCreate($env:VETRA_TAURI_UPDATE_FEED, [UriKind]::Absolute, [ref]$endpoint) -or
        $endpoint.Scheme -cne 'https' -or -not $endpoint.Host -or $endpoint.UserInfo -or
        $endpoint.Query -or $endpoint.Fragment -or [string]::IsNullOrWhiteSpace($env:VETRA_TAURI_UPDATE_PUBLIC_KEY)) {
        throw 'Configure a plain HTTPS updater endpoint and its public key together.'
    }
    $updateSettings = [ordered]@{
        endpoint = $endpoint.AbsoluteUri
        publicKey = $env:VETRA_TAURI_UPDATE_PUBLIC_KEY.Trim()
    }
}
$commit = [string](& git -C $repo rev-parse HEAD)
if ($LASTEXITCODE -ne 0) { throw 'Cannot determine source commit.' }
$buildTime = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
$buildIdentity = "$Version/$commit/$buildTime/$([guid]::NewGuid())"
$buildId = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($buildIdentity))).ToLowerInvariant()
$output = Join-Path $target "releases/$Version-$($buildId.Substring(0,12))"
$payload = Join-Path $output 'payload'
$null = New-Item -ItemType Directory -Path (Join-Path $payload 'cli')

function Invoke-Checked([string] $Tool, [string[]] $Arguments) {
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Tool failed (exit $LASTEXITCODE)." }
}

$variables = @('CANVAS_BUILD_VERSION', 'VETRA_FULL_MEDIA_RESOURCES', 'VITE_CANVAS_BACKEND_URL',
    'TAURI_CONFIG', 'VETRA_DESKTOP_VERSION', 'VETRA_DESKTOP_BUILD_ID',
    'VETRA_NODE_RUNTIME', 'GOOS', 'GOARCH', 'CC', 'CGO_ENABLED', 'Path', 'CARGO_ENCODED_RUSTFLAGS')
$original = @{}
foreach ($key in $variables) { $original[$key] = [Environment]::GetEnvironmentVariable($key) }
try {
    & (Join-Path $PSScriptRoot 'assert-windows-dwarf5-cgo.ps1')
    $env:CANVAS_BUILD_VERSION = $Version
    $env:VETRA_FULL_MEDIA_RESOURCES = '1'
    $env:VITE_CANVAS_BACKEND_URL = $null
    $env:VETRA_NODE_RUNTIME = $NodeRuntime
    $env:VETRA_DESKTOP_VERSION = $Version
    $env:VETRA_DESKTOP_BUILD_ID = $buildId
    $env:GOOS = 'windows'
    $env:GOARCH = 'amd64'
    $config = Get-Content -Raw -LiteralPath (Join-Path $tauri 'tauri.conf.json') | ConvertFrom-Json -AsHashtable
    $config.version = $Version.Substring(1)
    $env:TAURI_CONFIG = $config | ConvertTo-Json -Depth 20 -Compress

    Push-Location (Join-Path $repo 'web')
    try {
        Invoke-Checked bun @('install', '--frozen-lockfile')
        Invoke-Checked bun @('x', '--no-install', 'vite', 'build', '--outDir', (Join-Path $target 'release-ui'), '--emptyOutDir', '--logLevel', 'warn')
    } finally { Pop-Location }
    if (-not (Test-Path -LiteralPath (Join-Path $target 'release-ui/index.html') -PathType Leaf)) {
        throw 'Missing desktop entry document.'
    }

    Push-Location (Join-Path $repo 'backend')
    try {
        $goFlags = "-X infinite-canvas/backend/internal/buildinfo.Version=$Version -X infinite-canvas/backend/internal/buildinfo.Commit=$commit -X infinite-canvas/backend/internal/buildinfo.BuildTime=$buildTime"
        Invoke-Checked go @('build', '-trimpath', '-ldflags', "$goFlags -X main.sidecarBuildID=$buildId", '-o', (Join-Path $payload 'vetra-sidecar.exe'), './cmd/desktop-sidecar')
        Invoke-Checked go @('build', '-trimpath', '-ldflags', $goFlags, '-o', (Join-Path $payload 'cli/vetra.exe'), './cmd/vetra')
    } finally { Pop-Location }

    Push-Location $tauri
    try {
        $triple = 'x86_64-pc-windows-msvc'
        # Keep the installer independent of a separately installed MSVC redistributable.
        $env:CARGO_ENCODED_RUSTFLAGS = @('-C', 'target-feature=+crt-static') -join [char]0x1f
        Invoke-Checked cargo @('build', '--locked', '--release', '--target', $triple, '--features', 'windows-release', '--bin', 'vetra-desktop')
        Copy-Item -LiteralPath (Join-Path $target "$triple/release/vetra-desktop.exe") -Destination (Join-Path $payload 'Vetra.exe')
    } finally { Pop-Location }

    Invoke-Checked bun @((Join-Path $PSScriptRoot 'package-agent-host.mjs'), 'windows/amd64', (Join-Path $payload 'agent-host'))
    $mediaArgs = @{ Destination = (Join-Path $payload 'media-runtime') }
    if ($MediaArchive) { $mediaArgs.ArchivePath = $MediaArchive }
    if ($MediaRuntimeDirectory) { $mediaArgs.RuntimeDirectory = $MediaRuntimeDirectory }
    & (Join-Path $PSScriptRoot 'package-media-runtime-windows.ps1') @mediaArgs
    if ($MediaRuntimeDirectory -and -not $PayloadOnly) {
        $sourceArchive = Join-Path (Split-Path -Parent $MediaRuntimeDirectory) 'vetra-windows-media-source.zip'
        Copy-Item -LiteralPath $sourceArchive -Destination $output
    }

    $pluginOutput = (New-Item -ItemType Directory -Path (Join-Path $payload 'plugin-packages')).FullName
    foreach ($plugin in $plugins) { Copy-Item -LiteralPath $plugin -Destination $pluginOutput }
    Copy-Item -LiteralPath (Join-Path $repo 'LICENSE'), (Join-Path $repo 'NOTICE'), (Join-Path $repo 'THIRD_PARTY_NOTICES.md') -Destination $payload
    & (Join-Path $PSScriptRoot 'write-vetra-tauri-release-inventory.ps1') -Payload $payload -NodeRuntime $NodeRuntime
    Copy-Item -LiteralPath (Join-Path $target 'release-ui/BUNDLED-JS-LICENSES.md') -Destination (Join-Path $payload 'third-party-licenses')
    Copy-Item -LiteralPath (Join-Path $repo 'docs/licenses/FFmpeg-WASM-GPL-2.0.txt') -Destination (Join-Path $payload 'third-party-licenses')

    $expectedRoot = @('agent-host', 'cli', 'media-runtime', 'plugin-packages', 'third-party-licenses',
        'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'vetra-dependencies.json', 'vetra-sidecar.exe', 'Vetra.exe')
    $unexpectedRoot = Compare-Object $expectedRoot @(Get-ChildItem -LiteralPath $payload -Force -Name)
    if ($unexpectedRoot) { throw "Unexpected desktop package layout: $unexpectedRoot" }

    $components = @(Get-ChildItem -LiteralPath $payload -File -Recurse | Sort-Object FullName | ForEach-Object {
        [ordered]@{
            path = [IO.Path]::GetRelativePath($payload, $_.FullName).Replace('\', '/')
            size = $_.Length
            sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    })
    $manifest = [ordered]@{
        format = 1; version = $Version; buildId = $buildId; commit = $commit; builtAt = $buildTime
        platform = 'windows-amd64'; protocol = 1; files = $components
    }
    if ($updateSettings) { $manifest.update = $updateSettings }
    $manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $payload 'vetra-components.json') -Encoding utf8NoBOM
    if (-not $PayloadOnly) {
        $rootFiles = Join-Path $output 'installed-root-files.txt'
        Get-ChildItem -LiteralPath $payload -File | Sort-Object Name | Select-Object -ExpandProperty Name |
            Set-Content -LiteralPath $rootFiles -Encoding utf8NoBOM
        $uninstallFiles = Join-Path $output 'uninstall-files.nsh'
        $installer = Join-Path $output "vetra-$Version-windows-amd64-tauri-setup.exe"
        $portable = Join-Path $output "vetra-$Version-windows-amd64-portable.zip"
        $temporaryPortable = "$portable.$([guid]::NewGuid().ToString('N')).tmp"
        try {
            & (Join-Path $PSScriptRoot 'installers/write-windows-uninstall-files.ps1') -Paths (@($components.path) + 'vetra-components.json') -OutputPath $uninstallFiles
            Invoke-Checked $MakeNsis @('-INPUTCHARSET', 'UTF8', "-DPAYLOAD=$payload", "-DOUTPUT=$installer", "-DROOTFILES=$rootFiles", "-DUNINSTALLFILES=$uninstallFiles", "-DVERSION=$($Version.Substring(1))", (Join-Path $PSScriptRoot 'installers/windows.nsi'))

            Add-Type -AssemblyName System.IO.Compression
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $archive = [IO.Compression.ZipFile]::Open($temporaryPortable, [IO.Compression.ZipArchiveMode]::Create)
            try {
                [void]$archive.CreateEntry('.vetra-portable')
                foreach ($file in Get-ChildItem -LiteralPath $payload -File -Recurse | Sort-Object FullName) {
                    $relative = [IO.Path]::GetRelativePath($payload, $file.FullName).Replace('\', '/')
                    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                        $archive, $file.FullName, $relative, [IO.Compression.CompressionLevel]::Optimal)
                }
            } finally {
                $archive.Dispose()
            }

            $archive = [IO.Compression.ZipFile]::OpenRead($temporaryPortable)
            try {
                $marker = $archive.GetEntry('.vetra-portable')
                if ($null -eq $marker -or $marker.Length -ne 0) { throw 'Portable archive launch marker is invalid.' }
                $entries = @($archive.Entries | Where-Object FullName -CNE '.vetra-portable' | Sort-Object FullName)
                $componentManifest = Get-Item -LiteralPath (Join-Path $payload 'vetra-components.json')
                $expected = @($components) + [ordered]@{
                    path = 'vetra-components.json'
                    size = $componentManifest.Length
                    sha256 = (Get-FileHash -LiteralPath $componentManifest.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
                }
                $expected = @($expected | Sort-Object { $_.path })
                if ($entries.Count -ne $expected.Count) { throw 'Portable archive component count differs from the payload manifest.' }
                for ($index = 0; $index -lt $expected.Count; $index++) {
                    $entry = $entries[$index]
                    $component = $expected[$index]
                    if ($entry.FullName -cne $component.path -or $entry.Length -ne $component.size) {
                        throw "Portable archive component differs from its manifest: $($component.path)"
                    }
                    $hash = [Security.Cryptography.SHA256]::Create()
                    $source = $entry.Open()
                    try {
                        $actualHash = [Convert]::ToHexString($hash.ComputeHash($source)).ToLowerInvariant()
                    } finally {
                        $source.Dispose()
                        $hash.Dispose()
                    }
                    if ($actualHash -cne $component.sha256) {
                        throw "Portable archive SHA-256 differs from its manifest: $($component.path)"
                    }
                }
            } finally {
                $archive.Dispose()
            }
            [IO.File]::Move($temporaryPortable, $portable)
        } finally {
            if (Test-Path -LiteralPath $uninstallFiles) { Remove-Item -LiteralPath $uninstallFiles }
            if (Test-Path -LiteralPath $temporaryPortable) { Remove-Item -LiteralPath $temporaryPortable }
        }
        $utf8NoBom = [Text.UTF8Encoding]::new($false)
        foreach ($asset in @($installer, $portable)) {
            $hash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
            $checksum = "$hash  $([IO.Path]::GetFileName($asset))`n"
            [IO.File]::WriteAllText("$asset.sha256", $checksum, $utf8NoBom)
        }
    }
    Write-Output $output
} finally {
    foreach ($key in $variables) { [Environment]::SetEnvironmentVariable($key, $original[$key]) }
}
