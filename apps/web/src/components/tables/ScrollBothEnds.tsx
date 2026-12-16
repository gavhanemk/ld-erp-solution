'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * A wide table's sideways scrollbar at its top as well as at its foot
 * (owner, 16 Dec 2026, Style Costing: "horizontal scrollbar should be
 * accessible from top row also"). With many rows the foot's scrollbar is a
 * long way down; the one on top moves the same table, and either follows the
 * other. The top bar only shows while the table is wider than its box.
 */
export function ScrollBothEnds({ children }: { children: React.ReactNode }) {
  const topRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [overflows, setOverflows] = useState(false)

  // Measured after every render and whenever the box or the table changes size
  // (a column turned off, the window resized, the fonts arriving).
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = () => {
      setWidth(body.scrollWidth)
      setOverflows(body.scrollWidth > body.clientWidth + 1)
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(body)
    if (body.firstElementChild) watch.observe(body.firstElementChild)
    return () => watch.disconnect()
  })

  const follow = (from: HTMLDivElement | null, to: HTMLDivElement | null) => {
    if (from && to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft
  }

  return (
    <>
      <div
        ref={topRef}
        className={overflows ? 'overflow-x-auto overflow-y-hidden' : 'hidden'}
        onScroll={() => follow(topRef.current, bodyRef.current)}
        aria-hidden
      >
        <div style={{ width, height: 1 }} />
      </div>
      <div ref={bodyRef} className="overflow-x-auto" onScroll={() => follow(bodyRef.current, topRef.current)}>
        {children}
      </div>
    </>
  )
}
