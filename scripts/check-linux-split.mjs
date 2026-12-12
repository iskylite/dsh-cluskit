#!/usr/bin/env node
// Source checkout only: node scripts/check-linux-split.mjs /absolute/tmp/extracted-kit
// Compare the staged first-party unit/entrypoint slice, not dependencies or a
// running installation. No imports, subprocesses or writes from the package.
import {createHash} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join,relative,sep} from 'node:path'

const root=dirname(import.meta.dirname),bundle='packages/bundle-cluskit',deploy='deploy/linux'
const business='/var/lib/cluskit',diagnostic='/var/lib/cluskit-watchdog'
const entries={
 web:[deploy+'/cluskit-web.mjs',''],
 'control-plane':[bundle+'/control-plane.mjs',' --home '+business],
 watchdog:[bundle+'/watchdog.mjs',' --home '+business+' --state-dir '+diagnostic],
}
function inside(base,path){
 const p=relative(base,path)
 return p!==''&&!isAbsolute(p)&&p!=='..'&&!p.startsWith('..'+sep)
}

// Only first-party literal files copied by stageKit. Never resolve a .service
// or its ExecStart as an absolute host path, even for malformed input.
function staged(stage,file){
 let path=stage
 const parts=file.split('/')
 for(const part of parts.slice(0,-1)){
  path=join(path,part)
  if(!lstatSync(path).isDirectory())throw Error('not a staged directory: '+file)
 }
 path=join(stage,file)
 const st=lstatSync(path)
 if(!st.isFile()||!st.size||st.nlink!==1||st.size>1024*1024)throw Error('invalid staged file: '+file)
 return readFileSync(path)
}
function matchesSource(file,bytes){
 const source=file.startsWith(deploy+'/')?join(bundle,file):file
 if(!bytes.equals(readFileSync(join(root,source))))throw Error('staged content differs: '+file)
 return createHash('sha256').update(bytes).digest('hex')
}

// Check only the directive subset in this checkout. Reject duplicate settings
// and require byte-identical source copies even for unchecked directives.
// This does not parse arbitrary systemd syntax or verify installed drop-ins.
function inspectUnit(name,unit,entry,args){
 const settings=new Map()
 let section
 for(const raw of unit.split(/\r?\n/u)){
  const line=raw.trim()
  if(!line||line.startsWith('#'))continue
  if(line.startsWith('[')){section=line;continue}
  const at=line.indexOf('=')
  if(at<=0||!section||line.endsWith('\\'))throw Error('unexpected unit syntax: '+name)
  const key=section+line.slice(0,at)
  settings.set(key,[...(settings.get(key)??[]),line.slice(at+1)])
 }
 const check=(field,...values)=>{
  const key=(field.startsWith('[')?'':'[Service]')+field
  if(JSON.stringify(settings.get(key)??[])!==JSON.stringify(values))throw Error(name+': unexpected '+field)
 }
 const watch=name==='watchdog',home=watch?diagnostic:business
 check('[Unit]StartLimitIntervalSec','300')
 check('[Unit]StartLimitBurst','3')
 check('[Unit]AssertPathExists',...(name==='control-plane'?[business+'/cluskit-control-plane.json']:[]))
 check('User','cluskit');check('Group','cluskit')
 check('ExecStart','/usr/bin/env node /opt/cluskit/current/'+entry+args)
 check('Environment',...(watch?[]:['DSH_HOME='+business,'HOME='+business]),'PATH=/usr/local/bin:/usr/bin:/bin')
 check('EnvironmentFile',...(name==='web'?['/etc/cluskit/cluskit-web.env']:[]))
 check('StateDirectory',watch?'cluskit-watchdog':'cluskit')
 check('WorkingDirectory',home);check('StateDirectoryMode','0700');check('UMask','0077')
 check('ProtectSystem','strict');check('NoNewPrivileges','yes')
 check('ReadWritePaths',home);check('Restart','on-failure')
 if(watch){
  check('ReadOnlyPaths',business)
  const paths=['cluskit/ops.db','cluskit/ops.db-wal','cluskit/ops.db-shm','cluskit/instance.key','profiles','credentials']
  check('InaccessiblePaths',paths.map(p=>'-'+business+'/'+p).join(' '),'-'+business+'/cluskit-control-plane.json')
 }
}

export function checkLinuxSplit(directory){
 if(!isAbsolute(directory)||!lstatSync(directory).isDirectory())throw Error('expected isolated temporary stage')
 const stage=realpathSync(directory)
 if(!inside(realpathSync(tmpdir()),stage)||stage===root||inside(root,stage)||inside(stage,root))throw Error('expected isolated temporary stage')
 const units=[]
 for(const [name,[entry,args]] of Object.entries(entries)){
  const unit=deploy+'/cluskit-'+name+'.service',bytes=staged(stage,unit)
  inspectUnit(name,bytes.toString('utf8'),entry,args)
  units.push({unit,unitSha256:matchesSource(unit,bytes),entry,entrySha256:matchesSource(entry,staged(stage,entry))})
 }
 return {scope:'linux-staged-entrypoints-only',systemdExecuted:false,units}
}
if(import.meta.main){
 if(process.argv.length!==3)throw Error('Usage: node scripts/check-linux-split.mjs /absolute/tmp/extracted-kit')
 console.log(JSON.stringify(checkLinuxSplit(process.argv[2])))
}
