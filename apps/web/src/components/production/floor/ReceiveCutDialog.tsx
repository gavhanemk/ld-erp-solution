'use client'

import { useEffect, useState } from 'react'
import { Loader2, PackageOpen } from 'lucide-react'
import { api } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { CutterReceiveDialog } from './CutterReceiveDialog'
import { RollLayDialog, type GivenRoll } from './RollLayDialog'
import { MultiColourLayDialog } from './MultiColourLayDialog'
import type { JobCardCutting, JobCardDetail } from './types'

/*
 * One Receive cut window (23 Dec 2026, the owner: "why 3 different options — users will get confused; keep one
 * consolidated screen for receive cut"). Nobody picks how to receive: the window reads it from what was given.
 *
 * - Rolls handed over with the issue: the rolls form, those rolls already listed (scanned once, at the store's
 *   issue — not again), each roll's plies, end-bit, damage and short. Received any other way they would stay
 *   with the contractor with nothing recorded against them.
 * - No rolls (fabric not tracked on the floor): the totals form — fabric given, used, cut waste, left over.
 * - Several colours cut on one table: "Add other colours" in the rolls form turns the same window into the
 *   several-colours form; "Only this colour" turns it back.
 *
 * The three forms are the ones there were, so what each saves and checks is unchanged.
 */
export function ReceiveCutDialog({
  d,
  issue,
  onClose,
  onSaved,
}: {
  d: JobCardDetail
  issue: JobCardCutting
  onClose: () => void
  onSaved: (message: string, cuttingIds: string[]) => void
}) {
  const [rolls, setRolls] = useState<GivenRoll[] | null>(null)
  const [together, setTogether] = useState(false)

  useEffect(() => {
    let on = true
    api
      .get<{ data: GivenRoll[] }>(`/production/cutting-issues/${issue.id}/rolls`)
      .then((r) => on && setRolls(r.data))
      // Not read: the totals form, as for fabric not tracked on the floor.
      .catch(() => on && setRolls([]))
    return () => {
      on = false
    }
  }, [issue.id])

  if (rolls === null) {
    return (
      <FormFrame
        icon={PackageOpen}
        title={`Receive cut · ${issue.cutOrderNumber}`}
        subtitle={`${issue.cutterName ?? 'Cutting'} · ${d.card.jobCardNumber} · ${d.line?.style.code} ${d.line?.color}`}
        primary={null}
        footer={
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
        }
        onClose={onClose}
      >
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={15} className="animate-spin" /> Reading the rolls handed over with it…
        </p>
      </FormFrame>
    )
  }
  if (together) {
    return <MultiColourLayDialog moId={d.mo.id} startIssueId={issue.id} onClose={onClose} onBack={() => setTogether(false)} onSaved={onSaved} />
  }
  if (rolls.length) {
    return <RollLayDialog d={d} issue={issue} givenRolls={rolls} onClose={onClose} onOtherColours={() => setTogether(true)} onSaved={(message, id) => onSaved(message, [id])} />
  }
  return <CutterReceiveDialog d={d} issue={issue} onClose={onClose} onSaved={(message, id) => onSaved(message, [id])} />
}
