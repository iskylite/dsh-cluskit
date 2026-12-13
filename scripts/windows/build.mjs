// Build in a short, disposable directory. Never reuse a Mac's generated files.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {basename,dirname,join,resolve} from 'node:path'
import {constants,copyFileSync,cpSync,createReadStream,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs'
import {verifyProductFiles} from '../stage-release.mjs'
import {desktopName,desktopId,productVersion,packageVersion,upstreamRelease} from '../m12-desktop-version.mjs'

const root=resolve(import.meta.dirname,'../..')
const web='third_party/deepseek-harness/packages/bundle/web-app'
const plugins=['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui']
const inputs=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','patches/@deepseek-ai__dsh-client-ui-conversation@0.2.3-alpha.4.patch']
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const copy=(source,output)=>cpSync(source,output,{recursive:true,filter:path=>{
  if(['.DS_Store','node_modules','.git'].includes(basename(path))||basename(path).startsWith('._')||path.endsWith('.tsbuildinfo'))return false
  if(lstatSync(path).isSymbolicLink())throw Error('Unexpected build input link: '+path)
  return true
}})
function run(cwd,script,...args){
  execFileSync(process.execPath,[script,...args],{cwd,stdio:'inherit',windowsHide:true})
}

export function prepareSource(src){
  for(const file of [...inputs,'tsconfig.base.json','scripts/prepare-bundle.ts','scripts/build-plugins.ts',
    'scripts/build-ui-client.ts','scripts/write-generated-file.ts',web+'/package.json',web+'/cordis.patch.yml',web+'/presets']){
    copy(join(root,file),join(src,file))
  }
  for(const name of plugins){
    const folder=join('packages',name)
    const manifest=read(join(root,folder,'package.json'))
    if(manifest.version!==productVersion||manifest.name!=='@cluskit/'+name)throw Error('Unexpected workspace: '+name)
    const sources=name==='bundle-cluskit'?[]:['src','tsconfig.json']
    if(name==='plugin-ops-ui')sources.push('client')
    for(const file of ['package.json',...sources,...manifest.files.filter(f=>f!=='dist')]){
      copy(join(root,folder,file),join(src,folder,file))
    }
  }
}

// A hoisted install leaves workspace junctions pointing at the temporary tree.
// Move each workspace into its final scope, then reject any remaining links.
export function materialize(runtime){
  const modules=join(runtime,'node_modules')
  for(const name of plugins){
    const folder=join(runtime,'packages',name)
    const nested=join(folder,'node_modules/@cluskit')
    if(existsSync(nested))for(const dep of readdirSync(nested)){
      const link=join(nested,dep)
      if(!plugins.includes(dep)||!lstatSync(link).isSymbolicLink()||
         realpathSync(link)!==realpathSync(join(runtime,'packages',dep)))throw Error('Unexpected workspace dependency: '+link)
      unlinkSync(link)
    }
  }
  for(const name of plugins){
    const folder=join(runtime,'packages',name),link=join(modules,'@cluskit',name)
    if(!lstatSync(link).isSymbolicLink()||realpathSync(link)!==realpathSync(folder))throw Error('Unexpected workspace link: '+link)
    unlinkSync(link)
    renameSync(folder,link)
  }
  const check=dir=>{
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=join(dir,entry.name)
      if(entry.name==='.bin'&&entry.isDirectory())rmSync(path,{recursive:true})
      else if(entry.isSymbolicLink())throw Error('Unresolved dependency link: '+path)
      else if(entry.isDirectory())check(path)
    }
  }
  check(modules)
  verifyProductFiles(runtime,{hoisted:true})
  if(read(join(modules,'@deepseek-ai/dsh/package.json')).version!==upstreamRelease)throw Error('Unexpected DSH version')
}

