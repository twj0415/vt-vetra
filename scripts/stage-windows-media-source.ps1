#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $BuildDirectory,
    [Parameter(Mandatory)][string] $SourceArchive
)

$ErrorActionPreference = 'Stop'
$build = (Resolve-Path -LiteralPath $BuildDirectory).Path
$archive = Get-Item -LiteralPath $SourceArchive
if ($archive.PSIsContainer -or $archive.Name -cne 'vetra-windows-media-source.zip') {
    throw 'Expected vetra-windows-media-source.zip.'
}
$runtime = Join-Path $archive.DirectoryName 'media-runtime'
if (Test-Path -LiteralPath $runtime) { throw "Media runtime already exists: $runtime" }
$stage = Join-Path $archive.DirectoryName ('.media-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($stage)
try {
    foreach ($name in 'ffmpeg.exe','ffprobe.exe') {
        Copy-Item -LiteralPath (Join-Path $build "ffmpeg-8.0.1/$name") -Destination $stage
    }
    Copy-Item -LiteralPath (Join-Path $build 'ffmpeg-8.0.1/COPYING.GPLv3') -Destination (Join-Path $stage 'LICENSE')
    $readme = @'
FFmpeg 8.0.1-vetra for Windows x64
Built from FFmpeg 8.0.1 with static x264 and x265 encoders.
Corresponding source, build instructions and library licenses are provided
in vetra-windows-media-source.zip alongside the Vetra desktop downloads.
'@
    Set-Content -LiteralPath (Join-Path $stage 'README.txt') -Value $readme -Encoding utf8NoBOM
    $manifest = [ordered]@{
        version = '8.0.1'
        license = 'GPL-3.0-or-later'
        sourceArchive = $archive.Name
        sourceArchiveSha256 = (Get-FileHash -LiteralPath $archive.FullName).Hash.ToLowerInvariant()
        binarySHA256 = (Get-FileHash -LiteralPath (Join-Path $stage 'ffmpeg.exe')).Hash.ToLowerInvariant()
        probeSHA256 = (Get-FileHash -LiteralPath (Join-Path $stage 'ffprobe.exe')).Hash.ToLowerInvariant()
    }
    $manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $stage 'manifest.json') -Encoding utf8NoBOM
    [IO.Directory]::Move($stage, $runtime)
} catch {
    if ((Resolve-Path -LiteralPath $stage).Path -eq $stage -and (Split-Path -Parent $stage) -eq $archive.DirectoryName) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
    throw
}
Write-Output $runtime
