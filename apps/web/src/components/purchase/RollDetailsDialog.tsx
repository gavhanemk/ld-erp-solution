'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, FileText, Layers, NotebookPen, Package, Ruler } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { PackageRows, type SizeRow } from '@/components/packages/PackageRows'
import { packCount, packWord, qtyText } from '@/components/packages/packageTypes'

/** Whose receipt the rolls came in on: ours from a supplier, or a customer's (Job Work In). */
export type RollReceiptKind = 'PURCHASE' | 'CUSTOMER'

interface RollsOfReceipt {
  grnNumber: string
  status: string
  /** A Job Work In receipt's status in words ("Posted"); a purchase receipt's is worded here. */
  statusLabel?: string
  grnDate: string | null
  challanNo: string | null
  /** A purchase receipt. */
  supplier?: string | null
  poNumbers?: string | null
  /** A Job Work In receipt. */
  customer?: string | null
  soNumber?: string | null
  lines: Array<{
    lineId: string
    item: { code: string; name: string; uom: string }
    store: string
    lot: string | null
    /** What its packages are: ROLL, CARTON, BOX… (OTHER: just "packages"). */
    packType?: string
    rolls: Array<{
      id: string
      rollNo: number
      rollKey: string
      qty: number
      note: string | null
      barcode?: string | null
      designNo?: string | null
      lotNo?: string | null
    }>
  }>
}

type Row = SizeRow & { id: string }

