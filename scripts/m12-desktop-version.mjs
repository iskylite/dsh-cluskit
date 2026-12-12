/** Keep the upstream short version, private release and independent Apple build separate. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const manifest = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'))
export const productVersion = manifest.version
export const productVersionKey = 'CluskitReleaseVersion'

// Distribution identity only. Never feed the composed ID back into Electron,
// Apple's build number, the sealed product version, or the native UI.
export const upstreamRelease = manifest.dependencies['@deepseek-ai/dsh']
function exactRelease(value) {
  const match = typeof value === 'string' && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?$/u.exec(value)
  return !!match && !match[1]?.split('.').some(part => /^0\d+$/u.test(part))
}
export function packageVersionFor(upstream, product) {
  if (!exactRelease(upstream) || !exactRelease(product)) throw new Error('Expected exact upstream and private release versions')
  return upstream+'+cluskit.'+product
}
export const packageVersion = packageVersionFor(upstreamRelease, productVersion)

export function linuxRunName(upstream, product, arch) {
  if (!['x64','arm64'].includes(arch)) throw new Error('Unexpected Linux architecture')
  return 'DeepSeek-OPS-HARNESS-'+packageVersionFor(upstream,product)+'-linux-'+(arch==='x64'?'amd64':arch)+'.run'
}

export function desktopVersion(version) {
  const match = typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-alpha(\d+))?$/u.exec(version)
  if (!match) throw new Error('Expected an exact product release or numbered alpha: '+version)
  // A stable release has no alpha counter. Set its independent Apple build
  // number explicitly so promoting an alpha never resets the build sequence.
  const iteration = match[4] === undefined ? (version === productVersion ? manifest.desktopBuildNumber : undefined) : Number(match[4])
  if (!Number.isSafeInteger(iteration) || iteration < 1) throw new Error('Expected a positive desktop build number: '+version)
  return {version,shortVersion:upstreamRelease,bundleVersion:String(iteration)}
}

export function desktopDmgName(version,arch) {
  return `DeepSeek-Harness-${packageVersionFor(upstreamRelease,desktopVersion(version).version)}-${arch}-adhoc.dmg`
}

export function comparisonDmgName(version,arch) {
  return desktopDmgName(version,arch).replace(/\.dmg$/u,'-comparison-only.dmg')
}

export function verifyDesktopBundleVersion(app,version,{comparison=false}={}) {
  const expected = desktopVersion(version)
  // Comparison builds skip the launch check. Validate the private identifier
  // and unmodified upstream name here, before releasing even a comparison receipt.
  const info = JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',join(app,'Contents','Info.plist')],{encoding:'utf8'}))
  const keys = {
    CFBundleIdentifier:'com.iskylite.dshcluskit',CFBundleName:'DeepSeek Harness',
    ...(Object.hasOwn(info,'CFBundleDisplayName')?{CFBundleDisplayName:'DeepSeek Harness'}:{}),
    CluskitQualification:comparison?'comparison-only':'qualified',CluskitPackageVersion:packageVersionFor(upstreamRelease,version),
    [productVersionKey]:expected.version,CFBundleShortVersionString:expected.shortVersion,CFBundleVersion:expected.bundleVersion,
  }
  for (const [key,value] of Object.entries(keys)) {
    const actual = info[key]
    if (actual !== value) throw new Error(`${key} mismatch: expected ${value}, got ${actual}`)
  }
  return expected
}
