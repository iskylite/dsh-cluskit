/** Resolve a prospective Desktop user-data directory without creating any files. */
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

function physical(path) {
  if (lstatSync(path,{throwIfNoEntry:false})) return realpathSync(path)
  const parent=dirname(path)
  if (parent===path) throw new Error('Cluskit could not resolve the home directory.')
  return join(physical(parent),basename(path))
}
const inside = (path, base) => path.toLowerCase()===base.toLowerCase() ||
  path.toLowerCase().startsWith(base.toLowerCase().replace(/\/$/u,'')+sep)
const overlaps = (path, other) => inside(path,other) || inside(other,path)

export function resolveDesktopHome(request, ownerHome) {
  if (typeof request!=='string' || !isAbsolute(request) || request.includes('\0'))
    throw new Error('Cluskit requires its own absolute DSH_HOME.')
  const configured=resolve(request)
  const user=realpathSync(ownerHome), lexicalStock=join(resolve(ownerHome),'.dsh'), stock=join(user,'.dsh')
  if ([lexicalStock,stock].some(path=>overlaps(configured,path)))
    throw new Error('Cluskit DSH_HOME cannot overlap the stock DeepSeek Harness data directory.')
  const canonical=physical(configured), canonicalStock=physical(stock)
  if (overlaps(canonical,canonicalStock) || overlaps(canonical,stock) || canonical===user || canonical==='/')
    throw new Error('Cluskit DSH_HOME cannot overlap the stock DeepSeek Harness data directory.')
  return canonical
}
