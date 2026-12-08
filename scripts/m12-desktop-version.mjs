/** Map the product's exact release ID to Apple's separate numeric version fields. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const productVersion = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version
export const productVersionKey = 'CluskitReleaseVersion'

export function desktopVersion(version) {
  const match = typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha(\d+)$/u.exec(version)
  const iteration = match && Number(match[4])
  if (!match || !Number.isSafeInteger(iteration) || iteration < 1) throw new Error('Expected a positive numbered product alpha: '+version)
  return {version,shortVersion:match.slice(1,4).join('.'),bundleVersion:String(iteration)}
}

export function desktopDmgName(version,arch) {
  return `DeepSeek-OPS-HARNESS-${desktopVersion(version).version}-${arch}-adhoc.dmg`
}

export function verifyDesktopBundleVersion(app,version) {
  const expected = desktopVersion(version)
  const keys = {[productVersionKey]:expected.version,CFBundleShortVersionString:expected.shortVersion,CFBundleVersion:expected.bundleVersion}
  for (const [key,value] of Object.entries(keys)) {
    const actual = execFileSync('/usr/libexec/PlistBuddy',['-c','Print :'+key,join(app,'Contents','Info.plist')],{encoding:'utf8'}).trim()
    if (actual !== value) throw new Error(`${key} mismatch: expected ${value}, got ${actual}`)
  }
  return expected
}
