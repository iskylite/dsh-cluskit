/** Select only the external Cluskit runtime. Never alter Electron or its internal DSH tree. */
import {cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {dirname, isAbsolute, join, relative, sep} from 'node:path'
import {requiredProductFiles} from './stage-release.mjs'
import {packageVersion, upstreamRelease, productVersion} from './m12-desktop-version.mjs'

const json = p => JSON.parse(readFileSync(p,'utf8'))
const digest = p => createHash('sha256').update(readFileSync(p)).digest('hex')
const scope = '@deepseek-ai/'
const stockClient = '333b68d6c6ca94e3e1c7ebe81872885958c9e4ebda1e551a570d765d749d70ae'
export async function verifyDesktopSource(desktop) {
  const runtime = join(desktop,'.desktop-build/targets/mac-'+process.arch+'/dsh')
  const client = join(runtime,'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
  if (realpathSync(client)!==client || digest(client)!==stockClient)
    throw Error('Unmodified pinned desktop InputHub required')
  const {verifyDesktopRuntime} = await import(new URL('./lib/types/runtime-tree.js',pathToFileURL(desktop+'/')).href)
  const verified = await verifyDesktopRuntime(runtime,upstreamRelease)
  if (verified.files.filter(f=>join(runtime,f.path)===client && f.sha256===stockClient).length!==1)
    throw Error('Desktop InputHub not identified exactly once')
  return digest(join(runtime,'desktop-runtime.json'))
}

// These are the two entry packages of our *external* CLI/daemon, not the host.
// dsh ships a catalogue of unrelated bundles; only the private maintenance profile
// is used here. cognition.mjs and assistant-headless.mjs use web-app as a resolver
// anchor for dsh-base, not as a browser/server. Copy each package intact.
const entries = new Map([
  [scope+'dsh', ['app-boot','atomic-write','cmdline','home-paths','http-proxy',
    'launch-environment','official-bundles','plugin-manager','base'].map(n=>scope+'dsh-'+n).concat('commander')],
  [scope+'dsh-web-app',[scope+'dsh-base']],
])
function resolveIn(root, origin, name) {
  if (!/^(?:@[\w.-]+\/)?[\w.-]+$/u.test(name) || name==='.' || name==='..') throw Error('Invalid dependency name')
  for (let p=origin;p.startsWith(root+sep)||p===root;p=dirname(p)) {
    const link = join(p,'node_modules',name)
    if (!existsSync(join(link,'package.json'))) continue
    const target = realpathSync(link)
    if (!target.startsWith(root+sep) || !realpathSync(join(target,'package.json')).startsWith(root+sep))
      throw Error('External desktop dependency: '+name)
    return {link,target}
  }
}
export function desktopClosure(directory) {
  const root = realpathSync(directory), queue = new Set(), links = new Map()
  const add=(origin,name,optional=false)=>{
    const found=resolveIn(root,origin,name)
    if (!found) {
      if (!optional) throw Error('Missing desktop dependency '+name+' from '+relative(root,origin))
      return
    }
    const {link,target}=found
    if (name===scope+'dsh') {
      const cli=json(join(target,'package.json'))
      if (cli.name!==name || cli.version!==upstreamRelease) throw Error('Unexpected desktop sidecar CLI')
    }
    if (link!==target) {
      if (!lstatSync(link).isSymbolicLink() || isAbsolute(readlinkSync(link))) throw Error('Non-relocatable link '+link)
      links.set(relative(root,link),relative(dirname(link),target))
    }
    queue.add(target)
  }
  add(root,scope+'dsh')
  for (const folder of readdirSync(join(root,'packages')).sort()) add(root,'@cluskit/'+folder)
  const packages=[]
  for(const p of queue) {
    const m = json(join(p,'package.json'))
    if(m.name===scope+'dsh-client-ui-conversation') throw Error('The desktop overlay cannot ship a second conversation client')
    const names = new Set(entries.get(m.name) ?? Object.keys({...m.dependencies,...m.optionalDependencies,...m.peerDependencies}))
    // cognition.mjs loads Cordis via dsh-base's createRequire. pnpm originally
    // hoists it; it is not a declared dependency of dsh-base itself. An empty
    // control plane can start without it, but enabling cognition cannot.
    if (m.name===scope+'dsh-base') names.add(scope+'cordis-plugin-loader')
    for (const n of [...names].sort()) add(p,n,!!m.optionalDependencies?.[n] || m.peerDependenciesMeta?.[n]?.optional===true)
    packages.push({path:relative(root,p), name:m.name, version:m.version})
  }
  return {packages,links}
}

export function verifyDesktopClosure(directory) {
  const root=realpathSync(directory)
  // The old Web bundle entry is deliberately absent. Do not bootstrap any
  // desktop profile until upstream offers an isolated public handoff.
  const release=json(join(root,'release.json'))
  if (release.version!==productVersion) throw Error('Unexpected desktop sidecar release')
  if (release.desktopStage!=='comparison-v1' ||
      json(join(root,'packages/bundle-cluskit/package.json')).dsh ||
      ['profiles/cluskit-desktop','packages/bundle-cluskit/dist','packages/bundle-cluskit/cordis.patch.yml'].some(f=>existsSync(join(root,f))))
    throw Error('Legacy Web or desktop overlay is not a comparison input')
  const required=requiredProductFiles.filter(f=>f!=='node_modules/@cluskit/bundle-cluskit/dist/cordis.patch.yml')
  for (const f of [...required,'profiles/cluskit/package.json','profiles/cluskit/cordis.patch.yml','scripts/bootstrap-profile.mjs']) {
    const file=join(root,f), stat=lstatSync(file)
    if (!stat.isFile()||!stat.size||!realpathSync(file).startsWith(root+sep)) throw Error('Invalid desktop file '+f)
  }
  const {packages,links}=desktopClosure(root)
  const manifest=json(join(root,'desktop-dependencies.json'))
  if (manifest.upstreamRelease!==upstreamRelease || manifest.productVersion!==productVersion ||
      manifest.packageVersion!==packageVersion || manifest.releaseSha256!==digest(join(root,'release.json')) ||
      JSON.stringify(manifest.packages)!==JSON.stringify(packages) ||
      JSON.stringify(manifest.links)!==JSON.stringify([...links]) || existsSync(join(root,'profiles/cluskit-web')))
    throw Error('Unexpected desktop overlay')
  return packages.length
}

export function stageDesktopClosure(directory,destination) {
  const src=realpathSync(directory)
  const {packages,links}=desktopClosure(src)
  mkdirSync(destination)
  const dest=realpathSync(destination)
  const copy = f=>cpSync(join(src,f),join(dest,f),{recursive:true,verbatimSymlinks:true,
    filter:p=>p!==join(src,f,'node_modules'),force:false,errorOnExist:true})
  for (const f of ['release.json','profiles/cluskit','scripts/bootstrap-profile.mjs']) copy(f)
  for(const item of packages) copy(item.path)
  for(const [link,target] of links) {
    const file=join(dest,link)
    mkdirSync(dirname(file),{recursive:true})
    symlinkSync(target,file,'dir')
  }
  writeFileSync(join(dest,'desktop-dependencies.json'),JSON.stringify({
    packageVersion,upstreamRelease,productVersion,releaseSha256:digest(join(src,'release.json')),packages,links:[...links]},null,2)+'\n',{flag:'wx'})
  return verifyDesktopClosure(dest)
}
