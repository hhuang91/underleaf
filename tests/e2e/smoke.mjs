// End-to-end smoke test: launches the built app with Playwright, walks through
// the main workflows and saves screenshots to tests/e2e/output.
//
//   npm run build && npm run test:e2e
//
// It never touches real user data: settings, library and cache live in a
// temporary folder, and a fake TeX engine (tests/fixtures/fake-tectonic.mjs)
// stands in for Tectonic so no TeX installation or network is needed.
// Set UNDERLEAF_E2E_REAL_ENGINE=1 to compile with the real engine instead.
// UNDERLEAF_E2E_RUN=<name> keeps the screenshots in output/<name>, so that
// several runs do not overwrite each other's.
// UNDERLEAF_E2E_SLOWDOWN=<factor> slows the app's window down, to reproduce
// failures that only show on a slow or busy machine.

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { startFakeLlm } from '../fixtures/fake-llm.mjs'
import { startUpdateServer } from '../fixtures/update-server.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const run = process.env.UNDERLEAF_E2E_RUN ?? ''
// The folder is emptied below, so only a plain name inside output/ is accepted.
if (run && !/^[\w-]+$/.test(run)) throw new Error('UNDERLEAF_E2E_RUN must be a simple name (letters, digits, "-", "_")')
const shots = path.join(root, 'tests', 'e2e', 'output', run)
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'underleaf-e2e-'))
const library = path.join(tmp, 'Library')
const realEngine = process.env.UNDERLEAF_E2E_REAL_ENGINE === '1'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

await fs.rm(shots, { recursive: true, force: true })
await fs.mkdir(shots, { recursive: true })

const env = {
  ...process.env,
  UNDERLEAF_USER_DATA: path.join(tmp, 'user-data'),
  UNDERLEAF_LIBRARY: library,
  UNDERLEAF_CACHE: path.join(tmp, 'cache')
}
if (!realEngine) env.UNDERLEAF_TECTONIC = path.join(root, 'tests', 'fixtures', 'fake-tectonic.mjs')
// Deleted items are collected in a folder of the temp dir rather than in the
// system recycle bin. Set UNDERLEAF_E2E_REAL_TRASH=1 to use the real one.
const trashDir = process.env.UNDERLEAF_E2E_REAL_TRASH === '1' ? null : path.join(tmp, 'trash')
if (trashDir) env.UNDERLEAF_TRASH_DIR = trashDir
delete env.ELECTRON_RUN_AS_NODE
// A stand-in for a model server (tests/fixtures/fake-llm.mjs). The app looks
// for servers on this computer only there, not at the usual ports, where a
// real one may be running.
const llm = await startFakeLlm()
env.UNDERLEAF_ASSISTANT_PROBES = `Test server=${llm.port}`
// A stand-in for the releases on GitHub (tests/fixtures/update-server.mjs),
// offering a version newer than any real one.
const updates = await startUpdateServer({ version: '99.0.0' })
env.UNDERLEAF_UPDATE_URL = updates.url

// UNDERLEAF_E2E_APP=<path to a packaged executable> tests a packaged build
// (for example dist/win-unpacked/Underleaf.exe) instead of the working tree.
const packaged = process.env.UNDERLEAF_E2E_APP
const app = await electron.launch(
  packaged ? { executablePath: path.resolve(packaged), args: [], env } : { args: [root], env }
)
const problems = []
let step = 0
let lastShot = 'none yet'

// A step that waits for something that never comes would hang the test for
// good: a system prompt that blocks the app (macOS asking whether it may use
// a Keychain entry, say) leaves even the clean-up waiting. Give up after a
// while, saying where, and end the app.
const watchdog = setTimeout(
  () => {
    console.error(`The walk-through got stuck after screenshot ${step} (${lastShot}); the app is ended.`)
    app.process().kill('SIGKILL')
    process.exit(1)
  },
  (Number(process.env.UNDERLEAF_E2E_SLOWDOWN ?? 0) > 1 ? 45 : 15) * 60_000
)

async function shot(win, name) {
  step++
  await win.waitForTimeout(350) // let dialogs and menus finish their entrance animation
  await win.screenshot({ path: path.join(shots, `${String(step).padStart(2, '0')}-${name}.png`) })
  lastShot = name
}

/** Replaces native dialogs in the main process with canned answers. */
async function stubDialogs(answers) {
  await app.evaluate(({ dialog }, a) => {
    if (a.save !== undefined) dialog.showSaveDialog = async () => ({ canceled: a.save === null, filePath: a.save ?? '' })
    if (a.open !== undefined) {
      dialog.showOpenDialog = async () => ({ canceled: a.open === null, filePaths: a.open ? [a.open] : [] })
    }
  }, answers)
}

const compileTimeout = realEngine ? 600_000 : 30_000

async function waitForPdf(win) {
  await win.waitForSelector('.pdf-container:not(.pending) .page[data-loaded="true"]', { timeout: compileTimeout })
  await win.waitForFunction(() => !document.querySelector('.split-main')?.textContent?.includes('Compiling'), null, {
    timeout: compileTimeout
  })
}

/**
 * Waits until the editor shows the main document. The editor only renders the
 * lines around the part that is scrolled into view, so this must not look for
 * one particular line such as the first.
 */
async function waitForMainTex(win) {
  await win.waitForFunction(() => {
    const selected = document.querySelector('.tree-item.selected')?.textContent ?? ''
    const text = document.querySelector('.cm-content')?.textContent ?? ''
    return selected.includes('main.tex') && /\\(documentclass|begin|end|section|item)\b/.test(text)
  })
}

