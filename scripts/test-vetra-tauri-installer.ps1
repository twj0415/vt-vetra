#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $ReleaseDirectory,
    [Parameter(Mandatory)][string] $MakeNsis,
    [switch] $RelaunchOnly,
    [switch] $WebViewPreflightOnly
)

$ErrorActionPreference = 'Stop'
if ($RelaunchOnly -and $WebViewPreflightOnly) { throw 'Select one installer test mode.' }
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$release = (Resolve-Path -LiteralPath $ReleaseDirectory).Path
$payload = Join-Path $release 'payload'
$rootFiles = Join-Path $release 'installed-root-files.txt'
$manifest = Get-Content -Raw -LiteralPath (Join-Path $payload 'vetra-components.json') | ConvertFrom-Json
$id = [guid]::NewGuid().ToString('N')
$root = (New-Item -ItemType Directory -Path (Join-Path $repo ".local/tauri-installer-$id")).FullName
$registry = "HKCU:\Software\Vetra\InstallerFixture\$id"
$stateRegistry = "HKCU:\Software\Vetra\InstallerFixtureState\$id"
$installer = Join-Path $root 'candidate-setup.exe'
$install = Join-Path $root 'custom/vetra'
$data = (New-Item -ItemType Directory -Path (Join-Path $root 'workspace')).FullName
$sentinel = Join-Path $data 'data.txt'
Set-Content -LiteralPath $sentinel -Value $id -NoNewline
Write-Host "Isolated acceptance directory $root"

function Build-Installer([string] $InputFiles, [string] $RootFilesList, [string] $OutputFile, [string] $BuildVersion, [switch] $FixtureWebView) {
    $paths = @(Get-ChildItem -LiteralPath $InputFiles -File -Recurse | ForEach-Object {
        [IO.Path]::GetRelativePath($InputFiles, $_.FullName)
    })
    $uninstallFiles = Join-Path $root 'uninstall-files.nsh'
    & (Join-Path $PSScriptRoot 'installers/write-windows-uninstall-files.ps1') -Paths $paths -OutputPath $uninstallFiles
    $arguments = @('-V2', '-INPUTCHARSET', 'UTF8', "-DPAYLOAD=$InputFiles", "-DROOTFILES=$RootFilesList", "-DUNINSTALLFILES=$uninstallFiles", "-DOUTPUT=$OutputFile", "-DVERSION=$BuildVersion", "-DVETRA_TEST_ROOT=$root", "-DVETRA_TEST_ID=$id")
    if ($FixtureWebView) { $arguments += '-DVETRA_TEST_WEBVIEW2' }
    & $MakeNsis @arguments (Join-Path $PSScriptRoot 'installers/windows.nsi')
    if ($LASTEXITCODE -ne 0) { throw 'NSIS fixture compilation failed.' }
}

function Run-Installer([string] $Executable, [string] $Arguments, [int] $ExpectedExit = 0) {
    $process = Start-Process -FilePath $Executable -ArgumentList $Arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne $ExpectedExit) { throw "Unexpected installer exit $($process.ExitCode)" }
}

