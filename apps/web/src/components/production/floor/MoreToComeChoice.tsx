'use client'

import { pcs } from './types'

/*
 * Cut pieces come back in batches (23 Dec 2026, the owner: "users need to enter quantities one by one as they
 * are received against the quantity sent"). Shown only when this receipt brings less than is still with the
 * contractor: more to come keeps the issue open with the rest; this is all closes it short.
 */
export function MoreToComeChoice({
  issueNo,
  withCutter,
  receiving,
  cutter,
  moreToCome,
  onChange,
}: {
  issueNo: string
  /** Pieces still with the contractor on the issue, before this receipt. */
  withCutter: number
  /** Pieces this receipt brings. */
  receiving: number
  cutter: string | null
  moreToCome: boolean
  onChange: (moreToCome: boolean) => void
}) {
  const rest = withCutter - receiving
  if (receiving <= 0 || rest <= 0) return null
  const who = cutter ?? 'the contractor'
  const option = (value: boolean, title: string, text: string) => (
    <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm ${moreToCome === value ? 'border-primary bg-primary/5' : 'border-border'}`}>
      <input type="radio" className="accent-primary mt-0.5" name="more-to-come" checked={moreToCome === value} onChange={() => onChange(value)} />
      <span>
        <span className="text-foreground block font-semibold">{title}</span>
        <span className="text-muted-foreground block text-xs">{text}</span>
      </span>
    </label>
  )
  return (
    <div className="mt-3">
      <p className="form-label">
        Is this all of {issueNo}? {pcs(receiving)} of {pcs(withCutter)} pcs received now.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {option(true, 'More to come', `Keep ${issueNo} open: the other ${pcs(rest)} pcs stay with ${who}, to receive later.`)}
        {option(false, 'This is all', `Close ${issueNo}: the other ${pcs(rest)} pcs are not coming, and go back to be issued again.`)}
      </div>
    </div>
  )
}
