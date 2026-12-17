'use client'

import { useEffect, useState } from 'react'
import { ArrowRight, MapPin, Send } from 'lucide-react'
import { api, type Paginated } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { BundleScanBox, type ScannedBundle } from './BundleScanBox'
import { SendOnDialog } from './SendOnDialog'
import { sendsFromHand, useJobCard } from './useFlow'
import { pcs } from './types'

/**
 * A new process transfer from the transfers list: pick the job card and the
 * department sending, and the form for that handover opens — to the next
 * stage of the job card's route, never anywhere else. Or scan a bundle ready
 * to go (docs/16 R20): its job card and department are picked, and the card
 * opens with it on.
 */
export function NewTransferDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string, transferId: string) => void }) {
  const [cards, setCards] = useState<Array<{ id: string; jobCardNumber: string; moLine: { color: string; style: { code: string } }; mo: { moNumber: string } }>>([])
  const [jobCardId, setJobCardId] = useState('')
  const [fromStepId, setFromStepId] = useState('')
  const [go, setGo] = useState(false)
  // A scanned bundle, waiting for its job card to open; and what became of it.
  const [scannedBundle, setScannedBundle] = useState<ScannedBundle | null>(null)
  const [scanNote, setScanNote] = useState<string | null>(null)
  const { detail: d } = useJobCard(jobCardId || null)

  useEffect(() => {
    void api
      .get<Paginated<(typeof cards)[number]>>('/production/job-cards?show=open&limit=200')
      .then((res) => setCards(res.data))
      .catch(() => setCards([]))
  }, [])

  // Departments with something they can send on.
  const senders = (d?.steps ?? []).filter((s) => s.next && s.figures && s.figures.waiting + (sendsFromHand(s) ? s.figures.inHand : 0) > 0)
  useEffect(() => {
    setFromStepId(senders[0]?.id ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d])

  // The scanned bundle's job card is open: the department where it is ready to go, and on to the card.
  useEffect(() => {
    const b = scannedBundle
    if (!b || !d || !d.bundles.some((x) => x.id === b.id)) return
    const ready = senders.find((s) => b.places.some((p) => p.stepId === s.id && !p.vendorId && p.qty > 0 && (p.bucket === 'DONE' || (sendsFromHand(s) && p.bucket === 'WIP'))))
    if (!ready) {
      setScanNote(`${b.where} Nothing of it is ready to send on.`)
      setScannedBundle(null)
      return
    }
    setFromStepId(ready.id)
    setGo(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, scannedBundle])

  if (go && d && fromStepId) return <SendOnDialog flow={d} fromStepId={fromStepId} scannedBundleId={scannedBundle?.id ?? null} onClose={onClose} onSaved={onSaved} />

  const from = senders.find((s) => s.id === fromStepId)
  return (
    <FormFrame
      icon={Send}
      title="New process transfer"
      subtitle="Scan a bundle ready to go, or pick the work card and the department sending; the pieces go to the next stage of its route"
      width="max-w-2xl"
      primary={
        <button type="button" className="btn-primary" disabled={!d || !fromStepId} onClick={() => setGo(true)}>
          <ArrowRight size={15} /> Next
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
      footerNote={jobCardId && d && !senders.length ? <span className="warn-text">Nothing on this work card is ready to send on.</span> : undefined}
      onClose={onClose}
    >
      {/* Start from a bundle (R20): its job card and the department it is ready at are picked. */}
      <Section icon={MapPin} title="Scan a bundle">
        <BundleScanBox
          rows={[]}
          scanned={new Set()}
          onAdd={() => {}}
          what="a transfer"
          onUnknown={(b) => {
            setScanNote(null)
            if (!b.jobCard) return { tone: 'warn', text: `${b.code} has no work card yet. ${b.where}` }
            // The pick list holds the first 200 open cards: the scanned one joins it if it is not there.
            const card = b.jobCard
            setCards((cs) => (cs.some((c) => c.id === card.id) ? cs : [{ id: card.id, jobCardNumber: card.jobCardNumber, moLine: { color: b.color, style: { code: b.style } }, mo: { moNumber: b.moNumber } }, ...cs]))
            setScannedBundle(b)
            setJobCardId(card.id)
            return { tone: 'info', text: `${b.code}: opening ${b.jobCard.jobCardNumber}…` }
          }}
        />
        {scanNote && <p className="warn-text mt-1.5 text-xs">{scanNote}</p>}
      </Section>
      {/* In a titled card (4 Dec 2026), as the New Item form's. */}
      <Section icon={Send} title="Transfer">
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <label className="block">
          <span className="form-label">Work card</span>
          <SmartSelect className="form-input" value={jobCardId} onChange={(e) => setJobCardId(e.target.value)}>
            <option value="">Pick the work card…</option>
            {cards.map((c) => (
              <option key={c.id} value={c.id} data-sub={`${c.mo.moNumber} · ${c.moLine.style.code} ${c.moLine.color}`}>
                {c.jobCardNumber}
              </option>
            ))}
          </SmartSelect>
        </label>
        <label className="block">
          <span className="form-label">From department</span>
          <SmartSelect className="form-input" value={fromStepId} onChange={(e) => setFromStepId(e.target.value)} disabled={!senders.length}>
            {!senders.length && <option value="">—</option>}
            {senders.map((s) => (
              <option key={s.id} value={s.id} data-sub={`${pcs(s.figures!.waiting + (sendsFromHand(s) ? s.figures!.inHand : 0))} ready to send on`}>
                {s.name}
              </option>
            ))}
          </SmartSelect>
        </label>
      </div>
      {from && from.next && (
        <p className="form-help">
          From {from.name} they go to {from.next.name}, the next stage of the route.
        </p>
      )}
      </Section>
    </FormFrame>
  )
}
