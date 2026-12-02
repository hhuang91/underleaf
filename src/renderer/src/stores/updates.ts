// "Check for Updates": the main process does the work (src/main/updates.ts)
// and reports where it stands; this store follows it for the screens that
// show it (Settings, and the dialog that Help > Check for Updates opens).

import { create } from 'zustand'
import type { UpdateStatus } from '@shared/types'
import { editor } from '../editor/controller'
import { errorMessage } from '../lib/util'
import { useApp } from './app'

interface UpdatesState {
  status: UpdateStatus
  /** The dialog of Help > Check for Updates is open. */
  dialog: boolean
  /** Follows the main process; returns a function that stops. */
  follow(): () => void
  /** Opens the dialog and checks. */
  showDialog(): void
  hideDialog(): void
  check(): Promise<void>
  download(): Promise<void>
  cancel(): Promise<void>
  /** Saves what the editor holds, then quits so that the update can be installed. */
  install(): Promise<void>
}

export const useUpdates = create<UpdatesState>((set, get) => {
  const fail = (err: unknown): void => useApp.getState().notify('error', errorMessage(err))

  return {
    status: { state: 'idle' },
    dialog: false,

    follow() {
      void window.api.updates
        .status()
        .then((status) => set({ status }))
        .catch(() => undefined)
      return window.api.updates.onStatus((status) => {
        const before = get().status.state
        set({ status })
        // A download finished while nothing shows it: say so.
        if (status.state === 'ready' && before === 'downloading' && !get().dialog) {
          useApp.getState().notify('success', `Underleaf ${status.version} is ready to install.`, {
            label: 'Restart now',
            run: () => void get().install()
          })
        }
      })
    },

    showDialog() {
      set({ dialog: true })
      void get().check()
    },

    hideDialog() {
      set({ dialog: false })
    },

    async check() {
      try {
        set({ status: await window.api.updates.check() })
      } catch (err) {
        fail(err)
      }
    },

    async download() {
      await window.api.updates.download().catch(fail)
    },

    async cancel() {
      await window.api.updates.cancel().catch(fail)
    },

    async install() {
      // Quitting saves the editor too, but a save that fails is better
      // reported here, before anything starts to close.
      if (!(await editor.flush())) {
        useApp
          .getState()
          .notify(
            'error',
            'The latest changes could not be saved, so Underleaf does not restart yet. Try again once they are saved.'
          )
        return
      }
      await window.api.updates.install().catch(fail)
    }
  }
})
