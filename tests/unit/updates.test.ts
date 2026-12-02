import { describe, expect, it } from 'vitest'
import { describeUpdateError, releasePage, updateMode } from '../../src/main/updateInfo'

describe('updates', () => {
  it('lets only the installed Windows app install updates itself', () => {
    const installed = { isPackaged: true, installed: true }
    expect(updateMode('win32', installed, {})).toBe('install')
    // A packaged app that runs from somewhere else (a build folder): the
    // installer would replace the installed one instead.
    expect(updateMode('win32', { isPackaged: true, installed: false }, {})).toBe('manual')
    // The portable app's launcher says what it is.
    expect(updateMode('win32', installed, { PORTABLE_EXECUTABLE_FILE: 'D:\\Underleaf-portable.exe' })).toBe('portable')
    // macOS installs only updates signed with a Developer ID, which these builds are not.
    expect(updateMode('darwin', installed, {})).toBe('mac')
    expect(updateMode('win32', { isPackaged: false, installed: false }, {})).toBe('manual')
    expect(updateMode('linux', installed, {})).toBe('manual')
  })

  it('points to the page of a release', () => {
    expect(releasePage('0.5.0')).toBe('https://github.com/hhuang91/underleaf/releases/tag/v0.5.0')
    expect(releasePage('1.0.0-beta.1')).toBe('https://github.com/hhuang91/underleaf/releases/tag/v1.0.0-beta.1')
  })

  it('says what went wrong in words', () => {
    expect(describeUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toMatch(/could not be reached/)
    expect(describeUpdateError(new Error('getaddrinfo ENOTFOUND github.com'))).toMatch(/could not be reached/)
    expect(describeUpdateError(new Error('sha512 checksum mismatch, expected abc, got def'))).toMatch(/damaged/)
    expect(
      describeUpdateError(
        new Error('Cannot find latest.yml in the latest release artifacts (https://github.com/x/y/releases/download/v1.0.0/latest.yml): HttpError: 404')
      )
    ).toMatch(/no update information/)
    // Anything else: its first line, not a stack trace or a server's whole answer.
    const long = describeUpdateError(new Error(`${'x'.repeat(400)}\n    at somewhere (file.js:1:1)`))
    expect(long).toHaveLength(301)
    expect(long.endsWith('…')).toBe(true)
    expect(describeUpdateError('plain text')).toBe('plain text')
    expect(describeUpdateError(new Error(''))).toBe('Unknown error')
  })
})