if ($WebViewPreflightOnly) {
    $probePayload = (New-Item -ItemType Directory -Path (Join-Path $root 'preflight-payload')).FullName
    $probeRootFiles = Join-Path $root 'preflight-root-files.txt'
    $probeFiles = @('Vetra.exe', 'vetra-sidecar.exe', 'vetra-components.json')
    $probeFiles | Set-Content -LiteralPath $probeRootFiles -Encoding utf8NoBOM
    foreach ($name in $probeFiles) {
        Set-Content -LiteralPath (Join-Path $probePayload $name) -Value 'installer preflight fixture'
    }
    $webViewRegistry = "HKCU:\Software\Vetra\InstallerFixtureWebView2\$id"
    $version = $manifest.version.Substring(1)
    Build-Installer $probePayload $probeRootFiles $installer $version -FixtureWebView
    try {
        foreach ($registeredVersion in @($null, '', '0.0.0.0')) {
            if ($null -ne $registeredVersion) {
                $null = New-Item -Path $webViewRegistry -Force
                $null = New-ItemProperty -LiteralPath $webViewRegistry -Name pv -Value $registeredVersion -PropertyType String -Force
            }
            Run-Installer $installer "/S /D=$install" 3
            if ((Test-Path -LiteralPath $install) -or (Test-Path -LiteralPath $registry) -or
                (Test-Path -LiteralPath $stateRegistry) -or (Get-Content -Raw -LiteralPath $sentinel) -cne $id) {
                throw 'WebView2 preflight allowed an installation write without a registered runtime.'
            }
        }
        $paths = Get-ChildItem -LiteralPath (Join-Path $root 'logs') -Filter '*.log' | Select-Object -ExpandProperty FullName
        $missing = @(Select-String -LiteralPath $paths -Pattern 'Microsoft Edge WebView2 Runtime is not registered')
        if ($missing.Count -ne 3) { throw 'Missing WebView2 runtime diagnostics.' }

        Set-ItemProperty -LiteralPath $webViewRegistry -Name pv -Value '123.0.0.0'
        Run-Installer $installer "/S /D=$install"
        if ((Get-ItemProperty -LiteralPath $registry).InstallLocation -ne $install) { throw 'A registered WebView2 runtime did not pass preflight.' }
        Run-Installer (Join-Path $install 'Uninstall.exe') '/S'
    } finally {
        if (Test-Path -LiteralPath $webViewRegistry) { Remove-Item -LiteralPath $webViewRegistry }
    }
    Write-Host 'PASS missing, empty and zero WebView2 registrations block installation before any writes'
    Write-Output $root
    return
}

if ($RelaunchOnly) {
    $probePayload = (New-Item -ItemType Directory -Path (Join-Path $root 'probe-payload')).FullName
    $probe = Join-Path $probePayload 'Vetra.exe'
    $scriptPath = Join-Path $root 'relaunch-probe.nsi'
    @'
Unicode true
!include "FileFunc.nsh"
Name "Vetra relaunch fixture"
OutFile "${PROBE}"
RequestExecutionLevel user
SilentInstall silent
Section
  ${GetParameters} $0
  StrCmp $0 "--check-webview-runtime" 0 +3
    SetErrorLevel 0
    Quit
  FileOpen $0 "$EXEDIR\relaunched.txt" w
  FileWriteUTF16LE $0 "$EXEDIR"
  FileClose $0
SectionEnd
'@ | Set-Content -LiteralPath $scriptPath -Encoding utf8NoBOM
    & $MakeNsis '-V2' "-DPROBE=$probe" $scriptPath
    if ($LASTEXITCODE -ne 0) { throw 'Relaunch probe compilation failed.' }
    $probeRootFiles = Join-Path $root 'probe-root-files.txt'
    @('Vetra.exe', 'vetra-sidecar.exe', 'vetra-components.json') | Set-Content -LiteralPath $probeRootFiles -Encoding utf8NoBOM
    Set-Content -LiteralPath (Join-Path $probePayload 'vetra-sidecar.exe') -Value 'not used by the relaunch probe'
    Set-Content -LiteralPath (Join-Path $probePayload 'vetra-components.json') -Value '{}'
    $version = $manifest.version.Substring(1)
    $previousInstaller = Join-Path $root 'relaunch-previous-setup.exe'
    Build-Installer $probePayload $probeRootFiles $previousInstaller '1.7.33'
    Run-Installer $previousInstaller "/S /D=$install"
    $marker = Join-Path $install 'relaunched.txt'
    if (Test-Path -LiteralPath $marker) { throw 'A silent install without /UPDATE relaunched the application.' }

    Build-Installer $probePayload $probeRootFiles $installer $version
    Run-Installer $installer '/S /UPDATE'
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        $launchedFrom = Get-Content -Raw -Encoding Unicode -LiteralPath $marker -ErrorAction SilentlyContinue
        if ($launchedFrom -ceq $install) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($launchedFrom -cne $install) { throw 'Installer did not relaunch from the registered directory.' }

    Set-Content -LiteralPath $probe -Value 'not a Windows executable'
    $failureInstaller = Join-Path $root 'relaunch-failure-setup.exe'
    $webViewRegistry = "HKCU:\Software\Vetra\InstallerFixtureWebView2\$id"
    Build-Installer $probePayload $probeRootFiles $failureInstaller $version -FixtureWebView
    try {
        $null = New-Item -Path $webViewRegistry -Force
        Set-ItemProperty -LiteralPath $webViewRegistry -Name pv -Value '123.0.0.0'
        Run-Installer $failureInstaller '/S /UPDATE' 4
    } finally {
        Remove-Item -LiteralPath $webViewRegistry -ErrorAction SilentlyContinue
    }
    $paths = Get-ChildItem -LiteralPath (Join-Path $root 'logs') -Filter '*.log' | Select-Object -ExpandProperty FullName
    foreach ($pattern in @('^relaunch: started ', '^relaunch: could not launch ')) {
        if (-not (Select-String -LiteralPath $paths -Pattern $pattern)) { throw "Missing installer log event: $pattern" }
    }
    $registration = Get-ItemProperty -LiteralPath $registry
    if ($registration.InstallLocation -ne $install -or $registration.DisplayVersion -ne $version -or
        (Test-Path -LiteralPath $stateRegistry) -or
        (Get-Content -Raw -LiteralPath $sentinel) -cne $id) {
        throw 'Relaunch failure changed completed installation state or workspace data.'
    }
    Run-Installer (Join-Path $install 'Uninstall.exe') '/S'
    Write-Host 'PASS silent update launches the installed image and reports restart failure after registration'
    Write-Output $root
    return
}

