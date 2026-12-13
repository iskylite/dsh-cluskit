'use strict'
const { app, BrowserWindow, dialog } = require('electron')
const { execFileSync, spawn } = require('node:child_process')
const { readFileSync, rmSync, statSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const { join, isAbsolute } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { localURL, waitForHost } = require('./runtime.cjs')

const smoke = process.argv.includes('--cluskit-smoke')
const hidden = { windowsHide: true, stdio: 'ignore' }
let root, host, window, stopping = false, stage = 'profile'
const system = (...parts) => join(process.env.SystemRoot, 'System32', ...parts)

function stopHost() {
  if (stopping) return
  stopping = true
  if (!host?.pid || host.exitCode !== null || host.signalCode !== null) return
  // The DSH CLI can own additional workers. Kill only this launch's live tree.
  try {
    execFileSync(system('taskkill.exe'), ['/PID', String(host.pid), '/T', '/F'], { ...hidden, timeout: 10000 })
  } catch { host.kill() }
}

function fail() {
  if (stopping) return
  stopHost()
  const message = 'Windows 桌面版启动或运行失败，请检查本地数据目录权限及安装文件。阶段 ' + stage
  if (smoke) console.error(message)
  else dialog.showErrorBox('DeepSeek Harness Next', message)
  app.exit(1)
}

function configure() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !isAbsolute(process.env.LOCALAPPDATA))
    throw Error('Expected Windows x64')
  root = join(process.env.LOCALAPPDATA, smoke ? 'CluskitNext-smoke-' + randomUUID() : 'CluskitNext')
  const script = readFileSync(join(__dirname, 'private-home.ps1'), 'utf8')
  execFileSync(system('WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { ...hidden, timeout: 30000, env: { ...process.env, CLUSKIT_PRIVATE_ROOT: root } })
  app.setPath('userData', join(root, 'electron'))
  app.setPath('sessionData', join(root, 'electron'))
  app.setAppLogsPath(join(root, 'electron', 'logs'))
  return app.requestSingleInstanceLock()
}

async function start() {
  const runtime = join(process.resourcesPath, 'runtime')
  const node = join(runtime, 'bin', 'node.exe')
  const home = join(root, 'data')
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(DSH_|CLUSKIT_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|PATH$)/i.test(key)) delete env[key]
  }
  Object.assign(env, {
    DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'), DSH_TELEMETRY_DISABLED: '1',
    PATH: join(runtime, 'bin') + ';' + process.env.PATH
  })
  const options = { ...hidden, cwd: home, env }
  stage = 'bootstrap'
  execFileSync(node, [join(runtime, 'scripts', 'bootstrap-profile.mjs'), 'cluskit-web'],
    { ...options, timeout: 30000 })
  stage = 'service'
  host = spawn(node, [
    join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    '--profile', 'cluskit-web', '--host', '127.0.0.1', '--port', '0', '--no-open'
  ], { ...options, stdio: ['ignore', 'pipe', 'ignore'] })
  host.on('error', fail)
  host.on('exit', fail)
  const url = await waitForHost(host)
  if (stopping) return

  stage = 'window'
  window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 880, minHeight: 600, show: false,
    title: 'DeepSeek Harness Next', autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false }
  })
  window.removeMenu()
  const contents = window.webContents
  contents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const name of ['will-navigate', 'will-redirect']) {
    contents.on(name, (event, value) => {
      if (!localURL(value, url.origin)) event.preventDefault()
    })
  }
  contents.on('render-process-gone', fail)
  await window.loadURL(url.href)
  if (!smoke) {
    stage = 'running'
    window.show()
    return
  }
  stage = 'smoke'
  for (let i = 0; i < 120; i++) {
    const db = statSync(join(home, 'cluskit', 'ops.db'), { throwIfNoEntry: false })
    if (db?.isFile() && db.size > 0 && localURL(contents.getURL(), url.origin)?.search === '' &&
        await contents.executeJavaScript("!!document.querySelector('#root button, [role=dialog] button')")) {
      stopHost()
      app.exit(0)
      return
    }
    await delay(500)
  }
  throw Error('Desktop smoke timeout')
}

app.on('before-quit', stopHost)
app.on('will-quit', stopHost)
app.on('window-all-closed', () => app.quit())
app.on('second-instance', () => {
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore()
    window.focus()
  }
})
app.on('quit', () => {
  stopHost()
  if (smoke && root) {
    try { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) } catch { /* Chromium may still hold its cache */ }
  }
})
try {
  if (!configure()) app.exit(smoke ? 1 : 0)
  else app.whenReady().then(start).catch(fail)
} catch { fail() }
