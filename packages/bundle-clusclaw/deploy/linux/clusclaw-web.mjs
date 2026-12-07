#!/usr/bin/env node
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const release = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
const node = process.execPath
function check(ok, code){if(!ok)throw Error(code)}
function webArgs(){
  const port='3080'
  const raw=process.env.CLUSCLAW_PUBLIC_URL??'http://127.0.0.1:3080/'
  let url
  try{url=new URL(raw)}catch{throw Error('invalid_clusclaw_public_url')}
  check(raw===url.origin||raw===url.origin+'/', 'clusclaw_public_url_must_be_a_canonical_origin')
  check(url.protocol==='https:'||url.origin==='http://127.0.0.1:3080','public_clusclaw_requires_https')
  return ['--profile','clusclaw-web','--host','127.0.0.1','--port',port,'--no-open','--public-url',url.href,'--trusted-host',url.host]
}
function offlineArgs(args){
  const [operation,path]=args
  check(args.length===2&&['backup','restore'].includes(operation)&&isAbsolute(path)&&!/[\x00-\x1f\x7f]/u.test(path),'usage_clusclaw_backup_or_restore_absolute_directory')
  return ['clusclaw',operation,path]
}
try{
  check(process.platform==='linux'&&typeof process.execve==='function','linux_node24_execve_required')
  const match=/^v24\.(\d+)\.(\d+)$/u.exec(process.version)
  check(match&&(Number(match[1])>22||Number(match[1])===22&&Number(match[2])>=3),'node_24_22_3_or_newer_required')
  check(process.getuid()!==0,'clusclaw_must_not_run_as_root')
  const home=process.env.DSH_HOME
  check(home&&isAbsolute(home)&&resolve(home)===home,'dsh_home_must_be_an_absolute_normalized_path')
  const owner=lstatSync(home)
  check(owner.isDirectory()&&owner.uid===process.getuid()&&(owner.mode&0o077)===0,'dsh_home_must_be_a_private_owned_directory')
  const bootArgs=process.argv.slice(2),service=bootArgs.length===0
  const args=service?webArgs():offlineArgs(bootArgs)
  const req=createRequire(resolve(release,'package.json'))
  const manifest=realpathSync(req.resolve('@deepseek-ai/dsh/package.json'))
  const moduleRoot=dirname(manifest),within=relative(release,moduleRoot)
  check(within&&!isAbsolute(within)&&within!=='..'&&!within.startsWith('..'+sep),'dsh_not_in_release_closure')
  const metadata=JSON.parse(readFileSync(manifest,'utf8'))
  check(metadata.version==='0.2.3-alpha.4'&&metadata.bin?.dsh==='lib/bin.js','unverified_dsh_native_launcher')
  const bootstrap=resolve(release,'scripts/bootstrap-profile.mjs')
  for(const profile of service?['clusclaw-web','clusclaw']:['clusclaw']){
    const result=spawnSync(node,[bootstrap,profile],{cwd:release,env:{...process.env,DSH_HOME:home},stdio:'inherit',timeout:20000})
    check(result.status===0,'clusclaw_profile_bootstrap_failed')
  }
  const env={...process.env,DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1'}
  process.chdir(home)
  process.execve(node,[node,resolve(moduleRoot,metadata.bin.dsh),...args],env)
}catch(e){
  console.error('clusclaw:',e instanceof Error?e.message:String(e))
  process.exitCode=1
}
