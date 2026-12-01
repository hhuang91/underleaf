import { describe, expect, it } from 'vitest'
import { checkFromPdfWindow, checkToPdfWindow } from '../../src/main/pdfWindow'
import { besideBounds, rememberedBounds, restoredBounds } from '../../src/main/windowPlacement'

describe('messages for the PDF window', () => {
  it('lets the state through, in parts', () => {
    const pdf = { version: 1700000000000, data: new Uint8Array([37, 80, 68, 70]) }
    const patch = { compiling: true, progress: 'Running pdflatex', pdf, pane: 'logs' }
    expect(checkToPdfWindow({ type: 'state', patch })).toEqual({ type: 'state', patch })
    expect(checkToPdfWindow({ type: 'state', patch: {} })).toEqual({ type: 'state', patch: {} })
    const all = {
      projectId: 'abc',
      name: 'Paper',
      pdf: null,
      pane: 'pdf',
      compiling: false,
      progress: '',
      progressNote: '',
      loading: false,
      rootDoc: null,
      result: { status: 'success' }
    }
    expect(checkToPdfWindow({ type: 'state', patch: all })).toEqual({ type: 'state', patch: all })
  })

  it('refuses state it does not know, or of the wrong kind', () => {
    // Anything else would end up in the PDF window's store.
    expect(checkToPdfWindow({ type: 'state', patch: { compile: 'x' } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: { toString: 'x' } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: { compiling: 'yes' } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: { pane: 'editor' } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: { pdf: { version: Number.NaN, data: new Uint8Array(4) } } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: { pdf: { version: 1, data: [37, 80] } } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: { pdf: 1700000000000 } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: { result: [] } })).toBeNull()
    expect(checkToPdfWindow({ type: 'state', patch: null })).toBeNull()
    expect(checkToPdfWindow({ type: 'state' })).toBeNull()
  })

  it('lets places in the PDF through', () => {
    const rects = [{ page: 2, x: 72, y: 100.5, width: 300, height: 12 }]
    expect(checkToPdfWindow({ type: 'highlight', rects })).toEqual({ type: 'highlight', rects })
    // None found: the PDF window says so.
    expect(checkToPdfWindow({ type: 'highlight', rects: [] })).toEqual({ type: 'highlight', rects: [] })
    expect(checkToPdfWindow({ type: 'highlight', rects: [{ page: 2, x: 72 }] })).toBeNull()
    expect(checkToPdfWindow({ type: 'highlight', rects: 'all' })).toBeNull()
  })

  it('refuses what only goes the other way, and anything unknown', () => {
    expect(checkToPdfWindow({ type: 'compile', fromScratch: false })).toBeNull()
    expect(checkToPdfWindow({ type: 'jump', file: 'main.tex', line: 3, column: 0 })).toBeNull()
    expect(checkToPdfWindow({ type: 'closed' })).toBeNull()
    expect(checkToPdfWindow('state')).toBeNull()
    expect(checkToPdfWindow(null)).toBeNull()
  })
})

describe('messages from the PDF window', () => {
  it('lets the requests through', () => {
    for (const type of ['ready', 'stop', 'clearCache', 'trustRc', 'syncToPdf']) {
      expect(checkFromPdfWindow({ type, extra: 1 })).toEqual({ type })
    }
    expect(checkFromPdfWindow({ type: 'compile', fromScratch: true })).toEqual({ type: 'compile', fromScratch: true })
    expect(checkFromPdfWindow({ type: 'compile' })).toEqual({ type: 'compile', fromScratch: false })
    expect(checkFromPdfWindow({ type: 'compile', fromScratch: 'yes' })).toEqual({ type: 'compile', fromScratch: false })
    expect(checkFromPdfWindow({ type: 'pane', pane: 'logs' })).toEqual({ type: 'pane', pane: 'logs' })
    expect(checkFromPdfWindow({ type: 'pane', pane: 'editor' })).toBeNull()
  })

  it('checks where to jump to', () => {
    expect(checkFromPdfWindow({ type: 'jump', file: 'chapters/intro.tex', line: 12, column: 4 })).toEqual({
      type: 'jump',
      file: 'chapters/intro.tex',
      line: 12,
      column: 4
    })
    // A log entry may name a file without a line.
    expect(checkFromPdfWindow({ type: 'jump', file: 'main.tex', line: null, column: null })).toEqual({
      type: 'jump',
      file: 'main.tex',
      line: null,
      column: null
    })
    expect(checkFromPdfWindow({ type: 'jump', file: 'main.tex', line: -3, column: 'x' })).toEqual({
      type: 'jump',
      file: 'main.tex',
      line: null,
      column: null
    })
    expect(checkFromPdfWindow({ type: 'jump', file: '', line: 1 })).toBeNull()
    expect(checkFromPdfWindow({ type: 'jump', file: 7, line: 1 })).toBeNull()
    expect(checkFromPdfWindow({ type: 'jump', file: 'a'.repeat(5000), line: 1 })).toBeNull()
  })

  it('refuses what only goes the other way, and anything unknown', () => {
    // "closed" comes from the main process itself, never from the PDF window.
    expect(checkFromPdfWindow({ type: 'closed' })).toBeNull()
    expect(checkFromPdfWindow({ type: 'state', patch: {} })).toBeNull()
    expect(checkFromPdfWindow({ type: 'highlight', rects: [] })).toBeNull()
    expect(checkFromPdfWindow({ type: 'quit' })).toBeNull()
    expect(checkFromPdfWindow(undefined)).toBeNull()
  })
})

