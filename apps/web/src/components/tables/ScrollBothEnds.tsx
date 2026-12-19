'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

const endsOf = (b: HTMLElement) => ({ start: b.scrollLeft <= 1, end: b.scrollLeft >= b.scrollWidth - b.clientWidth - 1 })
/** The table boxes' own cap (globals.css): the screen under the 64px top bar, with air. */
const CAP_OFF = 136
const AIR = 12
const MIN_BOX = 200

/**
 * A wide table with one sideways scrollbar — its own, along its foot — kept
 * on screen while the first rows are (owner, 19 Dec 2026: "keep only one
 * scrollbar that is at footer and make it accessible from top first row
 * also"): the box ends at the bottom of the screen, its rows scrolling inside
 * it, and grows to its usual height as the page is scrolled up to it. ‹ ›
 * above the table move it a column at a time. The arrows show only while the
 * table is wider than its box.
 */
export function ScrollBothEnds({ children }: { children: React.ReactNode }) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [overflows, setOverflows] = useState(false)
  const [ends, setEnds] = useState({ start: true, end: false })

  const readEnds = (b: HTMLElement) => {
    const n = endsOf(b)
    setEnds((p) => (p.start === n.start && p.end === n.end ? p : n))
  }

  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    // The box no taller than reaches the bottom of the screen from where it starts, so its foot — and its scrollbar — stay in view.
    let frame = 0
    const fit = () => {
      frame = 0
      const top = body.getBoundingClientRect().top
      const vh = window.innerHeight
      if (top >= vh) return
      const room = vh - Math.max(top, 0) - AIR
      body.style.maxHeight = `${Math.max(MIN_BOX, Math.min(vh - CAP_OFF, room))}px`
    }
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(fit)
    }
    const measure = () => {
      setOverflows(body.scrollWidth > body.clientWidth + 1)
      const n = endsOf(body)
      setEnds((p) => (p.start === n.start && p.end === n.end ? p : n))
      soon()
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(body)
    if (body.firstElementChild) watch.observe(body.firstElementChild)
    // Capture: the page may scroll on the window or on the layout's main box.
    window.addEventListener('scroll', soon, { capture: true, passive: true })
    window.addEventListener('resize', soon)
    return () => {
      watch.disconnect()
      window.removeEventListener('scroll', soon, { capture: true })
      window.removeEventListener('resize', soon)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  // Where the last arrow press is taking the table, for a moment: a quick
  // second press steps on from there, not from partway through the glide.
  const aim = useRef<{ x: number; until: number } | null>(null)

  /**
   * One column at a time (19 Dec 2026: a screen at a time jumped too many):
   * the next column lined up at the left edge — past any columns held still
   * there (data-freeze), not under them.
   */
  const step = (dir: 1 | -1) => {
    const b = bodyRef.current
    if (!b) return
    const max = b.scrollWidth - b.clientWidth
    const from = aim.current && Date.now() < aim.current.until ? aim.current.x : b.scrollLeft
    // Where each column starts, from the widths (a held column's own position moves as it is held).
    const heads = [...(b.querySelector('thead tr:last-child')?.children ?? [])] as HTMLElement[]
    let heldWidth = 0
    for (const th of heads) {
      if (!th.dataset.freeze?.startsWith('l')) break
      heldWidth += th.offsetWidth
    }
    const moving: number[] = []
    let run = 0
    for (const th of heads) {
      if (!th.dataset.freeze) moving.push(run - heldWidth)
      run += th.offsetWidth
    }
    let x: number
    if (!moving.length) x = from + dir * 160
    else if (dir > 0) x = moving.find((l) => l > from + 1) ?? max
    else x = [...moving].reverse().find((l) => l < from - 1) ?? 0
    x = Math.max(0, Math.min(max, Math.round(x)))
    aim.current = { x, until: Date.now() + 450 }
    b.scrollTo({ left: x, behavior: 'smooth' })
  }

  const ARROW = 'btn-secondary h-7 w-8 shrink-0 justify-center p-0 disabled:opacity-40'
  return (
    <>
      <div className={overflows ? 'flex justify-end gap-1.5 px-2 py-1' : 'hidden'}>
        <button type="button" className={ARROW} onClick={() => step(-1)} disabled={ends.start} aria-label="Move the table left" title="Previous column">
          <ChevronLeft size={16} />
        </button>
        <button type="button" className={ARROW} onClick={() => step(1)} disabled={ends.end} aria-label="Move the table right" title="Next column">
          <ChevronRight size={16} />
        </button>
      </div>
      <div ref={bodyRef} className="overflow-x-auto" onScroll={() => bodyRef.current && readEnds(bodyRef.current)}>
        {children}
      </div>
    </>
  )
}
