/** Build once, seal natively for the target OS/architecture. No source checkout at runtime.
 * A kit contains only publishable first-party payloads + locked dependency inputs.
 * The target's pnpm install resolves native optional binaries for the target, not the builder.
 */
import {cpSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,readlinkSync,symlinkSync,writeFileSync} from 'node:fs'
import {resolve,join,dirname,relative,sep,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
// Only ship declared patch inputs. Do not copy unrelated local patches into the kit.
const dependencyInputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml',
 'patches/@deepseek-ai__dsh-client-ui-conversation@0.2.3-alpha.4.patch']
const webApp='packages/bundle-cluskit/node_modules/@deepseek-ai/dsh-web-app/package.json'
// SHA-256 of lib/client.js after applying the locked InputHub adapter patch.
const conversationSha256='05b10de0d5491d0de4b81484f47f211a8bc559e7c751d47548e6e3e13a420f6a'
const names=['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui']
const json=f=>JSON.parse(readFileSync(f,'utf8'))
const copy=(src,dst)=>{mkdirSync(dirname(dst),{recursive:true});cpSync(src,dst,{recursive:true,verbatimSymlinks:true,errorOnExist:true,force:false,filter:p=>!(p.endsWith('.tsbuildinfo')||p.endsWith('.DS_Store'))})}
const inside=(path,base)=>path===base||path.startsWith(base+sep)
// Check the files reached by ordinary package resolution, not just their parent directories.
// Used on both the sealed kit and the signed desktop copy.
export const requiredProductFiles=Object.freeze([
 'node_modules/@deepseek-ai/dsh/lib/bin.js',
 'node_modules/@cluskit/bundle-cluskit/dist/cordis.patch.yml',
 'node_modules/@cluskit/bundle-cluskit/control-plane.mjs',
 'node_modules/@cluskit/bundle-cluskit/cognition.mjs',
 'node_modules/@cluskit/bundle-cluskit/assistant-headless.mjs',
 'node_modules/@cluskit/bundle-cluskit/watchdog.mjs',
 'node_modules/@cluskit/bundle-cluskit/CONTROL-PLANE.md',
 webApp,
 ...readdirSync(join(root,'packages/plugin-ops-store/migrations')).filter(f=>/^\d{3}_.*\.sql$/u.test(f))
   .map(f=>'node_modules/@cluskit/plugin-ops-store/migrations/'+f),
 'node_modules/@cluskit/plugin-rsi-eval/dist/native-compaction.js',
 'node_modules/@cluskit/plugin-ops-ui/dist/client.js',
 ...names.filter(n=>n.startsWith('plugin-')).map(n=>'node_modules/@cluskit/'+n+'/dist/index.js'),
])
export function verifyProductFiles(directory,{hoisted=false}={}){
 const base=realpathSync(directory)
 const host=hoisted?'node_modules/@deepseek-ai/dsh-web-app/package.json':webApp
 for(const entry of requiredProductFiles){
  const file=entry===webApp?host:entry
  const path=join(base,file),st=lstatSync(path,{throwIfNoEntry:false})
  if(!st?.isFile()||st.size===0)throw Error('missing or invalid published file: '+file)
  if(!inside(realpathSync(path),base))throw Error('published file escaped release root: '+file)
 }
 // Resolve through the production host, not the UI plugin's devDependencies.
 const fromWebApp=createRequire(realpathSync(join(base,host)))
 const pkg=fromWebApp.resolve('@deepseek-ai/dsh-client-ui-conversation/package.json')
 const client=realpathSync(join(dirname(pkg),'lib/client.js'))
 if(!inside(pkg,base)||!inside(client,base))throw Error('conversation adapter escaped release root')
 if(createHash('sha256').update(readFileSync(client)).digest('hex')!==conversationSha256)
  throw Error('unexpected conversation client: the pinned InputHub adapter is required')
}
export function payloadDigest(dir){
 const hash=createHash('sha256'),paths=[]
 const collect=(f)=>{const abs=join(dir,f),st=lstatSync(abs);if(st.isDirectory()){for(const x of readdirSync(abs).sort())if(x!=='node_modules')collect(join(f,x))}
  else if(st.isFile())paths.push(f);else throw Error('product payload must contain regular files: '+f)}
 for(const p of ['profiles','packages','deploy','scripts',...dependencyInputs])collect(p)
 for(const f of paths.sort()){hash.update(f.split(sep).join('/')+'\0');hash.update(createHash('sha256').update(readFileSync(join(dir,f))).digest());}
 return hash.digest('hex')
}
export function copyKitInputs(dir){
 for(const f of [...dependencyInputs,'profiles','scripts/bootstrap-profile.mjs','scripts/stage-release.mjs'])copy(join(root,f),join(dir,f))
}
export function stageKit(target,web=false){
 const dir=resolve(target)
 // No accidental overwrites; a new release is produced beside an installed release, never over it.
 if(existsSync(dir))throw Error('release directory already exists: '+dir)
 if(!existsSync(join(root,'.git')))throw Error('kit must be built from the product checkout')
 const version=json(join(root,'package.json')).version
 for(const name of names)if(json(join(root,'packages',name,'package.json')).version!==version)
  throw Error('product and workspace version differ: '+name)
 const pin=execFileSync('git',['-C',join(root,'third_party/deepseek-harness'),'rev-parse','HEAD'],{encoding:'utf8'}).trim()
 if(pin!=='da0d9842537f4ce472691d53ad9467eaa5a0b0a8')throw Error('unexpected host source pin: '+pin)
 execFileSync(process.execPath,['scripts/prepare-bundle.ts'],{cwd:root,stdio:'inherit'})
 execFileSync(process.execPath,['scripts/build-plugins.ts'],{cwd:root,stdio:'inherit'})
 mkdirSync(dir,{recursive:true})
 copyKitInputs(dir)
 copy(join(root,'packages/bundle-cluskit/deploy/linux'),join(dir,'deploy/linux'))
 for(const name of names){
  const pkg='packages/'+name,m=json(join(root,pkg,'package.json'))
  for(const f of ['package.json',...m.files])copy(join(root,pkg,f),join(dir,pkg,f))
 }
 if(web){
  const relay=join(dir,'deploy/relay')
  execFileSync('bash',['relay/packaging/build.sh','all'],{cwd:root,stdio:'inherit',env:{...process.env,RELAY_OUT:relay}})
  for(const name of ['darwin-universal.zip','windows-amd64.exe','windows-arm64.exe','linux-amd64.run','linux-arm64.run']){
   const entry=lstatSync(join(relay,'ops-ai-relay-'+name))
   if(!entry.isFile()||!entry.size)throw Error('missing installer: '+name)
  }
 }
 writeFileSync(join(dir,'release-kit.json'),JSON.stringify({product:'dsh-cluskit',version,payloadSha256:payloadDigest(dir),sourceBase:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),host:pin,lockSha256:createHash('sha256').update(readFileSync(join(root,'pnpm-lock.yaml'))).digest('hex')},null,2)+'\n')
}
export function sealRelease(dir=root){
 if(!existsSync(join(dir,'release-kit.json')))throw Error('not a release kit')
 if(process.versions.node!=='24.22.3')throw Error('sealing must use Node 24.22.3')
 const manifest=json(join(dir,'release-kit.json')),scope=join(dir,'node_modules','@cluskit')
 if(manifest.payloadSha256!==payloadDigest(dir))throw Error('first-party release files changed after staging')
 if(createHash('sha256').update(readFileSync(join(dir,'pnpm-lock.yaml'))).digest('hex')!==manifest.lockSha256)throw Error('dependency lock changed after staging')
 if(json(join(dir,'node_modules','@deepseek-ai/dsh/package.json')).version!=='0.2.3-alpha.4')throw Error('unexpected DSH CLI')
 for(const name of names){
  const target=join(dir,'packages',name),link=join(scope,name)
  mkdirSync(scope,{recursive:true})
  if(!lstatSync(link,{throwIfNoEntry:false}))symlinkSync(relative(scope,target),link,'dir')
  if(realpathSync(link)!==realpathSync(target))throw Error('unexpected production package link '+name)
 }
 // pnpm creates host-specific build launchers (.bin) which contain build paths in some
 // versions. Product entrypoints always use the actual JS entry + the release's Node, never those launchers.
 const check=path=>{for(const d of readdirSync(path,{withFileTypes:true})){const p=join(path,d.name)
  if(d.isSymbolicLink()){
    if(isAbsolute(readlinkSync(p))||!inside(resolve(dirname(p),readlinkSync(p)),dir))throw Error('nonrelocatable publication symlink: '+relative(dir,p))
  }else if(d.isDirectory())check(p)
 }}
 check(join(dir,'node_modules'));check(join(dir,'packages'))
 // File roots which are expected to resolve without any development/deployment environment.
 verifyProductFiles(dir)
 writeFileSync(join(dir,'release.json'),JSON.stringify({...manifest,platform:process.platform,arch:process.arch,node:process.versions.node},null,2)+'\n')
}
if(import.meta.main){const [cmd,out]=process.argv.slice(2);if((cmd==='web-kit'||cmd==='kit')&&out)stageKit(out,cmd==='web-kit');else if(cmd==='seal'&&!out)sealRelease();else throw Error('usage: node scripts/stage-release.mjs kit|web-kit <new-directory> | seal (inside installed kit)')}
