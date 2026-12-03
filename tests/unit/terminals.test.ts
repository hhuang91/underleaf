import type { IPty } from 'node-pty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_TERMINALS, TerminalHost, shellEnv, shellFor } from '../../src/main/terminals'

describe('the shell of a terminal', () => {
  const on = (...files: string[]) => (file: string) => files.includes(file)

  it('is PowerShell 7 on Windows where it is installed', () => {
    const env = { PATH: 'C:\\Windows\\system32; "C:\\Program Files\\PowerShell\\7" ;C:\\Tools', SystemRoot: 'C:\\Windows' }
    expect(shellFor('win32', env, on('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), null)).toEqual({
      file: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      args: ['-NoLogo'],
      name: 'PowerShell'
    })
    // Installed, though not on the PATH.
    const elsewhere = { Path: 'C:\\Windows\\system32', ProgramFiles: 'D:\\Programs', SystemRoot: 'C:\\Windows' }
    expect(shellFor('win32', elsewhere, on('D:\\Programs\\PowerShell\\7\\pwsh.exe'), null).file).toBe(
      'D:\\Programs\\PowerShell\\7\\pwsh.exe'
    )
  })

  it('is not looked for in folders named relative to where the app runs', () => {
    const env = { PATH: '.;tools;C:tools;\\tools', SystemRoot: 'C:\\Windows' }
    const anywhere = (file: string): boolean => !/^[A-Z]:\\Windows\\/i.test(file)
    expect(shellFor('win32', env, anywhere, null).file).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
    expect(shellFor('win32', { ...env, PATH: '\\\\server\\share\\bin' }, anywhere, null).file).toBe(
      '\\\\server\\share\\bin\\pwsh.exe'
    )
  })

  it('is the Windows PowerShell that comes with Windows otherwise', () => {
    const env = { PATH: 'C:\\Windows\\system32', SystemRoot: 'D:\\WINDOWS' }
    expect(shellFor('win32', env, on(), null)).toEqual({
      file: 'D:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: ['-NoLogo'],
      name: 'PowerShell'
    })
  })

  it("is the user's own shell elsewhere, started as a login shell", () => {
    expect(shellFor('darwin', { SHELL: '/bin/bash' }, on(), '/opt/homebrew/bin/fish')).toEqual({
      file: '/opt/homebrew/bin/fish',
      args: ['-l'],
      name: 'fish'
    })
    expect(shellFor('darwin', { SHELL: '/bin/bash' }, on(), null).file).toBe('/bin/bash')
    expect(shellFor('darwin', {}, on(), null).file).toBe('/bin/zsh')
    expect(shellFor('linux', {}, on(), '').file).toBe('/bin/bash')
  })
})

describe("a shell's environment", () => {
  const macLocales = (...names: string[]) => (file: string) => names.some((n) => file === `/usr/share/locale/${n}`)

  it("is the app's, without what is only for Electron, with what terminals set", () => {
    const env = shellEnv(
      { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', electron_renderer_url: 'http://x', HOME: '/Users/a', GONE: undefined },
      'win32',
      'en-US',
      () => true
    )
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/a',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'Underleaf'
    })
  })

  it("has a UTF-8 language on macOS when the app was given none", () => {
    expect(shellEnv({}, 'darwin', 'de-DE', macLocales('de_DE.UTF-8'))['LANG']).toBe('de_DE.UTF-8')
    expect(shellEnv({}, 'darwin', 'fr', macLocales('fr_FR.UTF-8'))['LANG']).toBe('fr_FR.UTF-8')
    // One macOS does not have.
    expect(shellEnv({}, 'darwin', 'en-DE', macLocales('de_DE.UTF-8'))['LANG']).toBe('en_US.UTF-8')
    expect(shellEnv({}, 'darwin', '', macLocales())['LANG']).toBe('en_US.UTF-8')
    // One that is set is kept.
    expect(shellEnv({ LANG: 'C' }, 'darwin', 'de-DE', macLocales('de_DE.UTF-8'))['LANG']).toBe('C')
    expect(shellEnv({ LC_ALL: 'C' }, 'darwin', 'de-DE', macLocales('de_DE.UTF-8'))['LANG']).toBeUndefined()
    expect(shellEnv({}, 'win32', 'de-DE', macLocales('de_DE.UTF-8'))['LANG']).toBeUndefined()
  })
})

class FakePty {
  readonly written: string[] = []
  paused = false
  killed = false
  size: [number, number]
  private readonly dataListeners: ((data: string) => void)[] = []
  private readonly exitListeners: ((e: { exitCode: number }) => void)[] = []

