#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $PluginRoot,
    [Parameter(Mandatory)][string] $Destination
)

$ErrorActionPreference = 'Stop'
$sources = @(Get-ChildItem -LiteralPath $PluginRoot -Directory | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName 'manifest.json') -PathType Leaf
} | Sort-Object Name)
if ($sources.Count -eq 0) { throw 'No official plugin manifests found.' }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
[void][IO.Directory]::CreateDirectory($Destination)
$expected = foreach ($source in $sources) {
    $name = "$($source.Name).vetra-plugin"
    $prefix = $source.FullName + [IO.Path]::DirectorySeparatorChar
    $files = foreach ($entry in 'manifest.json', 'README.md', 'docs', 'assets', 'web', 'backend', 'LICENSE') {
        $path = Join-Path $source.FullName $entry
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            Get-Item -LiteralPath $path
        } elseif (Test-Path -LiteralPath $path -PathType Container) {
            Get-ChildItem -LiteralPath $path -File -Recurse
        }
    }
    $archivePath = Join-Path $Destination $name
    $temporary = Join-Path $Destination ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        $archive = [IO.Compression.ZipFile]::Open($temporary, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($file in ($files | Sort-Object FullName)) {
                $relative = $file.FullName.Substring($prefix.Length).Replace('\', '/')
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $relative)
            }
        } finally {
            $archive.Dispose()
        }
        if ([IO.File]::Exists($archivePath)) {
            [IO.File]::Replace($temporary, $archivePath, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($temporary, $archivePath)
        }
    } finally {
        [IO.File]::Delete($temporary)
    }
    $name
}

Get-ChildItem -LiteralPath $Destination -File -Filter '*.vetra-plugin' |
    Where-Object { $_.Name -cnotin $expected } |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName }
