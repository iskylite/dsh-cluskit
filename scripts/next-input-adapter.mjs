// Next uses the project's pinned InputHub bridge. Only the disposable build
// copy may differ from stock; this is not a capability of the upstream SDK.
import { deepStrictEqual } from 'node:assert'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { upstreamRelease } from './m12-desktop-version.mjs'

// Use the actual version-matched sidebar plugin without changing the app's build profile.
const clients = [
  { name: 'conversation', label: 'InputHub',
    stock: '333b68d6c6ca94e3e1c7ebe81872885958c9e4ebda1e551a570d765d749d70ae',
    next: '05b10de0d5491d0de4b81484f47f211a8bc559e7c751d47548e6e3e13a420f6a' },
  { name: 'brand-official', label: 'sidebar brand',
    stock: '78a666e27caba9f565e39285154dee7617bf29166a6e4c3080e45526e6847b80',
    next: '623b44c943f9da503aef2ecd9c9770f4a525a4c0fc5e1b08dc2e407f3904a9a9' },
].map(entry => ({ ...entry, path: 'node_modules/@deepseek-ai/dsh-client-ui-' + entry.name + '/lib/client.js' }))
export const nextClientPaths = clients.map(entry => entry.path)
const digest = data => createHash('sha256').update(data).digest('hex')

function desktopFiles(desktop) {
  const dir = realpathSync(desktop)
  if (!dir.startsWith(realpathSync(tmpdir()) + sep) || !dir.endsWith('/upstream/apps/desktop'))
    throw Error('Next InputHub requires a disposable desktop build copy')
  const runtime = join(dir, '.desktop-build/targets/mac-' + process.arch + '/dsh')
  const manifest = join(runtime, 'desktop-runtime.json')
  for (const file of [manifest, ...nextClientPaths.map(p => join(runtime, p))]) {
    const stat = lstatSync(file)
    if (realpathSync(file) !== file || !stat.isFile() || stat.nlink !== 1)
      throw Error('Expected a private copy of ' + file)
  }
  return { runtime, manifest, api: pathToFileURL(join(dir, 'lib/types/runtime-tree.js')).href }
}

function bridgeBytes(staged, entry) {
  const root = realpathSync(staged)
  const web = realpathSync(join(root, 'packages/bundle-cluskit/node_modules/@deepseek-ai/dsh-web-app/package.json'))
  if (!web.startsWith(root + sep)) throw Error('Next web package escaped the staged kit')
  const pkg = createRequire(web).resolve('@deepseek-ai/dsh-client-ui-' + entry.name + '/package.json')
  const client = realpathSync(join(dirname(pkg), 'lib/client.js'))
  if (!client.startsWith(root + sep)) throw Error('Next client escaped the staged kit')
  const bytes = readFileSync(client)
  if (digest(bytes) !== entry.next) throw Error('Expected locked Next ' + entry.label + ' adapter')
  return bytes
}

function clientRecord(descriptor, clientPath, expected) {
  const matches = descriptor.files.filter(file => file.path === clientPath)
  if (matches.length !== 1 || matches[0].sha256 !== expected)
    throw Error('Unexpected desktop runtime record: ' + clientPath)
  return matches[0]
}

export async function stageNextInput(desktop, staged) {
  const { runtime, api } = desktopFiles(desktop)
  const replacements = clients.map(entry => ({ ...entry, bytes: bridgeBytes(staged, entry) }))
  const { verifyDesktopRuntime, writeDesktopRuntimeAsync } = await import(api)
  const before = await verifyDesktopRuntime(runtime, upstreamRelease)
  for (const { path, stock, next, bytes } of replacements)
    Object.assign(clientRecord(before, path, stock), { bytes: bytes.length, sha256: next })
  for (const { path, bytes } of replacements) writeFileSync(join(runtime, path), bytes)
  const after = await writeDesktopRuntimeAsync(runtime, before.release, before.sharedPackages.map(p => p.name))
  // Compare the full official inventory, including permission bits and metadata.
  deepStrictEqual(after, before, 'Only the input and sidebar brand clients may change')
  return verifyNextInput(desktop)
}

export async function verifyNextInput(desktop) {
  const { runtime, manifest, api } = desktopFiles(desktop)
  const { verifyDesktopRuntime } = await import(api)
  const descriptor = await verifyDesktopRuntime(runtime, upstreamRelease)
  for (const entry of clients) clientRecord(descriptor, entry.path, entry.next)
  return digest(readFileSync(manifest))
}
