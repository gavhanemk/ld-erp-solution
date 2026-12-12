'use client'

import { pcs, type StageSum } from './types'

type Entered = { done?: number; damaged?: number; rejected?: number; rework?: number; bGrade?: number; short?: number }

/**
 * A bundle's stage sum as pieces are entered (docs/16 R32): what came in at
 * the step, against what became of it — done (passed), damaged, rejected
 * (failed), rework, B-grade, short — and what is still in hand. It holds as
 * long as no more is entered than is in hand; then it shows in the warning
 * tone, and the save is refused. Pieces put back in hand to be worked again
 * (rework done at a check, a short found) show as "back again", so nothing
 * is counted as received twice.
 */
export function StageSumCell({ sum, stepId, inHand, entered, check }: { sum: StageSum | undefined; stepId: string; inHand: number; entered: Entered; check: boolean }) {
  const base = sum ?? { stepId, received: 0, done: 0, damaged: 0, rejected: 0, rework: 0, bGrade: 0, short: 0 }
  const used = Object.values(entered).reduce((s: number, x) => s + (x ?? 0), 0)
  const left = inHand - used
  const parts: Array<[string, number]> = [
    [check ? 'passed' : 'done', base.done + (entered.done ?? 0)],
    ['damaged', base.damaged + (entered.damaged ?? 0)],
    [check ? 'failed' : 'rejected', base.rejected + (entered.rejected ?? 0)],
    ['rework', base.rework + (entered.rework ?? 0)],
    ['B-grade', base.bGrade + (entered.bGrade ?? 0)],
    ['short', base.short + (entered.short ?? 0)],
  ]
  const accounted = parts.reduce((s, [, n]) => s + n, 0) + left
  const again = accounted - base.received
  const over = left < 0
  return (
    <div className={`text-xs leading-snug ${over ? 'warn-text' : 'text-muted-foreground'}`} data-stage-sum>
      <div className="text-foreground font-medium">
        Received {pcs(base.received)}
        {again > 0 ? ` + ${pcs(again)} back again` : ''}
      </div>
      <div>
        ={' '}
        {[...parts.filter(([, n]) => n > 0), ...(again < 0 ? ([['moved otherwise', -again]] as Array<[string, number]>) : [])]
          .map(([w, n]) => `${pcs(n)} ${w}`)
          .concat(`${pcs(left)} in hand`)
          .join(' + ')}
      </div>
    </div>
  )
}
