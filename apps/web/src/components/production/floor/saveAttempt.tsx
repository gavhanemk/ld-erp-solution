'use client'

import { useState } from 'react'

/*
 * Save stays on (the owner's rule; audit G19, 24 Dec 2026): the main button of a floor window is never greyed out
 * for something missing. A click with a problem turns its words red and goes to the first box marked wrong — a red
 * box or one marked aria-invalid — or, when none is, to the words themselves.
 */

const WRONG = '[aria-invalid="true"], [class*="border-red-500"], [class*="border-destructive"]'

/** Scrolls to the first box marked wrong in the window the click came from, and puts the cursor in it. */
export function goToProblem(from: HTMLElement | null) {
  const root: ParentNode = from?.closest('[role="dialog"]') ?? document
  const bad = [...root.querySelectorAll<HTMLElement>(WRONG)].find((el) => el.offsetParent !== null)
  const to = bad ?? root.querySelector<HTMLElement>('[data-problem-note]')
  to?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  // A box, or a picker's button (the searchable select's trigger is one).
  const FOCUSABLE = 'input, select, textarea, button, [role="combobox"]'
  const box = bad && (bad.matches(FOCUSABLE) ? bad : bad.querySelector<HTMLElement>(FOCUSABLE))
  box?.focus({ preventScroll: true })
}

/** The main button's click: saves when nothing is wrong, else says so and goes to it. */
export function useSaveAttempt() {
  const [tried, setTried] = useState(false)
  const run = (e: React.MouseEvent<HTMLElement>, problem: string | null | undefined, save: () => void) => {
    if (!problem) return save()
    setTried(true)
    goToProblem(e.currentTarget)
  }
  return { tried, run }
}

/** What stops the save, in the footer: amber until the button is pressed, then red. */
export function ProblemNote({ problem, tried }: { problem: string; tried: boolean }) {
  return (
    <span className={tried ? 'text-destructive font-medium' : 'warn-text'} role={tried ? 'alert' : undefined} data-problem-note>
      {problem}
    </span>
  )
}
