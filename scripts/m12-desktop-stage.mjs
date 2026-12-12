/** Private staging for comparison builds. Never materialize a browser profile,
 * patched host client, desktop UI registration or system service. */
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join,relative,sep} from 'node:path'
import {desktopClosure} from './m12-desktop-closure.mjs'
import {productVersion,upstreamRelease} from './m12-desktop-version.mjs'

const root=dirname(import.meta.dirname)
const pin='da0d9842537f4ce472691d53ad9467eaa5a0b0a8'
const adapter='@deepseek-ai/dsh-client-ui-conversation@0.2.3-alpha.4'
const patchHash='6a7a57625643a62e69ffb71ad3bb25201270cdff1bd7121b8de7525f2953eff1'
const npmClient='a8c08b1d776473b8e15754b8f9a18d5aa3c9284c71660850c87dfd689a8a0b43'
const inputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','scripts/bootstrap-profile.mjs','profiles/cluskit']
const raw=p=>readFileSync(p,'utf8')
const json=p=>JSON.parse(raw(p))
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
const copy=(from,to)=>{mkdirSync(dirname(to),{recursive:true});cpSync(from,to,{recursive:true,errorOnExist:true,force:false,verbatimSymlinks:true,
  filter:p=>!p.endsWith('.tsbuildinfo')&&!p.endsWith('.DS_Store')})}
const write=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'})

// Project the exact pinned lock into an unpatched private scratch copy, not
// the checkout. Reject unknown patch edges instead of regenerating a lock.
export function desktopLock(lock,workspace){
  const key="patchedDependencies:\n  '"+adapter+"': "
  const a=key+patchHash+'\n', b=key+'patches/'+adapter.replace('/','__')+'.patch\n'
  const suffix='(patch_hash='+patchHash+')'
  if(!lock.includes(a)||!workspace.includes(b)||lock.split(suffix).length!==4)
    throw Error('Unrecognized desktop dependency pin')
  const projected=lock.replace(a,'').replaceAll(suffix,'')
  const config=workspace.replace(b,'')
  if(/patch_hash=|patchedDependencies|patches\//u.test(projected+config)) throw Error('Unexpected dependency patch')
  return {lock:projected,workspace:config}
}

const stageFiles=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.base.json','profiles/cluskit',
 'scripts/build-plugins.ts','scripts/build-ui-client.ts','scripts/write-generated-file.ts','scripts/prepare-bundle.ts','scripts/bootstrap-profile.mjs',
 'packages/plugin-*','packages/bundle-cluskit/package.json','packages/bundle-cluskit/*.md','packages/bundle-cluskit/*.mjs']
