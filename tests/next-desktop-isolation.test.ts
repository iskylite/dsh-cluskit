import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { prepareNextDesktop, protectStockCommand } = await import(pathToFileURL(resolve('scripts/next-desktop-isolation.mjs')).href)
const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function fixture(lock = true) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'next-isolation-')))
  homes.push(home)
  const stock = join(home, '.dsh')
  const next = join(home, '.dsh-cluskit-next')
  mkdirSync(stock, { mode: 0o700 })
  writeFileSync(join(stock, 'sentinel'), 'original')
  const env = { DSH_HOME: stock, DSH_AGENTS_HOME: join(stock, 'agents') }
  const paths = new Map<string, string>()
  const register = vi.fn((_scheme: string, ..._args: unknown[]) => true)
  const app = {
    setPath: (key: string, path: string) => paths.set(key, path),
    setAppLogsPath: (path: string) => paths.set('logs', path),
    setAsDefaultProtocolClient: register,
    requestSingleInstanceLock: vi.fn(() => {
      const electron = join(next, 'electron')
      expect(env.DSH_HOME).toBe(next)
      expect(env.DSH_AGENTS_HOME).toBe(join(next, 'agents'))
      expect(paths.get('userData')).toBe(electron)
      expect(paths.get('sessionData')).toBe(electron)
      expect(paths.get('logs')).toBe(join(electron, 'logs'))
      return lock
    }),
  }
  function checkStock() {
    expect(readdirSync(stock)).toEqual(['sentinel'])
    expect(readFileSync(join(stock, 'sentinel'), 'utf8')).toBe('original')
  }
  return { app, env, home, stock, next, register, checkStock }
}

it.each([true, false])('isolates inherited profile paths before acquiring the Next lock (lock=%s)', lock => {
  const { app, env, home, checkStock } = fixture(lock)
  expect(prepareNextDesktop(app, env, home)).toBe(lock)
  expect(app.requestSingleInstanceLock).toHaveBeenCalledTimes(1)
  checkStock()
})

it('leaves dsh ownership alone while preserving other Electron scheme registrations', () => {
  const { app, env, home, register, checkStock } = fixture()
  prepareNextDesktop(app, env, home)
  expect(app.setAsDefaultProtocolClient('dsh')).toBe(false)
  expect(app.setAsDefaultProtocolClient('DsH')).toBe(false)
  expect(register).not.toHaveBeenCalled()
  expect(app.setAsDefaultProtocolClient('other', '/example', ['--flag'])).toBe(true)
  expect(register).toHaveBeenCalledWith('other', '/example', ['--flag'])
  checkStock()
})

it.each(['.', 'agents', 'electron', 'profiles', 'profiles/desktop', 'electron/logs'])('rejects a link from Next/%s into the official profile before locking', path => {
  const { app, env, home, next, stock, checkStock } = fixture()
  if (path !== '.') mkdirSync(next, { mode: 0o700 })
  if (path.includes('/')) mkdirSync(join(next, path.split('/')[0]!), { mode: 0o700 })
  symlinkSync(stock, join(next, path), 'dir')
  expect(() => prepareNextDesktop(app, env, home)).toThrow()
  expect(app.requestSingleInstanceLock).not.toHaveBeenCalled()
  checkStock()
})

it('keeps global dsh command management out of rebuilt Mac application menus', () => {
  const Menu = { buildFromTemplate: (items: unknown[]) => items }
  protectStockCommand(Menu)
  for (const label of ['管理 dsh 命令…', 'Manage dsh Command…', 'dsh-Befehl verwalten…']) {
    const keep = { label: 'Settings' }
    const file = { label: 'File', submenu: [{ label: 'Open' }] }
    expect(Menu.buildFromTemplate([{ submenu: [keep, { label }] }, file]))
      .toEqual([{ submenu: [keep] }, file])
  }
})
