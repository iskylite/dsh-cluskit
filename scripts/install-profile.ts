/** Install only into the explicitly chosen private Clusclaw profile. Never replace user-owned files or packages. */
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { root, bundle, prepareBundle } from './prepare-bundle.ts'
export type Surface = 'clusclaw-web' | 'clusclaw-desktop' | 'clusclaw'
export function installProfile(home: string, surface: Surface): string {
  prepareBundle()
  const dir = join(resolve(home), 'profiles',surface === 'clusclaw-desktop' ? 'desktop' : surface)
  const manifest = readFileSync(join(root,'profiles',surface,'package.json'),'utf8')
  const target = join(dir,'package.json')
  if (lstatSync(target,{throwIfNoEntry:false}) && readFileSync(target,'utf8') !== manifest)
    throw new Error('Profile already exists with different contents: '+target)
  const modules = join(dir,'node_modules','@clusclaw')
  mkdirSync(modules,{recursive:true,mode:0o700})
  execFileSync(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),'-p',join(root,'packages/plugin-ops-store/tsconfig.json')])
  if(surface!=='clusclaw') execFileSync(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),'-p',join(root,'packages/plugin-ops-mcp/tsconfig.json')])
  for(const [packageName, packagePath] of [['bundle-clusclaw',bundle],['plugin-ops-store',join(root,'packages/plugin-ops-store')],...(surface==='clusclaw'?[]:[['plugin-ops-mcp',join(root,'packages/plugin-ops-mcp')] as const])] as const){
  const link = join(modules,packageName)
  if (lstatSync(link,{throwIfNoEntry:false})) {
    if (realpathSync(link) !== realpathSync(packagePath)) throw new Error('Conflicting bundle: '+link)
  } else symlinkSync(packagePath,link,'dir')
  }
  if(surface==='clusclaw'){
    const patch=join(dir,'cordis.patch.yml'), source=readFileSync(join(root,'profiles',surface,'cordis.patch.yml'),'utf8')
    if(lstatSync(patch,{throwIfNoEntry:false})){if(readFileSync(patch,'utf8')!==source)throw new Error('conflicting maintenance profile')}
    else writeFileSync(patch,source,{flag:'wx',mode:0o600})
  }
  if (!lstatSync(target,{throwIfNoEntry:false})) writeFileSync(target,manifest,{flag:'wx',mode:0o600})
  return dir
}
export const privateHome = () => process.env.DSH_HOME || join(homedir(),'.clusclaw-dsh')
if (import.meta.main) {
  const surface = process.argv[2] ?? 'clusclaw-web'
  if (surface !== 'clusclaw-web' && surface !== 'clusclaw-desktop' && surface !== 'clusclaw') throw new Error('Expected clusclaw-web or clusclaw-desktop')
  console.log(installProfile(privateHome(),surface))
}
