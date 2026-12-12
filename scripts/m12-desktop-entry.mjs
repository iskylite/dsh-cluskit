// The upstream module reads userData at import time. Keep its import dynamic.
import { app, dialog, Menu } from 'electron'
import { userInfo } from 'node:os'
import { prepareNextDesktop, protectStockCommand } from './next-desktop-isolation.mjs'

try {
  if (!prepareNextDesktop(app, process.env, userInfo().homedir)) app.quit()
  else {
    protectStockCommand(Menu)
    await import('./main.js')
  }
} catch (error) {
  console.error(error)
  dialog.showErrorBox('DeepSeek Harness Next 无法启动', '无法初始化独立运行环境。请检查 Next 数据目录和日志。')
  app.exit(1)
}
