'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, ClipboardCheck, Info, Loader2 } from 'lucide-react'
import { api, ApiError, can, type Paginated } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { FormFrame } from '@/components/ui/FormFrame'
import { BomDetail } from './BomDetail'
import { Section } from '@/components/purchase/Section'
import type { Bom } from './BomFormDialog'

/**
 * A draft BOM looked over before it is approved: what would stop the approval,
 * what is worth a second look, what approving changes (which BOM it replaces,
 * and that orders already made keep theirs), and the whole BOM as the list
 * shows it. Approve makes it the BOM new orders and MOs use.
 */
export function BomReviewDialog({
  bomId,
  onClose,
  onApproved,
  onEdit,
}: {
  bomId: string
  onClose: () => void
  /** After approving, with the server's word on it. */
  onApproved: (message: string) => void
  /** Back to the BOM's own window, to change something first. */
  onEdit?: () => void
}) {
  const [bom, setBom] = useState<Bom | null>(null)
  /**
   * The approved BOMs of this style that share a colour with this one: each
   * gives those colours up. One left with none is obsolete; one with colours
   * left stays approved for them.
   */
  const [affected, setAffected] = useState<Array<{ bom: Bom; shared: string[]; left: string[] }>>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const canApprove = can('masters', 'approve')

  useEffect(() => {
    let off = false
    api
      .get<{ data: Bom }>(`/masters/bom/${bomId}`)
      .then(async (r) => {
        if (off) return
        setBom(r.data)
        const q = new URLSearchParams({ styleId: r.data.styleId, status: 'APPROVED', limit: '50' })
        const approved = await api.get<Paginated<Bom>>(`/masters/bom?${q.toString()}`).catch(() => null)
        const coloursOf = (b: Bom) => [...new Set([b.color ?? '', ...(b.colors ?? [])].map((c) => c.trim()).filter(Boolean))]
        const k = (c: string) => c.toLowerCase()
        const mine = coloursOf(r.data)
        const out = (approved?.data ?? [])
          .filter((b) => b.id !== r.data.id)
          .map((b) => {
            const theirs = coloursOf(b)
            if (mine.length === 0) return theirs.length === 0 ? { bom: b, shared: [], left: [] } : null
            const shared = theirs.filter((c) => mine.some((m) => k(m) === k(c)))
            return shared.length ? { bom: b, shared, left: theirs.filter((c) => !shared.includes(c)) } : null
          })
          .filter((x): x is { bom: Bom; shared: string[]; left: string[] } => x !== null)
        if (!off) setAffected(out)
      })
      .catch((err) => !off && setError(err instanceof ApiError ? err.message : 'Could not open the BOM.'))
    return () => {
      off = true
    }
  }, [bomId])

  // What the server would refuse, and what is only worth a look.
  const lines = bom?.lines ?? []
  // "Cotton Twill (Design No: 1164 · Colour: Navy)": same-name fabrics differ only by those.
  const names = (ls: typeof lines) =>
    ls
      .map((l) => {
        const shade = itemShade(l.componentItem)
        return l.componentItem ? `${l.componentItem.name}${shade ? ` (${shade})` : ''}` : 'a component'
      })
      .join(', ')
  const blockers: string[] = []
  const warnings: string[] = []
  if (bom) {
    if (bom.status === 'APPROVED') blockers.push('It is already approved.')
    if (bom.status === 'OBSOLETE') blockers.push('It is obsolete. Restore it as a new version to use it again.')
    if (lines.length === 0) blockers.push('It has no components. Add what one piece uses first.')
    const rateless = lines.filter((l) => l.unitCost == null || Number(l.unitCost) === 0)
    if (rateless.length) {
      blockers.push(
        `${rateless.length} component${rateless.length === 1 ? ' has' : 's have'} no rate: ${names(rateless)}. Type a rate on the line, or use Use from Item under its rate box.`,
      )
    }
    const noProcess = lines.filter((l) => !l.departmentId)
    if (noProcess.length) {
      warnings.push(
        `${noProcess.length} component${noProcess.length === 1 ? ' has' : 's have'} no process: ${names(noProcess)}. That is fine: the process is optional, and each order's Materials step suggests one, which can be changed there.`,
      )
    }
    if (bom.sellingPrice === null) warnings.push('No selling price yet, so sales orders and quotations will not fill a rate from it. Set it on the Pricing step.')
    if (bom.labourCost !== undefined && Number(bom.labourCost ?? 0) === 0)
      warnings.push(Number(bom.jobWorkCost ?? 0) === 0 ? 'No labour or job work entered, so its cost is materials only.' : 'No labour entered: only job work besides materials.')
  }

  const bomColours = bom ? [...new Set([bom.color ?? '', ...(bom.colors ?? [])].map((c) => c.trim()).filter(Boolean))] : []
  const who = bom ? `${bom.style?.code ?? 'this style'}${bomColours.length ? ` in ${bomColours.join(', ')}` : ''}` : ''

  const approve = async () => {
    if (!bom) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.patch<{ message?: string }>(`/masters/bom/${bom.id}/approve`, {})
      onApproved(res.message ?? `${who} v${bom.version} is approved.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not approve it. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={ClipboardCheck}
      // The purchase windows' look, the Approve once at the foot (22 Dec 2026, the owner).
      title={bom ? `Review ${bom.style?.code ?? 'the BOM'} · v${bom.version}` : 'Review the BOM'}
      subtitle={
        bom
          ? [bom.style?.name, bomColours.length ? bomColours.join(', ') : null, 'check it over before new orders and MOs use it'].filter(Boolean).join(' · ')
          : 'Check it over before it becomes the BOM new orders and MOs use.'
      }
      width="max-w-6xl"
      sheet
      primaryInHeader={false}
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button
          type="button"
          className="btn-primary"
          onClick={() => void approve()}
          disabled={busy || !bom || blockers.length > 0 || !canApprove}
          title={!canApprove ? 'Only someone who may approve masters approves a BOM' : undefined}
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Approve
        </button>
      }
      footer={
        onEdit ? (
          <button type="button" className="btn-secondary" onClick={onEdit} disabled={busy}>
            <ArrowLeft size={15} /> Back to edit
          </button>
        ) : (
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Close
          </button>
        )
      }
      footerNote={
        !canApprove
          ? 'Someone who may approve masters approves it.'
          : blockers.length
            ? `Put ${blockers.length === 1 ? 'that' : 'those'} right before approving.`
            : 'Approving makes it the BOM new orders and MOs use.'
      }
    >
      {!bom && !error && <div className="skeleton h-64 w-full rounded-xl" />}
      {bom && (
        <>
          {/* What stops it, what is worth a look, or that it is ready: a panel of its own, its state at a glance. */}
          <Section
            icon={ClipboardCheck}
            title="Before approving"
            actions={
              blockers.length ? (
                <span className="badge-danger">{blockers.length} to put right</span>
              ) : warnings.length ? (
                <span className="badge-warning">{warnings.length} to check</span>
              ) : (
                <span className="badge-success">Ready to approve</span>
              )
            }
          >
            <ul className="space-y-2 text-sm">
              {blockers.map((b) => (
                <li key={b} className="flex items-start gap-2 text-foreground">
                  <AlertCircle size={15} className="mt-0.5 shrink-0 text-red-500" /> {b}
                </li>
              ))}
              {warnings.map((w) => (
                <li key={w} className="flex items-start gap-2 text-foreground">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" /> {w}
                </li>
              ))}
              {blockers.length === 0 && warnings.length === 0 && (
                <li className="flex items-start gap-2 text-foreground">
                  <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-500" /> Every component has a rate and a process, and it is costed and priced.
                </li>
              )}
              <li className="flex items-start gap-2 text-muted-foreground">
                <Info size={15} className="mt-0.5 shrink-0 text-primary" />
                {affected.length === 0
                  ? `Approving it makes it the BOM for ${who}. New sales orders take its price, and new MOs its materials.`
                  : `Approving it replaces ${affected
                      .map((a) =>
                        a.left.length === 0
                          ? `v${a.bom.version}${a.shared.length ? ` (${a.shared.join(', ')})` : ''}, which becomes obsolete`
                          : `v${a.bom.version} for ${a.shared.join(', ')} (v${a.bom.version} stays approved for ${a.left.join(', ')})`,
                      )
                      .join('; ')}. Orders and MOs already made keep the version they were made with; new ones use v${bom.version}.`}
              </li>
            </ul>
          </Section>

          {/* Its panels straight on the window, not a box inside a box. */}
          <BomDetail bom={bom} inSheet />
        </>
      )}
    </FormFrame>
  )
}
