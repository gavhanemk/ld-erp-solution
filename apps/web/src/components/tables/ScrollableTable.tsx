'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * A table that scrolls sideways instead of losing its columns.
 *
 * It used to offer the scrollbar twice — a second one mirrored above the
 * header — but that bar sat between the filters and the column names and
 * read as a stray line across the table, so there is now just the one, under
 * the last row. Shift + mouse wheel and trackpad swipes scroll it from
 * anywhere over the table.
 *
 * The table inside must not be told to shrink to fit (no `w-full`) — this
 * only has something to scroll if the table is left free to be as wide as
 * its columns actually need. `min-w-full` on the table itself still lets it
 * fill a container wider than that.
 *
 * `fitScreen` (10 Dec 2026, the owner, Goods Receipt): the box is made no
 * taller than the screen leaves under its top edge, keeping that many pixels
 * free below it for what follows (the page numbers). A table box is otherwise
 * as tall as the whole screen (globals.css) but starts part-way down the page,
 * so its sideways bar sat under the fold until the page was scrolled. Fitted,
 * the bar is in view from the start. Measured again when the window or the
 * page above it changes size. Leave it out and nothing changes.
 *
 * `minHeight` (11 Dec 2026): the least it shrinks to when fitted, 320 unless
 * given. A page with a tall top (filters on two rows, tiles, a banner) on a
 * laptop screen passes less, so the bar still lands on screen.
 */
/**
 * The sideways bar, easy to find and to grab, as on Goods Receipt (owner, 10 Dec 2026): a little taller than the
 * app's own, on a track you can see. With `fitScreen` the box is no taller than the screen, so the bar is in view
 * without scrolling the page down first (owner, 24 Dec 2026: "keep the horizontal scroll bar accessible").
 */
export const EASY_SIDEWAYS_BAR = '[&::-webkit-scrollbar]:h-3 [&::-webkit-scrollbar-track]:bg-secondary [&::-webkit-scrollbar-track]:rounded-full'
/** Room kept under a fitted table for the page numbers. */
export const TABLE_FOOT_ROOM = 72

export function ScrollableTable({
  children,
  className,
  fitScreen,
  minHeight = 320,
}: {
  children: ReactNode
  className?: string
  fitScreen?: number
  minHeight?: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (fitScreen === undefined) return
    const el = box.current
    if (!el) return
    const fit = () => {
      // Where its top sits with the page scrolled to the start.
      const top = el.getBoundingClientRect().top + window.scrollY
      const next = Math.max(minHeight, Math.floor(window.innerHeight - top - fitScreen))
      setMaxHeight((prev) => (prev === next ? prev : next))
    }
    fit()
    window.addEventListener('resize', fit)
    const watch = new ResizeObserver(fit)
    watch.observe(document.body)
    return () => {
      window.removeEventListener('resize', fit)
      watch.disconnect()
    }
  }, [fitScreen, minHeight])

  return (
    <div ref={box} className={`overflow-x-auto ${className ?? ''}`} style={maxHeight ? { maxHeight } : undefined}>
      {children}
    </div>
  )
}
