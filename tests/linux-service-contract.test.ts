import {expect,it} from 'vitest'
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {openRuntimeStore} from '../packages/plugin-ops-store/src/control-plane.ts'

const bundle='packages/bundle-cluskit'
const home='/var/lib/cluskit'
const diagnostic='/var/lib/cluskit-watchdog'
const config='cluskit-control-plane.json'
const launch='/usr/bin/env node /opt/cluskit/current/'
const read=(path:string)=>readFileSync(path,'utf8')
const unit=(name:string)=>read(bundle+'/deploy/linux/cluskit-'+name+'.service')
const directive=(source:string,key:string)=>source.split('\n').filter(line=>line.startsWith(key+'=')).map(line=>line.slice(key.length+1))

it('uses only published first-party entrypoints under current, not checkout-root scripts',async()=>{
 const {requiredProductFiles}=await import(pathToFileURL(join(process.cwd(),'scripts/stage-release.mjs')).href)
 const manifest=JSON.parse(read(bundle+'/package.json')) as {files:string[]}
 expect(directive(unit('web'),'ExecStart')).toEqual([launch+'deploy/linux/cluskit-web.mjs'])
 expect(read(bundle+'/deploy/linux/cluskit-web.mjs')).toContain('scripts/bootstrap-profile.mjs')
 for(const [name,args] of [['watchdog',' --state-dir '+diagnostic],['control-plane','']] as const){
  const script=name+'.mjs'
  expect(directive(unit(name),'ExecStart')).toEqual([launch+bundle+'/'+script+' --home '+home+args])
  expect(manifest.files).toContain(script)
  expect(requiredProductFiles).toContain('node_modules/@cluskit/bundle-cluskit/'+script)
  expect(read(bundle+'/'+script)).toContain('import.meta.main')
 }
})

it('runs the single opted-in daemon beside Web, with an independent read-only observer and no peer takeover',()=>{
 const web=unit('web'),daemon=unit('control-plane'),watchdog=unit('watchdog')
 expect(directive(daemon,'AssertPathExists')).toEqual([home+'/'+config])
 for(const service of [web,daemon,watchdog]){
  for(const [key,value] of Object.entries({User:'cluskit',Group:'cluskit',StateDirectoryMode:'0700',UMask:'0077',
   Type:'exec',NoNewPrivileges:'yes',PrivateTmp:'yes',ProtectSystem:'strict',ProtectHome:'yes',Restart:'on-failure',
   StartLimitIntervalSec:'300',StartLimitBurst:'3'}))expect(directive(service,key)).toEqual([value])
  expect(service).not.toMatch(/^(?:Requires|Wants|BindsTo|PartOf|OnFailure|OnSuccess|Conflicts|Upholds|ExecStartPre|ExecStartPost|ExecStop|ExecStopPost|ExecReload)=/mu)
  const dir=service===watchdog?diagnostic:home
  expect(directive(service,'WorkingDirectory')).toEqual([dir])
  expect(directive(service,'StateDirectory')).toEqual([dir.slice('/var/lib/'.length)])
  expect(directive(service,'ReadWritePaths')).toEqual([dir])
 }
 for(const service of [web,daemon]){
  expect(directive(service,'Environment')).toContain('DSH_HOME='+home)
  expect(directive(service,'Environment')).toContain('HOME='+home)
  expect(directive(service,'KillMode')).toEqual(['control-group'])
 }
 expect(directive(watchdog,'ReadOnlyPaths')).toEqual([home])
 const masked=directive(watchdog,'InaccessiblePaths').join(' ').split(' ')
 for(const path of ['cluskit/ops.db','cluskit/ops.db-wal','cluskit/ops.db-shm','cluskit/instance.key','profiles','credentials',config])
  expect(masked).toContain('-'+home+'/'+path)
})

it('requires the real split-store config before creating the daemon, and never promotes the remaining Web peer',()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'p7-unit-')))
 const file=join(root,config)
 try{
  const launchDaemon=()=>openRuntimeStore(root,'daemon',()=>{})
  expect(launchDaemon).toThrow('missing_control_plane_config')
  writeFileSync(file,'{"version":2}',{mode:0o600})
  expect(launchDaemon).toThrow('invalid_control_plane_config')
  writeFileSync(file,'{"version":1}')
  const peer=openRuntimeStore(root,'ui',()=>{})
  try{
   const daemon=launchDaemon()
   try{
    expect(daemon.controlPlane.role).toBe('daemon')
    expect(peer.controlPlane.role).toBe('ui')
   }finally{daemon.close()}
   expect(peer.controlPlane.role).toBe('ui')
  }finally{peer.close()}
 }finally{rmSync(root,{recursive:true,force:true})}
})
