// End-to-end test of an update on Windows: the installed app finds a newer
// version, downloads it (a damaged download is refused), and on "Restart now"
// quits, saving what was just typed, after which the installer puts the new
// version in place and starts it.
//
// THIS REPLACES THE UNDERLEAF INSTALLED FOR THE CURRENT USER with the build
// under test, so it runs only with UNDERLEAF_E2E_INSTALL_UPDATE=1, which CI
// sets on build machines that are thrown away afterwards. Do not run it on a
// computer where Underleaf is in use.
//
//   UNDERLEAF_E2E_INSTALL_UPDATE=1 UNDERLEAF_E2E_APP=<installed Underleaf.exe> UNDERLEAF_UPDATE_DIR=<folder> node tests/e2e/update.mjs
//
// UNDERLEAF_UPDATE_DIR holds the newer version: its installer and the
// latest.yml that electron-builder writes next to it, for example
//
//   npx electron-builder --win nsis --x64 --publish never -c.extraMetadata.version=99.0.0 -c.directories.output=dist/next

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { startUpdateServer } from '../fixtures/update-server.mjs'

if (process.platform !== 'win32') throw new Error('Only the Windows app installs updates itself.')
if (process.env.UNDERLEAF_E2E_INSTALL_UPDATE !== '1') {
  throw new Error('This test replaces the installed Underleaf (see the top of the file). Set UNDERLEAF_E2E_INSTALL_UPDATE=1 to run it.')
}
const appPath = process.env.UNDERLEAF_E2E_APP && path.resolve(process.env.UNDERLEAF_E2E_APP)
const updateDir = process.env.UNDERLEAF_UPDATE_DIR
if (!appPath || !updateDir) throw new Error('Set UNDERLEAF_E2E_APP and UNDERLEAF_UPDATE_DIR (see the top of this file).')
const exists = (p) => fs.stat(p).then(() => true, () => false)
// Only that copy installs updates itself (see updateMode in src/main/updateInfo.ts).
if (!(await exists(path.join(path.dirname(appPath), 'Uninstall Underleaf.exe')))) {
  throw new Error(`${appPath} is not an app that the installer installed.`)
}

const root = path.resolve(import.meta.dirname, '../..')
const shots = path.join(root, 'tests', 'e2e', 'output', 'update')
await fs.rm(shots, { recursive: true, force: true })
await fs.mkdir(shots, { recursive: true })
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'underleaf-update-'))
const latest = await fs.readFile(path.join(updateDir, 'latest.yml'), 'utf8')
const newVersion = /^version: (.+)$/m.exec(latest)?.[1]?.trim()
assert.ok(newVersion, 'latest.yml names a version')

const env = {
  ...process.env,
  UNDERLEAF_USER_DATA: path.join(tmp, 'user-data'),
  UNDERLEAF_LIBRARY: path.join(tmp, 'Library'),
  UNDERLEAF_CACHE: path.join(tmp, 'cache'),
  UNDERLEAF_TRASH_DIR: path.join(tmp, 'trash'),
  UNDERLEAF_TECTONIC: path.join(root, 'tests', 'fixtures', 'fake-tectonic.mjs'),
  // The downloaded installer goes to %LOCALAPPDATA%\underleaf-updater.
  LOCALAPPDATA: path.join(tmp, 'local')
}
delete env.ELECTRON_RUN_AS_NODE
const pending = path.join(tmp, 'local', 'underleaf-updater', 'pending')

/** The version written into an .exe, as x.y.z (ProductVersion has a fourth part). */
const fileVersion = (exe) =>
  execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${exe}').VersionInfo.FileVersion`], {
    encoding: 'utf8'
  }).trim()

/** Underleaf processes that run the given executable. */
const runningFrom = (exe) => {
  const out = execFileSync(
    'powershell',
    ['-NoProfile', '-Command', `@(Get-Process Underleaf -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${exe}' }).Count`],
    { encoding: 'utf8' }
  )
  return Number(out.trim())
}

async function until(check, what, timeout = 30_000) {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** The processes that an update involves, for when it gets stuck. */
const processes = () => {
  try {
    return execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'nderleaf' } | ForEach-Object { '{0} pid={1} parent={2} {3}' -f $_.Name, $_.ProcessId, $_.ParentProcessId, $_.CommandLine }"
      ],
      { encoding: 'utf8' }
    )
  } catch (err) {
    return String(err)
  }
}

