/* Build an independently packaged product using the pinned stock Electron shell. */
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { desktopDmgName, desktopVersion, productVersion, productVersionKey } from './m12-desktop-version.mjs'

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
const repo = dirname(fileURLToPath(import.meta.url))
const orcaAppIcon = realpathSync(fileURLToPath(new URL('../packages/bundle-cluskit/assets/icon-macos.png', import.meta.url)))
const app = join(source, 'apps', 'desktop')
const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
if (pkg.version !== '0.2.3-alpha.4' || pkg.main !== 'lib/main.js')
  throw new Error('Unexpected upstream Desktop version/entry.')
const { createElectronBuilderConfig } = await import(pathToFileURL(join(app, 'electron-builder.config.mjs')).href)
const upstream = createElectronBuilderConfig(process.env)
const { dshMandatoryUpdatePolicy: _omittedPolicy, ...metadata } = upstream.extraMetadata
const appId = 'com.iskylite.dshcluskit'
const builds = { directory: ['dir'], dmg: ['dmg'] }
const targets = builds[process.env.CLUSKIT_DESKTOP_TARGET ?? 'dmg']
if (!targets || process.env.DSH_DESKTOP_UNSIGNED !== '1' || process.env.DSH_DESKTOP_APP_ID !== appId)
  throw new Error('Cluskit Desktop requires an explicit local ad-hoc build with its own bundle ID.')
const local = createRequire(join(app, 'package.json'))
const runtimeVersion = local('electron/package.json').version
if (runtimeVersion !== '44.11.5') throw new Error('Unexpected Electron runtime version.')
export default {
  ...upstream,
  appId,
  productName: 'DeepSeek OPS-HARNESS',
  artifactName: desktopDmgName(release.version,'${arch}').replace(/\.dmg$/u,'.${ext}'),
  directories: { ...upstream.directories, output },
  // The derivative package must not advertise the same custom URL handler as the stock installed App.
  protocols: [],
  extraMetadata: { ...metadata, version: release.version, name: '@cluskit/desktop', productName: 'DeepSeek OPS-HARNESS', main: 'lib/m12-desktop-entry.mjs' },
  files: [...upstream.files, { from: repo, to: 'lib', filter: ['m12-desktop-entry.mjs','m12-desktop-home.mjs'] }],
  // FileSet globs may omit PNPM's hidden virtual store. Copy the already sealed,
  // relocatable closure before signing, preserving its relative links and native modes.
  async afterPack(context) {
    await upstream.afterPack(context)
    const destination = join(context.packager.getResourcesDir(context.appOutDir), 'cluskit')
    mkdirSync(join(destination,'scripts'), {recursive:true})
    for (const path of ['release.json','profiles','packages','node_modules','scripts/bootstrap-profile.mjs'])
      execFileSync('/usr/bin/ditto', [join(staged,path),join(destination,path)])
    if (!readFileSync(join(destination,'release.json')).equals(readFileSync(join(staged,'release.json'))))
      throw new Error('Packaged first-party release seal changed.')
    for (const path of ['node_modules/@cluskit/plugin-ops-ui/dist/client.js',
      'node_modules/@deepseek-ai/dsh/lib/bin.js','node_modules/@cluskit/plugin-ops-store/dist/index.js']) {
      const resolved = realpathSync(join(destination,path))
      if (!resolved.startsWith(realpathSync(destination)+'/')) throw new Error('Packaged resource escaped the application bundle.')
    }
  },
  mac: { ...upstream.mac, icon: orcaAppIcon, target: targets,
    bundleShortVersion: release.shortVersion, bundleVersion: release.bundleVersion,
    extendInfo: { ...upstream.mac.extendInfo, [productVersionKey]:release.version },
    notarize: false, identity: '-' },
  dmg: { ...upstream.dmg, format: 'UDZO', sign: false, writeUpdateInfo: false },
  publish: null,
}
