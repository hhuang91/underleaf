// Updates, when the user asks for them (Help > Check for Updates, or
// Settings): the app never checks by itself.
//
// The Windows app that the installer installed downloads the new version and
// installs it: electron-updater runs the new installer once the app has quit,
// and starts the new version. Everywhere else the user is told that there is
// a new version and where to download it (see updateMode in ./updateInfo.ts).
// The releases are on GitHub; electron-builder writes where to find them into
// the app (app-update.yml), with the checksums of the files next to them in
// each release (latest.yml, latest-mac.yml).

import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { autoUpdater, CancellationToken, type AppUpdater, type ProgressInfo } from 'electron-updater'
import type { UpdateMode, UpdateStatus } from '@shared/types'
import { describeUpdateError, releasePage, RELEASES_URL } from './updateInfo'

export interface UpdateServiceOptions {
  mode: UpdateMode
  /** Passes the status on to the window. */
  onStatus(status: UpdateStatus): void
  /** An update server to use instead of GitHub, for tests (UNDERLEAF_UPDATE_URL). */
  testFeed?: string
}

export class UpdateService {
  private status: UpdateStatus = { state: 'idle' }
  private updater: AppUpdater | null = null
  private downloading: CancellationToken | null = null
  /** "Restart now" was chosen, and the app is quitting for it. */
  private restarting = false

  constructor(private readonly options: UpdateServiceOptions) {
    // The installer is started only once the app has quit all the way: its
    // windows closed, the editor's text saved, the versions and the settings
    // written. Started any earlier, it would close the app itself, before
    // that is done. (A listener added now comes before electron-updater's
    // own, which installs a downloaded update on quit without restarting.)
    // The installer is not silent: its progress window shows that the update
    // is under way during the seconds it takes (nothing else is on screen
    // then), and should it be unable to close something it says so instead
    // of giving up. It starts the new version when it is done.
    app.on('quit', () => {
      if (this.restarting && this.status.state === 'ready') this.client().quitAndInstall(false, true)
    })
  }

  get current(): UpdateStatus {
    return this.status
  }

  /** Asks for the latest release. Not while a download is under way or waiting to be installed. */
  async check(): Promise<UpdateStatus> {
    const busy = ['checking', 'downloading', 'ready']
    if (busy.includes(this.status.state)) return this.status
    this.set({ state: 'checking' })
    try {
      const result = await this.client().checkForUpdates()
      if (!result) throw new Error('This build of Underleaf cannot check for updates.')
      const { version } = result.updateInfo
      this.set(
        result.isUpdateAvailable
          ? { state: 'available', version, mode: this.options.mode, page: releasePage(version) }
          : { state: 'latest', version }
      )
    } catch (err) {
      this.set({ state: 'error', during: 'check', message: describeUpdateError(err), page: RELEASES_URL })
    }
    return this.status
  }

  /** Downloads the version that the last check found; resolves when that is done or failed. */
  async download(): Promise<void> {
    const found = this.status
    if (found.state !== 'available' || found.mode !== 'install') return
    const token = new CancellationToken()
    this.downloading = token
    this.set({ state: 'downloading', version: found.version, percent: 0 })
    try {
      await this.client().downloadUpdate(token)
      this.set({ state: 'ready', version: found.version })
    } catch (err) {
      this.set(
        token.cancelled
          ? found
          : { state: 'error', during: 'download', message: describeUpdateError(err), page: found.page }
      )
    } finally {
      if (this.downloading === token) this.downloading = null
    }
  }

  cancel(): void {
    this.downloading?.cancel()
  }

  /** Quits; when the app has, the installer puts the new version in place and starts it. */
  install(): void {
    if (this.status.state !== 'ready' || this.restarting) return
    this.restarting = true
    app.quit()
  }

  /** The user kept the app open after all (changes that could not be saved). */
  restartCancelled(): void {
    this.restarting = false
  }

  private set(status: UpdateStatus): void {
    this.status = status
    this.options.onStatus(status)
  }

  /** electron-updater, set up the first time the user asks for an update. */
  private client(): AppUpdater {
    if (this.updater) return this.updater
    const updater = autoUpdater
    updater.autoDownload = false
    // A downloaded version is installed when the app quits, if not before.
    updater.autoInstallOnAppQuit = true
    updater.disableWebInstaller = true
    updater.allowPrerelease = false
    // In tests, what it does goes to the output, which they show.
    updater.logger = this.options.testFeed ? console : null
    // Failures come back through the promises. An 'error' event that nothing
    // listens for would be thrown instead.
    updater.on('error', () => undefined)
    updater.on('download-progress', (progress: ProgressInfo) => {
      const percent = Math.floor(progress.percent)
      if (this.status.state === 'downloading' && percent !== this.status.percent) this.set({ ...this.status, percent })
    })
    // electron-updater keeps a random id in the user-data folder and sends it
    // with every request, for releases that go out to a share of the users at
    // a time (this app does not do that). A check should not identify the
    // installation that asks, so each request gets an id of its own.
    const staging = updater as unknown as { stagingUserIdPromise: { readonly value: Promise<string> } }
    staging.stagingUserIdPromise = {
      get value() {
        return Promise.resolve(randomUUID())
      }
    }
    if (this.options.testFeed) {
      updater.forceDevUpdateConfig = true
      updater.setFeedURL({ provider: 'generic', url: this.options.testFeed })
    }
    this.updater = updater
    return updater
  }
}
