// Terminals in the app (the panel under the editor). Each is a shell in a
// pseudo-terminal, so that what runs in it behaves as in any terminal:
// colours, Ctrl+C, and full-screen programs such as Claude Code or vim. The
// window draws it (xterm.js) and sends the keys; the shell runs here, through
// node-pty: ConPTY on Windows, a pty on macOS and Linux.

import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { IPty } from 'node-pty'
import type { TerminalInfo } from '@shared/types'

export interface TerminalHostOptions {
  /** Output of a terminal (several chunks of it at a time). */
  onData(id: string, data: string): void
  /** The shell ended. */
  onExit(id: string, exitCode: number): void
  /** The system's language, like "en-US" (macOS shells get their LANG from it). */
  locale(): string
  /** Starts a shell in a pseudo-terminal: node-pty's, unless a test gives another. */
  spawn?: typeof import('node-pty').spawn
}

export interface Shell {
  file: string
  args: string[]
  name: string
}

/** More terminals than anyone needs; a limit nevertheless. */
export const MAX_TERMINALS = 8
/** Output is sent on at most this often. */
const BATCH_MS = 8
/** Output the window has not shown yet: above the first, the shell waits until it is below the second. */
const PAUSE_AT = 400_000
const RESUME_AT = 100_000

/**
 * The shell for a new terminal. On Windows PowerShell: version 7 (pwsh) where
 * it is installed, otherwise the Windows PowerShell that comes with Windows.
 * Elsewhere the user's own shell as a login shell, which reads their profile:
 * an app started from the Finder does not get the PATH that the profile sets
 * (Homebrew, npm, Claude Code), and commands would not be found.
 */
export function shellFor(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  exists: (file: string) => boolean,
  userShell: string | null
): Shell {
  if (platform === 'win32') {
    const dirs = (env['PATH'] ?? env['Path'] ?? '')
      .split(';')
      .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
      // Only full paths (a drive or a network share): "." and the like would be
      // looked up in whatever folder the app runs in.
      .filter((dir) => /^([a-z]:[\\/]|\\\\)/i.test(dir))
    const programFiles = env['ProgramFiles'] ?? 'C:\\Program Files'
    for (const dir of [...dirs, path.win32.join(programFiles, 'PowerShell', '7')]) {
      const pwsh = path.win32.join(dir, 'pwsh.exe')
      if (exists(pwsh)) return { file: pwsh, args: ['-NoLogo'], name: 'PowerShell' }
    }
    const root = env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows'
    return {
      file: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoLogo'],
      name: 'PowerShell'
    }
  }
  const file = userShell || env['SHELL'] || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  return { file, args: ['-l'], name: path.posix.basename(file) }
}

/**
 * The environment of a shell: the app's own, minus what is only for Electron,
 * plus what terminals set. An app started from the Finder has no LANG, and
 * without one the shell shows letters such as é as codes; it gets one for the
 * system's language, as the Terminal app sets it (`locale` is like "de-DE").
 */
export function shellEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  locale: string,
  exists: (file: string) => boolean
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || /^ELECTRON_/i.test(key)) continue
    out[key] = value
  }
  out['TERM'] = 'xterm-256color'
  out['COLORTERM'] = 'truecolor'
  out['TERM_PROGRAM'] = 'Underleaf'
  if (platform === 'darwin' && !out['LANG'] && !out['LC_ALL'] && !out['LC_CTYPE']) {
    out['LANG'] = utf8Locale(locale, exists)
  }
  return out
}

/** A UTF-8 locale that macOS has for `locale` ("de-DE", or just "de"), or else American English. */
function utf8Locale(locale: string, exists: (file: string) => boolean): string {
  const match = /^([a-z]{2,3})(?:[-_]([a-z]{2}))?(?![a-z])/i.exec(locale)
  if (match) {
    const language = match[1].toLowerCase()
    const name = `${language}_${(match[2] ?? language).toUpperCase()}.UTF-8`
    if (exists(`/usr/share/locale/${name}`)) return name
  }
  return 'en_US.UTF-8'
}

interface Running {
  pty: IPty
  pending: string
  timer: NodeJS.Timeout | null
  /** Sent to the window and not yet shown by it. */
  unshown: number
  paused: boolean
}

export class TerminalHost {
  private readonly running = new Map<string, Running>()
  private counter = 0

  constructor(private readonly options: TerminalHostOptions) {}

  get count(): number {
    return this.running.size
  }

  /** Starts a shell in `cwd`. */
  create(cwd: string, cols: number, rows: number): TerminalInfo {
    if (this.running.size >= MAX_TERMINALS) throw new Error(`At most ${MAX_TERMINALS} terminals can be open at a time.`)
    // node-pty is loaded on first use: the app starts even if its native code is missing.
    const spawn = this.options.spawn ?? (require('node-pty') as typeof import('node-pty')).spawn
    let userShell: string | null = null
    try {
      userShell = os.userInfo().shell
    } catch {
      userShell = null
    }
    const shell = shellFor(process.platform, process.env, existsSync, userShell)
    const pty = spawn(shell.file, shell.args, {
      name: 'xterm-256color',
      cols: clampSize(cols, 80),
      rows: clampSize(rows, 24),
      cwd,
      env: shellEnv(process.env, process.platform, this.options.locale(), existsSync)
    })
    const id = `t${++this.counter}`
    const entry: Running = { pty, pending: '', timer: null, unshown: 0, paused: false }
    this.running.set(id, entry)
    pty.onData((data) => {
      entry.pending += data
      entry.unshown += data.length
      if (!entry.paused && entry.unshown > PAUSE_AT) {
        entry.paused = true
        pty.pause()
      }
      if (entry.pending.length > 64 * 1024) this.send(id, entry)
      else entry.timer ??= setTimeout(() => this.send(id, entry), BATCH_MS)
    })
    pty.onExit(({ exitCode }) => {
      this.send(id, entry)
      this.running.delete(id)
      this.options.onExit(id, exitCode)
    })
    return { id, name: shell.name }
  }

  write(id: string, data: string): void {
    this.running.get(id)?.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.running.get(id)
    if (!entry) return
    try {
      entry.pty.resize(clampSize(cols, 80), clampSize(rows, 24))
    } catch {
      /* the shell has just ended */
    }
  }

  /** The window has shown this much of the output. */
  shown(id: string, chars: number): void {
    const entry = this.running.get(id)
    if (!entry) return
    entry.unshown = Math.max(0, entry.unshown - chars)
    if (entry.paused && entry.unshown < RESUME_AT) {
      entry.paused = false
      entry.pty.resume()
    }
  }

  kill(id: string): void {
    const entry = this.running.get(id)
    if (!entry) return
    this.running.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    try {
      entry.pty.kill()
    } catch {
      /* already gone */
    }
  }

  killAll(): void {
    for (const id of [...this.running.keys()]) this.kill(id)
  }

  private send(id: string, entry: Running): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = null
    if (!entry.pending) return
    const data = entry.pending
    entry.pending = ''
    this.options.onData(id, data)
  }
}

function clampSize(n: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(1000, Math.max(2, Math.round(n))) : fallback
}
