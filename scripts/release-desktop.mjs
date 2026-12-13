/** Local macOS release orchestration. Existing M12 scripts own packaging and acceptance. */
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { desktopBlockers, desktopHostPin as host } from './m12-desktop-package.mjs'
import { desktopApp as appName, desktopId, desktopDmgName, localDmgName, comparisonDmgName, productVersion, packageVersion, upstreamRelease, verifyDesktopBundleVersion } from './m12-desktop-version.mjs'

import { nextHomeName } from './next-desktop-isolation.mjs'

const root = resolve(import.meta.dirname, '..')
const node = '24.22.3'
const sha256 = /^[0-9a-f]{64}$/u
const help = `Usage: pnpm release:desktop --output <new-absolute-directory> [options]

  --output <dir>            Required; existing outputs are never replaced
  --upstream-built <dir>    Reuse a built, pinned upstream checkout outside this repo
  --upstream-cache <dir>    Cache root (cannot combine with --upstream-built)
                            Default: ~/Library/Caches/DeepSeek-OPS-HARNESS-upstream
  --local-check             Build and check a local Next DMG with the private InputHub adapter, no installation
  --comparison-only         Build an unqualified comparison artifact, never launch or install
  --target <dmg|directory>  Default: dmg
  --offline                 Pass --offline to the sealed kit's production install
  --check / --install / --repack / --approve-isolated-quit   Blocked pending public native integration
  --keep-temp               Keep the scratch tree and sealed kit after success
  --dry-run                 Validate paths and print every step without writing or building
  --help                    Show this help

Requires macOS arm64 or x64 and exact Node ${node}. Does not publish.`

export function parseReleaseArgs(args) {
  const type = names => Object.fromEntries(names.map(n => [n, { type: 'boolean' }]))
  const { values, tokens } = parseArgs({ args, tokens: true, strict: true,
    options: {
      ...type(['help','dry-run','offline','comparison-only','local-check','check','no-check','install','approve-isolated-quit','keep-temp']),
      output: {type:'string'}, target: {type:'string'}, 'upstream-built': {type:'string'},
      'upstream-cache': {type:'string'}, repack: {type:'string'},
    },
  })
  const options = tokens.filter(token => token.kind === 'option').map(token => token.name)
  if (new Set(options).size !== options.length) throw new Error('Options cannot be repeated.')
  if (values.help) return { help: true }
  const target = values.target ?? 'dmg'
  if (!['dmg','directory'].includes(target)) throw new Error('--target must be dmg or directory.')
  if (values['upstream-built'] !== undefined && values['upstream-cache'] !== undefined)
    throw new Error('--upstream-built and --upstream-cache cannot be combined.')
  if (target === 'directory' && (values.repack !== undefined || values.install))
    throw new Error('--repack and --install require --target dmg.')
  if (values.check && values['no-check']) throw new Error('--check and --no-check cannot be combined.')
  if (values.install && values['no-check']) throw new Error('--install requires acceptance; remove --no-check.')
  if (values['approve-isolated-quit'] && !values.install) throw new Error('--approve-isolated-quit requires --install.')
  for (const key of ['output','upstream-built','upstream-cache','repack']) {
    const path = values[key]
    if ((path !== undefined || key === 'output') && (!path || !isAbsolute(path) || path.includes('\0')))
      throw new Error('--'+key+' requires an absolute path.')
  }
  if (values['local-check'] && (target !== 'dmg' || values['comparison-only'] || values['no-check'] || values.install || values.repack))
    throw Error('Local checks require an isolated DMG check without installation or repack.')
  if (values['comparison-only'] && (values.check || values.install || values.repack || values['approve-isolated-quit']))
    throw Error('Comparison images cannot be launched, installed or repacked.')
  return { ...values, target, check: !values['comparison-only'] && !values['no-check'] && (target === 'dmg' || values.check === true) }
}