// What happens when, with the app's own output (electron-updater's log, in
// tests) in between: an update involves several processes, and a failure on
// a build machine is understood from this or not at all.
const started = Date.now()
const log = (what) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${what}`)

// First a download that arrives damaged: its checksum does not match.
const server = await startUpdateServer({ dir: updateDir, damaged: true })
env.UNDERLEAF_UPDATE_URL = server.url
const app = await electron.launch({ executablePath: appPath, args: [], env })
// The app process itself. (Playwright reports the app closed only once its
// output is closed as well, which the installer, started by the app, keeps
// open until it is done.)
const child = app.process()
let exited = false
child.once('exit', (code) => {
  exited = true
  log(`the app quit (exit code ${code})`)
})
for (const stream of [child.stdout, child.stderr]) {
  stream?.on('data', (data) => {
    for (const line of String(data).split(/\r?\n/)) if (line.trim()) log(`  app: ${line}`)
  })
}
let win = null
let restarted = false
try {
  win = await app.firstWindow()
  const problems = []
  win.on('pageerror', (err) => problems.push(err.message))
  await win.waitForSelector('.dash-welcome')
  const oldVersion = await app.evaluate(({ app: a }) => a.getVersion())
  assert.equal(fileVersion(appPath), oldVersion)

  await win.click('.dash-welcome >> text=Blank Project')
  await win.fill('#prompt-input', 'Before the update')
  await win.click('.modal-footer >> text=Create')
  await win.waitForSelector('.ide .cm-content')

  // Menu > Check for Updates…
  await win.click('.toolbar-btn >> text=Menu')
  await win.click('.drawer-link >> text=Check for Updates…')
  const dialog = win.locator('.modal[aria-label="Updates"]')
  await dialog.locator('.update-panel[data-state="available"]').waitFor()
  log(`${oldVersion} finds ${newVersion}; downloading a damaged copy`)
  await dialog.locator('button:has-text("Download and install")').click()
  await dialog.locator('.update-panel[data-state="error"]').waitFor({ timeout: 120_000 })
  assert.match(await dialog.locator('.hint').innerText(), /damaged/)
  await win.screenshot({ path: path.join(shots, '01-damaged.png') })

  // Then the real thing, in the background: when it is there, a notice says
  // so. (It arrives slowly enough for the dialog to be closed by then.)
  log('refused; downloading the real one')
  await server.offer({ dir: updateDir, slow: true })
  await dialog.locator('button:has-text("Try again")').click()
  await dialog.locator('button:has-text("Download and install")').click()
  await dialog.locator('.modal-footer >> text=Close').click()
  const restartNow = win.locator('.toast:has-text("is ready to install") button:has-text("Restart now")')
  await restartNow.waitFor({ timeout: 300_000 })
  assert.ok((await fs.readdir(pending)).some((name) => name.endsWith('.exe')), 'the installer was downloaded')
  await win.screenshot({ path: path.join(shots, '02-ready.png') })
  assert.deepEqual(problems, [])

  // Typed right before "Restart now", sooner than the editor saves by itself.
  log('downloaded; typing, then Restart now')
  await win.click('.cm-content')
  await win.keyboard.press('Control+End')
  await win.keyboard.type('\nTyped just before the update.')
  await restartNow.click()
  await until(() => exited, 'the app to quit', 60_000).catch((err) => {
    log(`still running:\n${processes()}`)
    throw err
  })
  restarted = true

  // The installer replaces the app and starts the new version.
  await until(() => fileVersion(appPath) === newVersion, `version ${newVersion} to be installed`, 240_000)
  log(`${newVersion} installed`)
  await until(() => runningFrom(appPath) > 0, 'the new version to start', 60_000)
  log(`${newVersion} started`)
  const mainTex = path.join(tmp, 'Library', 'Before the update', 'main.tex')
  assert.match(await fs.readFile(mainTex, 'utf8'), /Typed just before the update\./, 'what was typed was saved')
  console.log(`Update test passed: ${oldVersion} -> ${newVersion} installed and started.`)
} catch (err) {
  log(`failed: ${err instanceof Error ? err.message : err}`)
  if (win && !exited) await win.screenshot({ path: path.join(shots, 'FAILED.png'), timeout: 10_000 }).catch(() => undefined)
  throw err
} finally {
  if (!restarted) {
    // Ended without quitting: a downloaded update is installed when the app
    // quits, and that is not for a test that went wrong.
    await fs.rm(pending, { recursive: true, force: true }).catch(() => undefined)
    if (!exited) child.kill()
  } else {
    // The new version, started by the installer.
    try {
      execFileSync('taskkill', ['/IM', 'Underleaf.exe', '/F'], { stdio: 'ignore' })
    } catch {
      /* it is not running */
    }
  }
  await server.close()
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined)
}
