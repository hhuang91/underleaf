import { useEffect } from 'react'
import { mdiLoading } from '@mdi/js'
import { Icon } from '../components/Icon'
import { Toasts } from '../components/Toasts'
import { cx, isMac } from '../lib/util'
import { useApp } from '../stores/app'
import { useIde } from '../stores/ide'
import { followMainWindow } from './pdfLink'
import { PdfPane } from './PdfPane'

/**
 * The whole page of the PDF window ("PDF in separate window"): the PDF pane of
 * the project that is open in the main window (see pdfLink.ts).
 */
export function PdfWindow(): React.JSX.Element {
  const ready = useApp((s) => s.ready)
  const fatal = useApp((s) => s.fatal)
  const theme = useApp((s) => s.settings?.overallTheme ?? 'default')
  const projectId = useIde((s) => s.projectId)

  useEffect(() => {
    void useApp.getState().init()
    return followMainWindow()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      // The same shortcuts as in the main window.
      if (key === 'enter' || key === 's') {
        e.preventDefault()
        void useIde.getState().compile()
      } else if (key === 'w' && !isMac) {
        // This window has no menu bar to close it from (on macOS the menu does it).
        e.preventDefault()
        void window.api.pdfWindow.close()
      }
    }
    // Dropping a file must not make the window navigate to it.
    const prevent = (e: DragEvent): void => e.preventDefault()
    window.addEventListener('keydown', onKey)
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  if (fatal) {
    return (
      <div className="splash">
        <div>
          <p>The PDF could not be shown.</p>
          <p className="selectable">{fatal}</p>
        </div>
      </div>
    )
  }

  return (
    <div className={cx('pdf-window', `theme-${theme}`)}>
      {ready && projectId ? (
        <PdfPane showSync inWindow />
      ) : (
        <div className="splash">
          <Icon path={mdiLoading} size={24} spin />
        </div>
      )}
      <Toasts />
    </div>
  )
}