export function requireComparison(args) {
  if (!args['comparison-only'] || args.check || args.install || args.repack || args['approve-isolated-quit'])
    throw Error('Not qualified: '+desktopBlockers.join(', ')+'. Use --local-check for an isolated local build or --comparison-only for comparison.')
}

export function releaseEnvironment(ambient = process.env) {
  return {
    ...Object.fromEntries(Object.entries(ambient).filter(([name]) => !/^(?:CSC_|WIN_CSC_|APPLE_|DOWNLOAD_|DSH_DESKTOP_|CLUSKIT_DESKTOP_|GIT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_|npm_(?:package_)?config_electron_|npm_config_(?:platform|arch|target_arch)$)/iu.test(name))),
    PATH: [dirname(process.execPath), ambient.PATH ?? '/usr/bin:/bin'].join(':'),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  }
}

const info = path => lstatSync(path, {throwIfNoEntry: false})
const inside = (path, base) => path.toLowerCase() === base.toLowerCase() ||
  path.toLowerCase().startsWith(base.toLowerCase().replace(/\/$/u,'')+sep)
const overlap = (a,b) => inside(a,b) || inside(b,a)
const json = path => JSON.parse(readFileSync(path,'utf8'))
// Resolve existing ancestors, including symlinks on macOS. A dangling symlink is not free space.
function physical(path) {
  if (info(path)) return realpathSync(path)
  return join(physical(dirname(path)),basename(path))
}
function directory(path) {
  if (!info(path)?.isDirectory()) throw new Error('Expected a real directory: '+path)
  return realpathSync(path)
}
function newPath(path) {
  if (info(path)) throw new Error('Refusing to overwrite existing path: '+path)
  return physical(path)
}
function outside(path, protectedPaths) {
  if (protectedPaths.some(base => overlap(path,base)) || /(?:^|\/)[^/]+\.app(?:\/|$)/iu.test(path))
    throw new Error('Path overlaps a protected checkout, destination or application: '+path)
}
const runRead = (executable,args,cwd,env) => execFileSync(executable,args,{cwd,env,encoding:'utf8',stdio:['ignore','pipe','pipe']})
const git = (env,cwd,...args) => runRead('/usr/bin/git',args,cwd,env)
function cleanSource(checkout,env) {
  if (git(env,checkout,'status','--porcelain','--untracked-files=normal'))
    throw new Error('A real release must start from a clean committed product checkout; use --dry-run while editing.')
  return git(env,checkout,'rev-parse','HEAD').trim()
}
// A comparison-only trial can pin reviewed packaging tools separately from
// the clean product source. stage reads product bytes from git archive HEAD.
// No relaxed path exists for releases, user code, dependencies or upstream.
const comparisonTools=[
  'build-dmg.sh','scripts/release-desktop.mjs','scripts/m12-desktop-version.mjs',
  'scripts/m12-desktop-entry.mjs','scripts/next-desktop-isolation.mjs','scripts/m12-desktop-home.mjs',
  'scripts/m12-desktop-builder.mjs','scripts/m12-desktop-closure.mjs',
  'scripts/m12-desktop-package.mjs','scripts/m12-desktop-stage.mjs',
  'scripts/m12-linux-package.mjs','tests/m12-release-desktop.test.ts','tests/m12-desktop-closure.test.ts',
]
export function toolDigest(dir,local=false){
  const hash=createHash('sha256')
  const files = local ? [...comparisonTools,'scripts/next-input-adapter.mjs','scripts/m12-desktop-check.mjs',
    'scripts/stage-release.mjs','scripts/m12-release-preflight.mjs','packages/bundle-cluskit/assets/next-icon-macos.png'] : comparisonTools
  for(const name of files){
    const file=join(dir,name)
    if(!info(file)?.isFile()||realpathSync(file)!==file)throw Error('Invalid comparison input: '+name)
    hash.update(name+'\0').update(createHash('sha256').update(readFileSync(file)).digest())
  }
  return hash.digest('hex')
}
export function sourceRevision(c,env){
  const expected=env.CLUSKIT_COMPARISON_TOOLS_SHA256
  if(!expected)return cleanSource(c.checkout,env)
  requireComparison(c.args)
  if(!sha256.test(expected)||toolDigest(c.checkout)!==expected)throw Error('Comparison tool digest mismatch')
  const rows=git(env,c.checkout,'status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=none').split('\0')
  for(const row of rows)if(row&&(![' M ','?? '].includes(row.slice(0,3))||!comparisonTools.includes(row.slice(3))))
    throw Error('Unapproved changes outside comparison tools')
  return git(env,c.checkout,'rev-parse','HEAD').trim()
}
function pinned(path, env) {
  const gitRoot = git(env,path,'rev-parse','--show-toplevel').trim()
  if (realpathSync(gitRoot) !== path || git(env,path,'rev-parse','HEAD').trim() !== host)
    throw new Error('Expected the pinned upstream commit at the checkout root: '+path)
}
function verifyBuilt(path, arch, env) {
  directory(join(path,'.git'))
  pinned(path,env)
  const modifications = git(env,path,'diff','--no-ext-diff','--name-only','-z','HEAD','--').split('\0')
  if (modifications.some(Boolean))
    throw new Error('The built upstream checkout has tracked modifications: '+path)
  const mac = join(path,'apps','desktop','.desktop-build','targets','mac-'+arch)
  for (const [relative,isDir] of [
    ['electron',true], ['electron/Electron.app/Contents/MacOS/Electron',false],
    ['electron/Electron.app/Contents/Info.plist',false],
    ['dsh/node_modules/@deepseek-ai/dsh/package.json',false], ['runtime/versions.json',false],
  ]) {
    const file = join(mac,relative)
    if (!info(file) || !inside(realpathSync(file),path) ||
        (isDir ? !info(realpathSync(file)).isDirectory() : !info(realpathSync(file)).isFile()))
      throw new Error('Incomplete built upstream (missing '+relative+'): '+path)
  }
  const dsh = json(join(mac,'dsh/node_modules/@deepseek-ai/dsh/package.json'))
  const runtime = json(join(mac,'runtime/versions.json'))
  const electronVersion = runRead('/usr/libexec/PlistBuddy',
    ['-c','Print :CFBundleShortVersionString',join(mac,'electron/Electron.app/Contents/Info.plist')],path,env).trim()
  if (dsh.version!==upstreamRelease || runtime.node!==node || electronVersion!=='44.11.5')
    throw new Error('The built upstream has incompatible DSH, Node or Electron metadata: '+path)
}
function verifySignedApp(path, arch, env) {
  if (basename(path) !== appName) throw new Error('--repack requires a signed '+appName)
  const manifest = json(join(path,'Contents','Resources','cluskit','release.json'))
  if (manifest.product !== 'dsh-cluskit' || manifest.version !== productVersion || manifest.host !== host || manifest.platform !== 'darwin' ||
      manifest.arch !== arch || manifest.node !== node || !sha256.test(manifest.payloadSha256 ?? ''))
    throw new Error('--repack App must match product '+productVersion+', this Mac, the pinned host, and the sealed runtime.')
  runRead('/usr/bin/codesign',['--verify','--deep','--strict',path],dirname(path),env)
  verifyDesktopBundleVersion(path,productVersion)
}
function checkInstallDestination(app) {
  const parent = dirname(app)
  const status = info(parent)
  if (status && (!status.isDirectory() || status.uid !== process.getuid() || status.mode & 0o022))
    throw new Error('The install directory must be a real directory owned by you: '+parent)
  newPath(app)
}
function configuration(args, env) {
  const { arch, platform, versions } = process
  if (platform !== 'darwin' || !['arm64','x64'].includes(arch)) throw new Error('Desktop release requires macOS arm64 or x64.')
  if (versions.node !== node) throw new Error('Desktop release requires Node '+node+'.')
  const checkout = realpathSync(root), home = realpathSync(homedir()), tempParent = directory(realpathSync(tmpdir()))
  const locked = directory(join(checkout,'third_party','deepseek-harness'))
  pinned(locked,env)
  if (git(env,locked,'status','--porcelain','--untracked-files=normal'))
    throw new Error('The locked upstream worktree is not clean.')
  const protectedPaths = [locked, join(checkout,'.git'), '/Applications',join(home,'Applications'),
    ...['.dsh',nextHomeName,'.dsh-cluskit','.clusclaw-dsh'].map(d=>physical(join(home,d)))]
  if (protectedPaths.some(p=>inside(tempParent,p)) || inside(tempParent,checkout))
    throw new Error('The temp directory must be outside the checkout, application and user state directories.')
  const output = newPath(args.output)
  outside(output,[...protectedPaths,checkout])
  const installedApp = join(home,'Applications',appName)
  if (args.install) checkInstallDestination(installedApp)
  const cache = args['upstream-built'] ? undefined :
    physical(args['upstream-cache'] ?? join(home,'Library','Caches','DeepSeek-OPS-HARNESS-upstream'))
  if (cache) outside(cache,[...protectedPaths,checkout,output])
  const target = 'mac-'+arch
  const candidate = args['upstream-built'] ?? join(cache,host,target)
  const exists = info(candidate) !== undefined
  if (!exists && args['upstream-built']) throw new Error('--upstream-built does not exist: '+candidate)
  const upstreamBuilt = exists ? directory(realpathSync(candidate)) : physical(candidate)
  outside(upstreamBuilt,[...protectedPaths,checkout,output])
  if (cache && !inside(upstreamBuilt,cache)) throw new Error('Upstream cache checkout escaped its root.')
  if (exists) verifyBuilt(upstreamBuilt,arch,env)
  const repack = args.repack && directory(realpathSync(args.repack))
  if (repack) {
    if (overlap(repack,output) || overlap(repack,upstreamBuilt) || (cache && overlap(repack,cache)))
      throw new Error('--repack App overlaps release paths.')
    verifySignedApp(repack,arch,env)
  }
  return { args, checkout, locked, tempParent, output, installedApp, cache, upstreamBuilt,
    needsUpstream: !exists, target, arch, repack, mode: repack ? 'repack' : 'full' }
}