export function buildRuntime(work,pnpm){
  const src=join(work,'src'),runtime=join(work,'runtime')
  prepareSource(src)
  run(src,pnpm,'install','--frozen-lockfile')
  run(src,'scripts/prepare-bundle.ts') // verifies every pinned upstream YAML input
  run(src,'scripts/build-plugins.ts')
  for(const file of inputs)copy(join(src,file),join(runtime,file))
  for(const name of plugins){
    const dir=join('packages',name)
    for(const f of ['package.json',...read(join(src,dir,'package.json')).files])copy(join(src,dir,f),join(runtime,dir,f))
  }
  run(runtime,pnpm,'install','--prod','--frozen-lockfile','--config.node-linker=hoisted')
  materialize(runtime)
  for(const file of ['profiles/cluskit-web','scripts/bootstrap-profile.mjs'])copy(join(root,file),join(runtime,file))
  writeFileSync(join(runtime,'release.json'),JSON.stringify({product:'dsh-cluskit',version:productVersion,
    host:'da0d9842537f4ce472691d53ad9467eaa5a0b0a8',platform:process.platform,arch:process.arch,node:process.versions.node}))
  return runtime
}

export function installerConfig(output,filename,afterPack){
  return {
    appId:desktopId,productName:desktopName,electronVersion:'44.11.5',npmRebuild:false,
    directories:{output},artifactName:filename,asar:true,afterPack,
    win:{executableName:desktopName,icon:join(root,'packages/bundle-cluskit/assets/next-icon-macos.png'),signExecutable:false},
    nsis:{oneClick:false,perMachine:false,allowElevation:false,runAfterFinish:false,deleteAppDataOnUninstall:false}
  }
}

async function build(work,out){
  if(process.platform!=='win32'||process.arch!=='x64'||process.versions.node!=='24.22.3')throw Error('Expected Windows x64 Node 24.22.3')
  const filename='DeepSeek-Harness-Next-'+packageVersion+'-win-x64-Setup.exe'
  if(existsSync(join(out,filename))||existsSync(join(out,filename+'.sha256')))throw Error('Output exists. Use -OutDir with a new directory.')
  const tools=join(work,'tools'),app=join(work,'desktop')
  for(const f of ['package.json','package-lock.json'])copy(join(import.meta.dirname,f),join(tools,f))
  const nodeDir=dirname(process.execPath)
  run(tools,join(nodeDir,'node_modules/npm/bin/npm-cli.js'),'ci','--no-audit','--no-fund')
  const runtime=buildRuntime(work,join(tools,'node_modules/pnpm/bin/pnpm.mjs'))
  mkdirSync(join(runtime,'bin'))
  copyFileSync(process.execPath,join(runtime,'bin/node.exe'))
  copyFileSync(join(nodeDir,'LICENSE'),join(runtime,'bin/node-LICENSE'))
  copy(join(import.meta.dirname,'app'),app)
  const manifest=read(join(app,'package.json'))
  writeFileSync(join(app,'package.json'),JSON.stringify({...manifest,version:productVersion}))
  const {build,Platform,Arch}=createRequire(join(tools,'package.json'))('electron-builder')
  process.env.CSC_IDENTITY_AUTO_DISCOVERY='false'
  const output=join(work,'output')
  const config=installerConfig(output,filename,async ({appOutDir})=>{
    const installed=join(appOutDir,'resources/runtime')
    renameSync(runtime,installed)
    verifyProductFiles(installed,{hoisted:true})
    console.log('Testing the packaged desktop and private operations database...')
    execFileSync(join(appOutDir,desktopName+'.exe'),['--cluskit-smoke'],{cwd:appOutDir,stdio:'inherit',timeout:300000})
  })
  await build({projectDir:app,targets:Platform.WINDOWS.createTarget(['nsis'],Arch.x64),publish:'never',config})
  const setup=join(output,filename),hash=createHash('sha256')
  for await(const block of createReadStream(setup))hash.update(block)
  mkdirSync(out,{recursive:true})
  copyFileSync(setup,join(out,filename),constants.COPYFILE_EXCL)
  writeFileSync(join(out,filename+'.sha256'),hash.digest('hex')+'  '+filename+'\n',{flag:'wx'})
  console.log('Installer: '+join(out,filename))
}
if(import.meta.main)await build(...process.argv.slice(2))
