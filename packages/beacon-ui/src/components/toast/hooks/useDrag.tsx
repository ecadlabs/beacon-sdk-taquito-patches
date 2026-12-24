import { useEffect, useLayoutEffect, useRef } from 'react'
import type { BeaconUiAction } from '../../../actions/registry'

/**
 * Turn mouse drags on the toast into `toast/move` actions. The toast registers the handler, so a
 * drag and `dispatchBeaconUiAction({ type: 'toast/move', x, y })` move it the same way.
 *
 * @param dispatchOwnAction runs the `toast/move` registration of the toast that is dragged
 * @param resetTrigger changing it ends a drag in progress
 * @param offset the toast's current offset, where the next drag starts from
 * @param enabled false returns no handlers (touch devices)
 */
export const useDrag = (
  dispatchOwnAction: (action: BeaconUiAction) => boolean,
  resetTrigger: boolean | undefined,
  offset: [number, number],
  enabled = true
): { onMouseDown?: (e: React.MouseEvent) => void } => {
  const dragRef = useRef({
    startX: 0,
    startY: 0,
    minX: -Infinity,
    maxX: Infinity,
    minY: -Infinity,
    maxY: Infinity,
    isDragging: false
  })
  const offsetRef = useRef(offset)
  useLayoutEffect(() => {
    offsetRef.current = offset
  })

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    const drag = dragRef.current
    const [offsetX, offsetY] = offsetRef.current
    drag.isDragging = true
    drag.startX = e.clientX - offsetX
    drag.startY = e.clientY - offsetY
    drag.minX = -Infinity
    drag.maxX = Infinity
    drag.minY = -Infinity
    drag.maxY = Infinity

    const rect = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.()
    if (rect && (rect.width > 0 || rect.height > 0)) {
      const baseLeft = rect.left - offsetX
      const baseTop = rect.top - offsetY
      drag.minX = -baseLeft
      drag.maxX = Math.max(-baseLeft, window.innerWidth - (rect.right - offsetX))
      drag.minY = -baseTop
      drag.maxY = Math.max(-baseTop, window.innerHeight - (rect.bottom - offsetY))
    }
  }

  useEffect(() => {
    const drag = dragRef.current
    drag.isDragging = false

    const handleMouseMove = (e: MouseEvent) => {
      if (!drag.isDragging) {
        return
      }
      dispatchOwnAction({
        type: 'toast/move',
        x: Math.min(drag.maxX, Math.max(drag.minX, e.clientX - drag.startX)),
        y: Math.min(drag.maxY, Math.max(drag.minY, e.clientY - drag.startY))
      })
    }
    const handleMouseUp = () => {
      drag.isDragging = false
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)

    return () => {
      drag.isDragging = false
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
  }, [resetTrigger, dispatchOwnAction])

  return enabled ? { onMouseDown: handleMouseDown } : {}
}
