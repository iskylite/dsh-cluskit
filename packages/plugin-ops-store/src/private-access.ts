import {spawnSync} from 'node:child_process'
import {isAbsolute,join} from 'node:path'
import type {Stats} from 'node:fs'

// Windows mode bits do not describe NTFS access. Use Windows PowerShell's .NET
// Framework APIs, pass literal paths as data and check all entries in one process.
// Only the current owner, SYSTEM and local Administrators may hold grants.
const inspectAcl=String.raw`
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.SecurityIdentifier]
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted = @($user, 'S-1-5-18', 'S-1-5-32-544')
foreach ($path in $env:CLUSKIT_ACL_PATHS.Split([char]10)) {
  $attributes = [System.IO.File]::GetAttributes($path)
  if ($attributes -band [System.IO.FileAttributes]::ReparsePoint) { exit 1 }
  if ($attributes -band [System.IO.FileAttributes]::Directory) {
    $acl = [System.IO.Directory]::GetAccessControl($path)
  } else {
    $acl = [System.IO.File]::GetAccessControl($path)
  }
  if ($acl.GetOwner($sid).Value -ne $user) { exit 1 }
  $ownerGrant = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -ne 'Allow') { continue }
    if ($rule.IdentityReference.Value -notin $trusted) { exit 1 }
    if ($rule.IdentityReference.Value -eq $user) { $ownerGrant = $true }
  }
  if (!$ownerGrant) { exit 1 }
}
[Console]::Write('private')
`

export function windowsPrivateAccess(paths:readonly string[]){
  const root=process.env.SystemRoot
  if(process.platform!=='win32'||!root||!isAbsolute(root)||!paths.length||
    paths.some(path=>!isAbsolute(path)||/[\r\n\0]/u.test(path)))return false
  const command=join(root,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const result=spawnSync(command,['-NoLogo','-NoProfile','-NonInteractive','-Command',inspectAcl],{
    env:{SystemRoot:root,windir:root,CLUSKIT_ACL_PATHS:paths.join('\n')},
    encoding:'utf8',timeout:10000,windowsHide:true
  })
  return result.status===0&&result.stdout==='private'
}

export function privateAccess(path:string,info:Stats){
  return process.platform==='win32'?windowsPrivateAccess([path]):info.uid===process.getuid?.()&&(info.mode&0o077)===0
}
