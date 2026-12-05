// The parts of the update check that do not need Electron (see ./updates.ts).

import type { UpdateMode } from '@shared/types'

/** Where the releases are published (also `publish` in electron-builder.yml). */
export const RELEASES_URL = 'https://github.com/hhuang91/underleaf/releases'

/** The page of a release: its notes and its files. */
export function releasePage(version: string): string {
  return `${RELEASES_URL}/tag/v${encodeURIComponent(version)}`
}

/**
 * How this copy of the app gets a new version. Only the Windows app that the
 * installer installed can install it by itself (`installed`: its uninstaller
 * is next to it). The installer always installs to the place of the installed
 * app, so a copy that runs from anywhere else, such as a build folder, must
 * not run it. macOS installs updates only when they are signed with an Apple
 * Developer ID (these builds are not), and the portable app cannot replace
 * the file it runs from; it says what it is through PORTABLE_EXECUTABLE_FILE,
 * which its launcher sets.
 */
export function updateMode(
  platform: NodeJS.Platform,
  copy: { isPackaged: boolean; installed: boolean },
  env: Record<string, string | undefined>
): UpdateMode {
  if (platform === 'darwin') return 'mac'
  if (platform !== 'win32') return 'manual'
  if (env['PORTABLE_EXECUTABLE_FILE']) return 'portable'
  return copy.isPackaged && copy.installed ? 'install' : 'manual'
}

/**
 * Whether this is the build for macOS 12 (electron-builder.macos12.yml): Macs
 * that cannot be updated to macOS 13 get a build on Electron 43, the last
 * version of Electron that runs on macOS 12; the regular builds use a newer
 * one. `darwinRelease` is what os.release() says (Darwin 22 is macOS 13):
 * `newerMac` when the Mac could run the regular build.
 */
export function macos12Build(
  platform: NodeJS.Platform,
  electron: string,
  darwinRelease: string
): { electron: string; newerMac: boolean } | null {
  if (platform !== 'darwin' || Number.parseInt(electron, 10) >= 44) return null
  return { electron, newerMac: Number.parseInt(darwinRelease, 10) >= 22 }
}

/** A message for the user about an update that could not be checked or downloaded. */
export function describeUpdateError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  if (/net::ERR_|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH/.test(text)) {
    return 'The update server could not be reached. Check the internet connection and try again.'
  }
  if (/checksum mismatch/i.test(text)) {
    return 'The download arrived damaged (it does not match its checksum). Please try again.'
  }
  if (/ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|Cannot find latest(-mac)?\.yml/i.test(text)) {
    return 'The latest release has no update information. Download it from the releases page instead.'
  }
  const first = text.split('\n')[0].trim() || 'Unknown error'
  return first.length > 300 ? `${first.slice(0, 300)}…` : first
}
