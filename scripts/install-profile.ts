/** Install only into the explicitly chosen private Cluskit profile. Never replace user-owned files or packages. */
import {buildPlugins,runtimePlugins} from './build-plugins.ts'
import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { root, bundle, prepareBundle } from './prepare-bundle.ts'
export type Surface = 'cluskit-web' | 'cluskit-desktop' | 'cluskit'
export interface InstallProfileOptions {
  /** Reuse the shared bundle and plugin outputs already prepared by the caller. */
  skipBuild?: boolean | undefined
}
export function installProfile(home: string, surface: Surface, options: InstallProfileOptions = {}): string {
  const skipBuild = options.skipBuild ?? process.env.CLUSKIT_SKIP_BUILD === '1'
  if (!skipBuild) prepareBundle()
  const dir = join(resolve(home), 'profiles',surface === 'cluskit-desktop' ? 'desktop' : surface)
  const manifest = readFileSync(join(root,'profiles',surface,'package.json'),'utf8')
  const target = join(dir,'package.json')
  if (lstatSync(target,{throwIfNoEntry:false}) && readFileSync(target,'utf8') !== manifest)
    throw new Error('Profile already exists with different contents: '+target)
  const modules = join(dir,'node_modules','@cluskit')
  mkdirSync(modules,{recursive:true,mode:0o700})
  const plugins = surface === 'cluskit'
    ? ['plugin-ops-store'] : runtimePlugins
  if (!skipBuild) buildPlugins(plugins)
  for (const packageName of ['bundle-cluskit', ...plugins]) {
    const packagePath = packageName === 'bundle-cluskit' ? bundle : join(root,'packages',packageName)
    const link = join(modules,packageName)
    if (lstatSync(link,{throwIfNoEntry:false})) {
      if (realpathSync(link) !== realpathSync(packagePath)) throw new Error('Conflicting bundle: '+link)
    } else symlinkSync(packagePath,link,'dir')
  }
  if(surface==='cluskit'){
    const patch=join(dir,'cordis.patch.yml'), source=readFileSync(join(root,'profiles',surface,'cordis.patch.yml'),'utf8')
    if(lstatSync(patch,{throwIfNoEntry:false})){if(readFileSync(patch,'utf8')!==source)throw new Error('conflicting maintenance profile')}
    else writeFileSync(patch,source,{flag:'wx',mode:0o600})
  }
  if (!lstatSync(target,{throwIfNoEntry:false})) writeFileSync(target,manifest,{flag:'wx',mode:0o600})
  return dir
}
export const privateHome = () => process.env.DSH_HOME || join(homedir(),'.dsh-cluskit')
if (import.meta.main) {
  const surface = process.argv[2] ?? 'cluskit-web'
  if (surface !== 'cluskit-web' && surface !== 'cluskit-desktop' && surface !== 'cluskit') throw new Error('Expected cluskit-web or cluskit-desktop')
  console.log(installProfile(privateHome(),surface))
}