function digest(dir){
 const hash=createHash('sha256')
 const collect=f=>{
  const path=join(dir,f),s=lstatSync(path)
  if(s.isDirectory()){
   for(const file of readdirSync(path).sort())if(file!=='node_modules')collect(join(f,file))
  }else if(s.isFile())hash.update(f+'\0'+sha(path)+'\n')
  else throw Error('Expected regular desktop payload '+f)
 }
 for(const name of [...inputs,'packages'])collect(name)
 return hash.digest('hex')
}
function checkPlainClient(base){
 const web=realpathSync(join(base,'packages/bundle-cluskit/node_modules/@deepseek-ai/dsh-web-app/package.json'))
 const pkg=createRequire(web).resolve('@deepseek-ai/dsh-client-ui-conversation/package.json')
 const client=realpathSync(join(dirname(pkg),'lib/client.js'))
 if(!client.startsWith(realpathSync(base)+sep)||sha(client)!==npmClient)throw Error('Expected original pinned npm client')
}
function stage(dir,offline){
 const build=join(dirname(dir),'plugin-build')
 mkdirSync(build);mkdirSync(dir)
 const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd:root,maxBuffer:128*1024*1024})
 const revision=git('rev-parse','HEAD').toString().trim()
 if(git('-C','third_party/deepseek-harness','rev-parse','HEAD').toString().trim()!==pin)throw Error('Unexpected host pin')
 // No local ignored output, dist, old profiles or deployment scripts.
 execFileSync('/usr/bin/tar',['-xf','-','-C',build],{input:git('archive','--format=tar',revision,'--',...stageFiles)})
 const file=join(build,'pnpm-lock.yaml'), config=join(build,'pnpm-workspace.yaml')
 const sourceLockSha256=sha(file)
 const projected=desktopLock(raw(file),raw(config))
 writeFileSync(file,projected.lock);writeFileSync(config,projected.workspace)
 const lockSha256=sha(file)
 execFileSync('pnpm',['install','--frozen-lockfile',...(offline?['--offline']:[])],{cwd:build,stdio:'inherit'})
 if(lockSha256!==sha(file)||raw(config)!==projected.workspace)throw Error('Unexpected desk lock drift')
 checkPlainClient(build)
 execFileSync(process.execPath,['scripts/build-plugins.ts'],{cwd:build,stdio:'inherit'})
 for(const f of inputs)copy(join(build,f),join(dir,f))
 const names=readdirSync(join(build,'packages')).sort()
 if(names.length!==7||json(join(build,'package.json')).version!==productVersion)throw Error('Unexpected desktop workspace')
 for(const name of names){
  const pkg=join('packages',name), file=join(pkg,'package.json'), m=json(join(build,file))
  if(m.version!==productVersion||m.name!=='@cluskit/'+name)throw Error('Invalid desktop package: '+name)
  if(name==='bundle-cluskit'){
   // An inert daemon/CLI sidecar: no legacy host registration or compaction overrides.
   delete m.dsh
   m.files=m.files.filter(f=>f.endsWith('.mjs')||f.endsWith('.md'))
  }
  mkdirSync(join(dir,pkg),{recursive:true})
  write(join(dir,file),m)
  for(const f of m.files)copy(join(build,pkg,f),join(dir,pkg,f))
 }
 write(join(dir,'release-kit.json'),{product:'dsh-cluskit',desktopStage:'comparison-v1',version:productVersion,
  host:pin,sourceBase:revision,sourceLockSha256,lockSha256,payloadSha256:digest(dir)})
}
function seal(dir){
 const m=json(join(dir,'release-kit.json'))
 if(m.desktopStage!=='comparison-v1'||m.host!==pin||m.version!==productVersion||m.lockSha256!==sha(join(dir,'pnpm-lock.yaml'))||m.payloadSha256!==digest(dir))
  throw Error('Desktop payload changed during production staging')
 checkPlainClient(dir)
 const scope=join(dir,'node_modules/@cluskit')
 mkdirSync(scope,{recursive:true})
 for(const name of readdirSync(join(dir,'packages'))){
  const p=join(dir,'packages',name),link=join(scope,name)
  if(!lstatSync(link,{throwIfNoEntry:false}))symlinkSync(relative(scope,p),link,'dir')
  if(realpathSync(link)!==realpathSync(p))throw Error('Unexpected desktop link '+name)
 }
 write(join(dir,'release.json'),{...m,platform:process.platform,arch:process.arch,node:process.versions.node})
}
export function preflightDesktop(dir){
 const m=json(join(dir,'release.json'))
 if(m.desktopStage!=='comparison-v1'||m.payloadSha256!==digest(dir)||json(join(dir,'packages/bundle-cluskit/package.json')).dsh||
   existsSync(join(dir,'profiles/cluskit-desktop'))||existsSync(join(dir,'profiles/cluskit-web'))||
   json(join(dir,'node_modules/@deepseek-ai/dsh/package.json')).version!==upstreamRelease)throw Error('Unexpected desktop source')
 const {packages,links}=desktopClosure(dir)
 const home=mkdtempSync(join(dirname(dir),'desktop-offline-'))
 try{
  const run=(...args)=>execFileSync(process.execPath,args,{cwd:dir,encoding:'utf8',env:{HOME:home,DSH_HOME:join(home,'private'),PATH:'/usr/bin:/bin',DSH_TELEMETRY_DISABLED:'1'}})
  run('scripts/bootstrap-profile.mjs','cluskit')
  const cfg=run('node_modules/@deepseek-ai/dsh/lib/bin.js','--profile','cluskit','--dump-config')
  if(!cfg.includes('@cluskit/plugin-ops-store')||!cfg.includes('offline: true'))throw Error('Offline maintenance check failed')
  run('packages/bundle-cluskit/control-plane.mjs','--help')
  return {surface:'maintenance',qualified:false,packages:packages.length,links:links.size,lockSha256:m.lockSha256}
 }finally{rmSync(home,{recursive:true,force:true})}
}
if(import.meta.main){
 const [op,dir,flag,...more]=process.argv.slice(2)
 if(!dir||more.length||process.versions.node!=='24.22.3'||process.platform!=='darwin')throw Error('Desktop only, Node 24.22.3')
 if(op==='stage'&&(!flag||flag==='--offline'))stage(dir,!!flag)
 else if(op==='seal'&&!flag)seal(dir)
 else if(op==='preflight'&&!flag)console.log(JSON.stringify(preflightDesktop(dir)))
 else throw Error('Expected desktop stage | seal | preflight')
}
