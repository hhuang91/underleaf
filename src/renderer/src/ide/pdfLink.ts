// The PDF in a window of its own ("PDF in separate window"). The main window
// keeps the project. The PDF window shows its PDF pane, made of the same
// components as in the main window; the main process passes the messages
// between the two windows on (src/main/pdfWindow.ts).
//
// In the PDF window, the ide store is a copy of the main window's: the main
// window sends what changes, and the store's actions that would act on the
// project (compile, open a file, ...) are replaced with ones that ask the main
// window to do it.

import type { FromPdfWindow, PdfWindowEvent, PdfWindowState, ToPdfWindow } from '@shared/api'
import { editor } from '../editor/controller'
import { notifyError, useApp } from '../stores/app'
import { useIde } from '../stores/ide'
import { pdfControl } from './pdfControl'

/** This window was opened to show only the PDF. */
export const isPdfWindow = typeof location !== 'undefined' && location.hash === '#pdf-window'

const NO_MATCH_IN_PDF = 'No matching position was found in the PDF. Recompile and try again.'

type IdeSnapshot = ReturnType<typeof useIde.getState>

function stateOf(s: IdeSnapshot): PdfWindowState {
  return {
    projectId: s.projectId,
    name: s.summary?.name ?? '',
    // Sent again only when it is a new one (it is compared by identity).
    pdf: s.pdf,
    pane: s.pane,
    compiling: s.compiling,
    progress: s.progress,
    progressNote: s.progressNote,
    loading: s.loading,
    rootDoc: s.rootDoc,
    result: s.result
  }
}

/** The fields of `next` that differ from `prev` (all of them when there is no `prev`); null if none do. */
export function changedState(prev: PdfWindowState | null, next: PdfWindowState): Partial<PdfWindowState> | null {
  const patch: Record<string, unknown> = {}
  let changed = false
  for (const key of Object.keys(next) as Array<keyof PdfWindowState>) {
    if (prev && Object.is(prev[key], next[key])) continue
    patch[key] = next[key]
    changed = true
  }
  return changed ? (patch as Partial<PdfWindowState>) : null
}

// ------------------------------------------------------------ main window

/**
 * In the main window: keeps the PDF window up to date while there is one, and
 * does what it asks. Returns a function that stops.
 */
export function servePdfWindow(): () => void {
  let sent: PdfWindowState | null = null
  let timer: number | null = null

  const update = (): void => {
    if (timer !== null) window.clearTimeout(timer)
    timer = null
    const s = useIde.getState()
    if (!s.pdfDetached) return
    const next = stateOf(s)
    const patch = changedState(sent, next)
    sent = next
    if (patch) window.api.pdfWindow.post({ type: 'state', patch })
  }

  const offStore = useIde.subscribe((s) => {
    if (!s.pdfDetached) {
      sent = null
      return
    }
    // The compiler's output changes line by line; it goes out in batches.
    if (timer === null) timer = window.setTimeout(update, 40)
  })

  const handle = async (message: ToPdfWindow | PdfWindowEvent): Promise<void> => {
    const ide = useIde.getState()
    switch (message.type) {
      case 'compile':
        // Not waited for: a request to stop it must get through meanwhile.
        void ide.compile(message.fromScratch)
        break
      case 'stop':
        await ide.stopCompile()
        break
      case 'pane':
        ide.setPane(message.pane)
        break
      case 'jump':
        await ide.openFile(
          message.file,
          message.line === null ? undefined : { line: message.line, column: message.column ?? undefined }
        )
        editor.focus()
        break
      case 'clearCache':
        await ide.clearCache()
        break
      case 'trustRc':
        await ide.trustRc()
        break
      case 'syncToPdf':
        await syncToPdf()
        break
    }
  }

  // Requests are carried out one at a time, in order: "clear the cache, then
  // compile" must not overlap. Whether there is a window at all is settled
  // right away, though, not after the requests before it.
  let queue: Promise<void> = Promise.resolve()
  const offMessages = window.api.pdfWindow.onMessage((message) => {
    if (message.type === 'ready') {
      // A new window (or one that was reloaded) knows nothing yet.
      sent = null
      update()
    } else if (message.type === 'closed') {
      useIde.setState({ pdfDetached: false })
    } else {
      queue = queue.then(() => handle(message)).catch(notifyError)
    }
  })

  return () => {
    offStore()
    offMessages()
    if (timer !== null) window.clearTimeout(timer)
  }
}

// ------------------------------------------------------------- PDF window

/**
 * In the PDF window: fills the ide store with what the main window sends, and
 * has the store's actions carried out there. Returns a function that stops.
 */
export function followMainWindow(): () => void {
  const ask = (message: FromPdfWindow): void => window.api.pdfWindow.post(message)
  useIde.setState({
    compile: async (fromScratch = false) => ask({ type: 'compile', fromScratch }),
    stopCompile: async () => ask({ type: 'stop' }),
    setPane: (pane) => {
      useIde.setState({ pane })
      ask({ type: 'pane', pane })
    },
    openFile: async (file, position) =>
      ask({ type: 'jump', file, line: position?.line ?? null, column: position?.column ?? null }),
    clearCache: async () => ask({ type: 'clearCache' }),
    trustRc: async () => ask({ type: 'trustRc' })
  })

  const off = window.api.pdfWindow.onMessage((message) => {
    if (message.type === 'state') {
      const { name, ...rest } = message.patch
      useIde.setState(rest)
      if (name !== undefined) document.title = name ? `${name} – PDF` : 'Underleaf'
    } else if (message.type === 'highlight') {
      const { rects } = message
      if (rects.length === 0) {
        useApp.getState().notify('info', NO_MATCH_IN_PDF)
        return
      }
      useIde.setState({ pane: 'pdf' })
      requestAnimationFrame(() => pdfControl.highlight(rects))
    }
  })
  ask({ type: 'ready' })
  return off
}

// ---------------------------------------------------------------- SyncTeX

/** Shows the place in the PDF that the editor's cursor is at, in whichever window has the PDF. */
export async function syncToPdf(): Promise<void> {
  if (isPdfWindow) {
    window.api.pdfWindow.post({ type: 'syncToPdf' })
    return
  }
  const { projectId, open, setPane } = useIde.getState()
  const cursor = editor.cursor()
  if (!projectId || !open || open.kind !== 'text' || !cursor) return
  try {
    await editor.flush()
    const rects = await window.api.compile.syncToPdf(projectId, open.path, cursor.line, cursor.column)
    if (rects.length > 0) setPane('pdf')
    if (useIde.getState().pdfDetached) {
      // The PDF window shows the place, or says that there is none.
      window.api.pdfWindow.post({ type: 'highlight', rects })
    } else if (rects.length === 0) {
      useApp.getState().notify('info', NO_MATCH_IN_PDF)
    } else {
      // Give the PDF pane a frame to become visible before scrolling it.
      requestAnimationFrame(() => pdfControl.highlight(rects))
    }
  } catch (err) {
    notifyError(err)
  }
}

/** Jumps from a point in the PDF to the source line that produced it. */
export async function syncToSource(clientX: number, clientY: number): Promise<void> {
  const { projectId, openFile } = useIde.getState()
  const point = pdfControl.locate(clientX, clientY)
  if (!projectId || !point) return
  try {
    const target = await window.api.compile.syncToSource(projectId, point.page, point.x, point.y)
    if (!target) {
      useApp.getState().notify('info', 'No source location was found for this part of the PDF.')
      return
    }
    // In the PDF window, the main window opens it.
    await openFile(target.file, { line: target.line, column: target.column })
  } catch (err) {
    notifyError(err)
  }
}
