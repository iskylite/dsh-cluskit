import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {buildPlugins, runtimePlugins} from './build-plugins.ts'
import {root, bundle} from './prepare-bundle.ts'

// Ship the six packages under their original names. Cordis, Typert and the
// browser module table all use these names as identities.
const read = (file:string) => readFileSync(file,'utf8')
const manifest = (dir:string) => JSON.parse(read(join(dir,'package.json')))
const writeManifest = (dir:string, data:object) =>
  writeFileSync(join(dir,'package.json'),JSON.stringify(data,null,2)+'\n')
const host = manifest(root).dependencies['@deepseek-ai/dsh']
const version = manifest(bundle).version
const git = (...args:string[]) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
if(git('rev-parse','--is-shallow-repository')==='true') throw Error('Plugin build needs full Git history for the commit count')
const commit = git('rev-parse','HEAD')
const count = git('rev-list','--count',commit)
const date = new Date().toISOString().slice(0,10).replaceAll('-','')

// Hash only the staged payload, independent of archive timestamps and filesystem order.
function workspaceId(dir:string):string {
  const hash = createHash('sha256')
  const files = readdirSync(dir,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile())
    .map(entry=>join(entry.parentPath,entry.name).slice(dir.length+1)).sort()
  for(const file of files){
    hash.update(file.replaceAll('\\','/')).update('\0')
    hash.update(createHash('sha256').update(readFileSync(join(dir,file))).digest())
  }
  return hash.digest('hex')
}
buildPlugins()
const dist = join(root,'dist')
mkdirSync(dist,{recursive:true})
const stage = mkdtempSync(join(dist,'.plugin-'))
try {
  const pkg = join(stage,'package')
  const dependencies:Record<string,string> = {}
  const bundledDependencies = runtimePlugins.map(name=>'@cluskit/'+name)
  for (const plugin of runtimePlugins) {
    const src = join(root,'packages',plugin)
    const {name, type, exports, peerDependencies, dependencies:deps={}} = manifest(src)
    const dest = join(pkg,'node_modules',name)
    mkdirSync(join(dest,'dist'),{recursive:true})
    for(const file of readdirSync(join(src,'src'),{recursive:true,encoding:'utf8'})) {
      if(!file.endsWith('.ts')||file.endsWith('.d.ts')) continue
      const js = file.slice(0,-3)+'.js'
      cpSync(join(src,'dist',js),join(dest,'dist',js))
    }
    if(plugin==='plugin-ops-ui') cpSync(join(src,'dist/client.js'),join(dest,'dist/client.js'))
    if(plugin==='plugin-ops-store') cpSync(join(src,'migrations'),join(dest,'migrations'),{recursive:true})
    const runtime:Record<string,string> = {}
    for(const [key,spec] of Object.entries<string>(deps)) {
      if(key==='recharts') continue // already compiled into client.js
      if(spec==='workspace:*'&&!bundledDependencies.includes(key)) throw Error('Unknown workspace dependency '+key)
      runtime[key]=spec==='workspace:*'?version:spec
      if(dependencies[key]&&dependencies[key]!==runtime[key]) throw Error('Conflicting dependency '+key)
      dependencies[key]=runtime[key]!
    }
    dependencies[name]=version
    writeManifest(dest,{name,version,type,exports,peerDependencies,dependencies:runtime,dsh:manifest(src).dsh})
  }
  // ssh2's install script only builds an optional native accelerator. Ship its
  // JS runtime and license so Desktop needs no build-script permissions.
  const ssh = join(root,'packages/plugin-ops-mcp/node_modules/ssh2')
  const dest = join(pkg,'node_modules/ssh2')
  const {name,version:sshVersion,main,dependencies:sshDeps} = manifest(ssh)
  if(name!=='ssh2'||sshVersion!==dependencies.ssh2) throw Error('Unexpected ssh2 runtime')
  bundledDependencies.push(name)
  Object.assign(dependencies,sshDeps)
  cpSync(join(ssh,'lib'),join(dest,'lib'),{recursive:true,
    filter:file=>!file.endsWith('/build')&&!file.endsWith('/src')&&!file.endsWith('.gyp')})
  cpSync(join(ssh,'LICENSE'),join(dest,'LICENSE'))
  writeManifest(dest,{name,version:sshVersion,main,dependencies:sshDeps})
  // The official app owns its presets, native services and branding.
  cpSync(join(bundle,'standalone.patch.yml'),join(pkg,'cordis.patch.yml'))
  writeManifest(pkg,{name:'dsh-cluskit',version,type:'module',description:'Cluskit 个人运维助手 · 安装或更新后请完全退出并重新打开 DSH。',
    engines:{dsh:host},dsh:{bundle:{patch:'./cordis.patch.yml'}},dependencies,bundledDependencies})
  // Opt-in foreground companion; absent from cordis.patch.yml and never auto-started.
  for(const file of ['desktop-companion.mjs','control-plane.mjs','cognition.mjs','DESKTOP-COMPANION.md'])
    cpSync(join(bundle,file),join(pkg,file))
  const staged = readdirSync(pkg,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
    .map(e=>join(e.parentPath,e.name).slice(pkg.length+1).replaceAll('\\','/')).sort()
  writeFileSync(join(pkg,'companion-files.json'),JSON.stringify(staged)+'\n')
  // Compute the payload ID before stamping it, so the stamp never hashes itself.
  const payload = workspaceId(pkg), id = payload.slice(0,12)
  const origin = git('status','--porcelain') ? 'workspace'+id : 'git'+commit.slice(0,12)
  writeFileSync(join(pkg,'node_modules/@cluskit/plugin-ops-ui/dist/cluskit-build.json'),
    JSON.stringify({version,build:Number(count),id})+'\n')
  const filename = `dsh-cluskit-${version}-${count}.${date}+${origin}.noarch.tgz`
  const out = join(dist,filename)
  execFileSync('tar',['-czf',out,'package'],{cwd:stage,env:{...process.env,COPYFILE_DISABLE:'1'}})
  const checksum = createHash('sha256').update(readFileSync(out)).digest('hex')
  writeFileSync(out+'.sha256',checksum+'  '+filename+'\n')
  console.log('payload-sha256: '+payload)
  console.log(out)
} finally {
  rmSync(stage,{recursive:true,force:true})
}
