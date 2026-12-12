/* Build an independently packaged product using the pinned stock Electron shell. */
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { desktopId as appId, desktopName, comparisonVolume, comparisonDmgName, packageVersion, desktopVersion, productVersion, productVersionKey } from './m12-desktop-version.mjs'
import { stageDesktopClosure } from './m12-desktop-closure.mjs'

const absolute = name => {
  const input = process.env[name]
  if (!input || !isAbsolute(input)) throw new Error(name + ' must be an absolute directory')
  return realpathSync(input)
}
const source = absolute('CLUSKIT_DESKTOP_SOURCE')
const staged = absolute('CLUSKIT_DESKTOP_STAGED')
const output = absolute('CLUSKIT_DESKTOP_OUTPUT')
const release = desktopVersion(JSON.parse(readFileSync(join(staged,'release.json'),'utf8')).version)
if (release.version !== productVersion) throw new Error('Desktop seal does not match the product version.')
const app = join(source, 'apps', 'desktop')
const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
if (pkg.version !== '0.2.3-alpha.4' || pkg.main !== 'lib/main.js')
  throw new Error('Unexpected upstream Desktop version/entry.')
const { createElectronBuilderConfig } = await import(pathToFileURL(join(app, 'electron-builder.config.mjs')).href)
const upstream = createElectronBuilderConfig(process.env)
if (upstream.productName !== 'DeepSeek Harness' || upstream.mac.icon !== join(app,'resources','icon-macos.png'))
  throw new Error('Unexpected pinned Desktop name or icon.')
if (upstream.appId!==appId || upstream.extraMetadata?.dshDesktopAppId!==appId) throw Error('Unexpected desktop application ID')
const builds = { directory: ['dir'], dmg: ['dmg'] }
const targets = builds[process.env.CLUSKIT_DESKTOP_TARGET ?? 'dmg']
if (process.env.CLUSKIT_DESKTOP_COMPARISON !== '1' || !targets || process.env.DSH_DESKTOP_UNSIGNED !== '1' || process.env.DSH_DESKTOP_APP_ID !== appId)
  throw new Error('Cluskit Desktop requires an explicit local ad-hoc build with its own bundle ID.')
const local = createRequire(join(app, 'package.json'))
const runtimeVersion = local('electron/package.json').version
if (runtimeVersion !== '44.11.5') throw new Error('Unexpected Electron runtime version.')
export default {
  ...upstream,
  appId, productName:desktopName, executableName:desktopName,
  extraMetadata:{...upstream.extraMetadata,productName:desktopName},
  artifactName: comparisonDmgName(release.version,'${arch}').replace(/\.dmg$/u,'.${ext}'),
  directories: { ...upstream.directories, output },
  // The derivative package must not advertise the same custom URL handler as the stock installed App.
  protocols: [],
  // The upstream archive, manifest, launcher and metadata belong to the host.
  // Only stage our own sidecar. No ASAR entry injection or protocol monkey patch.
  async afterPack(context) {
    await upstream.afterPack(context)
    const destination = join(context.packager.getResourcesDir(context.appOutDir), 'cluskit')
    console.error('Desktop runtime packages:',stageDesktopClosure(staged,destination))
  },
  mac: { ...upstream.mac, target: targets, helperBundleId:appId+'.helper',
    bundleShortVersion: release.shortVersion, bundleVersion: release.bundleVersion,
    extendInfo: { ...upstream.mac.extendInfo, [productVersionKey]:release.version, CluskitPackageVersion:packageVersion, CluskitQualification:'comparison-only' },
    notarize: false, identity: '-' },
  // Do not use dmg-builder's default drag-to-Applications layout for a
  // comparison image. This is a warning, not an OS-level installation lock.
  dmg: { ...upstream.dmg, format: 'UDZO', sign: false, writeUpdateInfo: false,
    title: comparisonVolume, backgroundColor: '#FFF7E3',
    window: { width: 520, height: 280 }, contents: [{type:'file',x:260,y:120}],
  },
  publish: null,
}
