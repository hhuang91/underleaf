import { mdiAlertCircleOutline, mdiCheckCircle, mdiDownload, mdiLoading, mdiOpenInNew, mdiRefresh, mdiRestart } from '@mdi/js'
import { useApp } from '../stores/app'
import { useUpdates } from '../stores/updates'
import { Icon } from './Icon'
import { Modal } from './Modal'

const open = (url: string): void => void window.api.app.openExternal(url)

/** The disk image of the build for macOS 12 (named in electron-builder.macos12.yml). */
const macos12DiskImage = (version: string): string => `Underleaf-${version}-mac-x64-macos12.dmg`

/** Where the update check stands, and what can be done next. In Settings and in the dialog below. */
export function UpdatePanel(): React.JSX.Element {
  const status = useUpdates((s) => s.status)
  const check = useUpdates((s) => s.check)
  const download = useUpdates((s) => s.download)
  const cancel = useUpdates((s) => s.cancel)
  const install = useUpdates((s) => s.install)
  const current = useApp((s) => s.info?.version ?? '')
  const macos12 = useApp((s) => s.info?.macos12Build ?? null)

  let tone: 'ok' | 'error' | 'busy' | null = null
  let title: string
  let detail: React.ReactNode = null
  let actions: React.ReactNode

  switch (status.state) {
    case 'idle':
      title = `This is Underleaf ${current}.`
      actions = (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void check()}>
          <Icon path={mdiRefresh} size={16} />
          Check for updates
        </button>
      )
      break
    case 'checking':
      tone = 'busy'
      title = 'Checking for updates…'
      actions = null
      break
    case 'latest':
      tone = 'ok'
      title = `Underleaf ${current} is the latest version.`
      actions = (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void check()}>
          <Icon path={mdiRefresh} size={16} />
          Check again
        </button>
      )
      break
    case 'available':
      title = `Underleaf ${status.version} is available. You have ${current}.`
      if (status.mode === 'install') {
        detail = 'It is downloaded and installed over this version. Your projects and settings stay as they are.'
        actions = (
          <>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void download()}>
              <Icon path={mdiDownload} size={16} />
              Download and install
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => open(status.page)}>
              What is new
            </button>
          </>
        )
      } else {
        // The build for macOS 12 names its own disk image, on a Mac that cannot run the regular one.
        const diskImage =
          macos12 && !macos12.newerMac ? `the disk image for macOS 12 (${macos12DiskImage(status.version)})` : 'the disk image for your Mac'
        detail =
          status.mode === 'mac'
            ? `Download ${diskImage} from the release page, open it, and drag Underleaf to Applications to replace this version.`
            : status.mode === 'portable'
              ? 'Download the new portable app from the release page and use it instead of this one.'
              : 'Download it from the release page.'
        actions = (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => open(status.page)}>
            <Icon path={mdiOpenInNew} size={16} />
            Download
          </button>
        )
      }
      break
    case 'downloading':
      tone = 'busy'
      title = `Downloading Underleaf ${status.version}… ${status.percent} %`
      detail = (
        <div className="update-progress" role="progressbar" aria-valuenow={status.percent} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${status.percent}%` }} />
        </div>
      )
      actions = (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void cancel()}>
          Cancel
        </button>
      )
      break
    case 'ready':
      tone = 'ok'
      title = `Underleaf ${status.version} is ready to install.`
      detail =
        'Underleaf restarts to install it. If you would rather not restart now, it is installed the next time you quit Underleaf.'
      actions = (
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void install()}>
          <Icon path={mdiRestart} size={16} />
          Restart now
        </button>
      )
      break
    case 'error':
      tone = 'error'
      title =
        status.during === 'check'
          ? 'Could not check for updates.'
          : status.during === 'download'
            ? 'The update could not be downloaded.'
            : 'The update could not be installed.'
      detail = <span className="selectable">{status.message}</span>
      actions = (
        <>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void check()}>
            <Icon path={mdiRefresh} size={16} />
            Try again
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => open(status.page)}>
            Releases on GitHub
          </button>
        </>
      )
      break
  }

  return (
    <div className="update-panel" data-state={status.state}>
      <div className="update-status">
        {tone === 'busy' && <Icon path={mdiLoading} size={18} spin />}
        {tone === 'ok' && <Icon path={mdiCheckCircle} size={18} className="update-ok" />}
        {tone === 'error' && <Icon path={mdiAlertCircleOutline} size={18} className="update-error" />}
        <div className="update-text">
          <div className="update-title">{title}</div>
          {detail && <div className="hint">{detail}</div>}
        </div>
      </div>
      {actions && <div className="settings-actions">{actions}</div>}
      {macos12 && (
        <p className="hint update-note">
          This is the build for macOS 12. Its browser engine (Electron {Number.parseInt(macos12.electron, 10)}) gets no
          security fixes after January 2027.
          {macos12.newerMac &&
            ' This Mac runs a newer macOS: the regular build, which keeps getting them, suits it better. It is on the same release page.'}
        </p>
      )}
    </div>
  )
}

/** The dialog of Help > Check for Updates. */
export function UpdatesModal(): React.JSX.Element {
  const hide = useUpdates((s) => s.hideDialog)
  return (
    <Modal
      title="Updates"
      onClose={hide}
      footer={
        <button type="button" className="btn btn-secondary" onClick={hide}>
          Close
        </button>
      }
    >
      <UpdatePanel />
    </Modal>
  )
}
