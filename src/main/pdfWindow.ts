// The PDF in a window of its own ("PDF in separate window"). The main window
// keeps the project: it compiles, opens files and knows the editor's cursor.
// The PDF window shows its PDF and asks it to do those things. Their messages
// pass through here, and only the kinds that each of them sends to the other
// are let through, each in its own direction.

import type { BrowserWindow, WebContents } from 'electron'
import type { FromPdfWindow, PdfWindowEvent, PdfWindowState, ToPdfWindow } from '@shared/api'
import { EVENTS } from '@shared/channels'
import type { PdfRect } from '@shared/types'

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isText = (v: unknown): v is string => typeof v === 'string'

const STATE_FIELDS: { [K in keyof PdfWindowState]: (v: unknown) => boolean } = {
  projectId: (v) => v === null || isText(v),
  name: isText,
  pdf: (v) => v === null || (isObject(v) && isNumber(v.version) && v.data instanceof Uint8Array),
  pane: (v) => v === 'pdf' || v === 'logs',
  compiling: (v) => typeof v === 'boolean',
  progress: isText,
  progressNote: isText,
  loading: (v) => typeof v === 'boolean',
  rootDoc: (v) => v === null || isText(v),
  result: (v) => v === null || isObject(v)
}

const isRect = (v: unknown): v is PdfRect =>
  isObject(v) && isNumber(v.page) && isNumber(v.x) && isNumber(v.y) && isNumber(v.width) && isNumber(v.height)

/** A message from the main window for the PDF window, or null if it is not one. */
export function checkToPdfWindow(message: unknown): ToPdfWindow | null {
  if (!isObject(message)) return null
  if (message.type === 'state') {
    const patch = message.patch
    if (!isObject(patch)) return null
    for (const [key, value] of Object.entries(patch)) {
      const check = Object.prototype.hasOwnProperty.call(STATE_FIELDS, key)
        ? STATE_FIELDS[key as keyof PdfWindowState]
        : null
      if (!check || !check(value)) return null
    }
    return { type: 'state', patch: patch as Partial<PdfWindowState> }
  }
  if (message.type === 'highlight') {
    const rects = message.rects
    if (!Array.isArray(rects) || rects.length > 5000 || !rects.every(isRect)) return null
    return { type: 'highlight', rects }
  }
  return null
}

/** A message from the PDF window for the main window, or null if it is not one. */
export function checkFromPdfWindow(message: unknown): FromPdfWindow | null {
  if (!isObject(message)) return null
  switch (message.type) {
    case 'ready':
    case 'stop':
    case 'clearCache':
    case 'trustRc':
    case 'syncToPdf':
      return { type: message.type }
    case 'compile':
      return { type: 'compile', fromScratch: message.fromScratch === true }
    case 'pane':
      return message.pane === 'pdf' || message.pane === 'logs' ? { type: 'pane', pane: message.pane } : null
    case 'jump': {
      const { file, line, column } = message
      if (!isText(file) || !file || file.length > 4096) return null
      const position = (v: unknown): number | null => (isNumber(v) && v >= 0 ? Math.round(v) : null)
      return { type: 'jump', file, line: position(line), column: position(column) }
    }
    default:
      return null
  }
}

// ------------------------------------------------------------------ host

export interface PdfWindowHostOptions {
  /** The window that has the project open. */
  mainWindow(): BrowserWindow | null
  /** Makes the PDF window; it shows itself once it has loaded. */
  create(): BrowserWindow
}

export class PdfWindowHost {
  private win: BrowserWindow | null = null

  constructor(private readonly options: PdfWindowHostOptions) {}

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  /** Opens the PDF window, or brings it to the front. */
  open(): void {
    const existing = this.window
    if (existing) {
      if (existing.isMinimized()) existing.restore()
      existing.focus()
      return
    }
    const win = this.options.create()
    this.win = win
    win.on('closed', () => {
      if (this.win === win) this.win = null
      // The main window shows the PDF itself again.
      this.toMain({ type: 'closed' })
    })
  }

  close(): void {
    this.window?.close()
  }

  /** Passes a message on to the other window, if it is one that may go there. */
  relay(sender: WebContents, message: unknown): void {
    const main = this.options.mainWindow()
    const pdf = this.window
    if (main && !main.isDestroyed() && sender === main.webContents) {
      const checked = checkToPdfWindow(message)
      if (checked && pdf) pdf.webContents.send(EVENTS.pdfWindowMessage, checked)
    } else if (pdf && sender === pdf.webContents) {
      const checked = checkFromPdfWindow(message)
      if (!checked) return
      this.toMain(checked)
      // A place in the source is shown in the main window: bring it forward.
      if (checked.type === 'jump' && main && !main.isDestroyed()) {
        if (main.isMinimized()) main.restore()
        main.focus()
      }
    }
  }

  private toMain(message: PdfWindowEvent): void {
    const main = this.options.mainWindow()
    if (main && !main.isDestroyed()) main.webContents.send(EVENTS.pdfWindowMessage, message)
  }
}
