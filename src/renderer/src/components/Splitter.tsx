import { useRef } from 'react'
import { cx } from '../lib/util'

interface SplitterProps {
  className?: string
  /**
   * 'vertical' (the default): a vertical divider dragged left and right.
   * 'horizontal': a horizontal one dragged up and down.
   */
  orientation?: 'vertical' | 'horizontal'
  onStart: () => void
  /** Distance from where the drag started, along the way the divider moves (right or down is positive). */
  onDrag: (delta: number) => void
  onEnd: () => void
  onDoubleClick?: () => void
  children?: React.ReactNode
}

/** A divider between two panes that can be dragged to resize them. */
export function Splitter({
  className,
  orientation = 'vertical',
  onStart,
  onDrag,
  onEnd,
  onDoubleClick,
  children
}: SplitterProps): React.JSX.Element {
  const start = useRef<number | null>(null)
  const rows = orientation === 'horizontal'
  const at = (e: React.PointerEvent): number => (rows ? e.clientY : e.clientX)
  const stop = (): void => {
    start.current = null
    document.body.classList.remove('resizing', 'resizing-rows')
    onEnd()
  }

  return (
    <div
      className={cx('splitter', rows && 'horizontal', className)}
      role="separator"
      aria-orientation={orientation}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = at(e)
        document.body.classList.add('resizing')
        if (rows) document.body.classList.add('resizing-rows')
        onStart()
      }}
      onPointerMove={(e) => {
        if (start.current !== null) onDrag(at(e) - start.current)
      }}
      onPointerUp={(e) => {
        if (start.current === null) return
        e.currentTarget.releasePointerCapture(e.pointerId)
        stop()
      }}
      onPointerCancel={() => {
        if (start.current !== null) stop()
      }}
      onDoubleClick={onDoubleClick}
    >
      {children}
    </div>
  )
}
