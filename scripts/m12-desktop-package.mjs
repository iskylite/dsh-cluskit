/** Package the immutable, locally built alpha.4 shell and the sealed Cluskit payload. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, createReadStream, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopId, comparisonDmgName, localDmgName, productVersion, packageVersion, upstreamRelease } from './m12-desktop-version.mjs'

import { preflightDesktop } from './m12-desktop-stage.mjs'
import { verifyDesktopSource } from './m12-desktop-closure.mjs'

export const desktopHostPin = 'da0d9842537f4ce472691d53ad9467eaa5a0b0a8'
// This pin lacks all three public contracts. A successful comparison build
// or an envelope check in llm-pi-ai/request-headers qualifies none of them.
export const desktopBlockers = Object.freeze([
  'native_submission_adapter_unavailable',
  'serialized_attempt_veto_unavailable',
  'isolated_profile_handoff_unavailable',
])
const toolFolder = dirname(fileURLToPath(import.meta.url))
const verifyRevision = source => execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim()

export function verifyNativeDesktopBrand(source) {
  const app = join(source,'apps','desktop')
  for (const [name,expected] of [
    ['resources/icon-macos.png','28a14336e024c1bb4e94d6e74fd23810dac2b737dfd1b8da6b24482e0191abec'],
    ['renderer/assets/welcome-brand.svg','182f040f9d3eccf25b20f5bbfc9d50a21296a88978b91b4dec7e64cbd16b4039'],
  ]) {
    const file=join(app,name)
    if (realpathSync(file)!==file || createHash('sha256').update(readFileSync(file)).digest('hex')!==expected)
      throw new Error('Pinned Desktop artwork changed: '+name)
  }
  // Confirm both inputs match the pinned Git blobs, not merely a claimed checkout HEAD.
  for (const [name,expected] of [
    ['src/main.ts','8453e33dfd4643e63c9ceb33d59de27d0d641317'],
    ['src/locale.ts','ea261784b1cb11fb0ba97bacf20273b73a88e7ce'],
  ]) {
    const file=join(app,name),bytes=readFileSync(file)
    const gitBlob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
    if (gitBlob!==expected) throw new Error('Pinned Desktop About source changed: '+name)
  }
}

export async function packageDesktop(upstream, stage, destination, target = 'dmg', comparison) {
  const integrated = comparison==='--local-check'
  if ((!integrated && comparison!=='--comparison-only') || process.env.CLUSKIT_DESKTOP_CHECK_BEFORE_DMG==='1')
    throw Error('Unqualified isolation build only. No launch, installation or repack. '+desktopBlockers.join(', '))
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
  if (release.product !== 'dsh-cluskit' || release.version !== productVersion || release.host !== desktopHostPin || release.node !== '24.22.3' || release.platform !== 'darwin' || release.arch !== process.arch ||
      !/^[0-9a-f]{64}$/u.test(release.payloadSha256))
    throw new Error('Desktop requires a seal from the same pinned Mac platform and architecture.')
  if (integrated) {
    const { verifyProductFiles, payloadDigest } = await import('./stage-release.mjs')
    verifyProductFiles(staged)
    if (payloadDigest(staged) !== release.payloadSha256) throw Error('Changed sealed payload')
  } else preflightDesktop(staged)
  // mkdir the leaf exclusively, even if a concurrent process creates it after validation.
  mkdirSync(dirname(output), { recursive:true })
  mkdirSync(output)
  // The pinned config supplies native archive filters, extra resources and local signing. Never
  // forward publish/signing inputs when preparing an ad-hoc build.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CSC_|WIN_CSC_|APPLE_|DOWNLOAD_|DSH_DESKTOP_)/iu.test(k)))
  Object.assign(env, {
    CI:'true', CSC_IDENTITY_AUTO_DISCOVERY:'false',
    DSH_DESKTOP_APP_ID:desktopId, DSH_DESKTOP_UNSIGNED:'1',
    DSH_DESKTOP_TARGET_PLATFORM:'darwin', DSH_DESKTOP_TARGET_ARCH:process.arch,
    DSH_DESKTOP_BUILD_COMMIT:desktopHostPin,
    CLUSKIT_DESKTOP_SOURCE:source, CLUSKIT_DESKTOP_STAGED:staged, CLUSKIT_DESKTOP_OUTPUT:output,
    CLUSKIT_DESKTOP_TARGET:target, CLUSKIT_DESKTOP_COMPARISON:integrated?'0':'1',
  })
  verifyNativeDesktopBrand(source)
  let runtimeManifest = await verifyDesktopSource(app)
  let verifyRuntime = verifyDesktopSource
  if (integrated) {
    const { stageNextInput, verifyNextInput } = await import('./next-input-adapter.mjs')
    runtimeManifest = await stageNextInput(app, staged)
    verifyRuntime = verifyNextInput
  }
  console.error('Pinned upstream runtime SHA256:',runtimeManifest)
  const main=join(app,'lib','main.js')
  if (realpathSync(main)!==main) throw new Error('Packaged Desktop entry escaped scratch tree.')
  const compiled=readFileSync(main,'utf8')
  for (const [field,count] of Object.entries({aboutMenu:8,aboutProduct:8,applicationName:1})) {
    const native=new RegExp('^\\s*'+field+': "[^"\\r\\n]*DeepSeek Harness[^"\\r\\n]*",$','gmu')
    if ((compiled.match(native)??[]).length!==count) throw new Error('Pinned Desktop About marker changed: '+field)
  }
  const cliLabels = compiled.match(/^\s*cliCommandMenu: "[^"\r\n]*",$/gmu) ?? []
  if (cliLabels.length !== 8 || cliLabels.some(label => !/\bdsh\b/iu.test(label)) ||
      compiled.split('commandManager.show()').length !== 2)
    throw new Error('Review Next CLI menu isolation for this Desktop version.')
  const buildArgs = ['exec','electron-builder','--config',join(toolFolder,'m12-desktop-builder.mjs'),'--mac','--'+process.arch,'--publish','never']
  if (target==='directory') buildArgs.push('--dir')
  execFileSync('pnpm', buildArgs, {cwd:app,env,stdio:'inherit'})
  if (runtimeManifest !== await verifyRuntime(app)) throw Error('Host changed during desktop packaging')
  const qualification = {qualified:false,blockedBy:desktopBlockers,packageVersion,upstreamRelease,runtimeManifest}
  if (target==='directory') return {directory:output,version:release.version,...qualification}
  const dmg = join(output,(integrated ? localDmgName : comparisonDmgName)(release.version,process.arch))
  execFileSync('/usr/bin/hdiutil', ['verify',dmg], {stdio:'inherit'})
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(dmg)) hash.update(chunk)
  const sha256 = hash.digest('hex')
  writeFileSync(dmg+'.sha256',sha256+'  '+basename(dmg)+'\n', {flag:'wx'})
  return {dmg,sha256,version:release.version,host:desktopHostPin,...qualification,productSource:release.sourceBase,firstPartySha256:release.payloadSha256,signed:'adhoc',notarized:false}
}
if (import.meta.main) {
  const [source,stage,dest,target,comparison,...rest] = process.argv.slice(2)
  if (!source || !stage || !dest || rest.length) throw new Error('Usage: node scripts/m12-desktop-package.mjs <built-pinned-upstream> <sealed-mac-kit> <new-output> <directory|dmg> <--comparison-only|--local-check>')
  console.log(JSON.stringify(await packageDesktop(source,stage,dest,target,comparison),null,2))
}