describe('where a window opens', () => {
  const laptop = { x: 0, y: 0, width: 1920, height: 1040 }
  const monitor = { x: 1920, y: -200, width: 2560, height: 1400 }

  it('goes back where it was', () => {
    const saved = { x: 2400, y: 0, width: 1000, height: 1300, maximized: false }
    expect(restoredBounds(saved, [laptop, monitor])).toEqual({ x: 2400, y: 0, width: 1000, height: 1300 })
    // Mostly off the screen, but its top edge can still be grabbed.
    expect(restoredBounds({ ...saved, x: 1800, y: 900 }, [laptop])).toEqual({ x: 1800, y: 900, width: 1000, height: 1040 })
  })

  it('lets the system place it when the screen it was on is gone', () => {
    const saved = { x: 2400, y: 0, width: 1000, height: 1300, maximized: false }
    expect(restoredBounds(saved, [laptop])).toEqual({ width: 1000, height: 1040 })
    // Only its bottom is on a screen: the title bar is out of reach.
    expect(restoredBounds({ ...saved, x: 100, y: -1200 }, [laptop])).toEqual({ width: 1000, height: 1040 })
    // Just a sliver of the top edge is not enough to grab it by.
    expect(restoredBounds({ ...saved, x: 1880, y: 10 }, [laptop])).toEqual({ width: 1000, height: 1040 })
  })

  it('keeps the size when there is no position or no screen', () => {
    expect(restoredBounds({ width: 800, height: 600, maximized: true }, [laptop])).toEqual({ width: 800, height: 600 })
    expect(restoredBounds({ x: 5, y: 5, width: 800, height: 600, maximized: false }, [])).toEqual({ width: 800, height: 600 })
  })

  it('puts the PDF window along the right side of the screen the first time', () => {
    expect(besideBounds(laptop)).toEqual({ x: 1056, y: 0, width: 864, height: 1040 })
    expect(besideBounds(monitor)).toEqual({ x: 3328, y: -200, width: 1152, height: 1400 })
    // Never narrower than a page can be read at, nor wider than the screen.
    expect(besideBounds({ x: 0, y: 0, width: 1000, height: 700 })).toEqual({ x: 440, y: 0, width: 560, height: 700 })
    expect(besideBounds({ x: 0, y: 0, width: 500, height: 700 })).toEqual({ x: 0, y: 0, width: 500, height: 700 })
  })
})

describe('where a window is remembered', () => {
  const placed = { x: 1126, y: 0, width: 922, height: 1104 }

  it('as it was put when it was not moved or resized', () => {
    // Windows at 125 % makes it a few pixels wider than asked for; remembering
    // that would make it grow each time it opens.
    expect(rememberedBounds({ x: 1126, y: 0, width: 927, height: 1104 }, placed)).toEqual(placed)
  })

  it('where the user put it otherwise, one side at a time', () => {
    expect(rememberedBounds({ x: 2100, y: 40, width: 927, height: 1104 }, placed)).toEqual({
      x: 2100,
      y: 40,
      width: 922,
      height: 1104
    })
    expect(rememberedBounds({ x: 1126, y: 0, width: 700, height: 1104 }, placed)).toEqual({ ...placed, width: 700 })
  })

  it('takes the position from the window when the system placed it', () => {
    expect(rememberedBounds({ x: 304, y: 102, width: 1440, height: 904 }, { width: 1440, height: 900 })).toEqual({
      x: 304,
      y: 102,
      width: 1440,
      height: 900
    })
  })
})
