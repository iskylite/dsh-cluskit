# Windows x64, Windows PowerShell 5.1 or PowerShell 7. No global npm installs.
[CmdletBinding()]
param([string]$OutDir = (Join-Path $PSScriptRoot 'dist'), [switch]$Check)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Run in a 64-bit PowerShell on Windows x64.'
}
$inputFiles = @(
    'package.json', 'pnpm-lock.yaml', 'scripts/windows/build.mjs',
    'scripts/windows/package-lock.json', 'scripts/windows/app/main.cjs',
    'third_party/deepseek-harness/packages/bundle/web-app/cordis.patch.yml'
)
foreach ($file in $inputFiles) {
    if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $file) -PathType Leaf)) {
        throw "Missing $file. Extract the complete Windows source ZIP, or initialize the Git submodule."
    }
}
if ($Check) { Write-Host 'Windows x64 and source inputs found.'; return }
$destination = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir))
$work = Join-Path ([IO.Path]::GetTempPath()) ('ck-' + [guid]::NewGuid().ToString('N').Substring(0,10))
$oldPath = $env:PATH
$oldProgress = $ProgressPreference
[void](New-Item -ItemType Directory -Path $work)
try {
    $name = 'node-v24.22.3-win-x64'
    $zip = Join-Path $work 'node.zip'
    Write-Host 'Downloading Node.js 24.22.3 x64...'
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v24.22.3/$name.zip" -OutFile $zip
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f') {
        throw 'Unexpected Node.js archive checksum.'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath $work
    $node = Join-Path $work $name
    $env:PATH = "$node;$oldPath"
    & "$node\node.exe" "$PSScriptRoot\scripts\windows\build.mjs" $work $destination
    if ($LASTEXITCODE -ne 0) { throw "Windows build failed (exit $LASTEXITCODE)." }
} finally {
    $env:PATH = $oldPath
    $ProgressPreference = $oldProgress
    # Node removes junctions without following them into the workspace.
    if (Test-Path -LiteralPath "$work\node-v24.22.3-win-x64\node.exe") {
        & "$work\node-v24.22.3-win-x64\node.exe" -e "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true,maxRetries:3})" "$work\src"
    }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
