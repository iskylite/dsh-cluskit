import { afterEach, expect, it } from 'vitest'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { stageNextInput } = await import(pathToFileURL(resolve('scripts/next-input-adapter.mjs')).href)
const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, {recursive: true, force: true})
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'next-input-')))
  scratch.push(root)
  const desktop = join(root, 'upstream/apps/desktop')
  const runtime = join(desktop, '.desktop-build/targets/mac-' + process.arch + '/dsh')
  const client = join(runtime, 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
  const brand = join(runtime, 'node_modules/@deepseek-ai/dsh-client-ui-brand-official/lib/client.js')
  mkdirSync(dirname(brand), {recursive: true})
  writeFileSync(brand, 'stock brand')
  const manifest = join(runtime, 'desktop-runtime.json')
  mkdirSync(dirname(client), {recursive: true})
  writeFileSync(client, 'stock')
  writeFileSync(manifest, 'original')
  const web = join(root, 'packages/bundle-cluskit/node_modules/@deepseek-ai/dsh-web-app/package.json')
  mkdirSync(dirname(web), {recursive: true})
  writeFileSync(web, '{}')
  return { root, desktop, manifest, client, brand, web }
}

it('refuses a non-scratch desktop before examining staged files', async () => {
  await expect(stageNextInput(fixture().root, 'missing')).rejects.toThrow('disposable desktop')
})

it.each(['client', 'brand', 'manifest'] as const)('refuses to rewrite a linked %s', async key => {
  const f = fixture()
  linkSync(f[key], join(f.root, 'cached'))
  await expect(stageNextInput(f.desktop, f.root)).rejects.toThrow('private copy')
  expect(readFileSync(f.client, 'utf8')).toBe('stock')
  expect(readFileSync(f.manifest, 'utf8')).toBe('original')
})

it.each([true, false])('refuses an untrusted kit client before changing the runtime (external=%s)', async external => {
  const { root, desktop, client, manifest, web } = fixture()
  const pkg = join(dirname(web), 'node_modules/@deepseek-ai/dsh-client-ui-conversation')
  mkdirSync(join(pkg, 'lib'), {recursive: true})
  writeFileSync(join(pkg, 'package.json'), '{}')
  const file = join(pkg, 'lib/client.js')
  if (external) symlinkSync(fixture().client, file)
  else writeFileSync(file, 'not the pinned adapter')
  await expect(stageNextInput(desktop, root)).rejects.toThrow(external ? 'escaped' : 'locked Next InputHub')
  expect(readFileSync(client, 'utf8')).toBe('stock')
  expect(readFileSync(manifest, 'utf8')).toBe('original')
})