function Stop-InstallerAt([string] $Arguments, [string] $LogPattern) {
    $logs = Join-Path $root 'logs'
    $previousLogs = @(Get-ChildItem -LiteralPath $logs -Filter '*.log' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
    $process = Start-Process -FilePath $installer -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    try {
        $deadline = [DateTime]::UtcNow.AddMinutes(3)
        while (-not $process.HasExited -and [DateTime]::UtcNow -lt $deadline) {
            $checkpoint = Get-ChildItem -LiteralPath $logs -Filter '*.log' -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -notin $previousLogs } |
                Select-String -Pattern $LogPattern | Select-Object -First 1
            if ($checkpoint) { return $checkpoint }
            Start-Sleep -Milliseconds 200
        }
        if ($process.HasExited) { throw "Installer exited with $($process.ExitCode) before checkpoint $LogPattern." }
        throw "Installer did not reach checkpoint $LogPattern before the deadline."
    } finally {
        if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
}

function Assert-Candidate {
    $registration = Get-ItemProperty -LiteralPath $registry
    if ($registration.InstallLocation -ne $install -or $registration.DisplayVersion -ne $manifest.version.Substring(1)) {
        throw 'Install path or version registration changed.'
    }
    $shortcutPath = Join-Path $root 'desktop/Vetra.lnk'
    $startMenuPath = Join-Path $root 'programs/Vetra/Vetra.lnk'
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in @($shortcutPath, $startMenuPath)) {
        if (-not (Test-Path -LiteralPath $link) -or $shell.CreateShortcut($link).TargetPath -ne (Join-Path $install 'Vetra.exe')) {
            throw 'Shortcut did not retain the installed executable target.'
        }
    }
    foreach ($file in $manifest.files) {
        $actual = Get-Item -LiteralPath (Join-Path $install $file.path)
        if ($actual.Length -ne $file.size -or (Get-FileHash -LiteralPath $actual.FullName).Hash.ToLowerInvariant() -cne $file.sha256) {
            throw "Installed component mismatch: $($file.path)"
        }
    }
    if ((Get-Content -Raw -LiteralPath $sentinel) -cne $id) { throw 'Workspace data was modified.' }
    if (Test-Path -LiteralPath $stateRegistry) { throw 'A successful install left pending installer state.' }
}

Build-Installer $payload $rootFiles $installer $manifest.version.Substring(1)
Run-Installer $installer "/S /D=$install"
Assert-Candidate
Run-Installer (Join-Path $install 'Uninstall.exe') '/S'
if (Test-Path -LiteralPath $registry) { throw 'Uninstall left an install registration.' }
if (Test-Path -LiteralPath (Join-Path $root 'desktop/Vetra.lnk')) { throw 'Uninstall left a desktop shortcut.' }
if (Test-Path -LiteralPath (Join-Path $install 'third-party-licenses')) { throw 'Uninstall left bundled notice files.' }
Write-Host 'PASS clean install, component hashes, shortcuts and uninstall'