const setupSteps = (c,path) => [
  ['/usr/bin/git',['clone','--no-local','--no-checkout','--',c.locked,path],c.checkout],
  ['/usr/bin/git',['checkout','--detach',host],path],
  ['pnpm',['install','--frozen-lockfile'],path],
  ['pnpm',['run','package:desktop:dir',c.target,'--unsigned'],path],
]

function releaseSteps(c,scratch,artifact,seal) {
  const kit = join(scratch,'sealed-kit'), source = join(scratch,'upstream')
  const packageOutput = c.args.target === 'dmg' ? join(scratch,'package-out') : c.output
  const nodeCommand = (script,args,cwd = c.checkout) => [process.execPath,[join(c.checkout,'scripts',script),...args],cwd]
  const local = c.args['local-check']
  const check = [artifact,'--expected-seal='+seal,...(local ? ['--local-check'] : []),...(c.args.install ? ['--install'] : [])]
  return {
    copy: ['/bin/cp',['-cRP',c.upstreamBuilt,source],scratch],
    stage: local ? nodeCommand('stage-release.mjs',['kit',kit]) : nodeCommand('m12-desktop-stage.mjs',['stage',kit,...(c.args.offline?['--offline']:[])]),
    install: ['pnpm',['install','--prod','--frozen-lockfile',...(c.args.offline ? ['--offline'] : [])],kit],
    seal: local ? [process.execPath,[join(kit,'scripts/stage-release.mjs'),'seal'],kit] : nodeCommand('m12-desktop-stage.mjs',['seal',kit]),
    preflight: local ? nodeCommand('m12-release-preflight.mjs',[kit]) : nodeCommand('m12-desktop-stage.mjs',['preflight',kit]),
    package: nodeCommand('m12-desktop-package.mjs',[source,kit,packageOutput,c.args.target,...(local ? ['--local-check'] : c.args['comparison-only'] ? ['--comparison-only'] : c.repack ? [c.repack] : [])]),
    ...(c.args.check ? {check:nodeCommand('m12-desktop-check.mjs',check)} : {}),
    ...(c.args['approve-isolated-quit'] ? {quit:nodeCommand('m12-desktop-check.mjs',[c.installedApp,'--expected-seal='+seal,'--approve-isolated-quit'])} : {}),
  }
}
export function dryRunPlan(c) {
  const scratch = join(c.tempParent,'dsh-desktop-<temp>')
  const local = c.args['local-check']
  const dmgName = (local ? localDmgName : c.args['comparison-only'] ? comparisonDmgName : desktopDmgName)(productVersion,c.arch)
  return {
    dryRun:true, appName, appId:desktopId, qualified:false, blocked:!local && !c.args['comparison-only'], blockedBy:desktopBlockers, version:productVersion, packageVersion, upstreamRelease, mode:c.mode, arch:c.arch, node, host, target:c.args.target, output:c.output,
    upstreamBuilt:c.upstreamBuilt, upstreamPreparation:c.needsUpstream ? 'build into cache' : 'reuse verified checkout',
    upstreamSetup:c.needsUpstream ? setupSteps(c,join(dirname(c.upstreamBuilt),'.preparing-<temp>','upstream')) : [],
    beforePackage:local ? 'Verify stock, stage only the temporary InputHub and native brand clients and verify the complete inventory.' : 'Verify the untouched pinned desktop runtime and stage only the external Cluskit overlay.',
    ...releaseSteps(c,scratch,c.args.target==='dmg' ? '<new DMG>' : '<new output App>','<payloadSha256>'),
    checkRequested:c.args.check, installRequested:!!c.args.install, quitRequested:!!c.args['approve-isolated-quit'], keepTemp:!!c.args['keep-temp'],
    ...(local ? {receipt:join(c.output,'local-check-receipt.json')} : c.args['comparison-only']?{receipt:join(c.output,'comparison-only-receipt.json')}:{}),
    ...(c.args.target==='dmg'
      ? {artifacts:[join(c.output,dmgName),join(c.output,dmgName+'.sha256')]}
      : {...(c.args.check ? {acceptanceLog:join(c.output,'desktop-check.log')} : {})}),
    cleanup:'Remove only our own scratch workspace on success unless --keep-temp; never remove an input or cache.',
  }
}