  constructor(
    readonly file: string,
    readonly options: { cols: number; rows: number; cwd: string; env: Record<string, string> }
  ) {
    this.size = [options.cols, options.rows]
  }

  onData(listener: (data: string) => void): { dispose(): void } {
    this.dataListeners.push(listener)
    return { dispose: () => undefined }
  }
  onExit(listener: (e: { exitCode: number }) => void): { dispose(): void } {
    this.exitListeners.push(listener)
    return { dispose: () => undefined }
  }
  write(data: string): void {
    this.written.push(data)
  }
  resize(cols: number, rows: number): void {
    this.size = [cols, rows]
  }
  pause(): void {
    this.paused = true
  }
  resume(): void {
    this.paused = false
  }
  kill(): void {
    this.killed = true
  }
  /** The shell writes. */
  emit(data: string): void {
    for (const listener of this.dataListeners) listener(data)
  }
  exit(exitCode: number): void {
    for (const listener of this.exitListeners) listener({ exitCode })
  }
}

describe('the terminals', () => {
  let ptys: FakePty[]
  let sent: { id: string; data: string }[]
  let ended: { id: string; exitCode: number }[]
  let host: TerminalHost

  beforeEach(() => {
    vi.useFakeTimers()
    ptys = []
    sent = []
    ended = []
    host = new TerminalHost({
      onData: (id, data) => sent.push({ id, data }),
      onExit: (id, exitCode) => ended.push({ id, exitCode }),
      locale: () => 'en-US',
      spawn: ((file: string, _args: string[], options: FakePty['options']) => {
        const pty = new FakePty(file, options)
        ptys.push(pty)
        return pty as unknown as IPty
      }) as unknown as typeof import('node-pty').spawn
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('start a shell in the folder, the size of the screen', () => {
    const info = host.create('/projects/Paper', 120, 30)
    expect(info.id).toMatch(/^t\d+$/)
    expect(ptys[0].options.cwd).toBe('/projects/Paper')
    expect(ptys[0].size).toEqual([120, 30])
    expect(ptys[0].options.env['TERM']).toBe('xterm-256color')
    expect(host.create('/projects/Paper', 80, 24).id).not.toBe(info.id)
    expect(host.count).toBe(2)
  })

  it('send what the shell writes together, a moment later', () => {
    const { id } = host.create('/p', 80, 24)
    ptys[0].emit('PS ')
    ptys[0].emit('C:\\> ')
    expect(sent).toEqual([])
    vi.advanceTimersByTime(10)
    expect(sent).toEqual([{ id, data: 'PS C:\\> ' }])
    // A lot of it is sent at once.
    ptys[0].emit('x'.repeat(70_000))
    expect(sent).toHaveLength(2)
    expect(sent[1].data).toHaveLength(70_000)
  })

  it('make the shell wait while the window is behind, and go on when it has caught up', () => {
    const { id } = host.create('/p', 80, 24)
    for (let i = 0; i < 5; i++) ptys[0].emit('y'.repeat(100_000))
    expect(ptys[0].paused).toBe(true)
    host.shown(id, 350_000)
    expect(ptys[0].paused).toBe(true)
    host.shown(id, 100_000)
    expect(ptys[0].paused).toBe(false)
  })

  it('pass on keys and sizes, within limits', () => {
    const { id } = host.create('/p', 80, 24)
    host.write(id, 'ls\r')
    host.resize(id, 0, Number.NaN)
    expect(ptys[0].written).toEqual(['ls\r'])
    expect(ptys[0].size).toEqual([2, 24])
    host.write('t999', 'nobody')
    expect(ptys[0].written).toEqual(['ls\r'])
  })

  it('send the last of the output before saying that the shell ended', () => {
    const { id } = host.create('/p', 80, 24)
    ptys[0].emit('bye')
    ptys[0].exit(3)
    expect(sent).toEqual([{ id, data: 'bye' }])
    expect(ended).toEqual([{ id, exitCode: 3 }])
    expect(host.count).toBe(0)
  })

  it('end, one or all', () => {
    const a = host.create('/p', 80, 24)
    host.create('/p', 80, 24)
    host.kill(a.id)
    expect(ptys.map((p) => p.killed)).toEqual([true, false])
    host.write(a.id, 'ignored')
    expect(ptys[0].written).toEqual([])
    host.killAll()
    expect(ptys.map((p) => p.killed)).toEqual([true, true])
    expect(host.count).toBe(0)
  })

  it('are limited in number', () => {
    for (let i = 0; i < MAX_TERMINALS; i++) host.create('/p', 80, 24)
    expect(() => host.create('/p', 80, 24)).toThrow(/At most/)
  })
})