$preservationInstall = Join-Path $root 'preserve/vetra'
Run-Installer $installer "/S /D=$preservationInstall"
$nestedNote = Join-Path $preservationInstall 'cli/user/note.txt'
$null = New-Item -ItemType Directory -Path (Split-Path -Parent $nestedNote)
Set-Content -LiteralPath $nestedNote -Value $id -NoNewline
Run-Installer (Join-Path $preservationInstall 'Uninstall.exe') '/S'
if ((Get-Content -Raw -LiteralPath $nestedNote) -cne $id) { throw 'Uninstall removed an unowned nested file.' }
foreach ($file in $manifest.files) {
    if (Test-Path -LiteralPath (Join-Path $preservationInstall $file.path)) {
        throw "Uninstall left a packaged file behind: $($file.path)"
    }
}
Write-Host 'PASS uninstall preserves an unowned file under a packaged directory'

$null = Stop-InstallerAt "/S /TEST_STOP_BEFORE_REGISTRATION /D=$install" '^activate: fixture interruption: activated='
if ((Test-Path -LiteralPath $registry) -or (Get-ItemProperty -LiteralPath $stateRegistry).PendingLocation -ne $install -or
    -not (Test-Path -LiteralPath (Join-Path $install 'Vetra.exe'))) {
    throw 'Unexpected installer state before first registration.'
}
Run-Installer $installer '/S'
Assert-Candidate
Run-Installer (Join-Path $install 'Uninstall.exe') '/S'
Write-Host 'PASS repair after interrupted first registration at the original custom location'

Run-Installer $installer "/S /D=$install"
Remove-Item -LiteralPath (Join-Path $install 'vetra-components.json')
$userNote = Join-Path $install 'fixture-user-note.txt'
Set-Content -LiteralPath $userNote -Value $id -NoNewline
Run-Installer $installer '/S'
Assert-Candidate
$preserved = @(Get-ChildItem -LiteralPath (Split-Path -Parent $install) -File -Recurse -Filter 'fixture-user-note.txt')
if ($preserved.Count -ne 1 -or $preserved[0].DirectoryName -eq $install -or
    (Get-Content -Raw -LiteralPath $preserved[0].FullName) -cne $id -or
    @(Get-ChildItem -LiteralPath $preserved[0].DirectoryName -Force -File).Count -ne 1 -or
    -not (Test-Path -LiteralPath (Join-Path $preserved[0].DirectoryName 'cli/vetra.exe'))) {
    throw 'Updating a root-list installation did not retire the shipped files and preserve the user file.'
}
Write-Host 'PASS root-list installation replacement preserves user files'

$restoreNote = Join-Path $install 'fixture-restore-note.txt'
Set-Content -LiteralPath $restoreNote -Value $id -NoNewline
$null = Stop-InstallerAt '/S /TEST_STOP_AFTER_BACKUP' '^activate: fixture interruption: backup='
if (Test-Path -LiteralPath $install) { throw 'Program directory still exists after backup.' }
# The installer log is encoded in the Windows code page. Read the recovery path from the registry.
$backup = (Get-ItemProperty -LiteralPath $stateRegistry -Name PendingBackup).PendingBackup
if (-not $backup -or (Split-Path -Parent $backup) -ne (Split-Path -Parent $install) -or
    -not (Test-Path -LiteralPath (Join-Path $backup 'Vetra.exe'))) {
    throw 'Installer did not record a backup containing the previous program files.'
}
if ((Split-Path -Leaf $backup) -notlike '.vetra-rollback-*' -or
    (Get-Content -Raw -LiteralPath (Join-Path $backup '.vetra-rollback')) -cne "Vetra rollback v1`r`n") {
    throw 'Interrupted Tauri backup cannot be identified by startup cleanup.'
}
$null = Stop-InstallerAt '/S /TEST_STOP_AFTER_RESTORE' '^recover: fixture interruption: restored='
if ((Test-Path -LiteralPath $backup) -or
    (Test-Path -LiteralPath (Join-Path $install '.vetra-rollback')) -or
    -not (Test-Path -LiteralPath (Join-Path $install 'Vetra.exe')) -or
    (Get-Content -Raw -LiteralPath $restoreNote) -cne $id) {
    throw 'Installer did not restore the previous package and its files before staging.'
}
Run-Installer $installer '/S'
Assert-Candidate
Run-Installer $installer '/S'
Assert-Candidate
Write-Host 'PASS interrupted activation, recovery before staging and repeated repair'

Run-Installer (Join-Path $install 'Uninstall.exe') '/S'
if ((Test-Path -LiteralPath $registry) -or (Get-Content -Raw -LiteralPath $sentinel) -cne $id) { throw 'Uninstall changed fixture data or retained registration.' }
Write-Output $root
