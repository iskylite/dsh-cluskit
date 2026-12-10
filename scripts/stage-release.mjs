/** Build once, seal natively for the target OS/architecture. No source checkout at runtime.
 * A kit contains only publishable first-party payloads + locked dependency inputs.
 * The target's pnpm install resolves native optional binaries for the target, not the builder.
 */
import {cpSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,readlinkSync,symlinkSync,writeFileSync} from 'node:fs'
import {resolve,join,dirname,relative,sep,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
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
 'node_modules/@cluskit/bundle-cluskit/CONTROL-PLANE.md',
 'node_modules/@cluskit/plugin-ops-store/migrations/012_benchmark_proposals.sql',
 'node_modules/@cluskit/plugin-rsi-eval/dist/native-compaction.js',
 'node_modules/@cluskit/plugin-ops-ui/dist/client.js',
 ...names.filter(n=>n.startsWith('plugin-')).map(n=>'node_modules/@cluskit/'+n+'/dist/index.js'),
])
export function verifyProductFiles(directory){
 const base=realpathSync(directory)
 for(const file of requiredProductFiles){
  const path=join(base,file),st=lstatSync(path,{throwIfNoEntry:false})
  if(!st?.isFile()||st.size===0)throw Error('missing or invalid published file: '+file)
  if(!inside(realpathSync(path),base))throw Error('published file escaped release root: '+file)
 }
}
function payloadDigest(dir){
 const hash=createHash('sha256'),paths=[]
 const collect=(f)=>{const abs=join(dir,f),st=lstatSync(abs);if(st.isDirectory()){for(const x of readdirSync(abs).sort())if(x!=='node_modules')collect(join(f,x))}
  else if(st.isFile())paths.push(f);else throw Error('product payload must contain regular files: '+f)}
 for(const p of ['profiles','packages','deploy','scripts','package.json','pnpm-lock.yaml','pnpm-workspace.yaml'])collect(p)
 for(const f of paths.sort()){hash.update(f.split(sep).join('/')+'\0');hash.update(createHash('sha256').update(readFileSync(join(dir,f))).digest());}
 return hash.digest('hex')
}
export function stageKit(target){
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
 for(const f of ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','profiles','scripts/bootstrap-profile.mjs','scripts/stage-release.mjs'])copy(join(root,f),join(dir,f))
 copy(join(root,'packages/bundle-cluskit/deploy/linux'),join(dir,'deploy/linux'))
 for(const name of names){
  const pkg='packages/'+name,m=json(join(root,pkg,'package.json'))
  for(const f of ['package.json',...m.files])copy(join(root,pkg,f),join(dir,pkg,f))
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
if(import.meta.main){const [cmd,out]=process.argv.slice(2);if(cmd==='kit'&&out)stageKit(out);else if(cmd==='seal'&&!out)sealRelease();else throw Error('usage: node scripts/stage-release.mjs kit <new-directory> | seal (inside installed kit)')}
