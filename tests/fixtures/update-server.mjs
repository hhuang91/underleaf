// A stand-in for the GitHub releases, for the tests of "Check for Updates".
// The app is pointed at it with UNDERLEAF_UPDATE_URL and asks it the way
// electron-updater's "generic" provider does:
//
//   GET /latest.yml, /latest-mac.yml   which version is the latest, and its files
//   GET /<file>                        those files
//
// It offers either a made-up release (a version and a few bytes standing in
// for its installer) or the real files in a folder, such as one that
// electron-builder wrote. It records every request, so that a test can tell
// that the app asked nothing by itself.
//
//   const server = await startUpdateServer({ version: '99.0.0' })
//   const server = await startUpdateServer({ dir: 'dist/next' })
//   server.url, server.requests, server.offer({ ... }), await server.close()
//
// `damaged: true` announces a checksum that the file does not have.
// `slow: true` makes large files take a few seconds to arrive, as they would
// from GitHub (from here they arrive within a fraction of a second).

import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'

const sha512 = (data) => crypto.createHash('sha512').update(data).digest('base64')

/** The update information that electron-builder writes, for one file. */
function channelFile(version, file, data, damaged) {
  const checksum = damaged ? sha512(Buffer.concat([data, Buffer.from('damaged')])) : sha512(data)
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${file}`,
    `    sha512: ${checksum}`,
    `    size: ${data.length}`,
    `path: ${file}`,
    `sha512: ${checksum}`,
    `releaseDate: '${new Date().toISOString()}'`,
    ''
  ].join('\n')
}

export async function startUpdateServer(initial) {
  /** Published path -> contents. */
  let files = new Map()
  let slowly = false
  const requests = []

  const offer = async ({ version, dir, damaged = false, slow = false } = {}) => {
    slowly = slow
    const next = new Map()
    if (dir) {
      for (const name of await fs.readdir(dir)) {
        const full = path.join(dir, name)
        if ((await fs.stat(full)).isFile()) next.set(name, await fs.readFile(full))
      }
      if (damaged) {
        const latest = next.get('latest.yml')?.toString('utf8')
        if (!latest) throw new Error(`There is no latest.yml in ${dir}`)
        const file = /^path: (.+)$/m.exec(latest)?.[1]?.trim()
        const version = /^version: (.+)$/m.exec(latest)?.[1]?.trim()
        next.set('latest.yml', Buffer.from(channelFile(version, file, next.get(file), true)))
      }
    } else {
      const data = crypto.randomBytes(64 * 1024)
      const win = `Underleaf-${version}-windows-x64-setup.exe`
      const mac = `Underleaf-${version}-mac-${process.arch}.zip`
      next.set(win, data)
      next.set(mac, data)
      next.set('latest.yml', Buffer.from(channelFile(version, win, data, damaged)))
      next.set('latest-mac.yml', Buffer.from(channelFile(version, mac, data, damaged)))
    }
    files = next
  }
  await offer(initial)

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const name = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    requests.push({ path: name, headers: req.headers })
    const data = files.get(name)
    if (!data || req.method !== 'GET') {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length })
    if (!slowly || data.length < 1 << 20) {
      res.end(data)
      return
    }
    // About three seconds for the whole file, a megabyte at a time.
    const chunk = 1 << 20
    const pause = Math.max(1, Math.round(3000 / Math.ceil(data.length / chunk)))
    void (async () => {
      for (let at = 0; at < data.length && !res.destroyed; at += chunk) {
        res.write(data.subarray(at, at + chunk))
        await new Promise((resolve) => setTimeout(resolve, pause))
      }
      res.end()
    })()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    offer,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}
