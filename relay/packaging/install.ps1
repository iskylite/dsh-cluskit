Add-Type -AssemblyName System.Windows.Forms
try {
    $ErrorActionPreference = 'Stop'
    $bin = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Cluskit\OPS AI Relay'
    $exe = Join-Path $bin 'ops-ai-relay.exe'
    $scheme = 'HKCU:\Software\Classes\opsrelay'
    $command = "$scheme\shell\open\command"
    $invoke = '"{0}" "%1"' -f $exe

    if (Test-Path -LiteralPath $scheme) {
        if (!(Test-Path -LiteralPath $command) -or (Get-Item -LiteralPath $command).GetValue('') -ne $invoke) {
            throw 'The opsrelay URL protocol is already registered to another application.'
        }
    }
    New-Item -ItemType Directory -Force -Path $bin | Out-Null
    if ($env:OPS_RELAY_INSTALLER -ne $exe) {
        Copy-Item -LiteralPath $env:OPS_RELAY_INSTALLER -Destination $exe -Force
    }
    if (!(Test-Path -LiteralPath $command)) {
        New-Item -Path $command -Force | Out-Null
    }
    Set-Item -LiteralPath $scheme -Value 'URL:OPS AI Relay'
    New-ItemProperty -LiteralPath $scheme -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
    Set-Item -LiteralPath $command -Value $invoke
    [void][System.Windows.Forms.MessageBox]::Show('Installed for the current user.', 'OPS AI Relay')
} catch {
    [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'OPS AI Relay')
    exit 1
}
