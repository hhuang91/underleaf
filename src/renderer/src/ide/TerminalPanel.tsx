import { useEffect, useLayoutEffect, useRef } from 'react'
import { mdiChevronDown, mdiClose, mdiConsoleLine, mdiPlus } from '@mdi/js'
import { Icon } from '../components/Icon'
import { editor } from '../editor/controller'
import { cx } from '../lib/util'
import { useApp, useSettings } from '../stores/app'
import { useHistory } from '../stores/history'
import { useIde } from '../stores/ide'
import { terminalLook, useTerminals } from '../stores/terminals'
import { fitView, focusView, restyleViews, showView } from './terminalViews'

/** Shows or hides the terminal panel (Ctrl+`). Hiding it gives the editor the keys back. */
export async function toggleTerminal(): Promise<void> {
  const projectId = useIde.getState().projectId
  if (!projectId) return
  const terminals = useTerminals.getState()
  const history = useHistory.getState()
  const pdfOnly = useApp.getState().settings?.layout.view === 'pdf' && !useIde.getState().pdfDetached
  if (terminals.open && !history.open && !pdfOnly) {
    terminals.hide()
    editor.focus()
    return
  }
  // The panel is in the editor's column: bring that back if it is out of sight.
  if (history.open) history.hide()
  if (pdfOnly) void useApp.getState().patchSettings({ layout: { view: 'split' } })
  await terminals.show(projectId)
}

/** Nothing has the keyboard (what had it was removed or hidden). */
const keyboardIsNowhere = (): boolean => !document.activeElement || document.activeElement === document.body

/**
 * The terminals, in the lower part of the editor column. It stays in the page
 * while hidden, so that the terminals keep what they show.
 */
export function TerminalPanel({ height }: { height: number }): React.JSX.Element {
  const open = useTerminals((s) => s.open)
  const tabs = useTerminals((s) => s.tabs)
  const active = useTerminals((s) => s.active)
  const starting = useTerminals((s) => s.starting)
  const focusRequest = useTerminals((s) => s.focusRequest)
  const projectId = useIde((s) => s.projectId)
  const { fontFamily, fontSize } = useSettings().editor
  const theme = useSettings().overallTheme
  const hostRef = useRef<HTMLDivElement>(null)
  const focusSeen = useRef(focusRequest)
  const wasOpen = useRef(open)

  // The active terminal's screen goes into the panel, at the panel's size. It
  // gets the keyboard when the user asked for a terminal, or when nothing has
  // the keyboard (the terminal that had it ended); not otherwise, so that a
  // terminal that ends by itself does not take the keys from the editor.
  useLayoutEffect(() => {
    if (!open || !active || !hostRef.current) return
    showView(active, hostRef.current)
    const asked = focusRequest !== focusSeen.current
    focusSeen.current = focusRequest
    if (asked || keyboardIsNowhere()) focusView(active)
  }, [open, active, tabs.length, focusRequest])

  // The last terminal closed while it had the keyboard: back to the editor.
  useEffect(() => {
    const closed = wasOpen.current && !open
    wasOpen.current = open
    if (closed && keyboardIsNowhere()) editor.focus()
  }, [open])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const current = useTerminals.getState().active
        if (current) fitView(current)
      })
    })
    observer.observe(host)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  useEffect(() => restyleViews(terminalLook()), [fontFamily, fontSize, theme])

  const { select, close, add, hide } = useTerminals.getState()

  return (
    <div className="terminal-panel" style={{ height, display: open ? undefined : 'none' }}>
      <div className="terminal-tabs" role="tablist" aria-label="Terminals">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            tabIndex={0}
            aria-selected={tab.id === active}
            className={cx('terminal-tab', tab.id === active && 'active', tab.ended !== null && 'ended')}
            onClick={() => select(tab.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') select(tab.id)
            }}
          >
            <Icon path={mdiConsoleLine} size={14} />
            <span className="truncate">{tab.label}</span>
            <button
              type="button"
              className="icon-btn"
              title="Close this terminal"
              aria-label={`Close ${tab.label}`}
              onClick={(e) => {
                e.stopPropagation()
                close(tab.id)
              }}
            >
              <Icon path={mdiClose} size={14} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="icon-btn"
          title="New terminal"
          aria-label="New terminal"
          disabled={starting || !projectId}
          onClick={() => projectId && void add(projectId)}
        >
          <Icon path={mdiPlus} size={16} />
        </button>
        <span className="toolbar-gap" />
        <button
          type="button"
          className="icon-btn"
          title="Hide the terminal (Ctrl+`)"
          aria-label="Hide the terminal"
          onClick={() => {
            hide()
            editor.focus()
          }}
        >
          <Icon path={mdiChevronDown} size={18} />
        </button>
      </div>
      <div className="terminal-host" ref={hostRef} />
    </div>
  )
}
