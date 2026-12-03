import { useEffect, useRef, useState } from 'react'
import { unifiedMergeView } from '@codemirror/merge'
import { EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { mdiAlertOutline } from '@mdi/js'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { languageFor } from '../editor/controller'
import { editorTheme } from '../editor/themes'
import { baseName, errorMessage } from '../lib/util'
import { notifyError, useApp, useSettings } from '../stores/app'
import { useIde } from '../stores/ide'

type Versions = { path: string; disk: string; mine: string }

/**
 * Shown above the editor when the open file was changed outside the app (in
 * the terminal, say) while it had unsaved edits. Neither version need be
 * lost: keeping mine keeps the other one as a version in History first (where
 * the project has versions), and taking the one on disk is an edit that Undo
 * takes back.
 */
export function ConflictBar(): React.JSX.Element | null {
  const conflict = useIde((s) => s.conflict)
  const openPath = useIde((s) => s.open?.path ?? null)
  const [busy, setBusy] = useState(false)
  const [compare, setCompare] = useState<Versions | null>(null)

  if (!conflict || conflict !== openPath) return null

  const resolve = async (choice: 'mine' | 'theirs'): Promise<void> => {
    setBusy(true)
    try {
      const kept = await useIde.getState().resolveConflict(choice)
      setCompare(null)
      const name = baseName(conflict)
      if (choice === 'theirs') {
        useApp.getState().notify('success', `Took the version of ${name} on disk. Undo brings your edits back.`)
      } else if (kept) {
        useApp.getState().notify('success', `Kept your version of ${name}. The other one is in History.`)
      } else {
        // No version could hold it (versions are off for this project, say): say so.
        useApp.getState().notify('info', `Kept your version of ${name}. The other one could not be kept in History.`)
      }
    } catch (err) {
      useApp.getState().notify('error', `Could not do that: ${errorMessage(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const showCompare = async (): Promise<void> => {
    try {
      setCompare(await useIde.getState().conflictVersions())
    } catch (err) {
      notifyError(err)
    }
  }

  return (
    <>
      <div className="editor-notice conflict-notice" role="alert">
        <Icon path={mdiAlertOutline} size={18} />
        <span>
          <strong>{baseName(conflict)}</strong> was changed outside Underleaf (in the terminal, say) while you were
          editing it. Your edits are not saved until you choose which version to keep.
        </span>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void showCompare()}>
          Compare
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void resolve('theirs')}>
          Use the version on disk
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void resolve('mine')}>
          Keep mine
        </button>
      </div>
      {compare && (
        <Modal
          title={`Two versions of ${baseName(compare.path)}`}
          wide
          busy={busy}
          onClose={() => setCompare(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setCompare(null)}>
                Close
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void resolve('theirs')}>
                Use the version on disk
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void resolve('mine')}>
                Keep mine
              </button>
            </>
          }
        >
          <p className="muted conflict-legend">
            <span className="conflict-removed">Red</span>: only in the version on disk.{' '}
            <span className="conflict-added">Green</span>: only in yours.
          </p>
          <VersionsDiff versions={compare} />
        </Modal>
      )}
    </>
  )
}

function VersionsDiff({ versions }: { versions: Versions }): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const { theme, fontSize, fontFamily, lineHeight } = useSettings().editor

  useEffect(() => {
    if (!host.current) return
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: versions.mine,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          lineNumbers(),
          EditorView.lineWrapping,
          languageFor(versions.path),
          editorTheme(theme, { fontSize, fontFamily, lineHeight }),
          unifiedMergeView({
            original: versions.disk,
            mergeControls: false,
            gutter: true,
            highlightChanges: true,
            collapseUnchanged: { margin: 3, minSize: 8 }
          })
        ]
      })
    })
    return () => view.destroy()
  }, [versions, theme, fontSize, fontFamily, lineHeight])

  return <div ref={host} className="conflict-diff selectable" />
}
