import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { PassThrough } from 'node:stream'
import { expect, it } from 'vitest'

const { localURL, waitForHost } = createRequire(import.meta.url)('../scripts/windows/app/runtime.cjs')
const origin = 'http://127.0.0.1:38080'
const child = () => Object.assign(new EventEmitter(), { stdout: new PassThrough() })

it('waits for a complete DSH startup line, including fragmented console messages', async () => {
  const proc = child()
  const startup = waitForHost(proc)
  proc.stdout.write('startup\r\ndsh web: ' + origin + '/?token=first')
  proc.stdout.write('second\r\n')
  expect((await startup).origin).toBe(origin)
  expect((await startup).searchParams.get('token')).toBe('firstsecond')
  expect(proc.listenerCount('exit')).toBe(0)
})

it('only permits navigation within the original local host', () => {
  expect(localURL(origin + '/page', origin).pathname).toBe('/page')
  for (const url of ['file:///test', 'http://127.0.0.1:1', 'http://localhost:38080',
    'https://127.0.0.1:38080', 'http://name@127.0.0.1:38080', 'invalid']) {
    expect(localURL(url, origin)).toBeNull()
  }
})

it('rejects invalid startup lines without revealing their contents', async () => {
  for (const url of ['http://example.org/?token=private', origin + '/?other=private', origin + '/unexpected?token=private']) {
    const proc = child()
    const startup = waitForHost(proc)
    proc.stdout.write('dsh web: ' + url + '\n')
    await expect(startup).rejects.toThrow('Local host did not initialize')
  }
})

it('rejects a crashed or unresponsive service', async () => {
  const proc = child()
  const startup = waitForHost(proc)
  proc.emit('exit', 1)
  await expect(startup).rejects.toThrow('Local host did not initialize')
  await expect(waitForHost(child(), 10)).rejects.toThrow('Local host did not initialize')
})
