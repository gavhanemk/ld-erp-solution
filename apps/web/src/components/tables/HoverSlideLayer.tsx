'use client'

import { useEffect } from 'react'

/**
 * How fast cut-off text slides, in pixels a second: a steady reading pace,
 * the same however long the text (owner, 11 Dec 2026: "moving too fast,
 * users are not even able to read"). A list of fifty items takes as long as
 * it takes; the row opened shows them one to a line.
 */
const SPEED = 40
/** A pause before it starts, and at the end before it goes back. */
const START_PAUSE = 700
const END_PAUSE = 1800

/**
 * The element the pointer is over whose text is cut off with "…" — one line,
 * overflowing its box. Looked for a few levels up, so a cell's inner span
 * counts as the cell.
 */
function cutOff(from: EventTarget | null): HTMLElement | null {
  let el = from instanceof HTMLElement ? from : null
  for (let i = 0; el && i < 4; i++, el = el.parentElement) {
    const cs = getComputedStyle(el)
    if (cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) return el
  }
  return null
}

/**
 * Text cut off with "…" slides left while the pointer is on it, so the rest
 * can be read in place, then comes back (owner, 11 Dec 2026). Everywhere,
 * from one place: any one-line text the screens cut off — a list's items, a
 * supplier, a long name — with nothing to change on the screens themselves.
 *
 * While it slides the "…" is dropped and its tooltip held back, so the grey
 * box does not sit over the moving text; leaving puts all three back. With
 * reduced motion asked for, nothing moves and the tooltip stays.
 */
export function HoverSlideLayer() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    let active: { el: HTMLElement; raf: number; title: string | null } | null = null

    const stop = () => {
      if (!active) return
      const { el, raf, title } = active
      cancelAnimationFrame(raf)
      el.scrollLeft = 0
      el.style.textOverflow = ''
      if (title !== null) el.setAttribute('title', title)
      active = null
    }

    const start = (el: HTMLElement) => {
      stop()
      const title = el.getAttribute('title')
      if (title !== null) el.removeAttribute('title')
      el.style.textOverflow = 'clip'
      const distance = el.scrollWidth - el.clientWidth
      const travel = (distance / SPEED) * 1000
      const cycle = START_PAUSE + travel + END_PAUSE
      const began = performance.now()
      const step = (now: number) => {
        if (!active || active.el !== el) return
        // Pause, slide to the end, pause, back to the start; again while the pointer stays.
        const t = (now - began) % cycle
        el.scrollLeft = t < START_PAUSE ? 0 : t < START_PAUSE + travel ? ((t - START_PAUSE) / travel) * distance : distance
        active.raf = requestAnimationFrame(step)
      }
      active = { el, raf: requestAnimationFrame(step), title }
    }

    const over = (e: PointerEvent) => {
      const el = cutOff(e.target)
      if (el && el !== active?.el) start(el)
    }
    const out = (e: PointerEvent) => {
      if (active && !(e.relatedTarget instanceof Node && active.el.contains(e.relatedTarget))) stop()
    }

    document.addEventListener('pointerover', over)
    document.addEventListener('pointerout', out)
    // A scroll or a click moves things under the pointer: put the text back.
    // Not the sliding text's own scrolling, which is this.
    const scrolled = (e: Event) => {
      if (active && e.target !== active.el) stop()
    }
    window.addEventListener('scroll', scrolled, true)
    document.addEventListener('pointerdown', stop)
    return () => {
      document.removeEventListener('pointerover', over)
      document.removeEventListener('pointerout', out)
      window.removeEventListener('scroll', scrolled, true)
      document.removeEventListener('pointerdown', stop)
      stop()
    }
  }, [])
  return null
}