/** "PARTLY_RECEIVED" → "Partly received". */
const words = (s: string) => {
  const t = s.replace(/_/g, ' ').toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** One field of the summary, as the requisition and order windows draw them: a small label over its value. */
function Field({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 px-0 lg:px-4 lg:first:pl-0">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="text-foreground mt-0.5 break-words font-semibold">{children}</div>
      {sub && <div className="text-muted-foreground break-words text-sm">{sub}</div>}
    </div>
  )
}

/** One figure of the summary: a round tinted icon, the number, what it counts. */
function Figure({ icon: Icon, value, label, sub }: { icon: React.ElementType; value: ReactNode; label: string; sub?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 lg:px-4 lg:first:pl-0">
      <span className="bg-primary/15 text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-full">
        <Icon size={19} />
      </span>
      <div className="min-w-0">
        <div className="text-foreground break-words text-xl font-bold leading-tight tabular-nums">{value}</div>
        <div className="text-foreground text-sm font-semibold">{label}</div>
        {sub && <div className="text-muted-foreground text-xs">{sub}</div>}
      </div>
    </div>
  )
}

/**
 * Roll details (owner, 10 Dec 2026): a receipt's rolls, lot by lot, each with
 * its Unique Key and a note — the note filled in or changed at any time, after QC and after issue, as the fabric is opened and
 * measured. Quantities are not changed here: that is a correction of the
 * receipt. Each change is recorded, and the rolls' stickers take it as their
 * note.
 *
 * Laid out as the purchase order is (18 Dec 2026, the owner: it looked dull):
 * the receipt's own summary panel first, then one titled panel per item.
 *
 * A Job Work In receipt's rolls too (18 Dec 2026, `kind` CUSTOMER): the same
 * window, its summary naming the customer, their challan and the sales order,
 * and each roll showing the customer's own barcode and the design and lot
 * from their challan beside its key.
 */
export function RollDetailsDialog({
  grnId,
  kind = 'PURCHASE',
  onClose,
  onSaved,
}: {
  grnId: string
  kind?: RollReceiptKind
  onClose: () => void
  onSaved?: (message: string) => void
}) {
  const [data, setData] = useState<RollsOfReceipt | null>(null)
  const [rows, setRows] = useState<Record<string, Row[]>>({})
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const customer = kind === 'CUSTOMER'
  const path = customer ? `/inventory/customer-grn/${grnId}/rolls` : `/purchase/grn/${grnId}/rolls`

  useEffect(() => {
    let live = true
    api
      .get<{ data: RollsOfReceipt }>(path)
      .then((res) => {
        if (!live) return
        setData(res.data)
        setRows(
          Object.fromEntries(
            res.data.lines.map((l) => [
              l.lineId,
              l.rolls.map((r) => ({
                id: r.id,
                rollNo: r.rollNo,
                rollKey: r.rollKey,
                qty: String(r.qty),
                note: r.note ?? '',
                barcode: r.barcode ?? null,
                designNo: r.designNo ?? null,
                lotNo: r.lotNo ?? null,
              })),
            ]),
          ),
        )
      })
      .catch((err) => live && setError(apiErrorMessage(err, 'The rolls of this receipt could not be loaded.')))
    return () => {
      live = false
    }
  }, [path])

  const cancelled = data?.status === 'CANCELLED'

  const save = async () => {
    if (!data || cancelled) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.patch<{ message: string }>(path, {
        rolls: Object.values(rows)
          .flat()
          .map((r) => ({ id: r.id, note: r.note.trim() || null })),
      })
      setMessage(res.message)
      onSaved?.(res.message)
    } catch (err) {
      setError(apiErrorMessage(err, 'The roll details could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  // The figures across the receipt: rolls and notes counted, quantity said unit by unit, never added across units.
  const allRows = Object.values(rows).flat()
  const rollCount = allRows.length
  // What the receipt's packages are (18 Dec 2026): all one kind names the window ("Carton details"),
  // a mix is "Package details"; each item's own panel names its own kind either way.
  const kinds = [...new Set((data?.lines ?? []).map((l) => l.packType ?? 'ROLL'))]
  const oneKind = kinds.length === 1 ? kinds[0] : null
  const one = packWord(oneKind).toLowerCase()
  const many = packWord(oneKind, true).toLowerCase()
  const noted = allRows.filter((r) => r.note.trim()).length
  const byUnit = new Map<string, number>()
  for (const l of data?.lines ?? []) {
    const sum = l.rolls.reduce((t, r) => t + r.qty, 0)
    byUnit.set(l.item.uom, (byUnit.get(l.item.uom) ?? 0) + sum)
  }

  return (
    <FormFrame
      icon={Layers}
      title={data ? `${packWord(oneKind)} details` : 'Package details'}
      subtitle={data ? `${data.grnNumber} · each ${one}'s Unique Key and note — change the note at any time` : 'Loading…'}
      onClose={onClose}
      width="max-w-5xl"
      primaryInHeader={false}
      error={error}
      primary={
        <button type="button" className="btn-primary" onClick={save} disabled={saving || !data || cancelled} aria-keyshortcuts="Control+S Meta+S">
          <CheckCircle2 size={15} /> {saving ? 'Saving…' : 'Save roll details'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
      footerNote={
        message ? (
          <span className="text-primary">{message}</span>
        ) : cancelled ? (
          <span className="warn-text">This receipt is cancelled: its rolls are no longer in stock.</span>
        ) : (
          'Quantities change only by correcting the receipt.'
        )
      }
    >
      {!data ? (
        <p className="text-muted-foreground text-sm">Loading…</p>
      ) : !data.lines.length ? (
        <p className="text-muted-foreground text-sm">This receipt has no packages listed: they were not listed one by one when it was received.</p>
      ) : (
        <div className="space-y-4">
          <Section icon={FileText} title="Receipt summary">
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-border lg:gap-x-0">
              <Field label={customer ? 'Job Work In receipt' : 'Goods receipt'} sub={data.grnDate ? formatDate(data.grnDate) : null}>
                <span className="font-mono">{data.grnNumber}</span>
              </Field>
              <Field label={customer ? 'Customer' : 'Supplier'}>{(customer ? data.customer : data.supplier) ?? '—'}</Field>
              <Field label={customer ? 'Customer challan' : 'Supplier challan'}>{data.challanNo ?? '—'}</Field>
              <Field label={customer ? 'Sales order' : 'Purchase order'}>
                {(customer ? data.soNumber : data.poNumbers) ? <span className="font-mono">{customer ? data.soNumber : data.poNumbers}</span> : '—'}
              </Field>
              <Field label="Status">
                <span className={cancelled ? 'badge-danger' : 'badge-success'}>{data.statusLabel ?? words(data.status)}</span>
              </Field>
            </div>
            <div className="border-border mt-4 grid grid-cols-2 gap-x-6 gap-y-4 border-t pt-4 sm:grid-cols-4 lg:divide-x lg:divide-border lg:gap-x-0">
              <Figure icon={Package} value={data.lines.length} label={data.lines.length === 1 ? 'Item' : 'Items'} sub={`on this receipt, listed ${one} by ${one}`} />
              <Figure icon={Layers} value={rollCount} label={packWord(oneKind, rollCount !== 1)} sub="each with its own Unique Key" />
              <Figure
                icon={Ruler}
                value={[...byUnit].map(([u, q]) => (
                  // One line per unit: pieces and rolls are never added into one figure.
                  <span key={u} className="block">
                    {qtyText(q)} <span className="text-muted-foreground text-sm font-semibold">{u}</span>
                  </span>
                ))}
                label="Received"
                sub={`as labelled on the ${many}`}
              />
              <Figure icon={NotebookPen} value={`${noted} of ${rollCount}`} label="Notes added" sub={noted ? 'printed on their stickers' : 'none yet'} />
            </div>
          </Section>

          {data.lines.map((l, i) => {
            const list = rows[l.lineId] ?? []
            const qty = l.rolls.reduce((t, r) => t + r.qty, 0)
            return (
              <Section
                key={l.lineId}
                icon={Package}
                title={l.item.name}
                actions={
                  <>
                    {l.lot && <span className="badge-neutral font-mono text-[11px]">Lot {l.lot}</span>}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {packCount(list.length, l.packType ?? 'ROLL')} · {qtyText(qty)} {l.item.uom}
                    </span>
                  </>
                }
              >
                <p className="text-muted-foreground mb-2.5 text-xs">
                  <span className="font-mono">{l.item.code}</span> · {l.store}
                </p>
                <PackageRows
                  rows={list}
                  onChange={(next) => setRows((prev) => ({ ...prev, [l.lineId]: next as Row[] }))}
                  unit={l.item.uom}
                  idPrefix={`rd-${i}`}
                  rollColumns
                  fixed
                  customerColumns={customer}
                  packName={packWord(l.packType ?? 'ROLL')}
                />
              </Section>
            )
          })}
        </div>
      )}
    </FormFrame>
  )
}
