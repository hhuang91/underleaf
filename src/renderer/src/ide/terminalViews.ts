// The terminals' screens: one xterm.js terminal per tab, kept for as long as
// the tab is open (also while the panel is hidden), with its shell's output
// written into it as it arrives. The shells run in the main process
// (src/main/terminals.ts).

import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { EditorFontFamily, OverallTheme } from '@shared/types'
import { FONT_STACKS } from '../editor/themes'
import { isMac } from '../lib/util'

/** What a terminal looks like: the editor's font, and light or dark with the rest of the app. */
export interface TerminalLook {
  fontFamily: EditorFontFamily
  fontSize: number
  theme: OverallTheme
}

interface View {
  term: Terminal
  fit: FitAddon
  /** Holds the terminal; it goes into the panel when the panel is there. */
  element: HTMLDivElement
  opened: boolean
}

const DARK: ITheme = {
  background: '#1b222c',
  foreground: '#e2e6ea',
  cursor: '#e2e6ea',
  cursorAccent: '#1b222c',
  selectionBackground: 'rgba(255, 255, 255, 0.28)'
}

// The usual colours are made for a dark background; on white some would hardly show.
const LIGHT: ITheme = {
  background: '#ffffff',
  foreground: '#1b222c',
  cursor: '#1b222c',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(27, 34, 44, 0.18)',
  black: '#1b222c',
  red: '#b83a33',
  green: '#0b7a3e',
  yellow: '#8f5514',
  blue: '#2d5bb4',
  magenta: '#8a3ab8',
  cyan: '#13788a',
  white: '#6b7785',
  brightBlack: '#495365',
  brightRed: '#d1453d',
  brightGreen: '#138a49',
  brightYellow: '#a8661b',
  brightBlue: '#3a6fd4',
  brightMagenta: '#a149d1',
  brightCyan: '#178ba0',
  brightWhite: '#8a95a3'
}

const views = new Map<string, View>()
let listening = false
let ended: (id: string, exitCode: number) => void = () => undefined

function styleOf(look: TerminalLook): { fontFamily: string; fontSize: number; theme: ITheme } {
  return { fontFamily: FONT_STACKS[look.fontFamily], fontSize: look.fontSize, theme: look.theme === 'light' ? LIGHT : DARK }
}

/** Receives the shells' output from now on; `onEnded` is told when a shell ends. */
export function listenToShells(onEnded: (id: string, exitCode: number) => void): void {
  ended = onEnded
  if (listening) return
  listening = true
  window.api.terminals.onData(({ id, data }) => {
    const view = views.get(id)
    // Once it is on screen, the shell may go on (see TerminalHost.shown).
    if (view) view.term.write(data, () => window.api.terminals.shown(id, data.length))
  })
  window.api.terminals.onExit(({ id, exitCode }) => ended(id, exitCode))
}

/** The screen of a terminal that was just started. Output that arrives before it is shown is kept. */
export function createView(id: string, look: TerminalLook): void {
  const term = new Terminal({
    ...styleOf(look),
    lineHeight: 1.15,
    cursorBlink: true,
    scrollback: 5000,
    // ConPTY redraws the screen itself when it is resized.
    windowsPty: !isMac && navigator.userAgent.includes('Windows') ? { backend: 'conpty' } : undefined
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_event, uri) => void window.api.app.openExternal(uri)))
  term.onData((data) => window.api.terminals.write(id, data))
  term.onResize(({ cols, rows }) => void window.api.terminals.resize(id, cols, rows).catch(() => undefined))
  term.attachCustomKeyEventHandler((e) => handleKey(term, e))
  const element = document.createElement('div')
  element.className = 'terminal-view'
  views.set(id, { term, fit, element, opened: false })
}

/**
 * Ctrl+`, which shows and hides the terminal (as in VS Code): Ctrl and the key
 * under Esc, which is ` on American and British keyboards (^ on German ones,
 * ² on French ones, which have no ` key of their own).
 */
export function isTerminalKey(e: KeyboardEvent): boolean {
  return e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && (e.code === 'Backquote' || e.key === '`')
}

/**
 * Keys that are not for the shell: Ctrl+` (the window shows and hides the
 * panel), and copy and paste the way terminals on Windows do it: Ctrl+C
 * copies when something is selected and interrupts otherwise; Ctrl+V and
 * Ctrl+Shift+C/V paste and copy. (On macOS, Cmd+C and Cmd+V are the menu's.)
 */
function handleKey(term: Terminal, e: KeyboardEvent): boolean {
  if (isTerminalKey(e)) return false
  if (isMac || e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.metaKey) return true
  const key = e.key.toLowerCase()
  if (key === 'c' && (e.shiftKey || term.hasSelection())) {
    e.preventDefault()
    if (term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection()).catch(() => undefined)
      term.clearSelection()
    }
    return false
  }
  if (key === 'v') {
    // Pasted here, and only here: the app's Edit menu would paste once more.
    e.preventDefault()
    void navigator.clipboard
      .readText()
      .then((text) => text && term.paste(text))
      .catch(() => undefined)
    return false
  }
  return true
}

/** Puts the screens into `host` (the panel), shows `id`'s and fits it to the panel. */
export function showView(id: string, host: HTMLElement): void {
  for (const [key, view] of views) {
    if (view.element.parentElement !== host) host.appendChild(view.element)
    view.element.classList.toggle('hidden', key !== id)
  }
  const view = views.get(id)
  if (!view) return
  if (!view.opened) {
    view.term.open(view.element)
    view.opened = true
  }
  fitView(id)
}

export function fitView(id: string): void {
  const view = views.get(id)
  if (!view?.opened || view.element.clientWidth === 0 || view.element.clientHeight === 0) return
  try {
    view.fit.fit()
  } catch {
    /* not laid out yet */
  }
}

export function focusView(id: string): void {
  views.get(id)?.term.focus()
}

/** Writes a line of the app's own into a terminal (not something the shell sent). */
export function noteInView(id: string, text: string): void {
  views.get(id)?.term.write(text)
}

/** The editor's font or the app's colours changed. */
export function restyleViews(look: TerminalLook): void {
  const style = styleOf(look)
  for (const [id, view] of views) {
    view.term.options.fontFamily = style.fontFamily
    view.term.options.fontSize = style.fontSize
    view.term.options.theme = style.theme
    fitView(id)
  }
}

export function disposeView(id: string): void {
  const view = views.get(id)
  if (!view) return
  views.delete(id)
  view.term.dispose()
  view.element.remove()
}
