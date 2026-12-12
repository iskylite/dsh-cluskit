import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDesktopHome } from './m12-desktop-home.mjs'

export const nextHomeName = '.dsh-cluskit-next'

// Check each parent before creating children. Never follow a link into another profile.
function privateDirectory(parent, name) {
  const path = join(parent, name)
  try { mkdirSync(path, { mode: 0o700 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o022) || realpathSync(path) !== path)
    throw new Error('Unsafe Next directory: ' + path)
  return path
}

export function prepareNextDesktop(app, env, ownerHome) {
  const user = realpathSync(ownerHome)
  const home = join(user, nextHomeName)
  if (resolveDesktopHome(home, user) !== home) throw new Error('Unexpected Next data path')
  privateDirectory(user, nextHomeName)
  const agents = privateDirectory(home, 'agents')
  const electron = privateDirectory(home, 'electron')
  const logs = privateDirectory(electron, 'logs')
  privateDirectory(privateDirectory(home, 'profiles'), 'desktop')
  env.DSH_HOME = home
  env.DSH_AGENTS_HOME = agents
  delete env.DSH_DESKTOP_UPDATE_JOURNAL_DIR
  delete env.DSH_DESKTOP_DIAGNOSTIC_FILE
  app.setPath('userData', electron)
  app.setPath('sessionData', electron)
  app.setAppLogsPath(logs)

  // The packaged host registers dsh even with an empty Info.plist protocol list.
  const register = app.setAsDefaultProtocolClient.bind(app)
  app.setAsDefaultProtocolClient = (scheme, ...args) =>
    scheme.toLowerCase() === 'dsh' ? false : register(scheme, ...args)
  return app.requestSingleInstanceLock()
}

// The pinned Mac shell rebuilds its application menu after locale changes.
// All supported translations of the command manager contain the literal CLI name.
export function protectStockCommand(Menu) {
  const build = Menu.buildFromTemplate.bind(Menu)
  Menu.buildFromTemplate = template => {
    const items = template[0]?.submenu
    if (Array.isArray(items)) {
      template[0].submenu = items.filter(item => !/\bdsh\b/iu.test(item.label ?? ''))
    }
    return build(template)
  }
}
