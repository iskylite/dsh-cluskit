'use strict'
const { createInterface } = require('node:readline')

function localURL(value, origin) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
        url.username || url.password || (origin && url.origin !== origin)) return null
    return url
  } catch { return null }
}

// Wait for a complete line. Never log the host's output or pass it to a dialog.
function waitForHost(child, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const timer = setTimeout(fail, timeout)
    function cleanup() {
      clearTimeout(timer)
      child.off('exit', fail)
      child.off('error', fail)
      lines.close()
      child.stdout.resume()
    }
    function fail() {
      cleanup()
      reject(new Error('Local host did not initialize'))
    }
    child.once('exit', fail)
    child.once('error', fail)
    lines.on('line', line => {
      if (!line.startsWith('dsh web: http')) return
      const url = localURL(line.slice('dsh web: '.length))
      if (!url || url.pathname !== '/' || !url.searchParams.get('token')) return fail()
      cleanup()
      resolve(url)
    })
  })
}

module.exports = { localURL, waitForHost }
