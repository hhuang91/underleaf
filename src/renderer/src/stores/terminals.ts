// The terminals of the open project, in the panel under the editor. Their
// shells run in the main process (src/main/terminals.ts), in the project's
// folder; they end when the project is closed.

import { create } from 'zustand'
import { errorMessage } from '../lib/util'
import { useApp } from './app'
import { createView, disposeView, listenToShells, noteInView, type TerminalLook } from '../ide/terminalViews'

export interface TerminalTab {
  id: string
  /** As its tab shows it: the shell, numbered when there are several. */
  label: string
  /** Exit code of a shell that failed as it started (any other that ends closes its tab). */
  ended: number | null
  /** When it was started (Date.now()). */
  startedAt: number
}

/** A shell that ends with an error sooner than this after it started failed to start. */
const STARTING_MS = 5000

/** Bumped when all terminals are closed (the project closes): a shell that was still starting then is not wanted. */
let generation = 0

interface TerminalsState {
  /** The panel is shown. */
  open: boolean
  tabs: TerminalTab[]
  active: string | null
  /** A shell is being started. */
  starting: boolean
  /**
   * Counts the user's requests for a terminal (opening the panel, picking or
   * adding one): the active terminal gets the keyboard when it changes, and
   * not merely because a terminal that ended by itself was closed.
   */
  focusRequest: number
  /** Shows the panel, with a terminal in it. */
  show(projectId: string): Promise<void>
  hide(): void
  toggle(projectId: string): Promise<void>
  /** Starts another terminal. */
  add(projectId: string): Promise<void>
  select(id: string): void
  close(id: string): void
  /** Ends every terminal (the project closes). */
  closeAll(): void
  /** Terminals whose shell is still running. */
  running(): number
}

/** The editor's font and the app's colours, which the terminals take. */
export function terminalLook(): TerminalLook {
  const settings = useApp.getState().settings
  return {
    fontFamily: settings?.editor.fontFamily ?? 'monaco',
    fontSize: settings?.editor.fontSize ?? 13,
    theme: settings?.overallTheme ?? 'default'
  }
}

export const useTerminals = create<TerminalsState>((set, get) => {
  const onEnded = (id: string, exitCode: number): void => {
    const tab = get().tabs.find((t) => t.id === id)
    if (!tab) return
    // "exit" ends a shell with the status of the last command, so an error
    // code alone says little. One that fails as it starts stays, with what it
    // wrote, so that the user can see why.
    if (exitCode === 0 || Date.now() - tab.startedAt > STARTING_MS) {
      get().close(id)
      return
    }
    noteInView(id, `\r\n\x1b[31m[The shell ended with exit code ${exitCode}. Close this tab, or open another terminal.]\x1b[0m\r\n`)
    set({ tabs: get().tabs.map((t) => (t.id === id ? { ...t, ended: exitCode } : t)) })
  }

  return {
    open: false,
    tabs: [],
    active: null,
    starting: false,
    focusRequest: 0,

    async show(projectId) {
      set({ open: true, focusRequest: get().focusRequest + 1 })
      if (get().tabs.length === 0) await get().add(projectId)
    },

    hide() {
      set({ open: false })
    },

    async toggle(projectId) {
      if (get().open) get().hide()
      else await get().show(projectId)
    },

    async add(projectId) {
      if (get().starting) return
      set({ starting: true })
      const started = generation
      try {
        listenToShells(onEnded)
        const info = await window.api.terminals.create(projectId, 80, 24)
        if (generation !== started) {
          // The project closed while the shell was starting.
          void window.api.terminals.kill(info.id).catch(() => undefined)
          return
        }
        createView(info.id, terminalLook())
        const same = get().tabs.filter((t) => t.label === info.name || t.label.startsWith(`${info.name} `)).length
        const label = same === 0 ? info.name : `${info.name} ${same + 1}`
        set({
          tabs: [...get().tabs, { id: info.id, label, ended: null, startedAt: Date.now() }],
          active: info.id,
          open: true,
          focusRequest: get().focusRequest + 1
        })
      } catch (err) {
        useApp.getState().notify('error', `The terminal could not be started: ${errorMessage(err)}`)
        if (get().tabs.length === 0) set({ open: false })
      } finally {
        set({ starting: false })
      }
    },

    select(id) {
      set({ active: id, focusRequest: get().focusRequest + 1 })
    },

    close(id) {
      void window.api.terminals.kill(id).catch(() => undefined)
      disposeView(id)
      const tabs = get().tabs.filter((t) => t.id !== id)
      const active = get().active === id ? (tabs[tabs.length - 1]?.id ?? null) : get().active
      set({ tabs, active, open: get().open && tabs.length > 0 })
    },

    closeAll() {
      generation++
      for (const tab of get().tabs) {
        void window.api.terminals.kill(tab.id).catch(() => undefined)
        disposeView(tab.id)
      }
      set({ tabs: [], active: null, open: false })
    },

    running() {
      return get().tabs.filter((t) => t.ended === null).length
    }
  }
})
