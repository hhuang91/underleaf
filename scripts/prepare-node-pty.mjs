// Readies node-pty (the terminals' pseudo-terminals) for running and
// packaging: part of `npm run build`.
//
// The package comes with its native code built for Windows and macOS, so
// nothing is compiled (its install scripts, which would only check that, are
// not run). Its macOS helper program, which starts the shell, comes without
// the permission to be run, though, and a terminal then fails with
// "posix_spawnp failed": that permission is given here.

import { chmodSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const prebuilds = path.join(root, 'node_modules', 'node-pty', 'prebuilds')

if (!existsSync(prebuilds)) {
  console.error('node-pty is not installed (run npm install)')
  process.exit(1)
}
for (const dir of readdirSync(prebuilds)) {
  const helper = path.join(prebuilds, dir, 'spawn-helper')
  if (existsSync(helper)) chmodSync(helper, 0o755)
}
const own = path.join(prebuilds, `${process.platform}-${process.arch}`)
if (!existsSync(own)) console.warn(`node-pty has no ready-built code for ${process.platform}-${process.arch}; terminals will not work`)
