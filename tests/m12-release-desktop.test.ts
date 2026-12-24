import {afterEach,expect,it} from 'vitest'
import {execFileSync,spawnSync} from 'node:child_process'
import {cpSync,copyFileSync,writeFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const script=resolve('scripts/release-desktop.mjs')
const {parseReleaseArgs,dryRunPlan,releaseEnvironment}=await import(pathToFileURL(script).href)
const {desktopDmgName,verifyDesktopBundleVersion,desktopVersion,productVersion,productVersionKey,upstreamRelease,packageVersion,packageVersionFor,linuxRunName}=await import(pathToFileURL(resolve('scripts/m12-desktop-version.mjs')).href)
const {resolveDesktopHome}=await import(pathToFileURL(resolve('scripts/m12-desktop-home.mjs')).href)
// The Cluskit plugin tracks the stock 0.3.x host declared in package.json.
const hostVersion=JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']
const pluginHost=hostVersion.startsWith('0.3.')
const thirdPartyRelease=JSON.parse(readFileSync(resolve('third_party/deepseek-harness/package.json'),'utf8')).version
const expectedRelease=pluginHost?hostVersion:'0.2.3-alpha.4'
const temp:string[]=[]
const fixture=()=>{const p=realpathSync(mkdtempSync(join(tmpdir(),'dsh-desktop-plan-test-')));temp.push(p);return p}
afterEach(()=>{for(const p of temp.splice(0))rmSync(p,{recursive:true,force:true})})

const out=['--output','/tmp/never-created']
it.each([
 [['--unknown'],/Unknown option/u],
 [['--output','relative'],/absolute path/u],
 [[...out,'--target','directory','--repack','/tmp/Source.app'],/require --target dmg/u],
 [[...out,'--approve-isolated-quit'],/requires --install/u],
 [[...out,'--install','--no-check'],/requires acceptance/u],
 [[...out,'--check','--no-check'],/cannot be combined/u],
 [[...out,'--upstream-built','/a','--upstream-cache','/b'],/cannot be combined/u],
 [[...out,'--target','zip'],/must be dmg or directory/u],
 [[...out,'--output','/other'],/cannot be repeated/u],
] as const)('rejects invalid options %j',(args,error)=>{
 expect(()=>parseReleaseArgs(args)).toThrowError(error)
})

it('builds a cold full DMG dry-run with the local host prep and isolated check, not installation',()=>{
 const c={args:parseReleaseArgs([...out,'--dry-run','--offline']),checkout:'/repo',locked:'/repo/third_party/deepseek-harness',
  arch:'arm64',target:'mac-arm64',upstreamBuilt:'/tmp/cache/mac-arm64',tempParent:'/tmp',output:out[1],
  mode:'full',needsUpstream:true}
 const plan=dryRunPlan(c)
 expect(plan.mode).toBe('full')
 expect(plan.appName).toBe('DeepSeek Harness Next.app')
 expect(plan.appId).toBe('com.iskylite.dshcluskit.next')
 expect(plan.version).toBe('0.0.8')
 expect(plan.packageVersion).toBe(expectedRelease+'+cluskit.0.0.8')
 expect(plan.upstreamRelease).toBe(expectedRelease)
 expect(plan.host).toBe('da0d9842537f4ce472691d53ad9467eaa5a0b0a8')
 expect(plan.upstreamSetup[3][1]).toEqual(['run','package:desktop:dir','mac-arm64','--unsigned'])
 expect(plan.copy[1][1]).toBe(c.upstreamBuilt)
 expect(plan.package[1]).toHaveLength(5)
 expect(plan.package[1][3]).toBe('/tmp/dsh-desktop-<temp>/package-out')
 expect(plan.artifacts).toEqual([
  '/tmp/never-created/DeepSeek-Harness-Next-'+expectedRelease+'+cluskit.0.0.8-arm64-adhoc.dmg',
  '/tmp/never-created/DeepSeek-Harness-Next-'+expectedRelease+'+cluskit.0.0.8-arm64-adhoc.dmg.sha256',
 ])
 expect(plan.receipt).toBeUndefined()
 expect(plan.acceptanceLog).toBeUndefined()
 expect(plan.install[1]).toEqual(['install','--prod','--frozen-lockfile','--offline'])
 expect(plan.check[1]).toEqual(['/repo/scripts/m12-desktop-check.mjs','<new DMG>','--expected-seal=<payloadSha256>'])
 expect(plan.installRequested).toBe(false)
 expect(plan.quit).toBeUndefined()
})

it('uses the repack App as the fifth packaging argument and gates installed quit on explicit request',()=>{
 const repack='/past release/DeepSeek Harness Next.app',installedApp='/home/Applications/DeepSeek Harness Next.app'
 const plan=dryRunPlan({args:parseReleaseArgs([...out,'--repack',repack,'--dry-run','--install','--approve-isolated-quit']),
  checkout:'/repo',tempParent:'/tmp',output:out[1],arch:'x64',upstreamBuilt:'/ready',mode:'repack',needsUpstream:false,repack,installedApp})
 expect(plan.upstreamSetup).toEqual([])
 expect(plan.package[1]).toHaveLength(6)
 expect(plan.package[1][5]).toBe(repack)
 expect(plan.check[1]).toContain('--install')
 expect(plan.quit[1]).toEqual(['/repo/scripts/m12-desktop-check.mjs',installedApp,'--expected-seal=<payloadSha256>','--approve-isolated-quit'])
})

it('does not install output directories and runs an isolated App check only on request',()=>{
 expect(parseReleaseArgs([...out,'--target','directory']).check).toBe(false)
 expect(parseReleaseArgs([...out,'--target','directory','--check']).check).toBe(true)
 expect(parseReleaseArgs([...out,'--no-check']).check).toBe(false)
})

it('does not forward external publishing, architecture or runtime injection into child processes',()=>{
 const env=releaseEnvironment({PATH:'/usr/bin',CSC_IDENTITY_AUTO_DISCOVERY:'true',CSC_LINK:'SECRET',WIN_CSC_LINK:'SECRET',
  APPLE_ID:'SECRET',DOWNLOAD_TEST_ORIGIN:'SECRET',DSH_DESKTOP_PACKAGE_CACHE_DIR:'/ambient',
  CLUSKIT_DESKTOP_TARGET:'directory',ELECTRON_MIRROR:'https://foreign.example',npm_config_electron_mirror:'https://foreign.example',
  npm_package_config_electron_customDir:'foreign',GIT_DIR:'/foreign',NODE_OPTIONS:'--require bad',npm_config_arch:'foreign',
  HTTPS_PROXY:'https://example.com'})
 for(const key of ['CSC_LINK','WIN_CSC_LINK','APPLE_ID','DOWNLOAD_TEST_ORIGIN','DSH_DESKTOP_PACKAGE_CACHE_DIR',
  'CLUSKIT_DESKTOP_TARGET','ELECTRON_MIRROR','npm_config_electron_mirror','npm_package_config_electron_customDir','GIT_DIR','NODE_OPTIONS','npm_config_arch'])
  expect(env[key]).toBeUndefined()
 expect(env.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false')
 expect(env.HTTPS_PROXY).toBe('https://example.com')
})

// A fresh APFS copy invalidates the index stat cache for 25k files. One real
// read-only status took 5.37s cold; keep the existing CLI budget local to these
// physical tests. Never refresh the user's index or substitute the git binary.
const physicalBudget=25_000
const pin='da0d9842537f4ce472691d53ad9467eaa5a0b0a8'
const tag='dsh-v0.2.3-alpha.4'
const git=(cwd:string,...args:string[])=>execFileSync('/usr/bin/git',args,{
 cwd,encoding:'utf8',env:{...releaseEnvironment(),GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},
}).trim()
const assertPhysicalPin=(cwd:string,expectedPin=pin,expectedTag=tag)=>{
 expect(realpathSync(git(cwd,'rev-parse','--show-toplevel'))).toBe(cwd)
 expect(git(cwd,'rev-parse','HEAD','refs/tags/'+expectedTag+'^{}')).toBe(expectedPin+'\n'+expectedPin)
 expect(git(cwd,'rev-parse','--shared-index-path')).toBe('')
}
// The CLI gates on the pinned runtime. Keep that gate intact and report the
// pinned version to this child only, so the checkout/tag checks still run on
// the installed Node. Never inject this preload into a real invocation.
const pinnedRuntime=join(import.meta.dirname,'fixtures','node-version-24.cjs')
const dryCli=(cwd:string,...args:string[])=>spawnSync(process.execPath,['--require',pinnedRuntime,join(cwd,'scripts','release-desktop.mjs'),'--dry-run',...args],{
 cwd,encoding:'utf8',timeout:physicalBudget,
})

// The pinned runtime gate itself stays covered when the host Node differs.
it.runIf(process.versions.node!=='24.22.3')('CLI refuses to package from an unpinned runtime',()=>{
 const scratch=fixture(),output=join(scratch,'new-output')
 const r=spawnSync(process.execPath,[join(resolve(),'scripts','release-desktop.mjs'),'--dry-run','--output',output],{cwd:resolve(),encoding:'utf8',timeout:physicalBudget})
 expect(r.status).toBe(1)
 expect(r.stderr).toContain('Desktop release requires Node 24.22.3')
 expect(existsSync(output)).toBe(false)
},physicalBudget)

it('CLI validates the physical checkout and exact release tag without creating output or cache',()=>{
 const scratch=fixture(),output=join(scratch,'new-output'),cache=join(scratch,'new-cache')
 if(process.platform!=='darwin'){
  const result=dryCli(resolve(),'--output',output)
  expect(result.status).toBe(1);expect(result.stderr).toMatch(/macOS arm64 or x64/u)
  return
 }
 assertPhysicalPin(resolve('third_party','deepseek-harness'),pluginHost?'3c8592f5417a5cb74e52832ac656260f3a3b58ee':pin,'dsh-v'+(pluginHost?thirdPartyRelease:expectedRelease))
 const dry=dryCli(resolve(),'--output',output,'--upstream-cache',cache)
 if(pluginHost){
  expect(dry.status).toBe(1)
  expect(dry.stdout).toBe('')
  expect(dry.stderr).toContain('Expected the pinned upstream commit at the checkout root:')
 }else{
  expect(dry.status).toBe(0)
  expect(JSON.parse(dry.stdout)).toMatchObject({output,mode:'full',dryRun:true,host:pin,upstreamRelease:'0.2.3-alpha.4'})
 }
 expect(existsSync(output)).toBe(false)
 expect(existsSync(cache)).toBe(false)
},physicalBudget)

it.runIf(process.platform==='darwin')('CLI rejects aliases, checkout output, dangling links and an actually dirty pin',()=>{
 // Git ignores --local for a shallow source and would repack the entire
 // history. Fetch just the pinned tag from the local repository in that case.
 // Keep the real checkout, pin, index, dirty-tree checks and timeout intact.
 const scratch=fixture(),checkout=join(scratch,'checkout'),welcome=join(checkout,'third_party','deepseek-harness')
 mkdirSync(join(checkout,'third_party'),{recursive:true})
 for(const dir of ['scripts','packages/plugin-ops-store/migrations'])
  cpSync(resolve(dir),join(checkout,dir),{recursive:true})
 copyFileSync(resolve('package.json'),join(checkout,'package.json'))
 const source=resolve('third_party','deepseek-harness')
 const mode=git(source,'rev-parse','--is-shallow-repository')==='true'
  ? ['--no-local','--single-branch','--depth=1'] : ['--local','--shared']
 git(checkout,'-c','advice.detachedHead=false','clone','--quiet',...mode,'--branch',tag,'--',source,welcome)
 assertPhysicalPin(welcome)
 const run=(...args:string[])=>dryCli(checkout,...args)
 const output=join(scratch,'new-output'),cache=join(scratch,'new-cache'),alias=join(scratch,'locked-alias')
 symlinkSync(welcome,alias,'dir')
 const denied=run('--output',output,'--upstream-built',alias)
 expect(denied.status).toBe(1)
 expect(denied.stderr).toMatch(/overlaps a protected checkout/u)
 const taken=join(scratch,'dangling')
 symlinkSync(join(scratch,'no-target'),taken)
 const refused=run('--output',taken,'--upstream-cache',cache)
 expect(refused.status).toBe(1)
 expect(refused.stderr).toMatch(/Refusing to overwrite existing path/u)
 const inCheckout=join(checkout,'scripts','never-created-release-directory')
 const deniedOutput=run('--output',inCheckout,'--upstream-cache',cache)
 expect(deniedOutput.status).toBe(1)
 expect(deniedOutput.stderr).toMatch(/overlaps a protected checkout/u)
 expect(existsSync(inCheckout)).toBe(false)
 writeFileSync(join(welcome,'untracked-release-fixture'),'dirty',{flag:'wx'})
 expect(git(welcome,'status','--porcelain','--untracked-files=normal')).toBe('?? untracked-release-fixture')
 const dirty=run('--output',output,'--upstream-cache',cache)
 expect(dirty.status).toBe(1)
 expect(dirty.stderr).toMatch(/locked upstream worktree is not clean/u)
 expect(existsSync(output)).toBe(false)
 expect(existsSync(cache)).toBe(false)
},physicalBudget)

it('pins the eight first-party manifests, keeping the host dependency version independent',()=>{
 const packages=readdirSync(resolve('packages'),{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>resolve('packages',d.name,'package.json'))
 expect(packages).toHaveLength(7)
 for(const path of [resolve('package.json'),...packages]){
  const manifest=JSON.parse(readFileSync(path,'utf8'))
  expect(manifest.version).toBe('0.0.8')
  for(const [name,version] of Object.entries(manifest.dependencies??{})){
   if(name.startsWith('@cluskit/'))expect(version).toBe('workspace:*')
  }
 }
 expect(JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']).toBe(expectedRelease)
})

it('preserves stable and numbered alpha release identities while preserving the stock short version and numeric Apple build',()=>{
 expect(productVersionKey).toBe('CluskitReleaseVersion')
 expect(desktopVersion(productVersion)).toEqual({version:'0.0.8',shortVersion:expectedRelease,bundleVersion:'10'})
 expect(desktopDmgName(productVersion,'arm64')).toBe('DeepSeek-Harness-Next-'+expectedRelease+'+cluskit.0.0.8-arm64-adhoc.dmg')
 expect(desktopDmgName(productVersion,'x64')).toBe('DeepSeek-Harness-Next-'+expectedRelease+'+cluskit.0.0.8-x64-adhoc.dmg')
 expect(desktopVersion('0.0.0-alpha01')).toEqual({version:'0.0.0-alpha01',shortVersion:expectedRelease,bundleVersion:'1'})
 expect(desktopVersion('0.0.0-alpha02')).toEqual({version:'0.0.0-alpha02',shortVersion:expectedRelease,bundleVersion:'2'})
 expect(()=>desktopVersion('0.0.9')).toThrow(/positive desktop build number/u)
 expect(()=>desktopVersion('0.0.0-alpha00')).toThrow()
 expect(()=>desktopVersion('00.0.1')).toThrow()
 expect(()=>desktopVersion('0.2.3-alpha.4')).toThrow()
})


it('uses the exact pinned release plus private build metadata only for distribution names',()=>{
 expect(upstreamRelease).toBe(expectedRelease)
 expect(packageVersion).toBe(upstreamRelease+'+cluskit.'+productVersion)
 for(const manifest of ['package.json','apps/desktop/package.json'])
  expect(JSON.parse(readFileSync(resolve('third_party/deepseek-harness',manifest),'utf8')).version).toBe(pluginHost?thirdPartyRelease:upstreamRelease)
 expect(desktopDmgName(productVersion,'${arch}')).toBe('DeepSeek-Harness-Next-'+packageVersion+'-${arch}-adhoc.dmg')
 expect(linuxRunName(upstreamRelease,productVersion,'x64')).toBe('DeepSeek-OPS-HARNESS-'+packageVersion+'-linux-amd64.run')
 expect(linuxRunName(upstreamRelease,productVersion,'arm64')).toBe('DeepSeek-OPS-HARNESS-'+packageVersion+'-linux-arm64.run')
 expect(packageVersionFor('1.2.3','0.0.5-alpha01')).toBe('1.2.3+cluskit.0.0.5-alpha01')
 expect(desktopVersion(productVersion).bundleVersion).toBe(String(JSON.parse(readFileSync(resolve('package.json'),'utf8')).desktopBuildNumber))
 expect(()=>desktopVersion(packageVersion)).toThrow()
 for(const bad of ['^0.2.3','0.2.3-alpha.4+sha','0.2.3-','0.2.3/alpha','1.2.3-alpha..4','1.2.3-alpha.04',null]){
  expect(()=>packageVersionFor(bad,productVersion)).toThrow()
  expect(()=>packageVersionFor(upstreamRelease,bad)).toThrow()
 }
})

it('rejects a stock DSH home, descendants, ancestors and physical aliases before creating directories',()=>{
 const root=fixture(), user=join(root,'owner'), state=join(root,'original-state'), stock=join(user,'.dsh')
 mkdirSync(user);mkdirSync(state);symlinkSync(state,stock,'dir')
 const alias=join(root,'alias')
 symlinkSync(state,alias,'dir')
 const rejected=[user,root,stock,join(stock,'would-create'),state,join(state,'would-create'),join(alias,'would-create')]
 for(const path of rejected)expect(()=>resolveDesktopHome(path,user)).toThrow(/overlap the stock DeepSeek Harness/u)
 expect(readdirSync(state)).toEqual([])
 expect(readdirSync(user)).toEqual(['.dsh'])
 const accepted=join(user,'.dsh-cluskit','independent')
 expect(resolveDesktopHome(accepted,user)).toBe(accepted)
 expect(existsSync(accepted)).toBe(false)
})

it('retains the pinned icon, welcome and native About sources; rejects substituted artwork',async()=>{
 const {verifyNativeDesktopBrand}=await import(pathToFileURL(resolve('scripts/m12-desktop-package.mjs')).href)
 const source=realpathSync('third_party/deepseek-harness')
 const root=fixture()
 const app='apps/desktop'
 const files=['resources/icon-macos.png','renderer/assets/welcome-brand.svg','src/main.ts','src/locale.ts']
 for(const file of files){
  mkdirSync(join(root,app,file,'..'),{recursive:true})
  copyFileSync(join(source,app,file),join(root,app,file))
 }
 if(pluginHost){
  expect(git(source,'hash-object','--',app+'/src/main.ts')).toBe('ede9ee2cb1cda235cd9e0a8894ff04cd44bb5c68')
  expect(()=>verifyNativeDesktopBrand(root)).toThrow('Pinned Desktop About source changed: src/main.ts')
  // Exercise all original substitution guards with the same pinned historical
  // object as the local clone test. Do not change the actual checkout.
  const original=execFileSync('/usr/bin/git',['show',pin+':'+app+'/src/main.ts'],{
   cwd:source,env:{...releaseEnvironment(),GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'file'},
  })
  writeFileSync(join(root,app,'src/main.ts'),original)
 }
 expect(()=>verifyNativeDesktopBrand(root)).not.toThrow()
 for(const file of files){
  const to=join(root,app,file),original=readFileSync(to)
  if(!pluginHost||file!=='src/main.ts')expect(original.equals(readFileSync(join(source,app,file)))).toBe(true)
  writeFileSync(to,'replaced')
  expect(()=>verifyNativeDesktopBrand(root)).toThrow(/Pinned Desktop/u)
  writeFileSync(to,original)
 }
})

it.skipIf(process.platform!=='darwin')('checks Next name, private identity and host version before comparison handoff without launching an App',()=>{
 const dir=fixture(),contents=join(dir,'Contents')
 mkdirSync(contents)
 const keys={CFBundleName:'DeepSeek Harness Next',CFBundleExecutable:'DeepSeek Harness Next',CFBundleIdentifier:'com.iskylite.dshcluskit.next',
  CluskitQualification:'comparison-only',CluskitPackageVersion:packageVersion,CluskitReleaseVersion:productVersion,
  CFBundleShortVersionString:upstreamRelease,CFBundleVersion:desktopVersion(productVersion).bundleVersion}
 const check=(patch:Record<string,string>)=>{
  const pairs=Object.entries({...keys,...patch}).map(([k,v])=>'<key>'+k+'</key><string>'+v+'</string>').join('')
  writeFileSync(join(contents,'Info.plist'),'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>'+pairs+'</dict></plist>')
  return verifyDesktopBundleVersion(dir,productVersion,{comparison:true})
 }
 expect(check({})).toEqual(desktopVersion(productVersion))
 expect(()=>check({CFBundleURLTypes:'dsh'})).toThrow('Unexpected desktop URL registration')
 expect(check({CFBundleDisplayName:'DeepSeek Harness Next'})).toEqual(desktopVersion(productVersion))
 for(const [key,wrong] of Object.entries({CFBundleName:'DeepSeek Harness',CFBundleDisplayName:'DeepSeek Harness',
  CFBundleExecutable:'DeepSeek Harness',CFBundleIdentifier:'com.iskylite.dshcluskit',
  CFBundleShortVersionString:productVersion,CluskitQualification:'qualified'})){
  expect(()=>check({[key]:wrong})).toThrow(key+' mismatch:')
 }
})
