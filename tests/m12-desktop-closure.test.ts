import {expect,it,afterEach} from 'vitest'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync,realpathSync,readFileSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
const script=(name:string)=>import(pathToFileURL(resolve('scripts',name+'.mjs')).href)
const {desktopClosure,verifyDesktopSource}=await script('m12-desktop-closure')
const {parseReleaseArgs,requireComparison,dryRunPlan}=await script('release-desktop')
const {packageDesktop}=await script('m12-desktop-package')
const {comparisonDmgName,desktopVersion,upstreamRelease,packageVersion,productVersion}=await script('m12-desktop-version')
const dirs:string[]=[]
function fixture(){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'dsh-closure-')))
 dirs.push(dir)
 return dir
}
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{force:true,recursive:true})})
const out=['--output','/tmp/new-not-created']
const blockers=['native_submission_adapter_unavailable','serialized_attempt_veto_unavailable','isolated_profile_handoff_unavailable']
it('reports all independent qualification gaps even when the comparison build itself is allowed',async()=>{
 for(const flags of [[],['--comparison-only']]){
   const args=parseReleaseArgs([...out,...flags,'--dry-run'])
   const plan=dryRunPlan({args,checkout:'/repo',arch:'arm64',tempParent:'/tmp',output:out[1],upstreamBuilt:'/stock',needsUpstream:false})
   expect(plan.blocked).toBe(flags.length===0)
   expect(plan.qualified).toBe(false)
   expect(plan.blockedBy).toEqual(blockers)
 }
 expect(()=>requireComparison(parseReleaseArgs(out))).toThrow(blockers.join(', '))
 await expect(packageDesktop('/stock','/stage','/out')).rejects.toThrow(blockers.join(', '))
})
it('rejects direct desktop acceptance before resolving or mounting input or staging a user installation',()=>{
 const home=fixture()
 const probe=spawnSync(process.execPath,[resolve('scripts/m12-desktop-check.mjs'),join(home,'missing.dmg'),'--install','--expected-seal='+'0'.repeat(64)],
   {cwd:home,encoding:'utf8',env:{HOME:home,TMPDIR:home,PATH:process.env.PATH}})
 expect(probe.status).toBe(1)
 expect(probe.stderr).toContain('Not qualified: '+blockers.join(', '))
 expect(probe.stderr).not.toContain('ENOENT')
 expect(readdirSync(home)).toEqual([])
})
it('requires comparison mode explicitly; --no-check does not opt in',async()=>{
 for (const opts of [[],['--no-check'],['--target','directory'],['--install'],['--repack','/tmp/Old.app']]) {
   expect(()=>requireComparison(parseReleaseArgs([...out,...opts]))).toThrow(/Not qualified/)
 }
 for(const forbidden of [['--check'],['--install'],['--repack','/tmp/App.app']])
   expect(()=>parseReleaseArgs([...out,'--comparison-only',...forbidden])).toThrow(/Comparison images/)
 await expect(packageDesktop('/stock','/stage','/out','dmg','/old.app')).rejects.toThrow(/Unqualified/)
})
it('separates candidate and distribution names and preserves the original short version',()=>{
 const args=parseReleaseArgs([...out,'--comparison-only','--offline'])
 expect(()=>requireComparison(args)).not.toThrow()
 const plan=dryRunPlan({args,checkout:'/repo',arch:'arm64',tempParent:'/tmp',output:out[1],upstreamBuilt:'/stock',needsUpstream:false})
 expect(plan).toMatchObject({qualified:false,blocked:false,installRequested:false,checkRequested:false})
 expect(plan.package[1].at(-1)).toBe('--comparison-only')
 expect(plan.check).toBeUndefined()
 const expectedBundleVersion=String(JSON.parse(readFileSync(resolve('package.json'),'utf8')).desktopBuildNumber)
 expect(desktopVersion(productVersion)).toEqual({shortVersion:upstreamRelease,version:productVersion,bundleVersion:expectedBundleVersion})
 expect(comparisonDmgName(productVersion,'arm64')).toBe('DeepSeek-Harness-Next-'+packageVersion+'-arm64-adhoc-comparison-only.dmg')
})
it('refuses any change to the pinned host client even before reading the upstream verifier',async()=>{
 const d=fixture(),file=join(d,'.desktop-build/targets/mac-'+process.arch+'/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib')
 mkdirSync(file,{recursive:true})
 writeFileSync(join(file,'client.js'),'changed')
 await expect(verifyDesktopSource(d)).rejects.toThrow(/Unmodified pinned/)
 expect(readFileSync(join(file,'client.js'),'utf8')).toBe('changed')
})
function graph(){
 const dir=fixture()
 const pkg=(name:string,extra:object={})=>{
   const p=join(dir,'node_modules',name)
   mkdirSync(p,{recursive:true})
   writeFileSync(join(p,'package.json'),JSON.stringify({name,version:upstreamRelease,...extra}))
 }
 const scope='@deepseek-ai/dsh-'
 const cli=['app-boot','atomic-write','cmdline','home-paths','http-proxy','launch-environment','official-bundles','plugin-manager','base'].map(n=>scope+n).concat('commander')
 for(const name of cli)pkg(name)
 pkg('@deepseek-ai/cordis-plugin-loader')
 pkg('@deepseek-ai/dsh',{dependencies:{browser:'*'}})
 pkg(scope+'web-app',{dependencies:{browser:'*'}})
 pkg('browser')
 pkg('@cluskit/service',{dependencies:{[scope+'web-app']:'*'},peerDependencies:{[scope+'compaction-basic']:'*'},optionalDependencies:{'not-on-this-os':'*'}})
 mkdirSync(join(dir,'packages/service'),{recursive:true})
 return {dir,scope,pkg}
}
it('rejects a sidecar CLI with mismatched package identity or unpinned release',()=>{
 const {dir,scope,pkg}=graph()
 pkg(scope+'compaction-basic')
 const cli='@deepseek-ai/dsh'
 pkg(cli,{version:upstreamRelease+'-other'})
 expect(()=>desktopClosure(dir)).toThrow('Unexpected desktop sidecar CLI')
 pkg(cli,{name:'@deepseek-ai/another'})
 expect(()=>desktopClosure(dir)).toThrow('Unexpected desktop sidecar CLI')
})
it('retains required native compaction peers, not the web runtime or optional missing native packages',()=>{
 const {dir,scope,pkg}=graph()
 expect(()=>desktopClosure(dir)).toThrow(/compaction-basic/)
 pkg(scope+'compaction-basic')
 const names=desktopClosure(dir).packages.map((p:{name:string})=>p.name)
 expect(names).toContain(scope+'compaction-basic')
 expect(names).toContain(scope+'base')
 expect(names).toContain('@deepseek-ai/cordis-plugin-loader')
 expect(names).not.toContain('browser')
})
it('fails closed on leaked conversation dependencies and out-of-root dependencies',()=>{
 const {dir,scope,pkg}=graph()
 pkg(scope+'compaction-basic',{dependencies:{[scope+'client-ui-conversation']:'*'}})
 pkg(scope+'client-ui-conversation')
 expect(()=>desktopClosure(dir)).toThrow(/second conversation/)
 const other=fixture()
 writeFileSync(join(other,'package.json'),'{}')
 symlinkSync(other,join(dir,'node_modules/foreign'))
 pkg(scope+'compaction-basic',{dependencies:{foreign:'*'}})
 expect(()=>desktopClosure(dir)).toThrow(/External desktop dependency/)
})

