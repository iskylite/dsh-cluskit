import {afterEach,expect,it} from 'vitest'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const script=resolve('scripts/release-desktop.mjs')
const {parseReleaseArgs,dryRunPlan,releaseEnvironment}=await import(pathToFileURL(script).href)
const {desktopDmgName,desktopVersion,productVersion,productVersionKey}=await import(pathToFileURL(resolve('scripts/m12-desktop-version.mjs')).href)
const {resolveDesktopHome}=await import(pathToFileURL(resolve('scripts/m12-desktop-home.mjs')).href)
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
 expect(plan.version).toBe('0.0.3')
 expect(plan.upstreamSetup[3][1]).toEqual(['run','package:desktop:dir','mac-arm64','--unsigned'])
 expect(plan.copy[1][1]).toBe(c.upstreamBuilt)
 expect(plan.package[1]).toHaveLength(5)
 expect(plan.package[1][3]).toBe('/tmp/dsh-desktop-<temp>/package-out')
 expect(plan.artifacts).toEqual([
  '/tmp/never-created/DeepSeek-OPS-HARNESS-0.0.3-arm64-adhoc.dmg',
  '/tmp/never-created/DeepSeek-OPS-HARNESS-0.0.3-arm64-adhoc.dmg.sha256',
 ])
 expect(plan.receipt).toBeUndefined()
 expect(plan.acceptanceLog).toBeUndefined()
 expect(plan.install[1]).toEqual(['install','--prod','--frozen-lockfile','--offline'])
 expect(plan.check[1]).toEqual(['/repo/scripts/m12-desktop-check.mjs','<new DMG>','--expected-seal=<payloadSha256>'])
 expect(plan.installRequested).toBe(false)
 expect(plan.quit).toBeUndefined()
})

it('uses the repack App as the fifth packaging argument and gates installed quit on explicit request',()=>{
 const repack='/past release/DeepSeek OPS-HARNESS.app',installedApp='/home/Applications/DeepSeek OPS-HARNESS.app'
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

it('CLI validates an output symlink and the physically locked upstream, and leaves the dry-run tree untouched',()=>{
 const scratch=fixture(),output=join(scratch,'new-output'),cache=join(scratch,'new-cache'),alias=join(scratch,'locked-alias')
 const run=(...args:string[])=>spawnSync(process.execPath,[script,'--dry-run',...args],{encoding:'utf8',timeout:25_000})
 if(process.platform!=='darwin'){
  const result=run('--output',output)
  expect(result.status).toBe(1);expect(result.stderr).toMatch(/macOS arm64 or x64/u)
  return
 }
 const welcome=resolve('third_party','deepseek-harness')
 symlinkSync(welcome,alias,'dir')
 const denied=run('--output',output,'--upstream-built',alias)
 expect(denied.status).toBe(1)
 expect(denied.stderr).toMatch(/overlaps a protected checkout/u)
 const taken=join(scratch,'dangling')
 symlinkSync(join(scratch,'no-target'),taken)
 const refused=run('--output',taken,'--upstream-cache',cache)
 expect(refused.status).toBe(1)
 expect(refused.stderr).toMatch(/Refusing to overwrite existing path/u)
 const dry=run('--output',output,'--upstream-cache',cache)
 expect(dry.status).toBe(0)
 expect(JSON.parse(dry.stdout)).toMatchObject({output,mode:'full',dryRun:true})
 expect(existsSync(output)).toBe(false)
 expect(existsSync(cache)).toBe(false)
 const inCheckout=resolve('scripts','never-created-release-directory')
 const deniedOutput=run('--output',inCheckout,'--upstream-cache',cache)
 expect(deniedOutput.status).toBe(1)
 expect(deniedOutput.stderr).toMatch(/overlaps a protected checkout/u)
 expect(existsSync(inCheckout)).toBe(false)
})


it('pins the eight first-party manifests, keeping the host dependency version independent',()=>{
 const packages=readdirSync(resolve('packages'),{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>resolve('packages',d.name,'package.json'))
 expect(packages).toHaveLength(7)
 for(const path of [resolve('package.json'),...packages]){
  const manifest=JSON.parse(readFileSync(path,'utf8'))
  expect(manifest.version).toBe('0.0.3')
  for(const [name,version] of Object.entries(manifest.dependencies??{})){
   if(name.startsWith('@cluskit/'))expect(version).toBe('workspace:*')
  }
 }
 expect(JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']).toBe('0.2.3-alpha.4')
})

it('preserves stable and numbered alpha release identities while giving Apple numeric bundle fields',()=>{
 expect(productVersionKey).toBe('CluskitReleaseVersion')
 expect(desktopVersion(productVersion)).toEqual({version:'0.0.3',shortVersion:'0.0.3',bundleVersion:'5'})
 expect(desktopDmgName(productVersion,'arm64')).toBe('DeepSeek-OPS-HARNESS-0.0.3-arm64-adhoc.dmg')
 expect(desktopDmgName(productVersion,'x64')).toBe('DeepSeek-OPS-HARNESS-0.0.3-x64-adhoc.dmg')
 expect(desktopVersion('0.0.0-alpha01')).toEqual({version:'0.0.0-alpha01',shortVersion:'0.0.0',bundleVersion:'1'})
 expect(desktopVersion('0.0.0-alpha02')).toEqual({version:'0.0.0-alpha02',shortVersion:'0.0.0',bundleVersion:'2'})
 expect(()=>desktopVersion('0.0.4')).toThrow(/positive desktop build number/u)
 expect(()=>desktopVersion('0.0.0-alpha00')).toThrow()
 expect(()=>desktopVersion('00.0.1')).toThrow()
 expect(()=>desktopVersion('0.2.3-alpha.4')).toThrow()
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
