// Where windows open, and what is remembered of where they were.

import type { WindowBounds } from '@shared/types'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Where a window is asked to open; without a position, the system places it. */
export type Placement = Rect | { width: number; height: number; x?: undefined; y?: undefined }

/**
 * Where to open a window that was at `saved` when it last closed. The screen
 * it was on may be gone (a laptop taken off its dock), so the position is kept
 * only if enough of the window's top edge is on one of `screens` (their work
 * areas) to grab it by; otherwise the system places it. Its size is limited
 * to the largest screen.
 */
export function restoredBounds(saved: WindowBounds, screens: Rect[]): Placement {
  if (screens.length === 0) return { width: saved.width, height: saved.height }
  const width = Math.min(saved.width, Math.max(...screens.map((s) => s.width)))
  const height = Math.min(saved.height, Math.max(...screens.map((s) => s.height)))
  if (saved.x === undefined || saved.y === undefined) return { width, height }
  const { x, y } = saved
  const grabbable = screens.some((s) => {
    const across = Math.min(x + width, s.x + s.width) - Math.max(x, s.x)
    const down = Math.min(y + 32, s.y + s.height) - Math.max(y, s.y)
    return across >= 100 && down >= 16
  })
  return grabbable ? { x, y, width, height } : { width, height }
}

/** The PDF window's place the first time: along the right side of the screen. */
export function besideBounds(screen: Rect): Rect {
  const width = Math.round(Math.min(screen.width, Math.max(560, screen.width * 0.45)))
  return { x: screen.x + screen.width - width, y: screen.y, width, height: screen.height }
}

/**
 * What to remember of a window that is at `now` and was opened at `placed`.
 * Where the user did not move or resize it, that is where it was put, not
 * where it says it is: with display scaling (Windows at 125 %, say), a window
 * comes out a few pixels larger than asked for, and would grow by that much
 * each time it opens.
 */
export function rememberedBounds(now: Rect, placed: Placement): Rect {
  const keep = (actual: number, asked: number | undefined): number =>
    asked !== undefined && Math.abs(actual - asked) <= 16 ? asked : actual
  return {
    x: keep(now.x, placed.x),
    y: keep(now.y, placed.y),
    width: keep(now.width, placed.width),
    height: keep(now.height, placed.height)
  }
}
