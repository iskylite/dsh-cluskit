/* Product profile installation, then the unmodified DSH Electron entry. */
import { app, dialog } from 'electron'
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { resolveDesktopHome } from './m12-desktop-home.mjs'

try {
  // Use the account's actual home, not a caller-controlled HOME override.
  const user = userInfo().homedir
  const safeHome = resolveDesktopHome(process.env.DSH_HOME?.trim() || join(user,'.dsh-cluskit'),user)
  mkdirSync(safeHome,{recursive:true,mode:0o700})
  if (realpathSync(safeHome)!==safeHome) throw new Error('Cluskit DSH_HOME changed during preparation.')
  const homeStat = lstatSync(safeHome)
  if (!homeStat.isDirectory() || (homeStat.mode & 0o022) !== 0 || (process.getuid && homeStat.uid !== process.getuid()))
    throw new Error('Cluskit DSH_HOME must be an owner-controlled directory.')
  process.env.DSH_HOME = safeHome
  process.env.DSH_AGENTS_HOME = join(safeHome, 'agents')
  // The one data root supplies isolated preferences, cache and Electron profile as well.
  // Preserve these paths even when both the stock app and Cluskit run at once.
  const electronHome = join(safeHome, 'electron')
  mkdirSync(electronHome, { mode: 0o700, recursive: true })
  const electronStat = lstatSync(electronHome)
  if (electronStat.isSymbolicLink() || !electronStat.isDirectory() ||
      (electronStat.mode & 0o022) !== 0 || (process.getuid && electronStat.uid !== process.getuid()))
    throw new Error('Invalid Cluskit Electron profile directory.')
  app.setPath('userData', electronHome)
  app.setPath('sessionData', electronHome)
  // Claim the same stock Electron single-instance lock before profile links are
  // installed. The pinned Electron makes a same-process second claim idempotent;
  // the unchanged shell still registers its normal focus handler when imported.
  if (!app.requestSingleInstanceLock()) app.quit()
  else {
    app.setAppLogsPath(join(electronHome, 'logs'))
    process.env.CLUSKIT_DESKTOP_SHELL = '1'
    const bootstrap = join(process.resourcesPath, 'cluskit', 'scripts', 'bootstrap-profile.mjs')
    for (const profile of ['cluskit-desktop', 'cluskit']) {
      const install = spawnSync(process.execPath, [bootstrap, profile], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', timeout: 30_000,
      })
      if (install.error || install.status !== 0) throw new Error('Could not verify the packaged Cluskit profile.')
    }
    // The source shell asks for the stock dsh:// association on every startup,
    // even when its packaging manifest doesn't advertise it. Keep that one
    // unrelated OS association under its existing owner and otherwise preserve
    // normal Electron protocol registration. This never rewrites upstream code.
    const registerNativeScheme = app.setAsDefaultProtocolClient.bind(app)
    app.setAsDefaultProtocolClient = (scheme,...args) =>
      scheme.toLowerCase() === 'dsh' ? false : registerNativeScheme(scheme,...args)
    await import('./main.js')
  }
} catch (error) {
  console.error(error)
  app.once('ready', () => {
    dialog.showErrorBox('DeepSeek OPS-HARNESS 无法启动', '无法验证应用数据目录或安装内置配置。现有数据未覆盖，请检查日志。')
    app.exit(1)
  })
  if (app.isReady()) {
    dialog.showErrorBox('DeepSeek OPS-HARNESS 无法启动', '无法验证应用数据目录或安装内置配置。现有数据未覆盖，请检查日志。')
    app.exit(1)
  }
}
