$ErrorActionPreference = 'Stop'
$root = $env:CLUSKIT_PRIVATE_ROOT
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$allowed = @($me.Value, 'S-1-5-18', 'S-1-5-32-544')
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.SetOwner($me)
foreach ($id in $allowed) {
    $sid = [Security.Principal.SecurityIdentifier]::new($id)
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
}
foreach ($part in @('', 'data', 'electron', 'data\agents')) {
    $path = if ($part) { Join-Path $root $part } else { $root }
    if (![IO.Directory]::Exists($path)) {
        [void][IO.Directory]::CreateDirectory($path, $acl)
    }
    $dir = Get-Item -LiteralPath $path -Force
    if (!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unsafe application directory'
    }
    $actual = Get-Acl -LiteralPath $path
    if ($actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $me.Value) {
        throw 'Unexpected application directory owner'
    }
    $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$rules.Count) { throw 'Missing access rules' }
    foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) {
            throw 'Unexpected application directory access'
        }
    }
}
