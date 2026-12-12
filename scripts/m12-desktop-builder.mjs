/* Build an independently packaged product using the pinned stock Electron shell. */
import { execFileSync } from 'node:child_process'
import { verifyProductFiles } from './stage-release.mjs'
import { mkdirSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { desktopId as appId, desktopName, comparisonVolume, comparisonDmgName, localDmgName, packageVersion, desktopVersion, productVersion, productVersionKey } from './m12-desktop-version.mjs'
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
const integrated = process.env.CLUSKIT_DESKTOP_COMPARISON === '0'
if ((!integrated && process.env.CLUSKIT_DESKTOP_COMPARISON !== '1') || !targets || process.env.DSH_DESKTOP_UNSIGNED !== '1' || process.env.DSH_DESKTOP_APP_ID !== appId)
  throw new Error('Cluskit Desktop requires an explicit local ad-hoc build with its own bundle ID.')
const nextIcon = join(import.meta.dirname,'../packages/bundle-cluskit/assets/next-icon-macos.png')
const local = createRequire(join(app, 'package.json'))
const runtimeVersion = local('electron/package.json').version
if (runtimeVersion !== '44.11.5') throw new Error('Unexpected Electron runtime version.')
const { extractFile } = createRequire(local.resolve('app-builder-lib'))('@electron/asar')
const launcher = ['m12-desktop-entry.mjs', 'next-desktop-isolation.mjs', 'm12-desktop-home.mjs']
const main = 'lib/' + launcher[0]
if (upstream.publish || upstream.extraMetadata.dshMandatoryUpdatePolicy)
  throw new Error('Next cannot use the official update service.')
export default {
  ...upstream,
  appId, productName:desktopName, executableName:desktopName,
  extraResources: upstream.extraResources.map(resource =>
    integrated && resource.to === 'icon.png' ? { ...resource, from:nextIcon } : resource),
  extraMetadata:{...upstream.extraMetadata,productName:desktopName,main},
  files: [...upstream.files, { from: import.meta.dirname, to: 'lib', filter: launcher }],
  artifactName: (integrated ? localDmgName : comparisonDmgName)(release.version,'${arch}').replace(/\.dmg$/u,'.${ext}'),
  directories: { ...upstream.directories, output },
  // The derivative package must not advertise the same custom URL handler as the stock installed App.
  protocols: [],
  // Verify the actual archive, including the unchanged upstream entry, before signing.
  async afterPack(context) {
    await upstream.afterPack(context)
    const resources = context.packager.getResourcesDir(context.appOutDir)
    const archive = join(resources, 'app.asar')
    const manifest = JSON.parse(extractFile(archive, 'package.json').toString())
    if (manifest.main !== main || manifest.productName !== desktopName || manifest.dshDesktopAppId !== appId ||
        manifest.dshMandatoryUpdatePolicy || existsSync(join(resources, 'app-update.yml')))
      throw new Error('Unexpected Next entry, identity or updater')
    for (const name of [...launcher, 'main.js']) {
      const original = name === 'main.js' ? join(app, 'lib', name) : join(import.meta.dirname, name)
      if (!extractFile(archive, 'lib/' + name).equals(readFileSync(original)))
        throw new Error('Unexpected Next archive content: ' + name)
    }
    const destination = join(resources, 'cluskit')
    if (integrated) {
      const { nextClientPaths } = await import('./next-input-adapter.mjs')
      const runtime = join(app,'.desktop-build','targets','mac-'+process.arch)
      for (const path of nextClientPaths) {
        const client = 'dsh/' + path
        if (!extractFile(archive,client).equals(readFileSync(join(runtime,client))))
          throw Error('Packaged Desktop client mismatch: ' + path)
      }
      mkdirSync(join(destination,'scripts'),{recursive:true})
      for (const path of ['release.json','profiles','packages','node_modules','scripts/bootstrap-profile.mjs'])
        execFileSync('/usr/bin/ditto',[join(staged,path),join(destination,path)])
      verifyProductFiles(destination)
    } else console.error('Desktop runtime packages:',stageDesktopClosure(staged,destination))
  },
  mac: { ...upstream.mac, icon:integrated ? nextIcon : upstream.mac.icon, target: targets, helperBundleId:appId+'.helper',
    bundleShortVersion: release.shortVersion, bundleVersion: release.bundleVersion,
    extendInfo: { ...upstream.mac.extendInfo, [productVersionKey]:release.version, CluskitPackageVersion:packageVersion, CluskitQualification:integrated?'local-check':'comparison-only' },
    notarize: false, identity: '-' },
  // Do not use dmg-builder's default drag-to-Applications layout for a
  // comparison image. This is a warning, not an OS-level installation lock.
  dmg: integrated ? { ...upstream.dmg, title: desktopName+' Local', format:'UDZO', sign:false, writeUpdateInfo:false } : { ...upstream.dmg, format: 'UDZO', sign: false, writeUpdateInfo: false,
    title: comparisonVolume, backgroundColor: '#FFF7E3',
    window: { width: 520, height: 280 }, contents: [{type:'file',x:260,y:120}],
  },
  publish: null,
}