const run = ([executable,args,cwd],env) => execFileSync(executable,args,{cwd,env,stdio:['ignore',2,2]})
function createUpstream(c,env) {
  const parent = dirname(c.upstreamBuilt)
  mkdirSync(parent,{recursive:true,mode:0o700})
  if (physical(parent) !== parent) throw new Error('Cache parent changed during preparation.')
  const prep = mkdtempSync(join(parent,'.preparing-'))
  const source = join(prep,'upstream')
  try {
    for (const step of setupSteps(c,source)) run(step,env)
    verifyBuilt(source,c.arch,env)
    newPath(c.upstreamBuilt)
    renameSync(source,c.upstreamBuilt)
    rmSync(prep,{recursive:true})
  } catch (err) {
    console.error('Upstream preparation failed; kept diagnostic tree: '+prep)
    throw err
  }
}
function packagedReceipt(stdout) {
  // The lower-level CLI emits a trailing JSON object after its inherited subprocess logs.
  const boundary = stdout.lastIndexOf('\n{')
  if (boundary>=0) process.stderr.write(stdout.slice(0,boundary+1))
  try { return JSON.parse(stdout.slice(boundary+1)) }
  catch { throw new Error('The packager did not emit a valid release receipt.') }
}
function runAcceptance([executable,args,cwd],env,log) {
  const result = spawnSync(executable,args,{cwd,env,encoding:'utf8',maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']})
  const evidence = (result.stdout??'')+(result.stderr??'')+'\nDesktop acceptance exit: '+(result.status??result.signal??'not started')+'\n'
  writeFileSync(log,evidence,{flag:'wx',mode:0o600})
  process.stderr.write(evidence)
  if (result.error) throw result.error
  if (result.status!==0) throw new Error('Desktop acceptance did not pass; see '+log)
}
function moveArtifact(source, destination) {
  try {
    renameSync(source, destination)
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
    copyFileSync(source, destination, constants.COPYFILE_EXCL)
    unlinkSync(source)
  }
}
function appFrom(output) {
  const apps = [join(output,appName),...readdirSync(output,{withFileTypes:true}).filter(item=>item.isDirectory())
    .map(item=>join(output,item.name,appName))]
    .filter(path=>info(path)?.isDirectory()&&inside(realpathSync(path),output))
  if (apps.length!==1) throw new Error('Unable to identify the packaged App in '+output)
  return apps[0]
}
// build-dmg.sh moves the comparison output directory to dist after this script exits.
// Resolve artefacts relative to their receipt, never to the deleted staging path.
export function comparisonPaths(dir,paths){
  const result={pathBase:'receipt-directory'}
  for(const [key,path] of Object.entries(paths)){
    if(!isAbsolute(path)||!inside(path,dir))throw Error('Comparison artefact outside output')
    result[key]=relative(dir,path)||'.'
  }
  return result
}
async function main() {
  const args = parseReleaseArgs(process.argv.slice(2))
  if (args.help) { console.log(help); return }
  const env = releaseEnvironment()
  const local = !!args['local-check']
  if (!args['dry-run'] && !local) requireComparison(args)
  const c = configuration(args,env)
  if (args['dry-run']) { console.log(JSON.stringify(dryRunPlan(c),null,2)); return }
  if (local) console.error('Local Next build with private input bridge. No install or publication.')
  else console.error('COMPARISON ONLY: '+desktopBlockers.join(', ')+'. Do not install or launch.')
  const revision = sourceRevision(c,env)
  if (c.needsUpstream && args.offline) throw Error('Offline comparison requires a prebuilt pinned desktop cache')
  if (c.needsUpstream) createUpstream(c,env)
  console.error('Reusable pinned upstream: '+c.upstreamBuilt)
  const scratch = mkdtempSync(join(c.tempParent,'dsh-desktop-'))
  try {
    const dmgOnly = args.target === 'dmg'
    const packageOutput = dmgOnly ? join(scratch,'package-out') : c.output
    const logDir = dmgOnly ? scratch : c.output
    let steps = releaseSteps(c,scratch)
    run(steps.stage,env)
    run(steps.install,env)
    run(steps.seal,env)
    const { version, sourceBase, payloadSha256, lockSha256 } = json(join(scratch,'sealed-kit','release.json'))
    if (version!==productVersion || sourceBase!==revision || sourceRevision(c,env)!==revision ||
      !sha256.test(payloadSha256??'') || !sha256.test(lockSha256??''))
      throw new Error('Closed release kit does not match the committed product version or content digests.')
    run(steps.preflight,env)
    run(steps.copy,env)
    // Only the scratch copy may receive the two verified client replacements.
    if (newPath(c.output)!==c.output) throw new Error('Output path changed during staging.')
    if (args.install) checkInstallDestination(c.installedApp)
    const [executable,argv,cwd] = steps.package
    const stdout = execFileSync(executable,argv,{cwd,env,encoding:'utf8',maxBuffer:16*1024*1024,stdio:['ignore','pipe','inherit']})
    const receipt = packagedReceipt(stdout.trim())
    if (receipt.qualified!==false || receipt.packageVersion!==packageVersion || receipt.upstreamRelease!==upstreamRelease || !sha256.test(receipt.runtimeManifest??'') || receipt.version!==version) throw new Error('Packaged release version does not match the kit.')
    if (dmgOnly && (receipt.dmg!==join(packageOutput,(local ? localDmgName : comparisonDmgName)(version,c.arch)) ||
      !info(receipt.dmg)?.isFile() || !info(receipt.dmg+'.sha256')?.isFile() ||
      receipt.firstPartySha256!==payloadSha256 || !sha256.test(receipt.sha256??'') || receipt.host!==host))
      throw new Error('Invalid DMG packaging receipt.')
    if (!dmgOnly && receipt.directory!==packageOutput) throw new Error('Invalid directory packaging receipt.')
    const app = appFrom(packageOutput)
    const macVersion = verifyDesktopBundleVersion(app,version,{comparison:!local,local})
    steps = releaseSteps(c,scratch,receipt.dmg??app,payloadSha256)
    const acceptanceLog = steps.check && join(logDir,'desktop-check.log')
    const quitLog = steps.quit && join(logDir,'desktop-quit.log')
    if (steps.check) runAcceptance(steps.check,env,acceptanceLog)
    if (steps.quit) runAcceptance(steps.quit,env,quitLog)
    let dmg = null, dmgSha256File = null, dmgBytes = null
    if(sourceRevision(c,env)!==revision)throw Error('Product checkout changed during comparison')
    if (dmgOnly) {
      if (newPath(c.output)!==c.output) throw new Error('Output path changed during packaging.')
      mkdirSync(dirname(c.output),{recursive:true})
      mkdirSync(c.output)
      dmg = join(c.output,basename(receipt.dmg))
      dmgSha256File = dmg+'.sha256'
      dmgBytes = info(receipt.dmg).size
      moveArtifact(receipt.dmg,dmg)
      moveArtifact(receipt.dmg+'.sha256',dmgSha256File)
    }
    const receiptPath = join(c.output,local?'local-check-receipt.json':'comparison-only-receipt.json')
    const result = {appName,appId:desktopId,qualified:false, comparisonOnly:!local,toolsSha256:toolDigest(c.checkout,local), runtimeManifest:receipt.runtimeManifest,
      blockedBy:desktopBlockers,version,packageVersion,upstreamRelease,macVersion,mode:c.mode,arch:c.arch,node,host,sourceBase,payloadSha256,lockSha256,
      ...(dmgOnly
        ? {...comparisonPaths(c.output,{dmg,dmgSha256File}),dmgBytes}
        : {...comparisonPaths(c.output,{app,directory:receipt.directory,receiptPath}),...(acceptanceLog?{acceptanceLog}:{}),...(quitLog?{quitLog}:{})}),
      dmgSha256:receipt.sha256??null,upstreamBuilt:c.upstreamBuilt,checked:!!steps.check,
      installed:!!args.install,quitVerified:!!steps.quit,
      ...(args.install?{installedApp:c.installedApp}:{}),
      ...(args['keep-temp']?{temporary:scratch,...(dmgOnly&&acceptanceLog?{acceptanceLog}:{}),...(dmgOnly&&quitLog?{quitLog}:{})}:{}),
    }
    const serialized = JSON.stringify(result,null,2)+'\n'
    if (receiptPath) writeFileSync(receiptPath,serialized,{flag:'wx',mode:0o600})
    if (!args['keep-temp']) rmSync(scratch,{recursive:true})
    process.stdout.write(serialized)
  } catch (err) {
    console.error('Release failed; kept diagnostic tree: '+scratch)
    throw err
  }
}

if (import.meta.main) main().catch(error => {
  // Avoid dumping the child's environment or exposing large process-error buffers.
  if (error.stdout) console.error(String(error.stdout).trim())
  console.error(error.message)
  process.exitCode = 1
})