it('does not mistake an idle daemon for the enabled cognition runtime',()=>{
 const {dir,scope,pkg}=graph()
 pkg(scope+'compaction-basic')
 rmSync(join(dir,'node_modules/@deepseek-ai/cordis-plugin-loader/package.json'))
 expect(()=>desktopClosure(dir)).toThrow(/cordis-plugin-loader/)
})

it('plans only desktop stage, production seal and isolated maintenance preflight',()=>{
 const args=parseReleaseArgs([...out,'--comparison-only','--offline'])
 const plan=dryRunPlan({args,checkout:'/repo',arch:'arm64',tempParent:'/tmp',output:out[1],upstreamBuilt:'/stock',needsUpstream:false})
 expect(plan.stage[1]).toEqual(['/repo/scripts/m12-desktop-stage.mjs','stage','/tmp/dsh-desktop-<temp>/sealed-kit','--offline'])
 expect(plan.seal[1][1]).toBe('seal')
 expect(plan.preflight[1].slice(0,2)).toEqual(['/repo/scripts/m12-desktop-stage.mjs','preflight'])
 expect(JSON.stringify(plan)).not.toMatch(/prepare-bundle|m12-release-preflight|stage-release|cluskit-web/)
 expect(plan.receipt).toBe('/tmp/new-not-created/comparison-only-receipt.json')
})
it('projects the known npm lock edge only, retaining all original package integrity checks',async()=>{
 const {desktopLock}=await script('m12-desktop-stage')
 const lock=readFileSync(resolve('pnpm-lock.yaml'),'utf8'),workspace=readFileSync(resolve('pnpm-workspace.yaml'),'utf8')
 if(upstreamRelease.startsWith('0.3.')){
  // Native 0.3.x has no patch edge: the legacy projector must reject it.
  expect(lock+workspace).not.toMatch(/patch_hash|patchedDependencies|patches\//)
  const escaped=upstreamRelease.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  expect(lock).toMatch(new RegExp(`  '@deepseek-ai/dsh-client-ui-conversation@${escaped}':\\n    resolution: \\{integrity: sha512-[A-Za-z0-9+/=]+\\}`))
  expect(()=>desktopLock(lock,workspace)).toThrow('Unrecognized desktop dependency pin')
 }else{
  expect(upstreamRelease).toBe('0.2.3-alpha.4')
  const plain=desktopLock(lock,workspace)
  expect(plain.lock+plain.workspace).not.toMatch(/patch_hash|patchedDependencies|patches\//)
  expect(plain.lock.match(/^.*integrity:.*$/gm)).toEqual(lock.match(/^.*integrity:.*$/gm))
 }
 expect(()=>desktopLock(lock+'(patch_hash=unknown)',workspace)).toThrow()
 expect(()=>desktopLock(lock.replace('patch_hash','unexpected_hash'),workspace)).toThrow()
})
it('refuses a mismatched tool digest and any request that is not only for comparison',async()=>{
 const {sourceRevision}=await script('release-desktop')
 const env={CLUSKIT_COMPARISON_TOOLS_SHA256:'not-a-digest'}
 expect(()=>sourceRevision({checkout:fixture(),args:parseReleaseArgs(out)},env)).toThrow(/Not qualified/)
 expect(()=>sourceRevision({checkout:fixture(),args:parseReleaseArgs([...out,'--comparison-only'])},env)).toThrow(/tool digest mismatch/)
})
it('keeps comparison references valid after build-dmg.sh moves the output directory',async()=>{
 const {comparisonPaths}=await script('release-desktop')
 const a=fixture(),b=fixture()
 const receipt=comparisonPaths(a,{dmg:join(a,'comparison-only.dmg'),dmgSha256File:join(a,'comparison-only.dmg.sha256')})
 expect(receipt.pathBase).toBe('receipt-directory')
 expect(resolve(b,receipt.dmg)).toBe(join(b,'comparison-only.dmg'))
 expect(resolve(b,receipt.dmgSha256File)).toBe(join(b,'comparison-only.dmg.sha256'))
 expect(()=>comparisonPaths(a,{dmg:join(b,'unknown.dmg')})).toThrow(/outside output/)
})

it('stages the complete desktop kit and requires isolated DMG acceptance for a local build',()=>{
 const args=parseReleaseArgs([...out,'--local-check','--offline'])
 const plan=dryRunPlan({args,checkout:'/repo',arch:'arm64',tempParent:'/tmp',output:out[1],upstreamBuilt:'/stock',needsUpstream:false})
 expect(plan.qualified).toBe(false)
 expect(plan.blocked).toBe(false)
 expect(plan.stage[1].slice(0,2)).toEqual(['/repo/scripts/stage-release.mjs','kit'])
 expect(plan.seal[1][1]).toBe('seal')
 expect(plan.preflight[1][0]).toBe('/repo/scripts/m12-release-preflight.mjs')
 expect(plan.package[1]).toContain('--local-check')
 expect(plan.check[1]).toContain('--local-check')
 expect(plan.artifacts[0]).toMatch(/-local\.dmg$/)
 for(const flags of [['--no-check'],['--comparison-only'],['--install'],['--repack','/tmp/a.app'],['--target','directory']])
   expect(()=>parseReleaseArgs([...out,'--local-check',...flags])).toThrow()
})
