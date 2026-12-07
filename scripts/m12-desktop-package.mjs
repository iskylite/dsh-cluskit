/** Package the immutable, locally built alpha.4 shell and the sealed Cluskit payload. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, createReadStream, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const desktopHostPin = 'da0d9842537f4ce472691d53ad9467eaa5a0b0a8'
const toolFolder = dirname(fileURLToPath(import.meta.url))
const verifyRevision = source => execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim()

function assertSameTree(before, after, { omit = [], links = false } = {}) {
  const left=readdirSync(before,{withFileTypes:true}).filter(row=>!omit.includes(row.name))
  const right=readdirSync(after,{withFileTypes:true}).filter(row=>!omit.includes(row.name))
  if (left.length!==right.length) throw new Error('Runtime tree changed; rebuild the Desktop bundle.')
  for(const entry of left){
    const peer=right.find(row=>row.name===entry.name)
    const a=join(before,entry.name), b=join(after,entry.name)
    if(entry.isDirectory() && peer?.isDirectory())assertSameTree(a,b,{links})
    else if (links && entry.isSymbolicLink() && peer?.isSymbolicLink() && readlinkSync(a)===readlinkSync(b)) continue
    else if(!entry.isFile()||!peer?.isFile()||!readFileSync(a).equals(readFileSync(b)))
      throw new Error('Runtime tree changed; rebuild the Desktop bundle.')
  }
}
function validatePurePackageTree(directory){
  for(const entry of readdirSync(directory,{withFileTypes:true})){
    if(entry.isDirectory())validatePurePackageTree(join(directory,entry.name))
    else if(!entry.isFile() || /\.(?:node|dylib|so|dll|exe)$/iu.test(entry.name))
      throw new Error('First-party packages must be pure files; rebuild the Desktop bundle.')
  }
}
function replaceFirstPartyPayload(source,staged,output,sourceRoot,release){
  const app=realpathSync(source)
  if(basename(app)!=='DeepSeek OpeHarness.app')throw new Error('Expected the signed OpeHarness package.')
  const verify=path=>execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',path],{stdio:'inherit'})
  verify(app)
  const resources=join(app,'Contents','Resources','clusclaw')
  const old=JSON.parse(readFileSync(join(resources,'release.json'),'utf8'))
  for(const field of ['product','host','platform','arch','node','lockSha256']){
    if(old[field]!==release[field])throw new Error('Desktop runtime closure changed; rebuild the Desktop bundle.')
  }
  if(!readFileSync(join(resources,'scripts/bootstrap-profile.mjs')).equals(readFileSync(join(staged,'scripts/bootstrap-profile.mjs'))))
    throw new Error('Profile bootstrap changed; rebuild the Desktop bundle.')
  assertSameTree(join(resources,'profiles'),join(staged,'profiles'))
  const scopeNames=base=>readdirSync(base).sort()
  const fromPackages=join(resources,'packages'),toPackages=join(staged,'packages')
  if(JSON.stringify(scopeNames(fromPackages))!==JSON.stringify(scopeNames(toPackages)))
    throw new Error('Product package membership changed; rebuild the Desktop bundle.')
  for (const folder of scopeNames(fromPackages)) {
    assertSameTree(join(fromPackages,folder),join(toPackages,folder),{omit:['dist'],links:true})
    validatePurePackageTree(join(toPackages,folder,'dist'))
  }
  const target=join(output,'DeepSeek OpeHarness.app')
  execFileSync('/usr/bin/ditto',[app,target])
  const targetResources=join(target,'Contents','Resources','clusclaw')
  // Only the brand-new copy is changed. Keep the stock runtime and its code signatures
  // byte-identical, replace the first-party data resources, then seal the outer bundle.
  for (const folder of scopeNames(toPackages)) {
    const targetDist=join(targetResources,'packages',folder,'dist')
    rmSync(targetDist,{recursive:true})
    const selected=join(toPackages,folder,'dist')
    execFileSync('/usr/bin/ditto',[selected,targetDist])
    assertSameTree(selected,targetDist)
  }
  execFileSync('/usr/bin/ditto',[join(staged,'release.json'),join(targetResources,'release.json')])
  if(!readFileSync(join(targetResources,'release.json')).equals(readFileSync(join(staged,'release.json'))))
    throw new Error('Fresh release seal missing after reassembly.')
  execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none','--options','runtime','--entitlements',
    join(sourceRoot,'apps','desktop','scripts','macos-entitlements.plist'),target],{stdio:'inherit'})
  verify(target)
  return target
}
export async function packageDesktop(upstream, stage, destination, target = 'dmg', reusableApp) {
  if (process.platform !== 'darwin' || !['x64','arm64'].includes(process.arch) || !['dmg','directory'].includes(target))
    throw new Error('This builder requires a matching macOS build host and a dmg or directory target.')
  if (process.versions.node !== '24.22.3') throw new Error('Build with Node 24.22.3.')
  if (![upstream, stage, destination].every(isAbsolute)) throw new Error('Use absolute input and output paths.')
  const source = realpathSync(upstream), staged = realpathSync(stage), output = resolve(destination)
  const locked = realpathSync(join(toolFolder, '../third_party/deepseek-harness'))
  if (source === locked || source.startsWith(locked + '/')) throw new Error('Prepare the exact upstream source in a separate disposable build directory.')
  if (verifyRevision(source) !== desktopHostPin) throw new Error('Unexpected DeepSeek Harness source commit.')
  const app = join(source, 'apps', 'desktop')
  const built = join(app, '.desktop-build', 'targets', 'mac-'+process.arch)
  if (!['dsh/node_modules/@deepseek-ai/dsh/package.json', 'runtime/versions.json', 'electron'].every(f=>existsSync(join(built,f)))) {
    throw new Error('Complete the pinned upstream package:desktop:dir mac-'+process.arch+' --unsigned first.')
  }
  const release = JSON.parse(readFileSync(join(staged,'release.json'),'utf8'))
  if (release.host !== desktopHostPin || release.node !== '24.22.3' || release.platform !== 'darwin' || release.arch !== process.arch ||
      !/^[0-9a-f]{64}$/u.test(release.payloadSha256))
    throw new Error('Desktop requires a seal from the same pinned Mac platform and architecture.')
  if (existsSync(output)) throw new Error('Use a new output directory; no installed app is ever overwritten.')
  mkdirSync(output, { recursive:true })
  // The pinned config supplies native archive filters, extra resources and local signing. Never
  // forward publish/signing inputs when preparing an ad-hoc build.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CSC_|WIN_CSC_|APPLE_|DOWNLOAD_|DSH_DESKTOP_)/iu.test(k)))
  Object.assign(env, {
    CI:'true', CSC_IDENTITY_AUTO_DISCOVERY:'false',
    DSH_DESKTOP_APP_ID:'com.iskylite.dshcluskit', DSH_DESKTOP_UNSIGNED:'1',
    DSH_DESKTOP_TARGET_PLATFORM:'darwin', DSH_DESKTOP_TARGET_ARCH:process.arch,
    DSH_DESKTOP_BUILD_COMMIT:desktopHostPin,
    CLUSCLAW_DESKTOP_SOURCE:source, CLUSCLAW_DESKTOP_STAGED:staged, CLUSCLAW_DESKTOP_OUTPUT:output,
    CLUSCLAW_DESKTOP_TARGET:target,
  })
  const buildArgs = ['exec','electron-builder','--config',join(toolFolder,'m12-desktop-builder.mjs'),'--mac','--'+process.arch,'--publish','never']
  if (target==='directory') buildArgs.push('--dir')
  if(reusableApp){
    if(target!=='dmg'||!isAbsolute(reusableApp))throw new Error('Repack requires a signed absolute App path and dmg target.')
    buildArgs.push('--prepackaged',replaceFirstPartyPayload(reusableApp,staged,output,source,release))
  }
  execFileSync('pnpm', buildArgs, {cwd:app,env,stdio:'inherit'})
  if (target==='directory') return {directory:output}
  const dmg = join(output,`DeepSeek-OpeHarness-0.2.3-alpha.4-${process.arch}-adhoc.dmg`)
  execFileSync('/usr/bin/hdiutil', ['verify',dmg], {stdio:'inherit'})
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(dmg)) hash.update(chunk)
  const sha256 = hash.digest('hex')
  writeFileSync(dmg+'.sha256',sha256+'  '+basename(dmg)+'\n', {flag:'wx'})
  return {dmg,sha256,host:desktopHostPin,productSource:release.sourceBase,firstPartySha256:release.payloadSha256,signed:'adhoc',notarized:false}
}
if (import.meta.main) {
  const [source,stage,dest,target,reusableApp] = process.argv.slice(2)
  if (!source || !stage || !dest) throw new Error('Usage: node scripts/m12-desktop-package.mjs <built-pinned-upstream> <sealed-mac-kit> <new-output> [directory|dmg] [reusable-signed-app]')
  console.log(JSON.stringify(await packageDesktop(source,stage,dest,target,reusableApp),null,2))
}
