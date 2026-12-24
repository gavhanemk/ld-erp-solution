'use client'

import { useEffect, useState } from 'react'
import { Loader2, PackageOpen } from 'lucide-react'
import { api } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { CutterReceiveDialog } from './CutterReceiveDialog'
import { RollLayDialog, type GivenRoll } from './RollLayDialog'
import type { JobCardCutting, JobCardDetail } from './types'

/*
 * One Receive cut window (23 Dec 2026, the owner: "why 3 different options — users will get confused; keep one
 * consolidated screen for receive cut"). Nobody picks how to receive: the window reads it from what was given.
 *
 * - Rolls handed over with the issue: the rolls form, those rolls already listed (scanned once, at the store's
 *   issue — not again), each roll's plies, end-bit, damage and short. Received any other way they would stay
 *   with the contractor with nothing recorded against them.
 * - No rolls (fabric not tracked on the floor): the totals form — fabric given, used, cut waste, left over.
 * - Rolls are not scanned here (the owner, 23 Dec 2026: scanned once, at the store's issue): each roll handed
 *   over is ticked when cut from in this receipt; one not ticked stays with the contractor for a later batch.
 *
 * The two forms are the ones there were, so what each saves and checks is unchanged; several colours laid on
 * one table are no longer offered here (the owner, 23 Dec 2026).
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
  // Pieces to a bundle, from Settings → Stickers and floor (24 Dec 2026); 10 when it could not be read.
  const [standardBundle, setStandardBundle] = useState(10)
  // The smallest last bundle and the fabric-over-BOM warning, from the same settings (24 Dec 2026).
  const [smallLastBundle, setSmallLastBundle] = useState(3)
  const [overBomPct, setOverBomPct] = useState(3)

  useEffect(() => {
    let on = true
    api
      .get<{ data: GivenRoll[]; standardBundle?: number; smallLastBundle?: number; overBomPct?: number }>(`/production/cutting-issues/${issue.id}/rolls`)
      .then((r) => {
        if (!on) return
        if (r.standardBundle && r.standardBundle > 0) setStandardBundle(r.standardBundle)
        if (typeof r.smallLastBundle === 'number' && r.smallLastBundle >= 0) setSmallLastBundle(r.smallLastBundle)
        if (typeof r.overBomPct === 'number' && r.overBomPct >= 0) setOverBomPct(r.overBomPct)
        setRolls(r.data)
      })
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
  if (rolls.length) {
    return <RollLayDialog d={d} issue={issue} givenRolls={rolls} standardBundle={standardBundle} smallLastBundle={smallLastBundle} overBomPct={overBomPct} onClose={onClose} onSaved={(message, id) => onSaved(message, [id])} />
  }
  return <CutterReceiveDialog d={d} issue={issue} standardBundle={standardBundle} smallLastBundle={smallLastBundle} overBomPct={overBomPct} onClose={onClose} onSaved={(message, id) => onSaved(message, [id])} />
}