/** Polls a condition that lives outside the page (usually a file on disk). */
async function until(check, what, timeout = 15_000) {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const exists = (p) => fs.stat(p).then(() => true, () => false)

/** What is in a project folder, apart from the repository that holds its versions. */
const filesIn = async (dir) => (await fs.readdir(dir)).filter((name) => name !== '.git').sort()

/**
 * Waits until the editor has nothing left to write. It saves a moment after
 * the last key, and the indicator takes a moment to say so, so "Saved" only
 * counts once it has stayed for longer than that.
 */
async function waitForSaved(win) {
  const saved = () => document.querySelector('.save-indicator')?.textContent?.includes('Saved') === true
  for (;;) {
    await win.waitForFunction(saved)
    await win.waitForTimeout(700)
    if (await win.evaluate(saved)) return
  }
}

try {
  const win = await app.firstWindow()
  win.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console: ${msg.text()}`)
  })
  win.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`))

  // UNDERLEAF_E2E_SLOWDOWN=<factor> makes the app's window that many times
  // slower than this script. That brings out steps which act before the app
  // is ready for them, the way a slow or busy machine does.
  const slowdown = Number(process.env.UNDERLEAF_E2E_SLOWDOWN ?? 0)
  if (slowdown > 1) {
    const cdp = await win.context().newCDPSession(win)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slowdown })
  }

  // ---------------------------------------------------- empty dashboard
  await win.waitForSelector('.dash-welcome')
  await shot(win, 'dashboard-empty')

  // ------------------------------------ licences are installed with the app
  const about = await app.evaluate(({ app: a, Menu }) => ({
    help: (Menu.getApplicationMenu()?.items.find((item) => item.role === 'help')?.submenu?.items ?? []).map(
      (item) => item.label
    ),
    resources: a.isPackaged ? process.resourcesPath : `${a.getAppPath()}/resources`,
    isPackaged: a.isPackaged,
    version: a.getVersion(),
    electron: process.versions.electron
  }))
  assert.ok(about.help.includes('Open-Source Licenses'), 'the Help menu offers the licences')
  assert.match(await fs.readFile(path.join(about.resources, 'THIRD_PARTY_LICENSES.txt'), 'utf8'), /^react \d+\./m)
  if (about.isPackaged) {
    assert.match(await fs.readFile(path.join(about.resources, 'LICENSE.txt'), 'utf8'), /Apache License\s+Version 2\.0/)
    assert.match(await fs.readFile(path.join(about.resources, 'NOTICE.txt'), 'utf8'), /^Underleaf\r?\n/)
  }
  // The menu item hands that file to the system's viewer (replaced here, so
  // that the test does not leave a text editor open).
  const opened = await app.evaluate(async ({ Menu, shell }) => {
    const original = shell.openPath
    let target = null
    shell.openPath = async (file) => {
      target = file
      return ''
    }
    try {
      const help = Menu.getApplicationMenu()?.items.find((item) => item.role === 'help')
      help?.submenu?.items.find((item) => item.label === 'Open-Source Licenses')?.click()
      for (let i = 0; i < 50 && target === null; i++) await new Promise((resolve) => setTimeout(resolve, 100))
    } finally {
      shell.openPath = original
    }
    return target
  })
  assert.equal(path.resolve(opened ?? ''), path.resolve(about.resources, 'THIRD_PARTY_LICENSES.txt'))

  // --------------------------------------------- create example project
  await win.click('.dash-welcome >> text=Example Project')
  await win.fill('#prompt-input', 'Demo Paper')
  await shot(win, 'new-project-dialog')
  await win.click('.modal-footer >> text=Create')

  await win.waitForSelector('.ide .cm-content')
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('\\documentclass'))
  await waitForPdf(win)
  assert.equal(await win.locator('.tree-item').count() >= 3, true, 'file tree lists the project files')
  assert.match(await win.locator('.tree-item.selected').innerText(), /main\.tex/)
  assert.equal(await win.locator('.outline-item').count() >= 5, true, 'outline lists the sections')
  await shot(win, 'editor')

  const projectDir = path.join(library, 'Demo Paper')
  assert.deepEqual(await filesIn(projectDir), ['figures', 'main.tex', 'references.bib'])

  // ------------------------------------------------ typing is auto-saved
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type('\n% typed by the smoke test')
  const onDisk = async (file) => fs.readFile(path.join(projectDir, file), 'utf8').catch(() => '')
  await until(async () => (await onDisk('main.tex')).includes('% typed by the smoke test'), 'the typed text to be saved')

  // -------------------------------- autocomplete and \begin ... \end help
  await win.keyboard.type('\n\\begin{itemize}')
  await win.keyboard.press('Escape')
  await win.keyboard.press('Enter')
  await win.keyboard.type('first item')
  await until(
    async () => /\\begin\{itemize\}\n\s+\\item first item\n\\end\{itemize\}/.test(await onDisk('main.tex')),
    '\\end and \\item to be inserted, and the result to be saved'
  )

  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type('\n\\sec')
  await win.waitForSelector('.cm-tooltip-autocomplete')
  await shot(win, 'autocomplete')
  await win.keyboard.press('Escape')
  for (let i = 0; i < 5; i++) await win.keyboard.press('Backspace')
  // Let the editor write its own changes first: unsaved local edits
  // deliberately take precedence over a change made on disk.
  await waitForSaved(win)

  // ---------------------- an external edit shows up, then fails to compile
  const original = await fs.readFile(path.join(projectDir, 'main.tex'), 'utf8')
  assert.doesNotMatch(original, /\\sec\b/)
  // CodeMirror only renders the lines in view; look at the top of the file.
  await win.keyboard.press(`${mod}+Home`)
  const broken = original.replace('\\section{Introduction}', '\\section{Introduction}\nThis line has a \\badcommand in it.')
  assert.notEqual(broken, original)
  await fs.writeFile(path.join(projectDir, 'main.tex'), broken)
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('\\badcommand'), null, {
    timeout: 10_000
  })

  await win.click('.split-main')
  await win.waitForSelector('.pdf-tool .badge.error', { timeout: compileTimeout })
  await win.click('.pdf-tool:has(.badge)')
  await win.waitForSelector('.log-entry.error')
  assert.match(await win.locator('.log-entry.error .log-entry-title').first().innerText(), /Undefined control sequence/)
  await shot(win, 'logs')

  // Clicking the location jumps to the offending line and marks it.
  await win.click('.log-entry.error .log-entry-link')
  await win.waitForFunction(() => document.querySelector('.cm-activeLine')?.textContent?.includes('\\badcommand'))
  assert.equal(await win.locator('.cm-log-marker.error').count() >= 1, true, 'gutter marker for the error')
  await win.click('.pdf-tool:has(.badge)') // back to the PDF
  await shot(win, 'error-in-editor')

  // ------------------------------------------------- fix it and recompile
  await fs.writeFile(path.join(projectDir, 'main.tex'), original)
  await win.waitForFunction(() => !document.querySelector('.cm-content')?.textContent?.includes('\\badcommand'))
  await win.keyboard.press(`${mod}+Enter`)
  await win.waitForFunction(() => !document.querySelector('.pdf-tool .badge.error'), null, { timeout: compileTimeout })
  await waitForPdf(win)

  // ---------- the file changes on disk while there are unsaved edits
  // Another program (one run in the terminal, say) writes the file a moment
  // after something was typed, before the editor saves it. Nothing is written
  // over its changes; the user chooses which version to keep.
  const typeThenChangeOnDisk = async (typed, written) => {
    await win.click('.cm-content')
    await win.keyboard.press(`${mod}+End`)
    await win.keyboard.type(`\n% ${typed}`)
    await fs.writeFile(path.join(projectDir, 'main.tex'), `${original}% ${written}\n`)
    await win.waitForSelector('.conflict-notice', { timeout: 10_000 })
  }
  await typeThenChangeOnDisk('typed while another program wrote the file', 'written by another program')
  assert.match(await onDisk('main.tex'), /written by another program/)
  assert.doesNotMatch(await onDisk('main.tex'), /typed while another program/)
  // The two versions side by side ...
  await win.click('.conflict-notice >> text=Compare')
  await win.waitForSelector('.conflict-diff .cm-deletedChunk, .conflict-diff .cm-changedLine')
  await shot(win, 'conflict')
  // ... and keep mine: it is written, and the other one is kept in History.
  await win.click('.modal-footer >> text=Keep mine')
  await win.waitForFunction(() => !document.querySelector('.conflict-notice'))
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.toast')].some((t) => t.textContent?.includes('The other one is in History'))
  )
  assert.match(await onDisk('main.tex'), /typed while another program/)
  assert.doesNotMatch(await onDisk('main.tex'), /written by another program/)
  // Once more, taking the version on disk this time. Undo brings mine back.
  await typeThenChangeOnDisk('typed a second time', 'written by another program, again')
  await win.click('.conflict-notice >> text=Use the version on disk')
  await win.waitForFunction(() => !document.querySelector('.conflict-notice'))
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('written by another program, again'))
  assert.match(await onDisk('main.tex'), /written by another program, again/)
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+z`)
  await until(async () => /typed a second time/.test(await onDisk('main.tex')), 'the undone edits to be saved')
  // Back to how the file was.
  await waitForSaved(win)
  await fs.writeFile(path.join(projectDir, 'main.tex'), original)
  await win.waitForFunction(() => !document.querySelector('.cm-content')?.textContent?.includes('typed a second time'))
  // The steps below look at the top of the file (only the lines in view are rendered).
  await win.keyboard.press(`${mod}+Home`)

  // ------------------------------- a missing file: one error, with advice
  await fs.writeFile(
    path.join(projectDir, 'main.tex'),
    original.replace('\\maketitle', '\\maketitle\n\\input{sections/does-not-exist}')
  )
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('does-not-exist'), null, {
    timeout: 10_000
  })
  await win.click('.split-main')
  await win.waitForSelector('.pdf-tool .badge.error', { timeout: compileTimeout })
  // Without a PDF the logs open by themselves; otherwise open them.
  if ((await win.locator('.logs-pane').count()) === 0) await win.click('.pdf-tool:has(.badge)')
  await win.waitForSelector('.log-entry-hint')
  assert.equal(await win.locator('.log-entry.error').count(), 1, 'one error, not the cascade that follows it')
  assert.match(await win.locator('.log-entry.error .log-entry-title').innerText(), /does-not-exist\.tex' not found/)
  assert.match(await win.locator('.log-entry-hint').innerText(), /name and the location of the file/)
  await shot(win, 'missing-file-advice')
  await fs.writeFile(path.join(projectDir, 'main.tex'), original)
  await win.waitForFunction(() => !document.querySelector('.cm-content')?.textContent?.includes('does-not-exist'))
  await win.keyboard.press(`${mod}+Enter`)
  await win.waitForFunction(() => !document.querySelector('.pdf-tool .badge.error'), null, { timeout: compileTimeout })
  if ((await win.locator('.logs-pane').count()) > 0) await win.click('.pdf-tool[title="Logs and output files"]')
  await waitForPdf(win)

  // ------------- an error in another file: its log entry leads to the line
  const chapter = Array.from({ length: 200 }, (_, i) => `Line ${i + 1} of the chapter.`)
  chapter[149] = 'Line 150 has a \\badcommand in it.'
  await fs.writeFile(path.join(projectDir, 'chapter.tex'), `${chapter.join('\n')}\n`)
  await fs.writeFile(path.join(projectDir, 'main.tex'), original.replace('\\maketitle', '\\maketitle\n\\input{chapter}'))
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('\\input{chapter}'), null, {
    timeout: 10_000
  })
  await win.click('.split-main')
  await win.waitForSelector('.pdf-tool .badge.error', { timeout: compileTimeout })
  if ((await win.locator('.logs-pane').count()) === 0) await win.click('.pdf-tool:has(.badge)')
  await win.click('.log-entry.error .log-entry-link')
  // The file opens with that line in view, not at its top.
  await win.waitForFunction(() => {
    const scroller = document.querySelector('.cm-scroller')?.getBoundingClientRect()
    const line = document.querySelector('.cm-activeLine')
    const box = line?.getBoundingClientRect()
    if (!scroller || !line || !box || !line.textContent?.includes('Line 150')) return false
    return box.top >= scroller.top && box.bottom <= scroller.bottom
  })
  assert.match(await win.locator('.tree-item.selected').innerText(), /chapter\.tex/)
  await win.click('.tree-item >> text=main.tex')
  await waitForMainTex(win)
  await fs.writeFile(path.join(projectDir, 'main.tex'), original)
  await fs.rm(path.join(projectDir, 'chapter.tex'))
  await win.waitForFunction(
    () => ![...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('chapter.tex')),
    null,
    { timeout: 10_000 }
  )
  await win.waitForFunction(() => !document.querySelector('.cm-content')?.textContent?.includes('\\input{chapter}'))
  await win.click('.split-main')
  await win.waitForFunction(() => !document.querySelector('.pdf-tool .badge.error'), null, { timeout: compileTimeout })
  if ((await win.locator('.logs-pane').count()) > 0) await win.click('.pdf-tool[title="Logs and output files"]')
  await waitForPdf(win)

  // ------------------------------------------------------------- SyncTeX
  // source -> PDF: put the cursor in a paragraph and press the arrow button.
  await win.click('.cm-line:has-text("Everything in this project")')
  await win.click('.sync-buttons button >> nth=0')
  const mark = await win.waitForSelector('.pdf-sync-highlight')
  const markBox = await mark.boundingBox()
  await shot(win, 'synctex')

  // PDF -> source: double-click the highlighted spot and land in that paragraph again.
  await win.keyboard.press(`${mod}+Home`)
  await win.mouse.dblclick(markBox.x + markBox.width / 3, markBox.y + markBox.height / 2)
  await win.waitForFunction(() =>
    /Everything in this project|compiled locally|you want to work online|upload it to Overleaf/.test(
      document.querySelector('.cm-activeLine')?.textContent ?? ''
    )
  )

  // ------------------------------------------------------------ terminal
  // A shell (PowerShell, or the user's shell on macOS) in the project's folder,
  // under the editor. What is written to its screen is read from the page.
  const terminalText = () =>
    win.evaluate(() => document.querySelector('.terminal-view:not(.hidden) .xterm-rows')?.textContent ?? '')
  const untilTerminalShows = (text, what) =>
    win.waitForFunction(
      (t) => (document.querySelector('.terminal-view:not(.hidden) .xterm-rows')?.textContent ?? '').includes(t),
      text,
      { timeout: 30_000 }
    ).catch(async (err) => {
      throw new Error(`${what}: ${err.message}\nThe terminal shows: ${await terminalText()}`)
    })
  // Its prompt: PowerShell's ends in ">", zsh's in "%", bash's in "$".
  const untilPrompt = (what) =>
    win.waitForFunction(
      () => /[>$%#]$/.test((document.querySelector('.terminal-view:not(.hidden) .xterm-rows')?.textContent ?? '').trimEnd()),
      null,
      { timeout: 30_000 }
    ).catch(async (err) => {
      throw new Error(`${what}: ${err.message}\nThe terminal shows: ${await terminalText()}`)
    })
  await win.click('.editor-toolbar button[aria-label="Terminal"]')
  await win.waitForSelector('.terminal-panel .terminal-tab.active')
  await untilPrompt('the shell to start')
  // $((6*7)) is 42 in PowerShell as in zsh and bash; the command line itself does not say 42.
  await win.keyboard.type('echo terminal-ok-$((6*7))')
  await win.keyboard.press('Enter')
  await untilTerminalShows('terminal-ok-42', 'the command to run')
  // What a program writes in the folder shows up in the project.
  await win.keyboard.type('echo from-the-terminal > made-in-terminal.txt')
  await win.keyboard.press('Enter')
  await win.waitForSelector('.tree-item:has-text("made-in-terminal.txt")', { timeout: 15_000 })
  await shot(win, 'terminal')
  if (process.platform !== 'darwin') {
    // Pasted once (the Edit menu would paste a second time if it were let).
    await app.evaluate(({ clipboard }) => clipboard.writeText('echo pasted-once'))
    await win.keyboard.press('Control+V')
    await win.keyboard.press('Enter')
    await untilTerminalShows('pasted-once', 'the pasted command to run')
    assert.doesNotMatch(await terminalText(), /pasted-onceecho/)
  }
  // Ctrl+` hides it and gives the editor the keys back; again, and it is there as it was.
  await win.keyboard.press('Control+Backquote')
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.terminal-panel')).display === 'none')
  await win.keyboard.press('Control+Backquote')
  await untilTerminalShows('terminal-ok-42', 'the terminal to keep what it showed')
  // With only the PDF on screen, Ctrl+` brings back the editor's column, which the terminal is in.
  await win.click('.toolbar-btn >> text=Layout')
  await win.click('.dropdown-item >> text=PDF only')
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.ide-editor')).display === 'none')
  await win.keyboard.press('Control+Backquote')
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.ide-editor')).display !== 'none')
  await untilTerminalShows('terminal-ok-42', 'the terminal to be back with the editor')
  await win.waitForFunction(() => document.activeElement?.closest('.terminal-panel') != null)
  await waitForPdf(win)
  // A second one; "exit" ends it, and its tab goes. (A command first: "exit"
  // ends the shell with the last one's status, which could otherwise be that of
  // something in the machine's shell profile.)
  await win.click('.terminal-tabs button[aria-label="New terminal"]')
  await win.waitForFunction(() => document.querySelectorAll('.terminal-tab').length === 2)
  await untilPrompt('the second shell to start')
  await win.keyboard.type('echo second-$((1+1))')
  await win.keyboard.press('Enter')
  await untilTerminalShows('second-2', 'the second shell to run a command')
  // It ends by itself a little later, while the user is in the editor: the
  // keyboard stays there (and does not go to the other terminal).
  await win.keyboard.type('sleep 3; exit')
  await win.keyboard.press('Enter')
  await win.click('.cm-content')
  await win.waitForFunction(() => document.querySelectorAll('.terminal-tab').length === 1, null, { timeout: 15_000 })
  await win.waitForTimeout(300)
  assert.equal(await win.evaluate(() => document.activeElement?.closest('.cm-editor') != null), true, 'the editor keeps the keyboard')
  // Its folder cannot be renamed while a terminal is open in it.
  await win.click('.project-name')
  await win.fill('.project-name-input', 'Renamed While Busy')
  await win.keyboard.press('Enter')
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.toast.error')].some((t) => t.textContent?.includes('Close the terminals first'))
  )
  assert.equal(await exists(path.join(library, 'Renamed While Busy')), false)
  await win.click('.toast.error:has-text("Close the terminals first") button[aria-label="Dismiss"]')
  // Leaving the project asks first: the terminal would end with it.
  await win.click('.toolbar-btn[title="Back to your projects"]')
  await win.waitForSelector('.modal[aria-label="Close the terminals?"]')
  await win.click('.modal-footer >> text=Cancel')
  await win.waitForSelector('.ide .terminal-panel')
  await win.click('.terminal-tab.active button[aria-label^="Close"]')
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.terminal-panel')).display === 'none')
  await fs.rm(path.join(projectDir, 'made-in-terminal.txt'), { force: true })
  await win.waitForFunction(() => ![...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('made-in-terminal')))

  // ------------------------------------------------- new file, other files
  await win.click('.tree-toolbar button[title="New file"]')
  await win.fill('#prompt-input', 'notes.tex')
  await win.click('.modal-footer >> text=Create')
  // The new file opens with the cursor in it: typing needs no click. (Wait for
  // that, not just for the file to be listed, or the first key is typed while
  // the dialog still has the focus.)
  await win.waitForFunction(
    () =>
      document.querySelector('.tree-item.selected')?.textContent?.includes('notes.tex') &&
      !document.querySelector('.modal') &&
      document.querySelector('.cm-content')?.contains(document.activeElement)
  )
  await win.keyboard.type('Some notes')
  await until(async () => (await onDisk('notes.tex')) !== '', 'the new file to be saved')
  await waitForSaved(win)
  assert.equal(await onDisk('notes.tex'), 'Some notes')

  // Formatting tools that do not fit next to the others sit in a "More" menu.
  const visibleTools = await win.locator('.toolbar-item').evaluateAll(
    (items) => items.filter((item) => item.offsetTop === items[0].offsetTop).length
  )
  assert.equal(visibleTools < 11, true, 'at this window size some tools overflow')
  await win.click('.editor-toolbar button[title="More"]')
  assert.equal(await win.locator('.dropdown-item').count(), 11 - visibleTools, 'the menu lists exactly the hidden tools')
  await shot(win, 'toolbar-more')
  await win.click('.dropdown-item >> text=Numbered list')
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('\\begin{enumerate}'))
  await win.keyboard.press(`${mod}+z`)
  await win.waitForFunction(() => !document.querySelector('.cm-content')?.textContent?.includes('\\begin{enumerate}'))
  await waitForSaved(win)
  assert.equal(await onDisk('notes.tex'), 'Some notes')

  // Rename through the context menu, then find-and-replace in the editor. It
  // is renamed while another program's change to it waits for the user's
  // choice, which goes with the file.
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type(', typed')
  await fs.writeFile(path.join(projectDir, 'notes.tex'), 'Some notes, changed outside')
  await win.waitForSelector('.conflict-notice', { timeout: 10_000 })
  await win.click('.tree-item >> text=notes.tex', { button: 'right' })
  await shot(win, 'context-menu')
  await win.click('.dropdown-item >> text=Rename')
  await win.fill('.tree-rename', 'todo.tex')
  await win.keyboard.press('Enter')
  await win.waitForFunction(() => [...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('todo.tex')))
  await win.waitForFunction(() => document.querySelector('.conflict-notice strong')?.textContent === 'todo.tex')
  await win.click('.conflict-notice >> text=Use the version on disk')
  await win.waitForFunction(() => !document.querySelector('.conflict-notice'))
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent === 'Some notes, changed outside')
  // Back to what it was.
  await fs.writeFile(path.join(projectDir, 'todo.tex'), 'Some notes')
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent === 'Some notes', null, { timeout: 10_000 })
  assert.deepEqual(await filesIn(projectDir), ['figures', 'main.tex', 'references.bib', 'todo.tex'])
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+f`)
  await win.waitForSelector('.cm-search')
  await win.keyboard.type('notes')
  await shot(win, 'search')
  await win.keyboard.press('Escape')

  // ------------------------------------ a save that fails loses nothing
  const todo = path.join(projectDir, 'todo.tex')
  await fs.chmod(todo, 0o444) // read-only: writing it fails
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type(' that must not get lost')
  await win.waitForSelector('.save-indicator.error', { timeout: 20_000 })
  assert.equal(await fs.readFile(todo, 'utf8'), 'Some notes')
  // Opening another file is refused: the text exists nowhere but in the editor.
  await win.click('.tree-item >> text=main.tex')
  await win.waitForFunction(
    () => [...document.querySelectorAll('.toast.error')].some((t) => t.textContent?.includes('stays open')),
    null,
    { timeout: 20_000 }
  )
  assert.match(await win.locator('.tree-item.selected').innerText(), /todo\.tex/)
  assert.equal(
    await win.evaluate(() => document.querySelector('.cm-content')?.textContent?.includes('that must not get lost')),
    true
  )
  await shot(win, 'save-failed')
  // As soon as the file can be written again it is saved, without further action.
  await fs.chmod(todo, 0o666)
  await win.waitForFunction(() => document.querySelector('.save-indicator')?.textContent?.includes('Saved'), null, {
    timeout: 20_000
  })
  assert.equal(await fs.readFile(todo, 'utf8'), 'Some notes that must not get lost')

  // -------------------- a file in a legacy encoding is not rewritten unasked
  const legacy = path.join(projectDir, 'legacy.tex')
  await fs.writeFile(legacy, Buffer.from([0x63, 0x61, 0x66, 0xe9])) // "café" in Latin-1
  await win.waitForFunction(
    () => [...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('legacy.tex')),
    null,
    { timeout: 10_000 }
  )
  await win.click('.tree-item >> text=legacy.tex')
  await win.waitForSelector('.editor-notice >> text=Convert to UTF-8 and edit')
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('café'))
  await win.click('.cm-content')
  await win.keyboard.type('typed into a protected file')
  await win.waitForTimeout(1200)
  assert.deepEqual([...(await fs.readFile(legacy))], [0x63, 0x61, 0x66, 0xe9], 'the bytes on disk are untouched')
  assert.equal(await win.evaluate(() => document.querySelector('.cm-content')?.textContent?.includes('typed into')), false)
  await shot(win, 'legacy-encoding')
  await win.click('.editor-notice >> text=Convert to UTF-8 and edit')
  await until(async () => (await fs.readFile(legacy, 'utf8')) === 'café', 'the file to be saved as UTF-8')
  assert.equal(await win.locator('.editor-notice').count(), 0)
  // The open file can be deleted like any other.
  await win.click('.tree-toolbar button[title="Delete"]')
  await win.click('.modal-footer >> text=Delete')
  await until(async () => !(await exists(legacy)), 'legacy.tex to be deleted')
  await win.waitForSelector('text=No file selected')
  await win.click('.tree-item >> text=todo.tex')
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('Some notes'))

  // Upload a file from disk into the selected folder.
  const extra = path.join(tmp, 'extra-figure.png')
  await fs.copyFile(path.join(projectDir, 'figures', 'wave.png'), extra)
  await stubDialogs({ open: extra })
  await win.click('.tree-item >> text=figures')
  await win.click('.tree-toolbar button[title="Upload files"]')
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('extra-figure.png'))
  )
  assert.deepEqual((await fs.readdir(path.join(projectDir, 'figures'))).sort(), ['extra-figure.png', 'wave.png'])

  await win.click('.tree-item >> text=wave.png')
  await win.waitForSelector('.preview img')
  await shot(win, 'image-preview')
  await win.click('.tree-item >> text=references.bib')
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('@book'))
  await win.click('.tree-item >> text=main.tex')
  await waitForMainTex(win)

  // ------------------------------------------------------------ the menu
  await win.click('.toolbar-btn >> text=Menu')
  await win.waitForSelector('.drawer')
  await shot(win, 'menu')
  await win.click('.drawer-link >> text=Word Count')
  await win.waitForSelector('.word-count')
  assert.equal(Number((await win.locator('.word-count dd').first().innerText()).replace(/\D/g, '')) > 100, true)
  await win.click('.modal-footer >> text=Close')
  await win.selectOption('.menu-row:has-text("Overall theme") select', 'light')
  await win.selectOption('.menu-row:has-text("Editor theme") select', 'dracula')
  await win.click('.drawer-header .icon-btn')
  await shot(win, 'light-chrome-dark-editor')

  // Spell check is on for prose, off for commands.
  assert.equal(await win.getAttribute('.cm-content', 'spellcheck'), 'true')
  assert.equal(await win.locator('.cm-content [spellcheck="false"]').count() > 5, true, 'commands are excluded')

  // Vim key bindings are loaded on demand: "dd" in normal mode deletes a line.
  await win.click('.toolbar-btn >> text=Menu')
  await win.selectOption('.menu-row:has-text("Keybindings") select', 'vim')
  await win.selectOption('.menu-row:has-text("Overall theme") select', 'default')
  await win.selectOption('.menu-row:has-text("Editor theme") select', 'textmate')
  await win.click('.drawer-header .icon-btn')
  await win.waitForSelector('.cm-fat-cursor')
  await win.click('.cm-line:has-text("\\\\maketitle")')
  const beforeVim = await win.locator('.cm-lineNumbers .cm-gutterElement').count()
  await win.keyboard.type('dd')
  await win.waitForFunction(() => !document.querySelector('.cm-content')?.textContent?.includes('\\maketitle'))
  await win.keyboard.type('u') // undo
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('\\maketitle'))
  assert.equal(await win.locator('.cm-lineNumbers .cm-gutterElement').count(), beforeVim)
  await win.click('.toolbar-btn >> text=Menu')
  await win.selectOption('.menu-row:has-text("Keybindings") select', 'default')
  await win.click('.drawer-header .icon-btn')
  await win.waitForFunction(() => !document.querySelector('.cm-fat-cursor'))
  await waitForSaved(win)

  // ---------------------------------------------------- writing assistant
  // Off until it is turned on: nothing has been sent to any server so far.
  assert.equal(llm.requests.length, 0, 'no request before the assistant is turned on')
  assert.equal(await win.locator('.assistant-btn').count(), 0)
  await win.click('.toolbar-btn >> text=Menu')
  await win.click('.menu-row:has-text("Writing assistant") button')
  await win.waitForSelector('.assistant-settings')
  // Turned on with no address yet, it looks for a server on this computer and
  // takes the first one with a model (embedding models are not offered).
  await win.click('.assistant-settings .settings-toggle')
  await win.waitForFunction((url) => document.querySelector('#assistant-url')?.value === url, llm.url)
  await win.waitForFunction(() => document.querySelector('#assistant-model')?.value === 'fake-writer')
  assert.match(await win.locator('.assistant-found').innerText(), /Test server/)
  await win.click('.assistant-settings button:has-text("Test the connection")')
  await win.waitForSelector('.assistant-check.ok')
  assert.match(await win.locator('.assistant-check').innerText(), /fake-writer answered in/)
  // A server that wants an API key gets it; the key is not kept with the settings.
  llm.state.key = 'e2e-secret-key'
  await win.fill('#assistant-key', 'e2e-secret-key')
  await win.keyboard.press('Enter')
  await win.waitForSelector('.assistant-key-remove')
  await win.click('.assistant-settings button:has-text("Test the connection")')
  await win.waitForSelector('.assistant-check.ok')
  assert.equal(llm.requests.at(-1).headers.authorization, 'Bearer e2e-secret-key')
  // The key belongs to that server: with another address (here the same
  // server under another name) it is not sent.
  await win.fill('#assistant-url', `http://localhost:${llm.port}/v1`)
  await win.keyboard.press('Enter')
  await win.waitForSelector('text=It is not sent to this server.')
  await win.click('.assistant-settings button:has-text("Test the connection")')
  await win.waitForSelector('.assistant-check.failed')
  assert.equal(
    llm.requests.filter((r) => r.headers.host?.startsWith('localhost') && r.headers.authorization).length,
    0,
    'the key is not sent to another address'
  )
  await win.fill('#assistant-url', llm.url)
  await win.keyboard.press('Enter')
  await win.waitForFunction(() => !document.body.textContent?.includes('It is not sent to this server.'))
  await win.click('.assistant-settings button:has-text("Test the connection")')
  await win.waitForSelector('.assistant-check.ok')
  const userData = path.join(tmp, 'user-data')
  await until(async () => (await fs.readFile(path.join(userData, 'settings.json'), 'utf8')).includes(llm.url), 'the address to be saved')
  assert.equal((await fs.readFile(path.join(userData, 'settings.json'), 'utf8')).includes('e2e-secret-key'), false)
  assert.equal((await fs.readFile(path.join(userData, 'assistant-key.json'), 'utf8')).includes('e2e-secret-key'), false, 'the key is stored encrypted')
  await shot(win, 'assistant-settings')
  await win.click('.modal-footer >> text=Done')
  await win.click('.drawer-header .icon-btn')
  await win.waitForSelector('.assistant-btn')

  // A pause after typing brings a suggestion, in grey after the cursor; Tab takes it.
  const suggestion = () => document.querySelector('.cm-suggestion')?.textContent ?? null
  const editorText = () => document.querySelector('.cm-content')?.textContent ?? ''
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type('\nOur method is')
  await win.waitForFunction(suggestion)
  assert.equal(await win.evaluate(suggestion), ' faster than every method before it.')
  // The cursor is shown in front of the word being typed, which the request names.
  const asked = llm.chats().at(-1).body
  assert.match(asked.messages.at(-1).content, /Our method <CURSOR>[\s\S]*the writer has typed "is" so far/)
  await shot(win, 'suggestion')
  await win.keyboard.press('Tab')
  await win.waitForFunction(() => !document.querySelector('.cm-suggestion'))
  assert.match(await win.evaluate(editorText), /Our method is faster than every method before it\./)
  // Typing what it says keeps the rest; Escape lets it go.
  await win.keyboard.type('\nThe results are summarised in')
  await win.waitForFunction(suggestion)
  await win.keyboard.type(' T')
  await win.waitForFunction(() => document.querySelector('.cm-suggestion')?.textContent === 'able 1.')
  await win.keyboard.press('Escape')
  await win.waitForFunction(() => !document.querySelector('.cm-suggestion'))
  assert.match(await win.evaluate(editorText), /The results are summarised in T(?!able)/)

  // Only on request: no suggestion after a pause, one on Alt+\.
  await win.click('.assistant-btn')
  await win.click('.dropdown-item >> text=Suggest after a pause in typing')
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  const chatsBefore = llm.chats().length
  await win.keyboard.type('\nOur method is')
  await win.waitForTimeout(1500)
  assert.equal(llm.chats().length, chatsBefore, 'no suggestion is asked for after a pause')
  await win.keyboard.press('Alt+\\')
  await win.waitForFunction(suggestion)
  await win.keyboard.press('Tab')
  await win.waitForFunction(() => !document.querySelector('.cm-suggestion'))
  await win.click('.assistant-btn')
  await win.click('.dropdown-item >> text=Suggest after a pause in typing')
  await win.click('.cm-content')

  // In Vim's insert mode, Tab takes a suggestion as well.
  await win.click('.toolbar-btn >> text=Menu')
  await win.selectOption('.menu-row:has-text("Keybindings") select', 'vim')
  await win.click('.drawer-header .icon-btn')
  await win.waitForSelector('.cm-fat-cursor')
  await win.click('.cm-content')
  await win.keyboard.press('Escape')
  await win.keyboard.type('Go')
  await win.keyboard.type('Our method is')
  await win.waitForFunction(suggestion)
  await win.keyboard.press('Tab')
  await win.waitForFunction(() => !document.querySelector('.cm-suggestion'))
  await win.keyboard.press('Escape')
  await win.waitForSelector('.cm-fat-cursor')
  assert.equal((await win.evaluate(editorText)).match(/Our method is faster than every method before it\./g)?.length, 3)
  await win.click('.toolbar-btn >> text=Menu')
  await win.selectOption('.menu-row:has-text("Keybindings") select', 'default')
  await win.click('.drawer-header .icon-btn')
  await win.waitForFunction(() => !document.querySelector('.cm-fat-cursor'))

  // Proofreading: the corrections are shown in the passage, each can be kept
  // or rejected, and applying them is one step that Undo takes back.
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type('\n\nWe recieve teh data, wich is noisy.')
  await win.keyboard.press('Escape') // a suggestion may have come up
  await win.keyboard.press('Home')
  await win.keyboard.press('Shift+End')
  await win.keyboard.press(`${mod}+Shift+P`)
  await win.waitForFunction(() => document.querySelectorAll('.proofread-passage .correction').length === 3)
  assert.equal(llm.chats().at(-1).body.messages.at(-1).content, 'We recieve teh data, wich is noisy.')
  await win.locator('.proofread-passage .correction').nth(1).click() // keep "teh"
  await shot(win, 'proofread')
  await win.click('.modal-footer >> text=Apply 2 of 3')
  await win.waitForFunction(() => !document.querySelector('.proofread-passage'))
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('We receive teh data, which is noisy.'))
  await until(async () => (await onDisk('main.tex')).includes('We receive teh data, which is noisy.'), 'the corrected passage to be saved')
  await win.keyboard.press(`${mod}+z`)
  await win.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('We recieve teh data, wich is noisy.'))

  // A failure is reported when the suggestion was asked for.
  llm.state.fail = { status: 500, body: { error: { message: 'out of memory' } } }
  await win.keyboard.press('End')
  await win.keyboard.press('Alt+\\')
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.toast.error')].some((t) => t.textContent?.includes('ran into a problem (500): out of memory'))
  )
  await win.waitForSelector('.assistant-btn.error')

  // Turned off, it sends nothing at all.
  await win.click('.toolbar-btn >> text=Menu')
  await win.click('.menu-row:has-text("Writing assistant") button')
  await win.click('.assistant-settings .settings-toggle')
  await win.waitForFunction(() => !document.querySelector('.assistant-settings .settings-toggle input')?.checked)
  await win.click('.modal-footer >> text=Done')
  await win.click('.drawer-header .icon-btn')
  await win.waitForFunction(() => !document.querySelector('.assistant-btn'))
  const requestsBefore = llm.requests.length
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type('\nOur method is')
  await win.waitForTimeout(1500)
  await win.keyboard.press(`${mod}+Shift+P`)
  await win.waitForTimeout(300)
  assert.equal(llm.requests.length, requestsBefore, 'nothing is sent while the assistant is off')
  assert.equal(await win.locator('.proofread-passage').count(), 0)
  // Back to where the steps below expect the cursor: on \maketitle.
  await win.keyboard.press(`${mod}+Home`)
  await win.click('.cm-line:has-text("\\\\maketitle")')
  await waitForSaved(win)

  // ------------------------------------------------ per-project settings
  // The compiler and the main document are stored next to the project's files.
  const readMeta = async () =>
    JSON.parse(await fs.readFile(path.join(projectDir, '.underleaf.json'), 'utf8').catch(() => '{}'))
  await win.click('.toolbar-btn >> text=Menu')
  await win.selectOption('.menu-row:has-text("Compiler") select', 'xelatex')
  await until(async () => (await readMeta()).compiler === 'xelatex', 'the compiler choice to be saved')
  await win.selectOption('.menu-row:has-text("Compiler") select', 'pdflatex')
  await until(async () => (await readMeta()).compiler === 'pdflatex', 'the compiler choice to be saved')
  await win.click('.drawer-header .icon-btn')

  // "Set as main document" in a file's context menu; back to automatic in the menu.
  await win.click('.tree-item >> text=todo.tex', { button: 'right' })
  await win.click('.dropdown-item >> text=Set as main document')
  await until(async () => (await readMeta()).rootDoc === 'todo.tex', 'the main document to be saved')
  await win.waitForSelector('.tree-item:has-text("todo.tex") .tree-badge')
  await win.click('.toolbar-btn >> text=Menu')
  assert.equal(await win.inputValue('.menu-row:has-text("Main document") select'), 'todo.tex')
  await win.selectOption('.menu-row:has-text("Main document") select', '')
  await until(async () => (await readMeta()).rootDoc === undefined, 'the main document to be reset')
  await win.click('.drawer-header .icon-btn')
  await win.waitForSelector('.tree-item:has-text("main.tex") .tree-badge')

  // ------------------------------------- move and delete files in the tree
  await win.dragAndDrop('.tree-item:has-text("todo.tex")', '.tree-item:has-text("figures")')
  await until(() => exists(path.join(projectDir, 'figures', 'todo.tex')), 'todo.tex to be moved into figures')
  assert.equal(await exists(path.join(projectDir, 'todo.tex')), false)
  // ... and back to the top level by dropping it on the empty part of the panel.
  const treeBox = await win.locator('.tree-scroll').boundingBox()
  await win.dragAndDrop('.tree-item:has-text("todo.tex")', '.tree-scroll', {
    targetPosition: { x: treeBox.width / 2, y: treeBox.height - 24 }
  })
  await until(() => exists(path.join(projectDir, 'todo.tex')), 'todo.tex to be moved back to the top level')
  assert.equal(await exists(path.join(projectDir, 'figures', 'todo.tex')), false)

  // The editor is hidden while a picture is shown. Leave the main document
  // scrolled down, look at a picture, delete it, and come back.
  await win.evaluate(() => {
    document.querySelector('.cm-scroller').scrollTop = 420
  })
  await win.waitForTimeout(300)
  const leftAt = await win.evaluate(() => Math.round(document.querySelector('.cm-scroller').scrollTop))
  assert.equal(leftAt > 100, true, 'the main document is long enough to scroll')
  await win.click('.tree-item >> text=extra-figure.png')
  await win.waitForSelector('.preview img')
  await win.click('.tree-toolbar button[title="Delete"]')
  await win.click('.modal-footer >> text=Delete')
  await until(async () => !(await exists(path.join(projectDir, 'figures', 'extra-figure.png'))), 'the file to be deleted')
  await win.waitForFunction(
    () => ![...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('extra-figure.png'))
  )
  await win.waitForSelector('text=No file selected')
  await win.click('.tree-item >> text=main.tex')
  await waitForMainTex(win)
  // The document is where it was left: same scroll position, same cursor.
  await win.waitForFunction(
    (top) => Math.abs((document.querySelector('.cm-scroller')?.scrollTop ?? -1) - top) <= 2,
    leftAt
  )
  assert.match(await win.locator('.cm-activeLine').innerText(), /\\maketitle/)

  // ---------------------------------------------------------- auto compile
  await win.click('.split-caret')
  await win.click('.dropdown-item >> text="On"')
  await win.click('.cm-line:has-text("\\\\maketitle")')
  await win.keyboard.press('End')
  await win.keyboard.press('Enter')
  await win.keyboard.type('Autocompiled sentence.')
  await win.waitForFunction(
    () =>
      [...document.querySelectorAll('.pdf-container:not(.pending) .textLayer')].some((layer) =>
        layer.textContent?.includes('Autocompiled')
      ),
    null,
    { timeout: compileTimeout }
  )
  await win.click('.split-caret')
  await win.click('.dropdown-item >> text="Off"')

  // -------------------------------------------------- clear cached files
  await win.click('.pdf-tool[title="Logs and output files"]')
  await win.click('.logs-actions >> text=Clear cached files')
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.toast')].some((t) => t.textContent?.includes('Cached files cleared'))
  )
  await win.waitForFunction(() => !document.querySelector('.split-main')?.textContent?.includes('Compiling'), null, {
    timeout: compileTimeout
  })
  await win.waitForSelector('.logs-summary.ok')
  await win.click('.pdf-tool[title="Logs and output files"]')
  await waitForPdf(win)

  // --------------------------------------------------------------- layout
  await win.click('.toolbar-btn >> text=Layout')
  await win.click('.dropdown-item >> text=PDF only')
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.ide-editor')).display === 'none')
  await shot(win, 'layout-pdf-only')

  // A compile that finishes while the PDF is out of sight: the new document
  // waits there and is in place when the pane comes back. (The viewer must
  // not try to position a page that has no size; it logs an error if it does,
  // which the check at the end of this test would catch.)
  await win.click('.toolbar-btn >> text=Layout')
  await win.click('.dropdown-item >> text=Editor only')
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.ide-pdf')).display === 'none')
  const newestPdf = async (dir = path.join(tmp, 'cache')) => {
    let newest = 0
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) newest = Math.max(newest, await newestPdf(full))
      else if (entry.name.endsWith('.pdf')) newest = Math.max(newest, (await fs.stat(full)).mtimeMs)
    }
    return newest
  }
  const pdfBefore = await newestPdf()
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+Enter`)
  await until(async () => (await newestPdf()) > pdfBefore, 'the compile to write a new PDF', compileTimeout)
  await win.waitForFunction(() => !document.querySelector('.split-main')?.textContent?.includes('Compiling'), null, {
    timeout: compileTimeout
  })
  await win.waitForTimeout(1200) // long enough for the hidden pane to have loaded it
  await win.click('.toolbar-btn >> text=Layout')
  await win.click('.dropdown-item >> text=Editor & PDF')
  await waitForPdf(win)

  // ------------------------------------------------------------- versions
  // Save the project as it is under a name ...
  await win.click('.toolbar-btn >> text=Menu')
  await win.click('.drawer-link >> text=Save Version')
  await win.fill('#prompt-input', 'Before the rewrite')
  await win.click('.modal-footer >> text=Save')
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.toast.success')].some((t) => t.textContent?.includes('Before the rewrite'))
  )
  const beforeRewrite = await onDisk('main.tex')

  // ... change it ...
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type('\n% a line that the history test adds')
  await until(async () => (await onDisk('main.tex')).includes('% a line that the history test adds'), 'the new line to be saved')
  await fs.writeFile(path.join(projectDir, 'scratch.tex'), 'A file that the version does not have.\n')
  await win.waitForFunction(
    () => [...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('scratch.tex')),
    null,
    { timeout: 10_000 }
  )

  // ... and look at the history: newest first, down to how the project was when it was first opened.
  await win.click('.toolbar-btn >> text=History')
  await win.waitForSelector('.history .version.selected')
  const versionLabels = await win.locator('.version-label').allInnerTexts()
  assert.equal(versionLabels[0], 'Before the rewrite')
  assert.equal(versionLabels[versionLabels.length - 1], 'First version')

  // What has changed since that version: one file edited, one new.
  const changeList = async () => (await win.locator('.change').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  await win.click('.history-compare >> text=Since this version')
  await win.waitForFunction(() => document.querySelectorAll('.change').length === 2)
  assert.deepEqual(await changeList(), ['main.tex edited', 'scratch.tex new'])
  await win.click('.change >> text=main.tex')
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.history-text .cm-insertedLine, .history-text .cm-changedLine')].some((line) =>
      line.textContent?.includes('a line that the history test adds')
    )
  )
  await shot(win, 'history')

  // Going back to the version undoes both, in the folder and in the editor.
  await win.click('.history-timeline footer >> text=Restore this version')
  await win.click('.modal-footer >> text=Restore')
  await win.waitForFunction(() => !document.querySelector('.history'))
  await until(async () => (await onDisk('main.tex')) === beforeRewrite, 'main.tex to be put back')
  assert.equal(await exists(path.join(projectDir, 'scratch.tex')), false)
  await win.waitForFunction(
    () => ![...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('scratch.tex')),
    null,
    { timeout: 10_000 }
  )
  await waitForMainTex(win)

  // What the restore replaced is a version as well, and one file of it can be taken back by itself.
  await win.click('.toolbar-btn >> text=History')
  await win.waitForSelector('.history .version.selected')
  assert.equal(await win.locator('.version-label').first().innerText(), 'Before restoring an earlier version')
  await win.waitForFunction(() => document.querySelectorAll('.change').length === 2)
  assert.deepEqual(await changeList(), ['main.tex edited', 'scratch.tex new'])
  await win.click('.change >> text=scratch.tex')
  await win.waitForFunction(() => document.querySelector('.history-text .cm-content')?.textContent?.includes('does not have'))
  await win.click('.history-diff-header >> text=Restore this file')
  await win.click('.modal-footer >> text=Restore')
  await until(() => exists(path.join(projectDir, 'scratch.tex')), 'scratch.tex to be put back')
  assert.equal(await onDisk('scratch.tex'), 'A file that the version does not have.\n')
  assert.equal(await onDisk('main.tex'), beforeRewrite, 'the rest of the project stays as it is')
  await win.click('.history-diff-header >> text=Back to editor')
  await win.waitForFunction(() => !document.querySelector('.history'))
  await waitForMainTex(win)

  // A restore does not replace a file that no version is kept of (here: one
  // that git is told to ignore, so that the copy made before would not have
  // it), and says so.
  await fs.writeFile(path.join(projectDir, '.gitignore'), 'scratch.tex\n')
  await fs.writeFile(path.join(projectDir, 'scratch.tex'), 'Private notes that are in no version.\n')
  await win.click('.toolbar-btn >> text=History')
  await win.waitForSelector('.history .version.selected')
  // The older of the two copies is the one that has scratch.tex.
  await win.locator('.version:has-text("Before restoring an earlier version")').nth(1).click()
  await win.waitForFunction(() =>
    [...document.querySelectorAll('.change')].some((c) => c.textContent?.includes('scratch.tex'))
  )
  await win.click('.history-timeline footer >> text=Restore this version')
  await win.click('.modal-footer >> text=Restore')
  await win.waitForSelector('.modal[aria-label="Not everything was restored"]')
  const report = await win.locator('.modal').innerText()
  assert.match(report, /scratch\.tex/)
  assert.match(report, /keeps no versions of what is there now/)
  await shot(win, 'history-report')
  await win.click('.modal-footer >> text=Close')
  await win.waitForFunction(() => !document.querySelector('.modal'))
  assert.equal(await onDisk('scratch.tex'), 'Private notes that are in no version.\n')
  assert.match(await onDisk('main.tex'), /a line that the history test adds/, 'the files that versions are kept of are restored')
  assert.equal(await exists(path.join(projectDir, '.gitignore')), false)
  // Back to the named version once more. Nothing is in the way this time
  // (the notes are no longer ignored, so the copy made before has them).
  await win.click('.version >> text=Before the rewrite')
  await win.waitForFunction(() => document.querySelector('.version.selected')?.textContent?.includes('Before the rewrite'))
  await win.click('.history-timeline footer >> text=Restore this version')
  await win.click('.modal-footer >> text=Restore')
  await win.waitForFunction(() => !document.querySelector('.history'))
  await until(async () => (await onDisk('main.tex')) === beforeRewrite, 'main.tex to be put back again')
  assert.equal(await exists(path.join(projectDir, 'scratch.tex')), false)
  await waitForMainTex(win)

  // The versions are a git repository in the project folder, which is not listed among its files.
  assert.equal(await exists(path.join(projectDir, '.git', 'HEAD')), true)
  assert.equal(await win.locator('.tree-item:has-text(".git")').count(), 0)
  await fs.rm(path.join(projectDir, 'scratch.tex'), { force: true })
  await win.waitForFunction(
    () => ![...document.querySelectorAll('.tree-item')].some((e) => e.textContent?.includes('scratch.tex')),
    null,
    { timeout: 10_000 }
  )
  await waitForPdf(win)

  // -------------------------------------------- download zip and the PDF
  const zipPath = path.join(tmp, 'Demo Paper.zip')
  const pdfPath = path.join(tmp, 'Demo Paper.pdf')
  await stubDialogs({ save: pdfPath })
  await win.click('.pdf-tool[title="Download PDF"]')
  await win.waitForSelector('.toast.success')
  assert.equal((await fs.readFile(pdfPath)).subarray(0, 5).toString(), '%PDF-')

  // ------------------------------------------------ PDF in a separate window
  /**
   * In the main process: 'close' the PDF window as its title bar button does,
   * 'maximize' or 'unmaximize' it, or just look. Resolves with its normal
   * bounds and whether it is maximized.
   */
  const onPdfWindow = (action) =>
    app.evaluate(({ BrowserWindow }, what) => {
      const pdfWindow = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#pdf-window'))
      if (!pdfWindow) return null
      const state = { ...pdfWindow.getNormalBounds(), maximized: pdfWindow.isMaximized() }
      if (what === 'close') pdfWindow.close()
      if (what === 'maximize') pdfWindow.maximize()
      if (what === 'unmaximize') pdfWindow.unmaximize()
      return state
    }, action)
  const sameBounds = (a, b, tolerance = 2) =>
    ['x', 'y', 'width', 'height'].every((key) => Math.abs(a[key] - b[key]) <= tolerance)
  const openPdfWindow = async () => {
    await win.click('.toolbar-btn >> text=Layout')
    const [opened] = await Promise.all([
      app.waitForEvent('window'),
      win.click('.dropdown-item >> text=PDF in separate window')
    ])
    opened.on('console', (msg) => {
      if (msg.type() === 'error') problems.push(`console (PDF window): ${msg.text()}`)
    })
    opened.on('pageerror', (err) => problems.push(`pageerror (PDF window): ${err.message}`))
    if (slowdown > 1) {
      const cdp = await opened.context().newCDPSession(opened)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: slowdown })
    }
    await waitForPdf(opened)
    return opened
  }
  let pdfWin = await openPdfWindow()
  // The main window leaves the editor the whole width, and has a compile button of its own.
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.ide-pdf')).display === 'none')
  assert.equal(await win.locator('.ide .pdf-pane').count(), 0, 'the PDF is not rendered in both windows')
  await win.waitForSelector('.toolbar-compile .split-main')
  await pdfWin.waitForFunction(() => document.title === 'Demo Paper – PDF')
  await win.click('.toolbar-btn >> text=Layout')
  assert.match(await win.locator('.dropdown-item:has(.check svg)').innerText(), /PDF in separate window/)
  await win.keyboard.press('Escape')
  await shot(pdfWin, 'pdf-window')

  // Typed in the main window and compiled from the PDF window: the new PDF shows up over there.
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+Home`)
  await win.click('.cm-line:has-text("\\\\maketitle")')
  await win.keyboard.press('End')
  await win.keyboard.press('Enter')
  await win.keyboard.type('Elsewhere compiled.')
  await pdfWin.click('.split-main')
  await pdfWin.waitForFunction(
    () =>
      [...document.querySelectorAll('.pdf-container:not(.pending) .textLayer')].some((layer) =>
        layer.textContent?.includes('Elsewhere')
      ),
    null,
    { timeout: compileTimeout }
  )
  await win.waitForFunction(() => !document.querySelector('.split-main')?.textContent?.includes('Compiling'), null, {
    timeout: compileTimeout
  })
  await shot(win, 'editor-with-pdf-window')

  // The logs open in the PDF window, as in the PDF pane.
  await pdfWin.click('.pdf-tool[title="Logs and output files"]')
  await pdfWin.waitForSelector('.logs-summary.ok')
  await pdfWin.click('.pdf-tool[title="Logs and output files"]')
  await pdfWin.waitForFunction(() => !document.querySelector('.logs-pane'))

  // source -> PDF: the cursor is in the main window; the place is shown in the PDF window.
  await win.click('.cm-line:has-text("Everything in this project")')
  await pdfWin.click('.sync-buttons button >> nth=0')
  const farMark = await pdfWin.waitForSelector('.pdf-sync-highlight')
  await pdfWin.waitForTimeout(600) // the PDF scrolls to it smoothly
  const farBox = await farMark.boundingBox()
  // PDF -> source: a double-click in the PDF window moves the cursor in the main window.
  await win.keyboard.press(`${mod}+Home`)
  await pdfWin.mouse.dblclick(farBox.x + farBox.width / 3, farBox.y + farBox.height / 2)
  await win.waitForFunction(() =>
    /Everything in this project|compiled locally|you want to work online|upload it to Overleaf/.test(
      document.querySelector('.cm-activeLine')?.textContent ?? ''
    )
  )

  // Its download button saves the PDF, with the dialog over the PDF window.
  const pdfCopy = path.join(tmp, 'From the PDF window.pdf')
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async (parent) => {
      globalThis.saveDialogFor = parent?.webContents.getURL() ?? null
      return { canceled: false, filePath: target }
    }
  }, pdfCopy)
  await pdfWin.click('.pdf-tool[title="Download PDF"]')
  await pdfWin.waitForSelector('.toast.success')
  assert.equal((await fs.readFile(pdfCopy)).subarray(0, 5).toString(), '%PDF-')
  assert.match(await app.evaluate(() => globalThis.saveDialogFor), /#pdf-window$/)

  // A zoom chosen in the PDF window reaches the main window too ...
  await pdfWin.click('.pdf-zoom button[title="Zoom in"]')
  const zoomed = (await pdfWin.locator('.pdf-zoom-value').innerText()).trim()
  const settingsFile = path.join(tmp, 'user-data', 'settings.json')
  const savedSettings = async () => JSON.parse(await fs.readFile(settingsFile, 'utf8'))
  await until(
    async () => `${Math.round(Number((await savedSettings()).pdfZoom) * 100)}%` === zoomed,
    'the zoom to be saved'
  )

  // ... which shows the PDF at that zoom when the window is closed (here as
  // with the button in its title bar, while it is maximized).
  const lastBounds = await onPdfWindow('maximize')
  await until(async () => (await onPdfWindow('look')).maximized, 'the PDF window to be maximized')
  await Promise.all([pdfWin.waitForEvent('close'), onPdfWindow('close')])
  await waitForPdf(win)
  await win.waitForFunction((z) => document.querySelector('.pdf-zoom-value')?.textContent?.trim() === z, zoomed)
  assert.equal(await win.locator('.toolbar-compile').count(), 0)
  await until(async () => (await savedSettings()).pdfWindowBounds !== null, 'the window bounds to be saved')
  // (What is remembered is where the window was put, which with display
  // scaling is a few pixels off what it reports; see rememberedBounds.)
  const remembered = (await savedSettings()).pdfWindowBounds
  assert.ok(remembered.maximized && sameBounds(remembered, lastBounds, 16), 'the place it has when not maximized is remembered')

  // The next time, the window opens as it was: maximized, and back in its
  // place when it is not. Its own button puts the PDF back as well.
  pdfWin = await openPdfWindow()
  assert.equal((await onPdfWindow('look')).maximized, true, 'the window opens maximized')
  await onPdfWindow('unmaximize')
  await until(async () => !(await onPdfWindow('look')).maximized, 'the PDF window to be restored')
  assert.ok(sameBounds(await onPdfWindow('look'), lastBounds), 'the window opens where it was')
  await Promise.all([
    pdfWin.waitForEvent('close'),
    pdfWin.click('.pdf-tool[title="Show the PDF in the main window again"]')
  ])
  await waitForPdf(win)

  // With the window open once more: it closes with the project (below).
  pdfWin = await openPdfWindow()

  // ------------------------------------------------- back to the dashboard
  await Promise.all([pdfWin.waitForEvent('close'), win.click('.toolbar-btn[title="Back to your projects"]')])
  await win.waitForSelector('.dash-table')
  assert.equal(app.windows().length, 1, 'the PDF window closed with the project')
  assert.match(await win.locator('.project-link').first().innerText(), /Demo Paper/)
  await shot(win, 'dashboard')
  await win.click('.dash-nav-btn')
  await win.waitForSelector('.settings-section')
  await shot(win, 'settings')

  // ----------------------------------------------------- check for updates
  // Not once in all of the above did the app look for an update by itself.
  assert.deepEqual(
    updates.requests.map((r) => r.path),
    [],
    'the app does not check for updates by itself'
  )
  const updatePanel = win.locator('.settings-section .update-panel')
  await updatePanel.scrollIntoViewIfNeeded()
  await updatePanel.locator('button:has-text("Check for updates")').click()
  await win.waitForSelector('.settings-section .update-panel[data-state="available"]')
  assert.match(
    await updatePanel.locator('.update-title').innerText(),
    new RegExp(`^Underleaf 99\\.0\\.0 is available\\. You have ${about.version.replace(/\./g, '\\.')}\\.$`)
  )
  // The build for macOS 12 (on Electron 43) says what it is, and names its own
  // disk image on a Mac that cannot run the regular build. UNDERLEAF_DARWIN_RELEASE
  // stands in for macOS 12, which no test machine runs.
  const macos12Build = process.platform === 'darwin' && Number.parseInt(about.electron, 10) < 44
  const notes = await updatePanel.locator('.update-note').allInnerTexts()
  if (macos12Build) {
    const newerMac = Number.parseInt(process.env.UNDERLEAF_DARWIN_RELEASE || os.release(), 10) >= 22
    assert.equal(notes.length, 1)
    assert.match(notes[0], /^This is the build for macOS 12\. Its browser engine \(Electron 43\) gets no security fixes/)
    assert.equal(/This Mac runs a newer macOS/.test(notes[0]), newerMac)
    assert.equal(
      (await updatePanel.locator('.update-text .hint').innerText()).includes('Underleaf-99.0.0-mac-x64-macos12.dmg'),
      !newerMac
    )
  } else {
    assert.deepEqual(notes, [], 'only the build for macOS 12 has a note about it')
  }
  // Only the Windows app that the installer installed installs it by itself
  // (tests/e2e/update.mjs goes on from there); not, for example, a build
  // folder, from which the installer would replace the installed app.
  const installedCopy = packaged && (await exists(path.join(path.dirname(path.resolve(packaged)), 'Uninstall Underleaf.exe')))
  if (process.platform === 'win32' && installedCopy) {
    await updatePanel.locator('button:has-text("Download and install")').waitFor()
  } else {
    // Elsewhere the release page is where to get it.
    await app.evaluate(({ shell }) => {
      globalThis.openedUrls = []
      shell.openExternal = async (url) => void globalThis.openedUrls.push(url)
    })
    await updatePanel.locator('button:has-text("Download")').click()
    await until(async () => (await app.evaluate(() => globalThis.openedUrls)).length > 0, 'the release page to open')
    assert.deepEqual(await app.evaluate(() => globalThis.openedUrls), [
      'https://github.com/hhuang91/underleaf/releases/tag/v99.0.0'
    ])
  }
  await shot(win, 'settings-updates')
  await win.click('.modal-footer >> text=Done')

  // Help > Check for Updates (on macOS in the application menu), when the
  // latest version is this one.
  await updates.offer({ version: about.version })
  await app.evaluate(({ Menu }) => {
    const find = (items) => {
      for (const item of items) {
        if (item.label === 'Check for Updates…') return item
        const inner = item.submenu ? find(item.submenu.items) : null
        if (inner) return inner
      }
      return null
    }
    find(Menu.getApplicationMenu()?.items ?? [])?.click()
  })
  const updateDialog = win.locator('.modal[aria-label="Updates"]')
  await updateDialog.locator('.update-panel[data-state="latest"]').waitFor()
  assert.equal(await updateDialog.locator('.update-title').innerText(), `Underleaf ${about.version} is the latest version.`)
  // Each request carried an id of its own (electron-updater would send the
  // same one every time), and none was kept.
  const ids = updates.requests.filter((r) => /^latest/.test(r.path)).map((r) => r.headers['x-user-staging-id'])
  assert.equal(ids.length, 2)
  assert.ok(ids.every((id) => /^[0-9a-f-]{36}$/.test(id ?? '')) && ids[0] !== ids[1], 'no lasting id goes with a check')
  assert.equal(await exists(path.join(tmp, 'user-data', '.updaterId')), false)
  // When the server cannot be reached, the dialog says so and leads to the releases.
  await updates.close()
  await updateDialog.locator('button:has-text("Check again")').click()
  await updateDialog.locator('.update-panel[data-state="error"]').waitFor()
  assert.match(await updateDialog.locator('.update-panel .hint').innerText(), /could not be reached/)
  await shot(win, 'update-error')
  await updateDialog.locator('.modal-footer >> text=Close').click()
  await win.waitForFunction(() => !document.querySelector('.modal'))

  // Searching filters the list; a project can be copied and deleted from here.
  await win.fill('.dash-search input', 'no such project')
  await win.waitForSelector('.dash-no-match')
  await win.fill('.dash-search input', 'demo')
  await win.waitForFunction(() => document.querySelectorAll('.project-link').length === 1)
  await win.fill('.dash-search input', '')
  await win.click('.row-actions button[title="Make a copy"]')
  await win.click('.modal-footer >> text=Copy')
  await win.waitForFunction(() => document.querySelectorAll('.project-link').length === 2)
  assert.deepEqual(
    await filesIn(path.join(library, 'Demo Paper (Copy)')),
    ['.underleaf.json', 'figures', 'main.tex', 'references.bib', 'todo.tex']
  )
  await win.click('tr:has-text("Demo Paper (Copy)") .row-actions button >> nth=4')
  await win.click('.modal-footer >> text=Delete')
  await win.waitForFunction(() => document.querySelectorAll('.project-link').length === 1)
  assert.equal(await exists(path.join(library, 'Demo Paper (Copy)')), false)

  await stubDialogs({ save: zipPath })
  await win.click('.row-actions button[title^="Download .zip"]')
  await win.waitForFunction(() => [...document.querySelectorAll('.toast.success')].some((t) => t.textContent?.includes('.zip')))
  assert.equal((await fs.stat(zipPath)).size > 1000, true, 'zip was written')

  // ----------------------- upload the same zip again: conflict, keep both
  await stubDialogs({ open: zipPath })
  await win.click('.dash-new button')
  await win.click('.dropdown-item >> text=Upload Project')
  await win.click('.upload-zone button')
  await win.waitForSelector('text=This project already exists')
  await shot(win, 'import-conflict')
  await win.click('.modal-footer >> text=Keep both')
  await win.waitForSelector('.ide .cm-content')
  await win.waitForFunction(() => document.querySelector('.project-name')?.textContent?.includes('Demo Paper (1)'))
  await waitForPdf(win)
  assert.deepEqual(await filesIn(path.join(library, 'Demo Paper (1)')), ['figures', 'main.tex', 'references.bib', 'todo.tex'])

  // ------------------------------------ rename the project from the editor
  await win.click('.project-name')
  await win.fill('.project-name-input', 'Renamed Paper')
  await win.keyboard.press('Enter')
  await win.waitForFunction(() => document.querySelector('.project-name')?.textContent?.includes('Renamed Paper'))
  await waitForMainTex(win)
  assert.equal((await fs.readdir(library)).sort().join(','), 'Demo Paper,Renamed Paper')
  // The editor followed the folder: what is typed now is saved under the new
  // name, and the old folder does not come back.
  await win.click('.cm-content')
  await win.keyboard.press(`${mod}+End`)
  await win.keyboard.type('\n% typed after the rename')
  await until(
    async () => (await fs.readFile(path.join(library, 'Renamed Paper', 'main.tex'), 'utf8')).includes('% typed after the rename'),
    'the edit to be saved in the renamed folder'
  )
  assert.equal((await fs.readdir(library)).sort().join(','), 'Demo Paper,Renamed Paper')
  await waitForPdf(win)
  assert.equal(await win.locator('.split-main').innerText(), 'Recompile', 'the compile button is usable again')

  // ------------------------- update the first project from the zip in place
  await win.click('.toolbar-btn[title="Back to your projects"]')
  await win.waitForSelector('.dash-table')
  await fs.writeFile(path.join(projectDir, 'local-only.tex'), 'will be replaced')
  await win.click('.dash-new button')
  await win.click('.dropdown-item >> text=Upload Project')
  await win.click('.upload-zone button')
  await win.waitForSelector('text=This project already exists')
  await win.click('.modal-footer >> text=Update existing project')
  await win.waitForSelector('.ide .cm-content')
  await win.waitForFunction(() => document.querySelector('.project-name')?.textContent?.trim().startsWith('Demo Paper'))
  // The files come from the archive; the project's own settings are kept.
  assert.deepEqual(
    await filesIn(projectDir),
    ['.underleaf.json', 'figures', 'main.tex', 'references.bib', 'todo.tex']
  )
  assert.equal((await readMeta()).compiler, 'pdflatex')
  await waitForPdf(win)
  // The history has both sides of the update, so what the archive changed can
  // be looked at: here, the file that only existed locally is gone.
  await win.click('.toolbar-btn >> text=History')
  await win.waitForSelector('.history .version.selected')
  const afterUpdate = await win.locator('.version-label').allInnerTexts()
  assert.deepEqual(afterUpdate.slice(0, 2), ['Updated from Demo Paper.zip', 'Before updating from Demo Paper.zip'])
  await win.waitForFunction(() => document.querySelectorAll('.change').length === 1)
  assert.deepEqual(await changeList(), ['local-only.tex deleted'])
  await win.click('.history-diff-header >> text=Back to editor')
  await win.waitForFunction(() => !document.querySelector('.history'))

  // ------------------------------------------------------ delete a project
  await win.click('.toolbar-btn[title="Back to your projects"]')
  await win.waitForSelector('.dash-table')
  assert.equal(await win.locator('.project-link').count(), 2)
  await win.click('tr:has-text("Renamed Paper") .row-actions button >> nth=4')
  await win.click('.modal-footer >> text=Delete')
  await win.waitForFunction(() => document.querySelectorAll('.project-link').length === 1)
  await shot(win, 'dashboard-final')

  // Everything that was "deleted" along the way is recoverable from the trash.
  if (trashDir) {
    const trashed = await fs.readdir(trashDir)
    const names = trashed.map((n) => n.replace(/^\d+-/, '')).sort()
    assert.deepEqual(
      names.filter((n) => !n.startsWith('Demo Paper (replaced ')),
      ['Demo Paper (Copy)', 'Renamed Paper', 'extra-figure.png', 'legacy.tex']
    )
    const replaced = trashed.find((n) => n.includes('Demo Paper (replaced '))
    assert.ok(replaced, 'the files replaced by the import were moved to the trash')
    assert.equal(await fs.readFile(path.join(trashDir, replaced, 'local-only.tex'), 'utf8'), 'will be replaced')
  }

  assert.deepEqual(problems, [], 'no errors were logged by the renderer')
  console.log(`Smoke test passed (${step} screenshots in ${path.relative(root, shots)})`)
} catch (err) {
  try {
    const win = app.windows()[0]
    if (win) await win.screenshot({ path: path.join(shots, 'FAILED.png') })
  } catch {
    /* the window is gone */
  }
  console.error(problems.join('\n'))
  throw err
} finally {
  await app.close().catch(() => undefined)
  await llm.close().catch(() => undefined)
  await updates.close().catch(() => undefined)
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
  clearTimeout(watchdog)
}
