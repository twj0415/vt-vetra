#Requires -Version 5.1
<#
.SYNOPSIS
    Select an x64 MinGW-w64 GCC with UCRT and binutils 2.37+ for Windows CGO.

.DESCRIPTION
    Go 1.25 Windows CGO produces broken binaries with older MinGW/binutils.
    MSYS2 UCRT64 is the default. A standalone compatible GCC can be selected
    with an absolute path in CC. The compiler directory is added to PATH
    for the current process after validation.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

function Invoke-Versioned([string]$FilePath, [string[]]$ArgumentList) {
    $previousEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        if ($ArgumentList -and $ArgumentList.Count -gt 0) {
            return & $FilePath @ArgumentList
        }
        return & $FilePath
    }
    finally {
        $ErrorActionPreference = $previousEap
    }
}

$explicitCompiler = ([string]$env:CC).Trim('"')
$gccPath = if ($explicitCompiler -match '^(?:[A-Za-z]:[\\/]|\\\\)') {
    $explicitCompiler
} else {
    $compilerDirectories = @(
        if ($env:MSYSTEM_PREFIX) { Join-Path $env:MSYSTEM_PREFIX 'bin' }
        if ($env:MSYS2_ROOT) { Join-Path $env:MSYS2_ROOT 'ucrt64/bin' }
        Join-Path $env:SystemDrive 'msys64/ucrt64/bin'
    )
    foreach ($directory in $compilerDirectories) {
        $candidate = Join-Path $directory 'gcc.exe'
        if ((Test-Path -LiteralPath $candidate -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $directory 'ld.exe') -PathType Leaf)) {
            $candidate
            break
        }
    }
}

if (-not $gccPath) {
    throw @"
MSYS2 UCRT64 gcc.exe and ld.exe were not found under $($compilerDirectories -join ', ').
Install the GCC and binutils packages in MSYS2 UCRT64, set MSYS2_ROOT to a custom MSYS2 installation, or set CC to the absolute path of a compatible gcc.exe.
"@
}

$preferredRoot = Split-Path -Parent $gccPath
$ldPath = Join-Path $preferredRoot 'ld.exe'
if (-not (Test-Path -LiteralPath $gccPath -PathType Leaf) -or -not (Test-Path -LiteralPath $ldPath -PathType Leaf)) {
    throw "GCC or its companion linker was not found: $gccPath, $ldPath."
}

if (-not ('Vetra.Build.WindowsErrorMode' -as [type])) {
    Add-Type -Namespace Vetra.Build -Name WindowsErrorMode -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern uint GetErrorMode();
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern uint SetErrorMode(uint mode);
'@
}
$originalPath = $env:PATH
$env:PATH = "$preferredRoot;$originalPath"
$originalMode = [Vetra.Build.WindowsErrorMode]::GetErrorMode()
# GCC launches cc1 and as. Inherit this mode so a DLL load failure returns without a dialog.
$null = [Vetra.Build.WindowsErrorMode]::SetErrorMode($originalMode -bor 0x0003)
$toolchainHint = 'Use a complete MSYS2 UCRT64 installation with GCC and binutils, or set CC to a complete compatible toolchain.'
try {
    $gccVersion = ([string]((Invoke-Versioned -FilePath $gccPath -ArgumentList @('-dumpversion')) | Select-Object -First 1)).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $gccVersion) {
        throw "Could not start GCC at $gccPath (exit $LASTEXITCODE). $toolchainHint"
    }
    $compilerMacros = '' | & $gccPath -dM -E -x c -include _mingw.h -
    if ($LASTEXITCODE -ne 0) {
        throw "GCC preprocessing failed at $gccPath (exit $LASTEXITCODE). $toolchainHint"
    }
    if (-not ($compilerMacros -cmatch '^#define _UCRT\b') -or -not ($compilerMacros -cmatch '^#define __x86_64__\b')) {
        throw "GCC at $gccPath must target x64 Windows with MinGW-w64 and UCRT."
    }

    $ldOutput = Invoke-Versioned -FilePath $ldPath -ArgumentList @('--version')
    $ldFirstLine = ([string]($ldOutput | Select-Object -First 1)).Trim()
    if ($LASTEXITCODE -ne 0 -or $ldFirstLine -notmatch '(\d+)\.(\d+)') {
        throw "Could not read the binutils version from $ldPath (exit $LASTEXITCODE): $ldFirstLine. $toolchainHint"
    }
    if ([version]$Matches[0] -lt [version]'2.37') {
        throw "ld at $ldPath reports $ldFirstLine. Go Windows CGO requires binutils 2.37 or newer for DWARF 5."
    }

    $linkProbe = Join-Path ([IO.Path]::GetTempPath()) ('vetra-cgo-' + [guid]::NewGuid().ToString('N') + '.exe')
    $previousErrorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $linkOutput = 'int main(void) { return 0; }' | & $gccPath -gdwarf-5 -x c - -o $linkProbe 2>&1
        $linkExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorPreference
        [IO.File]::Delete($linkProbe)
    }
    if ($linkExit -ne 0) {
        $linkHint = if ($preferredRoot -match '[^\x00-\x7F]') {
            ' This GCC is under a non-ASCII path. Install it in an ASCII-only directory and update CC.'
        } else { '' }
        throw "GCC could not link a test executable (exit $linkExit).$linkHint $toolchainHint`n$($linkOutput -join "`n")"
    }
} catch {
    $env:PATH = $originalPath
    throw
} finally {
    $null = [Vetra.Build.WindowsErrorMode]::SetErrorMode($originalMode)
}

$env:CC = if ($gccPath -match '\s') { '"' + $gccPath + '"' } else { $gccPath }
$env:CGO_ENABLED = "1"

Write-Host "Using DWARF 5 CGO compiler $gccPath (gcc $gccVersion, $ldFirstLine)"
