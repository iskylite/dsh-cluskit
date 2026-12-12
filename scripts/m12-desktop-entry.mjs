// The upstream module reads userData at import time. Keep its import dynamic.
import { app, dialog, Menu } from 'electron'
import { lstatSync, realpathSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir, userInfo } from 'node:os'
import { prepareNextDesktop, protectStockCommand } from './next-desktop-isolation.mjs'

// A checker-owned disposable profile must never fall back to the account profile.
function ownerHome() {
  const test = process.env.CLUSKIT_NEXT_TEST_ROOT
  if (test === undefined) return userInfo().homedir
  const stat = lstatSync(test)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) ||
      test !== realpathSync(test) || dirname(test) !== realpathSync(tmpdir()) ||
      !/^opeharness-m12-native-[a-zA-Z0-9]{6}$/u.test(basename(test)))
    throw Error('Invalid Next test home')
  return test
}

try {
  if (!prepareNextDesktop(app, process.env, ownerHome())) app.quit()
  else {
    protectStockCommand(Menu)
    const { bootstrap } = await import(pathToFileURL(join(process.resourcesPath, 'cluskit/scripts/bootstrap-profile.mjs')).href)
    process.env.CLUSKIT_DESKTOP_SHELL = '1'
    bootstrap('cluskit-desktop')
    bootstrap('cluskit')
    await import('./main.js')
  }
} catch (error) {
  console.error(error)
  dialog.showErrorBox('DeepSeek Harness Next 无法启动', '无法初始化独立运行环境。请检查 Next 数据目录和日志。')
  app.exit(1)
}
